/**
 * The server side of clearing kept workspaces' build output (src/core/workspaces/build-prune.ts):
 * which workspaces it asks a host about, once per keep, and what it stamps. The host side,
 * against real git worktrees, is tests/providers/workspace-build-prune.test.ts.
 */
import { describe, it, expect, afterEach } from 'vitest'
import type { Task } from '../../src/core/types.js'
import type { TaskWorkspace } from '../../src/core/workspaces/types.js'
import { __setWorkspaceManagerDepsForTesting } from '../../src/core/workspaces/manager.js'
import { workspaceBuildsPrunable, pruneKeptWorkspaceBuilds } from '../../src/core/workspaces/build-prune.js'

const NOW = Date.parse('2026-12-01T16:00:00Z')
const ws = (over: Partial<TaskWorkspace> = {}): TaskWorkspace => ({
  provider: 'git-worktree', host: '__local__', home: '/data/walnut', state: 'kept', repos: [], root: '/w/repo/a', cwd: '/w/repo/a',
  kept_at: '2026-11-29T23:53:23.324Z', created_at: '2026-11-25T00:00:00Z', updated_at: '2026-11-29T23:53:23Z', ...over,
} as TaskWorkspace)
const task = (id: string, w: TaskWorkspace | undefined, phase = 'COMPLETE'): Task => ({ id, phase, workspace: w } as unknown as Task)

afterEach(() => __setWorkspaceManagerDepsForTesting(null))

describe('workspaceBuildsPrunable', () => {
  it.each([
    ['a completed task\'s kept worktree', task('a', ws()), true],
    ['already cleared for this keep', task('a', ws({ builds_pruned_at: '2026-11-30T00:00:00Z' })), false],
    ['cleared before a later keep', task('a', ws({ builds_pruned_at: '2026-11-28T00:00:00Z' })), true],
    ['kept while the task is open again', task('a', ws(), 'IN_PROGRESS'), false],
    ['an open task\'s workspace in use, every round', task('a', ws({ state: 'ready', builds_pruned_at: '2026-11-30T00:00:00Z' }), 'IN_PROGRESS'), true],
    ['one being made', task('a', ws({ state: 'creating' }), 'IN_PROGRESS'), false],
    ['one being removed', task('a', ws({ state: 'removing' })), false],
    ['a plugin workspace', task('a', ws({ provider: 'acme-vm' })), false],
    ['no root', task('a', ws({ root: undefined })), false],
    ['no workspace', task('a', undefined), false],
  ])('%s', (_name, t, want) => {
    expect(workspaceBuildsPrunable(t)).toBe(want)
  })
})

