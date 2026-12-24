/**
 * The WS `chat` call answers only when its turn ends, so the sender is told sooner that its message
 * is written down: `chat:accepted`, naming the `sendId` it gave. The box lets go of the words then
 * (web/src/hooks/useChat.ts). Told before the write, a restart in between would lose them.
 *
 * The handler is captured by stubbing `registerMethod`; the turn is a stand-in that never ends.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-chat-accepted') }
})

const ws = vi.hoisted(() => ({
  methods: new Map<string, (payload: unknown, client: unknown) => Promise<unknown>>(),
  broadcast: vi.fn(),
}))
vi.mock('../../../src/web/ws/handler.js', () => ({
  registerMethod: (name: string, handler: (p: unknown, c: unknown) => Promise<unknown>) => { ws.methods.set(name, handler) },
  broadcastEvent: ws.broadcast,
  sendToClient: vi.fn(),
}))
const turn = vi.hoisted(() => ({ started: vi.fn() }))
vi.mock('../../../src/core/sessions/lane-turn.js', () => ({
  runLaneTurn: () => { turn.started(); return new Promise(() => {}) },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { registerChatRpc } from '../../../src/web/routes/chat.js'
import { createConversation } from '../../../src/core/conversations.js'
import { getDisplayHistory } from '../../../src/core/chat-history.js'

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  registerChatRpc()
})
afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

it('names the send once its message is in the history, while the turn still runs', async () => {
  const conv = await createConversation('general', 'Accepted')
  const written: Array<Promise<unknown>> = []
  ws.broadcast.mockImplementation((name: string) => {
    if (name === 'chat:accepted') written.push(getDisplayHistory('general', conv.id))
  })
  void ws.methods.get('chat')!({ message: 'hello', agentId: 'general', conversationId: conv.id, sendId: 'send-1' }, {})
  await vi.waitFor(() => expect(turn.started).toHaveBeenCalled(), { timeout: 20_000 })
  expect(ws.broadcast.mock.calls.filter(([name]) => name === 'chat:accepted'))
    .toEqual([['chat:accepted', { sendId: 'send-1', agentId: 'general', conversationId: conv.id }]])
  expect(JSON.stringify(await written[0])).toContain('hello')
})
