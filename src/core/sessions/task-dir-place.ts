/**
 * The server's view of task directories (src/lib/task-dir.ts): which path a
 * task's directory has on a host, and making one on demand.
 *
 * The local host's daemon runs with this server's env and HOME, so the server
 * computes the local path itself. A remote host reports its own root in its
 * hello (`taskDirRoot`, task-dir-v1); until a connection has said so, its path
 * is unknown and callers name only `$WALNUT_TASK_DIR`.
 */
import os from 'node:os'
import path from 'node:path'
import { taskDirPath, taskDirRoot } from '../../lib/task-dir.js'
import { needCapability } from '../../providers/daemon-capability-need.js'

const isLocal = (host: string | null | undefined) => !host || host === '__local__'

/** Same home the local daemon resolves `~` with (WALNUT_HOME_OVERRIDE is a test's). */
export function localTaskDirRoot(env: NodeJS.ProcessEnv = process.env): string {
  return taskDirRoot(env, env.WALNUT_HOME_OVERRIDE || env.HOME || os.homedir())
}

/** The task's directory on a host, or null when that host has not told its root. */
export async function taskDirForHost(taskId: string, host?: string | null): Promise<string | null> {
  if (!taskId) return null
  let root: string | null = null
  try {
    // The daemon's own word first, for the local host too: a service daemon or
    // one adopted across a server restart may run with another env.
    const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
    root = getConnectedDaemonConnection(isLocal(host) ? '__local__' : host!)?.taskDirRoot ?? null
  } catch { /* no daemon module: tests, a replica */ }
  if (!root && isLocal(host)) root = localTaskDirRoot()
  return root ? taskDirPath(root, taskId) : null
}

export type EnsureTaskDirResult = { path: string; host: string } | { error: string; status: number }

/** Make the task's directory on a host (idempotent) and say where it is. */
export async function ensureTaskDirOnHost(taskId: string, host?: string | null): Promise<EnsureTaskDirResult> {
  if (isLocal(host)) {
    // Through the local daemon when it can (its root is the one sessions get),
    // else in-process with the same rules.
    try {
      const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
      const conn = getConnectedDaemonConnection('__local__')
      if (conn?.hasCapability?.('task-dir-v1')) {
        const { WALNUT_HOME } = await import('../../constants.js')
        const res = await conn.send('taskdir.ensure', { taskId, home: WALNUT_HOME }, 10_000) as { ok?: boolean; path?: unknown }
        if (res?.ok !== false && typeof res?.path === 'string') return { path: res.path, host: '__local__' }
      }
    } catch { /* fall through to in-process */ }
    const { ensureTaskDir } = await import('../../providers/task-dir-core.js')
    const { WALNUT_HOME } = await import('../../constants.js')
    const dir = await ensureTaskDir(localTaskDirRoot(), taskId, WALNUT_HOME)
    return dir ? { path: dir, host: '__local__' } : { error: 'the task directory could not be made on this host', status: 500 }
  }
  const { answersAsOwnServer } = await import('../leader/companion-own-server.js')
  if (await answersAsOwnServer(host)) {
    // The machine this server runs on, by the primary's name for it: made here, in the same root its
    // sessions get (the runtime they run on is this process's, with its HOME and env). No owner is
    // named: a directory a session's start made keeps its own, and the primary's next start stamps a new one.
    const { ensureTaskDir } = await import('../../providers/task-dir-core.js')
    const dir = await ensureTaskDir(localTaskDirRoot(), taskId)
    return dir ? { path: dir, host: host! } : { error: 'the task directory could not be made on this host', status: 500 }
  }
  const { getConfig } = await import('../config-manager.js')
  const { hostEntryOf } = await import('../../replica/self-host.js')
  const hostDef = hostEntryOf((await getConfig()).hosts, host!)
  if (!hostDef?.hostname) return { error: `unknown host ${host}`, status: 404 }
  const { link } = await import('../hosts/link.js')
  const { boundHostRead } = await import('../hosts/remote-read-bound.js')
  return boundHostRead(host!, async () => {
    const conn = await link(host!)
    if (!conn.hasCapability || !needCapability(conn as Parameters<typeof needCapability>[0], 'task-dir-v1')) return { error: `the Walnut server on ${host} is too old for task directories; it updates on the next session start`, status: 409 }
    const { WALNUT_HOME } = await import('../../constants.js')
    const res = await conn.send('taskdir.ensure', { taskId, home: WALNUT_HOME }) as { ok?: boolean; path?: unknown; error?: string }
    return res?.ok !== false && typeof res?.path === 'string'
      ? { path: res.path, host: host! }
      : { error: res?.error || 'the host did not make the task directory', status: 502 }
  })
}

/**
 * The folder a local start uses when the task, its parents and its project name none:
 * the task's own directory, made now. It used to be `memory/projects/<project>/`, which
 * left an empty folder in the user's memory tree for every project a session ever
 * started in, test runs' projects included (2026-10-31: "zz test heron 141057" and
 * twenty more on the Memory page). tests/core/memory-tree-writers.test.ts keeps every
 * start path off the memory tree.
 */
