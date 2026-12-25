/**
 * A thread put aside until a time wakes a session at that time, so its work goes on (2026-12-24, the
 * user: a session can set a thread to wait, and be woken when the time comes). Before it only the card
 * came back, and a pending one with nothing unread not even that.
 *
 * Due: the snooze's time passed on an open thread with nothing new since it was set (thread-view.ts
 * newsSince, the rule that ends a snooze early). So a close, an unsnooze, his message or an answer in
 * between needs no code here, and each snooze is dealt with once (`ended`, on the snooze itself: a new
 * snooze has none).
 *
 * Who is woken: the task that set it, else (he set it, or that task cannot be woken) the task that holds
 * the thread. A task that is COMPLETE, in a team he stopped or with a session he stopped is never woken. A
 * session in a turn is not told: that turn may close or answer the thread, so it is judged again a minute
 * later. One that failed and may come back (a host, a retry) has its snooze wait for it. Where the threads of the
 * holding task are off nobody can write on the card, so nobody is woken.
 *   - His own snooze wakes it too (2026-12-24, the user: when it runs out the session is told to check it
 *     again). The card is back in his sight (backToHim), and the note says so: the session looks whether it still holds.
 *   - Nobody can be woken and the card is not back in his sight: it says so in a message of its own, unread, so
 *     it stands where his other ended snoozes come back, and never stays put aside unknown to anyone. What
 *     the card said before stays on it.
 *   - The woken session's next write places the card: a result or a question brings it to him, `working`
 *     keeps it out of his sight, a new snooze starts over.
 * Several threads due for one session are one note, so one turn. A step starts at most WAKES_PER_STEP
 * sessions, the longest due first, and the rest wait WAKE_GAP_MS: a start after a night off is no crowd.
 *
 * No clock of its own: thread-recheck.ts runs this on its pass, and plans its next run at nextSnoozeEnd
 * when that is sooner. The times are kept (thread-snooze-times.ts) from every write of
 * a node's threads and from one read of every node at the start, so a pass reads only the nodes with a snooze that ended.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { updateJsonFile } from '../../utils/fs.js';
import type { SessionRecord, Task } from '../types.js';
import { doorsClosed } from '../leader/switch/doors.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { agoWords } from '../user-status.js';
import type { ByLang } from '../human-inbox/walnut-letters/language-types.js';
import { isRecoverableSessionError } from '../session-error-kind.js';
import { keepsThreads } from './keeps-threads.js';
import { carriedWordsOf } from './thread-merge-carry.js';
import { withEarlierCut } from './thread-one-matter.js';
import { stillHis, validReplies } from './thread-requests.js';
import { threadsRequestsNow } from './thread-requests-switch.js';
import { THREAD_REPLY_MAX, type OrgThread } from './threads-model.js';
import type { ThreadSnoozed } from './thread-types.js';
import { holdSnoozes, noteSnoozes, putOffSnooze, putOffSnoozes, SNOOZE_RETRY_MS, snoozeDueAt, snoozesDueAt, takeUnsettled, unsettle } from './thread-snooze-times.js';
import { parkClock, settleDefaultWaits } from './thread-wait-settle.js';
import { defaultWaitWords, nextWait } from './thread-wait-time.js';
import { sharedAnswers, shownToHim } from './thread-view.js';

/** Every node's snoozes, read once at the start: the times a restart forgot. */
export async function readAllSnoozes(): Promise<void> {
  const { readThreads, threadTaskIds } = await import('./threads-store.js');
  await wakesBegan(Date.now());
  for (const node of await threadTaskIds()) {
    try { noteSnoozes(node, await readThreads(node)); } catch (err) {
      // Its times are unknown, not none: the node is looked at again as one with something due.
      putOffSnooze(node, Date.now());
      log.task.warn('org threads: the snoozes of a node not read at the start, tried again', { taskId: node, error: err instanceof Error ? err.message : String(err) });
    }
    // One node a turn: the whole read never holds the server.
    await new Promise((r) => setImmediate(r));
  }
}

/**
 * A snooze that ended this long before this existed on a store wakes nobody and writes nothing, only marked as
 * dealt with: those would else start a turn in every session at the first start. One that ends later wakes its
 * session however long the server was off.
 */
export const SNOOZE_LATE_MS = 3 * 24 * 60 * 60_000;

