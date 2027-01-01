/**
 * A start someone asked for while this Mac was away, run by this Mac once it takes the task in
 * (journal v2 kind `start-asked`). 2026-12-03: a session's task_create reached the cloud companion
 * while the Mac was away; the companion made the task and answered "start it with task_start once
 * your Mac answers". The caller never did, and the task sat not started for 80 minutes after the
 * Mac was back. The start a create asked for no longer depends on its caller reading and retrying.
 *
 * Who writes the record, only for a Mac that drains the kind (an older Mac never gets one, and its
 * caller keeps the old words):
 *   - the cloud companion, for a task it made while it leads: its create's start or a task_start of
 *     it, from a session (core/leader/start-kept.ts);
 *   - a host's own server, for a task its journal made whose start this host cannot run itself
 *     (another host, an engine, a field only the Mac takes: replica/away-starts.ts), through the
 *     daemon's `follower.op` task_start.
 *
 * Here:
 *   apply   the record is kept on disk (cache/asked-starts.json) before its ack, one per task (a later
 *           ask replaces an earlier one not run yet: the caller was told "with these start settings").
 *           Nothing starts inside the drain: a start takes seconds, and its host's link may be the one
 *           draining.
 *   run     after every drain, at boot, and each minute while one waits for its task (a create that
 *           comes through the companion's queue after the journal) or for its host's drain to finish
 *           (a session the host started itself may be behind it): a task closed, or already with a
 *           session (its asker or a person started it, its host started it) or a queued start, is
 *           dropped; otherwise task_start as its asker (the session, so its reply goes back to it), the
 *           call id from the record, so a run again after a restart meets the first try's start in the
 *           applied-ops ledger and never starts it twice.
 *           A start the companion kept waits for two journals more: the companion's own machine's, which
 *           may have started the task while the companion led (leader/start-here.ts) wherever the task would
 *           start now, and the one of the machine it would run on. Each is read once after the ask
 *           before anything starts here, so one task never gets a second session. TASK_WAIT_MS bounds it:
 *           past that the start runs, and the user's letter says which machine was not read.
 *   failed  the asker is told, as a start that fails online answers its caller; so is an ask older
 *           than MAX_ASK_AGE_MS (a record a rolled-back Mac left undrained, taken much later), and one
 *           whose task its writer did not make.
 *   trust   the record carries what the ask's caller was: `unproven` (its host could not prove the
 *           session, lib/caller-unproven.ts), so the Mac's start meets the same start-mode ceiling as
 *           online, and `callerHost` (the companion's: the host whose session asked).
 *   owed    a start the companion made on its own machine that got no answer before it went down, and that it
 *           did not make since (leader/starts-owed.ts): `owed`, of whatever task, one of this Mac's own too, and
 *           `person` when a person pressed it: then it starts as theirs, and its failure is a letter to them.
 *           `sent`: it went out there and nobody said what became of it. The companion may also have made it each time
 *           this Mac was away since. So none is ever made on a guess: it waits for the word of that machine, read since
 *           this Mac was last away, whose drain is not over while a start is under way on it (`more`,
 *           providers/leader-start-core.ts): LATE_START_MS from when it was asked, and ASK_MACHINE_MS from when this Mac
 *           began to ask, whichever ends later. Then the task says that it may have started. Past LATE_START_MS none is
 *           made, and where that machine has no session of it the task says that it never started. Its words stand on
 *           the task each time; they go into the task's session when that is another one's. The companion hears what
 *           became of each (settledStarts), and owes it until then. It may have given the words itself since: so its
 *           journal is read first, each time this Mac may have been away (companionUnread), a start is made under the
 *           session id the companion would make it under, and words for a session go under the id the companion would
 *           give them (startWordsId), which that session's machine is asked for before they are written there.
 *
 * Only a task the record's own writer made while away: its create was drained from that host's
 * journal (the ledger), or, for the companion, sent through its task queue (the create's
 * `companion|<op>|1` mark, task-outbox.ts): made-while-away.ts.
 */

