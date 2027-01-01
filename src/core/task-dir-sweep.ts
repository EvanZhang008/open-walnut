/**
 * Cleanup of task directories (src/lib/task-dir.ts), split by who knows what:
 * this server knows which tasks are done, each host's daemon knows what is in
 * its directories. Every few hours, for every connected daemon with
 * task-dir-v1 (the local one included), the server lists that host's task
 * directories, picks the ones whose task is done with them, and asks the host
 * to remove those; the host keeps any that hold unmerged work or a live
 * session (src/providers/task-dir-core.ts removeTaskDirs).
 *
 * Done with = the task completed at least the keep days ago (default 7,
 * WALNUT_TASK_DIR_KEEP_DAYS) and no session used the directory since then; or
 * the task is gone from this Walnut, the directory was made by this Walnut
 * (its marker names this data home) and nobody used it for 30 days. A reopened
 * task is not complete, so its directory stays.
 *
 * Before that, a day after completion (WALNUT_TASK_DIR_PRUNE_DAYS, 0 = off),
 * a host with task-dir-prune-v1 prunes it: its clean, pushed clones and its
 * untracked build output go, the rest waits for the whole-directory rule
 * (task-dir-core.ts pruneTaskDirs). Once per use: a directory pruned since its
 * last use is not asked again.
 *
 * And whatever the phase, running or not, a directory loses the build output
 * nobody touched for 2 days (WALNUT_TASK_DIR_BUILD_IDLE_DAYS, 0 = off; 6 hours
 * while this machine's disk is low, or under its everyday free target,
 * taskDirFreeTargetBytes, where a directory in use keeps the 2 days) on a host
 * with task-dir-prune-builds-v1: node_modules,
 * Xcode's rebuildable folders, ignored dist, a Cargo target, never a repo, a
 * file of its own, or a build folder near what a process has open, a live
 * session's directory included (task-dir-core.ts pruneTaskBuilds). 2026-11-08: open tasks held 70 of the 74
 * GB of task directories on the Mac, which filled to 99%, because only a
 * finished task was ever pruned. Once per use too (`buildsPrunedAt`).
 *
 * An open task, its session running or not, loses the clones it no longer uses (a day untouched,
 * 6 hours while this machine's disk is low; WALNUT_TASK_DIR_REPO_IDLE_DAYS, 0 = off) on a host with
 * task-dir-prune-repos-v1: never its latest clone, one with work of its own, one holding a folder
 * its sessions work in, or one a process has a file in (task-dir-core.ts pruneOpenTaskRepos).
 *
 * A clone that stays for its own work (a commit nobody landed, a change nobody committed), and an open
 * task's latest one after 3 idle days, gives its files back and keeps that work, on a host with
 * task-dir-park-v1 (task-dir-park.ts; WALNUT_TASK_DIR_PARK_LATEST_DAYS, 0 = off). And a task's own
 * files untouched for a day are kept compressed by macOS, content and name as they were, on a host
 * with task-dir-pack-files-v1 (task-dir-pack.ts; WALNUT_TASK_DIR_PACK_IDLE_DAYS, 0 = off). 2027-01-01:
 * 24 GB stood in the Mac's task directories, 7 of it files of clones kept for a few commits each and
 * 16 of it plain files no rule covered.
 *
 * While the disk is low, an open task whose own directory is over a limit is
 * told to clear it (task-dir-size-notice.ts): run folders and data copies are
 * the task's to judge, so nothing of them is deleted here.
 *
 * A low disk is this machine's, so a low-disk round (the disk alarm's auto-fix, the hourly round while it
 * lasts) sweeps this machine alone and never waits for a round over the other hosts (2026-12-22: the
 * alarm's fix ran 24 minutes, 49 seconds of them here and the rest on hosts whose disks were not low).
 *
 * Every round also packs the older copies of threads (org/thread-copies-file.ts), and compresses the data home's old ad-hoc copies (data-copy-compact.ts):
 * kept losslessly, never deleted.
 *
 * One sweep command at a time per host, each within a time budget (task-dir-sweep-gate.ts): the
 * leader names `budgetMs` and waits that plus a margin; the host stops at a checkpoint when it is
 * spent and answers what it did, the rest (`unfinished`) asked again next round, the least recently
 * looked at first (the markers' checked stamps). A host still running an earlier one answers
 * `sweep_busy` and is skipped this round; after a step that timed out, no later step goes to that
 * host this round, and a host without the gate is left alone a while (2026-12-12: commands 20
 * minutes long on a dev host were sent again every round while they still ran there).
 *
 * Primary only: a replica (the cloud companion) holds a copy of the tasks and
 * must not decide over host files. An ephemeral server sweeps only its own
 * local daemon, whose root sits in its temp dir.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { log } from '../logging/index.js'
import { taskDirBuildIdleDays, taskDirFreeTargetBytes, taskDirKeepDays, taskDirLowDiskFloorBytes, taskDirPackIdleDays, taskDirParkLatestDays, taskDirPruneDays, taskDirRepoIdleDays, xcodeCacheIdleHours } from '../lib/task-dir.js'
import { heldRoomBytes } from './wake-reserve.js'
import type { TaskDirEntry, RemoveResult, PruneResult, PackFilesResult, BorrowsUnknown } from '../providers/task-dir-core.js'

const DAY_MS = 86_400_000
const FIRST_SWEEP_MS = 15 * 60_000
const SWEEP_EVERY_MS = 6 * 60 * 60_000
const ABSENT_TASK_DAYS = 30
const LOW_DISK_CHECK_MS = 5 * 60_000
const LOW_DISK_SWEEP_MS = 60 * 60_000
/** How long a host may work on one sweep command (task-dir-sweep-gate.ts budgetMs), and the wait for its answer past that. */
export const SWEEP_BUDGET_MS: Readonly<Record<string, number>> = {
  'taskdir.remove': 120_000, 'taskdir.prune': 240_000, 'taskdir.pruneBuilds': 240_000, 'taskdir.pruneRepos': 240_000, 'taskdir.packFiles': 240_000, 'taskdir.pruneCaches': 240_000,
}
export const SWEEP_ANSWER_MARGIN_MS = 60_000
/** A host without task-dir-sweep-gate-v1 whose sweep command timed out may still run it: left alone this long. */
export const OLD_HOST_SWEEP_WAIT_MS = 2 * 60 * 60_000

