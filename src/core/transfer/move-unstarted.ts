/**
 * A move of a task that has no conversation yet (never started, waiting for a slot, or its start
 * failed): there is no session to replace, so what moves is where it will start and what it already
 * holds. Until 2026-12-30 such a task was refused ("start it with task_start and host instead").
 *
 *   - its task directory (a brief, a plan, a clone made before it started) and its isolated workspace go
 *     along as a session's would (task-work.ts); the originals stay;
 *   - its folder: a clone of the same repository for this task alone, else the project's folder there, else
 *     the task's directory there. A change in a shared checkout never rides, and what is not there is said;
 *   - `Task.start_host` keeps the choice, so its start goes to that host whatever its load
 *     (start-placement.ts 'names-host'), with a note for its first session. A start already waiting in
 *     the queue keeps its words and waits for that host.
 *
 * Nothing starts here: moving a task is not asking for it to run. `Task.start_move` records the move
 * before anything is copied, so a restart runs it again, and while it runs the task is in the switch
 * flight (switch-flight.ts), which every way to start a task asks: none begins from half a copy.
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import type { SessionEngine, SessionRecord, Task } from '../types.js';
import type { SwitchProgress } from '../sessions/engine-switch-restart.js';
import { TASK_DIR_MARKER } from '../../lib/task-dir.js';
import { errClause } from '../../utils/format.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { thisMachine } from '../own-machine.js';
import { folderRecord, nodeRecord } from '../sessions/folder-record.js';
import { choicesElsewhere } from '../sessions/kept-start.js';
import { LOCAL_HOST, normalizeHost, unknownHostWords } from './planner.js';
import { FIRST_STEP_LINK_WAIT_MS, withLinkWait } from './link-wait.js';
import { releaseMoveLater } from './release-later.js';

export interface UnstartedMove {
  state: 'placed';
  taskId: string;
  host: string;
  fromHost: string;
  /** Where its first session starts there; unset for a VP or lead (its own directory). */
  cwd?: string;
  /** What went along and what did not, one line each. */
  moved: string[];
  /** The folder `cwd` is to be a copy of, when its first session is still to set that up (Task.start_host). */
  copyOf?: { host: string; cwd: string };
  /** A start of it was waiting for a slot: it now waits for this host. */
  queued?: true;
}

const label = (h: string): string => (h === LOCAL_HOST ? thisMachine() : h);

/** Where the task would start now if nobody moved it: its host, and its folder there when it has one. */
export async function placeNow(task: Task): Promise<{ host: string; cwd?: string }> {
  const { resolveTaskLaunchReadOnly } = await import('../sessions/task-launch-plan.js');
  try {
    const plan = await resolveTaskLaunchReadOnly({ ...task, start_host: task.start_host?.cwd ? task.start_host : undefined }, { taskIdPrefix: task.id, source: 'task-move' }, { preview: true });
    return { host: normalizeHost(plan.host), ...(plan.cwd ? { cwd: plan.cwd } : {}) };
  } catch (err) {
    if (interruptedByShutdown(err)) throw err;
    // A plan that cannot be made (a host with no folder for it): what the task itself records.
    const { folderHostNow } = await import('../sessions/folder-host.js');
    return { host: normalizeHost(await folderHostNow(task)), ...(task.cwd ? { cwd: task.cwd } : {}) };
  }
}

const inside = (child: string, parent: string): boolean => {
  const rel = path.posix.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.posix.isAbsolute(rel));
};

/**
 * A working copy on the new host of the repository `cwd` is in on the old one, and the same place in it.
 * What the host profile knows there is another task's copy (start-placement.ts records what it makes), so
 * this task gets a clone of its own from it, as a start placed there by load does. `taken`: folders of its
 * directory there that its session is still to make.
 */
