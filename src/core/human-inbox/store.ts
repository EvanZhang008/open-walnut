/**
 * Human Inbox letter store — durable documents an agent sends to the human.
 *
 * Why its own store instead of the notification feed: notifications.json is a
 * bounded most-recent-200 feed that drops its tail, and a letter is a document
 * the human must still be able to open next week. So letters live here (an index
 * JSON plus one body file each) and the notification record is only an envelope
 * pointing at the letter id. Read/pin/archive state is canonical HERE.
 *
 * Locking mirrors src/core/notifications/store.ts exactly: an in-process write
 * lock keeps same-process callers FIFO on top of updateJsonFile's cross-process
 * file lock (routes, ops and the cloud replica can all write this file).
 *
 * Deliberately UNBOUNDED: a letter ages out only when the human archives it.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { readJsonFile, updateJsonFile, writeTextFile } from '../../utils/fs.js';
import { readJsonFileKept } from '../../utils/json-kept.js';
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import { ensureLetterBridge, mirrorLetterReadState } from '../notifications/letter-bridge.js';
import { previewSourceOf, truncatePreview } from './preview.js';
import { keepMasked, type MaskedStore } from '../credential-originals.js';
import { createLetterCheck } from './letter-check.js';
import {
  BODY_FILE_RE,
  CLIENT_ID_RE,
  LETTER_ID_RE,
  emptyStore,
  normalizeSender,
  normalizeStore,
  normalizeLetterRecord,
  str,
  type LetterStoreFile,
} from './normalize.js';
import { statStagedBody, takeStagedBody } from './staged-body.js';
import { validateNewItems, allLetterItems, assertItemIds } from './item-schema.js';
import { BoundedCache } from '../../lib/bounded-cache.js';
import { duplicateLetterMessage, duplicateReplyMessage, findDuplicateLetter, findDuplicateReply, senderKey } from './duplicate-letter.js';
import { cleanPictureNames } from '../answer-pictures.js';
import type { AwayThreadMark, InboxItemReceipt } from './types.js';
import { letterOriginOf } from './letter-origin.js';
import { awaitsUserDecision, TAKEN_BACK } from './open-decision.js';
import { INFO_NOT_INBOX_MESSAGE, passesInfoRule } from './info-letter-rule.js';
import { kindOfLetter } from './walnut-letters/registry.js';
import { letterJoinedBy, noteJoinedOp } from './letter-fold.js';
import { credentialAskBeyond, credentialAskWithin, credentialFullNote } from './credential-full.js';
import { foldKeepOf, readFoldKeep, restoreFold, restoreFolds, writeFoldKeep, type FoldKeep } from './fold-keep.js';
import { walnutLetterLanguage, type LetterLang } from './walnut-letters/languages.js';
import { resolveCredentialAsk, findCredentialLetter, storedCredentialAskOf, credentialAskContext, credentialFoldAddsTurn, credentialAfterFold, credentialStopsChanged, credentialAskLeft, noteSignInsAsked, type CredentialKind, type RenewedSignIn, credentialScopes, type CredentialAsk } from './credential-ask.js';
import { joinedLetterOf, type JoinedLetter } from './joined-letter.js';
import { copyCallerCounter } from '../observability/memory-ledger.js';
import type { BoxRef } from '../org/box-ref.js';
import {
  LETTER_INLINE_BODY_MAX_BYTES,
  letterFieldMaxBytes,
  type AgentReplyInput,
  type LetterAnsweredBy,
  type LetterArchiveReason,
  type LetterDetail,
  type LetterList,
  type LetterRecord,
  type LetterSender,
  type LetterThreadEntry,
  type NewLetter,
  type ThreadEntry,
  type ThreadEntryDelivery,
} from './types.js';

const INBOX_DIR = path.join(WALNUT_HOME, 'human-inbox');
const INDEX_FILE = path.join(INBOX_DIR, 'index.json');
const BODIES_DIR = path.join(INBOX_DIR, 'bodies');

/** Store failures carry the HTTP status the route should answer with. */
export class LetterError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid' | 'not_found' | 'already_answered' | 'human_approval' | 'user_words' | 'task_snoozed' | 'user_kind'
      | 'duplicate_letter' | 'duplicate_reply' | 'same_ask' | 'credential' | 'info_not_inbox' | 'settled'
      // A test run or a browser under automation answering, replying to or settling a letter (letter-ops.ts refuseStandIn).
      | 'stand_in',
    readonly status: number,
  ) {
    super(message);
    this.name = 'LetterError';
  }
}

const invalid = (msg: string) => new LetterError(msg, 'invalid', 400);
const notFound = (id: string) => new LetterError(`Letter not found: ${id}`, 'not_found', 404);

// ── In-process write lock (same pattern as notifications/store.ts) ──

let writeLock: Promise<void> = Promise.resolve();