import { log } from '../../logging/index.js';
import { askedStartArgs, askerHostLabel } from '../../lib/asked-start-args.js';
import { journalCallId } from '../../lib/op-call-id.js';
import type { Task } from '../types.js';
import type { JournalActorLike } from './journal-actor.js';
import { COMPANION_HANDOVER_HOST as COMPANION_HOST } from '../companion-journal-drain.js';
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js';
import {
  START_WAIT_MS, _resetJournalsReadForTesting, companionHostsNone, journalLeft, journalReadAt, keepsNoJournal, letterStartFailed, letterUnread, ranElsewhere, readJournalSoon,
} from './journals-read.js';
import { companionUnread, mayHoldUnread, startingKept } from './companion-start-wait.js';
import { CLOSED_ON_ITS_WAY_WHY, CLOSED_WHY, LATE_START_MS, LATE_WHY, UNKNOWN_WHY, hasWords, isLate, sayOnTask, startWordsId, type StartEnd, type WordsAt } from '../leader/start-late.js';
import { startSessionId } from '../../replica/start-core.js';
import { _resetAskedStartsStoreForTesting, askedStarts, bump, callOff, drop, keepAskedStart, loadAskedStarts, noneAsked, stillKept, type AskedStart } from './asked-starts-store.js';

export { askedStarts, keepAskedStart, type AskedStart } from './asked-starts-store.js';

/** The journal kind. */
export const START_ASKED_KIND = 'start-asked';
/** How long a kept start waits for its task to reach this Mac before its asker is told it never did. */
export const TASK_WAIT_MS = START_WAIT_MS;
/** A run again while one waits for its task. */
const RETRY_MS = 60_000;
/** The first run after boot (the stores have settled). */
const BOOT_RUN_MS = 30_000;
/** Tries of a start whose run threw (not a refusal) before its asker is told. */
const MAX_TRIES = 3;
/**
 * How long the companion's machine is asked about a start that is past its time before its task says that nobody can
 * tell. Our own number: its link is dialled and its journal read within a minute or two when it is up at all, and the
 * person has waited two hours already.
 */
export const ASK_MACHINE_MS = 10 * 60_000;
/**
 * The oldest ask still started, from when it was asked, once its task is here. Seven days: a long trip
 * with the Mac away is legitimate, and its asker still wants the work. The bound is for a record a
 * rolled-back Mac left undrained that a much later upgrade takes, whose asker has long moved on: it is
 * told instead, never started weeks late.
 */
export const MAX_ASK_AGE_MS = 7 * 24 * 60 * 60_000;
/** Passes of one run over the kept starts (a newer ask kept meanwhile runs in the next): never a spin. */
const MAX_PASSES = 5;

/** The other machine task_start would run this start on, null for this Mac, undefined when it cannot be told now. */
async function machineOf(s: AskedStart, task: Task): Promise<string | null | undefined> {
  try {
    const { resolveTaskLaunchReadOnly } = await import('../sessions/task-launch-plan.js');
    const text = (k: string): string | undefined => (typeof s.args[k] === 'string' && s.args[k] ? s.args[k] as string : undefined);
    const plan = await resolveTaskLaunchReadOnly(task, {
      taskIdPrefix: task.id, source: 'start-asked',
      ...(text('host') ? { host: text('host') } : {}), ...(text('cwd') ? { cwd: text('cwd') } : {}),
      ...(s.actor?.kind === 'session' ? { callerSid: s.actor.sid } : {}),
    }, { preview: true });
    return plan.host || null;
  } catch (err) {
    log.session.info('asked starts: where a kept start would run is not known; it waits', { taskId: s.taskId, error: err instanceof Error ? err.message : String(err) });
    return undefined;
  }
}