export async function localFallbackFolder(taskId: string): Promise<string> {
  const made = await ensureTaskDirOnHost(taskId, '__local__')
  if ('error' in made) throw new Error(`Task ${taskId} has no folder and its task directory could not be made: ${made.error}`)
  return made.path
}

/**
 * A folder a session got only because its task named none: a task's own directory
 * or, for sessions started before 2026-10-31, a project's memory folder. Nobody picks
 * it again: another task never takes it over (a worker filed by a lead in its own
 * directory would work in the lead's), and the launcher never offers it as a
 * frequent directory.
 */
export async function isFallbackFolder(cwd: string, host: string | null | undefined): Promise<boolean> {
  const { PROJECTS_MEMORY_DIR } = await import('../../constants.js')
  const local = isLocal(host)
  if (local && isMemoryProjectFolder(cwd, PROJECTS_MEMORY_DIR)) return true
  const probe = await taskDirForHost('probe', local ? '__local__' : host).catch(() => null)
  return !!probe && path.posix.dirname(cwd.replace(/\/+$/, '')) === path.posix.dirname(probe)
}

/** The same test with no daemon to ask, for this Mac only (a synchronous reader). */
export function isLocalFallbackFolder(cwd: string, projectsMemoryDir: string): boolean {
  if (isMemoryProjectFolder(cwd, projectsMemoryDir)) return true
  return path.dirname(cwd.replace(/\/+$/, '')) === localTaskDirRoot()
}

/** The tree itself or one project's folder in it; a folder the user keeps deeper is theirs. */
function isMemoryProjectFolder(cwd: string, projectsMemoryDir: string): boolean {
  const c = cwd.replace(/\/+$/, '')
  return c === projectsMemoryDir || path.dirname(c) === projectsMemoryDir
}

/**
 * A session whose folder is its task's own directory gets that directory back when
 * the sweep removed it (task-dir-sweep.ts, 7 days after completion): the CLI keeps
 * the conversation under the path, not inside the folder, so the same path resumes
 * it. Any other gone folder stays gone (folder-gone.ts). True when it was remade.
 */
export async function restoreOwnTaskDir(taskId: string, cwd: string, host: string | null | undefined): Promise<boolean> {
  return (await remakeOwnTaskDir(taskId, cwd, host)) === 'made'
}

/**
 * restoreOwnTaskDir with the reason: 'made' (it was gone and is made again), 'skip' (not the task's own
 * directory, or there already), 'later' (the host refused it for now: a full disk, a host that does not
 * answer; the delivery clock tries again) or 'never' (the host cannot make one: unknown, or a daemon too
 * old for task directories).
 */
export async function remakeOwnTaskDir(taskId: string, cwd: string, host: string | null | undefined): Promise<'made' | 'skip' | 'later' | 'never'> {
  if (!taskId || !cwd) return 'skip'
  if (await ownTaskDirPlace(taskId, cwd, host) !== 'self') return 'skip'
  if (isLocal(host)) {
    const fsp = await import('node:fs/promises')
    if (await fsp.access(cwd).then(() => true, () => false)) return 'skip'
  }
  let thrown: unknown
  const made = await ensureTaskDirOnHost(taskId, host).catch((err: unknown) => {
    thrown = err
    return { error: err instanceof Error ? err.message : String(err), status: 500 }
  })
  if (!('error' in made)) return 'made'
  // Said, never swallowed: on 2026-12-07 a full disk on a dev host refused it, and the message
  // read only "Working directory no longer exists" (the clock tries again, folder-wait.ts).
  const { log } = await import('../../logging/index.js')
  const { hostReadFailureLevel } = await import('../hosts/remote-read-bound.js')
  // A host that is away is info (its link says so already); a host that refused it is a warning.
  log.session[hostReadFailureLevel(thrown)]('task directory: could not make it again', { taskId, host: host ?? '__local__', cwd, error: made.error, status: made.status })
  return made.status === 404 || made.status === 409 ? 'never' : 'later'
}

/**
 * Where `cwd` sits in task `taskId`'s own directory on `host`: 'self' (the directory itself),
 * 'inside' (a folder in it, such as a clone the session made there) or null (elsewhere, or the
 * host has not told its root). Both kinds Walnut brings back by itself when the directory is gone
 * (folder-gone.ts): the directory is made again, and a session whose folder was inside it goes on in
 * the directory. Compared segment by segment: `<id>-old` is not inside `<id>`.
 */
export async function ownTaskDirPlace(taskId: string | null | undefined, cwd: string | null | undefined, host: string | null | undefined): Promise<'self' | 'inside' | null> {
  if (!taskId || !cwd) return null
  const own = await taskDirForHost(taskId, host).catch(() => null)
  return own ? taskDirPlaceOf(own, cwd) : null
}

/** The pure half of ownTaskDirPlace. */
export function taskDirPlaceOf(own: string, cwd: string): 'self' | 'inside' | null {
  const o = path.posix.normalize(own).replace(/\/+$/, '')
  const c = path.posix.normalize(cwd).replace(/\/+$/, '')
  if (!o || !c.startsWith('/')) return null
  if (c === o) return 'self'
  return c.startsWith(`${o}/`) ? 'inside' : null
}
