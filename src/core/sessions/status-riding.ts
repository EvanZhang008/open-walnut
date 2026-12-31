/**
 * What rides a session's next message about the tasks it follows. A VP and Main track their tasks
 * the way a leader tracks its workers, and an idle node keeps its updates for its next turn, so
 * an update never starts a turn by itself. Two writers fill it: status-push.ts (a task's settled status moved: one line
 * of Walnut's record) and org-follow.ts (a task's turn ended, it completed or it erred: the
 * subtask-notice envelope with its last message). Nothing here wakes a session: the items ride the
 * next message into it (session-message-queue.ts sendMessageToSession), in front of it.
 *
 * One item per task per session, so no node hears the same change twice: the newest turn notice
 * (a stop, a block, a park replace one another), a completion or an error, and the newest status
 * line, told together as one envelope (the status line inside the notice). A status line or a team
 * note that comes after a notice already told says that move again, so each session remembers the
 * notices it was told (noticeToldSince) and those skip it. A session's items are kept on disk
 * (cache/status-riding.json, never synced: it is queue state) so a restart, a deploy say, keeps what
 * an idle VP has not read; an item unread for RIDE_MAX_MS is dropped (the live lists have moved on).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { log } from '../../logging/index.js';
import { addToEnvelopeBody, buildWalnutMessage as buildMessage } from '../peers/walnut-message-tag.js';
import { standingLine } from '../hints/standing-lines.js';

/** A ride-along item older than this is dropped unread: the live list has moved on. */
export const RIDE_MAX_MS = 3 * 24 * 60 * 60_000;
/** At most this many tasks ride one session: the oldest status lines go first, a completion or an
 *  error last (task_get and the Brief have the rest). */
const MAX_ITEMS = 20;
/** How long a told notice keeps a later line or team note about the same task quiet. */
const TOLD_KEEP_MS = 24 * 60 * 60_000;

export type RideNoticeKind = 'stopped' | 'blocked' | 'waiting' | 'completed' | 'error';
interface Part {
  text: string; at: number;
  /** The decision the task asked the user when it was written (ask-decision.ts key): once told, a
   *  later stop of the task still asking it is no news to this session (decisionToldTo). On a refused card
   *  line: the mark of its whole text (org/reply-card-again.ts), kept the same way once told. */
  decision?: string;
  /** A status line: the state its move went to (status-push.ts), so a task now waiting on its machine keeps it. */
  state?: string;
  /** A line that asks the session for a word or a step in its next reply (thread-for-now-propose.ts, a card line's telling that
   *  names a call): told under its own head, after the status close, so the close's "nothing above asks you to act" stays true. */
  asks?: boolean;
}
interface Item {
  at: number;
  line?: Part;
  /** The newest stop, block or park. */
  turn?: Part & { kind: RideNoticeKind };
  /** A completion or an error: kept when a later turn notice comes (a reopen). */
  end?: Part & { kind: RideNoticeKind };
}

const riding = new Map<string, Map<string, Item>>();
/** Session id → task id → when a notice about it (its edge) was last told to that session. */
const toldNotices = new Map<string, Map<string, number>>();
/** Session id → task id → the decision (key) a told notice or line said it asks the user, and when. */
const toldDecisions = new Map<string, Map<string, { key: string; at: number }>>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let filePath: string | null = null;

async function storePath(): Promise<string> {
  if (filePath) return filePath;
  const { WALNUT_HOME } = await import('../../constants.js');
  filePath = path.join(WALNUT_HOME, 'cache', 'status-riding.json');
  return filePath;
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; void save(); }, 1_000);
  saveTimer.unref?.();
}

/** The last save begun: each waits for the one before it. */
let saving: Promise<void> = Promise.resolve();

/**
 * Writes the items as they are now (read before the first await). One write at a time, in the order they were asked for:
 * side by side, a slow older one landed after a newer one, and a restart then told a session a decision it had been told.
 */