/** When this first ran on this store: written once, kept for ever (`began`, ISO). */
export const wakesBeganPath = (): string => path.join(WALNUT_HOME, 'org', 'thread-snooze-wake.json');
let began: number | null = null;
async function wakesBegan(nowMs: number): Promise<number> {
  if (began !== null) return began;
  const known = (v: unknown): number => Date.parse((v as { began?: string } | null)?.began ?? '');
  const file = await updateJsonFile<{ began: string } | null>(wakesBeganPath(), null, (cur) => (Number.isFinite(known(cur)) ? cur : { began: new Date(nowMs).toISOString() }));
  return (began = known(file));
}
/** For tests: read `began` from the store again. */
export function _resetWakesBeganForTesting(): void { began = null; }

/** At most this many sessions are started by one step; the rest wait WAKE_GAP_MS. */
export const WAKES_PER_STEP = 5;
export const WAKE_GAP_MS = 60_000;
/** A session in a turn is looked at again after this. */
export const IN_TURN_MS = 60_000;

/** Why no session goes on with a thread whose time came. */
export type NoWake = 'complete' | 'stopped' | 'no_session' | 'failed' | 'threads_off';
/** The message the card comes back with then: the one thing on it that says why it is here. */
export const NO_WAKE_WORDS: ByLang<Readonly<Record<NoWake, string>>> = {
  en: {
    complete: 'The time this waited for has passed. Its task is complete, so nothing goes on with it by itself.',
    stopped: 'The time this waited for has passed. You stopped its session, so nothing goes on with it by itself.',
    no_session: 'The time this waited for has passed. Its task has no session, so nothing goes on with it by itself.',
    failed: 'The time this waited for has passed. Its session failed and does not come back by itself, so nothing goes on with it.',
    threads_off: 'The time this waited for has passed. Threads are off for its task, so nothing goes on with it by itself.',
  },
  zh: {
    complete: '\u8fd9\u4ef6\u4e8b\u7b49\u7684\u65f6\u95f4\u5230\u4e86\u3002\u5b83\u7684\u4efb\u52a1\u5df2\u7ecf\u5b8c\u6210\uff0c\u4e0d\u4f1a\u81ea\u5df1\u63a5\u7740\u505a\u3002',
    stopped: '\u8fd9\u4ef6\u4e8b\u7b49\u7684\u65f6\u95f4\u5230\u4e86\u3002\u4f60\u505c\u4e86\u5b83\u7684\u4f1a\u8bdd\uff0c\u4e0d\u4f1a\u81ea\u5df1\u63a5\u7740\u505a\u3002',
    no_session: '\u8fd9\u4ef6\u4e8b\u7b49\u7684\u65f6\u95f4\u5230\u4e86\u3002\u5b83\u7684\u4efb\u52a1\u6ca1\u6709\u4f1a\u8bdd\uff0c\u4e0d\u4f1a\u81ea\u5df1\u63a5\u7740\u505a\u3002',
    failed: '\u8fd9\u4ef6\u4e8b\u7b49\u7684\u65f6\u95f4\u5230\u4e86\u3002\u5b83\u7684\u4f1a\u8bdd\u51fa\u9519\u505c\u4e86\uff0c\u4e0d\u4f1a\u81ea\u5df1\u63a5\u7740\u505a\u3002',
    threads_off: '\u8fd9\u4ef6\u4e8b\u7b49\u7684\u65f6\u95f4\u5230\u4e86\u3002\u5b83\u7684\u4efb\u52a1\u5173\u4e86\u7ebf\u7a0b\uff0c\u4e0d\u4f1a\u81ea\u5df1\u63a5\u7740\u505a\u3002',
  },
};

/** One thread whose time came, on the node that holds it; `shown`: he put it aside himself, and it is back in his sight. */
export interface EndedSnooze { node: string; thread: OrgThread; shown?: true }

/** The note's line for one thread, as the session `target` reads it. Pure. */
export function snoozeLine({ node, thread: t, shown }: EndedSnooze, target: string, nowMs: number): string {
  const s = t.snoozed!;
  const next = s.byDefault ? defaultWaitWords(s.byDefault + 1) : '';
  const who = s.by === `task:${target}` ? 'you' : s.by === 'human' ? 'he' : 'another task';
  const task = node === target ? '' : `"task":"${node}",`;
  const head = `- ${t.id} ${JSON.stringify(t.title)}${t.latest ? ` (${t.latest})` : ''}: ${s.byDefault ? `you left it snoozed ${agoWords(nowMs - Date.parse(s.at))} with no time` : `${who} put it aside ${agoWords(nowMs - Date.parse(s.at))}, until now`}. `;
  if (shown) return `${head}It is in front of him again. Check whether what it says still holds: if not, bring it up to date with thread_update {${task}"id":"${t.id}"}; if it does, leave it, for writing it again would only repeat it to him.`;
  const goOnWith = `${head}Go on with it, then write where it stands: thread_update {${task}"id":"${t.id}","state":"done","reply":"<the result>"}.`;
  const later = '"state":"snoozed","snooze":"<until when>"';
  return next ? `${goOnWith} Nothing new: leave it, and you are woken again in ${next}, or choose the time: the same call with ${later} instead.`
    : `${goOnWith} Still too early: the same call with ${later} instead, and you are woken again then.`;
}