async function checkoutThere(task: Task, cwd: string, from: string, to: string, taken: readonly string[]): Promise<{ cwd?: string; why?: string; steps?: string }> {
  const client = await import('./daemon-transfer-client.js');
  const { transfersDir } = await import('./workspace.js');
  const { cloneUrlOf } = await import('./task-work.js');
  const { setUpOn } = await import('../sessions/start-placement.js');
  // Packs of its own: the task's work has its pieces under the move's id, numbered as these are.
  const moveId = `xf-${randomUUID()}`;
  // What the folder is, and its HEAD: never a file changed there, which is shared.
  const look = await client.packWorkspace(from, { cwd, outDir: `${transfersDir(from)}/${moveId}/0/pack`, paths: [], noBundle: true, noFullBundle: true });
  // The packs go once the clone stands; the steps for the session to do it read theirs, which stays.
  let waiting: string[] = [];
  try {
    if (look.meta.kind !== 'git') return { why: 'it is a plain folder, not a repository' };
    // By its name alone it could be any repository of that name.
    if (!cloneUrlOf(look.meta)) return { why: 'its repository has no remote to clone there' };
    const made = await setUpOn(task, look, from, to, moveId, { cwd, rel: [], taken });
    if (made.steps) { waiting = ['0']; return { cwd: made.cwd, steps: made.steps }; }
    // A folder git does not hold (untracked, ignored) is not in the clone.
    const { pathsOnHost } = await import('../hosts/named-paths.js');
    return { cwd: made.cwd === made.dest || (await pathsOnHost(to, [made.cwd]))?.present.length ? made.cwd : made.dest };
  } finally {
    releaseMoveLater({ moveId, sourceHost: from, targetHost: to, waiting });
  }
}

/** Records the move before anything is copied, so a restart runs it again. Refuses what can be told at once. */
export async function askUnstarted(taskId: string, o: { host: string; by?: string; overrideReadiness?: boolean }): Promise<void> {
  const { EngineSwitchError } = await import('../sessions/engine-switch.js');
  const { updateTaskRaw } = await import('../task-manager.js');
  const { revokedWhy } = await import('../session-channel/revoked-hosts.js');
  const { getConfig } = await import('../config-manager.js');
  const { isSwitching, placing } = await import('../sessions/switch-flight.js');
  const host = normalizeHost(o.host);
  const revoked = revokedWhy(host, 'The task was not moved');
  if (revoked) throw new EngineSwitchError(revoked, 403, 'host_revoked');
  const entry = host === LOCAL_HOST ? null : (await getConfig()).hosts?.[host] as { enabled?: boolean } | undefined;
  if (host !== LOCAL_HOST && (!entry || entry.enabled === false)) throw new EngineSwitchError(unknownHostWords(host), 400, 'unknown_host');
  await refuseStarted(taskId);
  if (isSwitching(taskId)) throw new EngineSwitchError('This task is moving already', 409, 'switch_in_progress');
  // What makes it fail there for certain, before anything is written (move-check.ts), as for a session's move.
  const { moveRefusal } = await import('./move-check.js');
  const { resolveEngine } = await import('../agents/engine-registry.js');
  const { getTask } = await import('../task-manager.js');
  const fromHost = (await placeNow(await getTask(taskId))).host;
  const no = fromHost === host ? null : await moveRefusal({ host, fromHost, engine: resolveEngine(undefined), ...(o.overrideReadiness ? { override: true } : {}) },
    (words, status, code, detail) => new EngineSwitchError(words, status, code, detail));
  if (no) throw no;
  placing.add(taskId);
  await updateTaskRaw(taskId, { start_move: { host, ...(o.overrideReadiness ? { override_readiness: true as const } : {}), at: new Date().toISOString(), ...(o.by ? { by: o.by } : {}) } }, { source: 'task-move', emitEvent: true });
}

