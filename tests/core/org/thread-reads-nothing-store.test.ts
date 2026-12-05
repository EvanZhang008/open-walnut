/**
 * A follow-up typed in the chat is no receipt, through the store (src/core/org/threads-store.ts fileThreadMessage;
 * threads-model.ts readsNothingNow): the store reads threads_reply_is_card from the config before
 * it files his message, so a follow-up filed right after Settings turned the switch on carries the
 * mark and writes no receipt on the answer before it, and one filed after it was turned off reads
 * that answer as before. The two switches it needs are as the status sync set them (set here), and
 * the store's read never rewrites them. Invented farm data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reads-nothing-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { forgetReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { replyTagNow, setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { oneMatterNow, setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { cardView } from '../../../src/core/org/thread-view.js'

let NODE = 'node-reads-nothing'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

beforeEach(async () => {
  NODE = `node-reads-nothing-${++n}`
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _setThreadsExportEveryForTesting(undefined)
  // The switch as the boot left it: only the config says it is on. The two it needs as the status sync set them.
  forgetReplyIsCard()
  setReplyTag(true)
  setOneMatter(true)
})

afterAll(async () => {
  forgetReplyIsCard()
  setReplyTag(false)
  setOneMatter(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function askThenFollowUp() {
  const q1 = await store.fileThreadMessage(NODE, { text: 'Which gates need new hinges?', via: 'chat', at: ago(10) })
  await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'The north gate and the barn gate.', at: ago(9) }]]))
  // Typed in the chat and filed under this thread (a Follow up typed on the card is his receipt: thread-follow-up-receipt.test.ts).
  // Five seconds after the store filed the answer (its stamp, ThreadAnswer.filedAt, is now): long enough to have read it.
  const q2 = await store.fileThreadMessage(NODE, { text: 'Where do we get them?', via: 'chat', at: ago(-5 / 60), threadId: q1.thread.id })
  const t = (await store.readThreads(NODE)).threads.find((x) => x.id === q1.thread.id)!
  return { t, q1: q1.message.id, q2: q2.message.id }
}

describe('the store files a follow-up by the switch as the config has it now', () => {
  it('on: the follow-up is marked and the answer before it stays unread', async () => {
    await updateConfig({ experimental: { threads_reply_is_card: true } })
    const { t, q1, q2 } = await askThenFollowUp()
    // Its read left the other two as they were set, though the config does not name them.
    expect([replyTagNow(), oneMatterNow()]).toEqual([true, true])
    expect(t.messages.find((m) => m.id === q2)!.readsNothing).toBe(true)
    expect(t.messages.find((m) => m.id === q1)!.readAt).toBeUndefined()
    expect(t.reactedAt).toBeUndefined()
    expect(cardView(t, new Set(), { reply: true }).entries!.map((e) => e.key)).toEqual([q1])
    // The store stamped the answer with its own time when it filed it (ThreadAnswer.filedAt): the time rule reads it.
    const filedAt = t.messages.find((m) => m.id === q1)!.answer!.filedAt
    expect(filedAt && Math.abs(Date.parse(filedAt) - Date.now()) < 60_000).toBe(true)
  })

  it('off: nothing is marked and the follow-up reads the answer before it, as before', async () => {
    await updateConfig({ experimental: { threads_reply_is_card: false } })
    const { t, q1, q2 } = await askThenFollowUp()
    expect(t.messages.find((m) => m.id === q2)!.readsNothing).toBeUndefined()
    expect(t.messages.find((m) => m.id === q1)!.readAt).toBeDefined()
    expect(cardView(t, new Set(), { reply: true }).entries).toEqual([])
  })
})
