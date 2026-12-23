/**
 * The Human Inbox on a cloud REPLICA while the primary is out of reach.
 *
 * Letters live on the primary (an answer has to reach the origin session, and
 * only the primary has the daemons), so every inbox route on a replica relays
 * there first. But the inbox directory also rides git-sync: the replica holds a
 * read-only copy of the index and of every body. Before this module that copy
 * was never read, so whenever the Mac slept or lost its network the phone's
 * inbox answered `bridge_offline`, new letters never showed, and every read the
 * human made was taken back (2026-10-03: 29 list loads and 13 read marks failed
 * on the replica in one day). Now:
 *
 *   reads   the relay first (it is the freshest), the git-synced copy when the
 *           primary cannot be reached (`servedFrom: 'mirror'`);
 *   writes  read / pin / archive relay first; when the primary cannot be
 *           reached they are QUEUED here and answered at once, and replayed on
 *           the next primary bridge connect (plus a 60s sweep). The human's reply
 *           and the option they pick relay first too; when the primary provably
 *           did not take one, it goes into the companion's journal (kind
 *           `inbox-reply`, once the Mac drains it) and the Mac delivers it to the
 *           letter's session when it drains (2026-11-05). Until the copy holds that
 *           turn, every read here shows it (the turn overlay below).
 *
 * One file per (letter, flag) under HUMAN_INBOX_QUEUE_DIR (cache/, never git),
 * so a newer change to the same flag replaces the older one in place. An entry
 * has two lives:
 *
 *   pending  the primary has not taken it yet. Overlaid on every mirror read,
 *            replayed oldest-first with `since` = when the human made it, so a
 *            newer change on the primary (an agent reply that flipped the letter
 *            unread) wins over a late replay instead of being hidden by it.
 *   applied  the primary took it and answered with the index clock it stamped.
 *            Still overlaid until the mirror's own clock (`lastUpdated`, the
 *            primary's stamp, carried by git) reaches that stamp: the Mac can
 *            sleep inside its 30s git tick, and without this the copy would show
 *            the letter unread again although the primary has it read.
 *
 * The replica never writes into human-inbox/ itself (git-sync restores that
 * directory from HEAD on this box, see CLOUD_NEVER_STAGE_DIRS); the overlay
 * lives only in what these functions return.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { CLOUD_MODE, HUMAN_INBOX_QUEUE_DIR } from '../../constants.js';
import { writeJsonFile } from '../../utils/fs.js';
import { log } from '../../logging/index.js';
import { normalizeStore, LETTER_ID_RE, type LetterStoreFile } from './normalize.js';
import { cleanPictureNames } from '../answer-pictures.js';
import type { LetterStateField } from './store.js';
import type { LetterDetail, LetterList, LetterRecord, ThreadEntry } from './types.js';

export interface LetterStateEntry {
  letterId: string;
  field: LetterStateField;
  value: boolean;
  /** When the human made the change (this box's clock, epoch ms). */
  at: number;
  state: 'pending' | 'applied';
  /** applied only: the primary's index clock right after it took the change (ISO). */
  storeUpdatedAt?: string;
  /** applied only: when the primary answered (this box's clock), for the TTL. */
  appliedAt?: number;
}

/**
 * A human turn on a letter this box took for the Mac (journal kind `inbox-reply`): a reply
 * (`text`, `clientId`) or a picked option (`actionId`, `freeText`). Read from the journal
 * while the record waits, then from the acked list until the copy holds the turn.
 */
export interface LetterTurnEntry {
  letterId: string;
  op: 'reply' | 'answer';
  text?: string;
  clientId?: string;
  actionId?: string;
  freeText?: string;
  /** The pictures sent with it: file names in this box's images folder (`inbox-reply-pictures`). */
  images?: string[];
  /** When the human made it (this box's clock, epoch ms): the turn's `at` on every read here. */
  at: number;
  /** acked only: when the Mac acked the record (this box's clock), for the TTL. */
  ackedAt?: number;
  /** This box handed it to the letter's session itself (`inbox-reply-direct`, replica-takeover.ts). */
  direct?: { sessionId: string; at: number; unconfirmed?: true };
}

/** A list answered from the git-synced copy. Additive to the v1 shape. */
export interface MirrorLetterList extends LetterList {
  servedFrom: 'mirror';
  /** The copy's content clock (the primary's stamp of its last write that reached here). */
  mirrorUpdatedAt?: string;
}

const FIELDS: readonly LetterStateField[] = ['read', 'pinned', 'archived'];

/** The relay action and body key for each flag (the route names, not the field names). */
export const STATE_ACTIONS: Record<LetterStateField, { action: 'read' | 'pin' | 'archive'; key: string }> = {
  read: { action: 'read', key: 'read' },
  pinned: { action: 'pin', key: 'pinned' },
  archived: { action: 'archive', key: 'archived' },
};