/** A task that has a session, or whose start is under way, is no longer one that never started. */
async function refuseStarted(taskId: string): Promise<void> {
  const { EngineSwitchError } = await import('../sessions/engine-switch.js');
  const { getTask } = await import('../task-manager.js');
  const { isTaskStarting } = await import('../sessions/task-start.js');
  const { isQuickStarting } = await import('../sessions/starting-now.js');
  const { taskConversation } = await import('../sessions/task-session-claim.js');
  if (await taskConversation(taskId)) throw new EngineSwitchError('This task has started meanwhile: move it again, with its session', 409, 'task_started');
  if (isTaskStarting(taskId) || isQuickStarting(taskId) || (await getTask(taskId)).workspace?.pending_start) {
    throw new EngineSwitchError('This task is starting right now; move it once its session is up', 409, 'task_starting');
  }
}

/** Runs a move asked for (askUnstarted): copies, then sets where the task starts. */
export async function moveUnstarted(taskId: string): Promise<UnstartedMove> {
  try {
    return await run(taskId);
  } finally {
    const { cutMoveDecided, placing } = await import('../sessions/switch-flight.js');
    placing.delete(taskId);
    cutMoveDecided(taskId);
  }
}

async function run(taskId: string): Promise<UnstartedMove> {
  const { EngineSwitchError } = await import('../sessions/engine-switch.js');
  const { inFlight } = await import('../sessions/switch-flight.js');
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  const task = await getTask(taskId);
  const asked = task.start_move;
  if (!asked) throw new EngineSwitchError('The move was cancelled before it began', 409, 'switch_cancelled');
  const host = normalizeHost(asked.host);
  const switchId = `es-${randomUUID()}`;
  let release: () => void = () => {};
  const progress: SwitchProgress = { applied: [], applying: new Map() };
  // Another run of it holds the task, and its record.
  if (inFlight.has(task.id)) throw new EngineSwitchError('This task is moving already', 409, 'switch_in_progress');
  try {
    // Held from here, in the same step as the check above: every way to start the task asks isSwitching first.
    const over = new Promise<void>((r) => { release = r; });
    inFlight.set(task.id, {
      switchId, from: '', maxMs: 15 * 60_000, move: false,
      work: over.then(() => ({ state: 'done' as const, taskId: task.id, switchId, engine: 'claude' as SessionEngine, host })),
    });
    // A start that passed its own check just before: it has the task, and the move gives way.
    await refuseStarted(taskId);
    const { own, workspace, result, release: packs } = await place(task, host, switchId, progress);
    await refuseStarted(taskId);
    let queued = false;
    let cancelled = false;
    await updateTaskRaw(task.id, (cur) => {
      if (cur.start_move?.at !== asked.at) { cancelled = true; return null; }
      const q = cur.start_queue && !cur.start_queue.held_session ? cur.start_queue : undefined;
      queued = !!q;
      // It waits for a slot on the host it was moved to, whatever machine it asked for before.
      const { host: _h, cwd: _c, createCwd: _k, cwdChosen: _w, ...params } = q?.params ?? {};
      const routine = q?.routine ? { ...q.routine, host: host === LOCAL_HOST ? undefined : host, placement: undefined, ...(result.cwd ? { cwd: result.cwd } : {}) } : undefined;
      // Moved again to the host it was going to: what it was told of its files then still holds.
      const again = !result.moved.length && cur.start_host?.host === host ? cur.start_host : undefined;
      const note = result.moved.length ? result.moved.join('\n').slice(0, 6000) : again?.note;
      const copyOf = result.copyOf ?? again?.copy_of;
      // Asked to the host its own start named already: the folder that start named there still holds.
      const keptCwd = !result.cwd && cur.start_host?.host === host ? cur.start_host.cwd : undefined;
      return {
        ...(result.cwd ? { ...folderRecord(result.cwd, host), cwd_missing: null } : {}),
        ...(own ? nodeRecord(host) : {}),
        ...(workspace ? { workspace } : {}),
        start_move: null,
        ...(cur.start_choices && !keptCwd ? { start_choices: choicesElsewhere(cur.start_choices) } : {}),
        start_host: { host, at: new Date().toISOString(), ...(keptCwd ? { cwd: keptCwd } : {}), ...(asked.by ? { by: asked.by } : {}), ...(note ? { note } : {}), ...(copyOf ? { copy_of: copyOf } : {}) },
        ...(q ? { start_queue: { ...q, host, reason: 'moved there; it starts when that host has room', wait_for_slot: true as const, wait_for_host: undefined, wait_for_pod: undefined, mac_why: undefined, params, ...(routine ? { routine } : {}) } } : {}),
      };
    }, { source: 'task-move', emitEvent: true });
    packs();
    if (cancelled) throw new EngineSwitchError('The move was cancelled while its files were copied; the task stays where it was', 409, 'switch_cancelled');
    log.session.info('task move: a task with no session yet starts there', { taskId: task.id, from: result.fromHost, to: host, cwd: result.cwd, queued, lines: result.moved.length });
    return { ...result, ...(queued ? { queued: true as const } : {}) };
  } catch (err) {
    // This server's own stop is no refusal: the next boot runs it again, on what this run had set up.
    const cut = interruptedByShutdown(err);
    const { mergedProgress } = await import('../sessions/engine-switch-restart.js');
    await updateTaskRaw(task.id, (cur) => {
      if (cur.start_move?.at !== asked.at) return null;
      if (!cut) return { start_move: null };
      const { applied, in_doubt } = mergedProgress(asked, progress);
      return applied || in_doubt ? { start_move: { ...cur.start_move, applied, in_doubt } } : null;
    }, { source: 'task-move', emitEvent: !cut }).catch(() => {});
    throw err;
  } finally {
    if (inFlight.get(task.id)?.switchId === switchId) inFlight.delete(task.id);
    release();
  }
}

