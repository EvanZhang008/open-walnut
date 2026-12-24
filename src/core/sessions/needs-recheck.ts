/**
 * A "needs you" is checked again on a timer (2026-10-28, the user: "I've already resolved some of
 * these. You should at least verify ... either report it up when it is resolved, or verify it
 * again after a while"; a sign-in he had finished in a terminal stayed on his list, and Main read
 * it to him as fact).
 *
 * A task whose status asks the user something in its own words (user_status `needs`, source
 * `session`) records when its session last said so (`checkedAt`, at a turn end). When that is
 * older than NEEDS_RECHECK_MS, its session gets ONE note: check whether the user did it outside
 * Walnut, carry on if so, and arm a check if one can be scripted. Its turn-end report then states
 * the ask again (checked now) or moves on. A trigger of the task does not exempt it: it watches
 * the task, maybe not this ask; one the session armed to watch it (trigger_create watches:"ask")
 * checks it each time it runs, which counts as the last check (user-status.ts stampChecked), so a
 * watch that keeps running keeps the re-check away and one that stopped running brings it back.
 * MAX_RECHECKS in a row every NEEDS_RECHECK_MS while it keeps asking the user (reworded or not),
 * then no more: each note is a whole turn of its session, and the ask stays on the user's list as
 * not verified (the owner, 2026-12-23; a note a day with no end before). Primary only; an
 * ephemeral server never wakes a task for a status it copied from the real Walnut. A task that
 * asks through a decision letter of its own (source `letter`) gets the same note, and so does a Board choice
 * that asks the user about it: its Board owner is asked to confirm or remove it (choiceRecheckBody).
 */
import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { NEEDS_RECHECK_MS, agoWords } from '../user-status.js';
import { ANSWERED_THERE_RECHECK } from '../answered-there.js';
import { threadsOnNow } from '../org/keeps-threads.js';
import { ACK_LINE_ONLY } from '../../lib/turn-end-marker.js';
import { snoozeEndedMs } from '../snooze.js';
import { itemSnoozeEndedMs } from '../action-needed.js';
import { statusDecision } from '../ask-decision.js';
import { wakeKey, wakeRowId } from './event-rows.js';
import type { NeedsRecheck } from './task-record-types.js';
export type { NeedsRecheck } from './task-record-types.js';

/** A "needs you" checked longer ago than this is checked again (user-status.ts reads it as not
 *  verified a little later, once the re-check had its turn). */
export { NEEDS_RECHECK_MS };
/** Notes in a row about one decision; after the last, none. */
export const MAX_RECHECKS = 6;
const SCAN_MS = Math.min(10 * 60_000, NEEDS_RECHECK_MS / 4);
/** After boot, once the hosts had a moment to connect (the host checks read where tasks run). */
const BOOT_SWEEP_DELAY_MS = 30_000;

/** Where an ask that gets the note is read from: the session's own words, a Board choice, a letter of the task. */
const RECHECKED: ReadonlySet<string | undefined> = new Set(['session', 'choice', 'letter']);
const ITEM_OF = { session: 'ask', choice: 'choice', letter: 'letter' } as const;

/** A letter a live trigger of its task was armed to watch (recheck-watch.ts) is that trigger's. */
async function letterWatched(task: Task, letterId: string | undefined): Promise<boolean> {
  if (!letterId || !task.recheck_watch?.length) return false;
  const { liveTriggerIds, watchedBy } = await import('./recheck-watch.js');
  return !!watchedBy(task, letterId, await liveTriggerIds().catch(() => new Set<string>()));
}

/** The count of the next note: on from the last while the task asks the same decision, in any words. */
export function nextRecheckCount(prev: NeedsRecheck | null | undefined, decisionId: string | undefined): number {
  if (!prev) return 1;
  return prev.decision && decisionId && prev.decision !== decisionId ? 1 : prev.count + 1;
}

/** The note the re-check brings into the session. */
export function recheckBody(ask: string, checkedAt: string | undefined, nowMs: number, decisionId?: string, threads = threadsOnNow()): string {
  const at = Date.parse(checkedAt ?? '');
  return [
    `Your status asks the user: "${ask}"${decisionId ? ` (decision ${decisionId})` : ''}${Number.isFinite(at) ? `, last checked ${agoWords(nowMs - at)}` : ''}.`,
    'The user may have done it outside Walnut (a sign-in in a terminal, a tap on the phone, a review), and nothing told you. Check it now (if you lead, have a read-only subagent look): run the command, look for the file, read the letter, the review or the state it needed.',
    ANSWERED_THERE_RECHECK,
    'Done: carry on with the work, and your report no longer asks it; if a letter of yours asked it, settle that letter (human_inbox_mark with "settled": one line saying why)'
      // Threads off as a whole (the experiment threads): no thread of its asked anything.
      + `${threads ? '; if a thread of yours asked it, update that thread (thread_update: answered with one line saying they did it, or close it)' : ''}. `
      + `Still needed and nothing changed: ${ACK_LINE_ONLY}; your report still counts as checked now. `
      + 'If a script can tell when it is done, arm a trigger on it (trigger_create, wait:false, watches:"ask") so you hear the moment it is: each run of its check counts as this ask\'s check, and this re-check stays quiet while it keeps running.',
  ].join('\n');
}

