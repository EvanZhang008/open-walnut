/**
 * The thread a send just made went to (reply-thread-index.ts threadOfSentTo), read between the row
 * being stored and the send's answer, which the composer's speed budget waits for (client-budgets.ts
 * `send`, 2026-11-29). A send whose hints name no thread, most of them, answers null without reading
 * the config or the task; one sent on a thread still reads both, and gets its line where the chat
 * keeps them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const reads = vi.hoisted(() => ({ config: 0, tasks: 0 }))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => { reads.config++; return { experimental: { reply_thread_line: true } } },
}))
vi.mock('../../../src/core/task-manager.js', () => ({
  listTasksByIds: async () => { reads.tasks++; return [] },
}))

import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { threadOfSentTo } from '../../../src/core/org/reply-thread-index.js'

const RECORD = { taskId: 'task-sent-thread', claudeSessionId: 'sid-sent-thread' }
const state: ThreadHintState = { threadId: 'th-0a1b2c3d4e5f', title: 'Storage notes', created: false, followUp: true, duplicate: false, open: [], closed: [] }

beforeEach(() => { reads.config = 0; reads.tasks = 0 })

describe('the thread of a send, for its answer', () => {
  it('a send that names no thread reads nothing', async () => {
    expect(await threadOfSentTo(undefined, RECORD)).toBeNull()
    expect(await threadOfSentTo([{ kind: 'rich-output', text: 'Reply in rich output.' }], RECORD)).toBeNull()
    expect(reads).toEqual({ config: 0, tasks: 0 })
  })

  it('one sent on a thread reads the chat it belongs to (here a task that keeps none: no line)', async () => {
    expect(await threadOfSentTo([{ kind: 'threads', text: threadHintText(state) }], RECORD)).toBeNull()
    expect(reads.config).toBeGreaterThan(0)
    expect(reads.tasks).toBe(1)
  })
})