/** The journal of `host` was not read to where it says whether that machine started the task of `s`. */
async function journalUnread(host: string, s: AskedStart, task: Task): Promise<boolean> {
  if (keepsNoJournal(host)) return false;
  // The companion makes what it owes each time it leads: read since this Mac was last away.
  if (s.owed && host === CLOUD_BOX_HOST_ALIAS && await mayHoldUnread(task)) return true;
  // One the companion made itself went out at any time up to the record that brought it: read since then.
  return await journalLeft(host, s.taskId) || journalReadAt(host) < (s.owed ? s.keptAt : Math.min(s.askedAt, s.keptAt));
}

/**
 * The machines that may have started the task of a companion's kept start themselves and whose journal was not
 * read since it was asked: the companion's own, whatever machine the start is for (a start that named it, or a
 * project moved since, ran there), and the one it would run on now (undefined: not known, so it may be one).
 */
async function unreadMachines(s: AskedStart, task: Task): Promise<Array<string | undefined>> {
  const out: Array<string | undefined> = [];
  for (const host of new Set([...(await companionHostsNone() ? [] : [CLOUD_BOX_HOST_ALIAS]), await machineOf(s, task)])) {
    if (host === undefined || (host && await journalUnread(host, s, task))) out.push(host);
  }
  return out;
}

/** The task's session, or `queued`: a start of it waits. Null: neither. */
async function sessionOf(task: Task, s: AskedStart): Promise<{ sid: string; own: boolean } | 'queued' | null> {
  const ids = [task.session_id, task.exec_session_id, task.plan_session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x);
  if (!ids.length) {
    const { getSessionsForTask } = await import('../session-tracker.js');
    ids.push(...(await getSessionsForTask(task.id).catch(() => [])).map((r) => r.claudeSessionId));
  }
  if (ids.length) return { sid: ids[0]!, own: !!s.sid && ids.includes(s.sid) };
  return task.start_queue ? 'queued' : null;
}

/** Since when this Mac asks that machine about a start, by op id: anew after a sleep, in which nothing was asked. */
const asking = new Map<string, { from: number; last: number }>();
function askedFor(s: AskedStart): number {
  const now = Date.now();
  const have = asking.get(s.opId);
  const from = have && now - have.last < 3 * RETRY_MS ? have.from : now;
  asking.set(s.opId, { from, last: now });
  return now - from;
}

/** The task says what became of a start, and keeps its words; where it is not there any more, they are in the letter to its asker. */
async function sayOf(s: AskedStart, end: StartEnd, why: string): Promise<WordsAt> {
  const said = s.owed ? await sayOnTask(s.taskId, end, why, [s.args.message]) : null;
  return said ? { in: 'task', said } : { in: 'letter' };
}

/** What the asker does about a start that did not run: start the task itself (it exists), or make it again. */
const START_IT = (id: string) => `Fix the cause, then start it with task_start '{"id":"${id}"}'. Do not create another task.`;
const MAKE_IT = (id: string) => `Look for it first with task_get '{"id":"${id}"}' and task_list: it may still be on its way. Only if it is not there and the work is still wanted, create it again with task_create.`;

/** The asker hears that the start it was promised did not happen, why, and what to do. */
async function tellAsker(s: AskedStart, reason: string, next = START_IT(s.taskId), came: 'did not run' | 'may have run' = 'did not run'): Promise<void> {
  log.session.warn(`asked starts: a start asked while away ${came}`, { taskId: s.taskId, host: s.hostKey, opId: s.opId, reason });
  if (s.person) {
    await letterStartFailed(START_ASKED_KIND, s.opId, s.taskId, `the start you pressed ${came}: ${reason}`)
      .catch((err: unknown) => log.session.warn('asked starts: the letter of a start that did not run was not sent', { taskId: s.taskId, error: err instanceof Error ? err.message : String(err) }));
    return;
  }
  if (s.actor?.kind !== 'session') return;
  const [{ tellCallers }, { buildWalnutMessage }] = await Promise.all([
    import('../sessions/caller-notice.js'), import('../peers/walnut-message-tag.js'),
  ]);
  await tellCallers([{ callerSid: s.actor.sid, op: 'task_start', taskId: s.taskId, reason }], (items) => buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', note: 'automated Walnut status notice' },
    body: [
      `While your Mac was away you asked for this task to start, and were told your Mac would start it when it is back. It ${came === 'did not run' ? 'did not start' : 'may have started'}:`,
      ...items.map((u) => `- task ${u.taskId}: ${u.reason}`),
      next,
    ].join('\n'),
  }), 'a start asked while away');
}