function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock;
  let release: () => void;
  writeLock = new Promise<void>(r => { release = r; });
  return prev.then(fn).finally(() => release!());
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Read-only snapshot. Unparseable / missing file → empty store, never throws.
 * `dir`: another inbox in the same layout (the companion's copy, replica-state.ts).
 */
/**
 * Every letter carries its origin (letter-origin.ts), derived here on each read rather than
 * trusted from the file: a letter written before the field, or by an older Walnut, reads the same,
 * and a sender can never write its own.
 */
function withOrigins(store: LetterStoreFile): LetterStoreFile {
  for (const letter of store.letters) letter.origin = originOf(letter);
  return store;
}

function originOf(letter: LetterRecord): LetterRecord['origin'] {
  const kind = kindOfLetter(letter);
  return { ...letterOriginOf(letter, !!kind), ...(kind?.personOnly ? { pressActs: true as const } : {}) };
}

/**
 * The index as stored, parsed once per version of the file and shared (utils/json-kept.ts): the
 * live server read it about 240 times in 10 minutes (2026-11-21) while it changed a few times.
 * Frozen; normalizeStore builds every record afresh, so a reader may change what it gets.
 */
async function readIndexRaw(file: string, opts: { readErrors?: 'fallback' | 'throw' } = {}): Promise<unknown> {
  return await readJsonFileKept<unknown>(file, null, opts);
}

/**
 * Who reads the whole index rebuilt (normalizeStore makes every letter afresh, 806 of them on the
 * Mac 2026-12-07): `inboxReadsBy` on the memory sample line. The burst profiles of 2026-12-07 held
 * this rebuild in a tenth of their samples, its callers lost across an await.
 */
const noteInboxRead = copyCallerCounter('inboxReads', 4, 3);
/** Who lists the whole inbox (`letterListsBy`): listLetters reads the index inside the write lock's closure. */
const noteListLetters = copyCallerCounter('letterLists', 2, 3);

/** The index made afresh, with what an older Walnut's rewrite dropped filled back (fold-keep.ts). */
async function normalizedIndex(raw: unknown, dir = INBOX_DIR): Promise<LetterStoreFile> {
  const store = normalizeStore(raw);
  if (!store.foldsKept && store.letters.length) restoreFolds(store, await readFoldKeep(dir));
  return store;
}

async function readStore(dir = INBOX_DIR): Promise<LetterStoreFile> {
  // Before the await: the frames above are the readers that asked.
  noteInboxRead();
  try {
    return withOrigins(await normalizedIndex(await readIndexRaw(dir === INBOX_DIR ? INDEX_FILE : path.join(dir, 'index.json')), dir));
  } catch (err) {
    log.notif.warn('human-inbox: failed to read index', { error: errMsg(err) });
    return emptyStore();
  }
}

/**
 * One letter by id, as readStore would hold it, without making every other letter afresh: the
 * first entry of that id that is a letter (normalizeStore keeps the same one). For every read of one
 * letter; a writer reads under withStore.
 *
 * 2026-12-07, the Mac: getLetter and statLetterBody rebuilt all 806 letters to find one, about 370
 * of the 820 whole-index rebuilds in 21 minutes (inboxReadsBy), most from the sign-in letter scan
 * the status sync runs.
 */
async function readLetterRecord(id: string, dir = INBOX_DIR): Promise<LetterRecord | null> {
  try {
    const raw = await readIndexRaw(dir === INBOX_DIR ? INDEX_FILE : path.join(dir, 'index.json')) as { version?: unknown; letters?: unknown } | null;
    if (raw?.version !== 1 || !Array.isArray(raw.letters)) return null;
    for (const entry of raw.letters as unknown[]) {
      if ((entry as { id?: unknown } | null)?.id !== id) continue;
      const record = normalizeLetterRecord(entry);
      if (!record) continue;
      if ((raw as { foldsKept?: unknown }).foldsKept !== true) restoreFold(record, await readFoldKeep(dir));
      record.origin = originOf(record);
      return record;
    }
    return null;
  } catch (err) {
    log.notif.warn('human-inbox: failed to read index', { error: errMsg(err) });
    return null;
  }
}

/**
 * Locked read-modify-write against a FRESH index.
 *
 * Every mutation in this file goes through here, which is why the content clock
 * is stamped HERE and nowhere else: one place to update means no writer can ever
 * forget it. git-sync's LWW merge reads this exact field to decide which copy of
 * index.json is newer, so a store save without a fresh stamp is a save that can
 * lose to a stale copy (2026-08-30: a replica's older index.json won the merge
 * and flipped a read letter back to unread).
 */
async function withStore<R>(fn: (store: LetterStoreFile) => R): Promise<R> {
  return (await withStoreStamped(fn)).out;
}

/** withStore, also returning the content clock this write stamped. */
async function withStoreStamped<R>(fn: (store: LetterStoreFile) => R): Promise<{ out: R; stamp: string }> {
  let out!: R;
  let stamp = '';
  // What folds wrote, kept beside the index through an older Walnut's rewrite (fold-keep.ts).
  const keep = await readFoldKeep(INBOX_DIR);
  let next: FoldKeep | null = null;
  const apply = (raw: unknown): LetterStoreFile => {
    const store = normalizeStore(raw);
    restoreFolds(store, keep);
    withOrigins(store);
    out = fn(store);
    stamp = new Date().toISOString();
    store.lastUpdated = stamp;
    store.foldsKept = true;
    next = foldKeepOf(store);
    return store;
  };
  try {
    await updateJsonFile<unknown>(INDEX_FILE, null, apply);
  } catch (err) {
    if (!(err instanceof Error) || !/Failed to parse/.test(err.message)) throw err;
    // Corrupt index: move it aside for forensics, then retry against the fresh
    // fallback so the caller's write still lands (same net as the notif store).
    log.notif.warn('human-inbox: corrupt index — resetting', { error: errMsg(err) });
    try { fs.renameSync(INDEX_FILE, `${INDEX_FILE}.corrupt`); } catch { /* already gone */ }
    await updateJsonFile<unknown>(INDEX_FILE, null, apply);
  }
  // Assigned inside the callback, so read back through a cast (TS keeps its `null` narrowing).
  const written = next as FoldKeep | null;
  if (written) {
    try { await writeFoldKeep(INBOX_DIR, keep, written); } catch (err) {
      log.notif.warn('human-inbox: could not keep the folds beside the index', { error: errMsg(err) });
    }
  }
  for (const cb of storeWriteListeners) {
    try { cb(); } catch { /* one listener never stops the others */ }
  }
  return { out, stamp };
}

// --- For the leader's inbox copy (replication/kinds/inbox.ts) ---
const storeWriteListeners = new Set<() => void>();

/** Called after every write of the letter index by this process (a body is written before its index row). Returns the stop. */
export function onLetterStoreWritten(cb: () => void): () => void {
  storeWriteListeners.add(cb);
  return () => { storeWriteListeners.delete(cb); };
}

/**
 * The index as stored, in its order (the inbox copy's leader rows). The leader
 * passes `readErrors: 'throw'`: an index it failed to read is not an empty inbox,
 * and the copy round then skips the inbox instead of removing the host's letters.
 */
export async function readLetterIndexForReplica(opts: { readErrors?: 'fallback' | 'throw' } = {}): Promise<LetterRecord[]> {
  noteInboxRead();
  return withOrigins(await normalizedIndex(await readIndexRaw(INDEX_FILE, opts))).letters;
}

// ── Ids + body files ──

function generateId(): string {
  // randomBytes, not Math.random().toString(36): the latter can yield a 1-char
  // suffix ("0.5" → "5"), and the id shape is load-bearing (it names a file).
  return `lt-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

/** Thread text lives in the index, so bound it — the rich body is a file. */
const THREAD_TEXT_MAX_CHARS = 4_000;

/**
 * The shape rules of a new letter (letter-check.ts), shared with the daemon's offline
 * host. Its caps on actions and task refs are index-resident field caps: bodies are
 * files, but actions, task refs and thread text live IN index.json, which every letter
 * operation (and every panel refresh) reads, parses and rewrites on the server's single
 * event loop. Without them, one send under the express body limit could leave a multi-MB
 * index behind that only hand-editing could undo (archive is not a delete).
 */
const letterCheck = createLetterCheck();

/** Keep newlines (a reply is prose); truncatePreview would flatten them. */
export function boundThreadText(text: string): string {
  return text.length > THREAD_TEXT_MAX_CHARS ? text.slice(0, THREAD_TEXT_MAX_CHARS) : text;
}

function requireValidId(id: string): string {
  if (typeof id !== 'string' || !LETTER_ID_RE.test(id)) throw invalid(`Invalid letter id: ${id}`);
  return id;
}

function bodyExt(format: 'html' | 'markdown'): 'html' | 'md' {
  return format === 'html' ? 'html' : 'md';
}

function assertBodyBytes(bytes: number, field: string): void {
  const max = letterFieldMaxBytes(field);
  if (bytes > max) {
    throw invalid(
      `${field} is ${bytes} bytes, over the ${max}-byte letter cap — `
      + 'link a file instead of inlining a big artifact',
    );
  }
}

function assertBodySize(body: string, field: string): void {
  assertBodyBytes(Buffer.byteLength(body, 'utf-8'), field);
}

async function writeBodyFile(fileName: string, content: string): Promise<void> {
  await fsp.mkdir(BODIES_DIR, { recursive: true });
  await fsp.writeFile(path.join(BODIES_DIR, fileName), content, 'utf-8');
}

/**
 * A body to store, from either lane: a string the caller inlined, or a ref to
 * bytes already streamed to staging. `bytes` is known for both, so the cap is
 * checked the same way whichever lane produced it.
 */
type BodySource =
  | { kind: 'inline'; text: string; bytes: number; hash: string }
  | { kind: 'staged'; ref: string; bytes: number; hash: string };

/** The hash of each body written lately, by its file's name, for the look at a send tried twice within seconds (duplicate-letter.ts). */
const bodyHashes = new BoundedCache<string>(200);

/** Resolve + size-check one body field pair (`html` or `htmlRef`, `markdown`). */
async function resolveBodySource(
  value: string | undefined,
  ref: string | undefined,
  field: string,
): Promise<BodySource> {
  if (typeof ref === 'string' && ref.length > 0) {
    // Staging failures are LETTER failures from every caller's point of view, so
    // they get translated rather than escaping as a 500: an expired ref is a 404
    // that says "upload it again", a path-shaped ref is a 400.
    let bytes: number;
    const hash = crypto.createHash('sha256');
    try {
      const staged = await statStagedBody(ref);
      bytes = staged.bytes;
      assertBodyBytes(bytes, field);
      for await (const chunk of fs.createReadStream(staged.path)) hash.update(chunk as Buffer);
    } catch (err) {
      const e = err as { name?: string; code?: string; status?: number; message?: string };
      if (e?.name === 'StagedBodyError') {
        throw new LetterError(
          String(e.message),
          e.code === 'not_found' ? 'not_found' : 'invalid',
          typeof e.status === 'number' ? e.status : 400,
        );
      }
      throw err;
    }
    return { kind: 'staged', ref, bytes, hash: hash.digest('hex') };
  }
  const text = value as string;
  const bytes = Buffer.byteLength(text, 'utf-8');
  assertBodyBytes(bytes, field);
  return { kind: 'inline', text, bytes, hash: crypto.createHash('sha256').update(text).digest('hex') };
}

/**
 * Refuse a letter or reply that holds a credential (letter-credentials.ts): every text
 * field the sender wrote, and a staged body's bytes. Before anything is written.
 */
async function refuseCredentials(input: object, source: BodySource | null, what: 'letter' | 'reply'): Promise<void> {
  const { credentialsInLetter, credentialRefusal } = await import('./letter-credentials.js');
  const staged = source?.kind === 'staged'
    ? { field: 'html', text: await fsp.readFile((await statStagedBody(source.ref)).path, 'utf-8') }
    : undefined;
  const found = await credentialsInLetter(input, staged);
  if (found.length > 0) throw new LetterError(credentialRefusal(found, what), 'credential', 400);
}

/** Enough of a staged body for derivePreview, which stops at 8000 chars anyway. */
const PREVIEW_PEEK_BYTES = 64 * 1024;

async function peekStagedBody(ref: string): Promise<string> {
  const { path: p } = await statStagedBody(ref);
  const fh = await fsp.open(p, 'r');
  try {
    const buf = Buffer.alloc(PREVIEW_PEEK_BYTES);
    const { bytesRead } = await fh.read(buf, 0, PREVIEW_PEEK_BYTES, 0);
    return buf.subarray(0, bytesRead).toString('utf-8');
  } finally {
    await fh.close().catch(() => {});
  }
}

/** Put a resolved body at its final name. Staged bodies MOVE (never copied up). */
async function commitBodySource(fileName: string, source: BodySource): Promise<void> {
  if (source.kind === 'inline') {
    await writeBodyFile(fileName, source.text);
    return;
  }
  await fsp.mkdir(BODIES_DIR, { recursive: true });
  await takeStagedBody(source.ref, path.join(BODIES_DIR, fileName));
}

/** What statLetterBody knows about one body document. */
export interface LetterBodyStat {
  path: string;
  /** Size on THIS box's disk, right now. */
  bytes: number;
  mtimeMs: number;
  format: 'html' | 'markdown';
  /**
   * Size the sender recorded in the index, or null for a letter written before
   * that was stamped. A box holding only a copy of the body (a cloud replica,
   * whose blob arrives over git-sync) compares `bytes` against this to tell a
   * complete copy from a half-synced one — see serveLetterBody.
   */
  recordedBytes: number | null;
}

/**
 * Stat a letter's body document without reading it — what the streaming route
 * needs to answer a Range, and what getLetter needs to decide whether to inline.
 * `turn` selects a thread entry's rich body instead of the letter's own.
 */
export async function statLetterBody(
  id: string,
  turn?: number,
  dir = INBOX_DIR,
): Promise<LetterBodyStat | null> {
  if (typeof id !== 'string' || !LETTER_ID_RE.test(id)) return null;
  const record = await readLetterRecord(id, dir);
  if (!record) return null;

  let fileName: string;
  let format: 'html' | 'markdown';
  let recordedBytes: number | null;
  if (turn === undefined) {
    format = record.bodyFormat;
    fileName = `${record.id}.${bodyExt(format)}`;
    recordedBytes = typeof record.bodyBytes === 'number' ? record.bodyBytes : null;
  } else {
    const entry = record.thread[turn];
    if (!entry?.bodyFile || !entry.bodyFormat) return null;
    format = entry.bodyFormat;
    fileName = entry.bodyFile;
    recordedBytes = typeof entry.bodyBytes === 'number' ? entry.bodyBytes : null;
  }
  // Same traversal guard as readBodyFile: the name came off a JSON index another
  // process wrote, so it is untrusted input even though we produced it.
  if (!BODY_FILE_RE.test(fileName)) {
    log.notif.warn('human-inbox: refusing suspicious body file name', { fileName });
    return null;
  }
  const full = path.join(dir === INBOX_DIR ? BODIES_DIR : path.join(dir, 'bodies'), fileName);
  try {
    const st = await fsp.stat(full);
    if (!st.isFile()) return null;
    return { path: full, bytes: st.size, mtimeMs: st.mtimeMs, format, recordedBytes };
  } catch {
    return null;
  }
}

/**
 * Is the body document on THIS box's disk EXACTLY the document that was sent?
 *
 * Only interesting where the file is a COPY: on a cloud replica the blob arrives
 * over git-sync, so it can be absent (not pulled yet), short, or LONGER than what
 * was sent. Both wrong sizes have to fail, which is why this is `===` and not
 * `>=`: short is a half-synced file (a cut-off page, a truncated `<audio>`), and
 * long is a file something appended to — most plausibly git conflict markers,
 * which the sync's marker self-heal only repairs for JSON, so a markdown body
 * would keep them. Serving either as the document reads as a corrupt letter,
 * while relaying costs nothing but a round trip and returns the primary's clean
 * copy. Exact equality is safe because a body is written once, or again at another
 * size (rewriteOpenLetter), and `recordedBytes` is the length of its latest text.
 *
 * Unknown recorded size (a letter written before the stamp existed) counts as
 * complete: there is nothing to compare against, and a present file is the only
 * evidence available.
 */
export function bodyStatIsComplete(stat: LetterBodyStat): boolean {
  return stat.recordedBytes === null || stat.bytes === stat.recordedBytes;
}

/**
 * Read one slice of a body document. The bounded primitive both chunked lanes
 * sit on (the replica's bridge relay, and any future incremental reader), so
 * nothing anywhere has to hold a 100MB body to serve part of it. `dir`: another
 * inbox in the same layout (the companion's copy, replica-state.ts bodySourceDir).
 */
export async function readLetterBodyRange(
  id: string,
  opts: { turn?: number; start?: number; length: number; dir?: string },
): Promise<{ data: Buffer; bytesRead: number; fileSize: number; eof: boolean; format: 'html' | 'markdown' } | null> {
  const stat = await statLetterBody(id, opts.turn, opts.dir);
  if (!stat) return null;
  const start = Math.max(0, Math.trunc(opts.start ?? 0));
  if (start >= stat.bytes) {
    return { data: Buffer.alloc(0), bytesRead: 0, fileSize: stat.bytes, eof: true, format: stat.format };
  }
  const toRead = Math.min(Math.max(1, Math.trunc(opts.length)), stat.bytes - start);
  const fh = await fsp.open(stat.path, 'r');
  try {
    const buf = Buffer.alloc(toRead);
    const { bytesRead } = await fh.read(buf, 0, toRead, start);
    return {
      data: buf.subarray(0, bytesRead),
      bytesRead,
      fileSize: stat.bytes,
      eof: start + bytesRead >= stat.bytes,
      format: stat.format,
    };
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * Read a body file by NAME. The name is matched against BODY_FILE_RE first: it
 * comes off a JSON index that another process wrote, so treating it as a path
 * would be a traversal hole (`../../config.yaml`).
 */
async function readBodyFile(fileName: string, dir = INBOX_DIR): Promise<string | null> {
  if (!BODY_FILE_RE.test(fileName)) {
    log.notif.warn('human-inbox: refusing suspicious body file name', { fileName });
    return null;
  }
  try {
    return await fsp.readFile(path.join(dir === INBOX_DIR ? BODIES_DIR : path.join(dir, 'bodies'), fileName), 'utf-8');
  } catch {
    return null;
  }
}

function missingBodyNote(format: 'html' | 'markdown'): string {
  return format === 'html'
    ? '<p><em>This letter\'s body file is missing.</em></p>'
    : '_This letter\'s body file is missing._';
}

/** The letters' masked subjects and previews, for credential-originals.ts to redo when the rule changes. */
export const letterMaskedStore: MaskedStore = {
  kind: 'letter',
  fields: { subject: 'letter-subject', textPreview: 'free' },
  async *scan() {
    for (const l of (await readStore()).letters) {
      if (l.subject) yield { key: l.id, field: 'subject', live: l.subject };
      if (l.textPreview) yield { key: l.id, field: 'textPreview', live: l.textPreview };
    }
  },
  async write(key, field, expected, next) {
    return withStore((store) => {
      const l = store.letters.find((r) => r.id === key);
      const f = field as 'subject' | 'textPreview';
      if (!l || l[f] !== expected) return false;
      l[f] = next;
      return true;
    });
  },
};

// ── Events ──

function emitLetterEvent(
  record: LetterRecord,
  kind: 'new' | 'reply',
  textPreview: string,
  quiet = false,
): void {
  // The notification bridge is installed HERE, not in server.ts: this store is
  // the only producer of letter events, so "the store is in use" is exactly when
  // the envelope bridge has to exist. Idempotent, and it must run before the emit
  // below or the first letter would never get an envelope.
  ensureLetterBridge();
  bus.emit(
    EventNames.HUMAN_INBOX_LETTER,
    {
      letterId: record.id,
      subject: record.subject,
      type: record.type,
      textPreview,
      senderSessionId: record.sender.sessionId,
      senderTitle: record.sender.sessionTitle,
      ...(record.sender.taskId ? { senderTaskId: record.sender.taskId } : {}),
      ...(record.origin ? { originKind: record.origin.kind, originName: record.origin.name } : {}),
      // No host when the sender's record could not be read: never filled in as `local`.
      ...(record.sender.host !== undefined ? { host: record.sender.host } : {}),
      kind,
      ...(quiet ? { quiet: true } : {}),
    },
    ['*'],
    { source: 'human-inbox' },
  );
}

// ── Public API ──

/**
 * How a letter written elsewhere keeps what it was given there: a session's letter a
 * host saved while the server was away, sent when this Mac drains it
 * (offline-merge/apply-letter.ts). No other caller passes these.
 */
export interface SendLetterOptions {
  /** The id the host gave the session. A taken id gets a new one. */
  id?: string;
  /** When it was written (epoch ms, on this server's clock); never later than now. */
  createdAt?: number;
  /** The journal op it came from: a second send of it answers the letter already sent. */
  opKey?: string;
  /** Sent while the user is away from the sender's chat (away-thread.ts). */
  awayThread?: AwayThreadMark;
  /** No phone push for it (away-thread.ts: the absence already buzzed, still unread; battery-alert.ts: it notifies itself). */
  quiet?: boolean;
  /**
   * A session's send (letter-ops.ts): a second try of the letter it just sent is refused, checked
   * under the write lock so two sends at once cannot both pass (duplicate-letter.ts). Never with `opKey`: a journal replay is never refused.
   */
  refuseDuplicate?: boolean;
}

/** The store's own check of a new letter (subject, type, one body, buttons only on a decision). */
export function checkLetterShape(input: Record<string, unknown>): { ok: true } | { ok: false; message: string } {
  const r = letterCheck.shape(input);
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}

/** The open letters an org node sent while the user was away from its chat (away-thread.ts). */
export async function awayLettersOf(taskId: string): Promise<LetterRecord[]> {
  if (!taskId) return [];
  return (await readStore()).letters.filter(l => l.awayThread?.taskId === taskId && !l.archived);
}

/** Every letter this sender sent, archived ones too (duplicate-letter.ts `senderKey`). */
export async function lettersOfSender(sender: LetterRecord['sender']): Promise<LetterRecord[]> {
  const key = senderKey(sender);
  if (!key) return [];
  return (await readStore()).letters.filter(l => senderKey(l.sender) === key);
}

/**
 * The letters these op keys sent, by op key, in one read of the index; a key with none is absent.
 * An index that cannot be read throws (readStore answers an empty store), so a caller never takes
 * an unreadable index for "no letter".
 */
export async function findLetterIdsByOps(opKeys: readonly string[]): Promise<Map<string, string>> {
  const wanted = new Set(opKeys.filter(Boolean));
  const found = new Map<string, string>();
  if (wanted.size === 0) return found;
  const byOp = letterOpIndex(await readIndexRaw(INDEX_FILE, { readErrors: 'throw' }));
  for (const opKey of wanted) {
    // The last letter an op key names, as before (a full pass kept overwriting).
    const letter = lettersOf(byOp.get(opKey)).at(-1);
    if (letter) found.set(opKey, letter.id);
  }
  return found;
}

/**
 * The index's raw entries by op key (`createdByOp`), in index order: built once per version of the
 * file (readIndexRaw shares one frozen parse per version), so a lookup by op key normalizes only the
 * entries that carry it. 2026-11-28: the budget-letters sweep asked once per paused budget every 30 s,
 * and each ask normalized the whole inbox (about 20 ms per ask with 3,000 letters on clouddev).
 */
const opIndexes = new WeakMap<object, Map<string, unknown[]>>();
function letterOpIndex(raw: unknown): Map<string, unknown[]> {
  if (!raw || typeof raw !== 'object') return new Map();
  const kept = opIndexes.get(raw);
  if (kept) return kept;
  const byOp = new Map<string, unknown[]>();
  const parsed = raw as { version?: unknown; letters?: unknown };
  // The shape normalizeStore takes; anything else reads as an empty store there too.
  if (parsed.version === 1 && Array.isArray(parsed.letters)) {
    for (const entry of parsed.letters) {
      const op = entry && typeof entry === 'object' ? (entry as { createdByOp?: unknown }).createdByOp : undefined;
      if (typeof op !== 'string' || !op) continue;
      const list = byOp.get(op);
      if (list) list.push(entry); else byOp.set(op, [entry]);
    }
  }
  opIndexes.set(raw, byOp);
  return byOp;
}
/** These raw entries' letters, as readStore gives them (normalized, with their origin). */
function lettersOf(entries: unknown[] | undefined): LetterRecord[] {
  return entries ? withOrigins(normalizeStore({ version: 1, letters: entries })).letters : [];
}

/** Read older letter scopes before admission. A failed read is retried, never "no prior ask". */
async function credentialCandidates(ask: import('./credential-ask.js').CredentialAsk): Promise<Map<string, import('./credential-ask.js').CredentialAsk>> {
  const raw = await readIndexRaw(INDEX_FILE, { readErrors: 'throw' });
  const letters = (await normalizedIndex(raw)).letters.filter(l => !l.archived || (ask.expiresAt !== undefined && !!l.createdByOp));
  const context = await credentialAskContext();
  const out = new Map<string, import('./credential-ask.js').CredentialAsk>();
  for (const letter of letters) {
    const scope = await storedCredentialAskOf(letter, context);
    if (scope) out.set(letter.id, scope);
  }
  return out;
}

/**
 * A letter's scope under the lock: its latest expiries and folds as stored now, with the machine
 * names the snapshot read before the lock resolved (an alias becomes its machine). A scope that
 * gained a machine since the snapshot is taken as stored.
 */
function lockedScope(locked: CredentialAsk | undefined, snapshot: CredentialAsk): CredentialAsk {
  if (!locked) return snapshot;
  const hosts = credentialScopes(snapshot).map(s => s.host);
  const scopes = credentialScopes(locked);
  if (scopes.length !== hosts.length) return locked;
  const [own, ...also] = scopes.map((s, i) => ({ ...s, host: hosts[i]! }));
  return { ...own!, ...(also.length ? { also } : {}) };
}

/** Existing credential request from any sender, including old letters without typed metadata. */
export async function findLetterForCredential(ask: import('./credential-ask.js').CredentialAsk): Promise<LetterRecord | null> {
  const scopes = await credentialCandidates(ask);
  const letters = (await readStore()).letters.map(l => ({ ...l, ...(scopes.has(l.id) ? { credentialAsk: scopes.get(l.id) } : {}) }));
  return findCredentialLetter(ask, letters) ?? null;
}

/** The letter a journal op already sent (`createdByOp`), or null. */

export async function findLetterByOp(opKey: string): Promise<LetterRecord | null> {
  if (!opKey) return null;
  let raw: unknown;
  // As readStore: an index that cannot be read is an empty store.
  try { raw = await readIndexRaw(INDEX_FILE); } catch (err) {
    log.notif.warn('human-inbox: failed to read index', { error: errMsg(err) });
    return null;
  }
  const letter = lettersOf(letterOpIndex(raw).get(opKey))[0] ?? null;
  // An alert's close finds its letter here: what an older Walnut dropped from it is filled first.
  if (letter && (raw as { foldsKept?: unknown } | null)?.foldsKept !== true) restoreFold(letter, await readFoldKeep(INBOX_DIR));
  return letter;
}

/**
 * Write an open letter's title and document again in place, as `make` says (null: leave it): no turn, no
 * unread mark, no notice of its own. True when something changed.
 */
export async function rewriteOpenLetter(id: string, make: (letter: LetterRecord, read: (bodyFile?: string) => Promise<string>) => Promise<{ subject: string; body: string } | null>): Promise<boolean> {
  return withWriteLock(async () => {
    const letter = await readLetterRecord(id);
    if (!letter || letter.archived) return false;
    const file = `${id}.${bodyExt(letter.bodyFormat)}`;
    const read = (name = file) => (BODY_FILE_RE.test(name) ? fsp.readFile(path.join(BODIES_DIR, name), 'utf-8') : Promise.resolve(''));
    const [old, next] = [await read(), await make(letter, read)];
    if (!next) return false;
    // A box that holds a copy tells an old document by its size (serveLetterBody), so a new one never has the size of the one before.
    const body = next.body !== old && Buffer.byteLength(next.body) === letter.bodyBytes ? `${next.body}\n` : next.body;
    const bodyBytes = Buffer.byteLength(body);
    if (body === old && next.subject === letter.subject && bodyBytes === letter.bodyBytes) return false;
    assertBodySize(body, 'markdown');
    const preview = previewSourceOf(letter.bodyFormat === 'html' ? { html: body } : { markdown: body });
    // Put in place whole: a kill or a full disk mid-write never leaves half the letter's words.
    if (body !== old) await writeTextFile(path.join(BODIES_DIR, file), body);
    await withStore((store) => {
      const kept = store.letters.find((l) => l.id === id);
      if (!kept) return;
      kept.subject = keepMasked({ kind: 'letter', key: id, field: 'subject' }, next.subject, 'letter-subject');
      kept.bodyBytes = bodyBytes;
      if (preview) kept.textPreview = keepMasked({ kind: 'letter', key: id, field: 'textPreview' }, preview.source, preview.how);
    });
    return true;
  });
}

/** Walnut's own sign-in letter says what it asks now, once that changed (sign-in-refresh.ts): its title, or null. */
async function refreshSignIn(id: string): Promise<string | null> {
  return (await import('./sign-in-refresh.js')).refreshSignInLetter(id).catch((err) => {
    log.notif.warn('human-inbox: a sign-in letter was not written again for what it asks now', { letterId: id, error: errMsg(err) });
    return null;
  });
}

/** How a letter with nothing left to ask closes: archived, or settled with a reason; null: it stays as it is. */
export type SignInClose = (letter: LetterRecord) => { archive: true } | { settle: string; by?: LetterAnsweredBy } | null;

/**
 * Take what `done` renewed out of an open letter's sign-in ask (credentialAskLeft), and close the
 * letter as `close` says when nothing is left: one write, so an ask that joins meanwhile is either in
 * what is left or finds the letter closed. `kept`: nothing would be left and `close` keeps it (only
 * `signInDoneAt` is written); `unchanged`: it asks none of it.
 */
export async function narrowSignIn(id: string, done: RenewedSignIn | undefined, close: SignInClose): Promise<'narrowed' | 'unchanged' | 'archived' | 'settled' | 'kept' | 'gone'> {
  const did = await withWriteLock(() => withStore((store) => {
    const kept = store.letters.find((l) => l.id === id);
    if (!kept || kept.archived || !kept.credentialAsk) return 'gone' as const;
    const left = credentialAskLeft(kept.credentialAsk, done);
    if (!left) {
      const how = close(kept);
      if (!how) { kept.signInDoneAt ??= Date.now(); return 'kept' as const; }
      // An answered letter keeps its answer as the record (settleLetter).
      if ('archive' in how || kept.answered) { setArchivedFlag(kept, true); return 'archived' as const; }
      settleOne(kept, settleReason(how.settle), how.by);
      return 'settled' as const;
    }
    if (JSON.stringify(credentialScopes(left)) === JSON.stringify(credentialScopes(kept.credentialAsk))) return 'unchanged' as const;
    noteSignInsAsked(kept);
    kept.credentialAsk = left;
    return 'narrowed' as const;
  }));
  if (did === 'archived' || did === 'settled') announceSettled([id]);
  if (did === 'narrowed') await refreshSignIn(id);
  return did;
}

/**
 * Close the letter an alert sent or joined once its matter is over (op `opKey`; `letterId` when the
 * alert holds one; `done`: the machine and credential kinds it saw renewed). Every alert closes its
 * letters here, one rule for all (2026-12-21 reviews):
 *   - Another sender's letter, when the alert names no `done` (not a sign-in; an older Walnut let one
 *     join): kept, it may say more.
 *   - A letter that still asks for something else (credentialAskLeft: another machine, another kind
 *     of this one) is narrowed to what is left and stays open, whoever sent it: nobody else is told
 *     to ask again. An alert that cannot say what it saw done keeps another sender's such letter.
 *   - Otherwise its own letter nobody joined is archived; any other is settled with `reason`, so
 *     the other senders that joined it (and findCredentialLetter) read it closed by a rule, never
 *     as the user having seen it.
 */
export async function archiveAlertLetter(
  ref: { letterId?: string; opKey: string },
  opts: { done?: { host: string; kinds?: readonly CredentialKind[] }; reason: string },
): Promise<'archived' | 'settled' | 'narrowed' | 'kept' | 'none'> {
  let letter = ref.letterId ? await getLetter(ref.letterId, { deferBodies: true }) : await findLetterByOp(ref.opKey);
  // Its letter is gone or closed while a letter that took its op (letter-fold.ts) is open: that one is
  // the letter its close is about now.
  if (!letter || letter.archived) {
    const moved = letterJoinedBy(ref.opKey, (await readStore()).letters);
    if (moved && !moved.archived) letter = moved;
  }
  if (!letter || letter.archived) return 'none';
  const own = letter.createdByOp === ref.opKey;
  const ask = letter.credentialAsk;
  // Not its own, and it cannot say what it saw done: never its to close, whatever the letter asks
  // (2026-12-21 review: a battery close settled an agent's letter that also asked a sign-in).
  if (!own && !opts.done) return 'kept';
  if (ask) {
    const did = await narrowSignIn(letter.id, opts.done, (l) => (own && !l.joinedOps?.length ? { archive: true } : { settle: opts.reason }));
    if (did !== 'gone') return did === 'unchanged' ? 'narrowed' : did;
    return 'none';
  }
  if ((own && !letter.joinedOps?.length) || letter.answered) {
    await setArchived(letter.id, true);
    return 'archived';
  }
  await settleLetter(letter.id, { reason: opts.reason });
  return 'settled';
}

/**
 * Persist a new letter: body to its own file, envelope to the index.
 *
 * Validation is deliberately strict (a letter is a document a human will read
 * blind on a phone): non-empty subject, a known type, EXACTLY one body format,
 * and buttons only on the one type that means "I need a decision" (letter-check.ts).
 */
export async function sendLetter(input: NewLetter, opts: SendLetterOptions = {}): Promise<LetterRecord> {
  return (await sendLetterOnce(input, opts)).letter;
}

/**
 * What a send made. Every way it can land is named, so a caller can never read a letter it did not
 * just write as its own (joined-letter.ts): a new letter, the same op's letter again (`sameOp`, a
 * drain that runs twice sends once: nothing written, no event), or another letter it joined.
 */
export type LetterSent =
  | { letter: LetterRecord; duplicate: false; sameOp?: undefined; joined?: undefined }
  | { letter: LetterRecord; duplicate: true; sameOp: true; joined?: undefined }
  | { letter: LetterRecord; duplicate: true; sameOp?: undefined; joined: JoinedLetter };

/** sendLetter, also saying how it landed (LetterSent). */
export async function sendLetterOnce(
  input: NewLetter,
  opts: SendLetterOptions = {},
): Promise<LetterSent> {
  const checked = letterCheck.shape(input as unknown as Record<string, unknown>);
  if (!checked.ok) throw invalid(checked.message);
  const { subject, lane, format: bodyFormat } = checked.shape;
  const actions = input.actions;
  const credentialAsk = await resolveCredentialAsk(input);
  const oldScopes = credentialAsk ? await credentialCandidates(credentialAsk) : new Map();
  const opKey = typeof opts.opKey === 'string' && opts.opKey ? opts.opKey : undefined;
  if (opKey) {
    const first = await findLetterByOp(opKey);
    if (first) return { letter: first, duplicate: true, sameOp: true };
  }
  // The inbox takes an info letter only when the user asked for it (info-letter-rule.ts): the one
  // check every sender meets, whatever path it came by.
  if (!passesInfoRule(input)) throw new LetterError(INFO_NOT_INBOX_MESSAGE, 'info_not_inbox', 409);

  let items: NewLetter['items'];
  try { items = validateNewItems(input.items, { items: [], thread: [], actions }); }
  catch (error) { throw invalid(errMsg(error)); }
  if (items?.length) {
    const { storedPairReceipts } = await import('./item-ledger.js');
    const { resolveInboxSource } = await import('./item-source-registry.js');
    for (const item of items) {
      item.receipts = await storedPairReceipts(item.source.account, item.source.message);
      if (item.readObservation) {
        const trusted = await resolveInboxSource(item.source).catch(() => undefined);
        if (trusted?.readObservation) item.readObservation = trusted.readObservation;
        else delete item.readObservation;
      }
    }
  }
  const bodySource = await resolveBodySource(
    lane === 'markdown' ? input.markdown : input.html,
    lane === 'html_ref' ? str(input.htmlRef ?? input.html_ref ?? '') : undefined,
    bodyFormat,
  );
  await refuseCredentials(input, bodySource, 'letter');
  // The preview only ever reads the first few thousand chars (derivePreview), so
  // a staged body is peeked at rather than loaded — the whole point of the lane.
  const previewSource = bodySource.kind === 'inline'
    ? bodySource.text
    : await peekStagedBody(bodySource.ref);

  let id = generateId();
  if (typeof opts.id === 'string' && LETTER_ID_RE.test(opts.id)) {
    // Checked before the body is written: a body file is named by its letter's id.
    if (await readLetterRecord(opts.id)) {
      log.notif.warn('human-inbox: the given letter id is taken; the letter gets a new one', { givenId: opts.id, letterId: id, opKey });
    } else {
      id = opts.id;
    }
  }
  const createdAt = typeof opts.createdAt === 'number' && Number.isFinite(opts.createdAt) && opts.createdAt > 0
    ? Math.min(Math.round(opts.createdAt), Date.now())
    : Date.now();
  const refs = letterCheck.taskRefs(input.taskRefs ?? input.task_refs);
  // Both kept with their source for a better rule (credential-originals.ts); derivePreview's answer.
  const previewSrc = previewSourceOf({ text: input.text, ...(bodyFormat === 'html' ? { html: previewSource } : { markdown: previewSource }) });
  const record: LetterRecord = {
    id,
    subject: keepMasked({ kind: 'letter', key: id, field: 'subject' }, subject, 'letter-subject'),
    type: input.type,
    bodyFormat,
    textPreview: previewSrc ? keepMasked({ kind: 'letter', key: id, field: 'textPreview' }, previewSrc.source, previewSrc.how) : '',
    sender: normalizeSender(input.sender),
    createdAt,
    read: false,
    pinned: input.pin === true,
    archived: false,
    // Recorded from the source, not from a later stat: this is the number a box
    // that only holds a COPY of the body compares its own file against.
    bodyBytes: bodySource.bytes,
    thread: [],
    ...(actions ? { actions: actions.map(a => ({ ...a })) } : {}),
    ...(items ? { items } : {}),
    // Bounded, not rejected: task refs are a courtesy (pills under the body),
    // so a chatty caller loses the tail instead of losing the whole letter.
    ...(refs.length > 0 ? { taskRefs: refs } : {}),
    ...(opKey ? { createdByOp: opKey } : {}),
    ...(opts.awayThread ? { awayThread: { ...opts.awayThread } } : {}),
    ...(credentialAsk ? { credentialAsk, credentialNamed: true as const } : {}),
  };
  record.origin = originOf(record);

  // Body first: an index entry pointing at a file that was never written would
  // read as a corrupt letter. A body file with no index entry is invisible junk.
  const bodyFile = path.join(BODIES_DIR, `${id}.${bodyExt(bodyFormat)}`);
  await commitBodySource(`${id}.${bodyExt(bodyFormat)}`, bodySource);
  bodyHashes.set(`${id}.${bodyExt(bodyFormat)}`, bodySource.hash);
  // The words Walnut adds itself (a moved alert's close, a full letter's pointer) are in the user's language.
  const lang = await walnutLetterLanguage().catch(() => 'en' as const);
  // A letter that already names as many machines as it holds, told where this ask went instead.
  let fullLetter: LetterRecord | null = null;
  let first: LetterRecord | null = null;
  // Set when `first` is not this op's own letter but one this ask joined.
  let joined: JoinedLetter | null = null;
  // This send's words went into `first` as a new turn (the sign-in fold).
  let turnAdded = false;
  let stopsChanged = false;
  const addTurn = (kept: LetterRecord, text = record.textPreview) => {
    kept.read = false;
    kept.readAt = Date.now();
    kept.thread.push({ from: 'agent', text, at: Date.now(), sender: record.sender,
      bodyFile: `${id}.${bodyExt(bodyFormat)}`, bodyFormat, bodyBytes: bodySource.bytes });
    turnAdded = true;
  };
  try {
    await withWriteLock(() => withStore((store) => {
      // The same op sent meanwhile (checked again under the lock): keep that one.
      const sent = opKey ? store.letters.find(l => l.createdByOp === opKey) : undefined;
      if (sent) { first = { ...sent }; return; }
      // This op's send already went into another letter (letter-fold.ts): a retry adds nothing.
      const took = letterJoinedBy(opKey, store.letters);
      if (took) {
        first = { ...took };
        joined = joinedLetterOf(took, record.sender, false);
        return;
      }
      const credentialLetter = credentialAsk ? findCredentialLetter(credentialAsk, store.letters.map(l => ({
        ...l, ...(oldScopes.has(l.id) ? { credentialAsk: lockedScope(l.credentialAsk, oldScopes.get(l.id)!) } : {}),
      }))) : undefined;
      const full = credentialLetter && credentialAsk && credentialLetter.credentialAsk
        && credentialScopes(credentialAsk).some((s) => !credentialScopes(credentialAfterFold(credentialAsk, credentialLetter.credentialAsk!)).some((h) => h.host === s.host));
      const beyond = full ? credentialAskBeyond(credentialAsk!, credentialLetter!.credentialAsk!) : undefined;
      if (credentialLetter && beyond) {
        // Every machine it can hold is named already: what this ask adds is a letter of its own, and
        // the full letter says so in a turn, instead of dropping the machines it cannot take (Walnut
        // VP, 12-22). The machines the full letter names stay asked there alone.
        record.credentialAsk = beyond;
        fullLetter = store.letters.find(l => l.id === credentialLetter.id)!;
        // What it asks of the machines the full letter names folds there as ever (a newer expiry,
        // another kind), and the full letter knows this op took part of it.
        const within = credentialAskWithin(credentialAsk!, fullLetter.credentialAsk!);
        if (within) fullLetter.credentialAsk = credentialAfterFold(within, fullLetter.credentialAsk!);
        if (within) delete fullLetter.signInDoneAt;
        noteJoinedOp(fullLetter, opKey);
        fullLetter.thread.push({ from: 'agent', text: credentialFullNote(lang, beyond, record.subject), at: Date.now(), sender: record.sender });
      } else if (credentialLetter) {
        const kept = store.letters.find(l => l.id === credentialLetter.id)!;
        // An old ask with no expiry is not proof that this certificate was announced, and another
        // part of the machine's sign-in may need another step: that same thread gets the new words
        // once under the lock and notifies, instead of silently swallowing them.
        if (credentialAsk && credentialLetter.credentialAsk && credentialFoldAddsTurn(credentialAsk, credentialLetter.credentialAsk)) {
          kept.credentialAsk = credentialAfterFold(credentialAsk, credentialLetter.credentialAsk);
          delete kept.signInDoneAt;
          addTurn(kept);
        } else if (credentialAsk && credentialLetter.credentialAsk && credentialStopsChanged(credentialAsk, credentialLetter.credentialAsk)) {
          kept.credentialAsk = credentialAfterFold(credentialAsk, credentialLetter.credentialAsk);
          stopsChanged = true;
        }
        noteJoinedOp(kept, opKey);
        first = { ...kept };
        joined = joinedLetterOf(kept, record.sender, turnAdded, credentialAsk?.host);
        return;
      }
      if (opts.refuseDuplicate && !opKey) {
        const now = Date.now();
        const dup = findDuplicateLetter(record, store.letters, now, { own: bodySource.hash, of: (l) => bodyHashes.get(`${l.id}.${bodyExt(l.bodyFormat)}`) });
        if (dup) {
          log.notif.info('human-inbox: duplicate letter refused', { taskId: record.sender.taskId, senderSessionId: record.sender.sessionId, firstLetterId: dup.id });
          throw new LetterError(duplicateLetterMessage(dup, now), 'duplicate_letter', 409);
        }
      }
      store.letters.push(record);
    }));
  } catch (err) {
    await fsp.rm(bodyFile, { force: true }).catch(() => {});
    throw err;
  }
  if (first) {
    const kept: LetterRecord = first;
    if (kept.id !== id && !turnAdded) await fsp.rm(bodyFile, { force: true }).catch(() => {});
    if ((turnAdded || stopsChanged) && kept.credentialAsk) kept.subject = await refreshSignIn(kept.id) ?? kept.subject;
    if (turnAdded) emitLetterEvent(kept, 'reply', record.textPreview, opts.quiet === true);
    // No turn, so no event: the card is told here.
    else if (stopsChanged) void import('./sign-in-card.js').then((m) => m.syncSignInCard()).catch(() => {});
    // Assigned inside the locked callback, so read back through a cast (TS keeps its `null` narrowing).
    const into = joined as JoinedLetter | null;
    if (into) {
      log.notif.info('human-inbox: a send joined an open letter', {
        letterId: kept.id, why: into.why, yours: into.yours, turnAdded: into.turnAdded, ...(opKey ? { opKey } : {}),
        senderTaskId: record.sender.taskId, senderSessionId: record.sender.sessionId, letterTaskId: kept.sender.taskId,
      });
      return { letter: kept, duplicate: true, joined: into };
    }
    return { letter: kept, duplicate: true, sameOp: true };
  }

  log.notif.info('human-inbox: letter sent', {
    letterId: id, type: record.type, senderSessionId: record.sender.sessionId, host: record.sender.host,
    ...(opKey ? { opKey, createdAt } : {}),
  });
  if (fullLetter) {
    const told: LetterRecord = fullLetter;
    log.notif.info('human-inbox: a sign-in letter was full, so the ask is a letter of its own', { letterId: id, fullLetterId: told.id });
    // Its pointer is no news of its own: the new letter is.
    emitLetterEvent(told, 'reply', told.thread.at(-1)?.text ?? '', true);
  }
  emitLetterEvent(record, 'new', record.textPreview, opts.quiet === true);
  return { letter: record, duplicate: false };
}

/** Pinned first, then newest — what both the rail and the phone list want. */
export function sortLetters(letters: LetterRecord[]): LetterRecord[] {
  return [...letters].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return b.id.localeCompare(a.id);
  });
}

/** Freezes a letter made for sharing, all the way down: a reader that writes to one throws. */
function frozenDeep<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value as Record<string, unknown>)) frozenDeep(v);
    Object.freeze(value);
  }
  return value;
}
const openShared = new WeakMap<object, readonly LetterRecord[]>();

/**
 * The letters not archived, in listLetters' order, made once per version of the index and shared
 * by every caller (frozen): for the readers that only read, run on every status pass. A version is
 * the kept parse of the file (readIndexRaw), so a write is seen by the next read.
 *
 * 2026-12-07, the Mac: the status sync's letter read, its sign-in scan and the same-ask check
 * listed the whole inbox about 440 times in 31 minutes (letterListsBy), each one making all 806
 * letters afresh while the file changed a few times.
 *
 * `readErrors: 'throw'`: for a caller to whom "no letters" and "not readable" differ (sign-in-card.ts).
 */
export async function openLettersShared(opts: { readErrors?: 'throw' } = {}): Promise<readonly LetterRecord[]> {
  try {
    const raw = await readIndexRaw(INDEX_FILE, opts);
    const key = raw && typeof raw === 'object' ? raw : null;
    const hit = key ? openShared.get(key) : undefined;
    if (hit) return hit;
    noteInboxRead();
    const open = frozenDeep(sortLetters(withOrigins(await normalizedIndex(raw)).letters.filter((l) => !l.archived)));
    if (key) openShared.set(key, open);
    return open;
  } catch (err) {
    if (opts.readErrors === 'throw') throw err;
    log.notif.warn('human-inbox: failed to read index', { error: errMsg(err) });
    return [];
  }
}

/**
 * openLettersShared once every write already asked for has landed: what `listLetters({ archived: false })`
 * lists, for a look before a write under the lock ("does this task hold a letter?"). Each completed task
 * looked three times, each making all of the inbox afresh (2026-12-31: 49 tasks completed in two minutes).
 */
export function openLettersNow(): Promise<readonly LetterRecord[]> {
  return withWriteLock(() => openLettersShared());
}

/**
 * Envelopes only (the index carries no body content). `archived: true` returns
 * the archive instead of the feed; `unreadCount` always counts the LIVE feed, so
 * archiving an unread letter clears its badge.
 */
export async function listLetters(opts: { archived?: boolean } = {}): Promise<LetterList> {
  // Its readStore runs in the lock's closure, where the callers are lost: name them here.
  noteListLetters();
  const wantArchived = opts.archived === true;
  return withWriteLock(async () => {
    const { letters } = await readStore();
    return {
      letters: sortLetters(letters.filter(l => l.archived === wantArchived)),
      unreadCount: letters.filter(l => !l.archived && !l.read).length,
    };
  });
}

/** The record plus every body read off disk. Unknown id → null (route 404s). */
/**
 * One letter, with its documents.
 *
 * A body over `inlineMaxBytes` is DEFERRED rather than embedded: the reply
 * carries `bodyBytes` + `bodyUrl` and the reader streams the document from
 * `GET /api/v1/human-inbox/:id/body`. That is what lets the html cap be 100MB —
 * the size of a letter's media stops deciding the size of this JSON, so no hop
 * on the way to the phone ever has to frame the whole thing.
 *
 * Pass `inlineMaxBytes: Infinity` for a caller that genuinely wants the bytes in
 * process (the store's own tests, an export).
 */
export async function getLetter(
  id: string,
  opts: { inlineMaxBytes?: number; dir?: string; deferBodies?: boolean } = {},
): Promise<LetterDetail | null> {
  if (typeof id !== 'string' || !LETTER_ID_RE.test(id)) return null;
  const dir = opts.dir ?? INBOX_DIR;
  const record = await readLetterRecord(id, dir);
  if (!record) return null;
  // A replica that keeps no bodies (its choice): every body is the body route's, which asks the Mac.
  if (opts.deferBodies) {
    return {
      ...record,
      thread: record.thread.map((entry, turn) => (entry.bodyFile ? { ...entry, bodyDeferred: true, bodyUrl: letterBodyUrl(id, turn) } : { ...entry })),
      bodyDeferred: true,
      bodyUrl: letterBodyUrl(id),
    };
  }
  const inlineMax = opts.inlineMaxBytes ?? LETTER_INLINE_BODY_MAX_BYTES;

  const ownStat = await statLetterBody(id, undefined, dir);
  const deferOwn = ownStat !== null && ownStat.bytes > inlineMax;
  const body = deferOwn ? null : await readBodyFile(`${record.id}.${bodyExt(record.bodyFormat)}`, dir);

  const thread: LetterThreadEntry[] = [];
  for (const [turn, entry] of record.thread.entries()) {
    if (!entry.bodyFile) { thread.push({ ...entry }); continue; }
    const turnStat = await statLetterBody(id, turn, dir);
    if (turnStat !== null && turnStat.bytes > inlineMax) {
      thread.push({
        ...entry,
        bodyBytes: turnStat.bytes,
        bodyDeferred: true,
        bodyUrl: letterBodyUrl(id, turn),
      });
      continue;
    }
    const turnBody = await readBodyFile(entry.bodyFile, dir);
    thread.push(turnBody === null
      ? { ...entry, bodyMissing: true }
      // Recorded size stays when the file is gone: spreading `undefined` over it
      // would erase the one number a reader can check its own copy against.
      : { ...entry, body: turnBody, ...(turnStat ? { bodyBytes: turnStat.bytes } : {}) });
  }

  if (deferOwn) {
    return {
      ...record,
      thread,
      bodyBytes: ownStat.bytes,
      bodyDeferred: true,
      bodyUrl: letterBodyUrl(id),
    };
  }
  return {
    ...record,
    thread,
    body: body ?? missingBodyNote(record.bodyFormat),
    ...(ownStat ? { bodyBytes: ownStat.bytes } : {}),
    ...(body === null ? { bodyMissing: true } : {}),
  };
}

/** The streaming route for one document. Relative — the caller's own origin. */
export function letterBodyUrl(id: string, turn?: number): string {
  const base = `/api/v1/human-inbox/${encodeURIComponent(id)}/body`;
  return turn === undefined ? base : `${base}?turn=${turn}`;
}

/** Find-or-throw helper for the mutators, all of which run under the lock. */
function find(store: LetterStoreFile, id: string): LetterRecord {
  const record = store.letters.find(l => l.id === id);
  if (!record) throw notFound(id);
  return record;
}

/**
 * Move the read flag and stamp WHEN it moved. The ONE place `read` is assigned,
 * so the stamp cannot drift from the flag.
 *
 * `readAt` is the clock behind a read decision's grace window (a read but
 * unanswered decision stays open five minutes from this stamp: the task's own
 * status, the Org answer cards, the phone Inbox's Action needed chip), so
 * it has to be right on every flip, not only on the first read. The merge
 * between two copies of this file is still decided by the index's top-level
 * `lastUpdated`, never by this field. No stamp when the value is unchanged:
 * re-opening an already-read letter is not news, and must not restart the window.
 */
function setReadFlag(letter: LetterRecord, read: boolean, at?: number): void {
  if (letter.read === read) return;
  // A late write (a journaled turn, `at` = the human's moment) never undoes a newer change.
  if (at !== undefined && (letter.readAt ?? 0) > at) return;
  letter.read = read;
  letter.readAt = at ?? Date.now();
}

/**
 * The moment a late turn's read and unarchive take effect: the human's (a turn the cloud
 * companion journaled while the Mac was away, offline-merge/apply-inbox-reply.ts), never
 * later than now. Stamping them at the drain instead made a later flag the human set while
 * away (archive again, mark unread) read as superseded by the reply and dropped.
 */
function lateFlagsAt(at: unknown): number | undefined {
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? Math.min(at, Date.now()) : undefined;
}

/** `pinned` / `archived` with their change stamps, the same rule as setReadFlag. */
function setPinnedFlag(letter: LetterRecord, pinned: boolean): void {
  if (letter.pinned === pinned) return;
  letter.pinned = pinned;
  letter.pinnedAt = Date.now();
}

function setArchivedFlag(letter: LetterRecord, archived: boolean, reason?: LetterArchiveReason, at?: number): void {
  if (letter.archived === archived) return;
  if (at !== undefined && (letter.archivedAt ?? 0) > at) return;
  letter.archived = archived;
  letter.archivedAt = at ?? Date.now();
  // The reason belongs to this one archive: any other move of the flag drops it, and a settled
  // letter brought back to the inbox asks again.
  if (archived && reason) letter.archivedReason = reason;
  else delete letter.archivedReason;
  if (!archived) delete letter.settled;
}

/**
 * Append an agent turn to the thread.
 *
 * Flips the letter unread (the agent answered — that is news) and pulls it back
 * out of the archive, the way a new mail in a thread returns it to an inbox.
 */
/**
 * `refuseDuplicate`: a session's reply through the route or the relay; a second try of its
 * latest turn there is refused under the lock (duplicate-letter.ts).
 */
/**
 * `sender`: who wrote the turn, as the CALLER stamped it from a trusted source (the request's
 * session, a plugin's own id, Walnut itself). Never read from `input`: a body cannot name its writer.
 */
export async function agentReply(id: string, input: AgentReplyInput, opts: { quiet?: boolean; taskRefs?: unknown; refuseDuplicate?: boolean; sender?: LetterSender } = {}): Promise<LetterRecord> {
  requireValidId(id);
  const text = str(input?.text).trim();
  if (!text) throw invalid('text is required');
  assertBodySize(text, 'text');
  const htmlRef = str(input.htmlRef ?? input.html_ref ?? '');
  const hasHtml = typeof input.html === 'string' && input.html.length > 0;
  const hasHtmlRef = htmlRef.length > 0;
  const hasMarkdown = typeof input.markdown === 'string' && input.markdown.length > 0;
  if ([hasHtml, hasHtmlRef, hasMarkdown].filter(Boolean).length > 1) {
    throw invalid('pass at most one of html | html_ref | markdown');
  }
  const richFormat = hasMarkdown ? 'markdown' : 'html';
  const richSource = (hasHtml || hasHtmlRef || hasMarkdown)
    ? await resolveBodySource(
      hasMarkdown ? input.markdown : input.html,
      hasHtmlRef ? htmlRef : undefined,
      richFormat,
    )
    : null;
  await refuseCredentials(input, richSource, 'reply');

  let newItems: AgentReplyInput['items'];
  try { newItems = validateNewItems(input.items); } catch (error) { throw invalid(errMsg(error)); }
  if (newItems?.length) {
    const { storedPairReceipts } = await import('./item-ledger.js');
    const { resolveInboxSource } = await import('./item-source-registry.js');
    for (const item of newItems) {
      item.receipts = await storedPairReceipts(item.source.account, item.source.message);
      if (item.readObservation) {
        const trusted = await resolveInboxSource(item.source).catch(() => undefined);
        if (trusted?.readObservation) item.readObservation = trusted.readObservation;
        else delete item.readObservation;
      }
    }
  }
  // An archived Walnut letter whose matter is over (its kind's check, walnut-letters/sweep.ts) takes
  // the turn on its thread and stays archived: 2026-11-29, an agent's correction on a certificate
  // letter archived on renewal put it back in the inbox, unread, until it was closed by hand. Asked
  // before the lock: a check may read tasks or an alert. Under the lock it holds only for a letter
  // still archived.
  const before = await readLetterRecord(id, INBOX_DIR);
  const staysDone = before?.archived
    ? await (await import('./walnut-letters/sweep.js')).walnutLetterDoneReason(before).catch(() => null)
    : null;
  // The turn index names the body file, so it has to be assigned under the lock.
  let bodyFileToWrite: string | null = null;
  const record = await withWriteLock(() => withStore((store) => {
    const letter = find(store, id);
    try { if (newItems) assertItemIds(newItems, letter); }
    catch (error) { throw invalid(errMsg(error)); }
    if (opts.refuseDuplicate) {
      const now = Date.now();
      const dup = findDuplicateReply(letter, { text: boundThreadText(text), ...(richSource !== null ? { bodyBytes: richSource.bytes, body: richSource.hash } : {}) }, now, (file) => bodyHashes.get(file));
      if (dup) throw new LetterError(duplicateReplyMessage(letter.id, dup.at, now), 'duplicate_reply', 409);
    }
    const entry: ThreadEntry = {
      from: 'agent', text: boundThreadText(text), at: Date.now(), ...(newItems ? { items: newItems } : {}),
      // The turn's own writer, so its links open on that session's host, not the letter sender's.
      ...(opts.sender ? { sender: normalizeSender(opts.sender) } : {}),
    };
    if (richSource !== null) {
      bodyFileToWrite = `${letter.id}.r${letter.thread.length}.${bodyExt(richFormat)}`;
      entry.bodyFormat = richFormat;
      entry.bodyFile = bodyFileToWrite;
      entry.bodyBytes = richSource.bytes;
      bodyHashes.set(bodyFileToWrite, richSource.hash);
    }
    letter.thread.push(entry);
    // A folded update's task pills join the letter's (away-thread.ts).
    if (opts.taskRefs !== undefined) {
      const refs = letterCheck.taskRefs([...new Set([...(letter.taskRefs ?? []), ...letterCheck.taskRefs(opts.taskRefs)])]);
      if (refs.length) letter.taskRefs = refs;
    }
    if (staysDone && letter.archived) {
      log.notif.info('human-inbox: agent turn on a letter whose matter is over; it stays archived', { letterId: letter.id, why: staysDone });
    } else {
      setReadFlag(letter, false);
      setArchivedFlag(letter, false);
    }
    return { ...letter };
  }));
  if (bodyFileToWrite && richSource !== null) await commitBodySource(bodyFileToWrite, richSource);

  log.notif.info('human-inbox: agent replied', { letterId: id, turns: record.thread.length });
  // A turn on a letter that stayed archived (staysDone) buzzes nobody.
  emitLetterEvent(record, 'reply', truncatePreview(text), opts.quiet === true || record.archived === true);
  return record;
}

/** Persist an execution fact without changing reader flags or making another letter. */
export async function writeItemReceipt(id: string, itemId: string, receipt: InboxItemReceipt): Promise<void> {
  const { receiptSourcePairs } = await import('./item-ledger.js');
  const pairs = await receiptSourcePairs(receipt);
  await withWriteLock(() => withStore(store => {
    const letter = find(store, requireValidId(id));
    if (!allLetterItems(letter).some(i => i.id === itemId)) throw notFound(itemId);
    for (const current of store.letters) for (const item of allLetterItems(current)) {
      if (!pairs.has(JSON.stringify([item.source.account, item.source.message]))) continue;
      if (receipt.intent === 'reply_ai' && (current.id !== id || item.id !== itemId)) continue;
      const receipts = item.receipts ??= [];
      const previous = receipts.findIndex(r => r.requestId === receipt.requestId);
      if (previous < 0) receipts.push(receipt);
      else if (receipts[previous].revision < receipt.revision) receipts[previous] = receipt;
    }
  }));
  bus.emit('human-inbox:item', { letterId: id, itemId, receipt }, ['web-ui'], { source: 'human-inbox' });
}

/** The three flags that belong to the reader rather than to the work. */
export type LetterStateField = 'read' | 'pinned' | 'archived';

/** One state write, with what a cloud replica needs to know about it. */
export interface LetterStateWrite {
  letter: LetterRecord;
  /** The index's content clock this write stamped (ISO, this box's clock). */
  storeUpdatedAt: string;
  /** Not applied: the letter changed after `since` (see setLetterState). */
  superseded?: true;
}

/** The newest agent turn on the letter, epoch ms (0 = none). */
function lastAgentTurnAt(letter: LetterRecord): number {
  let at = 0;
  for (const entry of letter.thread) if (entry.from === 'agent' && entry.at > at) at = entry.at;
  return at;
}

/**
 * Would applying a change the human made at `since` undo something newer?
 *
 * A cloud replica replays the read / pin / archive the human made while this box
 * was out of reach, possibly hours later. Plain last-arrival-wins would then
 * undo newer decisions: the human read a letter on the phone at 9:00, the agent
 * answered it at 9:30 (which flips it unread and pulls it out of the archive),
 * and the 10:00 replay of the 9:00 read would mark the answer read unseen. Each
 * flag's stamp (`readAt`, `pinnedAt`, `archivedAt`) moves on every flip, so a
 * newer one means somebody already decided after the human did. An agent turn
 * after `since` is news a read or an archive could not have seen, even when it
 * moved no flag (the letter was already unread and in the feed).
 */
function supersededSince(letter: LetterRecord, field: LetterStateField, value: boolean, since: number): boolean {
  const changedAt = field === 'read' ? letter.readAt : field === 'pinned' ? letter.pinnedAt : letter.archivedAt;
  if (changedAt !== undefined && changedAt > since) return true;
  if (field === 'pinned') return false;
  return value && lastAgentTurnAt(letter) > since;
}

/**
 * Set one reader flag. `since` (epoch ms) marks a LATE write: when the letter
 * changed after it in a way this write would undo, nothing is changed and the
 * answer says `superseded`. A write that matches the current value is never
 * superseded (it changes nothing either way).
 */
export async function setLetterState(
  id: string,
  field: LetterStateField,
  value: boolean,
  opts: { since?: number } = {},
): Promise<LetterStateWrite> {
  requireValidId(id);
  const want = value === true;
  let superseded = false;
  const { out: record, stamp } = await withWriteLock(() => withStoreStamped((store) => {
    const letter = find(store, id);
    const current = field === 'read' ? letter.read : field === 'pinned' ? letter.pinned : letter.archived;
    if (current !== want && opts.since !== undefined && supersededSince(letter, field, want, opts.since)) {
      superseded = true;
    } else if (field === 'read') {
      // A late write is stamped at its own moment, so a reply made after it while away
      // (stamped at the human's moment too) still wins over it.
      setReadFlag(letter, want, opts.since !== undefined ? lateFlagsAt(opts.since) : undefined);
    } else if (field === 'pinned') {
      setPinnedFlag(letter, want);
    } else {
      setArchivedFlag(letter, want, undefined, opts.since !== undefined ? lateFlagsAt(opts.since) : undefined);
    }
    return { ...letter };
  }));
  if (superseded) {
    log.notif.info('human-inbox: late state write superseded by a newer change', {
      letterId: id, field, value: want, since: opts.since,
    });
    return { letter: record, storeUpdatedAt: stamp, superseded: true };
  }
  // Read state is canonical here; the envelope notification only mirrors it.
  // Fire-and-forget on purpose: the mirror must never make the write itself
  // wait on (or fail with) the notification file lock. Why pin and archive
  // mirror too, and why they mirror an archived letter as read: see setPinned
  // and setArchived.
  void mirrorLetterReadState(record.id, field === 'read' ? record.read : record.archived ? true : record.read);
  // A read or archived decision stops asking the user (src/core/user-status-sync.ts listens).
  bus.emit('human-inbox:state', { letterId: record.id, field, value: want, ...(record.sender?.taskId ? { taskId: record.sender.taskId } : {}) }, [], { source: 'human-inbox' });
  return { letter: record, storeUpdatedAt: stamp };
}

export async function setRead(id: string, read: boolean): Promise<LetterRecord> {
  return (await setLetterState(id, 'read', read)).letter;
}

/**
 * Pinning changes what every surface must show (the glyph AND the sort order:
 * pinned sorts first), and it was the ONE state toggle with no outbound signal —
 * so a pin taken in one surface stayed invisible in the others until an
 * unrelated letter event or a reload. Same mirror the siblings use: the envelope
 * update broadcasts `notification:updated`, which is the lane every letter list
 * already refreshes on. Read state is untouched (pinning is not reading), so the
 * letter's own flag rides through unchanged — and for an ARCHIVED letter that
 * means the same value setArchived mirrors, or pinning something on the shelf
 * would re-badge the bell for a letter that has left the live feed.
 */
export async function setPinned(id: string, pinned: boolean): Promise<LetterRecord> {
  return (await setLetterState(id, 'pinned', pinned)).letter;
}

/**
 * The letter's own `read` flag is untouched (archiving is not reading), but the
 * BELL counts the envelope notification, and letters are exempt from
 * mark-all-read — so archiving an unread letter used to leave a badge nothing
 * in the Inbox rail could clear. The envelope mirrors "not in the live feed" as
 * read; un-archiving restores the letter's real read state.
 */
export async function setArchived(id: string, archived: boolean): Promise<LetterRecord> {
  return (await setLetterState(id, 'archived', archived)).letter;
}

/**
 * A sweep's write, made only when it has a letter to move: withStore stamps the content clock, so one
 * that moves none still wrote the whole index. 2026-12-22, the live server: all six writes of the
 * index (1.7 MB) in an hour were a ten-minute pass over the letters moving
 * nothing. Looked at under the write lock, so a letter being written is seen.
 */
function withStoreWhere<R>(chosen: (letter: LetterRecord) => boolean, sweep: (store: LetterStoreFile) => R[]): Promise<R[]> {
  return withWriteLock(async () => ((await readStore()).letters.some(chosen) ? withStore(sweep) : []));
}

/**
 * Archive, in one write, the open letters `pick` chooses, stamping `reason`.
 * Same signals as setLetterState (the envelope mirror, `human-inbox:state`), so
 * the bell and every status surface follow. Returns the ids it archived.
 */
export async function archiveLettersWhere(
  pick: (letter: LetterRecord) => boolean,
  reason: LetterArchiveReason,
): Promise<string[]> {
  const chosen = (letter: LetterRecord) => !letter.archived && pick(letter);
  const ids = await withStoreWhere(chosen, (store) => {
    const moved: string[] = [];
    for (const letter of store.letters) {
      if (!chosen(letter)) continue;
      setArchivedFlag(letter, true, reason);
      moved.push(letter.id);
    }
    return moved;
  });
  for (const id of ids) {
    void mirrorLetterReadState(id, true);
    bus.emit('human-inbox:state', { letterId: id, field: 'archived', value: true }, [], { source: 'human-inbox' });
  }
  return ids;
}

/** The most a settle reason keeps: one line the user reads. */
export const SETTLE_REASON_MAX_CHARS = 200;

function settleReason(reason: string): string {
  const flat = str(reason).replace(/\s+/g, ' ').trim();
  if (!flat) throw invalid('a settle needs its reason: one line saying why nobody needs to answer');
  return flat.length > SETTLE_REASON_MAX_CHARS ? `${flat.slice(0, SETTLE_REASON_MAX_CHARS)}…` : flat;
}

function settleOne(letter: LetterRecord, reason: string, by?: LetterAnsweredBy, replaced = false): void {
  letter.settled = { reason, at: Date.now(), ...(by ? { by } : {}), ...(replaced || letter.settled?.replaced ? { replaced: true } : {}) };
  setArchivedFlag(letter, true, 'settled');
  // Already in the archive: it keeps its place, and now says why it is closed.
  letter.archivedReason = 'settled';
}

function announceSettled(ids: readonly string[]): void {
  for (const id of ids) {
    void mirrorLetterReadState(id, true);
    bus.emit('human-inbox:state', { letterId: id, field: 'archived', value: true }, [], { source: 'human-inbox' });
  }
}

/**
 * Settle a letter nobody needs to answer any more: it leaves the inbox (archived, reason
 * `settled`) and keeps the one-line reason the user reads. Its sender, or any task, says why.
 * An answered letter is not settled: the answer is its record.
 */
export async function settleLetter(id: string, input: { reason: string; by?: LetterAnsweredBy }): Promise<LetterRecord> {
  requireValidId(id);
  const reason = settleReason(input.reason);
  await refuseCredentials({ reason }, null, 'reply');
  const record = await withWriteLock(() => withStore((store) => {
    const letter = find(store, id);
    if (letter.answered) throw new LetterError('This letter was answered; its answer is the record. Archive it instead.', 'already_answered', 409);
    settleOne(letter, reason, input.by);
    return { ...letter };
  }));
  announceSettled([record.id]);
  return record;
}

/**
 * settleLetter for a letter another question took the place of (org/held-over.ts), told to nobody yet: answers what
 * tells it, for the caller to run once its own write is down. One settled, withdrawn or gone
 * is left as it is; one answered by now throws, so its answer is read first.
 */
export async function endLetterQuietly(id: string, input: { reason: string; by?: LetterAnsweredBy }): Promise<() => void> {
  const reason = settleReason(input.reason);
  // Archived or written back on too: its buttons still take a press.
  const open = (letter: LetterRecord) => letter.id === id && letter.type === 'action_required' && !letter.answered && !letter.settled;
  const its = (letter: LetterRecord) => letter.id === id;
  const ended = await withStoreWhere(its, (store) => {
    if (store.letters.some((l) => its(l) && l.answered && l.answered.actionId !== WITHDRAWN_ACTION_ID)) throw new LetterError('it was answered a moment ago: read the answer first', 'already_answered', 409);
    return store.letters.filter(open).map((letter) => { settleOne(letter, reason, input.by, true); return letter.id; });
  });
  return () => announceSettled(ended);
}

/**
 * Settle, in one write, the open letters `pick` gives a reason for (null = leave it). Same signals
 * as archiveLettersWhere. Returns what it settled.
 */
export async function settleLettersWhere(
  pick: (letter: LetterRecord) => string | null,
): Promise<Array<{ id: string; reason: string }>> {
  const whyOf = (letter: LetterRecord) => (letter.archived || letter.answered ? null : pick(letter));
  const done = await withStoreWhere((letter) => !!whyOf(letter), (store) => {
    const moved: Array<{ id: string; reason: string }> = [];
    for (const letter of store.letters) {
      const why = whyOf(letter);
      if (!why) continue;
      const reason = settleReason(why);
      settleOne(letter, reason);
      moved.push({ id: letter.id, reason });
    }
    return moved;
  });
  announceSettled(done.map((d) => d.id));
  return done;
}

/**
 * Record the human's choice on an `action_required` letter.
 *
 * One answer only (409 on a second): the choice was already delivered to the
 * origin session and is now a record, not a setting. Answering un-archives so
 * the decision is visible where the thread is, and marks the letter read (the
 * human was clearly looking at it).
 */
export async function answerLetter(
  id: string,
  input: { actionId: string; freeText?: string; by?: LetterAnsweredBy; images?: string[]; flagsAt?: number; drewTo?: string },
): Promise<LetterRecord> {
  requireValidId(id);
  const actionId = str(input?.actionId).trim();
  const flagsAt = lateFlagsAt(input?.flagsAt);
  const images = cleanPictureNames(input?.images);
  if (!actionId) throw invalid('actionId is required');
  const freeText = str(input?.freeText).trim();
  if (freeText) assertBodySize(freeText, 'freeText');

  const record = await withWriteLock(() => withStore((store) => {
    const letter = find(store, id);
    // The user may answer over a task's answer for them (they can change it back); nothing else
    // answers twice.
    if (letter.answered && !(letter.answered.by && !input.by)) {
      throw new LetterError(
        `Letter ${id} was already answered (${letter.answered.actionId})`,
        'already_answered',
        409,
      );
    }
    // An old page or phone may still show its buttons. Under another question a press means that one, so it is no answer
    // here; brought back to the inbox the letter asks again (setArchivedFlag). Settled for any other reason, his answer
    // still counts: a Deny on an ask Walnut had allowed by itself takes that permission back (hosts/exec-grants.ts).
    if (letter.settled?.replaced) throw new LetterError(`Letter ${id} asks nothing any more: ${letter.settled.reason}`, 'settled', 409);
    const action = letter.actions?.find(a => a.id === actionId);
    if (!action) throw invalid(`Unknown actionId: ${actionId}`);
    const at = Date.now();
    // Both spellings of the note live in the index, so both are bounded (the
    // human's full text, if it was ever that long, is what they typed; the cap
    // matches every other thread turn).
    const note = boundThreadText(freeText);
    const by = input.by;
    letter.answered = { actionId: action.id, label: action.label, at, ...(note ? { freeText: note } : {}), ...(by ? { by } : {}), ...(input.drewTo && !by ? { drewTo: input.drewTo } : {}), ...(letter.answered ? { was: letter.answered } : {}) };
    letter.thread.push({
      from: 'human',
      text: note ? `${action.label}: ${note}` : action.label,
      at,
      ...(by ? { by } : {}),
      ...(images.length ? { images } : {}),
      // Recorded with the answer, so a reader never sees an answer with no
      // delivery state while the attempt runs (answerLetterAndDeliver replaces it).
      delivery: { status: 'pending', at },
    });
    // A task answering in the user's place leaves the letter unread: the user has not seen it.
    if (!by) setReadFlag(letter, true, flagsAt);
    setArchivedFlag(letter, false, undefined, flagsAt);
    return { ...letter };
  }));
  if (!input.by) void mirrorLetterReadState(record.id, record.read);
  return record;
}

/** The action id a withdrawal records. Not a button: no reader ever offers it. */
export const WITHDRAWN_ACTION_ID = 'withdrawn';

/**
 * Answer a letter on the SENDER's behalf, so a stale decision can never be tapped.
 *
 * `answerLetter` validates the action id against the letter's own buttons, which is right for
 * a human's answer and wrong for this: the sender is retiring its own question, and the id it
 * records (`withdrawn`) is deliberately one no reader offers. Everything else matches an
 * ordinary answer, so every surface already knows how to render it: the letter reads answered,
 * the thread carries the note, and the buttons stop being live.
 *
 * IDEMPOTENT on an already-answered letter, and that is the point rather than a convenience.
 * The caller withdraws because the thing the letter asked about moved on, and a human who
 * tapped a button half a second earlier must not turn that into a 409 the caller has to
 * special-case; the record they made stays exactly as it is and this returns it unchanged.
 */
export async function withdrawLetter(
  id: string,
  input: { note: string },
): Promise<{ letter: LetterRecord; alreadyAnswered: boolean }> {
  requireValidId(id);
  const note = str(input?.note).trim();
  if (!note) throw invalid('note is required: a withdrawn letter has to say why');
  assertBodySize(note, 'note');
  await refuseCredentials({ note }, null, 'reply');
  // Walnut's words on the record follow the letter language (walnut-letters/thread-words.ts).
  const { walnutLetterLanguage } = await import('./walnut-letters/languages.js');
  const { WITHDRAWN_LABEL_WORDS, WITHDRAWN_WORDS } = await import('./walnut-letters/thread-words.js');
  const lang = await walnutLetterLanguage();

  const record = await withWriteLock(() => withStore((store) => {
    const letter = find(store, id);
    if (letter.answered) return { ...letter, alreadyAnswered: true };
    const at = Date.now();
    const bounded = boundThreadText(note);
    letter.answered = { actionId: WITHDRAWN_ACTION_ID, label: WITHDRAWN_LABEL_WORDS[lang](), at, freeText: bounded };
    letter.thread.push({ from: 'agent', text: WITHDRAWN_WORDS[lang](bounded), at });
    return { ...letter, alreadyAnswered: false };
  }));
  const { alreadyAnswered, ...letter } = record as LetterRecord & { alreadyAnswered: boolean };
  if (alreadyAnswered) return { letter, alreadyAnswered };
  // Read state is deliberately NOT touched: nobody looked at this letter, the sender took the
  // question back, and marking it read would hide a letter the human never saw.
  void mirrorLetterReadState(letter.id, letter.archived ? true : letter.read);
  log.notif.info('human-inbox: letter withdrawn by its sender', {
    letterId: id, pluginId: letter.sender.pluginId,
  });
  return { letter, alreadyAnswered };
}

/**
 * Take the credentials out of a letter already written (letter-credentials.ts): each line
 * the sync's scan flags, in the body files (the letter's and each rich turn's) and in the
 * index's text (subject, preview, thread text). The recorded sizes follow the new files,
 * so a replica's copy check still holds. Nothing else changes: answered, read and pinned
 * stay as they are. `lines` 0: the letter was clean.
 */
export async function redactLetterCredentials(id: string): Promise<{ letter: LetterRecord; lines: number }> {
  requireValidId(id);
  const { redactLetterLines } = await import('./letter-credentials.js');
  return withWriteLock(async () => {
    const store = await readStore();
    const letter = find(store, id);
    let lines = 0;
    const files: Array<{ name: string; set: (bytes: number) => void }> = [
      { name: `${letter.id}.${bodyExt(letter.bodyFormat)}`, set: (b) => { letter.bodyBytes = b; } },
      ...letter.thread.flatMap((t) => (t.bodyFile && BODY_FILE_RE.test(t.bodyFile) ? [{ name: t.bodyFile, set: (b: number) => { t.bodyBytes = b; } }] : [])),
    ];
    for (const f of files) {
      const text = await readBodyFile(f.name);
      if (text === null) continue;
      const out = redactLetterLines(text);
      if (out.count === 0) continue;
      await writeBodyFile(f.name, out.text);
      f.set(Buffer.byteLength(out.text, 'utf-8'));
      lines += out.count;
    }
    const clean = (v: string): string => { const out = redactLetterLines(v); lines += out.count; return out.text; };
    // Every string of the index entry the sender or the person wrote: the index syncs too.
    const cleanItems = (items: Array<{ subject?: string; summary?: string }> | undefined) => {
      for (const it of items ?? []) {
        if (typeof it.subject === 'string') it.subject = clean(it.subject);
        if (typeof it.summary === 'string') it.summary = clean(it.summary);
      }
    };
    letter.subject = clean(letter.subject);
    letter.textPreview = clean(letter.textPreview);
    for (const a of letter.actions ?? []) {
      a.label = clean(a.label);
      if (typeof a.description === 'string') a.description = clean(a.description);
    }
    cleanItems(letter.items);
    if (letter.answered && typeof letter.answered.freeText === 'string') letter.answered.freeText = clean(letter.answered.freeText);
    for (const t of letter.thread) { t.text = clean(t.text); cleanItems(t.items); }
    if (lines > 0) {
      await withStore((s2) => {
        const live = find(s2, id);
        Object.assign(live, {
          subject: letter.subject, textPreview: letter.textPreview, bodyBytes: letter.bodyBytes,
          ...(letter.actions ? { actions: letter.actions } : {}),
          ...(letter.items ? { items: letter.items } : {}),
          ...(letter.answered && live.answered ? { answered: { ...live.answered, freeText: letter.answered.freeText } } : {}),
        });
        live.thread.forEach((t, i) => {
          const done = letter.thread[i];
          if (!done) return;
          t.text = done.text;
          if (done.items) t.items = done.items;
          if (done.bodyBytes !== undefined) t.bodyBytes = done.bodyBytes;
        });
      });
      log.notif.info('human-inbox: credentials taken out of a letter', { letterId: id, lines });
    }
    return { letter, lines };
  });
}

/** Append the human's free-text reply. Same un-archive + mark-read reasoning. */
export async function humanReply(
  id: string,
  input: { text: string; clientId?: string },
): Promise<LetterRecord> {
  return (await humanReplyTurn(id, input)).record;
}

/** A human reply as recorded: the letter, which turn is the reply, and whether it was a repeat. */
export interface HumanReplyTurn {
  record: LetterRecord;
  /** Index of the reply in `record.thread`. Turns are appended, never reordered. */
  turn: number;
  /** A turn with this `clientId` was already on record, so nothing was appended. */
  duplicate: boolean;
}

/**
 * True when the store would take nothing new from this reply or answer: a reply whose `clientId`
 * is already on a human turn (humanReplyTurn returns that turn), or an answer to a letter already
 * answered that answerLetter refuses. The caller then saves no pictures for it, so a resend never
 * leaves a second copy of them on disk. A missing letter is not a repeat: its call fails anyway.
 */
export async function repeatsRecordedTurn(
  id: string,
  input: { kind: 'reply'; clientId?: unknown } | { kind: 'answer'; by?: LetterAnsweredBy },
): Promise<boolean> {
  if (typeof id !== 'string' || !LETTER_ID_RE.test(id)) return false;
  const letter = await readLetterRecord(id);
  if (!letter) return false;
  if (input.kind === 'reply') {
    return typeof input.clientId === 'string'
      && letter.thread.some(t => t.from === 'human' && t.clientId === input.clientId);
  }
  return !!letter.answered && !(letter.answered.by && !input.by);
}

/**
 * Append the human's free-text reply, once per `clientId`.
 *
 * The id is how a client retries safely. A reply whose response was lost (a
 * timeout, a dropped relay, a double tap) is sent again with the SAME id, and a
 * repeat returns the turn already on record instead of threading the words twice.
 * No id keeps the old behavior: every call appends. An id that fails the shape
 * rule is refused rather than ignored, because ignoring it would quietly turn a
 * retry into a duplicate.
 */
export async function humanReplyTurn(
  id: string,
  input: {
    text: string; clientId?: string; by?: LetterAnsweredBy; images?: string[]; flagsAt?: number;
    /** Only while the letter still waits for his decision (his words on its thread answer it, org/letter-follow-up.ts): answered meanwhile is refused, checked under the lock. */
    whileWaiting?: boolean;
    /** Only the turn already on record under `clientId` (a resend after a lost receipt): never a new one. */
    repeatOnly?: boolean;
    /** The box of its thread's card he typed them in. */
    box?: BoxRef;
    /** Typed in the letter's own field on that card. */
    drewTo?: string;
  },
): Promise<HumanReplyTurn> {
  requireValidId(id);
  const text = str(input?.text).trim();
  const flagsAt = lateFlagsAt(input?.flagsAt);
  const images = cleanPictureNames(input?.images);
  // A picture alone is a reply too, as in the chat. A retry names its turn by `clientId` and may
  // carry neither (the phone does not keep a recorded turn's pictures), so it is checked below.
  const empty = !text && images.length === 0;
  assertBodySize(text, 'text');
  const clientId = input?.clientId === undefined ? undefined : str(input.clientId);
  if (clientId !== undefined && !CLIENT_ID_RE.test(clientId)) {
    throw invalid('clientId must be 1 to 100 characters of letters, digits, and . _ : -');
  }
  if (empty && clientId === undefined) throw invalid('text is required');
  const out = await withWriteLock(() => withStore((store) => {
    const letter = find(store, id);
    const existing = clientId === undefined
      ? -1
      : letter.thread.findIndex(t => t.from === 'human' && t.clientId === clientId);
    if (existing >= 0) return { record: { ...letter }, turn: existing, duplicate: true };
    if (input.repeatOnly) throw new LetterError('No reply with this clientId is on record.', 'not_found', 404);
    if (empty) throw invalid('text is required');
    if (input.whileWaiting && !awaitsUserDecision(letter)) {
      throw new LetterError('This letter no longer waits for a decision: it was answered a moment ago.', 'already_answered', 409);
    }
    const at = Date.now();
    letter.thread.push({
      from: 'human',
      text: boundThreadText(text),
      at,
      ...(clientId !== undefined ? { clientId } : {}),
      ...(input.by ? { by: input.by } : {}),
      ...(images.length ? { images } : {}),
      ...(input.box ? { box: input.box } : {}),
      ...(input.drewTo && !input.by ? { drewTo: input.drewTo } : {}),
      // In the same write as the words: a reader that sees this turn before the
      // attempt ends knows its outcome is still to come (humanReplyAndDeliver
      // replaces it), instead of seeing a turn with no delivery at all.
      delivery: { status: 'pending', at },
    });
    if (!input.by) setReadFlag(letter, true, flagsAt);
    setArchivedFlag(letter, false, undefined, flagsAt);
    return { record: { ...letter }, turn: letter.thread.length - 1, duplicate: false };
  }));
  if (!out.duplicate && !input.by) void mirrorLetterReadState(out.record.id, out.record.read);
  // Words written back can answer a decision (userAnsweredInThread): whoever derives "needs you"
  // from the letters reads them again now, as after a pick (human-inbox:answered) or a read mark.
  if (!out.duplicate) bus.emit('human-inbox:state', { letterId: out.record.id, field: 'read', value: !!out.record.read }, [], { source: 'human-inbox' });
  return out;
}

/** Longest `reason` kept on a persisted delivery (an exception message can be long). */
const DELIVERY_REASON_MAX_CHARS = 200;

/**
 * Record how far one human turn got toward the origin session.
 *
 * Written after the delivery attempt, so a reader can show the status under the
 * turn and still show it after the letter is closed and reopened. Deliberately
 * leaves read and archive state alone: the delivery is news about the reply,
 * not about the letter. Returns what was stored, or null (and writes nothing)
 * when the turn at that index is not the human turn it was recorded as: a record
 * that moved under us must never have a status pinned to the wrong words.
 */
export async function recordTurnDelivery(
  id: string,
  turn: number,
  expected: { at: number },
  delivery: ThreadEntryDelivery,
): Promise<ThreadEntryDelivery | null> {
  requireValidId(id);
  const reason = delivery.reason === undefined
    ? undefined
    : delivery.reason.slice(0, DELIVERY_REASON_MAX_CHARS);
  const stored: ThreadEntryDelivery = {
    status: delivery.status,
    at: delivery.at,
    ...(reason !== undefined ? { reason } : {}),
    ...(delivery.sessionId !== undefined ? { sessionId: delivery.sessionId } : {}),
    ...(delivery.row !== undefined ? { row: delivery.row } : {}),
  };
  return withWriteLock(() => withStore((store) => {
    const entry = find(store, id).thread[turn];
    if (!entry || entry.from !== 'human' || entry.at !== expected.at) return null;
    entry.delivery = stored;
    return { ...stored };
  }));
}

/** His own turn that went to the session as one of `rows`, and counts as his answer still. */
const wentAs = (t: ThreadEntry, rows: readonly string[]): boolean => t.from === 'human' && !t.by && t.delivery?.status !== 'failed'
  && ((!!t.delivery?.row && rows.includes(t.delivery.row)) || (!!t.clientId && rows.includes(t.clientId)));

/**
 * He took back what went as `rows` before the task read it: each letter turn they carried is one that never went, and an option
 * picked in it is no answer any more, so the letter asks him again (open-decision.ts). The letters that changed, as they are now;
 * `picked`: the rows that had carried an option.
 */
export async function takeBackLetterTurns(rows: readonly string[]): Promise<Array<LetterRecord & { picked: string[] }>> {
  const its = (l: LetterRecord): boolean => l.thread.some((t) => wentAs(t, rows));
  if (!rows.length || !(await readStore()).letters.some(its)) return [];
  const at = Date.now();
  return withWriteLock(() => withStore((store) => store.letters.filter(its).map((letter) => {
    const picked: string[] = [];
    for (const t of letter.thread) {
      if (!wentAs(t, rows)) continue;
      t.delivery = { status: 'failed', at, reason: TAKEN_BACK, ...(t.delivery?.sessionId ? { sessionId: t.delivery.sessionId } : {}), ...(t.delivery?.row ? { row: t.delivery.row } : {}) };
      if (letter.answered && !letter.answered.by && letter.answered.at === t.at) {
        if (t.delivery.row) picked.push(t.delivery.row);
        // A task's answer in his place, which its sender has, is not his to lose with his own.
        if (letter.answered.was) letter.answered = letter.answered.was;
        else delete letter.answered;
      }
      // Put in the archive as answered: it asks from the inbox again.
      if (letter.archived && !letter.settled && (letter.archivedAt ?? 0) >= t.at) setArchivedFlag(letter, false);
    }
    return { ...letter, picked };
  })));
}

/** Paths, for tests and for anything that needs to point at the store on disk. */
export const humanInboxPaths = { dir: INBOX_DIR, indexFile: INDEX_FILE, bodiesDir: BODIES_DIR };