function save(): Promise<void> {
  const out: Record<string, Record<string, Item>> = {};
  for (const [sid, items] of riding) if (items.size) out[sid] = Object.fromEntries(items);
  // The decisions each session was told, so a restart does not tell a stop of the same one again.
  const told: Record<string, Record<string, { key: string; at: number }>> = {};
  for (const [sid, m] of toldDecisions) if (m.size) told[sid] = Object.fromEntries(m);
  const text = JSON.stringify({ version: 1, sessions: out, told });
  return saving = saving.then(async () => {
    try {
      const file = await storePath();
      await fs.mkdir(path.dirname(file), { recursive: true });
      const { writeFileAtomic } = await import('../config-store.js');
      await writeFileAtomic(file, text);
    } catch (err) {
      log.session.warn('status riding: not saved', { error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/**
 * A session's id changed (an engine switch, an ACP id's replacement: session-queue-park.ts
 * migrateSessionQueue): what rides its next message, and what it was told, go to the new id, as
 * its queue and held notices do. The newer item of a task wins when both ids hold one.
 */
export function moveRiding(fromSid: string, toSid: string): number {
  if (!fromSid || !toSid || fromSid === toSid) return 0;
  let moved = 0;
  const from = riding.get(fromSid);
  if (from?.size) {
    const to = riding.get(toSid) ?? new Map<string, Item>();
    for (const [task, item] of from) {
      const there = to.get(task);
      if (!there || there.at < item.at) to.set(task, item);
      moved++;
    }
    riding.set(toSid, to);
  }
  riding.delete(fromSid);
  for (const told of [toldNotices, toldDecisions] as Map<string, Map<string, unknown>>[]) {
    const m = told.get(fromSid);
    if (!m) continue;
    const into = told.get(toSid) ?? new Map<string, unknown>();
    for (const [task, v] of m) if (!into.has(task)) into.set(task, v);
    told.set(toSid, into);
    told.delete(fromSid);
  }
  if (moved) scheduleSave();
  return moved;
}

/** Boot: what was riding before the restart. */
export async function loadRiding(now = Date.now()): Promise<number> {
  try {
    const raw = JSON.parse(await fs.readFile(await storePath(), 'utf8')) as {
      sessions?: Record<string, Record<string, Item>>; told?: Record<string, Record<string, { key?: unknown; at?: unknown }>>;
    };
    for (const [sid, m] of Object.entries(raw.told ?? {})) {
      for (const [taskId, d] of Object.entries(m ?? {})) {
        if (typeof d?.key !== 'string' || typeof d.at !== 'number' || now - d.at > RIDE_MAX_MS || toldDecisions.get(sid)?.has(taskId)) continue;
        noteToldDecision(sid, taskId, d.key, d.at);
      }
    }
    let n = 0;
    for (const [sid, items] of Object.entries(raw.sessions ?? {})) {
      const held = riding.get(sid) ?? new Map<string, Item>();
      for (const [key, item] of Object.entries(items)) {
        if (!item || typeof item.at !== 'number' || now - item.at > RIDE_MAX_MS || held.has(key)) continue;
        held.set(key, item);
        n++;
      }
      if (held.size) riding.set(sid, held);
    }
    return n;
  } catch {
    return 0;
  }
}

function slot(sid: string, key: string, now: number): Item {
  const held = riding.get(sid) ?? new Map<string, Item>();
  riding.set(sid, held);
  const item = held.get(key) ?? { at: now };
  held.delete(key);
  held.set(key, item);
  item.at = now;
  // Past the cap the oldest go first: a status line before a notice, a completion or an error last.
  while (held.size > MAX_ITEMS) {
    const rank = (v: Item) => (v.end ? 2 : v.turn ? 1 : 0);
    let drop: string | undefined;
    for (const want of [0, 1, 2]) {
      for (const [id, v] of held) if (id !== key && rank(v) === want) { drop = id; break; }
      if (drop) break;
    }
    if (!drop) break;
    log.session.info('status riding: an item dropped past the cap', { sessionId: sid, taskId: drop, kind: held.get(drop)?.end?.kind ?? held.get(drop)?.turn?.kind ?? 'line' });
    held.delete(drop);
  }
  return item;
}

/** Whether a notice about `taskId` was told to the session at or after `sinceMs` (or still rides). */
export function noticeToldSince(sid: string, taskId: string, sinceMs: number): boolean {
  const item = riding.get(sid)?.get(taskId);
  if (item?.turn || item?.end) return true;
  const at = toldNotices.get(sid)?.get(taskId);
  return at !== undefined && at >= sinceMs;
}

/** The tasks whose notice rides the session's next message or was told to it at or after `sinceMs`. */
export function noticeKeysSince(sid: string, sinceMs: number): Set<string> {
  const out = new Set<string>();
  for (const [id, v] of riding.get(sid) ?? []) if (v.turn || v.end) out.add(id);
  for (const [id, at] of toldNotices.get(sid) ?? []) if (at >= sinceMs) out.add(id);
  return out;
}

/** The decision (ask-decision.ts key) the session was last told `taskId` asks the user, if any. */
export function decisionToldTo(sid: string, taskId: string): string | undefined {
  return toldDecisions.get(sid)?.get(taskId)?.key;
}

/** What a line riding under `key` was last told as (its `decision`), and when. */
export const lineToldUnder = (sid: string, key: string): { key: string; at: number } | undefined => toldDecisions.get(sid)?.get(key);

/** A line of `key` was told by another path than the riding note (a note of its own, a row of the status question). */
export function noteLineTold(sid: string, key: string, mark: string | undefined, at = Date.now()): void {
  noteToldDecision(sid, key, mark, at);
}

/** What was told under the keys that begin with `prefix` was not read after all, or is held no more. */
export function forgetLinesTold(sid: string, prefix: string): void {
  const told = toldDecisions.get(sid);
  const gone = [...(told?.keys() ?? [])].filter((k) => k.startsWith(prefix));
  for (const k of gone) told!.delete(k);
  if (told?.size === 0) toldDecisions.delete(sid);
  if (gone.length) scheduleSave();
}

function noteToldDecision(sid: string, taskId: string, key: string | undefined, at: number): void {
  if (!key) return;
  const told = toldDecisions.get(sid) ?? new Map<string, { key: string; at: number }>();
  told.set(taskId, { key, at });
  toldDecisions.set(sid, told);
  scheduleSave();
}

function noteTold(sid: string, taskId: string, at: number): void {
  const told = toldNotices.get(sid) ?? new Map<string, number>();
  told.set(taskId, Math.max(at, told.get(taskId) ?? 0));
  toldNotices.set(sid, told);
}

/**
 * A status line about `key` (a task, or a subject such as a handed-on request). `movedAt`: when the
 * move it tells happened; a notice about the task told since (about then) said it already.
 */
export function rideLine(sid: string, key: string, line: string, now = Date.now(), movedAt?: number, decision?: string, state?: string, asks?: boolean): boolean {
  if (movedAt !== undefined && !riding.get(sid)?.get(key)?.turn && !riding.get(sid)?.get(key)?.end
    && noticeToldSince(sid, key, movedAt - NOTICE_COVERS_MS)) return false;
  slot(sid, key, now).line = { text: line, at: now, ...(decision ? { decision } : {}), ...(state ? { state } : {}), ...(asks ? { asks } : {}) };
  scheduleSave();
  return true;
}

/** Take back the status line riding under `key` (another path told it first); a notice there stays. */
export function unrideLine(sid: string, key: string): boolean {
  const held = riding.get(sid);
  const item = held?.get(key);
  if (!held || !item?.line) return false;
  delete item.line;
  if (!item.turn && !item.end) held.delete(key);
  if (held.size === 0) riding.delete(sid);
  scheduleSave();
  return true;
}

/** A notice told this long before a status move already said it (the move follows its edge). */
const NOTICE_COVERS_MS = 2 * 60_000;

/** A notice envelope about a task (org-follow.ts). */
export function rideNotice(sid: string, taskId: string, kind: RideNoticeKind, text: string, now = Date.now(), decision?: string): void {
  const item = slot(sid, taskId, now);
  if (kind === 'completed' || kind === 'error') {
    item.end = { kind, text, at: now };
    // A stop before the completion is no longer news.
    if (item.turn && item.turn.at <= now) delete item.turn;
  } else {
    item.turn = { kind, text, at: now, ...(decision ? { decision } : {}) };
  }
  scheduleSave();
}

/** The closing line of every status note. */
export const LIVE_STATE_CLOSE = 'Live state, which can lag the task (an ask the user has since done is no longer theirs): task_get before you tell the user a task moved on; nothing here asks you to act.';

/** What stands for the close once the conversation read it whole (hints/standing-lines.ts). */
export const LIVE_STATE_CLOSE_SHORT = 'Live state, which can lag: task_get first; nothing here asks you to act.';
const ABOVE = (s: string): string => s.replace(/nothing here asks you to act\.$/, 'nothing above asks you to act.');
standingLine('status-live-state', LIVE_STATE_CLOSE, LIVE_STATE_CLOSE_SHORT);
standingLine('status-live-state', ABOVE(LIVE_STATE_CLOSE), ABOVE(LIVE_STATE_CLOSE_SHORT));

/** The head of the lines that ask the session for a word or a step: after the status lines' close, never under it. */
export const ASKS_HEAD = 'Asks something of you in your next reply (no turn of its own):';
/** The status note's note attribute when a line in it asks for a word or a step. */
const ASKS_NOTE = 'a line that asks something of you in your next reply';

export function pushBody(lines: readonly string[], asks: readonly string[] = []): string {
  if (!lines.length) return [ASKS_HEAD, ...asks].join('\n');
  return [
    lines.length === 1 ? 'A task you follow changed its status (Walnut\'s record, not a report):' : `${lines.length} tasks you follow changed their status (Walnut's record, not a report):`,
    ...lines,
    // One sentence (2026-11-29, the org reflection: it closed every notice, 21 of them in one night).
    asks.length ? ABOVE(LIVE_STATE_CLOSE) : LIVE_STATE_CLOSE,
    ...(asks.length ? [ASKS_HEAD, ...asks] : []),
  ].join('\n');
}

/** The note that carries status lines, and `asks`, the lines that ask the session for a word (Part.asks). */
export function statusText(lines: readonly string[], asks: readonly string[] = []): string {
  return buildMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', outcome: 'status', note: asks.length ? (lines.length ? `status changes of tasks you follow, and ${ASKS_NOTE}` : ASKS_NOTE) : 'status changes of tasks you follow, not a work request' },
    body: pushBody(lines, asks),
  });
}

/** A notice with the task's newest status line inside its envelope, before its closing "Next:" list. */
function withLine(text: string, line: string): string {
  const add = `Its status now (Walnut's record): ${line.replace(/^- /, '')}`;
  // Never beside the envelope: text after its close tag is read as a message typed by the user.
  return addToEnvelopeBody(text, add) ?? `${text}\n\n${statusText([line])}`;
}

/** One item as it is told: the status lines alone, and the notices with their line inside. */
export function renderItems(items: Iterable<Item>): string {
  const lines: string[] = [];
  const asks: string[] = [];
  const notices: string[] = [];
  for (const item of [...items].sort((a, b) => a.at - b.at)) {
    const parts = [item.end, item.turn].filter((p): p is NonNullable<Item['end']> => !!p).sort((a, b) => a.at - b.at);
    if (parts.length === 0) { if (item.line) (item.line.asks ? asks : lines).push(item.line.text); continue; }
    parts.forEach((p, i) => notices.push(i === parts.length - 1 && item.line ? withLine(p.text, item.line.text) : p.text));
  }
  return [...(lines.length || asks.length ? [statusText(lines, asks)] : []), ...notices].join('\n\n');
}

/** What waits for a session's next message, or null. `markTold` once the message holding it is queued. */
export function pendingRiding(sessionId: string, now = Date.now(), current?: ReadonlyMap<string, { line: string; state: string; error: boolean; machine?: boolean }>): { text: string; markTold: () => void } | null {
  const held = riding.get(sessionId);
  if (!held) return null;
  for (const [id, v] of held) if (now - v.at > RIDE_MAX_MS) held.delete(id);
  if (held.size === 0) { riding.delete(sessionId); return null; }
  const snapshot = new Map([...held].map(([id, v]) => [id, { item: v, at: v.at }] as const));
  const items = [...snapshot].map(([id, s]) => {
    const live = current?.get(id);
    if (!live) return s.item;
    // Its task waits on its machine now (Walnut's own wait): the stored move is what it tells, unless
    // that move asked the user something or gave a result, which may be done by now: then the live line.
    const keep = live.machine && s.item.line?.state !== undefined && s.item.line.state !== 'needs' && s.item.line.state !== 'read';
    const item = keep ? { ...s.item } : { ...s.item, line: { text: live.line, at: s.at } };
    // An edge kept while a node was idle is history, never today's failure or completion.
    if ((item.end?.kind === 'error' && !live.error) || (item.end?.kind === 'completed' && live.state !== 'done')) delete item.end;
    if (item.turn && live.state === 'working') delete item.turn;
    return item;
  });
  return {
    text: renderItems(items),
    markTold: () => {
      const cur = riding.get(sessionId);
      if (!cur) return;
      // Only what this message carried: a part that came meanwhile rides the next one.
      for (const [id, s] of snapshot) {
        const item = cur.get(id);
        if (!item) continue;
        const toldAt = now;
        if (item.line && item.line.at <= s.at) { noteToldDecision(sessionId, id, item.line.decision, toldAt); delete item.line; }
        if (item.turn && item.turn.at <= s.at) { noteToldDecision(sessionId, id, item.turn.decision, toldAt); delete item.turn; noteTold(sessionId, id, toldAt); }
        if (item.end && item.end.at <= s.at) { delete item.end; noteTold(sessionId, id, toldAt); }
        if (!item.line && !item.turn && !item.end) cur.delete(id);
      }
      if (cur.size === 0) riding.delete(sessionId);
      scheduleSave();
    },
  };
}

/** Drop what is too old. */
export function pruneRiding(now = Date.now()): void {
  for (const [sid, held] of riding) {
    for (const [id, v] of held) if (now - v.at > RIDE_MAX_MS) held.delete(id);
    if (held.size === 0) riding.delete(sid);
  }
  for (const [sid, told] of toldNotices) {
    for (const [id, at] of told) if (now - at > TOLD_KEEP_MS) told.delete(id);
    if (told.size === 0) toldNotices.delete(sid);
  }
  for (const [sid, told] of toldDecisions) {
    for (const [id, d] of told) if (now - d.at > RIDE_MAX_MS) told.delete(id);
    if (told.size === 0) toldDecisions.delete(sid);
  }
}

/**
 * Shutdown: a save still waiting is written first (save reads the items before its
 * first await). Resolves once that write, or one still on its way, is done, for a caller that can wait for it.
 */
export function stopRiding(): Promise<void> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; void save(); }
  clearRiding();
  return saving;
}

/** Test seams. */
export function clearRiding(): void {
  riding.clear();
  toldNotices.clear();
  toldDecisions.clear();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  filePath = null;
}

/** Test seam: forget what an earlier test saved, so the next start loads none of it. */
export async function dropRidingStoreForTest(): Promise<void> {
  await fs.rm(await storePath(), { force: true });
}

export async function flushRidingForTest(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  await save();
}

export function ridingKeys(sessionId: string): string[] {
  return [...(riding.get(sessionId)?.keys() ?? [])];
}

/** The status line riding a session's next message under `key`, if any (a writer that folds its lines reads what it wrote). */
export function ridingLine(sessionId: string, key: string): string | undefined {
  return riding.get(sessionId)?.get(key)?.line?.text;
}