/** Per host: when a sweep command there last timed out (the leader's own record; a host with the gate refuses an overlap itself). */
const sweepTimedOutAt = new Map<string, number>()
/** The hosts a round is sweeping now, each with when that ends: one round per host at a time, whoever calls. */
const hostsSweeping = new Map<string, Promise<void>>()
/** Tests: forget the per-host records. */
export function resetSweepHostState(): void { sweepTimedOutAt.clear(); hostsSweeping.clear() }

/** The ids in the order a host should look at them: never looked at first, then the longest ago. */
function leastRecentlyChecked(ids: string[], dirs: TaskDirEntry[], stamp: (d: TaskDirEntry) => string | undefined): string[] {
  const at = new Map(dirs.map((d) => [d.taskId, ms(stamp(d))]))
  return [...ids].sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0))
}

export interface TaskStateForSweep { id: string; phase: string; completed_at?: string; phase_changed_at?: string; updated_at?: string; session_id?: string; org_role?: string }

const ms = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : 0
}

/** The task ids whose directories may go (the host still checks each for unmerged work). */
export function pickRemovable(
  dirs: TaskDirEntry[],
  tasks: Map<string, TaskStateForSweep>,
  opts: { now: number; keepDays: number; home: string },
): string[] {
  const out: string[] = []
  for (const d of dirs) {
    const lastUsed = Math.max(ms(d.lastUsedAt), ms(d.createdAt), d.mtimeMs || 0)
    const task = tasks.get(d.taskId)
    if (task) {
      if (task.phase !== 'COMPLETE') continue
      const doneAt = ms(task.completed_at) || ms(task.phase_changed_at) || ms(task.updated_at)
      if (!doneAt) continue
      const keepMs = opts.keepDays * DAY_MS
      if (opts.now - doneAt >= keepMs && opts.now - lastUsed >= keepMs) out.push(d.taskId)
    } else if (d.home && d.home === opts.home && opts.now - lastUsed >= ABSENT_TASK_DAYS * DAY_MS) {
      out.push(d.taskId)
    }
  }
  return out
}

/** The task ids whose directories may be pruned now: done a day, unused a day, not pruned since that use, not removed this round (one the removal kept for its work is pruned). `park`: one pruned before its clones could be parked is asked once more. */
export function pickPrunable(
  dirs: TaskDirEntry[],
  tasks: Map<string, TaskStateForSweep>,
  opts: { now: number; pruneDays: number; removed: ReadonlySet<string>; park?: boolean },
): string[] {
  if (!(opts.pruneDays > 0)) return []
  const waitMs = opts.pruneDays * DAY_MS
  const out: string[] = []
  for (const d of dirs) {
    if (opts.removed.has(d.taskId)) continue
    const task = tasks.get(d.taskId)
    if (!task || task.phase !== 'COMPLETE') continue
    const doneAt = ms(task.completed_at) || ms(task.phase_changed_at) || ms(task.updated_at)
    const lastUsed = Math.max(ms(d.lastUsedAt), ms(d.createdAt), d.mtimeMs || 0)
    if (!doneAt || opts.now - doneAt < waitMs || opts.now - lastUsed < waitMs) continue
    if (ms(d.prunedAt) >= lastUsed && (!opts.park || ms(d.parkedAt) >= lastUsed)) continue
    out.push(d.taskId)
  }
  return out
}

/**
 * The task ids whose build output alone the host should look at now: not
 * build-pruned since their last use, not removed or fully pruned this round.
 * Every phase counts, a running task's too (an open task rebuilds what it
 * needs); the host keeps any build folder changed within the idle time and
 * whatever lies on the way of a live session (`idleBefore`, pruneTaskBuilds).
 * A directory of a task this Walnut does not know counts only when this
 * Walnut made it.
 */
export function pickBuildPrunable(
  dirs: TaskDirEntry[],
  tasks: Map<string, TaskStateForSweep>,
  opts: { now: number; idleDays: number; home: string; skip: ReadonlySet<string> },
): string[] {
  if (!(opts.idleDays > 0)) return []
  const out: string[] = []
  for (const d of dirs) {
    if (opts.skip.has(d.taskId)) continue
    if (!tasks.has(d.taskId) && !(d.home && d.home === opts.home)) continue
    const lastUsed = Math.max(ms(d.lastUsedAt), ms(d.createdAt), d.mtimeMs || 0)
    if (ms(d.buildsPrunedAt) >= lastUsed) continue
    out.push(d.taskId)
  }
  return out
}

