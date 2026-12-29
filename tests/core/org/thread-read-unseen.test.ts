/**
 * The step `read_unseen` (src/core/org/thread-read-unseen.ts) counts, by id, what his words or his press marked read that he had
 * not read: put aside until later, or come after his card was drawn. It writes nothing. Invented garden data.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-read-unseen'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOneShape } from '../../../src/core/org/thread-one-shape-run.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { storedThreads } from '../../../src/core/org/threads-store.js'

type Raw = Record<string, any>
const step = 'read_unseen' as const, A = 'th-00000000000a', B = 'th-00000000000b'
/** His acts: typed words at 01:00, a press at 05:00, and the same two before their doors read anything else. */
const TYPED = '2026-12-29T01:00:00.000Z', PRESSED = '2026-12-29T05:00:00.000Z', EARLY = '2026-12-28T20:00:00.000Z', PRESSED_EARLY = '2026-12-29T03:00:00.000Z'
const before = (act: string, s: number) => new Date(Date.parse(act) - s * 1000).toISOString()
const rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const reply = (n: number, act: string, gap: number, more: Raw = {}): Raw => ({ name: `A${n}`, id: rp(n), n, from: 'answer', kind: 'answer', at: before(act, gap), filedAt: before(act, gap), text: `Bed ${n} is dug.`, acted: { at: act, how: 'reply' }, ...more })
const act = (n: number, at: string, more: Raw = {}): Raw => ({ id: `tm-${String(n).padStart(12, '0')}`, at, text: 'And the gate?', via: 'follow-up', n: 100 + n, req: 1, ...more })
const thread = (id: string, replies: Raw[], acts: Raw[], more: Raw = {}): Raw => ({ id, title: 'Beds', state: 'working', by: 'agent', createdAt: before(EARLY, 9000), updatedAt: PRESSED, messages: [{ ...act(1, before(EARLY, 8000)), via: 'chat', replies }, ...acts], ...more })
const put = async (threads: Raw[], node = 'bed-a') => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads }))
}
beforeEach(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

it('names what each door marked read unseen, in its kind and with its seconds, and leaves out the message he wrote on', async () => {
  const until = '2026-12-30T16:00:00.000Z', aside = { snoozed: { until, at: before(TYPED, 600), by: 'human' } }
  await put([
    thread(A, [
      reply(1, TYPED, 4), // the one he wrote on
      reply(2, TYPED, 7),
      reply(3, TYPED, 7200, aside),
      reply(4, TYPED, 7200, { snoozed: { until: before(TYPED, 60), at: before(TYPED, 600), by: 'human' } }), // its time was over: he had it before him
      reply(5, TYPED, 7000, { filedAt: before(TYPED, 45) }), // said long before, on the card since 45 seconds
      reply(6, TYPED, 200),
      reply(7, TYPED, 301),
      reply(8, TYPED, 5, { acted: { at: TYPED, how: 'ack' } }), // his own Acknowledge
      reply(9, EARLY, 3), // before the rule
    ], [act(2, TYPED, { re: 'tm-000000000001', reReplies: ['A1'], replyTo: { thread: A, id: rp(1) } }), act(3, EARLY)]),
    thread(B, [reply(11, PRESSED, 30), reply(12, PRESSED, 12, { kind: 'ask', ask: 'Dig on?' }), reply(13, PRESSED_EARLY, 3)], [act(12, PRESSED, { chose: true }), act(13, PRESSED_EARLY, { chose: true })],
      { closed: { at: PRESSED, by: 'human', how: 'acked' } }),
  ])
  const was = (await storedThreads('bed-a')).stored
  const { read_unseen: found, nodes, before: from, after: to } = await runOneShape({ dryRun: true, step })
  const on = (thread: string, n: number, door: string, gap: number, more: Raw = {}) => ({ node: 'bed-a', thread, reply: rp(n), door, gap, ...more })
  expect(found).toEqual({
    aside: [on(A, 3, 'typed', 7200, { until })],
    after: [on(A, 2, 'typed', 7), on(A, 5, 'typed', 45), on(B, 11, 'pressed', 30, { closed: true }), on(B, 12, 'pressed', 12, { closed: true, decision: true })],
    within: { s10: 1, s60: 4, s300: 5 },
  })
  expect([nodes.to_write, to, (await storedThreads('bed-a')).stored]).toEqual([0, from, was])
})

it('passes by what it is told to leave out, and says no word of a thread', async () => {
  await put([thread(A, [reply(2, TYPED, 7)], [act(2, TYPED)])])
  await put([thread(B, [reply(3, TYPED, 8)], [act(2, TYPED)])], 'bed-b')
  const dry = await runOneShape({ dryRun: true, step, skip: ['bed-b'] })
  expect(dry.read_unseen!.after.map((x) => [x.node, x.reply])).toEqual([['bed-a', rp(2)]])
  expect(JSON.stringify(dry)).not.toMatch(/dug|gate|Beds/)
})
