/**
 * Kept workspaces lose their build output (workspace-prune-builds-v1).
 *
 * A finished task's workspace stays when a cleanup finds commits or changes in it that are not
 * merged anywhere (decisions.ts, merge-recheck.ts). Its source must stay; its node_modules,
 * Xcode's derived data and ignored dist are rebuildable and were the bulk: 2026-12-01 four kept
 * workspaces of finished tasks held about 8 GB of them on the Mac, which the task directory
 * sweep never looked at (it walks task directories only).
 *
 * Every task-dir sweep round (task-dir-sweep.ts) asks each host for the kept workspaces of its
 * completed tasks once per keep, and for open tasks' workspaces every round, as their task
 * directories are: the host removes, by the task directory's own rules, only
 * build output nobody touched for the idle days (6 hours on this machine while its disk is low)
 * in a worktree no process works in: untracked node_modules, .build, .next, .turbo and Xcode's
 * rebuildable folders, and dist, test-results and playwright-report when git ignores them; never
 * a tracked file or the source (task-dir-core.ts pruneWorkspaceBuilds). A pass that left something for later is asked again next round.
 * Primary only: a replica holds a copy of the tasks and must not decide over host files.
 */
import type { Task } from '../types.js'
import type { TaskWorkspace } from './types.js'
import { errText, madeHere, managerDeps, stamp } from './manager.js'
import { GIT_WORKTREE_ID } from './registry.js'
import { log } from '../../logging/index.js'

const DAY_MS = 86_400_000
const PRUNE_RPC_MS = 300_000

const ms = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : 0
}

/**
 * A git worktree on disk whose build output may go: a completed task's kept one, once per keep, or
 * an open task's (any phase, as for its task directory: only output idle for the idle days goes,
 * and nothing a process has open), asked every round.
 */
export function workspaceBuildsPrunable(task: Pick<Task, 'phase'> & { workspace?: TaskWorkspace }): boolean {
  const ws = task.workspace
  if (!ws || ws.provider !== GIT_WORKTREE_ID) return false
  if (typeof ws.root !== 'string' || !ws.root || typeof ws.host !== 'string' || !ws.host) return false
  if (ws.state === 'ready') return true
  if (ws.state !== 'kept' || task.phase !== 'COMPLETE') return false
  return !ws.builds_pruned_at || ms(ws.builds_pruned_at) < ms(ws.kept_at)
}

export interface KeptBuildsPruned { host: string; pruned: Array<{ taskId: string; builds: string[] }>; error?: string }

/**
 * One pass over every host holding such a workspace. `idleDays`: the task directory sweep's;
 * `localIdleDays`: this machine's, shorter while its disk is low (the disk measured is this
 * machine's, so only `__local__` hurries, as for task directories). `onlyHost`: that host alone.
 */
export async function pruneKeptWorkspaceBuilds(opts: { idleDays: number; localIdleDays?: number; onlyHost?: string }): Promise<KeptBuildsPruned[]> {
  const deps = managerDeps()
  if (deps.cloudMode() || !(opts.idleDays > 0)) return []
  const now = deps.now()
  const byHost = new Map<string, Array<{ taskId: string; root: string; kept: boolean }>>()
  for (const t of await deps.listTasks()) {
    if (!workspaceBuildsPrunable(t)) continue
    const ws = t.workspace!
    if (opts.onlyHost !== undefined && ws.host !== opts.onlyHost) continue
    // Only the Walnut that made a workspace touches it: a test server over copied tasks names the user's real folders.
    if (!(await madeHere(ws))) continue
    byHost.set(ws.host, [...(byHost.get(ws.host) ?? []), { taskId: t.id, root: ws.root!, kept: ws.state === 'kept' }])
  }
  const out: KeptBuildsPruned[] = []
  for (const [host, items] of byHost) {
    const row: KeptBuildsPruned = { host, pruned: [] }
    try {
      const idleDays = host === '__local__' ? (opts.localIdleDays ?? opts.idleDays) : opts.idleDays
      const res = await deps.rpc(host, 'workspace.pruneBuilds', { roots: items.map((i) => i.root), idleBefore: now - idleDays * DAY_MS }, PRUNE_RPC_MS)
      if (res.ok === false) throw new Error(String(res.error ?? 'workspace.pruneBuilds refused'))
      const pruned = Array.isArray(res.pruned) ? res.pruned as Array<{ root?: unknown; builds?: unknown; complete?: unknown }> : []
      for (const p of pruned) {
        const item = items.find((i) => i.root === p.root)
        if (!item) continue
        const builds = Array.isArray(p.builds) ? p.builds.filter((b): b is string => typeof b === 'string') : []
        if (builds.length > 0) row.pruned.push({ taskId: item.taskId, builds })
        if (p.complete !== true || item.kept !== true) continue
        // Stamped only while it is still the same keep: a reopen or a new keep asks again.
        await deps.write(item.taskId, (cur, task) => (cur && cur.state === 'kept' && cur.root === item.root && task.phase === 'COMPLETE'
          ? stamp(cur, { builds_pruned_at: new Date(now).toISOString() })
          : null))
      }
      if (row.pruned.length > 0) log.session.info('kept workspace builds pruned', { host, pruned: row.pruned })
    } catch (err) {
      row.error = errText(err)
      // A daemon too old for the command says so every round: not worth a warning each time.
      const old = (err as { code?: unknown }).code === 'daemon-upgrade'
      log.session[old ? 'debug' : 'warn']('kept workspace build prune failed', { host, error: row.error })
    }
    out.push(row)
  }
  return out
}
