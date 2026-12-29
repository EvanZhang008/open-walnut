/**
 * The step `requests_untitled` (src/core/org/thread-requests-untitled.ts) counts the Requests on open cards that no AI gave a
 * title, and the AI's messages of the last 24 hours that stand in no Request. It writes nothing. Invented garden data.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-requests-untitled'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { writerState } from '../../../src/core/org/thread-requests-untitled.js'
import { runOneShape } from '../../../src/core/org/thread-one-shape-run.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { storedThreads } from '../../../src/core/org/threads-store.js'

type Raw = Record<string, any>
const NOW = Date.parse('2026-12-29T12:00:00.000Z'), ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const th = (n: number) => `th-${String(n).padStart(12, '0')}`, tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const his = (n: number, min: number, more: Raw = {}): Raw => ({ id: tm(n), at: ago(min), text: 'Which bed gets the sun?', via: 'chat', n, req: n, round: 'A', ...more })
const reply = (n: number, min: number, more: Raw = {}): Raw => ({ name: `A${n}`, id: rp(n), n: 50 + n, from: 'summary', kind: 'update', at: ago(min), filedAt: ago(min), text: `Bed ${n} is dug.`, placed: true, ...more })
const card = (n: number, messages: Raw[], more: Raw = {}): Raw => ({ id: th(n), title: 'Beds', titled: true, state: 'answered', by: 'agent', createdAt: ago(3000), updatedAt: ago(5), messages, ...more })
const post = (more: Raw = {}): Raw => ({ text: 'Two beds are free.', at: ago(2000), from: 'task', by: 'agent', ...more })
const put = async (threads: Raw[], node = 'bed-a') => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads }))
}
beforeEach(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

it('names the Requests with no title on open cards and the messages in no Request by their door, and writes nothing', async () => {
  const asked = { answer: { text: 'The south one.', at: ago(2800) } }
  await put([
    // Titled, then one with none that two messages are in; an answer under it, a decision, which always stands in one, and three messages that answer none of his.
    card(1, [
      his(1, 2900, { asks: 'The sunny bed', ...asked }),
      his(2, 200, { replies: [reply(1, 100, { kind: 'answer', from: 'answer' })] }),
      his(3, 90, { sameAs: tm(2), replies: [
        reply(2, 80, { noAnswer: true, write: 'row-1' }), reply(3, 70, { noAnswer: true, write: 'oc-a1' }), reply(4, 60, { noAnswer: true, kind: 'ask', ask: 'Dig it?', askId: 'aq-1' }), reply(5, 50, { noAnswer: true, write: 'oc-c3' }), reply(9, 45, { noAnswer: true }),
        // Older than a day, a merge's line, and words that only tell how the work goes.
        reply(6, 1500, { noAnswer: true }), reply(7, 40, { noAnswer: true, mergeOf: th(9) }), reply(8, 30, { noAnswer: true, told: true }),
      ] }),
    ], { turnWrites: [{ sid: 's-1', at: ago(80), row: 'row-1' }, { sid: 's-1', at: ago(70), op: 'thread_update', call: 'oc-a1' }, { sid: 's-1', at: ago(50), op: 'Quinces and medlars', call: 'oc-c3' }] }),
    // First posts: the AI's own, a letter's, and one with a title.
    card(2, [], { opener: post() }), card(3, [], { opener: post({ from: 'letter' }), letter: { id: 'lt-1', task: 'bed-a', options: [] } }), card(4, [], { opener: post({ asks: 'Pick a bed' }) }),
    // His thanks with nothing before it asks no Request.
    card(7, [his(7, 60, { text: 'ok, thanks', asksNothing: true })]),
    card(5, [his(5, 300)], { closed: { at: ago(100), by: 'human', how: 'acked' } }),
  ])
  await put([card(6, [his(6, 300)])], 'bed-b')
  const was = [await storedThreads('bed-a'), await storedThreads('bed-b')].map((x) => JSON.stringify(x.stored))
  const all = await runOneShape({ dryRun: true, step: 'requests_untitled', now: NOW }), found = all.requests_untitled!
  expect(found).toMatchObject({
    cards: 6, titled: 1, untitled: 2, on_cards: 2, first_posts: 2, made_by: { letter: 1, thread_create: 1 },
    last_24h: { written: 6, under_untitled: 2, no_request: 4, by_door: { card_line: 1, op: 1, thread_update: 1, unknown: 1 } },
  })
  expect(found.where.his).toEqual([{ node: 'bed-a', thread: th(1), message: tm(2), messages: 2 }, { node: 'bed-b', thread: th(6), message: tm(6), messages: 1 }])
  expect(found.where.first_posts).toEqual([{ node: 'bed-a', thread: th(2), made_by: 'thread_create' }, { node: 'bed-a', thread: th(3), made_by: 'letter' }])
  expect(found.where.no_request.map((x) => [x.reply, x.door])).toEqual([[rp(2), 'card_line'], [rp(3), 'thread_update'], [rp(5), 'op'], [rp(9), 'unknown']])
  expect(found.tasks).toEqual([{ node: 'bed-a', state: 'gone', untitled: 1, first_posts: 2 }, { node: 'bed-b', state: 'gone', untitled: 1, first_posts: 0 }])
  expect([undefined, { phase: 'COMPLETE', session_id: 's-1' }, { phase: 'IN_PROGRESS', session_ids: ['s-1'] }, { phase: 'TODO', session_ids: [] }].map((t) => writerState(t as never))).toEqual(['gone', 'finished', 'open', 'no_session'])
  expect([all.nodes.to_write, all.not_adding_up.count]).toEqual([0, 0])
  expect([await storedThreads('bed-a'), await storedThreads('bed-b')].map((x) => JSON.stringify(x.stored))).toEqual(was)
  // What the run is told to leave out is in no number.
  const less = await runOneShape({ dryRun: true, step: 'requests_untitled', now: NOW, skip: ['bed-b', th(3)] })
  expect(less.requests_untitled).toMatchObject({ untitled: 1, first_posts: 1 })
})