/** The note a session is woken with: its threads whose time came. Pure. */
export function snoozeWakeMessage(due: readonly EndedSnooze[], target: string, nowMs: number): string {
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: threads', outcome: 'snooze-ended', note: 'the time these threads waited for has come' },
    body: `The time ${due.length === 1 ? 'this thread' : 'these threads'} waited for has come. He expects the work to go on now without asking for it.\n${due.map((d) => snoozeLine(d, target, nowMs)).join('\n')}`,
  });
}

/** One note's id: its threads and their times. Kept on each of them (ThreadSnoozed.ended.note) from before it goes until it went, so a retry sends that id again, whatever else is due by then. Pure. */
export const snoozeWakeId = (due: readonly EndedSnooze[], sessionId: string): string =>
  `snooze-${createHash('sha256').update([sessionId, ...due.map((d) => `${d.node}/${d.thread.id}@${d.thread.snoozed!.until}`).sort()].join('\n')).digest('hex').slice(0, 24)}`;

/** The session that can go on with `taskId`'s work, why none can, or `later`: its session failed in a way it comes back from (session-error-kind.ts). */
type Woken = { target: SessionRecord } | { why: NoWake } | { later: true };
async function sessionOf(taskId: string, all: readonly Task[], stoppedTeams: ReadonlySet<string>): Promise<Woken> {
  const task = all.find((t) => t.id === taskId);
  if (!task || task.phase === 'COMPLETE' || task.plugin_only) return { why: 'complete' };
  if (stoppedTeams.has(taskId)) return { why: 'stopped' };
  const [{ getSessionsForTask }, { pickDeliverySession }, { personStopped }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js'), import('./thread-recheck.js')]);
  const sessions = await getSessionsForTask(taskId);
  // The one a message would go to; else the one that failed, which no message reaches now.
  const session = pickDeliverySession(sessions);
  const failed = session ? undefined : sessions.find((s) => !s.archived && s.process_status === 'error');
  if (personStopped(session ?? failed ?? {})) return { why: 'stopped' };
  if (session) return { target: session };
  return !failed ? { why: 'no_session' } : isRecoverableSessionError(failed) ? { later: true } : { why: 'failed' };
}

/** Who goes on with `t` of `node`: the task that set its snooze, else the holder; for a time nobody chose, that task alone. */
async function wokenFor(node: string, t: OrgThread, all: readonly Task[], stoppedTeams: ReadonlySet<string>): Promise<{ taskId: string; found: Woken }> {
  if (!keepsThreads(all.find((x) => x.id === node))) return { taskId: node, found: { why: 'threads_off' } };
  const by = t.snoozed!.by;
  const setter = by.startsWith('task:') ? by.slice(5) : node;
  const found = await sessionOf(setter, all, stoppedTeams);
  return 'why' in found && setter !== node && !t.snoozed!.byDefault ? { taskId: node, found: await sessionOf(node, all, stoppedTeams) } : { taskId: setter, found };
}

/**
 * His own snooze is over: he set the time to see the card again (2026-12-25), so its newest reply is unread again, as his
 * "Mark unread" would leave it, and the card stands in Needs you. Once for one snooze. As it is when he put nothing
 * aside, something there is his already, or it holds no reply: then its session is woken and answers.
 */
async function backToHim(node: string, t: OrgThread): Promise<OrgThread> {
  if (t.snoozed!.by !== 'human' || stillHis(t)) return t;
  const heads = [t.opener, ...t.messages] as Array<{ replies?: unknown } | undefined>;
  const newest = heads.flatMap((h) => validReplies(h?.replies)).filter((r) => r.id && (r.kind === 'answer' || r.kind === 'update')).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!newest || (newest.unread && newest.unread.at >= t.snoozed!.until)) return t;
  const { patchThread, readThreads } = await import('./threads-store.js');
  try { await patchThread(node, t.id, { unack: { boxes: [newest.id!] } }, 'agent'); } catch (err) {
    log.task.warn('org threads: the card of his ended snooze not put back in his sight', { taskId: node, threadId: t.id, error: err instanceof Error ? err.message : String(err) });
    return t;
  }
  return (await readThreads(node)).threads.find((x) => x.id === t.id) ?? t;
}

