/**
 * Human Inbox API client — letters from agents to the human.
 *
 * Mirrors the frozen route contract (docs/plan/human-inbox.md P1):
 *   GET  /api/v1/human-inbox[?archived=1]     envelopes (no bodies)
 *   GET  /api/v1/human-inbox/:id              record + body + thread bodies
 *   POST /api/v1/human-inbox/:id/read|pin|archive
 *   POST /api/v1/human-inbox/:id/answer       { actionId, freeText? }
 *   POST /api/v1/human-inbox/:id/human-reply  { text }
 *
 * The LETTER STORE is canonical for read/pin/archive/answered — the notification
 * envelope in the feed only mirrors it. So every surface reads state from here,
 * never from the notification record.
 */
import { apiGet, apiPost } from './client';
import { keepWrite, type KeptOpts } from './kept-writes';
import type { InboxLetterItem } from './human-inbox-items';
import type { ImageAttachment } from './chat';
import { awaitsUserDecision, decisionAnswered, letterAcknowledged, userWroteBack } from '../../../src/core/human-inbox/open-decision';

export type LetterType = 'completion' | 'action_required' | 'review' | 'info';
export type LetterBodyFormat = 'html' | 'markdown';

export interface LetterAction {
  id: string;
  label: string;
  description?: string;
  /** The option the sender recommends: shown first and marked (core/human-inbox/types.ts). */
  recommended?: boolean;
}

/** Stamped server-side from the caller's session id — an agent can't forge it. */
export interface LetterSender {
  sessionId: string;
  sessionTitle?: string;
  taskId?: string;
  taskTitle?: string;
  project?: string;
  /** Absent when the writing session's host could not be read. */
  host?: string;
  pluginId?: string;
  pluginName?: string;
  agentId?: string;
  via?: 'api';
}

/**
 * Who a letter is from, as the server derives it from the stamped sender (src/core/human-inbox/
 * letter-origin.ts). Every letter is Walnut's own, never outside mail, and every inbox surface leads
 * a letter with this (LetterOriginBadge).
 */
export type LetterOriginKind = 'task' | 'triage' | 'session' | 'walnut' | 'plugin' | 'script';
export interface LetterOrigin {
  kind: LetterOriginKind;
  name: string;
  taskId?: string;
  /** Walnut carries a press out itself, at once: the buttons are no request to an AI. */
  pressActs?: true;
}

/** The short word the badge wears for each origin kind. */
export const LETTER_ORIGIN_KIND_LABEL: Record<LetterOriginKind, string> = {
  task: 'Task',
  triage: 'Triage',
  session: 'Session',
  walnut: 'Walnut',
  plugin: 'Plugin',
  script: 'API',
};

/**
 * The letter's origin: the server's, else (a server older than the field) the same rule from the
 * sender alone, so a letter never reads as having no sender.
 */
export function letterOriginOf(letter: Pick<LetterEnvelope, 'sender' | 'origin'>): LetterOrigin {
  if (letter.origin?.kind && letter.origin.name) return letter.origin;
  const s = letter.sender ?? { sessionId: '', host: '' };
  const sid = s.sessionId ?? '';
  // Mirrors the server's order (src/core/human-inbox/letter-origin.ts) for a server that sends no origin.
  if (s.taskId && (s.agentId === 'triage' || s.project === 'Ask Inbox Triage')) return { kind: 'triage', name: 'Inbox Triage', taskId: s.taskId };
  if (s.taskId) return { kind: 'task', name: s.taskTitle?.trim() || s.sessionTitle?.trim() || 'Walnut task', taskId: s.taskId };
  if (sid && sid !== 'external') return { kind: 'session', name: s.sessionTitle?.trim() || 'Walnut session' };
  if (s.pluginId) return { kind: 'plugin', name: s.pluginName?.trim() || s.pluginId };
  if (s.via === 'api') return { kind: 'script', name: 'A script' };
  return { kind: 'walnut', name: 'Walnut' };
}

/** The task that answered a letter, or wrote a reply turn, in the user's place. */
export interface LetterAnsweredBy {
  sessionId: string;
  taskId?: string;
  name?: string;
  /** The user's own words the task answered on, as it quoted them. */
  userWords?: string;
}

/** How the inbox names a task that answered in the user's place. */
export function answeredByName(by: LetterAnsweredBy, fallback = 'a task'): string {
  return by.name?.trim() || fallback;
}

