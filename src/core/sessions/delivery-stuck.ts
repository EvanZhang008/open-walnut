/**
 * Messages stuck on their way: still waiting (held for their target's next message, or in a
 * session's queue, pending or parked) for longer than STUCK_AFTER_MS. The `delivery.stuck` alarm
 * (health-monitor/alarms.ts) rings while any is, so none waits unseen; an agent settles each one
 * (settleHeldNote: deliver it now, or close it with a reason its sender hears).
 *
 * A no-reply note to a stopped session rides its next run by design (held-notices-sweep.ts
 * QUIET_WAITS.stopped), and that run may never come. Telling the sender once and logging a warning
 * does not end the wait: one with no end and no owner is the silent loss that delivery must never
 * allow. Every waiting state
 * of the delivery ledger (web/routes/delivery.ts DELIVERY_WAITING_STATES) has a counter here
 * (STUCK_SOURCES; tests/core/sessions/delivery-stuck.test.ts fails on a new one without).
 */
import { log } from '../../logging/index.js';
import { reportGauge } from '../health-monitor/gauges.js';
import { HOLD_MAX_MS, QUIET_NOTE_KEY, held, metaOf, persist, setFolded, storeLoading, storeOpened, type Held } from './held-notices-store.js';
import { DELIVERY_STUCK_METRIC, STUCK_LOG_LINE } from './delivery-stuck-names.js';
import type { QueuedMessage } from '../session-queue-store.js';
import type { PersonWaitRule } from './delivery-retry.js';

export { DELIVERY_STUCK_METRIC, STUCK_LOG_LINE };

/**
 * Past this a waiting message is stuck: Walnut's own notices age out at HOLD_MAX_MS (3 days, swept
 * every 10 minutes), so anything still held an hour after is a wait nobody ends by itself. A queue
 * row waits minutes (a cold hold at most 15): one this old is stuck the same.
 */
export const STUCK_AFTER_MS = HOLD_MAX_MS + 60 * 60_000;

export interface StuckMessage {
  /** Its message id, or the held notice's key when it has none (a notice of Walnut's own). */
  id: string;
  sessionId: string;
  /** The ledger state it waits in. */
  state: 'held' | 'queued' | 'parked';
  waitingMin: number;
  title?: string;
  /** Not counted: why it waits for a person (stuckAndSpared's `spared` only). */
  spared?: string;
}

/** Held for their target's next message (held-notices-store.ts), one row per note. */
function stuckHeld(now: number): StuckMessage[] {
  const out: StuckMessage[] = [];
  for (const [sid, slot] of held) {
    for (const [key, v] of slot) {
      // Only a note, by its message id (what settleHeldNote takes). A notice of Walnut's own has none
      // and ages out at HOLD_MAX_MS; a sender's tell has none either, and tells of notes that each
      // were counted here (or delivered) already.
      for (const p of v.parts ?? []) {
        const m = metaOf(p);
        const at = m.at ?? v.at;
        if (!m.mid || now - at < STUCK_AFTER_MS) continue;
        out.push({ id: m.mid, sessionId: sid, state: 'held', waitingMin: Math.round((now - at) / 60_000), ...(m.title ? { title: m.title } : {}) });
      }
    }
  }
  return out;
}

/**
 * Why a parked row that waits for a person (delivery-retry.ts waitsForAPerson) is not stuck, or null
 * when it is:
 *  - a person's own (`sentBy: person`): theirs, in their chat with Retry and Discard;
 *  - one a person's Stop set aside (setAsideByStop): they decided it waits for their Retry;
 *  - a row of nobody known (no `sentBy`: written before it was kept, or a start's first line) in a
 *    session left alone (archived, its task complete): nothing waits on it, and Walnut never drops
 *    words it cannot tell are an agent's. In a session still in use it is counted, so it is seen;
 *  - an agent's parked (or left alone) under RETIRE_AFTER_MS ago: the sweep retires it within the
 *    hour; one still here after that is stuck.
 */
function spareReason(r: QueuedMessage, rule: PersonWaitRule, retireAfterMs: number, now: number): string | null {
  if (!rule.waits(r, now)) return null;
  if (r.sentBy === 'person') return 'a person\'s own words, set aside for their Retry or Discard';
  if (rule.byStop(r)) return 'set aside by a person\'s Stop, for their Retry';
  if (r.sentBy === undefined) return rule.alone ? `sender not recorded, and ${rule.alone.why}` : null;
  const at = Math.max(Date.parse(r.parkedAt ?? r.enqueuedAt), rule.alone?.since ?? 0);
  return Number.isFinite(at) && now - at < retireAfterMs ? 'an agent\'s, retired within the hour' : null;
}