/**
 * The OPEN tasks whose idle clones the host should look at now (task-dir-prune-repos-v1): known
 * to this Walnut, not complete (a finished task's clones go by pickPrunable), not removed this
 * round. The host keeps the task's latest clone, any with work of its own, one touched since
 * idleBefore, one holding a folder its sessions work in and one a process has a file in
 * (task-dir-core.ts pruneOpenTaskRepos). 2026-12-12:
 * open tasks held 70 clones, about 18 GB, on the Mac, and only a finished task's were removed.
 */
export function pickRepoPrunable(
  dirs: TaskDirEntry[],
  tasks: Map<string, TaskStateForSweep>,
  opts: { now: number; idleDays: number; skip: ReadonlySet<string> },
): string[] {
  if (!(opts.idleDays > 0)) return []
  // Looked at once per idle period: a clone kept for its work is not checked again every round.
  const since = opts.now - opts.idleDays * DAY_MS
  return dirs.filter((d) => !opts.skip.has(d.taskId) && tasks.has(d.taskId) && tasks.get(d.taskId)!.phase !== 'COMPLETE'
    && ms(d.reposPrunedAt) <= since).map((d) => d.taskId)
}

/**
 * The task ids whose own files the host should look at now (task-dir-pack-files-v1), any phase: once
 * per idle period, and a finished task's no more once a whole pass took in its last use. An
 * open task's sessions write in folders below without the directory's own time moving. A directory of a task this Walnut does not know counts only when this Walnut made it.
 */
export function pickPackable(
  dirs: TaskDirEntry[],
  tasks: Map<string, TaskStateForSweep>,
  opts: { now: number; idleDays: number; home: string; skip: ReadonlySet<string> },
): string[] {
  if (!(opts.idleDays > 0)) return []
  const idleMs = opts.idleDays * DAY_MS
  return dirs.filter((d) => {
    if (opts.skip.has(d.taskId) || (!tasks.has(d.taskId) && !(d.home && d.home === opts.home))) return false
    const lastUsed = Math.max(ms(d.lastUsedAt), ms(d.createdAt), d.mtimeMs || 0)
    return ms(d.filesPackedAt) <= opts.now - idleMs && (tasks.get(d.taskId)?.phase !== 'COMPLETE' || ms(d.filesPackedTo) <= lastUsed + DAY_MS)
  }).map((d) => d.taskId)
}

/** The folders the task's recorded sessions work in, any host (one on another host matches no path here). */
async function sessionFolders(taskId: string): Promise<string[]> {
  const { getSessionsForTask } = await import('./session-tracker.js')
  return [...new Set((await getSessionsForTask(taskId)).map((r) => r.cwd).filter((c): c is string => typeof c === 'string' && c.length > 0))]
}

type SweepConn = { host: string; hasCapability?: (c: string) => boolean; send: (cmd: string, p?: Record<string, unknown>, t?: number) => Promise<unknown> }

export type SweepRow = { host: string } & Partial<RemoveResult> & { pruned?: PruneResult['pruned']; buildsPruned?: PruneResult['pruned']; reposPruned?: PruneResult['pruned']; toldSize?: string[]; /** Checkouts whose files were put away. */ parked?: Array<{ taskId: string; repos: NonNullable<PruneResult['pruned'][number]['parked']> }>; filesPacked?: PackFilesResult['packed']; cachesPruned?: { files: number; bytes: number }; workspaceBuilds?: number; /** Steps that failed, were cut short or never ran: what the row says is not all there was. */ notFinished?: string[]; /** What a step left alone because it is in use: nothing went wrong. */ leftAlone?: string[] }

/**
 * The highest built-in line of an alarm on free space whose auto-fix is this sweep (disk.free:
 * 30, in GiB like its metric), as bytes; 0 when there is none. Overrides are not read (localDiskLow).
 */
export async function sweepAlarmLineBytes(): Promise<number> {
  const { BUILTIN_ALARMS } = await import('./health-monitor/alarms.js')
  const lines = BUILTIN_ALARMS
    .filter((a) => a.action.autoFix === 'disk-sweep' && a.metric === 'disk.free_gb' && a.comparison === '<')
    .map((a) => a.threshold)
  return lines.length > 0 ? Math.max(...lines) * 1024 ** 3 : 0
}

/** An alarm whose auto-fix is this sweep (alarms.ts `disk-sweep`, disk.free) rings now. */
export async function sweepAlarmRinging(isRinging?: (alarmId: string) => boolean): Promise<boolean> {
  const { allAlarms } = await import('./health-monitor/alarms.js')
  const ringing = isRinging ?? (await import('./health-monitor/index.js')).alarmRinging
  return allAlarms().some((a) => a.action.autoFix === 'disk-sweep' && ringing(a.id))
}

/**
 * This machine's disk is low: free space under the floor new work already moves away at or
 * under the built-in line of an alarm whose auto-fix is this sweep (disk.free, 30 GB), the
 * watermark says so, or such an alarm rings. The disk alarm's line sits above the sweep's own
 * floor (20 GB, taskDirLowDiskFloorBytes): read alone, the floor left the sweep calm while the
 * alarm rang, so its auto-fix freed nothing (2026-11-18, 29 GB free, 0.0 GB freed). And the
 * alarm's line can be lowered to quiet its cards (25 GB since 2026-11-21, against deploys'
 * swings): ringing alone then left 25 to 30 GB unswept (2026-12-05, 139 minutes under 30 GB,
 * no low-disk round). The built-in line is read, never the override: an override changes when
 * the user is told, not when Walnut frees what it can rebuild.
 */
