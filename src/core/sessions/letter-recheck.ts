/**
 * The 4-hour re-check, for the decision letters a task sent the user (human-inbox/decision-settle.ts).
 *
 * The "needs you" re-check (needs-recheck.ts) reads a task's own status; a letter asking the user to
 * do something lives beside it and stayed open after the thing was done (2026-10-29: an "accept the
 * Apple agreement" letter outlived three shipped builds). Each pass, on the same clock:
 *
 *   - a COMPLETE task's open decision letters are settled (the completion edge does it at once,
 *     complete-archive.ts; this catches completions it missed: a restart, an older Walnut);
 *   - an open task whose decision letter nobody wrote in for NEEDS_RECHECK_MS gets ONE note in its
 *     session naming those letters: check whether each still needs the user, settle the ones that
 *     do not, keep the rest. Not a parked (WAITING) task, whose note would end its wait, and not
 *     one whose own "needs you" the needs re-check covers (its note asks it to settle the letter), and
 *     not a letter a trigger the session armed for it watches while it polls (recheck-watch.ts). At most MAX_RECHECKS in a row while letters stay open, recorded on the
 *     task first (`letter_recheck`), so a failed wake never repeats every scan;
 *   - a letter Walnut wrote itself that its kind says nobody needs any more is settled
 *     (human-inbox/walnut-letters/sweep.ts; also once at boot, needs-recheck.ts).
 *
 * Primary only; an ephemeral server never wakes a task for a letter it copied from the real Walnut.
 */
import { ANSWERED_THERE_RECHECK } from '../answered-there.js';
import { ACK_LINE_ONLY } from '../../lib/turn-end-marker.js';
import { log } from '../../logging/index.js';
import type { LetterRecord } from '../human-inbox/types.js';
import type { Task } from '../types.js';
import { agoWords, NEEDS_RECHECK_MS } from '../user-status.js';
import { MAX_RECHECKS } from './needs-recheck.js';
import { snoozeEndedMs, snoozedUntil } from '../snooze.js';
import { itemSnoozeEndedMs, snoozeOfItem } from '../action-needed.js';
import { wakeKey, wakeRowId } from './event-rows.js';

export interface LetterRecheck {
  /** When the last note went in (ISO). */
  at: string;
  /** Notes sent in a row while the task kept decision letters open. */
  count: number;
  /** The letters the last note named. */
  letters: string[];
}

/** The note the re-check brings into the session. Pure. */
export function letterRecheckBody(letters: readonly LetterRecord[], nowMs: number, activityAt: (l: LetterRecord) => number): string {
  const lines = letters.map((l) => `- "${l.subject}" (${l.id}), last written ${agoWords(nowMs - activityAt(l))}`);
  return [
    `Your ${letters.length === 1 ? 'letter asks' : 'letters ask'} the user for a decision, still unanswered:`,
    ...lines,
    'The user may have done it outside Walnut, or the blocker may have cleared on its own. Check each one now (human_inbox_get reads it; if you lead, have a read-only subagent look at what it waited for).',
    ANSWERED_THERE_RECHECK,
    'No longer needed: settle it with one line the user reads, walnut tools call human_inbox_mark \'{"id":"<letter id>","settled":"<why nobody needs to answer>"}\', and carry on. '
      + `Still needed and nothing changed: leave it, and ${ACK_LINE_ONLY}. `
      + 'If a script can tell when it is done, arm a trigger on it (trigger_create, wait:false, watches:"<letter id>"); this re-check stays quiet about that letter while the trigger is armed.',
  ].join('\n');
}

/** The key of a re-check of a task's letters: the task and the letters it names, in any order. */
export function letterRecheckKey(taskId: string, letterIds: readonly string[]): string {
  return wakeKey('letter-recheck', taskId, ...[...letterIds].sort());
}

/** Whether a task is due a letter re-check now. Pure; exported for tests. */
export function letterRecheckDue(task: Pick<Task, 'letter_recheck'>, nowMs: number): boolean {
  const last = task.letter_recheck;
  if (!last) return true;
  if (last.count >= MAX_RECHECKS) return false;
  return nowMs - Date.parse(last.at) >= NEEDS_RECHECK_MS;
}

let inPass = false;

/**
 * One pass. Exported for tests. Returns the letters it settled and the tasks it woke. A tick while
 * the last pass still runs does nothing (needs-recheck.ts: a slow pass never sends a note twice).
 */
export async function runLetterRecheck(
  nowMs = Date.now(),
  opts: { notBefore?: number } = {},
): Promise<{ settled: string[]; woken: string[] }> {
  if (inPass) return { settled: [], woken: [] };
  inPass = true;
  try { return await letterRecheckPass(nowMs, opts); } finally { inPass = false; }
}