/** Whether what the companion owes still has time to be asked about: LATE_START_MS from when it was asked, and ASK_MACHINE_MS from when this Mac began to ask. */
const stillAsking = (s: AskedStart): boolean => askedFor(s) < ASK_MACHINE_MS || Date.now() - s.askedAt < LATE_START_MS;

/** The task of `s` is closed: nothing is made. A session may have its words where it went out and its machine did not say what became of it. */
async function closedFirst(s: AskedStart, task: Task): Promise<WordsAt> {
  log.session.info('asked starts: the task was closed meanwhile; not started', { taskId: task.id, host: s.hostKey });
  const may = s.sent && !(await companionHostsNone()) && await journalUnread(CLOUD_BOX_HOST_ALIAS, s, task);
  return may ? sayOf(s, 'may have started', CLOSED_ON_ITS_WAY_WHY) : sayOf(s, 'never started', CLOSED_WHY);
}

/** One kept start: where its words are once it is over, 'wait' (its task or a machine's word is not here yet), or 'off': it is kept no more, and where its words are is known to who called it off. */
async function runOne(s: AskedStart): Promise<WordsAt | 'wait' | 'off'> {
  // Its host's drain runs, or left records on it: a session the host started for the task may be among
  // them. Waited for, not for ever: a host that never drains again does not hold the start.
  if (Date.now() - s.keptAt < TASK_WAIT_MS) {
    if (await journalLeft(s.hostKey, s.taskId)) return 'wait';
  }
  const { exactTask } = await import('./apply-fields.js');
  const task = await exactTask(s.taskId);
  // Its task not here yet: waited for however old the ask (the companion's create comes through its task
  // queue after the journal), so the asker is never told to make a second one too soon.
  if (!task) {
    if (Date.now() - s.keptAt < TASK_WAIT_MS) return 'wait';
    await tellAsker(s, `the task did not reach your Mac in the 30 minutes after its start did (its create may have been refused or lost), so nothing was started${wordsIn(s)}`, MAKE_IT(s.taskId));
    return { in: 'letter' };
  }
  if (s.owed && await companionUnread() && stillAsking(s)) { tellCompanionSoon(); return 'wait'; }
  // The companion's own has a shorter time, and is judged below, once it is known whether it ran there.
  // Asked too long ago (a record a rolled-back Mac left on its writer, taken by a later upgrade): told, never run late.
  const tooOld = !s.owed && Date.now() - s.askedAt > MAX_ASK_AGE_MS;
  const tooOldWhy = `it was asked more than ${Math.round(MAX_ASK_AGE_MS / 86_400_000)} days ago and reached your Mac only now, so it was not started this late`;
  const there = await sessionOf(task, s);
  if (there !== null && there !== 'queued') return inSession(s, task, there);
  if (task.phase === 'COMPLETE' || task.status === 'done') return closedFirst(s, task);
  if (there === 'queued') {
    if (s.owed && hasWords(s.args)) return 'wait';
    log.session.info('asked starts: a start of the task waits already; not started again', { taskId: task.id, host: s.hostKey });
    return { in: 'nothing said' };
  }
  if (tooOld) { await tellAsker(s, tooOldWhy, START_IT(task.id)); return { in: 'letter' }; }
  const { madeBy } = await import('./made-while-away.js');
  if (!s.owed && !madeBy(s.hostKey, task)) {
    await tellAsker(s, `it was not made while your Mac was away by the machine that asked for its start (${s.hostKey}), so your Mac did not start it`);
    return { in: 'letter' };
  }
  let unread: string[] = [];
  if (s.hostKey === COMPANION_HOST) {
    if ((s.owed || Date.now() - s.keptAt < TASK_WAIT_MS) && await ranElsewhere(s.taskId)) return 'wait';
    const machines = await unreadMachines(s, task);
    const inTime = machines.length > 0 && (s.owed ? stillAsking(s) : Date.now() - s.keptAt < TASK_WAIT_MS);
    unread = machines.filter((h): h is string => h !== undefined);
    if (inTime) { for (const h of unread) readJournalSoon(h, s.taskId, () => { void runAskedStarts(`no journal on ${h}`); }); return 'wait'; }
    // The journal read meanwhile may have brought the task its session.
    const now = await sessionOf((await exactTask(s.taskId)) ?? task, s);
    if (now !== null && now !== 'queued') return inSession(s, task, now);
    if (s.owed && machines.length) {
      const at = await sayOf(s, 'may have started', UNKNOWN_WHY);
      await tellAsker(s, 'it went out to the cloud companion\'s machine, which could not be read since. Nothing was started a second time', `Look at the task with task_get '{"id":"${task.id}"}' first: its session shows there once that machine is read.`, 'may have run');
      return at;
    }
    if (s.owed && isLate(s.askedAt)) {
      const at = await sayOf(s, 'never started', LATE_WHY);
      await tellAsker(s, LATE_WHY, START_IT(task.id));
      return at;
    }
  }
  return startNow(s, task, unread);
}

