/**
 * A turn that ends claiming its own work goes on, with nothing armed to bring the session back, is
 * told so at once (2026-12-05: a session ended its turn saying its simulator test was queued, with
 * no Monitor, trigger or background command; its task read Working, the idle reap ended it later,
 * and it moved again only when a person wrote to it).
 *
 * Decided where the status is derived, on the status pass's own facts (user-status-sync.ts
 * derivePass, through user-status.ts claimsWorkNothingWakes): a fresh, current report of an
 * individual task saying working, or waiting on its own build, test, CI run, deploy or land; its CLI
 * idle between turns; no work of its own outliving the turn, nor any this server cannot see yet; no
 * armed trigger; no WAITING clock; no task it asked and no worker of its own due to write to it. Then
 * the status reads no Working, and, when the rule still holds on the task's triggers read again right
 * before the note, through the status's own filters (user-status-sync.ts nothingWakesNow), the
 * session gets one Walnut note through the normal queue: keep
 * going now, or arm what wakes it. The status is derived on the leader only (boot-policy.ts
 * 'user-status'), so a host-run session is told once, by the leader, never by its host too. Never
 * Main or a lead: their teams' news wakes them.
 *
 * A session is told at most once per NOTHING_WAKES_REPEAT_MS (in memory; a restart may tell it once
 * more), and only of a report younger than NOTHING_WAKES_FRESH_MS (a restart does not tell every old
 * stop at once). A session that again ends with nothing armed is not told in a loop: its status then
 * reads as stopped, which its lead or the user sees. The note is about 330 bytes, once per such stop,
 * never on every message.
 */
import { log } from '../../logging/index.js';
import { clause } from '../../utils/format.js';
import type { StatusReport } from '../user-status.js';
import type { NothingWakesRead } from '../user-status-sync.js';
import { wakeKey, wakeRowId } from './event-rows.js';

export const NOTHING_WAKES_SOURCE = 'nothing-wakes';
/** A session told once is not told again within this long. */
export const NOTHING_WAKES_REPEAT_MS = 2 * 3_600_000;
/** Only a report this young is told of: the turn that wrote it just ended. */
export const NOTHING_WAKES_FRESH_MS = 10 * 60_000;
const TOLD_MAX = 2_000;

/** The note, in one place (its bytes are measured by tests/core/sessions/nothing-wakes.test.ts). */
export const NOTHING_WAKES_BODY = 'Your turn ended saying your own work goes on, but nothing will bring you back to it: '
  + 'no background command, subagent, trigger or wait_until clock of yours will wake you, and nobody is due to message you. '
  + 'Keep going now, or arm one that wakes you (walnut-trigger skill, or a background command that ends with the work) '
  + 'before your turn ends. Walnut says this at most once every two hours.';

/** At most this many armed triggers it did not count are named, each name cut to UNWAKING_NAME_MAX. */
export const UNWAKING_MAX = 5;
const UNWAKING_NAME_MAX = 80;

/**
 * The note's body, naming the armed triggers of the task it saw and did not count, with why (2026-12-07,
 * the org reflection: a session read its watch whose last check said idle as gone and armed a second
 * one with the same script, so both fired). Pure.
 */
export function nothingWakesBody(unwaking: NothingWakesRead['unwaking']): string {
  if (!unwaking.length) return NOTHING_WAKES_BODY;
  const cut = (s: string) => (s.length > UNWAKING_NAME_MAX ? `${s.slice(0, UNWAKING_NAME_MAX - 3)}...` : s);
  const shown = unwaking.slice(0, UNWAKING_MAX);
  const lines = shown.map((t) => `- ${t.id} ("${cut(t.name)}") is armed but does not count: ${clause(t.why)}.`);
  const more = unwaking.length > UNWAKING_MAX ? [`- And ${unwaking.length - UNWAKING_MAX} more (trigger_list).`] : [];
  const advice = shown.some((t) => t.advice)
    ? ['If its work is still going on, fix what its check reports (trigger_update), never arm a copy of it.'] : [];
  return [NOTHING_WAKES_BODY, 'Armed for this task but not counted as a wake:', ...lines, ...more, ...advice].join('\n');
}

const told = new Map<string, number>();

export interface NothingWakesDeps {
  now(): number;
  /** `key`: the note's wake key (nothingWakesKey); one still queued under it takes this send. */
  send(sessionId: string, text: string, taskId: string, key: string): Promise<unknown>;
}