/**
 * In a session's queue (session-queue-store.ts): pending, being sent or parked, less the parked rows
 * that wait for a person and are spared (spareReason), which come back in `spared`. An agent's row a
 * failure set aside is retired at 3 days (delivery-retry.ts SET_ASIDE_RETIRE_MS), before this limit.
 * Counting the spared rows would keep the alarm ringing with nothing for an agent to settle.
 */
async function stuckQueued(now: number): Promise<{ stuck: StuckMessage[]; spared: StuckMessage[] }> {
  const [{ readQueueFileFresh }, { personWaitRule, RETIRE_AFTER_MS }, { waitsForRoom }] = await Promise.all([import('../session-queue-store.js'), import('./delivery-retry.js'), import('./resume-pace.js')]);
  const store = await readQueueFileFresh({ readErrors: 'throw' });
  const stuck: StuckMessage[] = [];
  const spared: StuckMessage[] = [];
  for (const [sid, rows] of Object.entries(store.queues)) {
    let rule: PersonWaitRule | null | undefined;
    // Waiting for room on an overloaded host: delivered one session at a time, so not stuck (resume-pace.ts).
    const paced = waitsForRoom(sid);
    for (const r of rows ?? []) {
      const at = Date.parse(r.enqueuedAt);
      if (!Number.isFinite(at) || now - at < STUCK_AFTER_MS || (paced && r.status === 'pending')) continue;
      const row: StuckMessage = { id: r.id, sessionId: sid, state: r.status === 'parked' ? 'parked' : 'queued', waitingMin: Math.round((now - at) / 60_000) };
      if (r.status === 'parked') {
        // Read once per session, and only for a parked row. Unreadable: counted.
        if (rule === undefined) rule = await personWaitRule(sid).catch(() => null);
        const spare = rule ? spareReason(r, rule, RETIRE_AFTER_MS, now) : null;
        if (spare) { spared.push({ ...row, spared: spare }); continue; }
      }
      stuck.push(row);
    }
  }
  return { stuck, spared };
}

/** Each waiting state of the delivery ledger, and where its stuck messages are counted. */
export const STUCK_SOURCES: Record<'held' | 'queued' | 'parked', 'held-notices' | 'queue'> = {
  held: 'held-notices', queued: 'queue', parked: 'queue',
};

/**
 * Every message stuck now, oldest first, and the ones as old that wait for a person and are spared
 * (each with why). Throws when the queue file cannot be read.
 */
export async function stuckAndSpared(now = Date.now()): Promise<{ stuck: StuckMessage[]; spared: StuckMessage[] }> {
  const loading = storeLoading();
  if (loading) await loading;
  const queue = await stuckQueued(now);
  const oldest = (a: StuckMessage, b: StuckMessage) => b.waitingMin - a.waitingMin;
  return { stuck: [...(storeOpened() ? stuckHeld(now) : []), ...queue.stuck].sort(oldest), spared: queue.spared.sort(oldest) };
}

/** Every message stuck now, oldest first. Throws when the queue file cannot be read. */
export async function stuckMessages(now = Date.now()): Promise<StuckMessage[]> {
  return (await stuckAndSpared(now)).stuck;
}

const warned = new Set<string>();

/**
 * Report how many messages are stuck (the alarm's gauge) and log each newly stuck one once. Called
 * by the held-notices lap (every 10 minutes). A failed read reports nothing: the alarm keeps its last
 * reading rather than reading 0.
 */
