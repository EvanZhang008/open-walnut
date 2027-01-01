/**
 * This Mac's own start of a task the cloud companion may have started on its machine while this Mac was
 * away (core/leader/primary-task.ts, the experiment `companion_starts_sessions`).
 *
 * That machine writes each start in its journal, and this Mac reads it once it is back. Until then a start
 * here could be a second session of the task. So a start of a task that has no session waits until the
 * journal was read since the last time this Mac may have been away: a moment for a start that has its
 * caller on the line, then in the start queue, where the task's page says why and Start now runs it at
 * once. START_WAIT_MS bounds it: past that every start runs, and one letter for that absence says which
 * machine was not read, however many starts there are.
 *
 * The bound is one absence's: it ends when the journal was read, or when this Mac is away again, asleep or cut
 * off for so long that the companion may have led once more. What was waited before says nothing of what it did
 * since (sinceLastAway).
 *
 * Nothing waits with the switch off, with no companion or none that may lead, or for a task made since
 * this Mac was last away: the companion's copy never had it.
 */

import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js';
import { SHORT_BREAK_MS } from '../leader/protocol.js';
import type { Task } from '../types.js';
import { log } from '../../logging/index.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { START_WAIT_MS, companionHostsNone, journalLeft, journalReadAt, journalWholeAt, keepsNoJournal, letterUnread, readJournalSoon, drainCutShort, recordLeftOf } from './journals-read.js';

/** How long a start with its caller on the line waits for the journal. */
export const INLINE_WAIT_MS = 10_000;
const LOOK_MS = 200;

/** Why such a start waits, as the task says it. */
export const COMPANION_WAIT_REASON = 'the cloud companion\'s machine may have started it while your Mac was away, and has not said so yet';

/** A queued start that still waits for that machine (start-queue.ts holds it). */
export class CompanionUnreadError extends Error {
  constructor(taskId: string) {
    super(`Task ${taskId} did not start yet: ${COMPANION_WAIT_REASON}. Try again in a minute.`);
    this.name = 'CompanionUnreadError';
  }
}

/** Starts that did their own waiting (asked-starts.ts), by task, each with the session id it is made under where it has one. */
const waitedAlready = new Map<string, string | undefined>();
export async function startingKept<T>(taskId: string, start: () => Promise<T>, sid?: string): Promise<T> {
  waitedAlready.set(taskId, sid);
  try { return await start(); } finally { waitedAlready.delete(taskId); }
}
/**
 * The session id a kept start of the task that runs now is made under: the one the companion would make it under, so
 * it is one start to the machine it runs on, and to the companion, whoever of the two made it.
 */
export const keptStartSid = (taskId: string): string | undefined => waitedAlready.get(taskId);

const bootAt = Date.now();
/** One wait: since when; the absence it is in began by `from`; and the link's first return in that one (its clock), once there was one. */
interface Waited { since: number; from: number; backAt?: number }
const waitFrom = (now: number): Waited => ({ since: now, from: now });
/**
 * Since when that machine's journal is waited for: START_WAIT_MS counts from here, until the journal was
 * read to its end. A start that has nothing to wait for (its task was made since) says nothing about it.
 */
let unreadSince: Waited | null = null;
/** The letter of this absence went out: its later starts write none. */
let told = false;
/** Tasks whose start was told to wait for that journal, at their last turn. */
const waitsNow = new Set<string>();
/** A queued start that had its turn and waits for that machine alone: it holds nobody behind it back (sessions/host-admission.ts). */
export const waitsForJournal = (taskId: string): boolean => waitsNow.has(taskId);
/** Tasks a record of which waits there, since when their starts wait for it. */
const recordSince = new Map<string, Waited>();
/** A link that is back has this long to bring the journal, however long the wait was before; from its first return: one that breaks each minute never brings it. */
const BACK_READ_MS = 60_000;

/** Since when the link to that machine is up or down, and how long this Mac slept: all that says when it may have been away. */
async function sinceWhen() {
  const [{ peekDaemonConnection }, { sleptBetween, sleepIntervals }] = await Promise.all([import('../../providers/daemon-connection.js'), import('../../lib/sleep-ledger.js')]);
  return { link: peekDaemonConnection(CLOUD_BOX_HOST_ALIAS), sleptBetween, sleepIntervals };
}

/**
 * The same wait, in the absence this Mac is in now: away again since (asleep, or the link down, longer than a short
 * break), the link's next return is a first one and has its time. The wait begins anew after a sleep, and where it
 * was over before the link went; one that was not over goes on, so a link lost again and again puts no start off
 * for ever.
 */
function sinceLastAway(wait: Waited, now: number, { link, sleptBetween, sleepIntervals }: Awaited<ReturnType<typeof sinceWhen>>): void {
  const asleep = sleepIntervals(wait.from, now).filter((s) => s.end - s.start >= SHORT_BREAK_MS).at(-1)?.start ?? 0;
  const down = link?.disconnectedSince ?? null;
  const cut = down !== null ? (now - down >= SHORT_BREAK_MS ? down : 0) : link?.lastLongBreak?.from ?? 0;
  const away = Math.max(asleep, cut);
  if (away <= wait.from) return;
  const over = away - wait.since - sleptBetween(wait.since, away) >= START_WAIT_MS;
  const anew = asleep > wait.from || over;
  wait.from = away;
  delete wait.backAt;
  if (!anew) return;
  wait.since = now;
  if (wait === unreadSince) told = false;
}