/** The key of the note about one report: the session and the report's time. */
export function nothingWakesKey(sessionId: string, report: Pick<StatusReport, 'at'>): string {
  return wakeKey('nothing-wakes', sessionId, report.at);
}

async function defaultSend(sessionId: string, text: string, taskId: string, key: string): Promise<unknown> {
  const { sendMessageToSession } = await import('../session-message-queue.js');
  // The window above is in memory: after a restart the same report is told again, and while the
  // first note waits in the queue (its host asleep) that went in as a copy beside it (2026-12-14,
  // 6 copies of one wake on a sleeping host). It goes onto the one still queued now.
  return sendMessageToSession(sessionId, text, { source: NOTHING_WAKES_SOURCE, taskId, messageId: await wakeRowId(sessionId, key) });
}

/**
 * Tell the session its claim of work has nothing to wake it. The caller has decided the rule holds
 * (user-status-sync.ts, claimsWorkNothingWakes); this keeps it to once per window and a fresh report,
 * and sends nothing unless `stillHolds` says the rule holds on the task's triggers read now (naming the
 * armed triggers that read saw and did not count, nothingWakesBody)
 * (user-status-sync.ts nothingWakesNow): the pass's routine facts are kept between passes, and a
 * trigger armed in the turn that just ended, on any host, counts (2026-12-06: three notes to a
 * session whose deploy watch it had armed seconds before). The window is marked before any await, so
 * passes that race tell it once. Returns true when the note went out. Never throws.
 */
export async function noteNothingWakes(
  taskId: string, sessionId: string, report: StatusReport, stillHolds: () => Promise<NothingWakesRead>, d: Partial<NothingWakesDeps> = {},
): Promise<boolean> {
  const now = d.now ?? Date.now;
  try {
    if (report.state !== 'working' && !(report.state === 'waiting' && report.waiting_kind === 'own')) return false;
    const at = Date.parse(report.at);
    if (!Number.isFinite(at) || now() - at > NOTHING_WAKES_FRESH_MS) return false;
    // A person stopped it: that nothing wakes it is what they asked for (person-stop.ts).
    if (await (await import('./person-stop.js')).personStopNow(sessionId)) return false;
    // So it is of any stop someone asked for, a person whose word did not get here included (end-cause.ts).
    const [{ getSessionByClaudeId }, { stopWasAsked }] = await Promise.all([import('../session-tracker.js'), import('./end-cause.js')]);
    const row = await getSessionByClaudeId(sessionId).catch(() => null);
    if (row?.process_status === 'stopped' && stopWasAsked(row)) return false;
    const last = told.get(sessionId);
    if (last !== undefined && now() - last < NOTHING_WAKES_REPEAT_MS) return false;
    // Marked before the send: a failed send is not retried in a loop by the next pass.
    if (told.size >= TOLD_MAX) told.delete(told.keys().next().value!);
    told.set(sessionId, now());
    // Something wakes it after all (a trigger armed since the pass read its facts): no note, and
    // the window goes back, for a later stop with nothing armed.
    const read = await stillHolds();
    const giveBack = (): void => { if (last === undefined) told.delete(sessionId); else told.set(sessionId, last); };
    if (!read.holds) {
      giveBack();
      log.session.debug('nothing-wakes: something wakes it, read now: no note', { taskId, sessionId });
      return false;
    }
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const text = buildWalnutMessage({ kind: 'trigger', attrs: { from: 'Walnut', note: 'nothing will wake this session' }, body: nothingWakesBody(read.unwaking) });
    // Once more right before it goes: a turn end heard during the waits above has its report on the
    // way, and this send would cancel that turn's status question (session-hooks/builtins.ts). The
    // pass after the report judges it again, so the window goes back.
    if (read.pendingNow?.()) {
      giveBack();
      log.session.debug('nothing-wakes: a report is on its way, read now: no note', { taskId, sessionId });
      return false;
    }
    await (d.send ?? defaultSend)(sessionId, text, taskId, nothingWakesKey(sessionId, report));
    log.session.info('a turn claimed its own work with nothing to wake it: told the session', { taskId, sessionId, state: report.state, unwaking: read.unwaking.map((t) => t.id) });
    return true;
  } catch (err) {
    log.session.warn('nothing-wakes: the note was not sent', { taskId, sessionId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** Test seam. */
export function _resetNothingWakesForTesting(): void {
  told.clear();
}