export async function localDiskLow(
  statfs: (dir: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }> = (d) => fsp.statfs(d),
  ringing: () => Promise<boolean> = () => sweepAlarmRinging(),
  heldRoom: (dir: string) => Promise<number> = heldRoomBytes,
): Promise<boolean> {
  try {
    const { getDiskWatermarkState } = await import('./disk-watermark.js')
    if (getDiskWatermarkState().level !== 'ok') return true
  } catch { /* not measured yet */ }
  try {
    if (await ringing()) return true
  } catch { /* no monitor here */ }
  try {
    const { WALNUT_HOME } = await import('../constants.js')
    const f = await statfs(WALNUT_HOME)
    return Number(f.bavail) * Number(f.bsize) + await heldRoom(WALNUT_HOME) < Math.max(taskDirLowDiskFloorBytes(process.env), await sweepAlarmLineBytes())
  } catch { return false }
}

/**
 * This machine's free space is under its everyday target (taskDirFreeTargetBytes, 45 GiB and at
 * most a tenth of the disk): rebuildable build output and clean clones go after 6 idle hours, as on
 * a low disk, while nothing else hurries and nobody is told.
 */
export async function localUnderFreeTarget(
  statfs: (dir: string) => Promise<{ bavail: number | bigint; bsize: number | bigint; blocks: number | bigint }> = (d) => fsp.statfs(d),
  heldRoom: (dir: string) => Promise<number> = heldRoomBytes,
): Promise<boolean> {
  try {
    const { WALNUT_HOME } = await import('../constants.js')
    const f = await statfs(WALNUT_HOME)
    return Number(f.bavail) * Number(f.bsize) + await heldRoom(WALNUT_HOME) < taskDirFreeTargetBytes(process.env, Number(f.blocks) * Number(f.bsize))
  } catch { return false }
}

