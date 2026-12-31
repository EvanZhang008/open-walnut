/**
 * Defensive normalization of the letter index.
 *
 * The index is a JSON file several processes write (routes, ops, the cloud
 * replica), so the store must treat whatever it reads as untrusted: a corrupt or
 * half-written record can never throw at a caller and can never take the whole
 * inbox down with it. Rule applied here: a record survives if it has a usable
 * id, and every OTHER field is repaired to a sane default; a record without an
 * id-shaped id is dropped, because its id is what names its body file.
 */

import {
  LETTER_TYPES,
  type LetterAction,
  type LetterAnswer,
  type LetterRecord,
  type LetterSender,
  type LetterType,
  type ThreadEntry,
  type LetterAnsweredBy,
  type LetterSettled,
  type ThreadEntryDelivery,
} from './types.js';
import { cleanLegacyPreview } from './preview.js';
import { normalizeItems, disableDuplicateItems } from './item-schema.js';
import { cleanPictureNames } from '../answer-pictures.js';
import { normalizeCredentialAsk } from './credential-ask.js';
import { boxRefOf, drewToOf, type BoxRef } from '../org/box-ref.js';

/** How many joined op keys a letter keeps (letter-fold.ts): the newest win, an alert's retry is soon after its send. */
export const JOINED_OPS_MAX = 20;

/** `lt-<timestamp36>-<rand>` — the only id shape that can name a body file. */
export const LETTER_ID_RE = /^lt-[0-9a-z]{1,12}-[0-9a-z]{4,12}$/;
/** Body file names we will open: `<id>.html|.md` or `<id>.r<n>.html|.md`. */
export const BODY_FILE_RE = /^lt-[0-9a-z]{1,12}-[0-9a-z]{4,12}(?:\.r\d{1,4})?\.(?:html|md)$/;
/** A human reply's client id, as `POST .../human-reply` accepts `clientId`. */
export const CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

const DELIVERY_STATUSES: ReadonlySet<string> = new Set(['pending', 'queued', 'deferred', 'skipped', 'failed']);

export interface LetterStoreFile {
  version: 1;
  /**
   * ISO stamp of the last write, set by the store on EVERY save (see withStore).
   * This is the file's content clock: git-sync's LWW merge reads exactly this
   * top-level field (contentClockMs in src/integrations/git-sync.ts) and prefers
   * the newer content, instead of the box whose 30s tick happened to commit last.
   */
  lastUpdated?: string;
  /** Written by a Walnut that keeps folds beside the index (fold-keep.ts); an older one drops it. */
  foldsKept?: true;
  letters: LetterRecord[];
}

export function emptyStore(): LetterStoreFile {
  return { version: 1, letters: [] };
}

export function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function normalizeActions(raw: unknown): LetterAction[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const actions = raw
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .filter(a => typeof a.id === 'string' && a.id.length > 0 && typeof a.label === 'string')
    .map(a => ({
      id: a.id as string,
      label: a.label as string,
      ...(typeof a.description === 'string' ? { description: a.description } : {}),
      ...(a.recommended === true ? { recommended: true } : {}),
    }));
  return actions.length > 0 ? actions : undefined;
}

function normalizeThread(raw: unknown): ThreadEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ThreadEntry[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const from = e.from === 'human' ? 'human' : e.from === 'agent' ? 'agent' : null;
    if (!from) continue;
    out.push({
      from,
      text: str(e.text),
      at: typeof e.at === 'number' ? e.at : 0,
      ...(e.bodyFormat === 'html' || e.bodyFormat === 'markdown' ? { bodyFormat: e.bodyFormat } : {}),
      ...(typeof e.bodyFile === 'string' ? { bodyFile: e.bodyFile } : {}),
      ...(typeof e.bodyBytes === 'number' && e.bodyBytes >= 0 ? { bodyBytes: e.bodyBytes } : {}),
      // Human turns only. Both survive a rewrite: dropping `clientId` would let a
      // retried reply land twice, and dropping `delivery` would make a reopened
      // letter forget whether the reply reached the agent.
      ...(from === 'human' && typeof e.clientId === 'string' && CLIENT_ID_RE.test(e.clientId)
        ? { clientId: e.clientId } : {}),
      ...(from === 'human' ? normalizeDelivery(e.delivery) : {}),
      ...(from === 'human' ? normalizeBy(e.by) : {}),
      ...(from === 'human' ? normalizePlace(e) : {}),
      // The pictures sent with it survive a rewrite too (core/answer-pictures.ts).
      ...(from === 'human' && Array.isArray(e.images) && cleanPictureNames(e.images).length ? { images: cleanPictureNames(e.images) } : {}),
      ...(from === 'agent' && e.items !== undefined ? { items: normalizeItems(e.items) } : {}),
      // Only a writer that was recorded: an old turn stays unknown, never a guessed external/local.
      ...(from === 'agent' && hasRecordedSender(e.sender) ? { sender: normalizeSender(e.sender) } : {}),
    });
  }
  return out;
}