const wordsIn = (s: AskedStart): string => (s.owed && hasWords(s.args) ? `. Its words: "${String(s.args.message).trim()}"` : '');

/**
 * The task has a session. Its own start made it, or the one before this one of the same person's presses did: what the
 * companion owes goes into it with its words, as a start with words does of a task that runs. Any other kept start is over.
 */
async function inSession(s: AskedStart, task: Task, there: { sid: string; own: boolean }): Promise<WordsAt | 'wait' | 'off'> {
  if (!s.owed || there.own || !hasWords(s.args)) {
    log.session.info('asked starts: the task already started; not started again', { taskId: task.id, host: s.hostKey });
    return { in: 'session', sid: there.sid };
  }
  const words = { ...s, args: { message: s.args.message } };
  if (s.person) {
    const no = await overNow(s, task);
    if (no) return no;
    const at = await wordsInto(s);
    if (at) return at;
  }
  return startNow(words, task, []);
}

/** Read again last, before anything goes out: a drain that called this start off (start-dropped) or closed the task while the steps before it waited wins over the copy this run holds. Null: it goes on. */
async function overNow(s: AskedStart, task: Task): Promise<WordsAt | 'wait' | 'off' | null> {
  const { exactTask } = await import('./apply-fields.js');
  const now = await exactTask(s.taskId);
  // A row that is not here just now says nothing of the task: looked at again (runOne).
  if (!now) return 'wait';
  if (!(await stillKept(s))) {
    log.session.info('asked starts: the start was called off meanwhile; not started', { taskId: task.id, host: s.hostKey });
    return 'off';
  }
  return (now.phase === 'COMPLETE' || now.status === 'done') && !(now.session_id && s.owed) ? closedFirst(s, now) : null;
}

/**
 * What a person typed for the start of a task that has a session, running or stopped: their message to it, which a start
 * of a task that runs is not. Under one id, whoever gives it: its machine is asked for that id before the words are
 * written there (relay-fates.ts asOffered), for the companion may have given them. Null: that session is gone.
 */
async function wordsInto(s: AskedStart): Promise<WordsAt | null> {
  const { conversationToContinue, continueTaskConversation } = await import('../sessions/task-session-claim.js');
  const record = (await conversationToContinue(s.taskId))?.record;
  if (!record) return null;
  const sid = record.claudeSessionId, messageId = startWordsId(s.opId, sid);
  const [{ asOffered }, { personLetsGo }] = await Promise.all([import('../relay-fates.js'), import('../sessions/resume-pace.js')]);
  // Theirs waits for no room, as their own start of a task that stopped does not.
  await personLetsGo(sid);
  await asOffered(messageId, () => continueTaskConversation(record, { text: String(s.args.message).trim(), messageId, source: 'mobile', startSource: 'mobile' }));
  log.session.info('asked starts: the words of a start went into the session the task has', { taskId: s.taskId, sessionId: sid, opId: s.opId });
  return { in: 'session', sid };
}