/** The time a start of the task has waited for is over. */
async function waitedOut(taskId: string, now: number): Promise<boolean> {
  let wait: Waited;
  if (recordLeftOf(CLOUD_BOX_HOST_ALIAS, taskId)) {
    wait = recordSince.get(taskId) ?? waitFrom(now);
    recordSince.set(taskId, wait);
  } else wait = unreadSince ??= waitFrom(now);
  const clocks = await sinceWhen();
  sinceLastAway(wait, now, clocks);
  const { link, sleptBetween } = clocks, { since } = wait;
  if (link?.connected && link.connectPhaseSince > since) {
    wait.backAt ??= link.connectPhaseSince;
    if (now - wait.backAt < BACK_READ_MS) return false;
  }
  return now - since - sleptBetween(since, now) >= START_WAIT_MS;
}

/** A drain of `host` ended: what waited for it is looked at again, and one that came to the journal's end is the end of the absence. */
export function companionJournalRead(host: string): void {
  if (host !== CLOUD_BOX_HOST_ALIAS) return;
  const waited = unreadSince !== null || recordSince.size > 0;
  waitsNow.clear();
  if (!drainCutShort(host)) { unreadSince = null; told = false; }
  for (const id of recordSince.keys()) if (!recordLeftOf(host, id)) recordSince.delete(id);
  if (waited) void import('../sessions/start-queue.js').then(({ pokeStarts }) => pokeStarts());
}

/** That machine may hold a start of the task this Mac has not read since it was last away. */
export const mayHoldUnread = (task: Task): Promise<boolean> => unread(task, Date.now());

/**
 * The companion's own journal may hold a word of a start that this Mac has not read since it was last away: that it is
 * made there, or that its words are somewhere. It answered when it was last read whole, so only an absence after that
 * counts: a sleep, or the link to its machine, which goes down with the companion's own. A read that broke off since
 * says nothing: while this Mac leads, the companion gives no words of its own.
 */
export async function companionUnread(now = Date.now()): Promise<boolean> {
  const read = journalWholeAt(COMPANION_HANDOVER_HOST);
  if (!read) return true;
  const { link, sleptBetween } = await sinceWhen();
  const down = link?.disconnectedSince ?? null, cut = down !== null ? { from: down, to: now } : link?.lastLongBreak;
  return (!!cut && cut.to - Math.max(cut.from, read) >= SHORT_BREAK_MS) || sleptBetween(read, now) >= SHORT_BREAK_MS;
}

async function unread(task: Task, now: number): Promise<boolean> {
  if (keepsNoJournal(CLOUD_BOX_HOST_ALIAS)) return false;
  // A record of this very task is still there, whenever the task was made.
  if (recordLeftOf(CLOUD_BOX_HOST_ALIAS, task.id)) return true;
  const { link, sleptBetween } = await sinceWhen();
  const madeAt = Date.parse(task.created_at);
  // Made since this Mac was last away (before this boot, a lost link, a sleep): the companion led with no
  // copy of it, whatever of that machine's journal is still to be read.
  const down = link?.disconnectedSince ?? null;
  const backAt = Math.max(bootAt, down ?? (link?.connected ? link.connectPhaseSince : 0));
  if (madeAt >= backAt && sleptBetween(madeAt, now) < SHORT_BREAK_MS) return false;
  if (await journalLeft(CLOUD_BOX_HOST_ALIAS, task.id)) return true;
  const read = journalReadAt(CLOUD_BOX_HOST_ALIAS);
  if (!read) return true;
  if (down !== null) return now - down >= SHORT_BREAK_MS;
  if (link?.connected && link.connectPhaseSince > read) return true;
  return sleptBetween(read, now) >= SHORT_BREAK_MS;
}

/**
 * Whether a start of `task` here may run now: `go`; `go-unread`, though that machine was not read in time;
 * or `wait`. `waitMs`: how long it is waited for here first.
 */
export async function companionStartWait(task: Task, waitMs: number): Promise<'go' | 'go-unread' | 'wait'> {
  const step = await waitStep(task, waitMs);
  if (step === 'wait') waitsNow.add(task.id); else waitsNow.delete(task.id);
  return step;
}

async function waitStep(task: Task, waitMs: number): Promise<'go' | 'go-unread' | 'wait'> {
  if (waitedAlready.has(task.id) || task.session_id || task.exec_session_id || task.plan_session_id || task.session_ids?.length) return 'go';
  const [{ leaderExperimentOn }, { isFollower }, { STARTS_SESSIONS_EXPERIMENT }] = await Promise.all([import('../replica-takeover.js'), import('../server-role.js'), import('../leader/own-started.js')]);
  if (isFollower() || !(await leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT)) || await companionHostsNone()) return 'go';
  if (!(await (await import('../leader/primary-leader.js')).backupLeaderAllowed())) return 'go';
  const until = Date.now() + waitMs;
  for (let asked = false; ; asked = true) {
    const now = Date.now();
    if (!(await unread(task, now))) return 'go';
    if (await waitedOut(task.id, now)) return 'go-unread';
    if (!asked) readJournalSoon(CLOUD_BOX_HOST_ALIAS, task.id, () => companionJournalRead(CLOUD_BOX_HOST_ALIAS));
    if (now >= until) return 'wait';
    await new Promise((r) => setTimeout(r, LOOK_MS));
  }
}

/** The user hears that the task was started though that machine was not read: once for this absence, at its first such start. */
export function tellRanUnread(taskId: string): void {
  if (told) return;
  told = true;
  void letterUnread('start', undefined, taskId, [CLOUD_BOX_HOST_ALIAS]).catch((err: unknown) => {
    told = false;
    log.session.warn('a start ran before the companion\'s machine was read; its letter was not sent', { taskId, error: err instanceof Error ? err.message : String(err) });
  });
}

/** Tests only: `since`: as if that machine was waited for since then. */
export function _setCompanionUnreadSinceForTesting(since: number | null): void { unreadSince = since === null ? null : { since, from: since }; told = false; recordSince.clear(); waitsNow.clear(); }
