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
 *
 * Only a task the record's own writer made while away: its create was drained from that host's
 * journal (the ledger), or, for the companion, sent through its task queue (the create's
 * `companion|<op>|1` mark, task-outbox.ts): made-while-away.ts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { writeJsonFile } from '../../utils/fs.js';
import { askedStartArgs, askerHostLabel } from '../../lib/asked-start-args.js';
import { journalCallId } from '../../lib/op-call-id.js';
import type { Task } from '../types.js';
import type { JournalActorLike } from './journal-actor.js';
import { COMPANION_HANDOVER_HOST as COMPANION_HOST } from '../companion-journal-drain.js';
import { CLOUD_BOX_HOST_ALIAS, cloudBoxRefusal } from '../hosts/cloud-box-host.js';
import { companionConfigured } from './companion-read.js';

/** The journal kind. */
export const START_ASKED_KIND = 'start-asked';
/** How long a kept start waits for its task to reach this Mac before its asker is told it never did. */
export const TASK_WAIT_MS = 30 * 60_000;
/** A run again while one waits for its task. */
const RETRY_MS = 60_000;
/** The first run after boot (the stores have settled). */
const BOOT_RUN_MS = 30_000;
/** Tries of a start whose run threw (not a refusal) before its asker is told. */
const MAX_TRIES = 3;
/**
 * The oldest ask still started, from when it was asked, once its task is here. Seven days: a long trip
 * with the Mac away is legitimate, and its asker still wants the work. The bound is for a record a
 * rolled-back Mac left undrained that a much later upgrade takes, whose asker has long moved on: it is
 * told instead, never started weeks late.
 */
export const MAX_ASK_AGE_MS = 7 * 24 * 60 * 60_000;
/** Passes of one run over the kept starts (a newer ask kept meanwhile runs in the next): never a spin. */
const MAX_PASSES = 5;

export interface AskedStart {
  taskId: string;
  /** The journal it came from (a host key, or `companion`). */
  hostKey: string;
  opId: string;
  rev: number;
  /** task_start's arguments, without `id`. */
  args: Record<string, unknown>;
  actor?: JournalActorLike;
  /** Its host could not prove the asking session (lib/caller-unproven.ts): started as an outside caller. */
  unproven?: true;
  /** The host the asking session runs on, as the companion's gateway named it (a host's own record is its host). */
  callerHost?: string;
  /** When it was asked (this Mac's clock), and kept here. */
  askedAt: number;
  keptAt: number;
  tries?: number;
}

const fileOf = (): string => path.join(WALNUT_HOME, 'cache', 'asked-starts.json');

let cache: Map<string, AskedStart> | null = null;
/** Every read-change-write of the file runs one at a time. */
let chain: Promise<unknown> = Promise.resolve();

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

let loading: Promise<Map<string, AskedStart>> | null = null;

/** The kept starts, read once from the file (off the event loop) and then kept in memory. */
function load(): Promise<Map<string, AskedStart>> {
  if (cache) return Promise.resolve(cache);
  loading ??= (async () => {
    const map = new Map<string, AskedStart>();
    try {
      const raw = JSON.parse(await fs.promises.readFile(fileOf(), 'utf8')) as { starts?: Record<string, AskedStart> };
      // Keyed by the start's own task id, as drop and bump look it up (never the file's key).
      for (const s of Object.values(raw?.starts ?? {})) if (s && typeof s.taskId === 'string' && s.taskId) map.set(s.taskId, s);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') log.session.warn('asked starts: the file could not be read; starting with none', { error: err instanceof Error ? err.message : String(err) });
    }
    cache ??= map;
    loading = null;
    return cache;
  })();
  return loading;
}

async function save(map: Map<string, AskedStart>): Promise<void> {
  await fs.promises.mkdir(path.dirname(fileOf()), { recursive: true });
  await writeJsonFile(fileOf(), { v: 1, starts: Object.fromEntries(map) }, { mode: 0o600, durable: true });
}

/** The starts kept here, waiting to run. */
export function askedStarts(): AskedStart[] {
  return cache ? [...cache.values()] : [];
}

/**
 * Keep one asked start (the drain's apply, before its ack). True when it replaced an earlier one of
 * the same task (a later ask's settings win: each caller was told its own would be used). Throws when
 * the file cannot be written: the drain retries the record, so it is never acked and lost.
 */
