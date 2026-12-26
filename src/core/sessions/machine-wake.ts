/**
 * Walnut brings back the tasks that wait on the machine once the machine is fixed.
 *
 * 2026-10-28: the Mac's data disk filled, the server answered 507 to every write, and the agents
 * that hit it asked the user to free space, so their tasks read Needs you. The rule now (the 507's
 * own text, src/ops/executor.ts DISK_FULL_HINT, and the self-report's FOR_USER_STATE): a failure of
 * the machine is "waiting on machine", the lead hears it in its team note, and when the disk has
 * room again Walnut wakes each such task here, so nobody has to remember it.
 *
 * Who is woken: an open task whose current status report (the one of its latest turn) says it waits
 * on the machine, and that is parked or handed back (a running task hears nothing extra), and whose
 * wait is on this cause (WAITS_ON): for the disk, a session of it had a write refused with the 507
 * in this episode, or its report names the disk. "The machine" is any machine: a host down, a reader
 * to reconnect (2026-12-12 and 12-15: a WeChat task waiting on its reader was woken by the disk's
 * recovery twice). One
 * message each, through the normal queue, a few seconds apart; the source is not an interruption
 * (task-wait-resume.ts), so the wait ends with it as it ends with a trigger's fire.
 */

import { log } from '../../logging/index.js';
import { workReportOf } from '../turn-said.js';
import type { Task } from '../types.js';
import { reportIsCurrent } from '../user-status.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { wakeKey, wakeRowId } from './event-rows.js';

export const MACHINE_WAKE_SOURCE = 'machine-recovered';
/** At most this many tasks are woken per recovery; the rest still read Waiting on the machine. */
const MAX_WAKES = 20;
const STAGGER_MS = 3_000;
/** A report this old is a wait the task has long moved past by other means. */
const MAX_REPORT_AGE_MS = 7 * 86_400_000;

export type MachineRecovery = 'disk';

const RECOVERED_WORDS: Record<MachineRecovery, string> = {
  disk: 'The Walnut server\'s data disk has room again, and writes work (no more 507).',
};

/**
 * The report names the Walnut server's own disk: the 507, its status text, its guard's words, or the
 * wording the 507's hint asks for (ops/executor.ts DISK_FULL_HINT: "free disk on the Walnut server").
 * Never a bare "disk": another host's full disk is not this one (review 2026-12-15).
 */
const NAMES_DISK = /\b507\b|insufficient storage|writes (?:are )?paused|data disk|disk on the walnut server|walnut server'?s? (?:data )?disk|数据盘|服务器(?:的)?(?:数据)?(?:磁盘|硬盘)/i;

/** Evidence a task waits on this cause, for each cause: a new cause must say how it knows. */
const WAITS_ON: Record<MachineRecovery, (task: Task, sessionIds: readonly string[], refused: ReadonlySet<string>) => boolean> = {
  disk: (task, sessionIds, refused) => sessionIds.some((sid) => refused.has(sid)) || NAMES_DISK.test(workReportOf(task.status_report)?.waiting_on ?? ''),
};

/** Whether `task` waits on `cause` (WAITS_ON). Pure, for tests. */
export function waitsOnCause(cause: MachineRecovery, task: Task, sessionIds: readonly string[], refused: ReadonlySet<string>): boolean {
  return WAITS_ON[cause](task, sessionIds, refused);
}

/** The open tasks whose latest turn reported it waits on the machine (any machine). Pure, for tests. */
export function machineWaiters(tasks: readonly Task[], nowMs: number): Task[] {
  return tasks.filter((t) => {
    if (t.phase !== 'WAITING' && t.phase !== 'NEED_ACTION') return false;
    if (t.status === 'done' || t.org_role === 'main') return false;
    const r = workReportOf(t.status_report);
    if (!r || r.state !== 'waiting' || r.waiting_kind !== 'machine') return false;
    const at = Date.parse(r.at);
    if (!Number.isFinite(at) || nowMs - at > MAX_REPORT_AGE_MS) return false;
    // Only the report of the latest turn speaks for the task now (user-status.ts reportIsCurrent).
    const moved = t.phase_changed_at ? Date.parse(t.phase_changed_at) : NaN;
    return at >= moved - 10 * 60_000 || reportIsCurrent({ report: r, phaseChangedAt: t.phase_changed_at });
  });
}

