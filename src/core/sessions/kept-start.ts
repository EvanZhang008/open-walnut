/**
 * What a start named, kept on its task until the task has its session (2026-12-30).
 *
 * A start that names its host or folder is refused when that host is full, and the refusal says to
 * retry with the task's id. The host and folder lived only in the refused call, so the retry ran on
 * the project's default host, in another folder. So a start that does not run leaves what it named:
 *   - where: `Task.start_host`, the field a move of a task with no session writes too
 *     (transfer/move-unstarted.ts): placement by load, a leader switch and the console read it;
 *   - how: `Task.start_choices` (engine, model, effort, permission mode, workspace choice).
 * The next start that names no place takes the place, and one that names none of the others takes
 * those. A start that names its own wins, and is what is kept if it does not run either. A started
 * session uses both up.
 */
import type { SessionEffort, SessionEngine, SessionMode, Task } from '../types.js';
import type { SessionStartParams } from './task-start.js';
import { normalizeHost } from '../transfer/planner.js';
import { startHostOf } from '../hosts/this-machine-row.js';

export interface StartChoices {
  engine?: SessionEngine;
  model?: string;
  effort?: SessionEffort;
  mode?: SessionMode;
  create_cwd?: true;
  /** A person picked the folder (org-own-folder.ts). */
  cwd_chosen?: true;
  workspace?: { provider: string; inputs?: unknown };
  no_workspace?: true;
}

type Kept = Pick<Task, 'start_host' | 'start_choices' | 'workspace'>;

/** The kept host as a start names it, or undefined: one removed or turned off since is no choice any more. */
async function hostToName(task: Kept, host: string): Promise<string | undefined> {
  if (host === '__local__') return host;
  const { getConfig } = await import('../config-manager.js');
  const config = await getConfig();
  const entry = config.hosts?.[host];
  if (!entry || entry.enabled === false) return undefined;
  // This machine's own row: a workspace names this machine `__local__`, and its start must match it.
  return task.workspace && startHostOf(config, host) === undefined ? '__local__' : host;
}

/** The start at the place kept for the task, when it names none itself. */
export async function atKeptPlace<P extends Pick<SessionStartParams, 'host' | 'cwd' | 'cwdChosen'>>(task: Kept, params: P): Promise<P> {
  const at = task.start_host;
  if (!at || params.host !== undefined || params.cwd !== undefined ) return params;
  const host = await hostToName(task, at.host);
  if (host === undefined) return params;
  return { ...params, host, ...(at.cwd ? { cwd: at.cwd, ...(task.start_choices?.cwd_chosen ? { cwdChosen: true } : {}) } : {}) };
}

/** The start with everything kept for the task that it does not name itself. */
export async function withKeptStart(task: Kept, params: SessionStartParams): Promise<SessionStartParams> {
  const c = task.start_choices;
  const out = await atKeptPlace(task, params);
  if (!c) return out;
  const engineNamed = params.engine !== undefined || !!params.model;
  // These are about the folder: a start that names another place decides them itself.
  const placeNamed = params.host !== undefined || params.cwd !== undefined;
  const wsNamed = placeNamed || !!params.workspace || params.noWorkspace === true || params.createCwd === true || !!task.workspace;
  return {
    ...out,
    ...(!engineNamed && c.engine !== undefined ? { engine: c.engine } : {}),
    ...(!engineNamed && c.model ? { model: c.model } : {}),
    ...(!engineNamed && !params.effort && c.effort ? { effort: c.effort } : {}),
    ...(params.mode === undefined && c.mode ? { mode: c.mode } : {}),
    ...(!placeNamed && !params.workspace && c.create_cwd ? { createCwd: true } : {}),
    ...(!wsNamed && c.workspace ? { workspace: c.workspace } : {}),
    ...(!placeNamed && !params.workspace && c.no_workspace ? { noWorkspace: true } : {}),
  };
}

/**
 * The task fields that keep what `asked` named, or null when they hold it already. `host`: where the
 * start was to run, for one that named only its folder (a folder is a place only with its host).
 * `modeNamed`: false for a mode nobody named (the caller's ceiling set it).
 */
export function keptStartFields(cur: Kept, asked: SessionStartParams, host: string | undefined, modeNamed: boolean): Partial<Task> | null {
  let place: Task['start_host'];
  // A pod is asked for by its own record (Task.pod), and a selector is no machine.
  const named = asked.host !== undefined ? (/^(pod:|@)/.test(asked.host) ? undefined : asked.host) : asked.cwd !== undefined ? host : undefined;
  if (named !== undefined) {
    const at = normalizeHost(named);
    const was = cur.start_host?.host === at ? cur.start_host : undefined;
    if (!was || was.cwd !== asked.cwd) {
      const { cwd: _cwd, ...rest } = was ?? {};
      place = { ...rest, host: at, at: new Date().toISOString(), ...(asked.cwd !== undefined ? { cwd: asked.cwd } : {}) };
    }
  }
  const choices: StartChoices = {
    ...(asked.engine !== undefined ? { engine: asked.engine } : {}),
    ...(asked.model && asked.model !== 'default' ? { model: asked.model } : {}),
    ...(asked.effort ? { effort: asked.effort } : {}),
    ...(asked.mode && modeNamed ? { mode: asked.mode as SessionMode } : {}),
    ...(asked.createCwd ? { create_cwd: true as const } : {}),
    ...(asked.cwdChosen ? { cwd_chosen: true as const } : {}),
    ...(asked.workspace ? { workspace: asked.workspace } : {}),
    ...(asked.noWorkspace ? { no_workspace: true as const } : {}),
  };
  const next = Object.keys(choices).length ? choices : null;
  const changed = JSON.stringify(next) !== JSON.stringify(cur.start_choices ?? null);
  if (!place && !changed) return null;
  return { ...(place ? { start_host: place } : {}), ...(changed ? { start_choices: next } : {}) };
}

/** What stays of the choices when the task's place changes: those about the old folder go. */
export function choicesElsewhere(c: StartChoices | null | undefined): StartChoices | null {
  if (!c) return null;
  const { create_cwd: _c, cwd_chosen: _p, workspace: _w, no_workspace: _n, ...rest } = c;
  return Object.keys(rest).length ? rest : null;
}

/** The task has its session: nothing is kept for a next start. */
export function usedUpStart(cur: Kept): Partial<Task> {
  return { ...(cur.start_host ? { start_host: null } : {}), ...(cur.start_choices ? { start_choices: null } : {}) };
}