export function keepAskedStart(s: Omit<AskedStart, 'keptAt'>): Promise<boolean> {
  return locked(async () => {
    const map = await load();
    const replaced = map.has(s.taskId);
    const next = new Map(map);
    next.set(s.taskId, { ...s, args: askedStartArgs(s.args), keptAt: map.get(s.taskId)?.keptAt ?? Date.now() });
    await save(next);
    cache = next;
    return replaced;
  });
}

/**
 * Hosts whose last drain left records on them (offline-handover.ts): their starts wait for the rest.
 * `null`: any record may be left. A set: only records of these tasks are left, each waiting for
 * what is not here yet, so only those tasks' starts wait (a close's wait can last many minutes, and
 * held every start asked of its host while it did).
 */
const drainsLeftRecords = new Map<string, ReadonlySet<string> | null>();
/** When a drain of each journal last ended (this Mac's clock): with drainsLeftRecords, what of it is known here. In memory: after a restart it is read again. */
const drainEndedAt = new Map<string, number>();
/** Machines whose link keeps no journal, or that no link reaches at all: none of theirs is waited for. */
const noJournal = new Set<string>();

/**
 * A drain ended (offline-handover.ts): `pending`, records are still on the host. `names`: every name
 * its journal goes by (the link's host key, its aliases, ledger.ts journalNamesOf), so a start whose
 * record another name drained waits for it too, and a later drain under any name clears it.
 * `onlyCloses`: the tasks whose waiting records are all that is left (HandoverResult.waitsOnCloses).
 */
export function noteDrainEnded(names: readonly string[], pending: boolean, onlyCloses?: readonly string[]): void {
  const left = onlyCloses ? new Set(onlyCloses) : null;
  for (const n of names) {
    if (pending) drainsLeftRecords.set(n, left); else drainsLeftRecords.delete(n);
    drainEndedAt.set(n, Date.now());
    noJournal.delete(n);
  }
}

/**
 * A machine ran the task itself: its session's record was read and waits for the task there. Named by the
 * record, never by where the task would start now, which a changed setting may have moved since. The
 * record names the task by the id the companion minted.
 */
async function ranElsewhere(taskId: string): Promise<boolean> {
  const { resolveTaskId } = await import('./apply-fields.js');
  for (const left of drainsLeftRecords.values()) {
    for (const id of left ?? []) if (id === taskId || resolveTaskId(COMPANION_HOST, id) === taskId) return true;
  }
  return false;
}

/** The journal `host` runs a drain now, or its last one left a record that may be of this start's task. */
async function journalLeft(host: string, taskId: string): Promise<boolean> {
  const { handoverRunningFor } = await import('../offline-handover.js');
  const left = drainsLeftRecords.get(host);
  return (left !== undefined && (left === null || left.has(taskId))) || handoverRunningFor(host);
}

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

/** The companion's own machine started no session of this Walnut: no companion is set up, or it said that it hosts none. */
const companionHostsNone = async (): Promise<boolean> => cloudBoxRefusal() !== null || !(await companionConfigured());

/** The journal of `host` was not read to where it says whether that machine started the task of `s`. */
async function journalUnread(host: string, s: AskedStart): Promise<boolean> {
  if (noJournal.has(host)) return false;
  return await journalLeft(host, s.taskId) || (drainEndedAt.get(host) ?? 0) < Math.min(s.askedAt, s.keptAt);
}

/**
 * The machines that may have started the task of a companion's kept start themselves and whose journal was not
 * read since it was asked: the companion's own, whatever machine the start is for (a start that named it, or a
 * project moved since, ran there), and the one it would run on now (undefined: not known, so it may be one).
 */
async function unreadMachines(s: AskedStart, task: Task): Promise<Array<string | undefined>> {
  const out: Array<string | undefined> = [];
  for (const host of new Set([...(await companionHostsNone() ? [] : [CLOUD_BOX_HOST_ALIAS]), await machineOf(s, task)])) {
    if (host === undefined || (host && await journalUnread(host, s))) out.push(host);
  }
  return out;
}