/** One round over every connected host. Returns per-host results (tests read them). */
export async function sweepTaskDirsOnce(deps?: {
  conns?: SweepConn[]
  loadTasks?: (ids: string[]) => Promise<TaskStateForSweep[]>
  now?: number
  /** This machine's disk is low: the local host's idle wait shortens (default: the disk watermark). */
  lowDisk?: boolean
  /** This machine alone (a low-disk round); a round sweeping it now is waited for, never skipped. */
  localOnly?: boolean
  /** This machine's free space is under its everyday target (default: measured, unless the test names lowDisk). */
  underTarget?: boolean
  /** This machine's free bytes as the size notice reads them (tests); measured when absent. */
  freeBytes?: number | null
  /** Delivers a size notice to a task (tests); default its session (task-dir-size-notice.ts). */
  tellTask?: (task: TaskStateForSweep, text: string, messageId: string) => Promise<void>
  noticeFile?: string
  orgOn?: boolean
  /** The folders a task's recorded sessions work in (tests); default the session store. */
  sessionFolders?: (taskId: string) => Promise<string[]>
}): Promise<SweepRow[]> {
  const { WALNUT_HOME, IS_EPHEMERAL } = await import('../constants.js')
  let conns = deps?.conns
  if (!conns) {
    const { listConnectedDaemonsByHost } = await import('../providers/daemon-connection.js')
    conns = [...listConnectedDaemonsByHost().values()].map((list) => list[0]).filter(Boolean) as unknown as SweepConn[]
  }
  const loadTasks = deps?.loadTasks ?? (async (ids: string[]) => {
    const { listTasksByIds } = await import('./task-manager.js')
    return await listTasksByIds(ids) as TaskStateForSweep[]
  })
  const keepDays = taskDirKeepDays(process.env)
  const lowDisk = deps?.lowDisk ?? await localDiskLow()
  const underTarget = deps?.underTarget ?? (deps?.lowDisk !== undefined ? false : await localUnderFreeTarget())
  const results: SweepRow[] = []
  // This machine first: its disk is the one Walnut runs on, and a round over slow hosts can take half an hour.
  for (const conn of [...conns].sort((a, b) => Number(b.host === '__local__') - Number(a.host === '__local__'))) {
    if ((IS_EPHEMERAL || deps?.localOnly) && conn.host !== '__local__') continue
    if (!conn.hasCapability?.('task-dir-v1')) continue
    // Waited for first: that round may leave a timeout behind, read below.
    if (deps?.localOnly) while (hostsSweeping.has(conn.host)) await hostsSweeping.get(conn.host)
    const gated = conn.hasCapability?.('task-dir-sweep-gate-v1') === true
    const timedOut = sweepTimedOutAt.get(conn.host)
    const nowMs = deps?.now ?? Date.now()
    if (hostsSweeping.has(conn.host)) { log.session.info('task dir sweep skipped: a round sweeps this host now', { host: conn.host }); continue }
    if (!gated && timedOut !== undefined && nowMs - timedOut < OLD_HOST_SWEEP_WAIT_MS) {
      log.session.info('task dir sweep skipped: an earlier sweep command may still run there', { host: conn.host, timedOutAt: new Date(timedOut).toISOString() })
      continue
    }
    let sweptHere = (): void => {}
    hostsSweeping.set(conn.host, new Promise<void>((resolve) => { sweptHere = resolve }))
    try {
      const listed = await conn.send('taskdir.list', {}) as { ok?: boolean; error?: string; dirs?: TaskDirEntry[] }
      if (listed?.ok === false) throw new Error(listed.error || 'taskdir.list refused')
      const dirs = Array.isArray(listed?.dirs) ? listed.dirs : []
      // No task directory yet: the host's tool caches below still pile up.
      const tasks = new Map((dirs.length > 0 ? await loadTasks(dirs.map((d) => d.taskId)) : []).map((t) => [t.id, t]))
      const now = deps?.now ?? Date.now()
      const removable = leastRecentlyChecked(pickRemovable(dirs, tasks, { now, keepDays, home: WALNUT_HOME }), dirs, (d) => d.removeCheckedAt)
      // Each with the last use this list saw: the host keeps one a session used since.
      const itemsFor = (ids: string[]) => ids.map((taskId) => {
        const d = dirs.find((x) => x.taskId === taskId)!
        return { taskId, usedBefore: Math.max(ms(d.lastUsedAt), ms(d.createdAt)) }
      })
      const row: SweepRow = { host: conn.host }
      const removed = new Set<string>()
      // Each step stands alone: one that fails never skips the next. But one the host may still be
      // working on (a timeout), or a refusal because an earlier one still runs there (`sweep_busy`),
      // ends this host's round: a next step would run beside it.
      let hostBusy = false
      const notFinished = (what: string): void => { if (!row.notFinished?.includes(what)) (row.notFinished ??= []).push(what) }
      const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
        if (hostBusy) return notFinished(name)
        try { await fn() } catch (err) {
          const message = (err as Error).message
          notFinished(name)
          if ((err as { errorKind?: string }).errorKind === 'sweep_busy') {
            hostBusy = true
            log.session.info('task dir sweep skipped: the host still runs an earlier sweep command', { host: conn.host, step: name, error: message })
            return
          }
          if (/daemon command timeout|daemon command lost/i.test(message)) { hostBusy = true; sweepTimedOutAt.set(conn.host, deps?.now ?? Date.now()) }
          log.session.warn('task dir sweep failed', { host: conn.host, step: name, error: message })
        }
      }
      /** One sweep command: its budget named, its answer waited for that plus a margin; a refusal or `sweep_busy` throws. */
      const sweepCall = async <T>(cmd: string, params: Record<string, unknown>): Promise<T & { unfinished?: string[] }> => {
        const budgetMs = SWEEP_BUDGET_MS[cmd]!
        const res = await conn.send(cmd, { ...params, budgetMs }, budgetMs + SWEEP_ANSWER_MARGIN_MS) as T & { ok?: boolean; error?: string; errorKind?: string; unfinished?: string[]; stopped?: string; borrowsUnknown?: BorrowsUnknown }
        if (res?.ok === false) throw Object.assign(new Error(res.error || `${cmd} refused`), { errorKind: res.errorKind })
        if (res?.stopped || (res?.unfinished?.length ?? 0) > 0) notFinished(cmd.replace('taskdir.', ''))
        // Borrows the host could not learn keep every lender: said once for the round, below.
        if (res?.borrowsUnknown) row.borrowsUnknown = res.borrowsUnknown
        return res
      }
      const local = conn.host === '__local__'
      const folders = deps?.sessionFolders ?? sessionFolders
      const parkLatestDays = conn.hasCapability?.('task-dir-park-v1') ? taskDirParkLatestDays(process.env, lowDisk && local) : 0
      const noteParked = (pruned: PruneResult['pruned'] | undefined): void => {
        const parked = (pruned ?? []).filter((p) => (p.parked?.length ?? 0) > 0).map((p) => ({ taskId: p.taskId, repos: p.parked! }))
        if (parked.length === 0) return
        ;(row.parked ??= []).push(...parked)
        log.session.info('task dir checkouts parked', { host: conn.host, parked })
      }
      if (removable.length > 0) await step('remove', async () => {
        const res = await sweepCall<RemoveResult>('taskdir.remove', { taskIds: itemsFor(removable) })
        Object.assign(row, { removed: res?.removed ?? [], kept: res?.kept ?? [], missing: res?.missing ?? [] })
        for (const id of [...(res?.removed ?? []), ...(res?.missing ?? [])]) removed.add(id)
        log.session.info('task dirs swept', { host: conn.host, removed: res?.removed?.length ?? 0, kept: res?.kept?.length ?? 0, unfinished: res?.unfinished?.length ?? 0, borrowsUnknown: res?.borrowsUnknown })
      })
      // A finished task's clean clones go an hour after it completed while this machine's disk is low, else a day.
      const prunable = conn.hasCapability?.('task-dir-prune-v1')
        ? pickPrunable(dirs, tasks, { now, pruneDays: taskDirPruneDays(process.env, lowDisk && local), removed, park: parkLatestDays > 0 })
        : []
      if (prunable.length > 0) await step('prune', async () => {
        const park = parkLatestDays > 0
        // A task whose sessions could not be read names no folders, and the host keeps its clones whole.
        const taskIds = park ? await Promise.all(itemsFor(prunable).map(async (i) => ({ ...i, keepPaths: await folders(i.taskId).catch(() => undefined) }))) : itemsFor(prunable)
        const res = await sweepCall<PruneResult>('taskdir.prune', { taskIds, ...(park ? { parkBefore: now - taskDirPruneDays(process.env, lowDisk && local) * DAY_MS } : {}) })
        row.pruned = res?.pruned ?? []
        noteParked(res?.pruned)
        log.session.info('task dirs pruned', { host: conn.host, pruned: row.pruned.filter((p) => p.repos.length > 0 || p.builds.length > 0), looked: row.pruned.length, kept: res?.kept ?? [], unfinished: res?.unfinished?.length ?? 0, borrowsUnknown: res?.borrowsUnknown })
      })
      // The disk measured is this machine's, so only the local host hurries: on a low disk, or under the everyday
      // free target. Under the target alone a directory in use keeps the calm idle time (`liveIdleBefore`): a
      // session that runs its tests every few hours would find its node_modules gone.
      const soon = (lowDisk || underTarget) && local
      const idleDays = taskDirBuildIdleDays(process.env, soon)
      const inUseDays = taskDirBuildIdleDays(process.env, lowDisk && local)
      const buildPrunable = conn.hasCapability?.('task-dir-prune-builds-v1')
        ? leastRecentlyChecked(pickBuildPrunable(dirs, tasks, { now, idleDays, home: WALNUT_HOME, skip: new Set([...removed, ...prunable]) }), dirs, (d) => d.buildsCheckedAt)
        : []
      if (buildPrunable.length > 0) await step('pruneBuilds', async () => {
        // Directories in use too (`live`), every round on every host: build output idle the idle days (6 hours
        // at least) that no process has open. 2026-12-22: a running task's Xcode derived data grew back to
        // 1.5 GB a day and was cleared by hand, because only a low disk ever pruned a directory in use.
        const res = await sweepCall<PruneResult>('taskdir.pruneBuilds', {
          taskIds: itemsFor(buildPrunable), idleBefore: now - idleDays * DAY_MS, live: true,
          ...(inUseDays !== idleDays ? { liveIdleBefore: now - inUseDays * DAY_MS } : {}),
        })
        row.buildsPruned = (res?.pruned ?? []).filter((p) => p.builds.length > 0)
        log.session.info('task dir builds pruned', { host: conn.host, pruned: row.buildsPruned, looked: res?.pruned?.length ?? 0, kept: res?.kept ?? [], unfinished: res?.unfinished?.length ?? 0 })
      })
      // An open task's idle clones that hold nothing unique: every fix opened a new one and none went while the task stayed open.
      // Clones hurry on a low disk only: one a session cd'ed into is its tree, and the target is no emergency.
      const repoIdleDays = taskDirRepoIdleDays(process.env, lowDisk && local)
      const repoPrunable = conn.hasCapability?.('task-dir-prune-repos-v1')
        ? leastRecentlyChecked(pickRepoPrunable(dirs, tasks, { now, idleDays: repoIdleDays, skip: removed }), dirs, (d) => d.reposPrunedAt)
        : []
      if (repoPrunable.length > 0) await step('pruneRepos', async () => {
        const taskIds = await Promise.all(repoPrunable.map(async (taskId) => ({ taskId, keepPaths: await folders(taskId).catch(() => null) })))
        // A task whose sessions could not be read is left for the next round: its own tree might be among the clones.
        const items = taskIds.filter((t) => t.keepPaths !== null)
        if (items.length === 0) return
        const res = await sweepCall<PruneResult>('taskdir.pruneRepos', { taskIds: items, idleBefore: now - repoIdleDays * DAY_MS, ...(parkLatestDays > 0 ? { parkLatestBefore: now - parkLatestDays * DAY_MS } : {}) })
        row.reposPruned = (res?.pruned ?? []).filter((p) => p.repos.length > 0)
        noteParked(res?.pruned)
        if (row.reposPruned.length > 0) log.session.info('task dir idle repos removed', { host: conn.host, pruned: row.reposPruned })
      })
      const packIdleDays = taskDirPackIdleDays(process.env, soon)
      const packable = conn.hasCapability?.('task-dir-pack-files-v1')
        ? leastRecentlyChecked(pickPackable(dirs, tasks, { now, idleDays: packIdleDays, home: WALNUT_HOME, skip: removed }), dirs, (d) => d.filesPackedAt)
        : []
      if (packable.length > 0) await step('packFiles', async () => {
        const res = await sweepCall<PackFilesResult>('taskdir.packFiles', { taskIds: packable, idleBefore: now - packIdleDays * DAY_MS })
        row.filesPacked = res?.packed ?? []
        if (row.filesPacked.length > 0 || (res?.failed ?? 0) > 0) log.session.info('task dir files packed', { host: conn.host, packed: row.filesPacked, failed: res?.failed ?? 0, unfinished: res?.unfinished?.length ?? 0 })
      })
      // Rebuildable tool caches that never evict: bun's transcompiled files while this machine's disk is
      // low, and bun's package cache on every host every round (14 days; 3 here while the disk is low).
      // Xcode's compile caches, shared by every project of the account, only here while the disk is low.
      const hurry = lowDisk && local
      const v2 = conn.hasCapability?.('host-cache-prune-v2') === true
      const xcodeHours = hurry && conn.hasCapability?.('host-cache-prune-v3') ? xcodeCacheIdleHours(process.env) : 0
      if ((hurry && conn.hasCapability?.('host-cache-prune-v1')) || v2) await step('pruneCaches', async () => {
        const params = { olderThanMs: DAY_MS, ...(hurry ? {} : { transpiler: false }), ...(v2 ? { installOlderThanMs: (hurry ? 3 : 14) * DAY_MS } : {}), ...(xcodeHours > 0 ? { xcodeOlderThanMs: xcodeHours * 3_600_000 } : {}) }
        const res = await sweepCall<{ removedFiles?: number; removedBytes?: number; skipped?: string; inUse?: boolean }>('taskdir.pruneCaches', params)
        row.cachesPruned = { files: res?.removedFiles ?? 0, bytes: res?.removedBytes ?? 0 }
        // In use is no failure; a check that did not read is one, and so is a host too old to say which.
        if (res?.skipped && res.inUse === true) (row.leftAlone ??= []).push(res.skipped)
        else if (res?.skipped) notFinished(res.skipped)
        if ((res?.removedFiles ?? 0) > 0) log.session.info('host caches pruned', { host: conn.host, ...row.cachesPruned })
      })
      if (lowDisk && conn.host === '__local__' && conn.hasCapability?.('task-dir-sizes-v1')) {
        const { tellOversizeTasks } = await import('./task-dir-size-notice.js')
        const free = deps?.freeBytes !== undefined ? deps.freeBytes : await fsp.statfs(WALNUT_HOME).then((f) => Number(f.bavail) * Number(f.bsize)).catch(() => null)
        const live = dirs.filter((d) => !removed.has(d.taskId))
        row.toldSize = await tellOversizeTasks(conn, live, tasks, {
          now, freeBytes: free, file: deps?.noticeFile ?? path.join(WALNUT_HOME, 'cache', 'task-dir-size-notices.json'),
          ...(deps?.tellTask ? { deliver: deps.tellTask } : {}),
          ...(deps?.orgOn !== undefined ? { orgOn: deps.orgOn } : {}),
        }).catch((err) => { log.session.warn('task dir size check failed', { host: conn.host, error: (err as Error).message }); return [] })
      }
      // 2026-12-12: every prune on a dev host kept all 200 of its directories for borrows it could not walk, and said so only as one reason per directory.
      if (row.borrowsUnknown) log.session.warn('task dir sweep: borrows not known on this host, so every lender stays', { host: conn.host, ...row.borrowsUnknown })
      if (removable.length > 0 || prunable.length > 0 || buildPrunable.length > 0 || repoPrunable.length > 0 || packable.length > 0 || (row.toldSize?.length ?? 0) > 0 || (row.cachesPruned?.files ?? 0) > 0 || deps?.localOnly) results.push(row)
    } catch (err) {
      log.session.warn('task dir sweep failed', { host: conn.host, error: (err as Error).message })
      if (deps?.localOnly) results.push({ host: conn.host, notFinished: ['list'] })
    } finally {
      hostsSweeping.delete(conn.host)
      sweptHere()
    }
  }
  // Not connected, too old, or an earlier command may still run there: said, never read as nothing to clean.
  if (deps?.localOnly && results.length === 0) results.push({ host: '__local__', notFinished: ['its task directories and caches were not looked at'] })
  return results
}