/**
 * The note a Board choice's re-check brings into its Board owner's session (2026-10-31: a choice
 * nobody re-checked kept a task on the user's list a day after the task had moved on).
 */
export function choiceRecheckBody(
  choice: { board: string; id: string }, title: string,
  about: Pick<Task, 'id' | 'title' | 'user_status' | 'status_report'>, checkedAt: string | undefined, nowMs: number,
): string {
  const at = Date.parse(checkedAt ?? '');
  const own = about.status_report?.ask ?? about.status_report?.now;
  return [
    `The choice "${title}" (id ${choice.id}) on your Board asks the user about "${about.title}" (${about.id}), ${Number.isFinite(at) ? `and nobody confirmed it since it was written ${agoWords(nowMs - at)}` : 'and no one ever confirmed it (no time recorded)'}.`,
    own ? `That task's own latest words: "${own.replace(/\s+/g, ' ').slice(0, 300)}".` : '',
    'The task may have moved on, or the user may have answered it elsewhere (in the task\'s chat, on the phone). Check it now: read the task (task_get) and its latest messages.',
    `No longer needed: remove the <walnut-choice id="${choice.id}"> from your Board (board_edit). Still needed: set its checked attribute to the time now (board_edit on its tag, checked="${new Date(nowMs).toISOString().slice(0, 16)}Z"), which records it as checked now. `
      + `Then ${ACK_LINE_ONLY}, unless something needs saying.`,
  ].filter(Boolean).join('\n');
}

/** A stable point in the re-check window for one task (FNV-1a of its id). */
function spreadOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return h % NEEDS_RECHECK_MS;
}

/** Whether a task is due a re-check now. Pure; exported for tests. */
export function recheckDue(task: Pick<Task, 'phase' | 'status' | 'user_status' | 'needs_recheck'> & { id?: string }, opts: {
  nowMs: number; notBefore?: number;
  /** Since when a choice with no recorded time has been seen (this server's start): each is due
   *  at its own point of the re-check window after it, so a Board stored before the times were
   *  kept does not wake every owner in the first pass. */
  unknownSince?: number;
  /** When a snooze of the task ran out (snooze.ts snoozeEndedMs): the clock starts again there. */
  snoozeEndedMs?: number;
}): boolean {
  const s = task.user_status;
  if (!s || s.state !== 'needs' || !RECHECKED.has(s.source) || !s.ask || s.snoozed) return false;
  // Parked with a letter out: it waits on something, and the note would end that wait.
  if (s.source === 'letter' && task.phase === 'WAITING') return false;
  if (task.phase === 'COMPLETE' || task.status === 'done') return false;
  // Stamped only on an ask the session wrote itself (user-status.ts stampChecked), or on a Board
  // choice when it was written (stampChoiceChecked; one with no time was never checked). A snooze
  // that ran out since counts as the last look: the user put it away until then (snooze.ts).
  const stamped = Date.parse(s.checkedAt ?? (s.source === 'letter' ? s.at ?? '' : ''))
    || (s.source === 'choice' ? (opts.unknownSince ?? 0) + spreadOf(task.id ?? '') - NEEDS_RECHECK_MS : NaN);
  const checked = Number.isFinite(opts.snoozeEndedMs) && opts.snoozeEndedMs! > stamped ? opts.snoozeEndedMs! : stamped;
  if (!Number.isFinite(checked) || opts.nowMs - checked < NEEDS_RECHECK_MS) return false;
  if (opts.notBefore !== undefined && checked < opts.notBefore) return false;
  const last = task.needs_recheck;
  if (last) {
    // Another decision has its own count; the same in other words carries on (ask-decision.ts).
    if (nextRecheckCount(last, statusDecision(s)?.id) > MAX_RECHECKS) return false;
    if (opts.nowMs - Date.parse(last.at) < NEEDS_RECHECK_MS) return false;
  }
  return true;
}