/** The session id an owed start is made under; none where a session had it before (a start of it failed here): it is made under a new one. */
async function sidOf(s: AskedStart): Promise<string | undefined> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  return s.owed && s.sid && !(await getSessionByClaudeId(s.sid)) ? s.sid : undefined;
}

/** The start as its asker's own call, or its words into the session the task has. */
async function startNow(s: AskedStart, task: Task, unread: string[]): Promise<WordsAt | 'wait' | 'off'> {
  const { exactTask } = await import('./apply-fields.js');
  const [{ executeOp, outsideCallerScope }, { actorOptions }] = await Promise.all([import('../../ops/index.js'), import('./journal-actor.js')]);
  const opts = await actorOptions(s.hostKey, s.person ? { kind: 'device', deviceId: '' } : s.actor);
  // A companion's record: the asking session's own host as its label, as its gateway named it (else as
  // this Mac knows the session). Its origin stays the companion's (host:companion): a name a record
  // carries never makes the start a call from this Mac itself (`__local__`, askerHostLabel).
  if (s.actor?.kind === 'session' && s.hostKey === COMPANION_HOST) {
    let host = askerHostLabel(s.callerHost);
    if (!host) {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const rec = await getSessionByClaudeId(s.actor.sid).catch(() => null);
      host = askerHostLabel(rec?.host);
    }
    if (host) opts.callerHost = host;
  }
  // One call id per ask: a run again (a restart before the drop below) meets the first start.
  const callId = journalCallId(`asked-start:${s.hostKey}`, s.opId, s.rev);
  // An unproven caller online reads as an outside caller for the start-mode ceiling: the same here.
  // Outside any caller scope the drain ran in (a person's would drop the sid and the mark, an agent's
  // would replace the sid): the record names who asks.
  const sid = await sidOf(s), no = await overNow(s, task);
  if (no) return no;
  // What this Mac's own start of the task would wait for was read above, or waited out.
  const r = await startingKept(task.id, () => outsideCallerScope(() => executeOp('task_start', { ...s.args, id: task.id }, { ...opts, callId, ...(s.unproven ? { callerUnproven: true } : {}) })), sid);
  // A start still coming up (start_unconfirmed) goes on by itself; one that met a session (its asker
  // started it a moment ago) is that start: neither is a failure to tell.
  if (r.ok || r.code === 'start_unconfirmed' || r.code === 'session_exists') {
    log.session.info('asked starts: a start asked while away ran', { taskId: task.id, host: s.hostKey, opId: s.opId, ...(unread.length ? { unread } : {}), ...(r.ok ? {} : { code: r.code }) });
    if (unread.length && (r.ok || r.code !== 'session_exists')) {
      await letterUnread(START_ASKED_KIND, s.opId, task.id, unread).catch((err: unknown) => log.session.warn('asked starts: the letter of a start that ran before a machine was read was not sent', { taskId: task.id, unread, error: err instanceof Error ? err.message : String(err) }));
    }
    const at = await sessionOf((await exactTask(s.taskId)) ?? task, s);
    // Refused for the session it met, its words went nowhere yet; nobody can tell of an unconfirmed one: they stay on the task.
    if (!r.ok && s.owed && hasWords(s.args)) return (r.code === 'session_exists' && s.person && await wordsInto(s)) || sayOf(s, 'may have started', r.code === 'session_exists' ? 'the task got a session in the same moment' : 'its session did not confirm that it began');
    return { in: 'session', sid: at && at !== 'queued' ? at.sid : '' };
  }
  const why = `the start failed: ${r.message ?? 'no reason given'}`;
  const at = await sayOf(s, 'never started', why);
  await tellAsker(s, why);
  return at;
}