/** The boot runs the moves a restart cut, or that waited their turn (engine-switch-watch.ts), one after another. Never throws. */
export async function resumeUnstarted(taskIds: readonly string[]): Promise<void> {
  const { placing } = await import('../sessions/switch-flight.js');
  for (const id of taskIds) placing.add(id);
  for (const id of taskIds) await resumeOne(id);
}

async function resumeOne(taskId: string): Promise<void> {
  const { getTask } = await import('../task-manager.js');
  const asked = (await getTask(taskId).catch(() => null))?.start_move;
  try {
    await moveUnstarted(taskId);
  } catch (err) {
    // Cancelled meanwhile, or the next boot's again.
    if ((err as { code?: unknown }).code === 'switch_cancelled' || interruptedByShutdown(err)) return;
    log.session.warn('task move: a task with no session yet did not move after a restart; it stays where it was', { taskId, error: errClause(err) });
    const { noteMemberFailed } = await import('../sessions/team-move.js');
    await noteMemberFailed(taskId, err).catch(() => {});
    const { tellSwitchAsker } = await import('../sessions/switch-asker.js');
    if (asked) await tellSwitchAsker([{ taskId, kind: 'move', host: asked.host, ...(asked.by ? { by: asked.by } : {}), error: errClause(err) }]).catch(() => null);
  }
}

/** Nobody set the repository up in that folder yet. A host that cannot say refuses the move: a guess would lose the folder or its steps. */
async function stillEmpty(host: string, dir: string): Promise<boolean> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  try {
    return (await new DaemonFileReader(host).listDirStrict(dir)).length === 0;
  } catch (err) {
    if (/ENOENT|no such file|does not exist/i.test(errClause(err))) return true;
    if (interruptedByShutdown(err)) throw err;
    const { EngineSwitchError } = await import('../sessions/engine-switch.js');
    throw new EngineSwitchError(`${label(host)} did not say whether ${dir} was set up, so nothing was moved. Try it again.`, 502, 'source_task_dir');
  }
}