/** Where on its thread's card he gave it (`drewTo`, `box`): lost in a rewrite, his answer would read nothing there. */
function normalizePlace(raw: Record<string, unknown>): { drewTo?: string; box?: BoxRef } {
  const b = raw.box && typeof raw.box === 'object' ? raw.box as Record<string, unknown> : undefined;
  const box = b && boxRefOf(b.re, b.at, Array.isArray(b.replies) ? b.replies.join(',') : undefined, b.reply, b.drewTo);
  return { ...drewToOf(raw.drewTo), ...(box ? { box } : {}) };
}

function hasRecordedSender(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const sid = (raw as Record<string, unknown>).sessionId;
  return typeof sid === 'string' && sid.length > 0;
}

/** `was`: a task's answer his own took the place of, one deep. */
function normalizeAnswer(v: unknown, deep = true): LetterAnswer | undefined {
  const a = v && typeof v === 'object' ? v as Record<string, unknown> : undefined;
  if (typeof a?.actionId !== 'string') return undefined;
  const was = deep ? normalizeAnswer(a.was, false) : undefined;
  return {
    actionId: a.actionId,
    label: str(a.label, a.actionId),
    at: typeof a.at === 'number' ? a.at : 0,
    ...(typeof a.freeText === 'string' ? { freeText: a.freeText } : {}),
    ...normalizeBy(a.by),
    ...normalizePlace(a),
    ...(was ? { was } : {}),
  };
}

/** Which task answered in the user's place (LetterAnsweredBy); absent = the user. */
function normalizeBy(raw: unknown): { by?: LetterAnsweredBy } {
  if (!raw || typeof raw !== 'object') return {};
  const b = raw as Record<string, unknown>;
  if (typeof b.sessionId !== 'string' || !b.sessionId) return {};
  return {
    by: {
      sessionId: b.sessionId,
      ...(typeof b.taskId === 'string' && b.taskId ? { taskId: b.taskId } : {}),
      ...(typeof b.name === 'string' && b.name ? { name: b.name.slice(0, 200) } : {}),
      ...(typeof b.userWords === 'string' && b.userWords ? { userWords: b.userWords.slice(0, 4_000) } : {}),
    },
  };
}

/** A decision letter's settle record (LetterSettled), kept through a rewrite. */
function normalizeSettled(raw: unknown): { settled?: LetterSettled } {
  if (!raw || typeof raw !== 'object') return {};
  const s = raw as Record<string, unknown>;
  if (typeof s.reason !== 'string' || !s.reason) return {};
  return {
    settled: {
      reason: s.reason.slice(0, 400),
      at: typeof s.at === 'number' ? s.at : 0,
      ...normalizeBy(s.by),
      ...(s.replaced === true ? { replaced: true as const } : {}),
    },
  };
}

function normalizeDelivery(raw: unknown): { delivery?: ThreadEntryDelivery } {
  if (!raw || typeof raw !== 'object') return {};
  const d = raw as Record<string, unknown>;
  if (typeof d.status !== 'string' || !DELIVERY_STATUSES.has(d.status)) return {};
  return {
    delivery: {
      status: d.status as ThreadEntryDelivery['status'],
      at: typeof d.at === 'number' ? d.at : 0,
      ...(typeof d.reason === 'string' ? { reason: d.reason } : {}),
      ...(typeof d.sessionId === 'string' ? { sessionId: d.sessionId } : {}),
      ...(typeof d.row === 'string' ? { row: d.row } : {}),
    },
  };
}

/** Also used at send time, so a route can never stamp a sender-less letter. */
export function normalizeSender(raw: unknown): LetterSender {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const sessionId = str(s.sessionId, 'external');
  // Sending records a known local host explicitly; reading an older missing host never invents one.
  const host = typeof s.host === 'string' ? s.host : undefined;
  return {
    sessionId,
    ...(host !== undefined ? { host } : {}),
    ...(typeof s.sessionTitle === 'string' ? { sessionTitle: s.sessionTitle } : {}),
    ...(typeof s.taskId === 'string' ? { taskId: s.taskId } : {}),
    ...(typeof s.taskTitle === 'string' ? { taskTitle: s.taskTitle } : {}),
    ...(typeof s.project === 'string' ? { project: s.project } : {}),
    // A plugin-sent letter keeps its owner through a normalize round trip. Dropping it here
    // would leave `walnut.letters.onAnswered` unable to tell its own letters from any other
    // `external` sender's, which is the whole reason the field exists.
    ...(typeof s.pluginId === 'string' ? { pluginId: s.pluginId } : {}),
    ...(typeof s.pluginName === 'string' && s.pluginName ? { pluginName: s.pluginName.slice(0, 200) } : {}),
    ...(typeof s.agentId === 'string' && s.agentId ? { agentId: s.agentId.slice(0, 100) } : {}),
    ...(s.via === 'api' ? { via: 'api' as const } : {}),
  };
}