/** The card says, in a message of its own, that its time came and nobody goes on with it. What it said before stays: a reply of its own when each is kept by itself, else under these words. */
async function sayNobody(node: string, t: OrgThread, why: NoWake): Promise<void> {
  const [{ patchThread }, { walnutLetterLanguage }] = await Promise.all([import('./threads-store.js'), import('../human-inbox/walnut-letters/languages.js')]);
  const words = NO_WAKE_WORDS[await walnutLetterLanguage()][why];
  const before = threadsRequestsNow() ? '' : carriedWordsOf(t);
  await patchThread(node, t.id, { state: 'answered', reply: before.trim() ? withEarlierCut(words, before, THREAD_REPLY_MAX) : words }, 'agent', undefined, { said: [{ thread: t.id, kind: 'update' }] });
  log.task.info('org threads: a snooze ended with no session to wake, the card is back', { taskId: node, threadId: t.id, why });
}

/** `endsWait`: its parked task's own clock comes now too, so the park is over with this wake: back, it would wake the session again for the same time. */
interface Wake { taskId: string; target: SessionRecord; due: EndedSnooze[]; note?: string; endsWait?: true }
/** A clock this near is the same time. */
const SAME_TIME_MS = 60_000;
/** How long a wake's oldest thread is due (ms). */
const dueSince = (w: Wake): number => Math.min(...w.due.map((d) => Date.parse(d.thread.snoozed!.until)));