/** Read `host`'s journal now (its link is dialled if it is down). Not awaited: a dial can take long, and the drain it brings runs the kept starts again (offline-handover.ts). */
function readJournalSoon(host: string, taskId: string): void {
  const none = (): void => { noJournal.add(host); void runAskedStarts(`no journal on ${host}`); };
  void (async () => {
    const { link } = await import('../hosts/link.js');
    const conn = await link(host);
    if (conn.hasCapability('offline-host-v1')) conn.drainJournalSoon();
    else none();
  })().catch(async (err: unknown) => {
    const noHost = err instanceof Error && (err.name === 'UnknownHostError' || err.name === 'DoorOnlyHostError');
    // The companion's machine becomes a host here some time after a boot: no host yet is no "none" while a companion is set up.
    const later = host === CLOUD_BOX_HOST_ALIAS && !(await companionHostsNone());
    if (noHost && !later) none();
    else log.session.info('asked starts: a machine that may have started the task does not answer yet', { taskId, host, error: err instanceof Error ? err.message : String(err) });
  });
}

/** The user hears that a start ran though a machine that may have started the task was never read: once, in a letter of its own. */
async function letterUnread(s: AskedStart, taskId: string, hosts: readonly string[]): Promise<void> {
  const [{ ConflictLog }, { closeDrainLog, openDrainLog, sendConflictLetter }] = await Promise.all([import('./conflict-log.js'), import('./letter.js')]);
  const conflicts = new ConflictLog(COMPANION_HOST, WALNUT_HOME);
  openDrainLog(conflicts.drainId);
  try {
    conflicts.addDurable([{ kind: 'started-unread', seq: 0, opId: s.opId, recordKind: START_ASKED_KIND, taskId, field: hosts.join(', ') }]);
    await sendConflictLetter(conflicts);
  } finally {
    closeDrainLog(conflicts.drainId);
  }
}

/** The kept ask is still `s` (no later ask of its task replaced it meanwhile). */
const sameAsk = (a: AskedStart | undefined, s: AskedStart): boolean => !!a && a.opId === s.opId && a.rev === s.rev && a.hostKey === s.hostKey;

/** Drop `s` once it ran; false when a later ask of its task replaced it meanwhile (that one runs next). */
function drop(s: AskedStart): Promise<boolean> {
  const taskId = s.taskId;
  return locked(async () => {
    const map = await load();
    if (!sameAsk(map.get(taskId), s)) return false;
    const next = new Map(map);
    next.delete(taskId);
    await save(next);
    cache = next;
    return true;
  });
}

/** Count a try of `s` that threw; 0 when a later ask replaced it (that one starts fresh). */
function bump(ran: AskedStart): Promise<number> {
  const taskId = ran.taskId;
  return locked(async () => {
    const map = await load();
    const s = map.get(taskId);
    if (!s || !sameAsk(s, ran)) return 0;
    const next = new Map(map);
    const tries = (s.tries ?? 0) + 1;
    next.set(taskId, { ...s, tries });
    await save(next);
    cache = next;
    return tries;
  });
}

/** True when the task has a session, a session record, or a queued start: started once already. */
async function alreadyStarted(task: Task): Promise<boolean> {
  if (task.session_id || task.exec_session_id || task.plan_session_id || (task.session_ids ?? []).length > 0 || task.start_queue) return true;
  const { getSessionsForTask } = await import('../session-tracker.js');
  return (await getSessionsForTask(task.id).catch(() => [])).length > 0;
}

/** What the asker does about a start that did not run: start the task itself (it exists), or make it again. */
const START_IT = (id: string) => `Fix the cause, then start it with task_start '{"id":"${id}"}'. Do not create another task.`;
const MAKE_IT = (id: string) => `Look for it first with task_get '{"id":"${id}"}' and task_list: it may still be on its way. Only if it is not there and the work is still wanted, create it again with task_create.`;

/** The asker hears that the start it was promised did not happen, why, and what to do. */
async function tellAsker(s: AskedStart, reason: string, next = START_IT(s.taskId)): Promise<void> {
  log.session.warn('asked starts: a start asked while away did not run', { taskId: s.taskId, host: s.hostKey, opId: s.opId, reason });
  if (s.actor?.kind !== 'session') return;
  const [{ tellCallers }, { buildWalnutMessage }] = await Promise.all([
    import('../sessions/caller-notice.js'), import('../peers/walnut-message-tag.js'),
  ]);
  await tellCallers([{ callerSid: s.actor.sid, op: 'task_start', taskId: s.taskId, reason }], (items) => buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', note: 'automated Walnut status notice' },
    body: [
      'While your Mac was away you asked for this task to start, and were told your Mac would start it when it is back. It did not start:',
      ...items.map((u) => `- task ${u.taskId}: ${u.reason}`),
      next,
    ].join('\n'),
  }), 'a start asked while away');
}