/** The key of a re-check of one ask: the task, its decision (or its words), and its last check. */
export function needsRecheckKey(taskId: string, decisionOrAsk: string, checkedAt: string | undefined): string {
  return wakeKey('needs-recheck', taskId, decisionOrAsk, checkedAt);
}

let timer: ReturnType<typeof setInterval> | null = null;
let beat: WatchLoop | null = null;
let startedAt = 0;
let ephemeral = false;

let inPass = false;

/**
 * One pass: wake each task due a re-check. A tick while the last pass still runs does nothing: that
 * pass stamps each task before its note, and a second one reading the tasks before the stamp would
 * send the note twice. Exported for tests.
 */
export async function runNeedsRecheck(nowMs = Date.now()): Promise<string[]> {
  if (inPass) return [];
  inPass = true;
  try { return await recheckPass(nowMs); } finally { inPass = false; }
}

async function recheckPass(nowMs: number): Promise<string[]> {
  const woken: string[] = [];
  try {
    const { listTasks, updateTaskRaw } = await import('../task-manager.js');
    const all = await listTasks();
    const byId = new Map(all.map((t) => [t.id, t] as const));
    // A team stopped or quieted in one step (team-stop.ts) is not woken by a timer until it is resumed.
    const quieted = new Set(all.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
    // The org is off (org/org-enabled.ts): Main and the VPs are not woken to re-check a Board choice.
    const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
    const orgOff = !(await isOrgEnabled());
    for (const task of all) {
      // It no longer asks the user (it waits on something else, or is done): the next ask starts a
      // fresh count. Working is not that: a re-check turn runs as Working.
      const left = task.user_status?.state === 'waiting' || task.user_status?.state === 'read' || task.user_status?.state === 'done' || task.phase === 'COMPLETE';
      if (task.needs_recheck && left && !task.user_status?.transient) {
        await updateTaskRaw(task.id, { needs_recheck: null }, { push: false, source: 'needs-recheck' }).catch(() => null);
        continue;
      }
      const source = task.user_status?.source;
      if (task.plugin_only || task.user_status?.state !== 'needs' || !RECHECKED.has(source)) continue;
      // A trigger of the task does not exempt it (it watches the task, maybe not this ask); one the
      // session armed to watch this ask stamps its check (recheck-watch.ts, stampChecked).
      // The later of the task's own snooze and a snooze of this ask alone on its row (action-needed.ts) is its last look.
      const askItem = (task.user_status?.actions ?? []).find((i) => i.kind === ITEM_OF[source as keyof typeof ITEM_OF])?.id;
      const ended = Math.max(snoozeEndedMs(task, byId, nowMs) || -Infinity, askItem ? itemSnoozeEndedMs(task.action_snoozes, askItem, nowMs) || -Infinity : -Infinity);
      if (!recheckDue(task, { nowMs, snoozeEndedMs: Number.isFinite(ended) ? ended : NaN, unknownSince: startedAt || nowMs, ...(ephemeral ? { notBefore: startedAt } : {}) })) continue;
      if (quieted.has(task.id)) continue;
      if (source === 'letter' && await letterWatched(task, askItem)) continue;
      // A trigger watching the ask needs no skip here: each run it makes is the ask's last check
      // (checkedAt), so it is due only once that trigger stopped checking (2026-11-04: a skip on
      // any live watch kept asks NOT VERIFIED for days behind triggers that checked nothing new).
      const ask = task.user_status!.ask!;
      // A Board choice is its Board owner's to confirm or remove: that session gets the note.
      const choice = source === 'choice' ? task.user_status!.choice : undefined;
      if (source === 'choice' && !choice) continue;
      const owner = choice ? byId.get(choice.board) : task;
      if (!owner || owner.phase === 'COMPLETE' || owner.status === 'done') continue;
      if (orgOff && isOrgNode(owner)) continue;
      const { getSessionsForTask } = await import('../session-tracker.js');
      const { pickDeliverySession } = await import('../routines/session-target.js');
      const target = pickDeliverySession(await getSessionsForTask(owner.id).catch(() => []));
      if (!target) continue;
      const prev = task.needs_recheck;
      const decision = statusDecision(task.user_status)?.id;
      const next: NeedsRecheck = { at: new Date(nowMs).toISOString(), count: nextRecheckCount(prev, decision), ask, ...(decision ? { decision } : {}) };
      // Recorded first: a failed wake never repeats every scan.
      await updateTaskRaw(task.id, { needs_recheck: next }, { push: false, source: 'needs-recheck' }).catch(() => null);
      const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
      const { sendMessageToSession } = await import('../session-message-queue.js');
      const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
      // The same ask, not checked since, is the same re-check: while one waits in the queue (its
      // host asleep) the next round goes onto it, never a copy beside it (2026-12-14, 6 copies of
      // one wake on a sleeping host). One that ran is gone, and the next goes as a new row.
      const messageId = await wakeRowId(target.claudeSessionId, needsRecheckKey(task.id, decision ?? ask, task.user_status!.checkedAt));
      try {
        await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
          kind: 'trigger',
          attrs: { from: 'Walnut: re-check', note: choice ? 'is the choice on your Board still needed' : 'is what you asked the user still needed' },
          body: choice ? choiceRecheckBody(choice, ask, task, task.user_status!.checkedAt, nowMs) : [await cardEndedLine(task), recheckBody(ask, task.user_status!.checkedAt, nowMs, decision)].filter(Boolean).join('\n'),
        // A Board owner asked about a choice only gives words: its own wait comes back (task-wait-resume.ts).
        }), { source: choice ? 'choice-recheck' : WAIT_UNTIL_SEND_SOURCE, taskId: owner.id, messageId });
        woken.push(task.id);
        log.task.info('needs-you re-check sent', { taskId: task.id, sessionId: target.claudeSessionId, count: next.count });
      } catch (err) {
        log.task.warn('needs-you re-check not delivered', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  } catch (err) {
    log.task.warn('needs-you re-check pass failed', { error: err instanceof Error ? err.message : String(err) });
  }
  return woken;
}

/** Why its own ask is on him, when the card it had left it to ended (card-end.ts). */
const cardEndedLine = async (task: Task): Promise<string> => (await import('./card-end.js')).pointerEndLine(task).catch(() => '');

let bootTimer: ReturnType<typeof setTimeout> | null = null;

export function startNeedsRecheck(opts: { ephemeral?: boolean } = {}): void {
  ephemeral = !!opts.ephemeral;
  startedAt = Date.now();
  if (timer) return;
  // Walnut's own letters nobody needs any more go at boot too, not 10 minutes later (walnut-letters/sweep.ts).
  bootTimer = setTimeout(() => {
    bootTimer = null;
    if (ephemeral || !timer) return;
    void import('../human-inbox/walnut-letters/sweep.js').then((m) => m.settleUnneededWalnutLetters())
      .catch((err) => log.task.warn('Walnut letter sweep at boot failed', { error: err instanceof Error ? err.message : String(err) }));
  }, BOOT_SWEEP_DELAY_MS);
  bootTimer.unref?.();
  // A pass may wait for model reads.
  beat = watchLoop('needs-recheck', SCAN_MS, { hungMs: 60 * 60_000 });
  const part = (what: string, run: () => Promise<unknown>): Promise<unknown> => run().catch((err) => {
    loopFailed('needs-recheck', err);
    log.task.warn(`${what} failed`, { error: err instanceof Error ? err.message : String(err) });
  });
  timer = setInterval(() => beat?.tick(() => Promise.all([
    part('needs re-check', () => runNeedsRecheck()),
    // Decision letters of completed tasks the completion itself missed (human-inbox/complete-archive.ts).
    part('completed tasks\' letters', async () => (await import('../human-inbox/complete-archive.js')).settleMissedCompletions()),
    ...(ephemeral ? [] : [
      // Walnut's own letters nobody needs any more; never from a copy: a host grant it settles would tell the copied sessions.
      part('Walnut letters', async () => (await import('../human-inbox/walnut-letters/sweep.js')).settleUnneededWalnutLetters()),
      // Cards that ask him and went to him unread, read again until each has a verdict (org/card-owed.ts); never from a copy.
      part('card owed reads', async () => (await import('../org/card-owed.js')).runOwedReads()),
      // Another team's news on the matter of an open ask (matter-news.ts); never from a copy of Walnut.
      part('matter news', async () => (await import('./matter-news.js')).runMatterNews()),
      // Two places asking him one decision at once: the one that gives way is told, and told again when
      // the place it left the decision to stops asking it (standing-asks.ts); never from a copy.
      part('standing asks', async () => { const m = await import('./standing-asks.js'); await m.runStandingAsks(); await m.runStandingEnded(); }),
      // A task that pointed at a card he answered and was not told yet (card-answered.ts).
      part('card answers', async () => (await import('./card-answered.js')).runCardAnswers()),
      // A task that left its decision to a letter that ended (letter-answered.ts).
      part('letter ends', async () => (await import('./letter-answered.js')).runLetterEnds()),
    ]),
  ])), SCAN_MS);
  timer.unref?.();
}

export function stopNeedsRecheck(): void {
  if (timer) clearInterval(timer);
  timer = null;
  beat?.stop();
  if (bootTimer) clearTimeout(bootTimer);
  bootTimer = null;
}
