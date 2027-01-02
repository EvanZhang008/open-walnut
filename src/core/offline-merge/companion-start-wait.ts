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
 * Whether it may have given or made a start since a journal was read is one question, and mayHaveGivenSince answers
 * it for every start, the companion's kept ones too (asked-starts.ts).
 *
 * Nothing waits with the switch off, with no companion or none that may lead, or for a task made since
 * this Mac was last away: the companion's copy never had it.
 *
 * With the experiment `hosts_start_while_away` the companion may also have given the start to another machine
 * (given-starts.ts), with the link to its own machine up all the while. Its own journal says so, so that is waited
 * for too, within the same bound. A machine it is
 * known to have given the start to is waited for without one, whatever the switches say now, and so is the
 * companion's word on a machine whose session of the task was read already: only a person's Start now goes past
 * either, which asks nothing here.
 */

import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js';
import { clockSetBacks, companionLinkTimes, type LinkTimes } from '../leader/companion-heard.js';
import { SHORT_BREAK_MS } from '../leader/protocol.js';
import type { Task } from '../types.js';
import { journalNamesOf } from './ledger.js';
import { log } from '../../logging/index.js';
import { clause } from '../../utils/format.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { openGrant, readGivenMachines } from './given-starts.js';
import { companionConfigured, readCompanionSoon } from './companion-read.js';
import { START_WAIT_MS, companionHostsNone, forgetReads, journalLeft, journalReadAt, journalWholeAt, keepsNoJournal, keepsNoJournalNow, letterUnread, ranOn, readJournalSoon, drainCutShort, recordLeftOf } from './journals-read.js';

/** How long a start with its caller on the line waits for the journal. */
export const INLINE_WAIT_MS = 10_000;
const LOOK_MS = 200;

/** Why such a start waits, as the task says it. */
export const COMPANION_WAIT_REASON = 'the cloud companion\'s machine may have started it while your Mac was away, and has not said so yet';

/** What a start that has to wait waits for, as its entry in the start queue keeps it: the machine, and the words. */
export interface StartWaitsOn { host: string; reason: string }
const waitsOn = new Map<string, StartWaitsOn>();
export const startWaitsOn = (taskId: string): StartWaitsOn => waitsOn.get(taskId) ?? { host: CLOUD_BOX_HOST_ALIAS, reason: COMPANION_WAIT_REASON };

/**
 * The machine, other than the companion's own, that is known to have been given a start of the task or to have made
 * one, and has no end here yet: `grant`, its journal is to be read; else its session was read, and waits for the
 * companion's word that it gave the start there (apply-session.ts).
 */
async function knownElsewhere(taskId: string): Promise<(StartWaitsOn & { grant: boolean }) | null> {
  const given = await openGrant(taskId);
  if (given) return { host: given, grant: true, reason: `the cloud companion gave its start to ${given} while your Mac was away, and ${given} has not said yet whether it runs there` };
  // A start kept elsewhere did its own waiting for that (asked-starts.ts).
  const ran = waitedAlready.has(taskId) ? null : await ranOn(taskId, [COMPANION_HANDOVER_HOST, ...journalNamesOf(CLOUD_BOX_HOST_ALIAS)]);
  // A machine switched off since, or removed: nothing of it is waited for.
  return ran && !(await Promise.all(journalNamesOf(ran).map(keepsNoJournalNow))).includes(true) ? { host: ran, grant: false, reason: `a session started it on ${ran} while your Mac was away, and the cloud companion has not said yet that it gave ${ran} the start` } : null;
}