const SERVER_RELAY_SID = '__server__';
const FLUSH_INTERVAL_MS = 60_000;
/** One replayed flag is a tiny write on the primary. */
const REPLAY_RPC_TIMEOUT_MS = 15_000;
/**
 * An applied entry whose stamp the copy never reaches (the primary stopped
 * syncing the inbox, or its clock jumped back) must not override the copy
 * forever. Two weeks outlasts any sleep this exists for.
 */
const APPLIED_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** A git checkout rewrites index.json in place, so one read can catch it half written. */
const MIRROR_READ_ATTEMPTS = 3;
const MIRROR_RETRY_MS = 150;

const ENTRY_FILE_RE = /^(lt-[0-9a-z]{1,12}-[0-9a-z]{4,12})\.(read|pinned|archived)\.json$/;

/**
 * Turns the Mac acked, kept on this box until its copy holds them (a restart keeps them):
 * the ack and the next copy round are seconds to a minute apart, and without this the
 * reply the human just sent would vanish from the letter in between. A turn the copy never
 * shows (the Mac refused it into its drain letter) is dropped after ACKED_TURN_TTL_MS; the
 * list keeps at most ACKED_TURNS_MAX (the newest).
 */
const ACKED_TURNS_FILE = (): string => path.join(HUMAN_INBOX_QUEUE_DIR, 'turns-acked.json');
const ACKED_TURN_TTL_MS = 10 * 60 * 1000;
const ACKED_TURNS_MAX = 200;
/** The store's THREAD_TEXT_MAX_CHARS: a turn here reads as the Mac will record it. */
const TURN_TEXT_MAX_CHARS = 4_000;

function entryFile(letterId: string, field: LetterStateField): string {
  return path.join(HUMAN_INBOX_QUEUE_DIR, `${letterId}.${field}.json`);
}

// ── One lock for every queue mutation (single process: the replica server) ──

let queueLock: Promise<void> = Promise.resolve();

function withQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = queueLock;
  let release: () => void;
  queueLock = new Promise<void>(r => { release = r; });
  return prev.then(fn).finally(() => release!());
}

function isEntry(v: unknown): v is LetterStateEntry {
  const e = v as LetterStateEntry | null;
  return !!e && typeof e.letterId === 'string' && LETTER_ID_RE.test(e.letterId)
    && FIELDS.includes(e.field) && typeof e.value === 'boolean'
    && typeof e.at === 'number' && Number.isFinite(e.at)
    && (e.state === 'pending' || e.state === 'applied');
}