export interface LetterAnswer {
  actionId: string;
  label: string;
  freeText?: string;
  at: number;
  /** A task answered in the user's place; absent when the user answered. */
  by?: LetterAnsweredBy;
}

export interface LetterThreadEntry {
  from: 'agent' | 'human';
  text: string;
  bodyFormat?: LetterBodyFormat;
  bodyFile?: string;
  at: number;
  items?: InboxLetterItem[];
  /** Rich body content, present only on GET /:id (the list omits all bodies). */
  body?: string;
  /** Size of this turn's document on disk. */
  bodyBytes?: number;
  /** Too big to inline — stream the document from `bodyUrl` instead. */
  bodyDeferred?: boolean;
  bodyUrl?: string;
  /** Human turns only: a task wrote this turn in the user's place. */
  by?: LetterAnsweredBy;
  /** Human turns only: the pictures sent with it, as names under /api/images/. */
  images?: string[];
  /** Human turns only: how far it got. One that failed, or that he took back, answers nothing (open-decision.ts). */
  delivery?: { status: string; reason?: string };
  /**
   * Agent turns only: who wrote the turn (server-stamped). Absent on older turns: unknown,
   * and never the letter's sender, because another session may have written it.
   */
  sender?: LetterSender;
}

/** Index record — what the envelope rows render. No body content. */
export interface LetterEnvelope {
  id: string;
  subject: string;
  type: LetterType;
  bodyFormat: LetterBodyFormat;
  textPreview: string;
  sender: LetterSender;
  /** Who it is from (server-derived; see letterOriginOf for the fallback). */
  origin?: LetterOrigin;
  createdAt: number;
  read: boolean;
  /**
   * When `read` last changed (server-stamped, epoch ms). The clock behind
   * DECISION_SEEN_GRACE_MS: a decision the human has looked at stays an open
   * decision for a short while measured from here. Absent on a letter whose
   * read flag never moved, or one read before the stamp existed.
   */
  readAt?: number;
  pinned: boolean;
  archived: boolean;
  /**
   * Set when it left the inbox without a person archiving it: `task_completed` = its task was
   * completed; `settled` = a decision nobody needs to answer any more (`settled.reason` says why).
   */
  archivedReason?: 'task_completed' | 'settled';
  settled?: { reason: string; at: number; by?: LetterAnsweredBy };
  actions?: LetterAction[];
  items?: InboxLetterItem[];
  answered?: LetterAnswer;
  thread?: LetterThreadEntry[];
  /** Task ids the letter cites — rendered as the usual task pills. */
  taskRefs?: string[];
}

/** GET /:id — the envelope plus the resolved body + thread body contents. */
export interface LetterDetail extends LetterEnvelope {
  /**
   * The document, inline. EMPTY when the server deferred it because it was over
   * LETTER_INLINE_BODY_MAX_BYTES — a 100MB digest never rides this JSON. Check
   * `bodyDeferred` and render from `bodyUrl` in that case.
   */
  body: string;
  thread: LetterThreadEntry[];
  /** The body file is gone; `body` then holds the server's inline note. */
  bodyMissing?: boolean;
  /** Size of the document on disk, whether inlined or deferred. */
  bodyBytes?: number;
  /** The document was too big to inline — stream it from `bodyUrl`. */
  bodyDeferred?: boolean;
  /** Streaming route for the document (`…/:id/body`), same origin. */
  bodyUrl?: string;
}

/**
 * How far a human reply/answer got toward the origin session.
 *
 * `skipped` is NOT a failure: an `external` sender (a hand-started agent) has no
 * session to deliver to, and the answer is still recorded in the thread.
 * `deferred` is not one either: the origin session is parked on a permission
 * prompt, so the answer waits in its queue instead of auto-denying that prompt.
 */
export type LetterDeliveryStatus = 'delivered' | 'queued' | 'deferred' | 'skipped' | 'failed' | 'unknown';

export interface LetterActionResult {
  delivery: LetterDeliveryStatus;
  /** Machine-readable why, for skipped/failed (mapped to human text by the UI). */
  reason?: string;
  letter?: LetterDetail;
}

const BASE = '/api/v1/human-inbox';

type Json = Record<string, unknown>;