async function letterRecheckPass(nowMs: number, opts: { notBefore?: number }): Promise<{ settled: string[]; woken: string[] }> {
  const out = { settled: [] as string[], woken: [] as string[] };
  try {
    const { listLetters, settleLettersWhere } = await import('../human-inbox/store.js');
    const { isLeftBehindDecision, letterActivityAt, completionSettleReason } = await import('../human-inbox/decision-settle.js');
    const { listTasks, listTasksByIds, updateTaskRaw } = await import('../task-manager.js');
    const open = (await listLetters({ archived: false })).letters.filter(isLeftBehindDecision);
    const ids = [...new Set(open.map((l) => l.sender.taskId!))];
    const tasks = new Map((ids.length ? await listTasksByIds(ids) : []).map((t) => [t.id, t]));

    // Completions the edge missed.
    const { walnutLetterLanguage } = await import('../human-inbox/walnut-letters/languages.js');
    const lang = await walnutLetterLanguage();
    const settled = await settleLettersWhere((l) => {
      const task = l.sender?.taskId ? tasks.get(l.sender.taskId) : undefined;
      return task?.phase === 'COMPLETE' ? completionSettleReason(l, task, lang) : null;
    });
    out.settled = settled.map((s) => s.id);
    if (settled.length) log.notif.info('human-inbox: settled decision letters of completed tasks', { letters: settled });
    // Walnut's own letters whose kind says nobody needs them any more (walnut-letters/sweep.ts). Not on
    // an ephemeral copy (`notBefore`): a host grant it settles would tell the copied sessions.
    const { settleUnneededWalnutLetters } = await import('../human-inbox/walnut-letters/sweep.js');
    const own = opts.notBefore !== undefined ? [] : await settleUnneededWalnutLetters(nowMs).catch((err) => {
      log.notif.warn('human-inbox: Walnut letter sweep failed', { error: err instanceof Error ? err.message : String(err) });
      return [];
    });
    out.settled.push(...own.map((s) => s.id));
    const gone = new Set(out.settled);

    // A count left from letters that are all answered or settled now starts over.
    const stillOpen = new Set(open.filter((l) => !gone.has(l.id)).map((l) => l.sender.taskId!));
    const all = await listTasks();
    const allById = new Map(all.map((t) => [t.id, t] as const));
    // A team stopped or quieted in one step (team-stop.ts) is not woken by a timer until it is resumed.
    const quieted = new Set(all.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
    for (const t of all) {
      if (t.letter_recheck && !stillOpen.has(t.id)) {
        await updateTaskRaw(t.id, { letter_recheck: null }, { push: false, source: 'needs-recheck' }).catch(() => null);
      }
    }

    // A letter a live trigger of its task watches is that trigger's (recheck-watch.ts).
    const { liveTriggerIds, watchedBy } = await import('./recheck-watch.js');
    const watching = [...tasks.values()].some((t) => t.recheck_watch?.length)
      ? await liveTriggerIds().catch(() => new Set<string>()) : new Set<string>();
    const byTask = new Map<string, LetterRecord[]>();
    for (const l of open) {
      if (gone.has(l.id)) continue;
      const owner = tasks.get(l.sender.taskId!);
      if (owner && watchedBy(owner, l.id, watching)) continue;
      // Snoozed: not raised until its date; from then the letter counts as looked at (snooze.ts).
      if (owner && snoozedUntil(owner, allById, nowMs)) continue;
      // The user snoozed this letter alone on its task's row (action-needed.ts): the same.
      if (owner && snoozeOfItem(owner.action_snoozes, l.id, nowMs)) continue;
      // The later of the task's own snooze and this letter's own (action-needed.ts) is its last look.
      const ended = owner ? Math.max(snoozeEndedMs(owner, allById, nowMs) || -Infinity, itemSnoozeEndedMs(owner.action_snoozes, l.id, nowMs) || -Infinity) : NaN;
      const at = Math.max(letterActivityAt(l), Number.isFinite(ended) ? ended : -Infinity);
      if (nowMs - at < NEEDS_RECHECK_MS || (opts.notBefore !== undefined && at < opts.notBefore)) continue;
      const tid = l.sender.taskId!;
      byTask.set(tid, [...(byTask.get(tid) ?? []), l]);
    }
    for (const [taskId, letters] of byTask) {
      const task = tasks.get(taskId);
      if (!task || task.phase === 'COMPLETE' || task.plugin_only || !letterRecheckDue(task, nowMs)) continue;
      // Parked: it waits on something (its own trigger, a clock that asks it to check on waking),
      // and this note would end that wait. A "needs you" of its own gets the needs re-check, which
      // asks it to settle such a letter too: one note, not two.
      if (task.phase === 'WAITING' || quieted.has(taskId)) continue;
      if (task.user_status?.state === 'needs' && task.user_status.source === 'session' && task.user_status.ask) continue;
      const { getSessionsForTask } = await import('../session-tracker.js');
      const { pickDeliverySession } = await import('../routines/session-target.js');
      const target = pickDeliverySession(await getSessionsForTask(taskId).catch(() => []));
      if (!target) continue;
      const next: LetterRecheck = { at: new Date(nowMs).toISOString(), count: (task.letter_recheck?.count ?? 0) + 1, letters: letters.map((l) => l.id) };
      await updateTaskRaw(taskId, { letter_recheck: next }, { push: false, source: 'needs-recheck' }).catch(() => null);
      const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
      const { sendMessageToSession } = await import('../session-message-queue.js');
      const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
      // The same letters are the same re-check: while one waits in the queue (its host asleep) the
      // next round goes onto it, never a copy beside it (2026-12-14, 6 copies of one wake on a
      // sleeping host). One that ran is gone, and the next goes as a new row.
      const messageId = await wakeRowId(target.claudeSessionId, letterRecheckKey(taskId, next.letters));
      try {
        await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
          kind: 'trigger',
          attrs: { from: 'Walnut: re-check', note: 'do your letters to the user still need an answer' },
          body: letterRecheckBody(letters, nowMs, letterActivityAt),
        }), { source: WAIT_UNTIL_SEND_SOURCE, taskId, messageId });
        out.woken.push(taskId);
        log.task.info('letter re-check sent', { taskId, sessionId: target.claudeSessionId, letters: next.letters, count: next.count });
      } catch (err) {
        log.task.warn('letter re-check not delivered', { taskId, error: err instanceof Error ? err.message : String(err) });
      }
    }
  } catch (err) {
    log.task.warn('letter re-check pass failed', { error: err instanceof Error ? err.message : String(err) });
  }
  return out;
}
