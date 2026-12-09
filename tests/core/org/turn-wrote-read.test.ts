/**
 * The read step of reply_turn_threads (src/core/org/reply-thread-index.ts withReplyThreads): `wrote`
 * is served only where a read opts in (`turnThreads`; the phone's transcript does not), and it is its
 * own step in the time left, so when it runs out the rows keep the `thread` they already had.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctl = vi.hoisted(() => ({ turnOnMs: 0, threadsRead: 0 }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ experimental: { reply_thread_line: true, reply_turn_threads: true } }) }))
vi.mock('../../../src/core/org/turn-wrote.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/org/turn-wrote.js')>()),
  turnThreadsOn: () => new Promise<boolean>((r) => setTimeout(() => r(true), ctl.turnOnMs)),
}))
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: async (node: string) => {
    ctl.threadsRead++
    const t = (id: string, title: string, over: Record<string, unknown> = {}) => ({ id, title, state: 'answered', messages: [], createdAt: AT(0), updatedAt: AT(0), ...over })
    return { version: 1, taskId: node, threads: [t('th-0a1b2c3d4e5f', 'Seed order'), t('th-1b2c3d4e5f60', 'Compost', { turnWrites: [{ sid: SID, at: AT(31) }] })] }
  },
}))

import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { withReplyThreads, _resetReplyThreadIndexForTesting, type ReplyRow } from '../../../src/core/org/reply-thread-index.js'

const SID = 'sid-turn-read'
function AT(s: number): string { return new Date(Date.UTC(2026, 0, 1, 9, 0, s)).toISOString() }
const state: ThreadHintState = { threadId: 'th-0a1b2c3d4e5f', title: 'Seed order', created: false, followUp: true, duplicate: false, open: [], closed: [] }
const rows: ReplyRow[] = [
  { role: 'user', text: 'did the seeds ship?', timestamp: AT(0), hints: [{ kind: 'threads', text: threadHintText(state) }] },
  { role: 'assistant', text: 'They ship on Monday.', timestamp: AT(2) },
  { role: 'user', text: 'a peer note: the compost is ready', timestamp: AT(30) },
  { role: 'assistant', text: 'The compost can go on the beds.', timestamp: AT(33) },
]

beforeEach(() => { ctl.turnOnMs = 0; _resetReplyThreadIndexForTesting() })

describe('the turn threads step of a history read', () => {
  it('a read that opts in gets `wrote` on the reply; one that does not (the phone transcript) does none of the work', async () => {
    const opted = await withReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true })
    expect(opted[0]!.thread?.id).toBe('th-0a1b2c3d4e5f')
    expect(opted[3]!.wrote?.map((t) => t.id)).toEqual(['th-1b2c3d4e5f60'])
    const plain = await withReplyThreads(rows, { chat: 'node-garden', sid: SID })
    expect(plain[0]!.thread?.id).toBe('th-0a1b2c3d4e5f')
    expect(plain.some((r) => r.wrote)).toBe(false)
  })

  it('when the turn threads step runs out of time, the rows keep their thread lines', async () => {
    ctl.turnOnMs = 400
    const out = await withReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true }, 150)
    expect(out[0]!.thread?.id).toBe('th-0a1b2c3d4e5f')
    expect(out.some((r) => r.wrote)).toBe(false)
  })
})