let running: Promise<void> | null = null;
let again = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** Run again in a minute (one timer at a time): every path that leaves kept starts unrun arms it. */
function armRetry(): void {
  if (retryTimer || askedStarts().length === 0) return;
  retryTimer = setTimeout(() => { retryTimer = null; void runAskedStarts('retry'); }, RETRY_MS);
  retryTimer.unref?.();
}

/** The companion still owes it until it hears what became of it: with the next read of its journal, which is now. */
let tellTimer: ReturnType<typeof setTimeout> | null = null;
function tellCompanionSoon(): void {
  tellTimer ??= setTimeout(() => { tellTimer = null; void import('../companion-journal-drain.js').then((m) => m.drainCompanionJournalNow()).catch(() => undefined); }, 500);
  tellTimer.unref?.();
}

/** Run every kept start once (single-flight: a call while one runs runs once more after it). Never rejects. */
export function runAskedStarts(why: string): Promise<void> {
  if (running) { again = true; return running; }
  // Nothing kept (every drain but a few): no work at all, so a drain's own follow-ups are not delayed.
  if (noneAsked()) return Promise.resolve();
  running = (async () => {
    await loadAskedStarts();
    let passes = 0;
    do {
      // A bad file (one that keeps a replaced ask coming back) never spins: the rest waits for the retry.
      if (++passes > MAX_PASSES) { log.session.warn('asked starts: a run took its passes; the rest runs on its retry', { why, passes: MAX_PASSES }); again = false; armRetry(); return; }
      again = false;
      const { role } = await import('../server-role.js');
      const { homeWritesStopped } = await import('../../lib/leader-clocks.js');
      // Not this server's to run now (a replica, a leader switch's stop): kept, and asked again later.
      if (role() !== 'leader' || homeWritesStopped()) { armRetry(); return; }
      let waiting = false;
      /** Tasks one of whose starts waits: those asked after it wait too, so their words go in after its own. */
      const held = new Set<string>();
      for (const s of askedStarts()) {
        if (held.has(s.taskId)) continue;
        try {
          const at = await runOne(s);
          if (at === 'wait') { waiting = true; held.add(s.taskId); continue; }
          asking.delete(s.opId);
          if (at === 'off') { again = true; continue; }
          // A later ask of the task, kept while this one ran: it runs next (and finds the task started).
          if (!(await drop(s, at))) again = true;
          else if (s.owed) tellCompanionSoon();
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          log.session.warn('asked starts: a run threw; tried again later', { taskId: s.taskId, host: s.hostKey, why, error });
          const tries = await bump(s).catch(() => MAX_TRIES);
          if (tries >= MAX_TRIES) {
            const at = await sayOf(s, 'never started', `the start could not run: ${error}`);
            await tellAsker(s, `the start could not run: ${error}${at.in === 'letter' ? wordsIn(s) : ''}`).catch(() => undefined);
            if (!(await drop(s, at).catch(() => true))) again = true;
          } else if (tries === 0) again = true;
          else { waiting = true; held.add(s.taskId); }
        }
      }
      if (waiting) armRetry();
    } while (again);
  })().catch((err) => {
    log.session.warn('asked starts: the run failed', { why, error: err instanceof Error ? err.message : String(err) });
    armRetry();
  }).finally(() => {
    running = null;
    // A call that came after the loop's last check: run again now, never left without a run.
    if (again) { again = false; void runAskedStarts(`${why}+again`); }
  });
  return running;
}

/** Server boot (the leader): what a drain kept before a restart runs once the stores have settled. */
export function startAskedStarts(): void {
  // The file is read first (nothing is in memory yet at boot): a start kept before the restart runs.
  void loadAskedStarts().catch(() => null).then((kept) => {
    // Not read just now: looked at again all the same.
    if (kept && kept.length === 0) return;
    const t = setTimeout(() => { void runAskedStarts('boot'); }, BOOT_RUN_MS);
    t.unref?.();
  });
}