/** The round over every host, and the low-disk round of this machine: each joined by its callers while it runs, neither waiting for the other. */
let sweepInFlight: Promise<SweepRow[]> | null = null
let lowSweepInFlight: Promise<SweepRow[]> | null = null

/**
 * One round now. `lowDisk` (the disk alarm's auto-fix, the hourly round while the disk is low) is a
 * low-disk round of this machine alone: it never joins or queues behind a round over every host,
 * which frees nothing here for most of its time, only behind that round's own turn on this machine.
 */
export function sweepTaskDirsNow(opts: { lowDisk?: boolean } = {}): Promise<SweepRow[]> {
  if (opts.lowDisk === true) {
    if (lowSweepInFlight) return lowSweepInFlight
    const rows = lowDiskRound().finally(() => { if (lowSweepInFlight === rows) lowSweepInFlight = null })
    lowSweepInFlight = rows
    return rows
  }
  if (sweepInFlight) return sweepInFlight
  // Transfer packs ride the same rounds: their own prune ran only when a new transfer started.
  // So do the data home's ad-hoc copies, compressed (data-copy-compact.ts).
  // And the bounds on its rebuildable and scratch stores (home-limits.ts), which no round waits for.
  // And kept workspaces' build output (workspaces/build-prune.ts): task directories are not the only place it piles up.
  void limitHomeStoresQuietly()
  const rows: Promise<SweepRow[]> = Promise.all([sweepTaskDirsOnce(), pruneTransfersQuietly(), sweepLeftSubagentRuns(), compactDataCopiesQuietly(), pruneKeptWorkspaceBuildsQuietly(), packThreadCopiesQuietly()]).then(([r]) => r)
    .finally(() => { if (sweepInFlight === rows) sweepInFlight = null })
  sweepInFlight = rows
  return rows
}

