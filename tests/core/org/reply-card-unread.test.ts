/**
 * Guard: a turn end whose words hold a card line always leaves a "reply card lines" outcome. When
 * its lines are not read (the task keeps no Threads, asks no lines, or the switch is off), one row
 * says why (src/core/org/reply-card-unread.ts). 2026-12-12: a turn end read a task the session hooks
 * had cached before Threads were turned on, and its line went nowhere with no row at all
 * (tests/e2e/reply-card-fresh-task.test.ts has that end through a real server).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-unread'))

import { log } from '../../../src/logging/index.js'
import { applyReplyCards, turnEndedWith } from '../../../src/core/org/reply-card.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import type { Task } from '../../../src/core/types.js'

const LINED = ['The carrots go in after the thaw.', '', '<walnut-card thread="th-0000000carrot" state="answered" latest="after the thaw"/>'].join('\n')
const PLAIN = 'The carrots go in after the thaw.'
const task = (over: Partial<Task>): Task => ({ id: 'garden-1', title: 'Sow the carrot row', status: 'todo', phase: 'IN_PROGRESS', ...over }) as Task

/** The "not read" rows logged while `run` ran. */
async function notRead(run: () => Promise<unknown>): Promise<unknown[]> {
  const info = vi.spyOn(log.task, 'info')
  try {
    await run()
    return info.mock.calls.filter(([msg]) => msg === 'reply card lines: not read').map(([, meta]) => meta)
  } finally { info.mockRestore() }
}

/** The experiment threads_reply_tag as the config says it (experimental-cache.ts reads it at each write). */
let tagOn = false
setExperimentConfigReader(async () => ({ experimental: { threads_reply_tag: tagOn } }))
afterEach(() => { tagOn = false })

describe('a turn end with a card line that is not read says why', () => {
  it('a task that keeps no Threads: one row, and none for words with no card line', async () => {
    expect(await notRead(() => turnEndedWith({ task: task({ threads_on: false }), sessionId: 'sid-1', reply: LINED }))).toEqual([
      { taskId: 'garden-1', sessionId: 'sid-1', why: 'the task keeps no Threads' },
    ])
    // A card line in an earlier message of the turn counts too.
    expect(await notRead(() => turnEndedWith({ task: task({}), sessionId: 'sid-2', reply: PLAIN, replies: [LINED, PLAIN] }))).toHaveLength(1)
    expect(await notRead(() => turnEndedWith({ task: task({}), sessionId: 'sid-3', reply: PLAIN }))).toEqual([])
  })

  it('a task that keeps Threads with the switch off: the write says the switch', async () => {
    tagOn = false
    expect(await notRead(() => applyReplyCards({ task: task({ threads_on: true }), sessionId: 'sid-4', reply: LINED }))).toEqual([
      { taskId: 'garden-1', sessionId: 'sid-4', why: 'threads_reply_tag is off' },
    ])
  })

  it('a router asks no lines: the write says so', async () => {
    tagOn = true
    expect(await notRead(() => applyReplyCards({ task: task({ org_role: 'router' } as Partial<Task>), sessionId: 'sid-5', reply: LINED }))).toEqual([
      { taskId: 'garden-1', sessionId: 'sid-5', why: 'the task asks no card lines' },
    ])
  })
})