const asRecord = (v: unknown): Json => (v && typeof v === 'object' ? v as Json : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * Unwrap a list response. The route returns the envelope array; accept the
 * common wrapper shapes too so a wrapped payload degrades to "renders fine"
 * instead of "inbox looks empty".
 */
function unwrapList(raw: unknown): LetterEnvelope[] {
  if (Array.isArray(raw)) return raw as LetterEnvelope[];
  const obj = asRecord(raw);
  for (const key of ['letters', 'items', 'feed', 'data']) {
    const v = obj[key];
    if (Array.isArray(v)) return v as LetterEnvelope[];
  }
  return [];
}

/** The body text of a letter or thread entry, whichever field carries it. */
function pickBody(o: Json): string {
  return str(o.body) ?? str(o.bodyContent) ?? str(o.html) ?? str(o.markdown) ?? '';
}

function normalizeDetail(raw: unknown): LetterDetail {
  const outer = asRecord(raw);
  // `{ letter: {...}, body, thread }` and a flat record are both accepted; the
  // body/thread always win from the outer object when it carries them.
  const inner = asRecord(outer.letter ?? outer);
  const record = { ...inner, ...(outer.letter ? outer : {}) } as Json;
  const threadRaw = Array.isArray(record.thread) ? record.thread : [];
  const thread: LetterThreadEntry[] = threadRaw.map((e) => {
    const entry = asRecord(e);
    const body = pickBody(entry);
    return {
      from: entry.from === 'human' ? 'human' : 'agent',
      text: str(entry.text) ?? '',
      at: typeof entry.at === 'number' ? entry.at : 0,
      ...(entry.bodyFormat === 'html' || entry.bodyFormat === 'markdown'
        ? { bodyFormat: entry.bodyFormat as LetterBodyFormat } : {}),
      ...(str(entry.bodyFile) ? { bodyFile: str(entry.bodyFile) } : {}),
      ...(body ? { body } : {}),
      ...(typeof entry.bodyBytes === 'number' ? { bodyBytes: entry.bodyBytes } : {}),
      ...(entry.bodyDeferred === true ? { bodyDeferred: true } : {}),
      ...(str(entry.bodyUrl) ? { bodyUrl: str(entry.bodyUrl) } : {}),
      ...(Array.isArray(entry.items) ? { items: entry.items as InboxLetterItem[] } : {}),
      ...(entry.by && typeof (entry.by as Json).sessionId === 'string' ? { by: entry.by as unknown as LetterAnsweredBy } : {}),
      ...(entry.from === 'human' && str(asRecord(entry.delivery).status) ? { delivery: entry.delivery as NonNullable<LetterThreadEntry['delivery']> } : {}),
      ...(entry.from !== 'human' && entry.sender && typeof (entry.sender as Json).sessionId === 'string' && (entry.sender as Json).sessionId
        ? { sender: entry.sender as unknown as LetterSender } : {}),
      ...(Array.isArray(entry.images) && entry.images.length
        ? { images: (entry.images as unknown[]).filter((n): n is string => typeof n === 'string' && /^[\w.-]+$/.test(n)) } : {}),
    };
  });
  return {
    ...(record as unknown as LetterEnvelope),
    body: pickBody(record),
    thread,
    ...(typeof record.bodyBytes === 'number' ? { bodyBytes: record.bodyBytes } : {}),
    ...(record.bodyDeferred === true ? { bodyDeferred: true } : {}),
    ...(str(record.bodyUrl) ? { bodyUrl: str(record.bodyUrl) } : {}),
  };
}

const DELIVERY_STATUSES = new Set(['delivered', 'queued', 'deferred', 'skipped', 'failed']);

/**
 * Map the write routes' `{ letter, delivery }` into one delivery vocabulary.
 * The server sends `delivery` as an OBJECT (`{status, reason?, sessionId?,
 * messageId?}`); a bare string is accepted too so an older/relayed payload still
 * reads as a status instead of silently becoming 'unknown'.
 */
function normalizeResult(raw: unknown): LetterActionResult {
  const o = asRecord(raw);
  const d = asRecord(o.delivery);
  const status = str(d.status) ?? str(o.delivery) ?? str(o.deliveryStatus);
  const delivery: LetterDeliveryStatus = status && DELIVERY_STATUSES.has(status)
    ? status as LetterDeliveryStatus
    : 'unknown';
  const reason = str(d.reason) ?? str(o.deliveryError);
  return {
    delivery,
    ...(reason ? { reason } : {}),
    ...(o.letter ? { letter: normalizeDetail(o) } : {}),
  };
}

/** Human text for a delivery outcome — the reader shows it non-blocking. */
export function deliveryText(delivery: LetterDeliveryStatus, reason?: string): string {
  switch (delivery) {
    case 'queued':
    case 'delivered':
      return 'Sent to the agent';
    case 'deferred':
      return 'Queued — the agent is waiting on a permission prompt, so your answer '
        + 'reaches it when that prompt is resolved';
    case 'skipped':
      return reason === 'origin_session_gone'
        ? 'Saved — the sending session is gone, so nothing was delivered'
        : 'Saved — this letter has no origin session to answer';
    case 'failed':
      return 'Saved, but delivery to the agent failed';
    default:
      return 'Saved';
  }
}

/** Envelope list, newest first is NOT guaranteed by the server — callers sort. */
export async function listLetters(
  opts?: { archived?: boolean; signal?: AbortSignal },
): Promise<LetterEnvelope[]> {
  const raw = await apiGet<unknown>(
    BASE,
    opts?.archived ? { archived: '1' } : undefined,
    { signal: opts?.signal, timeoutMs: 12_000 },
  );
  return unwrapList(raw);
}

export async function getLetter(id: string, opts?: { signal?: AbortSignal }): Promise<LetterDetail> {
  const raw = await apiGet<unknown>(
    `${BASE}/${encodeURIComponent(id)}`,
    undefined,
    { signal: opts?.signal, timeoutMs: 15_000 },
  );
  return normalizeDetail(raw);
}

export async function setLetterRead(id: string, read: boolean): Promise<void> {
  await apiPost(`${BASE}/${encodeURIComponent(id)}/read`, { read });
}

export async function setLetterPinned(id: string, pinned: boolean): Promise<void> {
  await apiPost(`${BASE}/${encodeURIComponent(id)}/pin`, { pinned });
}

export async function setLetterArchived(id: string, archived: boolean): Promise<void> {
  await apiPost(`${BASE}/${encodeURIComponent(id)}/archive`, { archived });
}

/** Click ONE action button. 409 = already answered (the store is the referee). */
export async function answerLetter(
  id: string,
  actionId: string,
  freeText?: string,
  images?: ImageAttachment[],
  /** `drewTo`: pressed on its thread's card, which went that far: it reads the rest of its Request there. */
  { drewTo, thread, ...kept }: KeptOpts & { drewTo?: string | undefined; /** The thread on whose card it is answered. */ thread?: string | undefined } = {},
): Promise<LetterActionResult> {
  const raw = await keepWrite<unknown>({
    method: 'POST', path: `${BASE}/${encodeURIComponent(id)}/answer`,
    body: { actionId, ...(freeText ? { freeText } : {}), ...(drewTo ? { threadDrewTo: drewTo } : {}) }, ...(images?.length ? { pictures: images } : {}), drafts: [`draft:letter-reply:${id}`, `draft:letter-note:${id}`], ...(thread ? { thread } : {}),
  }, kept);
  return normalizeResult(raw);
}

/** Free-text reply from the human — threads under the letter and is delivered. */
export async function humanReplyToLetter(id: string, text: string, images?: ImageAttachment[], { drewTo, thread, ...kept }: KeptOpts & { drewTo?: string | undefined; thread?: string | undefined } = {}): Promise<LetterActionResult> {
  // Run again after a restart cut it mid-write it would be on the letter twice.
  const raw = await keepWrite<unknown>({ method: 'POST', path: `${BASE}/${encodeURIComponent(id)}/human-reply`, body: { text, ...(drewTo ? { threadDrewTo: drewTo } : {}) }, ...(images?.length ? { pictures: images } : {}), once: true, drafts: [`draft:letter-reply:${id}`], ...(thread ? { thread } : {}) }, kept);
  return normalizeResult(raw);
}

/** Sort order for the inbox: pinned first, then newest. */
export function compareLetters(a: LetterEnvelope, b: LetterEnvelope): number {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  return (b.createdAt ?? 0) - (a.createdAt ?? 0);
}

/** An action_required letter nobody has answered yet — a real to-do. */
export function isAwaitingDecision(l: LetterEnvelope): boolean {
  // The server's one rule (an option picked or words written back answer it), so the inbox, the
  // Org page and the task's own status agree.
  return awaitsUserDecision(l);
}

/**
 * How long a decision the human has READ but not answered stays an open decision
 * (the Org page's answer cards, the phone Inbox's Action needed chip, the task's
 * own status on the server). Never Needs Action: letters are Inbox mail. Five
 * minutes: long enough that the card does not vanish from under the cursor while
 * the human is still dealing with it (in Slack, in a terminal), short enough
 * that a glance the next day shows only new asks.
 */
export const DECISION_SEEN_GRACE_MS = 5 * 60 * 1000;

/**
 * A decision the human has NOT looked at yet: the rule the phone Inbox's Action
 * needed count ports to Swift (ModelsInbox.swift), kept here as its reference.
 *
 * Reading a decision letter is the human taking it on, exactly as reading a
 * letter clears it from the Inbox badge: a Slack ask the human read and then
 * handled in Slack never gets a button click here, and a badge that kept
 * counting it (the rail once read 15 with nothing new in it) stopped meaning
 * anything. "Mark unread" puts it back.
 */
export function isUnseenDecision(l: LetterEnvelope): boolean {
  return isAwaitingDecision(l) && !l.read;
}

/**
 * When a read-but-unanswered decision stops being open, or null when
 * it has no such deadline (unread, answered, archived, or read before the server
 * stamped `readAt`, which counts as "seen long ago").
 */
export function decisionGraceEndsAt(l: LetterEnvelope): number | null {
  if (!isAwaitingDecision(l) || !l.read) return null;
  return typeof l.readAt === 'number' ? l.readAt + DECISION_SEEN_GRACE_MS : null;
}

/**
 * Whether a decision is still open at `now`: unread, or read within the grace
 * window. The count (isUnseenDecision's rule) drops the moment the letter is
 * read; the row lingers so the human can still find what they just opened. A letter read before `readAt` existed is treated as seen long ago.
 *
 * `readAt` is a wall clock: the browser's until the next list refresh (the
 * store stamps the flip), the server's after. A skew between the two shifts the
 * window by the skew; on the primary they are the same machine, and on a phone
 * or replica a few seconds against five minutes is noise.
 */
export function isOpenDecision(l: LetterEnvelope, now = Date.now()): boolean {
  if (!isAwaitingDecision(l)) return false;
  if (!l.read) return true;
  const endsAt = decisionGraceEndsAt(l);
  return endsAt !== null && now < endsAt;
}

/**
 * A letter that PROMISED a decision and carries nothing to decide with.
 *
 * The server now refuses to accept one, so this only ever matches a letter
 * already on disk. It still has to be named, because the reader used to gate the
 * whole decision block on `actions.length > 0` and so showed an "Action needed"
 * badge above a document with no way to answer it.
 */
export function isDecisionWithoutOptions(l: LetterEnvelope): boolean {
  return l.type === 'action_required' && (l.actions?.length ?? 0) === 0 && !l.answered;
}

const LETTER_TYPE_LABEL: Record<LetterType, string> = {
  completion: 'Completed',
  action_required: 'Action needed',
  review: 'Review',
  info: 'Info',
};

/**
 * The reader offers the letter's choices. A task's answer for the user stays theirs to change. One settled asks nothing
 * any more (its task completed, its sender said why, another question took its place): the server refuses
 * a press on its choices, so none is offered; Unarchive makes it ask again. With `replyEnds`
 * (threads_answer_before_ask, the server's rule) a written reply ends it: a new decision comes as a new one.
 */
export const takesDecision = (l: LetterEnvelope, replyEnds: boolean): boolean =>
  l.type === 'action_required' && !!l.actions?.length && !l.settled && (!l.answered || !!l.answered.by) && !(replyEnds && userWroteBack(l));

/**
 * What a letter's badge says, and the kind its colour is of: its kind, or, for a decision that no longer
 * waits, how it ended. A letter with a written reply must not say "Action needed": that asks for a step already taken.
 * The phone's copy: Letter.endedWord (ModelsInbox.swift).
 */
export function letterBadge(l: LetterEnvelope): { label: string; type: LetterType } {
  const over = l.type === 'action_required' && (l.answered ? 'Answered' : l.settled ? 'Settled' : decisionAnswered(l) && (letterAcknowledged(l) ? 'Acknowledged' : 'Replied'));
  return over ? { label: over, type: 'info' } : { label: LETTER_TYPE_LABEL[l.type] ?? l.type, type: l.type };
}
