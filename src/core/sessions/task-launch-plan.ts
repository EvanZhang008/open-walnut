import { getProjectMetadata } from '../task-manager.js';
import { QuickStartError } from './quick-start.js';
import { inheritedLaunchPair } from './caller-placement.js';
import { ancestorFolderYields, defaultCwdOnHost, recordedCwdOnHost, unnamedStartPlace } from './launch-place.js';
import { resolveModelSwitchValue, VALID_SESSION_EFFORT_IDS, VALID_SESSION_MODEL_IDS, VALID_SESSION_MODE_IDS } from '../types.js';
import type { Task } from '../types.js';
import type { SessionStartParams } from './task-start.js';
import { isAcpEngine, normalizeEngine } from '../agents/engine-registry.js';
import { startHostOf } from '../hosts/this-machine-row.js';
import { workspaceStartPlace } from '../workspaces/launch.js';
import { belongsToWorkspace, isLaunchReady } from '../workspaces/decisions.js';

export function requireFrozenWorkspaceReady(task: Task, params: Pick<SessionStartParams, 'cwd'>) {
  if (task.workspace && (params.cwd === undefined || belongsToWorkspace(task.workspace, params.cwd)) && !isLaunchReady(task.workspace)) {
    throw new QuickStartError('This task workspace is not ready. Open the task, wait for its workspace, then review this action again.', 409);
  }
}

/**
 * The launch choices a start names, checked before anything is written or
 * deferred: a start waiting for its workspace replays them later, and a bad one
 * must fail now, not as a launch error after the caller was told "preparing".
 */
export function validateLaunchChoices(params: SessionStartParams): void {
  if (params.cwd !== undefined && !params.cwd.startsWith('/')) throw new QuickStartError('cwd must be an absolute path', 400);
  if (params.mode !== undefined && !VALID_SESSION_MODE_IDS.has(params.mode)) throw new QuickStartError(`Invalid mode: ${params.mode}`, 400);
  if (params.effort !== undefined && !VALID_SESSION_EFFORT_IDS.has(params.effort)) throw new QuickStartError(`Invalid effort: ${params.effort}`, 400);
  // An ACP engine takes effort as a setting of its running session, not at spawn
  // (quick-start drops it for the same reason), so a start that names one would be
  // told its effort was applied when nothing carried it.
  if (params.effort !== undefined && isAcpEngine(normalizeEngine(params.engine))) {
    throw new QuickStartError(`effort applies to the claude engine; ${params.engine} sets its reasoning level inside its running session`, 400);
  }
  if (params.model && params.model !== 'default' && !launchModel(params.model, params.engine)) {
    throw new QuickStartError(`Invalid model: ${params.model}. Use one of: ${[...VALID_SESSION_MODEL_IDS].join('/')}`, 400);
  }
  if (params.workspace && params.createCwd) {
    throw new QuickStartError('create_cwd and workspace do not combine: a workspace copies a folder that already exists', 400);
  }
}

/**
 * The model id a start hands its engine. Claude's goes on a command line, so its charset is checked;
 * an ACP engine's goes in a message to it, and its ids are its own (`vendor@model`, a JSON list).
 */
export function launchModel(model: string, engine: SessionStartParams['engine']): string | undefined {
  if (!isAcpEngine(normalizeEngine(engine))) return resolveModelSwitchValue(model) ?? undefined;
  const id = model.trim();
  // eslint-disable-next-line no-control-regex
  return id && id.length <= 256 && !/[\u0000-\u001f\u007f]/.test(id) ? id : undefined;
}

/** A host chosen before the start that was removed or turned off since is no choice any more. */
async function startHostUsable(host: string): Promise<boolean> {
  if (host === '__local__') return true;
  const { getConfig } = await import('../config-manager.js');
  const entry = (await getConfig()).hosts?.[host];
  return !!entry && entry.enabled !== false;
}

/**
 * Same resolution as task_start, but without mkdir, claiming or writing anything. `preview`: a
 * plan shown before anything starts (the Org page's draft, an inbox action's plan), which never
 * waits on a host link.
 */
