/**
 * A reply on a thread that the session's host took while this server was away, its answer to the page
 * lost: the page asks again once the server is back, and the host's record of it is drained too. The
 * card holds his words once, whichever of the two comes first (2026-12-29 review: the page's send was
 * filed under a fresh id, the host's under its own, and the card showed them twice).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-late-send-once') }
})
const { methods, registerMethod } = vi.hoisted(() => {
  const methods = new Map<string, (payload: unknown, client: unknown) => Promise<unknown>>()
  return { methods, registerMethod: (name: string, handler: (p: unknown, c: unknown) => Promise<unknown>) => { methods.set(name, handler) } }
})
vi.mock('../../../src/web/ws/handler.js', () => ({ registerMethod, broadcastEvent: vi.fn(), sendToClient: vi.fn(), sendStreamEvent: vi.fn() }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus } from '../../../src/core/event-bus.js'
import { fileDeliveredSend } from '../../../src/core/org/delivered-send-filing.js'
import { ensureProjectLead } from '../../../src/core/org/org-store.js'
import * as store from '../../../src/core/org/threads-store.js'
import { getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { registerSessionChatRpc } from '../../../src/web/routes/session-chat.js'
import { withRpcCaller } from '../../../src/web/ws/rpc-caller.js'

const SID = 'dddddddd-eeee-4fff-8aaa-0000000000c1'
const THREAD = 'th-0000000c1a01'
const LINE = '0c1a0000-0000-4000-8000-000000000001'
const WORDS = 'Mulch the left bed first'
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString()
let lead = ''

const page = (message = WORDS) => withRpcCaller(true, () => methods.get('session:send')!({ sessionId: SID, message, threadId: THREAD, userUuid: LINE, messageId: `qm-u-${LINE}`, pressed_ago: 60_000 }, {}))
const host = () => fileDeliveredSend({ sessionId: SID, messageId: `qm-u-${LINE}`, text: WORDS, at: Date.now() - 60_000, threadId: THREAD })
const his = async () => (await store.readThreads(lead)).threads.find((t) => t.id === THREAD)!.messages.map((m) => m.text)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  bus.clear()
  registerSessionChatRpc()
  lead = (await ensureProjectLead('Allotment')).id
  await createSessionRecord(SID, lead, 'Allotment', '/tmp/late-send-repo')
  await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads: [{
    id: THREAD, title: 'Bed 1', titled: true, state: 'answered', createdAt: at(-90), updatedAt: at(-60), by: 'task:lead', reply: 'The beds are mulched.', replyAt: at(-60),
    messages: [{ id: 'tm-0000000c1a01', at: at(-80), text: 'Shall we mulch?', via: 'chat', answer: { text: 'Yes.', at: at(-75), part: true }, readAt: at(-70) }],
  }] }))
})
afterEach(async () => { bus.clear(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a reply the host took and the page asked for again', () => {
  it('stands once on its card, the page first', async () => {
    await page()
    await host()
    expect(await his()).toEqual(['Shall we mulch?', WORDS])
    expect((await getQueue(SID)).map((r) => [r.id, r.userUuid])).toEqual([[`qm-u-${LINE}`, LINE]])
  })

  it('stands once on its card, the host\'s record first', async () => {
    await host()
    await page()
    expect(await his()).toEqual(['Shall we mulch?', WORDS])
  })

  it('a thread that waits with a Board choice: just after the start, before its host can be asked, the page is told to ask again', async () => {
    const file = path.join(WALNUT_HOME, 'org', 'threads', `${lead}.json`)
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as { threads: Record<string, unknown>[] }
    stored.threads[0] = { ...stored.threads[0], state: 'needs', needsAt: at(-60), choice: { board: lead, id: 'bed', title: 'Which bed?', options: [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }], at: at(-60) } }
    await fs.writeFile(file, JSON.stringify(stored))
    const up = vi.spyOn(process, 'uptime').mockReturnValue(5)
    try {
      await expect(page()).rejects.toThrow('needs_leader: needs_mac')
      expect(await getQueue(SID)).toEqual([])
      expect(await his()).toEqual(['Shall we mulch?'])
      // A host that stays away does not hold his answer for ever.
      up.mockReturnValue(600)
      await expect(page()).resolves.toMatchObject({ messageId: expect.any(String) })
    } finally { up.mockRestore() }
  })
})