describe('pruneKeptWorkspaceBuilds', () => {
  function rig(tasks: Task[], answer: (host: string, params: Record<string, unknown>) => Record<string, unknown>) {
    const rows = new Map(tasks.map((t) => [t.id, t]))
    const calls: Array<{ host: string; cmd: string; params: Record<string, unknown> }> = []
    __setWorkspaceManagerDepsForTesting({
      now: () => NOW,
      walnutHome: async () => '/data/walnut',
      cloudMode: () => false,
      listTasks: async () => [...rows.values()],
      rpc: async (host, cmd, params) => { calls.push({ host, cmd, params }); return answer(host, params) },
      write: async (id, fn) => {
        const row = rows.get(id)
        if (!row) return null
        const next = fn(row.workspace, row)
        if (!next) return null
        const updated = { ...row, workspace: next } as Task
        rows.set(id, updated)
        return updated
      },
    })
    return { rows, calls }
  }

  it('asks each host once for its kept worktrees and stamps the ones it finished', async () => {
    const { rows, calls } = rig([
      task('a', ws({ root: '/w/repo/a' })),
      task('b', ws({ root: '/w/repo/b' })),
      task('c', ws({ root: '/d/repo/c', host: 'clouddev' })),
      task('open', ws({ root: '/w/repo/open' }), 'IN_PROGRESS'),
      task('live', ws({ root: '/w/repo/live', state: 'ready' }), 'IN_PROGRESS'),
      // Made by another Walnut (a test server over copied tasks names the user's real folders).
      task('copied', ws({ root: '/w/repo/copied', home: '/tmp/other-walnut' })),
      task('nohome', ws({ root: '/w/repo/nohome', home: undefined })),
    ], (host) => host === '__local__'
      ? { ok: true, pruned: [{ root: '/w/repo/a', builds: ['node_modules'], complete: true }, { root: '/w/repo/b', builds: [], complete: false }, { root: '/w/repo/live', builds: [], complete: true }], refused: [] }
      : { ok: false, error: 'daemon-upgrade' })
    const out = await pruneKeptWorkspaceBuilds({ idleDays: 2, localIdleDays: 0.25 })
    expect(calls.map((c) => [c.host, c.cmd, c.params.roots])).toEqual([
      ['__local__', 'workspace.pruneBuilds', ['/w/repo/a', '/w/repo/b', '/w/repo/live']],
      ['clouddev', 'workspace.pruneBuilds', ['/d/repo/c']],
    ])
    // This machine's low disk hurries only this machine's workspaces.
    expect(calls[0].params.idleBefore).toBe(NOW - 0.25 * 86_400_000)
    expect(calls[1].params.idleBefore).toBe(NOW - 2 * 86_400_000)
    expect(out[0]).toEqual({ host: '__local__', pruned: [{ taskId: 'a', builds: ['node_modules'] }] })
    expect(out[1].error).toContain('daemon-upgrade')
    expect(rows.get('a')!.workspace!.builds_pruned_at).toBe(new Date(NOW).toISOString())
    // Left for later, and a host that refused: asked again next round.
    expect(rows.get('b')!.workspace!.builds_pruned_at).toBeUndefined()
    expect(rows.get('live')!.workspace!.builds_pruned_at).toBeUndefined()
    expect(rows.get('c')!.workspace!.builds_pruned_at).toBeUndefined()

    calls.length = 0
    await pruneKeptWorkspaceBuilds({ idleDays: 2 })
    expect(calls.map((c) => c.params.roots)).toEqual([['/w/repo/b', '/w/repo/live'], ['/d/repo/c']])
  })

  it('stamps nothing when the task was reopened while the host worked', async () => {
    const { rows } = rig([task('a', ws())], () => {
      rows.set('a', task('a', ws({ state: 'ready' }), 'IN_PROGRESS'))
      return { ok: true, pruned: [{ root: '/w/repo/a', builds: ['node_modules'], complete: true }], refused: [] }
    })
    await pruneKeptWorkspaceBuilds({ idleDays: 2 })
    expect(rows.get('a')!.workspace!.builds_pruned_at).toBeUndefined()
  })

  it('a low-disk round names one host and no other is asked', async () => {
    const { calls } = rig([task('here', ws({ state: 'ready' }), 'IN_PROGRESS'), task('there', ws({ state: 'ready', host: 'cloud' }), 'IN_PROGRESS')], () => ({ ok: true, pruned: [] }))
    await pruneKeptWorkspaceBuilds({ idleDays: 2, localIdleDays: 0.25, onlyHost: '__local__' })
    expect(calls.map((c) => c.host)).toEqual(['__local__'])
  })

  it('a replica, or the pass turned off, asks nobody', async () => {
    const { calls } = rig([task('a', ws())], () => ({ ok: true, pruned: [] }))
    __setWorkspaceManagerDepsForTesting({ cloudMode: () => true, listTasks: async () => [task('a', ws())], rpc: async (h, c, p) => { calls.push({ host: h, cmd: c, params: p }); return {} } })
    expect(await pruneKeptWorkspaceBuilds({ idleDays: 2 })).toEqual([])
    rig([task('a', ws())], () => ({ ok: true }))
    expect(await pruneKeptWorkspaceBuilds({ idleDays: 0 })).toEqual([])
    expect(calls).toEqual([])
  })
})
