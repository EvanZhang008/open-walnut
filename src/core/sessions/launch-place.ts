/**
 * Which recorded folder a start on a host may take when it names none (2026-10-31: a
 * lead on the Mac created a task with host "clouddev" and no cwd; the start took the
 * lead's Mac folder through the parent chain and died on "Working directory no longer
 * exists on clouddev: /Users/...").
 *
 * A folder rides only to the host it lives on:
 *   - a task's (or an ancestor's) cwd recorded with its host (Task.cwd_host, written with every
 *     write of the folder since 2026-12-19, sessions/folder-record.ts) lives on that host;
 *   - a cwd recorded with none (an older row, a folder a person picked) lives on the host one of
 *     that task's sessions ran in it; a cwd no session ran in yet lives on this Mac (the machine
 *     the server runs on) when the folder is here and the other host lacks it, else on the
 *     project's default host, or on the named host when that folder exists there (a cwd
 *     someone set for it before any session ran);
 *   - a project's `default_cwd` lives on `default_host`.
 * A known host replaces only the guess of where sessions ran: the same path on another host
 * still counts there (a checkout at one path on both), as it always did.
 * 2026-11-16: the Walnut project's default_host moved from the Mac to clouddev, and two
 * tasks made days before, still waiting for a start, kept the Mac checkout as their cwd.
 * Read as a folder on the (new) default host, both starts died on "Working directory no
 * longer exists on clouddev". A folder missing everywhere still counts as the default
 * host's, so its start fails loudly (or create_cwd makes it) instead of moving elsewhere.
 * A start that names another host takes neither: it runs in the task's own directory
 * there (the host's daemon makes it), never in a path from another machine.
 *
 * Every place that fills a launch cwd from the record goes through here; the ratchet
 * tests/core/sessions/launch-place-ratchet.test.ts fails on a new one that does not.
 */
import { normalizeHost } from '../transfer/planner.js';
import type { Task } from '../types.js';
import { macToolsMustLeave } from '../hosts/mac-tools-place.js';

const LOCAL = '__local__';

type Chain = Pick<Task, 'id' | 'project' | 'cwd' | 'cwd_host' | 'parent_task_id' | 'workspace'>;
/** A recorded place (task-start.ts recordedPlace): `host` set with `workspace` is a ready workspace's,
 *  set without it the folder's recorded host (Task.cwd_host), absent an older row's unknown one. */
type Place = { cwd: string; ownerId: string; host?: string; workspace?: true };
/**
 * The host a plain recorded folder was recorded with, or undefined: an older row, a workspace (its
 * host is its own), or a host no longer configured or turned off (the folder's host is then not
 * known, and the start finds one as for an older row instead of failing on a host that is gone).
 */
async function recordedHost(place: Place): Promise<string | undefined> {
  const h = place.workspace ? undefined : place.host || undefined;
  if (!h || h === LOCAL) return h;
  try {
    const entry = (await (await import('../config-manager.js')).getConfig()).hosts?.[h];
    return entry && entry.enabled !== false ? h : undefined;
  } catch {
    return h;
  }
}

/** The host a session of task `ownerId` last ran in `cwd` (or below it); undefined when none did. */
async function hostWhereRan(ownerId: string, cwd: string): Promise<string | undefined> {
  try {
    const { getSessionsForTask } = await import('../session-tracker.js');
    const dir = cwd.replace(/\/+$/, '');
    const ran = (await getSessionsForTask(ownerId))
      .filter((s) => s.cwd && (s.cwd === dir || s.cwd.startsWith(`${dir}/`)))
      .sort((a, b) => (b.lastActiveAt ?? b.startedAt ?? '').localeCompare(a.lastActiveAt ?? a.startedAt ?? ''));
    if (ran[0]) return normalizeHost(ran[0].host);
  } catch { /* no session store: nothing ran */ }
  return undefined;
}

/** The host `cwd` (recorded on task `ownerId`) lives on: where its sessions ran in it, else the project's default host. */
export async function hostOfRecordedCwd(ownerId: string, cwd: string, defaultHost: string | undefined): Promise<string> {
  return (await hostWhereRan(ownerId, cwd)) ?? normalizeHost(defaultHost);
}

/** Where a recorded folder lives: its recorded host, else where its sessions ran in it, else the project's default host. */
async function hostOfPlace(place: Place, defaultHost: string | undefined): Promise<string> {
  return (await recordedHost(place)) ?? await hostOfRecordedCwd(place.ownerId, place.cwd, defaultHost);
}

/** Whether a recorded folder (task `ownerId`'s, no workspace) is a place on `host`. */
async function recordLivesOn(place: Place, host: string | undefined, defaultHost: string | undefined): Promise<boolean> {
  const h = normalizeHost(host);
  // Its recorded host, else the guess from where its sessions ran.
  const ran = (await recordedHost(place)) ?? await hostWhereRan(place.ownerId, place.cwd);
  // Where its sessions ran, or the same path on `host`.
  if (ran !== undefined) return ran === h || (await folderOnHost(h, place.cwd)) === true;
  // No session ran in it yet: a folder on this Mac belongs here unless `host` has it too.
  if (h !== LOCAL && (await folderOnHost(LOCAL, place.cwd)) === true) return (await folderOnHost(h, place.cwd)) === true;
  // The default host's, or a folder set by hand on `host`.
  return normalizeHost(defaultHost) === h || (await folderOnHost(h, place.cwd)) === true;
}