export async function resolveTaskLaunchReadOnly(task: Task, params: SessionStartParams, opts: { preview?: boolean } = {}) {
  if (params.startAttemptId || params.source === 'human-inbox') requireFrozenWorkspaceReady(task, params);
  validateLaunchChoices(params);
  if (params.callerSid || params.callerUnproven) {
    const { capStartMode } = await import('./delegated-mode.js');
    params = { ...params, mode: await capStartMode(params.callerSid, params.mode, { job: params.callerJob, unproven: params.callerUnproven }) };
  }
  const model = params.model && params.model !== 'default' ? launchModel(params.model, params.engine) : undefined;
  const metadata = await getProjectMetadata(task.project || '');
  const wsPlace = workspaceStartPlace(task, params);
  // A move of the task before it had a session chose its host (transfer/move-unstarted.ts); a start that names a place wins.
  if (!wsPlace && params.host === undefined && params.cwd === undefined && task.start_host && await startHostUsable(task.start_host.host)) {
    params = { ...params, host: task.start_host.host };
  }
  // A start that names a host takes only a recorded folder that lives on it (launch-place.ts).
  const named = !wsPlace && params.host !== undefined;
  // An unnamed start takes its recorded folder only where it lives (launch-place.ts unnamedStartPlace).
  const unnamed = !wsPlace && params.cwd === undefined && !named ? await unnamedStartPlace(task, metadata?.default_host) : undefined;
  let cwd = wsPlace?.cwd ?? params.cwd
    ?? (named ? await recordedCwdOnHost(task, params.host, metadata?.default_host) : unnamed?.cwd);
  // The creating session's place, when the task has no folder of its own: also over an
  // ancestor's folder on another host (launch-place.ts ancestorFolderYields).
  const fromRecord = !wsPlace && params.cwd === undefined && !!cwd;
  let pair = (!cwd || fromRecord) && params.host === undefined && params.callerSid
    ? await inheritedLaunchPair(params.callerSid, task).catch(() => undefined) : undefined;
  // A recorded folder the default host lacks may live where the caller runs: there it wins over
  // the caller's own folder, as any recorded place does (caller-placement.ts).
  let recordHost = unnamed?.host;
  if (pair && !cwd && !unnamed && !wsPlace && !named && params.cwd === undefined) {
    const there = await recordedCwdOnHost(task, pair.host, metadata?.default_host).catch(() => undefined);
    if (there) { cwd = there; recordHost = pair.host; pair = undefined; }
  }
  if (pair && cwd) {
    const text = [task.title, task.description ?? '', params.message ?? ''].join('\n');
    const { needsMacTools } = await import('../hosts/mac-tools-place.js');
    const { namedPaths } = await import('../hosts/named-paths.js');
    const yields = await ancestorFolderYields(task, pair.host, metadata?.default_host, {
      // ./ and ../ read against the folder that would yield, before it is given up (review round 5, Sol).
      macTools: needsMacTools(text, cwd, task.tags ?? []), paths: namedPaths(text, undefined, { cwd }),
    }).catch(() => false);
    if (yields) cwd = undefined;
    else pair = undefined;
  }
  // A VP, lead or router (and Main or an ask that was moved) runs on the host it last ran on (Task.node_place:
  // a move, its starts), not where its folder is, unless the start names a host or a person its folder.
  const { nodeHostNow } = await import('./folder-host.js');
  const nodeHost = !wsPlace && !params.workspace && params.host === undefined && !(params.cwd !== undefined && params.cwdChosen)
    ? await nodeHostNow(task) : undefined;
  const requestedHost = wsPlace ? wsPlace.host : params.host ?? nodeHost ?? (pair ? pair.host : (cwd ? recordHost : undefined) ?? metadata?.default_host);
  let host = requestedHost === '__local__' || requestedHost === 'local' ? '' : requestedHost;
  // The folder defaults a project keeps for a host are read by the row's name; the start itself runs here.
  const rowHost = host;
  if (host) {
    const { getConfig } = await import('../config-manager.js');
    const config = await getConfig();
    const entry = config.hosts?.[host];
    if (!entry || entry.enabled === false) throw new QuickStartError(`Unknown host: ${host}`, 400);
    // This machine's own host row is this machine (this-machine-row.ts): the plan names no host, so the session record never
    // keeps the row's name (the daemon pool answers by `__local__` for this machine).
    if (startHostOf(config, host) === undefined) host = '';
  }
  // A host the caller handed on without a folder counts as named: only a default on it applies.
  const onHost = named || (!!pair && !pair.cwd);
  cwd ||= pair?.cwd || (onHost ? defaultCwdOnHost(metadata, rowHost) : metadata?.default_cwd);
  let createTaskDir = false;
  // A VP or lead runs in its own task directory, whatever the task or its project recorded,
  // unless a person named the folder for this start (org-own-folder.ts). A workspace (the
  // task's, or one given for this start) is an isolated copy, never the repository: it keeps
  // its folder.
  const { ownFolderStartCwd } = await import('./org-own-folder.js');
  const own = wsPlace || params.workspace ? null : await ownFolderStartCwd(task, host, params, opts);
  // A preview on a host that has not said its root: no folder yet, the start learns it.
  const ownFolderPending = own?.kind === 'own' && !own.cwd;
  if (own?.kind === 'own') { cwd = own.cwd ?? undefined; createTaskDir = true; }
  // Main or an ask on the machine that holds Walnut's data folder.
  if (own?.kind === 'data') cwd = own.cwd;
  // A named remote host with no folder of this task's there: the task's own directory on it.
  if (!cwd && onHost && host && !ownFolderPending) {
    const { taskDirForHost } = await import('./task-dir-place.js');
    const dir = await taskDirForHost(task.id, host).catch(() => null);
    if (dir) { cwd = dir; createTaskDir = true; }
  }
  if (!cwd && ownFolderPending) {
    // Nothing to name: the plan says where it starts, its own directory there, once it starts.
  } else if (!cwd) {
    if (host) throw new QuickStartError(`Task ${task.id} needs a cwd on host "${host}". Pass cwd or set project default_cwd.`, 400);
    // No folder anywhere: the task's own directory on this Mac (never the memory tree).
    const { taskDirForHost } = await import('./task-dir-place.js');
    const dir = await taskDirForHost(task.id, '__local__');
    if (!dir) throw new QuickStartError(`Task ${task.id} has no folder: pass cwd.`, 400);
    cwd = dir;
    createTaskDir = true;
  } else if (!host && !createTaskDir) {
    // A start pinned to the folder this plan named before (an org contact's draft).
    const { taskDirForHost } = await import('./task-dir-place.js');
    if (cwd === await taskDirForHost(task.id, '__local__')) createTaskDir = true;
  }
  return { taskId: task.id, project: task.project, cwd: cwd ?? '', host, model, createTaskDir, cwdByPerson: own?.kind === 'person',
    mode: params.mode, ...(params.effort ? { effort: params.effort } : {}), engine: normalizeEngine(params.engine),
    message: params.idle ? '' : params.message?.trim() || task.description || `Working on task: ${task.title}` };
}
