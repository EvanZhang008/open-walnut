/**
 * His pick on a decision reads on the page exactly what the server reads with it, and what he had read
 * before is never unread after it; any other unread message still keeps the card his. Each card is as the
 * store serves it. Invented garden data.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-pick-reads'))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import * as store from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'

const NOW = Date.now()
const at = (m: number) => new Date(NOW - m * 60_000).toISOString()
const said = (n: number, m: number, text: string, answer?: string, x = {}) => ({ id: `tm-00000000000${n}`, at: at(m), text, via: 'chat', readsNothing: true, ...(answer ? { answer: { text: answer, at: at(m - 3), part: true } } : {}), ...x })
const known = { through: 'tm-000000000001', at: at(20) }
const words = { reply: 'The nights are at 9 degrees.', replyAt: at(10) }
const recorded = { req: 1, replies: [{ name: 'A1', n: 1, id: 'rp-000000000001', at: at(10), kind: 'ask', from: 'ask', ask: 'Now or wait?', askId: 'ak-1', text: 'Now or wait?' }] }

const CASES: Array<[string, boolean, object]> = [
  ['the words it came with, recorded by no reply, are read with the pick', false, { ...words, messages: [said(1, 40, 'Hardened off?', 'Yes, a week.', { readAt: at(20) })] }],
  ['the same with his own unanswered message', false, { ...words, messages: [said(1, 40, 'Plan the bed.')] }],
  ['an answer read by the known mark alone stays read', false, { known, messages: [said(1, 40, 'Poles up?', 'Up.')] }],
  ['his own bare message is never his to read', false, { messages: [said(1, 15, 'How far apart?')] }],
  ['another unread answer with no request number still counts', true, { ...words, messages: [said(1, 40, 'Dug?', 'Dug.', { readAt: at(20) }), said(2, 15, 'Sun?', 'Six hours.')] }],
  ['an unread update beside a recorded decision still counts', true, { askId: 'ak-1', reply: 'The hose is mended.', replyAt: at(30), messages: [said(1, 40, 'Dig?', undefined, recorded)] }],
]

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})

it.each(CASES)('%s', async (name, his, card) => {
  const node = `node-pick-${CASES.findIndex((c) => c[0] === name)}`
  const thread = { id: 'th-000000000001', title: 'Basil', titled: true, state: 'needs', createdAt: at(90), updatedAt: at(10), needsAt: at(10), ask: 'Now or wait?', options: [{ id: 'a', label: 'Now' }, { id: 'b', label: 'Later' }], ...card }
  await fsp.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [thread] }))
  const [served] = (await store.readThreads(node)).threads
  expect(leftOnPress(served as never, [{ id: 'decision' }]).his).toBe(his)
})
