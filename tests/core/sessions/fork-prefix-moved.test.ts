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
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  readProviderSessionHistory: async (sid: string, rec: { cwd?: string }, host?: string) => {
    reads.push({ sid, host, cwd: rec.cwd })
    return { messages: [{ role: 'user', text: `from ${sid}`, timestamp: '2026-11-29T10:00:00Z' }] }
  },
}))

import { readForkPrefix } from '../../../src/core/sessions/fork-prefix.js'

describe('a fork whose parent ran on another host', () => {
  it('reads the parent where the fork was made (its own host and folder)', async () => {
    records.set('old-sid', { claudeSessionId: 'old-sid', host: 'oldbox', cwd: '/old/tasks/t-1' })
    const fork = { claudeSessionId: 'new-sid', forkedFromSessionId: 'old-sid', cwd: '/new/tasks/t-1' } as never
    const out = await readForkPrefix(fork, 'new-sid')
    expect(reads).toEqual([{ sid: 'old-sid', host: undefined, cwd: '/new/tasks/t-1' }])
    expect(out.messages.map((m) => m.text)).toEqual(['from old-sid'])
  })

  it('a parent on the same host is read as it is', async () => {
    reads.length = 0
    records.set('lane-parent', { claudeSessionId: 'lane-parent', host: 'devbox', cwd: '/work/repo' })
    await readForkPrefix({ claudeSessionId: 'lane-fork', forkedFromSessionId: 'lane-parent', host: 'devbox', cwd: '/work/repo' } as never, 'lane-fork')
    expect(reads).toEqual([{ sid: 'lane-parent', host: 'devbox', cwd: '/work/repo' }])
  })
})
