/**
 * Routines shared core — the ONE implementation of routine list/detail/CRUD/
 * toggle/run-now/actions/status/executors, used by the internal web router
 * (src/web/routes/cron.ts), the /api/v1 mobile router (routines-v1.ts), and
 * the daemon control relay's `server.routines.*` actions (cloud companion).
 *
 * Single-writer rule: the PRIMARY's cron engine owns cron-jobs.json. A cloud
 * REPLICA never mutates its local copy — every v1 call relays to the primary
 * (see the dual-engine blind-write cron storm this rule exists to prevent), and
 * its console's calls here read the routines copy and run every write on the
 * Mac (stage 4d, companion-routines.ts).
 *
 * Error contract: throws SessionControlError with an HTTP-ish statusCode so
 * both the frozen v1 error shape and the relay errorKind map cleanly.
 */

import { SessionControlError } from '../sessions/session-controls.js';
import { log } from '../../logging/index.js';
import { MIN_EVERY_MS } from '../../providers/trigger-check-core.js';
import type { CronService } from '../cron/index.js';
import type { CronJob, CronJobPatch, TriggerCheck } from '../cron/types.js';
import { missedRuns } from '../cron/run-log.js';
import { requireTriggerDaemon } from './trigger-daemon.js';
import { assertCheckHostAllowed, assertCheckLeavesScreenAlone, checkCallerOrigin, checkCommandChanged } from './check-host-policy.js';
import { exemptTemplateRun } from './trigger-templates.js';
import { REMOTE_HTTP_ORIGIN } from '../../lib/caller-origin.js';
import { isCompanion, isFollower, isHostReplicaProgram } from '../server-role.js';
import { NeedsLeaderError } from '../replication/needs-leader.js';
import { CronJobChangedError } from '../cron/job-revision.js';
import { asLocalIfOwnRow } from '../hosts/this-machine-row.js';

/** Resolve the live cron service or throw a 503 (server still booting). */
async function requireCronService(): Promise<CronService> {
  const { getCronService } = await import('../../web/routes/cron.js');
  const service = getCronService();
  if (!service) throw new SessionControlError('Routines engine is not running', 503);
  return service;
}

/** Map the engine's message-based errors onto HTTP-ish codes. */
function mapCronError(err: unknown): never {
  if (err instanceof SessionControlError) throw err;
  if (err instanceof CronJobChangedError) throw new SessionControlError(err.message, err.statusCode);
  const msg = err instanceof Error ? err.message : String(err);
  if (/unknown cron job id/i.test(msg)) throw new SessionControlError(msg, 404);
  // jobs.ts throws bare Errors for input validation (payload/executor shape) —
  // those are caller mistakes (400), not server faults (500).
  if (/requires a payload|requires payload|requires text|requires message/i.test(msg)) {
    throw new SessionControlError(msg, 400);
  }
  // A check trigger and a wake counter both decide when the routine fires, and
  // jobs.ts refuses the combination for every path. That is a caller mistake too.
  if (/wake events cannot be combined with a check/i.test(msg)) {
    throw new SessionControlError(msg, 400);
  }
  throw err instanceof Error ? err : new Error(msg);
}

/**
 * Run the executor's own validate() at SAVE time and write the result back.
 *
 * normalize() only does field hygiene that every executor shares (trim
 * instructions, floor timeoutSeconds); it has no idea what a watcher's
 * maxOutcomesPerRun means. Without this hook the only validate() call was in
 * runExecutor(), so a routine with a missing required field or an out-of-range
 * safety limit saved fine and failed on its first tick — an hour later, in a
 * run-history line nobody is watching. The registry doc has always claimed
 * create/update validates; this is that claim wired up.
 *
 * Two things it deliberately does:
 *  - stores the VALIDATED config, so a clamped number (500 → 20) is what the
 *    form shows afterwards rather than a value the run silently ignores, and
 *  - rejects an unknown type by name, because a typo'd executor is otherwise a
 *    routine that ticks forever and errors every time.
 *
 * It runs only on this REST/relay path, never on store load: revalidating on
 * load would let a rule added later make an existing job unreadable.
 */
export async function validateExecutorForSave(input: { executor?: unknown }): Promise<void> {
  const ref = input.executor as { type?: string; config?: unknown } | undefined;
  if (!ref || typeof ref.type !== 'string' || !ref.type) return;
  const { getExecutor, listExecutors } = await import('./registry.js');
  const def = getExecutor(ref.type);
  if (!def) {
    const known = listExecutors().map((e) => e.type).join(', ');
    throw new SessionControlError(
      `Unknown executor type '${ref.type}'${known ? ` — available: ${known}` : ''}`,
      400,
    );
  }
  const validated = def.validate(ref.config ?? {});
  if (!validated.ok) {
    throw new SessionControlError(`Invalid ${ref.type} config: ${validated.error}`, 400);
  }
  input.executor = { type: ref.type, config: validated.config };
}