/** Copies what the task holds and finds its folder on `host`; writes nothing on the task. */
async function place(task: Task, host: string, switchId: string, progress: SwitchProgress): Promise<{ own: boolean; workspace?: Task['workspace']; result: UnstartedMove; release: () => void }> {
  const { EngineSwitchError } = await import('../sessions/engine-switch.js');
  const { runsInOwnFolder } = await import('../sessions/org-own-folder.js');
  const { taskDirForHost, ensureTaskDirOnHost } = await import('../sessions/task-dir-place.js');
  const { isLaunchReady } = await import('../workspaces/decisions.js');
  const { dirEntries } = await import('../hosts/named-paths.js');
  const moveId = `xf-${switchId.replace(/^es-/, '')}`;
  const now = await placeNow(task);
  const from = now.host;
  const own = runsInOwnFolder(task);
  // Its packs leave both hosts once the task says where it starts; a piece it still has to set up keeps its own.
  let waiting: readonly string[] = [];
  let taken: readonly string[] = [];
  const release = () => {
    if (from !== host) releaseMoveLater({ moveId, sourceHost: from, targetHost: host, waiting });
  };
  const at = (cwd: string | undefined, moved: string[], workspace?: Task['workspace'], copyOf?: UnstartedMove['copyOf']) => ({
    own, ...(workspace ? { workspace } : {}), release,
    result: { state: 'placed' as const, taskId: task.id, host, fromHost: from, ...(cwd && !own ? { cwd } : {}), moved, ...(copyOf ? { copyOf } : {}) },
  });
  // Already where it would start: only the choice is kept, so its load does not send it elsewhere.
  if (from === host) return at(undefined, []);
  const moved: string[] = [];
  const ws = isLaunchReady(task.workspace) && !task.workspace.left && normalizeHost(task.workspace.host) === from ? task.workspace : undefined;
  const wsRoot = ws ? (ws.root ?? ws.cwd) : undefined;
  // Asked first: it brings the link up, and without one the old host cannot say where the task's directory is.
  const { probeHost } = await import('../sessions/host-lost.js');
  const reach = await probeHost(from);
  const sourceDir = await taskDirForHost(task.id, from).catch(() => null);
  if (reach.reachable && !sourceDir) throw new EngineSwitchError(`${label(from)} did not say where this task's files are, so nothing was moved. Try it again.`, 502, 'source_task_dir');
  const holds = sourceDir ? await dirEntries(from, sourceDir) : [];
  if (!reach.reachable) {
    // Nothing was started there, so nothing can run twice: the task goes, and what may be there is named.
    moved.push(`Nothing was copied: ${label(from)} could not be reached (${reach.error})${sourceDir ? `. If its task directory there (${sourceDir}) holds files, they stay there` : ''}.`);
  }
  const files = reach.reachable && (holds === null || holds.some((n) => n !== TASK_DIR_MARKER));
  const inOwn = now.cwd && sourceDir && inside(now.cwd, sourceDir) ? now.cwd : undefined;
  // An earlier move left its repository for the first session to set up, and nobody did: that folder is empty, so
  // what it is to be a copy of is the folder to find there.
  const owed = task.start_host?.copy_of;
  const unset = owed && inOwn && inOwn !== sourceDir && (!reach.reachable || await stillEmpty(from, inOwn)) ? owed : undefined;
  let cwd: string | undefined;
  if (reach.reachable && (files || wsRoot)) {
    const { moveTaskWork } = await import('./task-work.js');
    try {
      const work = await moveTaskWork({
        task, sourceHost: from, targetHost: host, moveId, session: { claudeSessionId: '', cwd: ws?.cwd ?? (unset ? undefined : inOwn) ?? '' } as SessionRecord,
        ...(wsRoot ? { ownRoots: [wsRoot] } : {}),
        ...(task.start_move?.override_readiness || task.start_move?.applied?.length ? { anyRoom: true } : {}),
        // What a run this server's stop cut short had set up: kept, never made a second time beside it.
        ...(task.start_move?.applied?.length ? { done: task.start_move.applied } : {}),
        ...(task.start_move?.in_doubt?.length ? { inDoubt: task.start_move.in_doubt } : {}),
        onApplying: (piece) => { progress.applying.set(piece.dest, piece); },
        onRefused: (dest) => { progress.applying.delete(dest); },
        onApplied: (piece) => { progress.applying.delete(piece.dest); progress.applied.push(piece); },
      });
      moved.push(...work.summary, ...work.pieces.filter((p) => p.steps).map((p) => `Set ${p.dest} up first:\n${p.steps}`));
      if (ws || (inOwn && !unset)) cwd = work.cwd;
      waiting = work.waiting;
      taken = work.pieces.map((p) => path.posix.relative(work.targetTaskDir, p.dest).split('/')[0]!).filter(Boolean);
    } catch (err) {
      if (err instanceof EngineSwitchError || interruptedByShutdown(err)) throw err;
      const e = err as { status?: number; code?: string };
      throw new EngineSwitchError(`The move to ${label(host)} did not happen: ${errClause(err)}. The task stays where it was.`, typeof e.status === 'number' ? e.status : 502, typeof e.code === 'string' ? e.code : 'move_failed');
    }
  }
  if (own) return at(undefined, moved);
  const left = ws ? { ...ws, left: { to_host: host, at: new Date().toISOString() } } as Task['workspace'] : undefined;
  // A folder of the project's, or one picked for it: the same repository's checkout on the new host.
  const folder = unset ?? (now.cwd && !inOwn ? { host: from, cwd: now.cwd } : undefined);
  let copyOf: UnstartedMove['copyOf'];
  if (!cwd && folder && normalizeHost(folder.host) === host) {
    // Back where that folder is.
    cwd = folder.cwd;
    moved.push(`It starts in its own folder again: ${cwd}.`);
  } else if (!cwd && folder) {
    const there: { cwd?: string; why?: string; steps?: string } = reach.reachable || unset
      ? await withLinkWait(FIRST_STEP_LINK_WAIT_MS, () => checkoutThere(task, folder.cwd, normalizeHost(folder.host), host, taken)).catch((err: unknown) => {
        if (interruptedByShutdown(err)) throw err;
        return { why: `it could not be set up here (${errClause(err)})` };
      })
      : { why: 'its host could not be reached' };
    cwd = there.cwd;
    if (there.steps) copyOf = folder;
    if (!cwd) {
      // The folder the user set for the project there: it may hold another repository, so only when there is no copy of its own.
      const { getProjectMetadata } = await import('../task-manager.js');
      const { defaultCwdOnHost } = await import('../sessions/launch-place.js');
      cwd = defaultCwdOnHost(await getProjectMetadata(task.project || '').catch(() => null) ?? undefined, host) || undefined;
      if (cwd) moved.push(`Its folder ${folder.cwd} is on ${label(folder.host)} only: ${there.why ?? 'it is not on this host'}. ${cwd} is the project's folder here.`);
    }
    moved.push(cwd
      ? `Its folder was ${folder.cwd} on ${label(folder.host)}; here it starts in ${cwd}. Uncommitted work in the old folder stayed there: it is shared, not this task's.${there.steps ? ` Set the repository up first:\n${there.steps}` : ''}`
      : `Its folder ${folder.cwd} is on ${label(folder.host)} only: ${there.why ?? 'it is not on this host'}.`);
  }
  if (!cwd) {
    const made = await ensureTaskDirOnHost(task.id, host);
    if ('error' in made) throw new EngineSwitchError(`The task directory could not be made on ${label(host)}: ${made.error}`, made.status, 'target_task_dir');
    cwd = made.path;
  }
  return at(cwd, moved, left, copyOf);
}