/** One kept start: 'done' (ran, refused, or nothing to do) or 'wait' (its task is not here yet). */
async function runOne(s: AskedStart): Promise<'done' | 'wait'> {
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
    await tellAsker(s, 'the task did not reach your Mac in the 30 minutes after its start did (its create may have been refused or lost), so nothing was started', MAKE_IT(s.taskId));
    return 'done';
  }
  // Asked too long ago (a record a rolled-back Mac left on its writer, taken by a later upgrade): told, never run late.
  const tooOld = Date.now() - s.askedAt > MAX_ASK_AGE_MS;
  const tooOldWhy = `it was asked more than ${Math.round(MAX_ASK_AGE_MS / 86_400_000)} days ago and reached your Mac only now, so it was not started this late`;
  if (task.phase === 'COMPLETE' || task.status === 'done') {
    log.session.info('asked starts: the task was closed meanwhile; not started', { taskId: task.id, host: s.hostKey });
    return 'done';
  }
  if (await alreadyStarted(task)) {
    log.session.info('asked starts: the task already started; not started again', { taskId: task.id, host: s.hostKey });
    return 'done';
  }
  if (tooOld) { await tellAsker(s, tooOldWhy, START_IT(task.id)); return 'done'; }
  const { madeBy } = await import('./made-while-away.js');
  if (!madeBy(s.hostKey, task)) {
    await tellAsker(s, `it was not made while your Mac was away by the machine that asked for its start (${s.hostKey}), so your Mac did not start it`);
    return 'done';
  }
  let unread: string[] = [];
  if (s.hostKey === COMPANION_HOST) {
    const inTime = Date.now() - s.keptAt < TASK_WAIT_MS;
    if (inTime && await ranElsewhere(s.taskId)) return 'wait';
    const machines = await unreadMachines(s, task);
    unread = machines.filter((h): h is string => h !== undefined);
    if (inTime && machines.length) { for (const h of unread) readJournalSoon(h, s.taskId); return 'wait'; }
  }
  // The journal read meanwhile may have brought the task its session.
  if (await alreadyStarted((await exactTask(s.taskId)) ?? task)) {
    log.session.info('asked starts: the task already started; not started again', { taskId: task.id, host: s.hostKey });
    return 'done';
  }
  const [{ executeOp, outsideCallerScope }, { actorOptions }] = await Promise.all([import('../../ops/index.js'), import('./journal-actor.js')]);
  const opts = await actorOptions(s.hostKey, s.actor);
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
  // Read again last: a drain that called this start off (start-dropped) or closed the task while the steps
  // above waited wins over the copy this run holds.
  const still = (await load()).get(s.taskId);
  const now = await exactTask(s.taskId);
  if (!still || still.opId !== s.opId || still.rev !== s.rev || !now || now.phase === 'COMPLETE' || now.status === 'done') {
    log.session.info('asked starts: the start was called off or its task closed meanwhile; not started', { taskId: task.id, host: s.hostKey });
    return 'done';
  }
  const r = await outsideCallerScope(() => executeOp('task_start', { ...s.args, id: task.id }, { ...opts, callId, ...(s.unproven ? { callerUnproven: true } : {}) }));
  // A start still coming up (start_unconfirmed) goes on by itself; one that met a session (its asker
  // started it a moment ago) is that start: neither is a failure to tell.
  if (r.ok || r.code === 'start_unconfirmed' || r.code === 'session_exists') {
    log.session.info('asked starts: a start asked while away ran', { taskId: task.id, host: s.hostKey, opId: s.opId, ...(unread.length ? { unread } : {}), ...(r.ok ? {} : { code: r.code }) });
    if (unread.length && (r.ok || r.code !== 'session_exists')) {
      await letterUnread(s, task.id, unread).catch((err: unknown) => log.session.warn('asked starts: the letter of a start that ran before a machine was read was not sent', { taskId: task.id, unread, error: err instanceof Error ? err.message : String(err) }));
    }
    return 'done';
  }
  await tellAsker(s, `the start failed: ${r.message ?? 'no reason given'}`);
  return 'done';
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