/** One step: every thread whose time came by `nowMs` is dealt with, or put off. Returns the tasks woken. Never throws but when the store cannot be read at all. */
export async function runSnoozeWakes(all: readonly Task[], nowMs = Date.now()): Promise<string[]> {
  const unsettled = takeUnsettled(nowMs);
  if (!unsettled.length && !snoozesDueAt(nowMs).length) return [];
  const again = (): void => { for (const id of unsettled) unsettle(id, nowMs + SNOOZE_RETRY_MS); putOffSnoozes(nowMs); };
  // Not this server's to write any more.
  if (homeWritesStopped()) { again(); return []; }
  // The doors are closed for a leader switch: the times stay, and the timer's floor (doorTimerFloorMs) is long meanwhile.
  if (doorsClosed()) { for (const id of unsettled) unsettle(id, nowMs); return []; }
  const { teamOf } = await import('../sessions/team-stop.js');
  const stoppedTeams = new Set(all.filter((t) => t.team_stop).flatMap((root) => teamOf(root, all).map((m) => m.id)));
  for (const id of unsettled) {
    const task = all.find((t) => t.id === id);
    try { await settleDefaultWaits(id, task, nowMs, keepsThreads(task) && !('why' in await sessionOf(id, all, stoppedTeams))); } catch (err) {
      unsettle(id, nowMs + SNOOZE_RETRY_MS);
      log.task.warn('org threads: the default waits of a task not put right', { taskId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  // After it: a default may have a later time now.
  const nodes = snoozesDueAt(nowMs);
  if (!nodes.length) return [];
  const store = await import('./threads-store.js');
  const tooOld = await wakesBegan(nowMs) - SNOOZE_LATE_MS;
  const at = new Date(nowMs).toISOString();
  const wakes = new Map<string, Wake>();
  for (const node of nodes) {
    let later = false;
    try {
      const file = await store.readThreads(node);
      const done: OrgThread[] = [], onward = new Map<string, OrgThread[]>();
      const shared = sharedAnswers(file.threads);
      for (const was of file.threads) {
        const dueAt = snoozeDueAt(was);
        if (dueAt === null || dueAt > nowMs) continue;
        if (Date.parse(was.snoozed!.until) < tooOld) { done.push(was); continue; }
        const t = shownToHim(was, shared, nowMs) ? was : await backToHim(node, was);
        const { taskId, found } = await wokenFor(node, t, all, stoppedTeams);
        // Its task's own clock wakes the session at this time: this one goes on after it, with no wake of its own.
        if (t.snoozed!.clock && !('why' in found)) onward.set(taskId, [...(onward.get(taskId) ?? []), t]);
        else if ('later' in found) later = true;
        else if ('target' in found) {
          // A note that may have gone already is sent again as it was, never joined by what came due since.
          const note = t.snoozed!.ended?.note;
          const key = note ?? taskId;
          const wake = wakes.get(key) ?? { taskId, target: found.target, due: [], ...(note ? { note } : {}) };
          wake.due.push({ node, thread: t, ...(t.snoozed!.by === 'human' && shownToHim(t, shared, nowMs) ? { shown: true as const } : {}) });
          wakes.set(key, wake);
        } else {
          // A time nobody chose has nothing to tell him of a task he finished or stopped himself.
          const known = !!t.snoozed!.byDefault && found.why !== 'failed' && found.why !== 'no_session';
          if (!known && !shownToHim(t, shared, nowMs)) await sayNobody(node, t, found.why);
          done.push(t);
        }
      }
      if (done.length) await store.noteSnoozesEnded(node, done.map((t) => ({ id: t.id, until: t.snoozed!.until })), { at });
      for (const [taskId, its] of onward) await goOn(node, its, taskId, nowMs);
      noteSnoozes(node, await store.readThreads(node));
      if (later) putOffSnooze(node, nowMs);
    } catch (err) {
      // Never looked at again at once: a node that cannot be read or written must not make the pass spin.
      putOffSnooze(node, nowMs);
      log.task.warn('org threads: ended snoozes not read', { taskId: node, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const woken: string[] = [];
  let started = 0;
  for (const wake of [...wakes.values()].sort((a, b) => dueSince(a) - dueSince(b))) {
    // The rest are due still: a later step finds them, judged again.
    if (started >= WAKES_PER_STEP) { holdSnoozes(nowMs + WAKE_GAP_MS); break; }
    const task = all.find((t) => t.id === wake.taskId), clock = task && parkClock(task);
    const sent = await sendWake(clock && Date.parse(clock) <= nowMs + SAME_TIME_MS ? { ...wake, endsWait: true } : wake, nowMs);
    if (sent !== 'in_turn') started++;
    if (sent === 'sent') woken.push(wake.taskId);
  }
  return woken;
}

/** `threads`, whose session `taskId` is woken now: each that waits has its next time (thread-wait-time.ts nextWait). */
async function goOn(node: string, threads: readonly OrgThread[], taskId: string, nowMs: number): Promise<void> {
  const was = new Map(threads.map((t) => [t.id, t.snoozed!.until]));
  const { putDefaultWaits } = await import('./threads-store.js');
  await putDefaultWaits(node, (t) => (was.has(t.id) && t.snoozed?.until === was.get(t.id) ? nextWait(t, `task:${taskId}`, nowMs) : undefined));
}

/** Send one session its note, or put its threads off: it is in a turn, or the send failed. Never throws. */
async function sendWake({ taskId, target, due, note, endsWait }: Wake, nowMs: number): Promise<'sent' | 'in_turn' | 'failed'> {
  const putOff = (ms?: number): void => { for (const { node } of due) putOffSnooze(node, nowMs, ms); };
  const sid = target.claudeSessionId;
  try {
    const store = await import('./threads-store.js');
    const { inTurnNow, sendThreadNote } = await import('./thread-recheck.js');
    // It may close the thread or answer it before it ends: told now, it would be told to go on with what is over.
    if (await inTurnNow(target)) { putOff(IN_TURN_MS); return 'in_turn'; }
    const id = note ?? snoozeWakeId(due, sid);
    const mark = async (ended: NonNullable<ThreadSnoozed['ended']>): Promise<void> => {
      for (const node of new Set(due.map((d) => d.node))) {
        await store.noteSnoozesEnded(node, due.filter((d) => d.node === node).map((d) => ({ id: d.thread.id, until: d.thread.snoozed!.until })), ended);
      }
    };
    const at = new Date(nowMs).toISOString();
    // Recorded first as on its way, so a failed send is tried again later, not on every pass.
    await mark({ at, pending: true, note: id });
    await sendThreadNote(sid, snoozeWakeMessage(due, taskId, nowMs), taskId, { afterTurn: true, messageId: id, ...(endsWait ? { endsWait } : {}) });
    for (const node of new Set(due.map((d) => d.node))) await goOn(node, due.filter((d) => d.node === node).map((d) => d.thread), taskId, nowMs);
    // Those that wait no more (answered, at work): a time that moved on is not matched.
    await mark({ at });
    log.task.info('org threads: a snooze ended, session woken', { taskId, sessionId: sid, threads: due.map((d) => d.thread.id) });
    return 'sent';
  } catch (err) {
    putOff();
    log.task.warn('org threads: the wake of an ended snooze was not delivered', { taskId, error: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
}