/** A queued start that still waits for that machine (start-queue.ts holds it). */
export class CompanionUnreadError extends Error {
  readonly on: StartWaitsOn;
  constructor(taskId: string) {
    const on = startWaitsOn(taskId);
    super(`Task ${taskId} did not start yet: ${clause(on.reason)}. Try again in a minute.`);
    this.name = 'CompanionUnreadError';
    this.on = on;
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
/** The same for the companion's own journal, which names the machines it gave a start to. */
let companionSince: Waited | null = null;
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

/**
 * Since when its links to the companion are up or down, and how long this Mac slept: all that says when it may have
 * been away. `box`: the link to the companion's machine. `bridge`: the companion's own; counted only with the switch
 * that lets the companion give a start to another machine (`gives`), for its own it must lead that one.
 */
interface Clocks {
  box: LinkTimes | null
  bridge: LinkTimes | null
  links: readonly LinkTimes[]
  sleptBetween: (from: number, to: number) => number
  sleepIntervals: (from: number, to: number) => Array<{ start: number; end: number }>
}
let setBacksSeen = 0;
async function sinceWhen(now: number, gives?: boolean): Promise<Clocks> {
  const [{ peekDaemonConnection }, { sleptBetween, sleepIntervals }] = await Promise.all([import('../../providers/daemon-connection.js'), import('../../lib/sleep-ledger.js')]);
  const conn = peekDaemonConnection(CLOUD_BOX_HOST_ALIAS);
  // One that was never up says nothing of an absence.
  const box: LinkTimes | null = conn && (conn.connected || conn.disconnectedSince !== null) ? conn : null;
  const bridge = (gives ?? await givesOn()) ? companionLinkTimes(now) : null;
  if (bridge && clockSetBacks() !== setBacksSeen) { setBacksSeen = clockSetBacks(); forgetReads(); }
  return { box, bridge, links: [box, bridge].filter((l) => l !== null), sleptBetween, sleepIntervals };
}

/** The same switch the companion and the machines read (leader/start-given.ts givesStarts). */
async function givesOn(): Promise<boolean> {
  const [{ leaderExperimentOn }, { GIVES_STARTS_EXPERIMENT }] = await Promise.all([import('../replica-takeover.js'), import('../leader/start-given.js')]);
  return leaderExperimentOn(GIVES_STARTS_EXPERIMENT);
}

/**
 * Could the companion have given a start, or made one, since a journal was read at `read` (0: never)? The one place
 * this is judged. It does so only while this Mac is silent for its takeover window, to the companion or to the
 * machine it leads, and not within that window after this Mac read it: so a sleep since, or a silence of either link
 * since, each from a short break on (SHORT_BREAK_MS is below the window by what a late beat can add). `over`: the
 * link that journal comes over. Gone for long, or up again after the read however short the drop was, it is read
 * again: a link lost without a word is noticed late.
 */
function mayHaveGivenSince(read: number, now: number, { links, sleptBetween }: Clocks, over: LinkTimes | null = null): boolean {
  if (!read || sleptBetween(read, now) >= SHORT_BREAK_MS) return true;
  const gone = over?.disconnectedSince ?? null;
  if (gone !== null ? now - gone >= SHORT_BREAK_MS : over?.connected && over.connectPhaseSince > read) return true;
  return links.some((l) => {
    const silent = l.disconnectedSince !== null ? { from: l.disconnectedSince, to: now } : l.lastLongBreak;
    return !!silent && silent.to - Math.max(silent.from, read) >= SHORT_BREAK_MS;
  });
}

/**
 * The same wait, in the absence this Mac is in now: away again since (asleep, or the link down, longer than a short
 * break), the link's next return is a first one and has its time. The wait begins anew after a sleep, and where it
 * was over before the link went; one that was not over goes on, so a link lost again and again puts no start off
 * for ever.
 */
function sinceLastAway(wait: Waited, now: number, { links, sleptBetween, sleepIntervals }: Clocks): void {
  const asleep = sleepIntervals(wait.from, now).filter((s) => s.end - s.start >= SHORT_BREAK_MS).at(-1)?.start ?? 0;
  const away = Math.max(asleep, ...links.map(({ disconnectedSince: down, lastLongBreak }) => (down === null ? lastLongBreak?.from ?? 0 : now - down >= SHORT_BREAK_MS ? down : 0)));
  if (away <= wait.from) return;
  const over = away - wait.since - sleptBetween(wait.since, away) >= START_WAIT_MS;
  const anew = asleep > wait.from || over;
  wait.from = away;
  delete wait.backAt;
  if (!anew) return;
  wait.since = now;
  if (wait === unreadSince || wait === companionSince) told = false;
}

/** The time a start of the task has waited for is over. */
async function waitedOut(taskId: string, now: number, what: Unread, gives: boolean): Promise<boolean> {
  let wait: Waited;
  if (what === 'companion') wait = companionSince ??= waitFrom(now);
  else if (recordLeftOf(CLOUD_BOX_HOST_ALIAS, taskId)) {
    wait = recordSince.get(taskId) ?? waitFrom(now);
    recordSince.set(taskId, wait);
  } else wait = unreadSince ??= waitFrom(now);
  const clocks = await sinceWhen(now, gives);
  sinceLastAway(wait, now, clocks);
  const { box, bridge, sleptBetween } = clocks, { since } = wait;
  // The link that brings what is waited for.
  const link = what === 'companion' ? bridge : box;
  if (link?.connected && link.connectPhaseSince > since) {
    wait.backAt ??= link.connectPhaseSince;
    if (now - wait.backAt < BACK_READ_MS) return false;
  }
  return now - since - sleptBetween(since, now) >= START_WAIT_MS;
}

/** A drain of `host` ended: what waited for it is looked at again, and one that came to the journal's end is the end of the absence. */
export function companionJournalRead(host: string): void {
  if (host === COMPANION_HANDOVER_HOST) {
    const waited = companionSince !== null;
    if (!drainCutShort(host)) { companionSince = null; if (!unreadSince) told = false; }
    readGivenMachines(companionJournalRead);
    if (waited) pokeSoon();
    return;
  }
  // A machine a start was given to: what waits for it has its turn again, the companion's machine or not.
  const given = [...waitsOn].filter(([, on]) => journalNamesOf(host).includes(on.host));
  for (const [id] of given) waitsNow.delete(id);
  if (given.length) pokeSoon();
  if (host !== CLOUD_BOX_HOST_ALIAS) return;
  const waited = unreadSince !== null || recordSince.size > 0;
  waitsNow.clear();
  if (!drainCutShort(host)) { unreadSince = null; told = false; }
  for (const id of recordSince.keys()) if (!recordLeftOf(host, id)) recordSince.delete(id);
  if (waited) pokeSoon();
}
const pokeSoon = (): void => { void import('../sessions/start-queue.js').then(({ pokeStarts }) => pokeStarts()); };

/** That machine may hold a start of the task this Mac has not read since it was last away. */
export const mayHoldUnread = async (task: Task): Promise<boolean> => await unread(task, Date.now(), OWN_MACHINE) !== null;

/**
 * The companion's own journal may hold a word of a start that this Mac has not read since it was last away: that it is
 * made there, or given to a machine, or that its words are somewhere. It answered when it was last read whole, so only
 * an absence after that counts. A read that broke off since says nothing: while this Mac leads, the companion gives no
 * words of its own.
 */
export async function companionUnread(now = Date.now(), clocks?: Clocks): Promise<boolean> {
  // The clocks first: a clock set back takes every read back.
  const c = clocks ?? await sinceWhen(now);
  return mayHaveGivenSince(journalWholeAt(COMPANION_HANDOVER_HOST), now, c);
}

/** What is not read yet: the journal of the companion's machine, or the companion's own. */
type Unread = 'machine' | 'companion';
/** Who may have started it: the companion's own machine, and, with the switch that lets the companion give a start to another one, whoever its journal names. */
interface MayHave { machine: boolean; companion: boolean; gives?: boolean }
const OWN_MACHINE: MayHave = { machine: true, companion: false };

async function unread(task: Task, now: number, may: MayHave): Promise<Unread | null> {
  // A record of this very task is still there, whenever the task was made.
  const machine = may.machine && !keepsNoJournal(CLOUD_BOX_HOST_ALIAS);
  if (machine && recordLeftOf(CLOUD_BOX_HOST_ALIAS, task.id)) return 'machine';
  if (!machine && !may.companion) return null;
  const clocks = await sinceWhen(now, may.gives);
  const madeAt = Date.parse(task.created_at);
  // Made since this Mac was last away (before this boot, a lost link, a sleep): the companion led with no
  // copy of it, or gave it to nobody (leader/start-given.ts), whatever of that machine's journal is still to be read.
  const backAt = Math.max(bootAt, ...clocks.links.map((l) => (l.disconnectedSince !== null ? l.lostBy ?? l.disconnectedSince : l.connected ? l.connectPhaseSince : 0)));
  if (madeAt >= backAt && clocks.sleptBetween(madeAt, now) < SHORT_BREAK_MS) return null;
  if (may.companion && await companionUnread(now, clocks)) return 'companion';
  if (!machine) return null;
  if (await journalLeft(CLOUD_BOX_HOST_ALIAS, task.id)) return 'machine';
  return mayHaveGivenSince(journalReadAt(CLOUD_BOX_HOST_ALIAS), now, clocks, clocks.box) ? 'machine' : null;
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
  const ownSession = !!(task.session_id || task.exec_session_id || task.plan_session_id || task.session_ids?.length);
  if (ownSession) { waitsOn.delete(task.id); return 'go'; }
  const until = Date.now() + waitMs;
  // Known to be given to a machine, or to run there: no switch and no time limit lets a start go before its end is known.
  for (let asked = false; ; asked = true) {
    const on = await knownElsewhere(task.id);
    if (!on) { waitsOn.delete(task.id); break; }
    const { host, reason, grant } = on;
    waitsOn.set(task.id, { host, reason });
    if (!asked) readJournalSoon(host, task.id, () => companionJournalRead(host));
    if (!asked && !grant) readCompanionSoon();
    if (Date.now() >= until) return 'wait';
    await new Promise((r) => setTimeout(r, LOOK_MS));
  }
  if (waitedAlready.has(task.id)) return 'go';
  const [{ leaderExperimentOn }, { isFollower }, { STARTS_SESSIONS_EXPERIMENT }] = await Promise.all([import('../replica-takeover.js'), import('../server-role.js'), import('../leader/own-started.js')]);
  if (isFollower() || !(await leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT))) return 'go';
  const gives = await givesOn();
  const may: MayHave = { machine: !(await companionHostsNone()), companion: gives && await companionConfigured(), gives };
  if (!may.machine && !may.companion) return 'go';
  if (!(await (await import('../leader/primary-leader.js')).backupLeaderAllowed())) return 'go';
  for (let asked = false; ; asked = true) {
    const now = Date.now();
    const what = await unread(task, now, may);
    // The companion's journal may have named a machine just now, or that machine's its session.
    if (await knownElsewhere(task.id)) return await waitStep(task, Math.max(0, until - now));
    if (!what) return 'go';
    if (await waitedOut(task.id, now, what, gives)) return 'go-unread';
    if (!asked && may.companion) readCompanionSoon();
    if (!asked && may.machine) readJournalSoon(CLOUD_BOX_HOST_ALIAS, task.id, () => companionJournalRead(CLOUD_BOX_HOST_ALIAS));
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
export function _setCompanionUnreadSinceForTesting(since: number | null): void { unreadSince = since === null ? null : { since, from: since }; companionSince = null; told = false; recordSince.clear(); waitsNow.clear(); waitsOn.clear(); }