/** Apply one `start-asked` record (apply-v2.ts): kept, never run inside the drain. */
export async function applyStartAsked(
  ctx: { hostKey: string; at: number; remap: Map<string, string>; result: { replayed: number; skipped: number } },
  record: { seq: number; opId?: string; rev?: number; taskId?: unknown; args?: unknown; actor?: JournalActorLike; unproven?: unknown; callerHost?: unknown; owed?: unknown; person?: unknown; sent?: unknown },
): Promise<void> {
  const { RefusedWrite } = await import('./patch-check.js');
  const { resolveTaskId } = await import('./apply-fields.js');
  const minted = typeof record.taskId === 'string' ? record.taskId : '';
  if (!minted) throw new RefusedWrite('a start asked while away names no task');
  const taskId = resolveTaskId(ctx.hostKey, minted, ctx.remap);
  const opId = record.opId ?? `seq-${record.seq}`;
  const replaced = await keepAskedStart({
    taskId, hostKey: ctx.hostKey, opId, rev: record.rev ?? 1,
    args: askedStartArgs(record.args), ...(record.actor ? { actor: record.actor } : {}), askedAt: ctx.at,
    ...(record.unproven === true ? { unproven: true as const } : {}),
    // Only the companion names the host of a session; a host's own record is its host's.
    ...(ctx.hostKey === COMPANION_HOST && askerHostLabel(record.callerHost) ? { callerHost: askerHostLabel(record.callerHost) } : {}),
    // The companion's alone too: what it owes, and that a person pressed it.
    ...(ctx.hostKey === COMPANION_HOST && record.owed === true ? { owed: true as const, mintedId: minted, sid: startSessionId(opId, minted), ...(record.person === true ? { person: true as const } : {}), ...(record.sent === true ? { sent: true as const } : {}) } : {}),
  });
  ctx.result.replayed++;
  log.session.info('offline handover: a start asked while away is kept; it runs after the drain', { host: ctx.hostKey, taskId, seq: record.seq, opId: record.opId, ...(replaced ? { replaced } : {}) });
}

/**
 * Apply one `start-dropped` record (apply-v2.ts): the companion closed the task before this Mac took the
 * start it kept, so the kept start of that task from the same writer, if any, is dropped and never runs
 * (leader/start-kept.ts dropKeptStartForMac). One kept by another writer, or one not kept yet, is left. With `ops`, those
 * starts alone: the companion made them since, or their words are on the task there (callOffHanded).
 */
export async function applyStartDropped(
  ctx: { hostKey: string; offset?: number; remap: Map<string, string>; result: { replayed: number; skipped: number } },
  record: { seq: number; opId?: string; taskId?: unknown; closedAt?: unknown; ops?: unknown },
): Promise<void> {
  const { RefusedWrite } = await import('./patch-check.js');
  const { resolveTaskId } = await import('./apply-fields.js');
  const minted = typeof record.taskId === 'string' ? record.taskId : '';
  if (!minted) throw new RefusedWrite('a start called off while away names no task');
  const taskId = resolveTaskId(ctx.hostKey, minted, ctx.remap);
  // The close's time on this Mac's clock: a start asked after it (a reopen, a new ask) is not called off.
  const cutoff = typeof record.closedAt === 'number' && Number.isFinite(record.closedAt) ? record.closedAt + (ctx.offset ?? 0) : Infinity;
  const ops = Array.isArray(record.ops) ? record.ops.filter((x): x is string => typeof x === 'string') : undefined;
  const dropped = await callOff({ taskId, hostKey: ctx.hostKey, cutoff, ...(ops ? { ops } : {}) });
  if (dropped) ctx.result.replayed++; else ctx.result.skipped++;
  log.session.info('offline handover: a start kept while away is called off, its task was closed there', { host: ctx.hostKey, taskId, seq: record.seq, opId: record.opId, dropped });
}

/** Tests only. */
export function _resetAskedStartsForTesting(): void {
  _resetAskedStartsStoreForTesting();
  asking.clear();
  if (tellTimer) clearTimeout(tellTimer);
  tellTimer = null;
  again = false;
  _resetJournalsReadForTesting();
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}
