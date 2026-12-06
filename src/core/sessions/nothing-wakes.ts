/**
 * A turn that ends claiming its own work goes on, with nothing armed to bring the session back, is
 * told so once, at once (2026-12-05: a session ended its turn saying its simulator test was queued,
 * with no Monitor, trigger or background command; its task read Working, the idle reap ended it
 * later, and it moved again only when a person wrote to it).
 *
 * The rule is the status's own (user-status.ts claimsWorkNothingWakes, over the same facts a status
 * pass reads: user-status-sync.ts statusInputsFor): a current report of an individual task saying
 * working, or waiting on its own build, test, CI run, deploy or land; its CLI idle between turns; no
 * work of its own outliving the turn (a background command or subagent, a team, a wakeup, a /loop);
 * no armed trigger; no WAITING clock. Then the status reads no Working, and the session gets ONE
 * Walnut note through the normal queue: keep going now, or arm what wakes it. Main and the leads
 * have their own follow-up for a promise nothing wakes (promise-alarm.ts), a day out.
 *
 * Once: a session is told at most once per NOTHING_WAKES_REPEAT_MS (in memory; a restart may tell
 * it once more), so a session that again ends with nothing armed is not told in a loop: its status
 * then reads as stopped, which its lead or the user sees. The note is about 330 bytes, once per
 * such stop, never on every message.
 */
import { log } from '../../logging/index.js';
import type { StatusReport } from '../user-status.js';

export const NOTHING_WAKES_SOURCE = 'nothing-wakes';
/** A session told once is not told again within this long. */
export const NOTHING_WAKES_REPEAT_MS = 2 * 3_600_000;
const TOLD_MAX = 2_000;

/** The note, in one place (its bytes are measured by tests/core/sessions/nothing-wakes.test.ts). */
export const NOTHING_WAKES_BODY = 'Your turn ended saying your own work goes on, but nothing will bring you back to it: '
  + 'no background command, subagent, trigger or wait_until clock of yours is armed, and nobody is due to message you. '
  + 'Keep going now, or arm one that wakes you (walnut-trigger skill, or a background command that ends with the work) '
  + 'before you end the turn. Walnut says this once.';

const told = new Map<string, number>();

export interface NothingWakesDeps {
  now(): number;
  /** Does the status rule say this task's report claims work that nothing wakes (user-status.ts claimsWorkNothingWakes)? */
  nothingWakes(taskId: string, report: StatusReport, nowMs: number): Promise<boolean>;
  send(sessionId: string, text: string, taskId: string): Promise<unknown>;
}

async function defaultNothingWakes(taskId: string, report: StatusReport, nowMs: number): Promise<boolean> {
  const [{ statusInputsFor }, { claimsWorkNothingWakes }] = await Promise.all([import('../user-status-sync.js'), import('../user-status.js')]);
  const input = (await statusInputsFor(new Set([taskId]), nowMs)).get(taskId);
  // Only while the task still holds this very report (a newer turn's report decides for itself).
  if (!input || input.report?.at !== report.at) return false;
  return claimsWorkNothingWakes(input, report, nowMs);
}

async function defaultSend(sessionId: string, text: string, taskId: string): Promise<unknown> {
  const { sendMessageToSession } = await import('../session-message-queue.js');
  return sendMessageToSession(sessionId, text, { source: NOTHING_WAKES_SOURCE, taskId });
}

/**
 * After a turn-end report is stored and its phase applied (status-question.ts): tell the session
 * once when its claim of work has nothing to wake it. Returns true when the note went out. Never throws.
 */
export async function noteNothingWakes(taskId: string, sessionId: string, report: StatusReport, d: Partial<NothingWakesDeps> = {}): Promise<boolean> {
  const now = d.now ?? Date.now;
  try {
    if (report.state !== 'working' && !(report.state === 'waiting' && report.waiting_kind === 'own')) return false;
    const last = told.get(sessionId);
    if (last !== undefined && now() - last < NOTHING_WAKES_REPEAT_MS) return false;
    if (!(await (d.nothingWakes ?? defaultNothingWakes)(taskId, report, now()))) return false;
    // Marked before the send: a failed send is not retried in a loop by the next report.
    if (told.size >= TOLD_MAX) told.delete(told.keys().next().value!);
    told.set(sessionId, now());
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const text = buildWalnutMessage({ kind: 'trigger', attrs: { from: 'Walnut', note: 'nothing will wake this session' }, body: NOTHING_WAKES_BODY });
    await (d.send ?? defaultSend)(sessionId, text, taskId);
    log.session.info('a turn claimed its own work with nothing to wake it: told once', { taskId, sessionId, state: report.state });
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