/**
 * The task's recorded cwd (its own, else the nearest ancestor's in the same project,
 * a ready workspace first), when it lives on `host`; undefined otherwise.
 */
export async function recordedCwdOnHost(task: Chain, host: string | undefined, defaultHost: string | undefined): Promise<string | undefined> {
  const { recordedPlace } = await import('./task-start.js');
  const place = await recordedPlace(task);
  if (!place) return undefined;
  // A ready workspace names its own host (workspaceStartPlace).
  if (place.workspace && place.host) return place.host === normalizeHost(host) ? place.cwd : undefined;
  return await recordLivesOn(place, host, defaultHost) ? place.cwd : undefined;
}

type ExistsProbe = (host: string, dir: string) => Promise<boolean | undefined>;
let existsProbe: ExistsProbe | null = null;
/** Test seam: whether a folder exists on a host. */
export function __setFolderExistsForTesting(p: ExistsProbe | null): void { existsProbe = p; }

const probed = new Map<string, { at: number; is: boolean }>();
/**
 * Whether `dir` is a folder on `host`: on this Mac a stat; elsewhere asked of the host's daemon
 * within 3 s, a folder found kept 30 s (one start resolves its place several times); undefined when it
 * cannot say.
 */
async function folderOnHost(host: string | undefined, dir: string): Promise<boolean | undefined> {
  const h = normalizeHost(host);
  if (existsProbe) return existsProbe(h, dir);
  if (h === LOCAL) {
    try { return (await import('node:fs')).statSync(dir).isDirectory(); } catch { return false; }
  }
  const key = `${h}\0${dir}`;
  const hit = probed.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.is;
  let is: boolean | undefined;
  try {
    const { DaemonFileReader } = await import('../daemon-file-reader.js');
    let timer: ReturnType<typeof setTimeout> | undefined;
    is = await Promise.race([
      new DaemonFileReader(h).stat(dir).then((st) => !!st),
      new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), 3_000); timer.unref?.(); }),
    ]);
    if (timer) clearTimeout(timer);
  } catch {
    is = undefined;
  }
  // Only a folder found is kept: one made a moment later, or a host back from a reconnect, is asked again.
  if (is) { if (probed.size > 500) probed.clear(); probed.set(key, { at: Date.now(), is }); }
  return is;
}

/**
 * An ancestor's recorded folder gives way to the session that creates the task when
 * that session runs on another host (2026-11-05: a worker on clouddev created a review
 * task; its lead's Mac folder came down the parent chain, the start took the Mac, and
 * load placement sent it to another Mac without the brief the worker wrote on clouddev).
 * The task's own folder, and a ready workspace, never give way; nor does a folder on the
 * Mac for work that needs the Mac's tools (`macTools`; on a server that is no Mac its own machine
 * has none, hosts/mac-tools-place.ts), or a folder the task names a path in (`paths`): the work is
 * about that folder's files. An ancestor's folder recorded with its host is still an ancestor's:
 * it gives way by the same rule, its recorded host in place of the guess.
 */
export async function ancestorFolderYields(
  task: Chain, callerHost: string | undefined, defaultHost: string | undefined,
  opts: { macTools?: boolean; paths?: readonly string[] } = {},
): Promise<boolean> {
  const { recordedPlace } = await import('./task-start.js');
  const place = await recordedPlace(task);
  if (!place || place.ownerId === task.id || (place.workspace && place.host)) return false;
  const dir = place.cwd.replace(/\/+$/, '');
  if (opts.paths?.some((p) => p === dir || p.startsWith(`${dir}/`))) return false;
  const lives = await hostOfPlace(place, defaultHost);
  if (lives === normalizeHost(callerHost)) return false;
  return !(opts.macTools && lives === '__local__' && !macToolsMustLeave(lives));
}

/**
 * Where a start that names no host runs from the record: the folder, and the host when the record
 * names one (a ready workspace, or a folder recorded with its host: a task moved to another host
 * starts there again). A start of a folder recorded with no host (an older row) runs on the
 * project's default host, so such a folder that is not a place there (it lives on this Mac, or its
 * sessions ran on another host, and the default host lacks it) gives way: the caller's place or the
 * project's default_cwd applies. A folder missing everywhere stays, so its start fails loudly or
 * create_cwd makes it.
 */
export async function unnamedStartPlace(task: Chain, defaultHost: string | undefined): Promise<{ cwd: string; host?: string } | undefined> {
  const { recordedPlace } = await import('./task-start.js');
  const place = await recordedPlace(task);
  if (!place) return undefined;
  if (place.workspace && place.host) return { cwd: place.cwd, host: place.host };
  // A known host other than the default one is where the folder is: the start goes there. On the
  // default host it is the start's own host, as for an older row (no host to name).
  const known = await recordedHost(place);
  if (known) return known === normalizeHost(defaultHost) ? { cwd: place.cwd } : { cwd: place.cwd, host: known };
  return await recordLivesOn(place, defaultHost, defaultHost) ? { cwd: place.cwd } : undefined;
}

/** The project's default_cwd, when the start runs on its default_host. */
export function defaultCwdOnHost(meta: { default_cwd?: string; default_host?: string } | null | undefined, host: string | undefined): string | undefined {
  if (!meta?.default_cwd) return undefined;
  return normalizeHost(meta.default_host) === normalizeHost(host) ? meta.default_cwd : undefined;
}