/** What can be rebuilt on this machine, and nothing on another. */
async function lowDiskRound(): Promise<SweepRow[]> {
  const [rows, , , workspaceBuilds] = await Promise.all([sweepTaskDirsOnce({ lowDisk: true, localOnly: true }), pruneTransfersQuietly(true), compactDataCopiesQuietly(), pruneKeptWorkspaceBuildsQuietly(true)])
  const [here] = rows
  if (workspaceBuilds === null) (here.notFinished ??= []).push('kept workspaces')
  else if (workspaceBuilds > 0) here.workspaceBuilds = workspaceBuilds
  return rows
}

/** What finished moves left in the transfers folders; `here`: this machine's alone. */
async function pruneTransfersQuietly(here = false): Promise<void> {
  try {
    const { pruneLocalTransfers, pruneTransfers } = await import('./transfer/pack-cleanup.js')
    const removed = await (here ? pruneLocalTransfers({ hereOnly: true }) : pruneTransfers())
    if (removed) log.session.info('task-dir sweep: removed old transfer packs', { removed })
  } catch { /* next round */ }
}

/** Kept workspaces' rebuildable build output, on every host or, for a low disk, on this machine (workspaces/build-prune.ts). How many build folders went; null when a host did not answer. */
async function pruneKeptWorkspaceBuildsQuietly(lowDisk = false): Promise<number | null> {
  try {
    const { IS_EPHEMERAL } = await import('../constants.js')
    if (IS_EPHEMERAL) return 0
    const { pruneKeptWorkspaceBuilds } = await import('./workspaces/build-prune.js')
    const low = lowDisk || await localDiskLow() || await localUnderFreeTarget()
    const done = await pruneKeptWorkspaceBuilds({ idleDays: taskDirBuildIdleDays(process.env, false), localIdleDays: taskDirBuildIdleDays(process.env, low), ...(lowDisk ? { onlyHost: '__local__' } : {}) })
    if (done.some((r) => r.error)) return null
    return done.reduce((n, r) => n + r.pruned.reduce((m, p) => m + p.builds.length, 0), 0)
  } catch { return null /* next round */ }
}

