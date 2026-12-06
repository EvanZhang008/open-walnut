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
 * the status reads no Working, and, when a read of the cron store right before the note finds no
 * enabled trigger that delivers into the task at all (user-status-sync.ts enabledTriggersNow: none of
 * the status's filters, whatever host, kind or age), the session gets one Walnut note through the normal queue: keep
 * going now, or arm what wakes it. The status is derived on the leader only (boot-policy.ts
 * 'user-status'), so a host-run session is told once, by the leader, never by its host too. Main and
 * the leads have their own follow-up for a promise nothing wakes (promise-alarm.ts), a day out.
 *
 * A session is told at most once per NOTHING_WAKES_REPEAT_MS (in memory; a restart may tell it once
 * more), and only of a report younger than NOTHING_WAKES_FRESH_MS (a restart does not tell every old
 * stop at once). A session that again ends with nothing armed is not told in a loop: its status then
 * reads as stopped, which its lead or the user sees. The note is about 330 bytes, once per such stop,
 * never on every message.
 */
import { log } from '../../logging/index.js';
import type { StatusReport } from '../user-status.js';

export const NOTHING_WAKES_SOURCE = 'nothing-wakes';
/** A session told once is not told again within this long. */
export const NOTHING_WAKES_REPEAT_MS = 2 * 3_600_000;
/** Only a report this young is told of: the turn that wrote it just ended. */
export const NOTHING_WAKES_FRESH_MS = 10 * 60_000;
const TOLD_MAX = 2_000;

/** The note, in one place (its bytes are measured by tests/core/sessions/nothing-wakes.test.ts). */
export const NOTHING_WAKES_BODY = 'Your turn ended saying your own work goes on, but nothing will bring you back to it: '
  + 'no background command, subagent, trigger or wait_until clock of yours is armed, and nobody is due to message you. '
  + 'Keep going now, or arm one that wakes you (walnut-trigger skill, or a background command that ends with the work) '
  + 'before your turn ends. Walnut says this at most once every two hours.';

const told = new Map<string, number>();

export interface NothingWakesDeps {
  now(): number;
  send(sessionId: string, text: string, taskId: string): Promise<unknown>;
  /** The ids of every enabled trigger that delivers into the task, read now; null when unreadable. */
  armed(taskId: string): Promise<readonly string[] | null>;
}

async function defaultSend(sessionId: string, text: string, taskId: string): Promise<unknown> {
  const { sendMessageToSession } = await import('../session-message-queue.js');
  return sendMessageToSession(sessionId, text, { source: NOTHING_WAKES_SOURCE, taskId });
}

async function defaultArmed(taskId: string): Promise<readonly string[] | null> {
  const { enabledTriggersNow } = await import('../user-status-sync.js');
  return enabledTriggersNow(taskId);
}

/**
 * Tell the session its claim of work has nothing to wake it. The caller has decided the rule holds
 * (user-status-sync.ts, claimsWorkNothingWakes); this keeps it to once per window and a fresh report,
 * and sends nothing while any enabled trigger delivers into the task, read now (`armed`): the pass's
 * routine facts are kept between passes, and a trigger armed in the turn that just ended, on any
 * host, of any kind, counts (2026-12-06: three notes to a session whose deploy watch it had armed
 * seconds before). The window is marked before any await, so passes that race tell it once. Returns
 * true when the note went out. Never throws.
 */
export async function noteNothingWakes(taskId: string, sessionId: string, report: StatusReport, d: Partial<NothingWakesDeps> = {}): Promise<boolean> {
  const now = d.now ?? Date.now;
  try {
    if (report.state !== 'working' && !(report.state === 'waiting' && report.waiting_kind === 'own')) return false;
    const at = Date.parse(report.at);
    if (!Number.isFinite(at) || now() - at > NOTHING_WAKES_FRESH_MS) return false;
    const last = told.get(sessionId);
    if (last !== undefined && now() - last < NOTHING_WAKES_REPEAT_MS) return false;
    // Marked before the send: a failed send is not retried in a loop by the next pass.
    if (told.size >= TOLD_MAX) told.delete(told.keys().next().value!);
    told.set(sessionId, now());
    // Unknown is not none; an armed trigger gives the window back, for a stop after it is gone.
    const armed = await (d.armed ?? defaultArmed)(taskId);
    if (armed === null || armed.length) {
      if (last === undefined) told.delete(sessionId); else told.set(sessionId, last);
      if (armed?.length) log.session.debug('nothing-wakes: a trigger of the task is armed now, no note', { taskId, sessionId, triggers: armed });
      return false;
    }
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const text = buildWalnutMessage({ kind: 'trigger', attrs: { from: 'Walnut', note: 'nothing will wake this session' }, body: NOTHING_WAKES_BODY });
    await (d.send ?? defaultSend)(sessionId, text, taskId);
    log.session.info('a turn claimed its own work with nothing to wake it: told the session', { taskId, sessionId, state: report.state });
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