/** Run every kept start once (single-flight: a call while one runs runs once more after it). Never rejects. */
export function runAskedStarts(why: string): Promise<void> {
  if (running) { again = true; return running; }
  // Nothing kept (every drain but a few): no work at all, so a drain's own follow-ups are not delayed.
  if (cache && cache.size === 0) return Promise.resolve();
  running = (async () => {
    await load();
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
      for (const s of askedStarts()) {
        try {
          if ((await runOne(s)) === 'wait') { waiting = true; continue; }
          // A later ask of the task, kept while this one ran: it runs next (and finds the task started).
          if (!(await drop(s))) again = true;
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          log.session.warn('asked starts: a run threw; tried again later', { taskId: s.taskId, host: s.hostKey, why, error });
          const tries = await bump(s).catch(() => MAX_TRIES);
          if (tries >= MAX_TRIES) {
            await tellAsker(s, `the start could not run: ${error}`).catch(() => undefined);
            if (!(await drop(s).catch(() => true))) again = true;
          } else if (tries === 0) again = true;
          else waiting = true;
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
  void load().then((kept) => {
    if (kept.size === 0) return;
    const t = setTimeout(() => { void runAskedStarts('boot'); }, BOOT_RUN_MS);
    t.unref?.();
  });
}

/** Apply one `start-asked` record (apply-v2.ts): kept, never run inside the drain. */
export async function applyStartAsked(
  ctx: { hostKey: string; at: number; remap: Map<string, string>; result: { replayed: number; skipped: number } },
  record: { seq: number; opId?: string; rev?: number; taskId?: unknown; args?: unknown; actor?: JournalActorLike; unproven?: unknown; callerHost?: unknown },
): Promise<void> {
  const { RefusedWrite } = await import('./patch-check.js');
  const { resolveTaskId } = await import('./apply-fields.js');
  const minted = typeof record.taskId === 'string' ? record.taskId : '';
  if (!minted) throw new RefusedWrite('a start asked while away names no task');
  const taskId = resolveTaskId(ctx.hostKey, minted, ctx.remap);
  const replaced = await keepAskedStart({
    taskId, hostKey: ctx.hostKey, opId: record.opId ?? `seq-${record.seq}`, rev: record.rev ?? 1,
    args: askedStartArgs(record.args), ...(record.actor ? { actor: record.actor } : {}), askedAt: ctx.at,
    ...(record.unproven === true ? { unproven: true as const } : {}),
    // Only the companion names the host of a session; a host's own record is its host's.
    ...(ctx.hostKey === COMPANION_HOST && askerHostLabel(record.callerHost) ? { callerHost: askerHostLabel(record.callerHost) } : {}),
  });
  ctx.result.replayed++;
  log.session.info('offline handover: a start asked while away is kept; it runs after the drain', { host: ctx.hostKey, taskId, seq: record.seq, opId: record.opId, ...(replaced ? { replaced } : {}) });
}

/**
 * Apply one `start-dropped` record (apply-v2.ts): the companion closed the task before this Mac took the
 * start it kept, so the kept start of that task from the same writer, if any, is dropped and never runs
 * (leader/start-kept.ts dropKeptStartForMac). One kept by another writer, or one not kept yet, is left.
 */
export async function applyStartDropped(
  ctx: { hostKey: string; offset?: number; remap: Map<string, string>; result: { replayed: number; skipped: number } },
  record: { seq: number; opId?: string; taskId?: unknown; closedAt?: unknown },
): Promise<void> {
  const { RefusedWrite } = await import('./patch-check.js');
  const { resolveTaskId } = await import('./apply-fields.js');
  const minted = typeof record.taskId === 'string' ? record.taskId : '';
  if (!minted) throw new RefusedWrite('a start called off while away names no task');
  const taskId = resolveTaskId(ctx.hostKey, minted, ctx.remap);
  // The close's time on this Mac's clock: a start asked after it (a reopen, a new ask) is not called off.
  const cutoff = typeof record.closedAt === 'number' && Number.isFinite(record.closedAt) ? record.closedAt + (ctx.offset ?? 0) : Infinity;
  const dropped = await locked(async () => {
    const map = await load();
    const kept = map.get(taskId);
    if (kept?.hostKey !== ctx.hostKey || kept.askedAt > cutoff) return false;
    const next = new Map(map);
    next.delete(taskId);
    await save(next);
    cache = next;
    return true;
  });
  if (dropped) ctx.result.replayed++; else ctx.result.skipped++;
  log.session.info('offline handover: a start kept while away is called off, its task was closed there', { host: ctx.hostKey, taskId, seq: record.seq, opId: record.opId, dropped });
}

/** Tests only. */
export function _resetAskedStartsForTesting(): void {
  cache = null;
  loading = null;
  chain = Promise.resolve();
  again = false;
  drainsLeftRecords.clear();
  drainEndedAt.clear();
  noJournal.clear();
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}