async function readEntry(letterId: string, field: LetterStateField): Promise<LetterStateEntry | null> {
  try {
    const parsed: unknown = JSON.parse(await fsp.readFile(entryFile(letterId, field), 'utf-8'));
    return isEntry(parsed) && parsed.letterId === letterId && parsed.field === field ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Every change this box took and the copy may not show yet, oldest first: the queue's
 * files, and the flag records in the companion's journal (stage 3c, pending until the
 * Mac acks them; then an applied file takes over, noteJournalStateAcked).
 */
export async function readStateEntries(): Promise<LetterStateEntry[]> {
  const files = await readFileEntries();
  const journaled = await journalEntries();
  return journaled.length ? [...files, ...journaled].sort((a, b) => a.at - b.at) : files;
}

/** The flag records still in the companion's journal, as pending entries. */
async function journalEntries(): Promise<LetterStateEntry[]> {
  try {
    const { companionJournalRecords } = await import('../companion-journal.js');
    const out: LetterStateEntry[] = [];
    for (const r of companionJournalRecords()) {
      if (r.kind !== 'inbox-state') continue;
      const e = { letterId: r.letterId, field: r.field, value: r.value, at: r.madeAt, state: 'pending' as const };
      if (isEntry(e)) out.push(e);
    }
    return out;
  } catch {
    return [];
  }
}

/** Every valid queue file, oldest change first. An unreadable file is removed. */
async function readFileEntries(): Promise<LetterStateEntry[]> {
  let names: string[];
  try {
    names = await fsp.readdir(HUMAN_INBOX_QUEUE_DIR);
  } catch {
    return [];
  }
  const out: LetterStateEntry[] = [];
  for (const name of names) {
    const m = ENTRY_FILE_RE.exec(name);
    if (!m) continue;
    const entry = await readEntry(m[1], m[2] as LetterStateField);
    if (entry) {
      out.push(entry);
    } else {
      log.notif.warn('human-inbox replica: unreadable queued state change, removing', { file: name });
      await fsp.rm(path.join(HUMAN_INBOX_QUEUE_DIR, name), { force: true }).catch(() => {});
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Write `entry` unless the file already holds a NEWER change to the same flag:
 * two taps whose relays answer out of order must still leave the later tap.
 */
async function putEntry(entry: LetterStateEntry): Promise<boolean> {
  // The id names a file: never let a request-supplied string reach the path.
  if (!LETTER_ID_RE.test(entry.letterId)) throw new Error(`not a letter id: ${entry.letterId}`);
  return withQueueLock(async () => {
    const existing = await readEntry(entry.letterId, entry.field);
    if (existing && existing.at > entry.at) return false;
    await writeJsonFile(entryFile(entry.letterId, entry.field), entry);
    return true;
  });
}

/** Rewrite or remove an entry, but only while it is still the one we read (`at` unchanged). */
async function settleEntry(seen: LetterStateEntry, next: LetterStateEntry | null): Promise<void> {
  await withQueueLock(async () => {
    const current = await readEntry(seen.letterId, seen.field);
    if (!current || current.at !== seen.at || current.state !== seen.state) return;
    if (next) await writeJsonFile(entryFile(seen.letterId, seen.field), next);
    else await fsp.rm(entryFile(seen.letterId, seen.field), { force: true });
  });
}

/**
 * The primary took a change this box relayed. Kept (as applied) only when the
 * primary said which index clock it stamped; an older primary does not, and then
 * there is no way to tell when the copy has caught up, so nothing is kept.
 */
export async function noteStateApplied(
  letterId: string, field: LetterStateField, value: boolean, at: number, storeUpdatedAt: unknown,
): Promise<void> {
  if (typeof storeUpdatedAt !== 'string' || !Number.isFinite(Date.parse(storeUpdatedAt))) {
    // A newer pending entry for this flag stays; an older one is now settled.
    const existing = await readEntry(letterId, field);
    if (existing && existing.at <= at) await settleEntry(existing, null);
    return;
  }
  try {
    await putEntry({ letterId, field, value, at, state: 'applied', storeUpdatedAt, appliedAt: Date.now() });
  } catch (err) {
    log.notif.warn('human-inbox replica: could not record an applied state change', {
      letterId, field, err: String(err),
    });
  }
}

/**
 * The Mac acked these journal records (its clock `macNow` when it had applied them):
 * a flag record becomes an applied entry, shown until the copy (or the git index)
 * passes that clock, as a relayed change's is.
 */
export async function noteJournalStateAcked(records: ReadonlyArray<Record<string, unknown>>, macNow: number): Promise<void> {
  const stamp = new Date(Number.isFinite(macNow) && macNow > 0 ? macNow : Date.now()).toISOString();
  for (const r of records) {
    if (r.kind !== 'inbox-state') continue;
    const e = { letterId: r.letterId, field: r.field, value: r.value, at: r.madeAt, state: 'applied' as const, storeUpdatedAt: stamp, appliedAt: Date.now() };
    if (!isEntry(e)) continue;
    try { await putEntry(e); } catch (err) {
      log.notif.warn('human-inbox replica: could not record an acked state change', { letterId: e.letterId, field: e.field, err: String(err) });
    }
  }
}

/**
 * Queue a change the primary could not take. False when it could not be stored.
 * Stage 3c: into the companion's journal once the Mac drains `inbox-state` (a queued
 * change of the same flag is older, so it goes); else a queue file, as before.
 */
export async function queueStateChange(
  letterId: string, field: LetterStateField, value: boolean, at: number,
): Promise<boolean> {
  if (!LETTER_ID_RE.test(letterId)) return false;
  try {
    const { journalInboxState } = await import('../companion-journal.js');
    const r = journalInboxState({ letterId, field, value, madeAt: at });
    if (r?.ok) {
      const older = await readEntry(letterId, field);
      if (older && older.state === 'pending' && older.at <= at) await settleEntry(older, null);
      return true;
    }
  } catch (err) {
    log.notif.warn('human-inbox replica: the journal did not take a state change, queueing it', { letterId, field, err: String(err) });
  }
  try {
    await putEntry({ letterId, field, value, at, state: 'pending' });
    log.notif.info('human-inbox replica: state change queued (primary unreachable)', { letterId, field, value });
    return true;
  } catch (err) {
    log.notif.error('human-inbox replica: FAILED to queue a state change', { letterId, field, err: String(err) });
    return false;
  }
}

export async function pendingStateCount(): Promise<number> {
  return (await readStateEntries()).filter(e => e.state === 'pending').length;
}

// ── Human turns taken for the Mac (journal kind `inbox-reply`) ──

function isTurnEntry(v: unknown): v is LetterTurnEntry {
  const e = v as LetterTurnEntry | null;
  if (!e || typeof e.letterId !== 'string' || !LETTER_ID_RE.test(e.letterId)) return false;
  if (typeof e.at !== 'number' || !Number.isFinite(e.at)) return false;
  if (e.ackedAt !== undefined && (typeof e.ackedAt !== 'number' || !Number.isFinite(e.ackedAt))) return false;
  if (e.images !== undefined && (!Array.isArray(e.images) || e.images.some(n => typeof n !== 'string'))) return false;
  if (e.direct !== undefined && (typeof e.direct?.sessionId !== 'string' || !e.direct.sessionId || typeof e.direct.at !== 'number')) return false;
  if (e.op === 'reply') return typeof e.text === 'string' && typeof e.clientId === 'string' && e.clientId.length > 0;
  return e.op === 'answer' && typeof e.actionId === 'string' && e.actionId.length > 0
    && (e.freeText === undefined || typeof e.freeText === 'string');
}

/** A journal record (or a stored entry) as a turn entry, or null. */
function turnOf(r: Record<string, unknown>, ackedAt?: number): LetterTurnEntry | null {
  const e: LetterTurnEntry = r.op === 'reply'
    ? { letterId: r.letterId as string, op: 'reply', text: r.text as string, clientId: r.clientId as string, at: (r.madeAt ?? r.at) as number }
    : { letterId: r.letterId as string, op: 'answer', actionId: r.actionId as string, ...(r.freeText !== undefined ? { freeText: r.freeText as string } : {}), at: (r.madeAt ?? r.at) as number };
  const images = cleanPictureNames(r.images);
  if (images.length) e.images = images;
  if (ackedAt !== undefined) e.ackedAt = ackedAt;
  const direct = r.direct as { sessionId?: unknown; at?: unknown; unconfirmed?: unknown } | undefined;
  if (direct && typeof direct === 'object') {
    e.direct = { sessionId: direct.sessionId as string, at: direct.at as number, ...(direct.unconfirmed === true ? { unconfirmed: true as const } : {}) };
  }
  return isTurnEntry(e) ? e : null;
}

/** The `inbox-reply` records still in the companion's journal (the Mac has not acked them). */
async function journalTurns(): Promise<LetterTurnEntry[]> {
  try {
    const { companionJournalRecords, INBOX_TURN_KINDS } = await import('../companion-journal.js');
    const out: LetterTurnEntry[] = [];
    for (const r of companionJournalRecords()) {
      if (!INBOX_TURN_KINDS.includes(r.kind)) continue;
      const e = turnOf(r);
      if (e) out.push(e);
    }
    return out;
  } catch {
    return [];
  }
}

/** How many human turns wait for the Mac in the journal. */
export async function pendingTurnCount(): Promise<number> {
  return (await journalTurns()).length;
}

/**
 * Whether a read, pin or archive flag waits in this box's own queue for the Mac (the queue an
 * older Mac drains; the journal's records are web/v1-forward/held.ts's, by kind). The Mac's own
 * answer would not show it, so inbox calls stay here meanwhile.
 */
export async function inboxFlagsQueued(): Promise<boolean> {
  return (await readFileEntries()).some(e => e.state === 'pending');
}

async function readAckedTurns(): Promise<LetterTurnEntry[]> {
  try {
    const raw: unknown = JSON.parse(await fsp.readFile(ACKED_TURNS_FILE(), 'utf-8'));
    const list = (raw as { turns?: unknown } | null)?.turns;
    return Array.isArray(list) ? list.filter(isTurnEntry) : [];
  } catch {
    return [];
  }
}

/** Rewrite the acked list under the queue lock: `edit` gets what is on disk now. */
async function editAckedTurns(edit: (turns: LetterTurnEntry[]) => LetterTurnEntry[]): Promise<void> {
  await withQueueLock(async () => {
    const before = await readAckedTurns();
    const after = edit(before).slice(-ACKED_TURNS_MAX);
    if (after.length === before.length && after.every((t, i) => t === before[i])) return;
    if (after.length === 0) await fsp.rm(ACKED_TURNS_FILE(), { force: true });
    else await writeJsonFile(ACKED_TURNS_FILE(), { v: 1, turns: after });
  });
}

/**
 * The Mac acked these `inbox-reply` records: each stays on this box's reads, as an acked
 * turn, until the copy holds it or ACKED_TURN_TTL_MS passes. Written before the journal
 * lets the record go (companion-journal.ts ackCompanionJournal).
 */
export async function noteJournalTurnsAcked(records: ReadonlyArray<Record<string, unknown>>): Promise<void> {
  const now = Date.now();
  const { INBOX_TURN_KINDS } = await import('../companion-journal.js');
  const add = records.filter(r => INBOX_TURN_KINDS.includes(r.kind as string)).map(r => turnOf(r, now)).filter((e): e is LetterTurnEntry => !!e);
  if (!add.length) return;
  try {
    await editAckedTurns(turns => [...turns, ...add]);
  } catch (err) {
    log.notif.warn('human-inbox replica: could not keep acked replies', { turns: add.length, err: String(err) });
  }
}

/** The copy holds this turn: a reply by its clientId, an answer as the letter's own answer. */
function copyHoldsTurn(letter: LetterRecord, turn: LetterTurnEntry): boolean {
  if (turn.op === 'reply') return letter.thread.some(t => t.from === 'human' && t.clientId === turn.clientId);
  return !!letter.answered && !letter.answered.by && letter.answered.actionId === turn.actionId;
}

/**
 * The turns to show on top of the copy `letters`: every one still in the journal, and the
 * acked ones the copy does not hold yet. Those past the TTL are dropped from the file here, and
 * those `letters` hold too unless `prune` is false (a letter read from another folder than the
 * index's judges by its own letter and leaves the file to the index's readers).
 */
async function liveTurns(letters: ReadonlyArray<LetterRecord> | null, opts: { prune?: boolean } = {}): Promise<LetterTurnEntry[]> {
  const pending = await journalTurns();
  const acked = await readAckedTurns();
  if (!acked.length) return pending;
  const now = Date.now();
  const byId = new Map((letters ?? []).map(l => [l.id, l]));
  const expired = (t: LetterTurnEntry): boolean => now - (t.ackedAt ?? t.at) > ACKED_TURN_TTL_MS;
  const settled = (t: LetterTurnEntry): boolean => {
    if (expired(t)) return true;
    const letter = byId.get(t.letterId);
    return !!letter && copyHoldsTurn(letter, t);
  };
  const keep = acked.filter(t => !settled(t));
  const drop = opts.prune === false ? expired : settled;
  if (acked.some(drop)) {
    await editAckedTurns(turns => turns.filter(t => !drop(t))).catch(err => {
      log.notif.warn('human-inbox replica: could not prune acked replies', { err: String(err) });
    });
  }
  return [...pending, ...keep];
}

/**
 * One turn on a letter as the Mac's store will write it (store.ts humanReplyTurn,
 * answerLetter): a human turn with a pending delivery at the human's moment, an answer also
 * the letter's `answered`, and the letter read and back in the inbox. Shown once: a reply
 * whose clientId the letter holds, or an answer on a letter the user already answered (the
 * Mac takes one answer; a task's answer for the user is replaced), adds nothing.
 */
function overlayTurn<T extends LetterRecord>(letter: T, turn: LetterTurnEntry): T {
  const bound = (text: string): string => (text.length > TURN_TEXT_MAX_CHARS ? text.slice(0, TURN_TEXT_MAX_CHARS) : text);
  // Still in the journal: the Mac has not got it (acked turns it has, and is delivering). One
  // this box delivered itself is in its session already (queued, as the Mac's own delivery
  // reads), or, its answer lost, still to be confirmed (pending, not held: it may be there).
  const delivery: ThreadEntry['delivery'] = turn.direct
    ? (turn.direct.unconfirmed
      ? { status: 'pending', at: turn.direct.at }
      : { status: 'queued', at: turn.direct.at, sessionId: turn.direct.sessionId })
    : { status: 'pending', at: turn.at, ...(turn.ackedAt === undefined ? { held: true as const } : {}) };
  let entry: ThreadEntry;
  let answered = letter.answered;
  if (turn.op === 'reply') {
    if (letter.thread.some(t => t.from === 'human' && t.clientId === turn.clientId)) return letter;
    entry = { from: 'human', text: bound((turn.text ?? '').trim()), at: turn.at, clientId: turn.clientId, delivery, ...(turn.images?.length ? { images: turn.images } : {}) };
  } else {
    if (letter.answered && !letter.answered.by) return letter;
    const action = letter.actions?.find(a => a.id === turn.actionId);
    if (!action) return letter;
    const note = bound((turn.freeText ?? '').trim());
    answered = { actionId: action.id, label: action.label, at: turn.at, ...(note ? { freeText: note } : {}) };
    entry = { from: 'human', text: note ? `${action.label}: ${note}` : action.label, at: turn.at, delivery, ...(turn.images?.length ? { images: turn.images } : {}) };
  }
  const out = { ...letter, thread: [...letter.thread, entry], ...(answered ? { answered } : {}) } as T;
  if (!out.read) { out.read = true; out.readAt = turn.at; }
  if (out.archived) {
    out.archived = false;
    out.archivedAt = turn.at;
    delete out.archivedReason;
    delete out.settled;
  }
  return out;
}

/**
 * The letter with a turn this box is handing to its session right now (no journal record yet,
 * web/routes/human-inbox-takeover.ts): shown as it will read, pending (it may be there).
 */
export function withTurnInFlight<T extends LetterRecord>(
  letter: T,
  turn: { op: 'reply'; text: string; clientId: string } | { op: 'answer'; actionId: string; freeText?: string },
): T {
  const at = Date.now();
  const entry = turn.op === 'reply'
    ? { op: 'reply' as const, text: turn.text, clientId: turn.clientId }
    : { op: 'answer' as const, actionId: turn.actionId, ...(turn.freeText ? { freeText: turn.freeText } : {}) };
  return overlayTurn(letter, { ...entry, letterId: letter.id, at, direct: { sessionId: letter.sender?.sessionId ?? '', at, unconfirmed: true } } as LetterTurnEntry);
}

// ── The git-synced copy ──

/**
 * Where the box's copy of the inbox is: the companion's copy store once the Mac's copy
 * of `kind` is held (stage 3c of docs/plan/walnut-companion-unified-replica.md), else
 * the files git sync writes. `asOf` (the copy's leader clock: every write the Mac made
 * before it is in the copy) takes the place of the git index's `lastUpdated`.
 */
async function mirrorSource(kind: 'inbox' | 'inbox-bodies'): Promise<{ dir: string; asOf: number | null }> {
  const { humanInboxPaths } = await import('./store.js');
  const gate = await import('../replication/kinds/gate.js');
  if (!gate.keepsCopies(kind)) return { dir: humanInboxPaths.dir, asOf: null };
  // Turned off for this box: the copy's place, which holds none of it now, never the
  // files git sync wrote (a read finds nothing here and goes to the Mac).
  if (await gate.copyKindOff(kind)) return { dir: gate.copyPath(humanInboxPaths.dir), asOf: null };
  const asOf = await gate.copyKindAsOf(kind);
  return asOf === null ? { dir: humanInboxPaths.dir, asOf: null } : { dir: gate.copyPath(humanInboxPaths.dir), asOf };
}

/**
 * The inbox a body read on this box looks in (the index that names the body, and its
 * bodies dir): the companion's copy once it holds the Mac's letter bodies, so the
 * folder git sync wrote is never read beside it; else this box's own (on the Mac and
 * a host replica that is the live inbox; on a companion before its first bodies
 * round, the files git sync wrote: a body is written once or again at another size, and the body route checks
 * its size against the one the Mac recorded).
 */
export async function bodySourceDir(): Promise<string> {
  return (await mirrorSource('inbox-bodies')).dir;
}

/**
 * The replica's copy of the index, or null when there is none (a box that never
 * received the inbox) or it cannot be parsed after a few tries.
 */
export async function readMirrorIndex(): Promise<LetterStoreFile | null> {
  const src = await mirrorSource('inbox');
  // The copy's clock stands in for the index's own (the copy never writes one).
  const stamped = (store: LetterStoreFile): LetterStoreFile => (src.asOf !== null ? { ...store, lastUpdated: new Date(src.asOf).toISOString() } : store);
  for (let attempt = 1; attempt <= MIRROR_READ_ATTEMPTS; attempt++) {
    let raw: string;
    try {
      raw = await fsp.readFile(path.join(src.dir, 'index.json'), 'utf-8');
    } catch {
      // A held copy of an empty inbox is an answer; no git copy is none.
      return src.asOf !== null ? stamped(normalizeStore({})) : null;
    }
    try {
      if (raw.trim()) return stamped(normalizeStore(JSON.parse(raw)));
    } catch { /* half written by a checkout: read again */ }
    if (attempt < MIRROR_READ_ATTEMPTS) await new Promise(r => setTimeout(r, MIRROR_RETRY_MS));
  }
  log.notif.warn('human-inbox replica: the synced index could not be read');
  return null;
}

/**
 * The entries still to show on top of a copy stamped `mirrorUpdatedAt`, after
 * dropping the applied ones the copy has caught up with (or that outlived the TTL).
 */
async function liveEntries(mirrorUpdatedAt: string | undefined): Promise<LetterStateEntry[]> {
  const mirrorMs = mirrorUpdatedAt ? Date.parse(mirrorUpdatedAt) : NaN;
  const now = Date.now();
  const live: LetterStateEntry[] = [];
  for (const entry of await readStateEntries()) {
    if (entry.state === 'applied') {
      const stampMs = entry.storeUpdatedAt ? Date.parse(entry.storeUpdatedAt) : NaN;
      const caughtUp = Number.isFinite(mirrorMs) && Number.isFinite(stampMs) && mirrorMs >= stampMs;
      const expired = now - (entry.appliedAt ?? entry.at) > APPLIED_TTL_MS;
      if (caughtUp || expired) {
        await settleEntry(entry, null);
        continue;
      }
    }
    live.push(entry);
  }
  return live;
}

/**
 * Apply the changes this box took on top of a letter from the copy, in the order the human
 * made them: a reply un-archives the letter as the store does, and an archive after it wins.
 */
function overlay<T extends LetterRecord>(letter: T, entries: LetterStateEntry[], turns: LetterTurnEntry[] = []): T {
  const steps: Array<{ at: number; flag?: LetterStateEntry; turn?: LetterTurnEntry }> = [
    ...entries.filter(e => e.letterId === letter.id).map(flag => ({ at: flag.at, flag })),
    ...turns.filter(t => t.letterId === letter.id).map(turn => ({ at: turn.at, turn })),
  ];
  if (!steps.length) return letter;
  steps.sort((a, b) => a.at - b.at);
  let out = letter;
  for (const step of steps) {
    if (step.turn) { out = overlayTurn(out, step.turn); continue; }
    const entry = step.flag!;
    if (entry.field === 'read') {
      if (out.read !== entry.value) out = { ...out, read: entry.value, readAt: entry.at };
    } else if (out[entry.field] !== entry.value) {
      out = { ...out, [entry.field]: entry.value };
    }
  }
  return out;
}

/** The live or archived list from the copy, with this box's changes on top. Null = no copy. */
export async function mirrorList(opts: { archived?: boolean } = {}): Promise<MirrorLetterList | null> {
  const index = await readMirrorIndex();
  if (!index) return null;
  const entries = await liveEntries(index.lastUpdated);
  const turns = await liveTurns(index.letters, await pruneAcked());
  const letters = index.letters.map(l => overlay(l, entries, turns));
  const { sortLetters } = await import('./store.js');
  const wantArchived = opts.archived === true;
  return {
    letters: sortLetters(letters.filter(l => l.archived === wantArchived)),
    unreadCount: letters.filter(l => !l.archived && !l.read).length,
    servedFrom: 'mirror',
    ...(index.lastUpdated ? { mirrorUpdatedAt: index.lastUpdated } : {}),
  };
}

/**
 * The primary's own answer for one letter, with the changes still queued here
 * on top (the ones it has taken are already in it). A human turn the Mac acked
 * is on top too until the copy holds it: one the Mac's letter holds is never
 * shown twice (overlayTurn), and nothing here prunes against the Mac's answer.
 */
export async function overlayQueued<T extends LetterRecord>(letter: T): Promise<T> {
  return overlay(letter, (await readStateEntries()).filter(e => e.state === 'pending'), await liveTurns(null));
}

/** One index record from the copy with this box's changes on top, or null. */
export async function mirrorRecord(id: string): Promise<LetterRecord | null> {
  const index = await readMirrorIndex();
  const record = index?.letters.find(l => l.id === id);
  if (!index || !record) return null;
  return overlay(record, await liveEntries(index.lastUpdated), await liveTurns(index.letters, await pruneAcked()));
}

/** One letter from the copy (bodies included, as the primary would send it), or null. */
export async function mirrorLetter(id: string): Promise<LetterDetail | null> {
  const index = await readMirrorIndex();
  if (!index || !index.letters.some(l => l.id === id)) return null;
  const { getLetter } = await import('./store.js');
  const { dir, deferBodies } = await letterDetailSource();
  const opts = deferBodies ? { dir, deferBodies } : { dir };
  // getLetter reads the index again; a checkout landing between the two reads
  // can hand it a half-written file, so one miss is retried.
  let detail = await getLetter(id, opts);
  if (!detail) {
    await new Promise(r => setTimeout(r, MIRROR_RETRY_MS));
    detail = await getLetter(id, opts);
  }
  if (!detail) return null;
  // Acked turns are judged against the letter served (it may come from another folder than the
  // index above, git sync's); only the index's readers drop them from the file (pruneAcked).
  return overlay(detail, await liveEntries(index.lastUpdated), await liveTurns([detail], { prune: false }));
}

/**
 * Where a letter's detail is read from (mirrorLetter): the copy's letter needs the copy's bodies
 * too, else the files git sync wrote; with bodies turned off for the box, the copy's letter with
 * every body left to the body route (the Mac's). `elsewhere`: that is another folder than the
 * index's, so a turn the index holds may not be in the letter read yet.
 */
async function letterDetailSource(): Promise<{ dir: string; deferBodies: boolean; elsewhere: boolean }> {
  const { humanInboxPaths } = await import('./store.js');
  const [own, bodies] = await Promise.all([mirrorSource('inbox'), mirrorSource('inbox-bodies')]);
  const gate = await import('../replication/kinds/gate.js');
  const deferBodies = own.asOf !== null && gate.keepsCopies('inbox-bodies') && await gate.copyKindOff('inbox-bodies');
  const dir = own.asOf !== null && (bodies.asOf !== null || deferBodies) ? own.dir : humanInboxPaths.dir;
  return { dir, deferBodies, elsewhere: dir !== own.dir };
}

/**
 * Whether the index's readers may drop an acked turn the index holds: only when a letter is read
 * from the index's own folder, else the letter read (from the other folder) could still lack it
 * and would lose it for a while (2026-11-23 review); then only the TTL drops it.
 */
async function pruneAcked(): Promise<{ prune: boolean }> {
  return { prune: !(await letterDetailSource()).elsewhere };
}

// ── Replay ──

let running: Promise<number> | null = null;

/**
 * Replay the pending changes to the primary, oldest first. Single-flight; a
 * caller that asks while a replay runs waits for it (up to `budgetMs`). Stops
 * at the first sign the primary is unreachable; a refusal (the letter is gone,
 * a bad value) drops that change loudly. Resolves with how many were settled.
 */
export async function flushStateQueue(opts: { budgetMs?: number } = {}): Promise<number> {
  if (!CLOUD_MODE) return 0;
  const budgetMs = opts.budgetMs ?? FLUSH_INTERVAL_MS;
  if (!running) {
    running = replayPending(budgetMs).finally(() => { running = null; });
  }
  const current = running;
  return Promise.race([
    current,
    new Promise<number>(r => { setTimeout(() => r(0), budgetMs).unref?.(); }),
  ]);
}

async function replayPending(budgetMs: number): Promise<number> {
  const startedAt = Date.now();
  // Only the queue's files: the journal's records go to the Mac by its drain.
  const pending = (await readFileEntries()).filter(e => e.state === 'pending');
  if (pending.length === 0) return 0;
  const { callPrimaryControl } = await import('../../web/routes/v1-control-relay.js');
  let settled = 0;
  for (const entry of pending) {
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining <= 0) break;
    const { action, key } = STATE_ACTIONS[entry.field];
    const reply = await callPrimaryControl(`server.human-inbox.${action}`, SERVER_RELAY_SID, {
      id: entry.letterId, [key]: entry.value, since: entry.at,
    }, Math.min(REPLAY_RPC_TIMEOUT_MS, remaining));
    if (!reply.ok && (reply.failure.kind === 'bridge_offline' || reply.failure.kind === 'needs_upgrade')) break;
    // A 5xx is the primary failing (a lock, the disk), not the primary refusing:
    // keep the change and try again on the next trigger.
    if (!reply.ok && reply.failure.kind === 'error' && reply.failure.status >= 500) {
      log.notif.warn('human-inbox replica: the primary failed a queued state change, keeping it', {
        letterId: entry.letterId, field: entry.field, status: reply.failure.status, err: reply.failure.message,
      });
      break;
    }
    if (!reply.ok) {
      log.notif.warn('human-inbox replica: the primary refused a queued state change, dropping it', {
        letterId: entry.letterId, field: entry.field, value: entry.value,
        code: reply.failure.kind === 'error' ? reply.failure.code : reply.failure.kind,
        err: reply.failure.message,
      });
      await settleEntry(entry, null);
      settled++;
      continue;
    }
    const result = reply.result;
    const stamp = typeof result.storeUpdatedAt === 'string' ? result.storeUpdatedAt : undefined;
    if (result.superseded === true || !stamp) {
      // Superseded: the primary's newer state is the truth, and the copy shows it
      // once it syncs. No stamp: an older primary, nothing to wait for.
      log.notif.info('human-inbox replica: queued state change replayed', {
        letterId: entry.letterId, field: entry.field, value: entry.value,
        superseded: result.superseded === true,
      });
      await settleEntry(entry, null);
    } else {
      log.notif.info('human-inbox replica: queued state change applied on the primary', {
        letterId: entry.letterId, field: entry.field, value: entry.value,
      });
      await settleEntry(entry, { ...entry, state: 'applied', storeUpdatedAt: stamp, appliedAt: Date.now() });
    }
    settled++;
  }
  return settled;
}

/** Drop the applied entries the copy has caught up with (the sweep's other half). */
async function pruneApplied(): Promise<void> {
  const index = await readMirrorIndex();
  if (index) {
    await liveEntries(index.lastUpdated);
    await liveTurns(index.letters);
  }
}

/**
 * CLOUD box: replay on every primary bridge (re)connect, and sweep every 60s
 * (replay what is still pending, prune what the copy has caught up with).
 */
export function startHumanInboxQueueFlush(): { stop: () => void } {
  const sweep = (): void => {
    void flushStateQueue()
      .then(() => pruneApplied())
      .catch(err => log.notif.warn('human-inbox replica: sweep failed', { err: String(err) }));
  };
  const timer = setInterval(sweep, FLUSH_INTERVAL_MS);
  timer.unref?.();
  let unhook: (() => void) | null = null;
  let stopped = false;
  void (async () => {
    try {
      const { addPrimaryBridgeConnectedHandler } = await import('../../web/ws/bridge-registry.js');
      // A stop() that ran during the import must not be followed by a hook nobody can remove.
      if (stopped) return;
      unhook = addPrimaryBridgeConnectedHandler(() => {
        void pendingStateCount().then((n) => {
          if (n === 0) return;
          log.notif.info('human-inbox replica: primary bridge connected, replaying queued state changes', { pending: n });
          void flushStateQueue();
        });
      });
    } catch (err) {
      log.notif.warn('human-inbox replica: could not hook the bridge-connected trigger', { err: String(err) });
    }
  })();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
      unhook?.();
    },
  };
}