/** The key of a wake for one report: the task and the time of its report that it waits on the machine. */
export function machineWakeKey(taskId: string, reportAt: string): string {
  return wakeKey('machine-wake', taskId, reportAt);
}

export function machineWakeText(cause: MachineRecovery): string {
  return buildWalnutMessage({
    kind: 'trigger',
    attrs: { from: 'Walnut', note: 'the machine this task waited on is fixed' },
    body: `${RECOVERED_WORDS[cause]} Your last turn said this task waits on the machine. `
      + 'Retry what failed, then carry on. If what you wait on is something else, check it and report your state again.',
  });
}

let sleep = (ms: number) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
/** Tests: no stagger. */
export function _setMachineWakeSleepForTesting(fn: ((ms: number) => Promise<void>) | null): void {
  sleep = fn ?? ((ms: number) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); }));
}

/** Wake every task waiting on the machine. Returns the ids woken. Never throws. */
export async function wakeMachineWaiters(cause: MachineRecovery, nowMs = Date.now()): Promise<string[]> {
  const woken: string[] = [];
  try {
    const { role } = await import('../server-role.js');
    const { diskRefusedSessions, endDiskRefusedEpisode } = await import('./disk-refused.js');
    // Not the leader: nobody is woken here, and this episode's refusals end with it.
    if (role() !== 'leader') { endDiskRefusedEpisode(); return woken; }
    const { listTasks } = await import('../task-manager.js');
    const { getSessionsForTask } = await import('../session-tracker.js');
    const { pickDeliverySession } = await import('../routines/session-target.js');
    const { sendMessageToSession } = await import('../session-message-queue.js');
    const refused = diskRefusedSessions(nowMs);
    const candidates = machineWaiters(await listTasks(), nowMs);
    const sessionsOf = new Map<string, Awaited<ReturnType<typeof getSessionsForTask>>>();
    const waiters: Task[] = [];
    for (const task of candidates) {
      const sessions = await getSessionsForTask(task.id).catch(() => []);
      sessionsOf.set(task.id, sessions);
      if (waitsOnCause(cause, task, sessions.map((s) => s.claudeSessionId), refused)) waiters.push(task);
      else log.task.info('machine fixed: a task waits on another machine, left alone', { taskId: task.id, cause, waitingOn: workReportOf(task.status_report)?.waiting_on?.slice(0, 120) });
    }
    const text = machineWakeText(cause);
    for (const task of waiters.slice(0, MAX_WAKES)) {
      try {
        const target = pickDeliverySession(sessionsOf.get(task.id) ?? []);
        // A turn running now reads its own failure and needs no extra message.
        if (!target || target.process_status === 'running') continue;
        if (woken.length) await sleep(STAGGER_MS);
        // A machine that recovers again (a disk that fills and frees twice) wakes the same report
        // again: while the first wake waits in the queue (its host asleep) the next goes onto it,
        // never a copy beside it (2026-12-14, 6 copies of one wake on a sleeping host).
        const messageId = await wakeRowId(target.claudeSessionId, machineWakeKey(task.id, task.status_report!.at));
        await sendMessageToSession(target.claudeSessionId, text, { source: MACHINE_WAKE_SOURCE, taskId: task.id, messageId });
        woken.push(task.id);
        log.task.info('machine fixed: waiting task woken', { taskId: task.id, sessionId: target.claudeSessionId, cause });
      } catch (err) {
        log.task.warn('machine fixed: wake failed', { taskId: task.id, cause, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (waiters.length > MAX_WAKES) log.task.warn('machine fixed: more waiters than one recovery wakes', { cause, waiters: waiters.length, woken: woken.length });
    // Read through: this episode's refusals are spent (a pass that threw keeps them for the next).
    endDiskRefusedEpisode(nowMs);
  } catch (err) {
    log.task.warn('machine fixed: wake pass failed', { cause, error: err instanceof Error ? err.message : String(err) });
  }
  return woken;
}