/** Ad-hoc copies in this server's own data home, kept but compressed: core/data-copy-compact.ts. */
async function compactDataCopiesQuietly(): Promise<void> {
  try {
    const { compactDataCopies } = await import('./data-copy-compact.js')
    await compactDataCopies()
  } catch { /* next round */ }
}

/** The data home's rebuildable and scratch stores, each within its bound: core/home-limits.ts. */
async function limitHomeStoresQuietly(): Promise<void> {
  try {
    const { limitHomeStores } = await import('./home-limits.js')
    await limitHomeStores()
  } catch { /* next round */ }
}

/** How much text of the older copies of threads one round packs: about two seconds of work on a zlib thread. */
const THREAD_COPIES_A_ROUND = 128 * 1024 * 1024

/** The copies a change of the threads' shape kept, packed with nothing lost: core/org/thread-copies-file.ts. */
async function packThreadCopiesQuietly(): Promise<void> {
  try {
    const { isFollower } = await import('./server-role.js')
    if (isFollower()) return
    const { packShapeCopies } = await import('./org/thread-one-shape-run.js')
    const did = await packShapeCopies(THREAD_COPIES_A_ROUND)
    if (did?.failed.length) log.session.warn('copies of threads left unpacked', { failed: did.failed.length, left: did.left })
    if (did?.packed) log.session.info('packed older copies of threads', { packed: did.packed, fromBytes: did.from_bytes, toBytes: did.to_bytes, left: did.left })
  } catch (err) { log.session.warn('older copies of threads were not packed this round', { error: err instanceof Error ? err.message : String(err) }) }
}

/** What subagents on other hosts left when this server did not finish them (a restart): core/subagents/left-runs.ts. */
async function sweepLeftSubagentRuns(): Promise<void> {
  try {
    const [{ sweepLeftRuns }, { isLightSubagentLive }] = await Promise.all([import('./subagents/left-runs.js'), import('./subagents/registry.js')])
    await sweepLeftRuns(isLightSubagentLive)
  } catch { /* next round */ }
}

export function startTaskDirSweep(): { stop: () => void } {
  let stopped = false
  /** When this machine was last swept, by either round. */
  let lastRun = 0
  const run = (lowDisk = false): void => {
    if (stopped || (lowDisk ? lowSweepInFlight : sweepInFlight)) return
    lastRun = Date.now()
    void sweepTaskDirsNow({ lowDisk }).catch(() => { /* next round */ })
  }
  // What subagents on other hosts left when this server stopped mid-run: soon after the start, not in 15 minutes.
  let leftRuns: { stop: () => void } | null = null
  void Promise.all([import('./subagents/left-runs.js'), import('./subagents/registry.js')])
    .then(([l, r]) => { if (!stopped) leftRuns = l.startLeftRunsSweep(r.isLightSubagentLive) }).catch(() => {})
  const first = setTimeout(() => run(), FIRST_SWEEP_MS)
  first.unref?.()
  const every = setInterval(() => run(), SWEEP_EVERY_MS)
  every.unref?.()
  // A low disk does not wait out the 6 hours: one round of this machine an hour while it lasts.
  const low = setInterval(() => {
    if (Date.now() - lastRun < LOW_DISK_SWEEP_MS) return
    void localDiskLow().then((isLow) => { if (isLow) run(true) })
  }, LOW_DISK_CHECK_MS)
  low.unref?.()
  return { stop: () => { stopped = true; leftRuns?.stop(); clearTimeout(first); clearInterval(every); clearInterval(low) } }
}