// ── walnut-trigger: save-time validation + the push that arms the daemon ──

function rawRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function assertIntervalSchedule(schedule: { kind?: string; everyMs?: number } | undefined): void {
  if (!schedule || schedule.kind !== 'every') {
    throw new SessionControlError('a check trigger polls on an interval; use every, not cron', 400);
  }
  const everyMs = typeof schedule.everyMs === 'number' ? schedule.everyMs : 0;
  if (!Number.isFinite(everyMs) || everyMs < MIN_EVERY_MS) {
    throw new SessionControlError(`a check may not poll faster than every ${MIN_EVERY_MS / 1000}s`, 400);
  }
}

/**
 * The first two checks of validateCheckForSave, which ask no daemon: an interval schedule and a
 * command that survived normalization (throws the 400). A host's follower runs them on a change
 * it makes while the Mac is away (replica/away-trigger-update.ts). The input's check, or null.
 */
export function checkShapeForSave(input: { schedule?: unknown; check?: unknown }, raw: unknown, existing?: Pick<CronJob, 'schedule' | 'check'>): TriggerCheck | null {
  const rawCheck = rawRecord(raw)?.check ?? rawRecord(rawRecord(raw)?.job)?.check;
  if (input.check === null) return null;
  const schedule = (input.schedule ?? existing?.schedule) as { kind?: string; everyMs?: number } | undefined;
  if (!input.check) {
    // normalize() drops a check whose `run` is empty — say so instead of quietly
    // storing a plain time-only routine the caller did not ask for.
    if (rawRecord(rawCheck)) {
      throw new SessionControlError('check.run is required: a trigger needs a command to run', 400);
    }
    // A schedule-only patch on a stored trigger must keep it an interval.
    if (existing?.check && input.schedule) assertIntervalSchedule(schedule);
    return null;
  }
  const check = input.check as TriggerCheck;
  assertIntervalSchedule(schedule);
  if (!check.run || !check.run.trim()) {
    throw new SessionControlError('check.run is required: a trigger needs a command to run', 400);
  }
  // A command already saved is not judged again by a change to its interval or host.
  if (check.run !== existing?.check?.run) assertCheckLeavesScreenAlone(check.run);
  return check;
}

/**
 * Validate a `check` at SAVE time, for the same reason validateExecutorForSave
 * exists: a trigger that only fails on its first tick fails in a history line
 * nobody is watching. Three things are checked, and each one is a different
 * conversation with the caller:
 *
 *  - a cron EXPRESSION on a check job is refused outright. A poll is an interval;
 *    cron parsing lives on the server engine, and the daemon has no parser.
 *  - `check.run` must survive normalization. An empty command would arm a timer
 *    that can only ever error.
 *  - the host must have a CONNECTED daemon that speaks triggers-v1, because the
 *    daemon is the thing that will run this. 400 when it is merely old (the user
 *    can fix that by waiting for the auto-deploy), 503 when it is cold.
 *
 * Before the daemon is asked, a NEW command (a create, or a change to a saved
 * check's run, cwd or host) must be one `origin` may run there
 * (check-host-policy.ts).
 *
 * Returns the host to push to, or null when the input carries no check.
 */
async function validateCheckForSave(
  input: { schedule?: unknown; check?: unknown },
  raw: unknown,
  existing?: CronJob,
  origin?: string,
): Promise<string | null> {
  const check = checkShapeForSave(input, raw, existing);
  if (!check) return null;
  const host = check.host || '__local__';
  if (checkCommandChanged(check, existing?.check)) {
    // A plugin template's command is exempt from the host policy, stored as
    // rebuilt from its cleaned params (trigger-templates.ts exemptTemplateRun).
    const templateRun = exemptTemplateRun(check, checkCallerOrigin(origin));
    if (templateRun) check.run = templateRun;
    else await assertCheckHostAllowed(host, origin);
    // A changed script of a pod's check goes along with the change (pods/checks.ts).
    if (existing) await (await import('../pods/checks.js')).freshPodCheck(host, checkCallerOrigin(origin));
  }
  await requireTriggerDaemon(host);
  return host;
}

/**
 * A check and a wake counter both answer "when does this routine fire", so a job
 * may carry only one (jobs.ts refuses the combination for every path). Checked
 * HERE first, before validateCheckForSave: that probes the host's daemon and
 * would answer 503 about a completely different problem.
 *
 * Resolved against the stored job, so adding a wake to an existing trigger — or
 * a check to an existing wake routine — is refused too, not just a create that
 * carries both.
 */
