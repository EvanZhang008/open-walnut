/**
 * A moved session's fork (a move's second tier) names its old session as its parent, on the old host. Claude Code forks
 * only in one folder on one host, so the parent's transcript the fork came from is the copy the move placed in the
 * fork's own folder: the history read takes it from there, never from the old host (after a takeover that host is gone,
 * and each read would wait on it).
 */
import { describe, it, expect, vi } from 'vitest'

const reads = vi.hoisted(() => [] as Array<{ sid: string; host?: string; cwd?: string }>)
const records = vi.hoisted(() => new Map<string, Record<string, unknown>>())

vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => records.get(sid) ?? null }))
vi.mock('../../../src/core/session-history.js', () => ({ rewriteHistoryRemoteImages: async (m: unknown) => m }))
/** Folders whose host holds no transcript of the ancestor (a transfer's staged copy is elsewhere). */
const empty = vi.hoisted(() => new Set<string>())
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  readProviderSessionHistory: async (sid: string, rec: { cwd?: string }, host?: string) => {
    reads.push({ sid, host, cwd: rec.cwd })
    if (empty.has(`${host ?? ''}:${rec.cwd}`)) return { messages: [] }
    return { messages: [{ role: 'user', text: `from ${sid} at ${host ?? 'here'}`, timestamp: '2026-11-29T10:00:00Z' }] }
  },
}))

import { readForkPrefix } from '../../../src/core/sessions/fork-prefix.js'

describe('a fork whose parent ran on another host', () => {
  it('reads the parent where the fork was made (its own host and folder)', async () => {
    records.set('old-sid', { claudeSessionId: 'old-sid', host: 'oldbox', cwd: '/old/tasks/t-1', supersededBy: 'new-sid' })
    const fork = { claudeSessionId: 'new-sid', forkedFromSessionId: 'old-sid', cwd: '/new/tasks/t-1' } as never
    const out = await readForkPrefix(fork, 'new-sid')
    expect(reads).toEqual([{ sid: 'old-sid', host: undefined, cwd: '/new/tasks/t-1' }])
    expect(out.messages.map((m) => m.text)).toEqual(['from old-sid at here'])
  })

  it('"local" is this machine too: a parent recorded as local is read as it is', async () => {
    reads.length = 0
    records.set('p-local', { claudeSessionId: 'p-local', host: 'local', cwd: '/work/a' })
    await readForkPrefix({ claudeSessionId: 'f-local', forkedFromSessionId: 'p-local', cwd: '/work/a' } as never, 'f-local')
    expect(reads).toEqual([{ sid: 'p-local', host: 'local', cwd: '/work/a' }])
  })

  it('a transfer\'s fork (its parent staged elsewhere, not replaced by it) reads the parent on the parent\'s host only', async () => {
    reads.length = 0
    records.set('xf-parent', { claudeSessionId: 'xf-parent', host: 'oldbox', cwd: '/old/repo' })
    const out = await readForkPrefix({ claudeSessionId: 'xf-fork', forkedFromSessionId: 'xf-parent', host: 'newbox', cwd: '/new/repo' } as never, 'xf-fork')
    expect(reads).toEqual([{ sid: 'xf-parent', host: 'oldbox', cwd: '/old/repo' }])
    expect(out.messages.map((m) => m.text)).toEqual(['from xf-parent at oldbox'])
  })

  it('a moved fork whose folder holds no copy any more falls back to the parent\'s own host', async () => {
    reads.length = 0
    records.set('mv-parent', { claudeSessionId: 'mv-parent', host: 'oldbox', cwd: '/old/t-2', supersededBy: 'mv-fork' })
    empty.add('newbox:/new/t-2')
    const out = await readForkPrefix({ claudeSessionId: 'mv-fork', forkedFromSessionId: 'mv-parent', host: 'newbox', cwd: '/new/t-2' } as never, 'mv-fork')
    expect(reads).toEqual([{ sid: 'mv-parent', host: 'newbox', cwd: '/new/t-2' }, { sid: 'mv-parent', host: 'oldbox', cwd: '/old/t-2' }])
    expect(out.messages.map((m) => m.text)).toEqual(['from mv-parent at oldbox'])
  })

  it('a parent on the same host is read as it is', async () => {
    reads.length = 0
    records.set('lane-parent', { claudeSessionId: 'lane-parent', host: 'devbox', cwd: '/work/repo' })
    await readForkPrefix({ claudeSessionId: 'lane-fork', forkedFromSessionId: 'lane-parent', host: 'devbox', cwd: '/work/repo' } as never, 'lane-fork')
    expect(reads).toEqual([{ sid: 'lane-parent', host: 'devbox', cwd: '/work/repo' }])
  })
})