export async function reportStuckMessages(now = Date.now()): Promise<number | null> {
  let stuck: StuckMessage[];
  try {
    stuck = await stuckMessages(now);
  } catch (err) {
    log.session.warn('stuck messages: could not be counted', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
  reportGauge(DELIVERY_STUCK_METRIC, stuck.length);
  const ids = new Set(stuck.map((s) => s.id));
  for (const id of [...warned]) if (!ids.has(id)) warned.delete(id);
  for (const s of stuck) {
    if (warned.has(s.id)) continue;
    warned.add(s.id);
    log.session.warn(STUCK_LOG_LINE, { ...s, limitMin: Math.round(STUCK_AFTER_MS / 60_000) });
  }
  return stuck.length;
}

/** A quiet note's fold (quiet-notes.ts holdQuietNote) read again from its parts, its sender's label taken from its text. */
async function quietRender(key: string, text: string): Promise<Held['render'] | null> {
  if (!key.startsWith(QUIET_NOTE_KEY)) return null;
  const label = /(?:A note|\d+ notes) from (.+?) asked for no reply/.exec(text)?.[1];
  if (!label) return null;
  const { renderQuietNotes } = await import('./quiet-notes.js');
  return (parts, dropped) => renderQuietNotes(label, parts as Parameters<typeof renderQuietNotes>[1], dropped);
}

/** Why a settle was refused. */
export class SettleError extends Error {
  /** A coded refusal (lib/coded-refusal.ts): not held is 404, a settle it will not do is 400. */
  readonly status: number;
  constructor(readonly code: 'not_held' | 'bad_request', message: string) {
    super(message);
    this.status = code === 'not_held' ? 404 : 400;
  }
}

/**
 * Settle a held note by hand (the `delivery.stuck` alarm's fix task, or anyone reading
 * `/api/delivery`): `deliver` sends everything held for its target now, as one message that wakes
 * it (the note's sender asked for no reply, so only a person or an agent who read it decides this);
 * `close` drops it unread with `why`, recorded on the note and told to its sender with the choice
 * every tell carries (held-notices.ts TELL_CHOICE). The note must still be held here.
 */
export async function settleHeldNote(mid: string, action: 'deliver' | 'close', why: string): Promise<{ sessionId: string; row?: string; settled: number }> {
  const reason = why.trim();
  if (!reason) throw new SettleError('bad_request', 'why is required: one sentence on why the note is settled this way');
  const loading = storeLoading();
  if (loading) await loading;
  const find = (): { sid: string; key: string; v: Held; part: unknown } | null => {
    for (const [sid, slot] of held) {
      for (const [key, v] of slot) {
        const part = v.parts?.find((p) => metaOf(p).mid === mid);
        if (part) return { sid, key, v, part };
      }
    }
    return null;
  };
  const first = find();
  if (!first) throw new SettleError('not_held', `${mid} is not held here (delivered, dropped, on its way in a message now, or never held)`);
  const { sid } = first;
  if (action === 'close') {
    // The notice reads again without it: its render (in memory only), else the quiet notes'
    // renderer with the sender's label its text names (a restart drops the render). Worked out
    // before the change, which is then one synchronous step: no await between the find and the write.
    const render = first.v.render ?? (await quietRender(first.key, first.v.text));
    const hit = find();
    if (!hit) throw new SettleError('not_held', `${mid} is not held here any more`);
    const slot = held.get(hit.sid)!;
    const rest = (hit.v.parts ?? []).filter((p) => p !== hit.part);
    if (!rest.length) slot.delete(hit.key);
    else {
      const r = hit.v.render ?? (hit.v === first.v ? render : null);
      if (!r) throw new SettleError('bad_request', `${mid} is folded with other notes that cannot be read again without it here: deliver it instead`);
      setFolded(slot, hit.key, rest, hit.v.dropped ?? 0, r, hit.v.at);
    }
    if (!slot.size) held.delete(hit.sid);
    const { dropParts } = await import('./held-notices.js');
    dropParts(hit.sid, [hit.part], `closed by hand: ${reason}`);
    await persist();
    log.session.info('a held note was closed by hand', { messageId: mid, sessionId: hit.sid, why: reason });
    return { sessionId: hit.sid, settled: 1 };
  }
  // A snoozed task is kept off the board until its snooze ends: a wake would put it back.
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const taskId = (await getSessionByClaudeId(sid).catch(() => null))?.taskId;
  if (taskId) {
    const [{ getTask }, { snoozedUntil }] = await Promise.all([import('../task-manager.js'), import('../snooze.js')]);
    const task = await getTask(taskId).catch(() => null);
    if (task && snoozedUntil(task)) throw new SettleError('bad_request', `${mid} waits for a snoozed task: close it, or let it ride the task's next message`);
  }
  const [{ pendingHeldNotices }, { sendMessageToSession }, { buildWalnutNote }, { HELD_NOTES_SOURCE }] = await Promise.all([
    import('./held-notices.js'), import('../session-message-queue.js'),
    import('../peers/walnut-message-tag.js'), import('./held-notices-sweep.js'),
  ]);
  // How many notes and notices go with it (all that is held for that session).
  const settled = [...(held.get(sid)?.values() ?? [])].reduce((n, v) => n + Math.max(1, v.parts?.length ?? 0), 0);
  const notes = await pendingHeldNotices(sid);
  if (!notes) throw new SettleError('not_held', `${mid} is not held here any more`);
  try {
    // Its fixed words go short by the same record as in any message (hints/standing-lines.ts).
    const standing = await (await import('../hints/standing-lines.js')).standingFor(sid);
    const text = standing.swap(notes.text);
    const body = `${text ? `${text}\n\n` : ''}${buildWalnutNote(`These notes waited for this session's next message and are delivered now: ${reason}`)}`;
    const row = await sendMessageToSession(sid, body, {
      source: HELD_NOTES_SOURCE, ...(taskId ? { taskId } : {}),
      wakeReason: `held notes delivered by hand: ${reason}`,
    });
    await notes.markTold(row.id);
    if (row.status !== 'parked') await standing.told(row.message);
    log.session.info('held notes delivered by hand', { messageId: mid, sessionId: sid, row: row.id, why: reason });
    return { sessionId: sid, row: row.id, settled };
  } catch (err) {
    notes.release();
    throw err;
  }
}

/** Test seam. */
export function _resetStuckWarnings(): void {
  warned.clear();
}