export function assertWakeNotOnCheck(
  input: { check?: unknown; wake?: unknown },
  existing?: CronJob,
): void {
  const wake = input.wake === undefined ? existing?.wake : input.wake;
  const check = input.check === undefined ? existing?.check : input.check;
  if (wake && check) {
    throw new SessionControlError(
      'wake events cannot be combined with a check: the check already decides when this routine fires',
      400,
    );
  }
}

/**
 * Arm (or disarm) the daemons whose set may have changed. Fire-and-forget: the
 * push is hash-skipped per host, and a failed push self-heals on the next
 * connect — a routine that saved must not fail because a host blipped.
 */
function pushTriggersFor(hosts: Array<string | undefined | null>): void {
  const unique = [...new Set(hosts.filter((h): h is string => !!h))];
  if (unique.length === 0) return;
  void (async () => {
    try {
      const { pushTriggersToHost } = await import('../../providers/daemon-connection.js');
      // A trigger still stored on this machine's own host row is armed by the push for `__local__` (trigger-push.ts).
      const hosts = new Set(await Promise.all(unique.map(asLocalIfOwnRow)));
      for (const host of hosts) pushTriggersToHost(host);
    } catch (err) {
      log.web.warn('trigger push after routine mutation failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
}

/** The stored job, or null. Used to learn a trigger's OLD host before a mutation. */
/**
 * The job as it is now, a copy: callers keep it as the "before" of a write, and the cron store
 * keeps its jobs in memory across ops (store.ts ensureLoaded), so the store's own object would
 * read the write's result (a trigger moved to another host would never tell the host it left).
 */
async function findJob(service: CronService, id: string): Promise<CronJob | null> {
  const jobs = await service.list({ includeDisabled: true, recompute: false });
  const job = jobs.find((j) => j.id === id);
  return job ? structuredClone(job) : null;
}

/**
 * The host whose daemon holds a routine's clock (clock-routine-v1): an edit, a
 * pause or a delete reaches it at once, as a server-timer routine stops at once,
 * not after the placement debounce.
 */
function clockHostOf(job: CronJob | null | undefined): string | undefined {
  return job?.state?.clockHost || undefined;
}

/**
 * A host replica holds the Mac's routines as a copy (replication/kinds/routines.ts):
 * reads come from there (the engine's list would recompute and persist), and every
 * routine write waits for the Mac.
 */
async function copiedRoutines(includeDisabled: boolean): Promise<CronJob[]> {
  const { readRoutinesCopy } = await import('../replication/kinds/routines-follower.js');
  // No copy yet (or the host turned it off): not "no routines".
  const jobs = await readRoutinesCopy({ includeDisabled });
  if (!jobs) throw new NeedsLeaderError('kind_not_copied');
  return jobs;
}

function refuseRoutineWriteOnReplica(): void {
  if (isHostReplicaProgram()) throw new NeedsLeaderError('routine_writes_need_mac');
}

/** The companion's half of this core (stage 4d): reads from the copy, writes on the Mac. */
const companion = () => import('./companion-routines.js');

/** A routine as every reader gets it: with the runs it missed (cron/run-log.ts), when there are any. */
function withMissed<T>(job: T, nowMs = Date.now()): T {
  const j = job as unknown as CronJob;
  if (!j || typeof j !== 'object' || !j.state || !j.schedule) return job;
  const missed = missedRuns(j, nowMs);
  return (missed.length ? { ...j, missed } : job) as T;
}

/** Every answer that carries routines names the task each belongs to (routine-owner.ts). */
async function owned<T extends { jobs: unknown[] } | { job: unknown }>(answer: T): Promise<T> {
  const { withRoutineOwners, withRoutineOwner } = await import('./routine-owner.js');
  if ('jobs' in answer && Array.isArray(answer.jobs)) return { ...answer, jobs: await withRoutineOwners(answer.jobs as object[]) };
  if ('job' in answer && answer.job && typeof answer.job === 'object') return { ...answer, job: await withRoutineOwner(answer.job as object) };
  return answer;
}

/** `opts.kept`: a reader that only shows them takes them without waiting for the store's lock
 *  (cron ops.listKept); a host replica and the companion read their copy as always. */
export async function listRoutines(includeDisabled: boolean, opts?: { kept?: boolean }): Promise<{ jobs: unknown[] }> {
  if (isHostReplicaProgram()) return owned({ jobs: (await copiedRoutines(includeDisabled)).map((j) => withMissed(j)) });
  if (isCompanion()) {
    const out = await (await companion()).companionListRoutines(includeDisabled);
    return owned({ ...out, jobs: out.jobs.map((j) => withMissed(j)) });
  }
  const service = await requireCronService();
  const jobs = opts?.kept ? await service.listKept({ includeDisabled }) : await service.list({ includeDisabled });
  return owned({ jobs: await (await import('./host-away.js')).withHostAway(jobs.map((j) => withMissed(j))) });
}

/**
 * `opts.kept`: a reader that only shows the job (a route, trigger_list) takes it as this process
 * last read or wrote it, without waiting for the store's lock (cron ops.listKept), as listRoutines does.
 */
export async function getRoutine(id: string, opts?: { kept?: boolean }): Promise<{ job: unknown }> {
  if (isCompanion()) {
    const out = await (await companion()).companionGetRoutine(id);
    return owned({ ...out, job: withMissed(out.job) });
  }
  const service = isHostReplicaProgram() ? null : await requireCronService();
  const jobs = !service ? await copiedRoutines(true)
    : opts?.kept ? await service.listKept({ includeDisabled: true }) : await service.list({ includeDisabled: true });
  const job = jobs.find((j) => j.id === id);
  if (!job) throw new SessionControlError(`Cron job not found: ${id}`, 404);
  const { withHostAway } = await import('./host-away.js');
  return owned({ job: (service ? await withHostAway([withMissed(job)]) : [withMissed(job)])[0] });
}

/**
 * `origin`: who asks (a route passes the request's); omitted = the server's own code.
 * `opts.id`: the id a host gave a trigger it created while this server was away (trigger-api.ts).
 */
export async function createRoutine(body: unknown, origin?: string, opts?: { id?: string; callerSid?: string; checkCallerSid?: string }): Promise<{ job: unknown }> {
  refuseRoutineWriteOnReplica();
  if (isCompanion()) return owned(await (await companion()).companionRoutineWrite('create', { body: body ?? {} }) as { job: unknown });
  const service = await requireCronService();
  const { normalizeCronJobCreate } = await import('../cron/index.js');
  const input = normalizeCronJobCreate(body);
  // The task whose session made it owns it: that task hears when it misses a run (cron/run-log.ts).
  // With none, the sweep tells the task it delivers into, else the org's Main (routineOwnerChain).
  if (input && !input.ownerTaskId && opts?.callerSid) {
    const { callerTaskOf } = await import('../sessions/user-spoke.js');
    const owner = await callerTaskOf(opts.callerSid);
    if (owner) input.ownerTaskId = owner;
  }
  if (input) {
    // Never from the request: the server says whose grants a check uses (trigger-caller.ts).
    delete input.checkActsFor;
    // '' is stored too: "this check acts for no task", never read as a trigger from before the field.
    if (input.check) input.checkActsFor = await checkActsForOf(input, origin, opts?.checkCallerSid ?? opts?.callerSid);
  }
  // normalize() passes through schedule-less objects; createJob would then
  // TypeError on input.schedule.kind — a caller mistake, so reject as 400.
  if (!input || !input.schedule) {
    throw new SessionControlError('Invalid input. Provide at least schedule and payload.', 400);
  }
  await validateExecutorForSave(input);
  assertWakeNotOnCheck(input);
  const checkHost = await validateCheckForSave(input, body, undefined, origin);
  try {
    const job = await service.add(input, opts?.id ? { id: opts.id } : undefined);
    log.web.info('routine created via shared core', { jobId: job.id, name: job.name, ...(checkHost ? { checkHost } : {}), ...(opts?.id ? { hostId: true } : {}) });
    pushTriggersFor([checkHost]);
    return owned({ job });
  } catch (err) {
    mapCronError(err);
  }
}

/**
 * The task a check acts for (CronJob.checkActsFor) when `callerSid` writes it: that session's task;
 * for a person or this Mac's own code, the task they made it for (its owner, else the task it
 * delivers into); for anyone else (a program on another host), none. '' for none.
 */
async function checkActsForOf(job: Pick<CronJob, 'ownerTaskId' | 'executor'>, origin: string | undefined, callerSid: string | undefined): Promise<string> {
  const sid = callerSid?.trim();
  if (sid && sid !== 'external') {
    const { callerTaskOf } = await import('../sessions/user-spoke.js');
    return (await callerTaskOf(sid).catch(() => null)) ?? '';
  }
  // A person, or a program on this Mac with no session (which could name any session's id anyway).
  const { isLocalOrigin } = await import('../../lib/caller-origin.js');
  const o = checkCallerOrigin(origin);
  if (!isLocalOrigin(o) && o !== REMOTE_HTTP_ORIGIN) return '';
  const { routineOwnerTaskId } = await import('../cron/run-log.js');
  return routineOwnerTaskId(job) ?? '';
}

/**
 * A patch never names checkActsFor itself. A new command, directory or host is the writer's check
 * now, so it acts for the writer; a check removed acts for no one; a legacy trigger (no
 * checkActsFor) keeps, from its first change on, the task it acted for before it.
 */
async function settleCheckActsFor(patch: Record<string, unknown>, before: CronJob | null, origin: string | undefined, callerSid: string | undefined): Promise<void> {
  delete patch.checkActsFor;
  if (!before) return;
  if ('check' in patch && !patch.check) {
    if (before.checkActsFor !== undefined) patch.checkActsFor = '';
    return;
  }
  const next = ('check' in patch ? patch.check : before.check) as TriggerCheck | undefined;
  if (!next) return;
  if (checkCommandChanged(next, before.check)) {
    const owner = 'ownerTaskId' in patch ? patch.ownerTaskId as string | undefined : before.ownerTaskId;
    const executor = (patch.executor ?? before.executor) as CronJob['executor'];
    patch.checkActsFor = await checkActsForOf({ ownerTaskId: owner, executor }, origin, callerSid);
    return;
  }
  // Any change to a trigger saved before the field freezes what it acted for, so a later owner or
  // target a caller writes never becomes its grants ('' when it acted for none).
  if (before.checkActsFor === undefined) {
    const { legacyCheckActsFor } = await import('../hosts/trigger-caller.js');
    patch.checkActsFor = legacyCheckActsFor(before) ?? '';
  }
}

/**
 * Everything a patch is checked and completed with before the engine writes it. Read BEFORE the
 * write: a patch that moves a trigger to another host must also push the host it is leaving, or
 * that daemon keeps polling forever.
 */
async function prepareRoutinePatch(
  service: CronService, id: string, body: unknown, origin: string | undefined, callerSid: string | undefined,
  /** The routine as it is now, when the caller already read the list (a batch reads it once). */
  known?: CronJob | null,
): Promise<{ patch: CronJobPatch; before: CronJob | null }> {
  const { normalizeCronJobPatch } = await import('../cron/index.js');
  const patch = normalizeCronJobPatch(body);
  if (!patch) throw new SessionControlError('Invalid patch input.', 400);
  await validateExecutorForSave(patch);
  const before = known !== undefined ? known : await findJob(service, id);
  await settleCheckActsFor(patch as unknown as Record<string, unknown>, before, origin, callerSid);
  assertWakeNotOnCheck(patch, before ?? undefined);
  await validateCheckForSave(patch, body, before ?? undefined, origin);
  return { patch, before };
}

/** How long a changed host's answer waits for the trigger's memory to arrive there (trigger-host-move.ts). */
const TRIGGER_MEMORY_ANSWER_MS = 20_000;

/** `origin`: who asks (a route passes the request's); omitted = the server's own code. */
export async function patchRoutine(id: string, body: unknown, origin?: string, opts?: { expectedRevision?: string; callerSid?: string }): Promise<{ job: unknown; memory?: 'carried' | 'nothing' | 'lost' | 'later' }> {
  refuseRoutineWriteOnReplica();
  if (isCompanion()) {
    if (opts?.expectedRevision !== undefined) throw new SessionControlError('Conditional routine changes must run on the primary.', 501);
    return owned(await (await companion()).companionRoutineWrite('patch', { id, body: body ?? {} }) as { job: unknown });
  }
  const service = await requireCronService();
  const { patch, before } = await prepareRoutinePatch(service, id, body, origin, opts?.callerSid);
  // A check that goes to another host takes what it has seen along (trigger-host-move.ts).
  const next = (patch as { check?: { host?: string } | null }).check;
  const [from, to] = before?.check && next ? await Promise.all([asLocalIfOwnRow(before.check.host || '__local__'), asLocalIfOwnRow(next.host || '__local__')]) : [];
  const { holdForMove, moveTriggerMemory } = await import('./trigger-host-move.js');
  const release = from && to && from !== to ? holdForMove(id) : undefined;
  try {
    const job = await service.update(id, patch, opts);
    log.web.info('routine updated via shared core', { jobId: id });
    const arm = () => pushTriggersFor([before?.check?.host, job.check?.host, clockHostOf(before), clockHostOf(job)]);
    if (release) {
      // The move pushes each host's own link; this reaches a host whose link is down through its machine's other names too.
      const moved = moveTriggerMemory(id, from!, to!, release).then((m) => { arm(); return m; });
      // Its fires in flight may take half a minute to settle; past that the answer says it follows.
      const { withDeadline } = await import('../../lib/with-deadline.js');
      const memory = await withDeadline<'carried' | 'nothing' | 'lost' | 'later'>(moved, TRIGGER_MEMORY_ANSWER_MS, () => 'later');
      return { ...owned({ job }), memory };
    }
    arm();
    return owned({ job });
  } catch (err) {
    // A push meanwhile may have dropped it from the host it stays on.
    release?.();
    if (release) pushTriggersFor([from]);
    mapCronError(err);
  }
}

/** What setRoutinesEnabled answers for one id: the routine as saved, or the refusal a patchRoutine would have thrown. */
export type RoutineEnabledResult = { id: string; job: CronJob } | { id: string; error: Error };

/**
 * Pause or resume many routines at once: the checks of patchRoutine(id, { enabled }) for each, then
 * ONE write of the store and one trigger push per host (a team stop or resume is about a hundred of
 * them: a patchRoutine each rewrote the two cron files a hundred times, 2026-11-30). An id that
 * cannot be changed is answered with its error and the others still are. On the companion each id
 * is forwarded to the Mac as before.
 */
export async function setRoutinesEnabled(ids: readonly string[], enabled: boolean, origin?: string): Promise<RoutineEnabledResult[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  // A failure of the whole batch (no routines engine, a replica, the store write) is every id's
  // answer, never a throw: a team stop must still stop its sessions, as when each id was its own call.
  try {
    return await setRoutinesEnabledOrThrow(unique, enabled, origin);
  } catch (err) {
    const error = asError(err);
    log.web.warn('routines not changed', { count: unique.length, enabled, error: error.message });
    return unique.map((id) => ({ id, error }));
  }
}

const asError = (err: unknown): Error => err instanceof Error ? err : new Error(String(err));

async function setRoutinesEnabledOrThrow(unique: readonly string[], enabled: boolean, origin?: string): Promise<RoutineEnabledResult[]> {
  refuseRoutineWriteOnReplica();
  // A host replica was refused above, so a follower here is the companion: each id goes to the
  // Mac through patchRoutine.
  if (isFollower()) {
    const out: RoutineEnabledResult[] = [];
    for (const id of unique) {
      try { out.push({ id, job: (await patchRoutine(id, { enabled }, origin) as { job: CronJob }).job }); }
      catch (err) { out.push({ id, error: asError(err) }); }
    }
    return out;
  }
  const service = await requireCronService();
  const results = new Map<string, RoutineEnabledResult>();
  const prepared: Array<{ id: string; patch: CronJobPatch; before: CronJob | null }> = [];
  const current = new Map((await service.list({ includeDisabled: true, recompute: false })).map((j) => [j.id, j] as const));
  for (const id of unique) {
    const job = current.get(id);
    try { prepared.push({ id, ...(await prepareRoutinePatch(service, id, { enabled }, origin, undefined, job ? structuredClone(job) : null)) }); }
    catch (err) { results.set(id, { id, error: asError(err) }); }
  }
  const done = await service.updateMany(prepared.map(({ id, patch }) => ({ id, patch })));
  const hosts: Array<string | undefined> = [];
  for (const r of done) {
    const before = prepared.find((p) => p.id === r.id)?.before;
    if ('error' in r) {
      try { mapCronError(r.error); } catch (mapped) { results.set(r.id, { id: r.id, error: asError(mapped) }); }
      continue;
    }
    log.web.info('routine updated via shared core', { jobId: r.id });
    hosts.push(before?.check?.host, r.job.check?.host, clockHostOf(before), clockHostOf(r.job));
    results.set(r.id, { id: r.id, job: r.job });
  }
  pushTriggersFor(hosts);
  return unique.map((id) => results.get(id)!);
}

export async function deleteRoutine(id: string): Promise<{ ok: boolean; removed: boolean }> {
  refuseRoutineWriteOnReplica();
  if (isCompanion()) return await (await companion()).companionRoutineWrite('delete', { id }) as { ok: boolean; removed: boolean };
  const service = await requireCronService();
  const before = await findJob(service, id);
  const result = await service.remove(id);
  if (!result.removed) throw new SessionControlError(`Cron job not found: ${id}`, 404);
  // A watcher's memory outlives nothing: leaving it behind would make a
  // recreated routine with a recycled id inherit a stranger's seen/acted sets.
  const { deleteTriggerState } = await import('./trigger-state.js');
  await deleteTriggerState(id);
  log.web.info('routine deleted via shared core', { jobId: id });
  // A set that no longer names the id is what tells the daemon to stop the
  // timer. Its state file stays (a disable must survive a re-enable) and is
  // pruned by age once nothing re-arms it.
  pushTriggersFor([before?.check?.host, clockHostOf(before)]);
  return result;
}

export async function toggleRoutine(id: string): Promise<{ job: unknown }> {
  refuseRoutineWriteOnReplica();
  if (isCompanion()) return owned(await (await companion()).companionRoutineWrite('toggle', { id }) as { job: unknown });
  const service = await requireCronService();
  try {
    const job = await service.toggle(id);
    // The enable toggle IS the kill switch for a trigger: a disabled job is
    // absent from the compiled set, so this push is what stops the polling.
    // A paused clock keeps its host, which takes it off its clock now.
    pushTriggersFor([job.check?.host, clockHostOf(job)]);
    return owned({ job });
  } catch (err) {
    mapCronError(err);
  }
}

/**
 * Run now. `catchUpMs` names the missed slot this run is made for (cron/run-log.ts), so the slot
 * reads caught up; it must be one of the routine's missed runs.
 */
export async function runRoutineNow(id: string, opts: { catchUpMs?: number } = {}): Promise<{ result: unknown }> {
  refuseRoutineWriteOnReplica();
  if (isCompanion()) return await (await companion()).companionRoutineWrite('run', { id, ...(opts.catchUpMs !== undefined ? { catchUpMs: opts.catchUpMs } : {}) }) as { result: unknown };
  const service = await requireCronService();
  if (opts.catchUpMs !== undefined) await assertMissedSlot(service, id, opts.catchUpMs);
  try {
    const result = await service.run(id, 'force', opts.catchUpMs !== undefined ? { catchUpMs: opts.catchUpMs } : undefined);
    log.web.info('routine triggered via shared core', { jobId: id, ...(opts.catchUpMs !== undefined ? { catchUpMs: opts.catchUpMs } : {}) });
    return { result };
  } catch (err) {
    mapCronError(err);
  }
}

export async function getRoutinesStatus(): Promise<Record<string, unknown>> {
  if (isCompanion()) return (await companion()).companionRoutinesStatus();
  if (isHostReplicaProgram()) {
    // The engine does not run here: the copy's count, and no next wake.
    return { enabled: false, storePath: '', jobs: (await copiedRoutines(true)).length, nextWakeAtMs: null };
  }
  const service = await requireCronService();
  return await service.status() as unknown as Record<string, unknown>;
}

export async function listRoutineActions(): Promise<{ actions: unknown[] }> {
  const { listActions } = await import('../cron/index.js');
  return { actions: await listActions() };
}

export async function listRoutineExecutors(): Promise<Record<string, unknown>> {
  const { listExecutors } = await import('./index.js');
  const { getConfig } = await import('../config-manager.js');
  const config = await getConfig();
  // Each machine once, enabled ones only; a routine already on another row keeps it (RoutineForm).
  const { pickableHosts } = await import('../hosts/joined-twins.js');
  const hosts = pickableHosts(config.hosts ?? {}, config.net, config).map(([alias, def]) => ({
    value: alias,
    label: (def as { label?: string })?.label ?? alias,
  }));
  const { SESSION_MODELS } = await import('../types.js');
  const models = SESSION_MODELS.map((m) => ({ value: m.id, label: m.label }));
  return {
    executors: listExecutors().map((e) => ({
      type: e.type,
      label: e.label,
      description: e.description,
      configSchema: e.configSchema,
      ...(e.internal ? { internal: true } : {}),
    })),
    options: { hosts, models },
  };
}

/**
 * NL → routine draft (one LLM call). Wave 3: shared by the internal web
 * route, the v1 mobile route (primary path) and the `server.routines.draft`
 * relay action. Throws 400 on empty text, 422 when the model produced an
 * unusable draft (the UI degrades to a manually-filled form).
 */
export async function draftRoutineFromText(text: unknown): Promise<{ draft: unknown }> {
  if (typeof text !== 'string' || !text.trim()) {
    throw new SessionControlError('text is required', 400);
  }
  const { draftRoutine } = await import('./draft.js');
  const { getConfig } = await import('../config-manager.js');
  const config = await getConfig();
  const { SESSION_MODELS } = await import('../types.js');
  // Exactly what a watcher's `tools` field may name (read-only Walnut tools +
  // installed plugin tools), so the drafter can't invent one — that would
  // produce a routine failing its first run with "unknown data tool".
  let dataTools: string[] = [];
  try {
    const { getReadOnlyTools } = await import('../tools/read-only.js');
    const { getPluginTools } = await import('../plugins/plugin-tools.js');
    dataTools = [...getReadOnlyTools(), ...getPluginTools()].map((t) => t.name);
  } catch { /* degrade to no suggestions rather than failing the draft */ }
  const { pickableHosts } = await import('../hosts/joined-twins.js');
  const result = await draftRoutine(text, {
    hosts: pickableHosts(config.hosts ?? {}, config.net, config).map(([alias]) => alias),
    models: SESSION_MODELS.map((m) => m.id),
    dataTools,
  });
  if (!result.ok) {
    log.web.warn('routine draft failed', { error: result.error });
    // `raw` (the unparseable LLM output) rides `extra` so the internal web
    // route can keep serving it for debugging; v1 serves the message only.
    throw new SessionControlError(result.error, 422, result.raw ? { raw: result.raw } : undefined);
  }
  return { draft: result.draft };
}

/**
 * Relay dispatcher for the `server.routines[.*]` control actions (cloud
 * REPLICA → primary). `sub` is the action suffix ('list' for the bare name).
 * `origin` is who the relay acts for: a paired client unless the relay says
 * otherwise (only the Mac's own daemon relays these, control-host-policy.ts).
 */
export async function handleRoutinesRelayAction(
  sub: string,
  p: Record<string, unknown>,
  origin: string = REMOTE_HTTP_ORIGIN,
): Promise<Record<string, unknown>> {
  const id = typeof p.id === 'string' ? p.id : '';
  switch (sub) {
    // Triggers relay for the same reason every other routine write does: the
    // primary owns cron-jobs.json AND the daemons, so a replica must never
    // create one locally.
    case 'check-test': {
      const { testRoutineCheck } = await import('./trigger-api.js');
      return await testRoutineCheck(p.body, origin) as unknown as Record<string, unknown>;
    }
    case 'trigger': {
      const { createTriggerRoutine } = await import('./trigger-api.js');
      return await createTriggerRoutine(p.body, typeof p.callerSid === 'string' ? p.callerSid : undefined, origin) as unknown as Record<string, unknown>;
    }
    // A replica's reads only show the routines: without the store's lock (listKept), as the routes read them.
    case 'list': return await listRoutines(p.includeDisabled === true, { kept: true }) as unknown as Record<string, unknown>;
    case 'actions': return await listRoutineActions() as unknown as Record<string, unknown>;
    case 'status': return await getRoutinesStatus();
    case 'executors': return await listRoutineExecutors();
    case 'get': return await getRoutine(id, { kept: true }) as unknown as Record<string, unknown>;
    case 'create': return await createRoutine(p.body, origin, typeof p.callerSid === 'string' ? { callerSid: p.callerSid } : undefined) as unknown as Record<string, unknown>;
    case 'patch': return await patchRoutine(id, p.body, origin, typeof p.callerSid === 'string' ? { callerSid: p.callerSid } : undefined) as unknown as Record<string, unknown>;
    case 'delete': return await deleteRoutine(id) as unknown as Record<string, unknown>;
    case 'toggle': return await toggleRoutine(id) as unknown as Record<string, unknown>;
    case 'run': return await runRoutineNow(id, typeof p.catchUpMs === 'number' ? { catchUpMs: p.catchUpMs } : {}) as unknown as Record<string, unknown>;
    case 'dismiss-missed': return await dismissMissedRun(id, Number(p.slotMs)) as unknown as Record<string, unknown>;
    case 'draft': return await draftRoutineFromText(p.text) as unknown as Record<string, unknown>;
    default: throw new SessionControlError(`Unknown routines action: ${sub}`, 400);
  }
}

async function assertMissedSlot(service: Awaited<ReturnType<typeof requireCronService>>, id: string, slotMs: number): Promise<CronJob> {
  if (!Number.isFinite(slotMs)) throw new SessionControlError('catchUpMs must be a time in milliseconds', 400);
  const job = (await service.list({ includeDisabled: true })).find((j) => j.id === id);
  if (!job) throw new SessionControlError(`Cron job not found: ${id}`, 404);
  if (!missedRuns(job, Date.now()).some((m) => m.slotMs === slotMs)) {
    throw new SessionControlError(`Routine ${id} has no missed run at ${new Date(slotMs).toISOString()}: read its missed runs (GET /api/routines/${id}, field "missed")`, 409);
  }
  return job;
}

/** Set a missed run aside: nobody will run it, and it no longer shows (cron/run-log.ts). */
export async function dismissMissedRun(id: string, slotMs: number): Promise<{ job: unknown }> {
  refuseRoutineWriteOnReplica();
  if (isCompanion()) return owned(await (await companion()).companionRoutineWrite('dismiss-missed', { id, slotMs }) as { job: unknown });
  const service = await requireCronService();
  await assertMissedSlot(service, id, slotMs);
  const job = await service.markMissed(id, { dismiss: [slotMs] });
  if (!job) throw new SessionControlError(`Cron job not found: ${id}`, 404);
  log.web.info('routine missed run dismissed', { jobId: id, slotMs });
  // With its owner, as every answer that carries a routine: the row stays in its group.
  return owned({ job: withMissed(job) });
}