/** One letter as normalizeStore makes it (null: not a letter). */
export function normalizeLetterRecord(raw: unknown): LetterRecord | null {
  return normalizeRecord(raw);
}

function normalizeRecord(raw: unknown): LetterRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !LETTER_ID_RE.test(r.id)) return null;
  const type = LETTER_TYPES.includes(r.type as LetterType) ? (r.type as LetterType) : 'info';
  const answered = normalizeAnswer(r.answered);
  const actions = normalizeActions(r.actions);
  return disableDuplicateItems({
    id: r.id,
    subject: str(r.subject, '(no subject)'),
    type,
    bodyFormat: r.bodyFormat === 'html' ? 'html' : 'markdown',
    textPreview: cleanLegacyPreview(str(r.textPreview)),
    sender: normalizeSender(r.sender),
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
    read: r.read === true,
    // Both survive normalization. `bodyBytes` is load-bearing (a replica compares
    // its own copy of the body against it); `readAt` drives the console's Needs
    // Action grace window for a read decision, and dropping it on a rewrite would
    // make every such letter look "seen long ago" — see LetterRecord.readAt.
    ...(typeof r.readAt === 'number' && r.readAt > 0 ? { readAt: r.readAt } : {}),
    ...(typeof r.bodyBytes === 'number' && r.bodyBytes >= 0 ? { bodyBytes: r.bodyBytes } : {}),
    pinned: r.pinned === true,
    archived: r.archived === true,
    // Same reason as readAt: a rewrite must not erase when the flag moved.
    ...(typeof r.pinnedAt === 'number' && r.pinnedAt > 0 ? { pinnedAt: r.pinnedAt } : {}),
    ...(typeof r.archivedAt === 'number' && r.archivedAt > 0 ? { archivedAt: r.archivedAt } : {}),
    ...(r.archived === true && (r.archivedReason === 'task_completed' || r.archivedReason === 'settled') ? { archivedReason: r.archivedReason } : {}),
    ...normalizeSettled(r.settled),
    thread: normalizeThread(r.thread),
    ...(actions ? { actions } : {}),
    ...(r.items !== undefined ? { items: normalizeItems(r.items) } : {}),
    ...(answered ? { answered } : {}),
    ...(Array.isArray(r.taskRefs)
      ? { taskRefs: r.taskRefs.filter((t): t is string => typeof t === 'string') }
      : {}),
    // A rewrite must keep it: it is what makes a redrain of the same journal op a no-op.
    ...(typeof r.createdByOp === 'string' && r.createdByOp ? { createdByOp: r.createdByOp } : {}),
    // A rewrite must keep it: it is how an alert's retry finds the letter its send joined (letter-fold.ts).
    ...(Array.isArray(r.joinedOps) && r.joinedOps.some((o) => typeof o === 'string' && o)
      ? { joinedOps: r.joinedOps.filter((o): o is string => typeof o === 'string' && !!o).slice(-JOINED_OPS_MAX) }
      : {}),
    // A rewrite must keep it: it is how the node's next update of the absence finds its thread.
    ...awayThreadOf(r.awayThread),
    ...(normalizeCredentialAsk(r.credentialAsk) ? { credentialAsk: normalizeCredentialAsk(r.credentialAsk)! } : {}),
    ...(normalizeCredentialAsk(r.credentialAsked) ? { credentialAsked: normalizeCredentialAsk(r.credentialAsked)! } : {}),
    ...(r.credentialNamed === true ? { credentialNamed: true as const } : {}),
    ...(typeof r.signInDoneAt === 'number' && Number.isFinite(r.signInDoneAt) ? { signInDoneAt: r.signInDoneAt } : {}),
  });
}

/** Wrong version / non-array letters → fresh store, same as the notif store. */
export function normalizeStore(raw: unknown): LetterStoreFile {
  const parsed = raw as LetterStoreFile | null;
  if (parsed?.version !== 1 || !Array.isArray(parsed?.letters)) return emptyStore();
  const letters: LetterRecord[] = [];
  for (const entry of parsed.letters) {
    const record = normalizeRecord(entry);
    if (record) letters.push(record);
  }
  return {
    version: 1,
    ...(typeof parsed.lastUpdated === 'string' ? { lastUpdated: parsed.lastUpdated } : {}),
    ...(parsed.foldsKept === true ? { foldsKept: true as const } : {}),
    letters,
  };
}

function awayThreadOf(v: unknown): { awayThread?: { taskId: string; since: number | null } } {
  const a = v && typeof v === 'object' ? v as { taskId?: unknown; since?: unknown } : null;
  if (!a || typeof a.taskId !== 'string' || !a.taskId) return {};
  return { awayThread: { taskId: a.taskId, since: typeof a.since === 'number' && Number.isFinite(a.since) ? a.since : null } };
}
