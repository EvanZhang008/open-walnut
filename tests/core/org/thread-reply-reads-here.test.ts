import fsp from 'node:fs/promises'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-reads-here'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { forgetBoxInput } from '../../../src/core/org/box-input-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import * as store from '../../../src/core/org/threads-store.js'

const NODE = 'garden'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((x) => x.id === id)!

afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
beforeEach(async () => {
  await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
  forgetBoxInput()
  setThreadsRequests(true)
})

let turn = 0
async function hisWords(id: string, message: string, re: string, at?: string) {
  const cap = (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message, inChat: true, threadId: id, key: `here-${++turn}`, box: { re, ...(at ? { at } : {}) } } as never))!
  await cap.commit({ told: false })
  return (await read(id)).messages.at(-1)!
}

/** Item one asks about the plums (three unread answers), item two about the ladder; one later answer covers the last line of each. */
async function twoItems() {
  const first = await store.fileThreadMessage(NODE, { text: 'How are the pears?', via: 'chat', at: ago(90) })
  const id = first.thread.id
  await store.setThreadAnswers(NODE, new Map([[first.message.id, { text: 'The pears are pruned.', at: ago(80) }]]))
  const plums = (await store.fileThreadMessage(NODE, { text: 'And when do the plums come?', via: 'follow-up', at: ago(70), threadId: id })).message.id
  await store.setThreadAnswers(NODE, new Map([[plums, { text: 'The plums come in August.', at: ago(60) }]]))
  await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => {
    if (m.id !== plums) return m
    const { answer: _answer, answerFiled: _filed, ...rest } = m
    return { ...rest, replies: ['The plums come in August.', 'Two trees carry more than last year.', 'One branch is broken.'].map((text, i) => ({ ...m.replies![0]!, name: `A${i + 1}`, id: `rp-00000000000${i}`, text, at: ago(60 - i), filedAt: ago(60 - i) })) }
  }) })) as OrgThread[] } }))
  const later = await store.fileThreadMessage(NODE, { text: 'Or later, if it rains?', via: 'chat', at: ago(20), threadId: id, re: plums } as never)
  const ladder = await hisWords(id, 'Is the ladder still out there?', first.message.id)
  const answer = { text: 'The ladder is back in the shed.', at: new Date().toISOString() }
  await store.setThreadAnswers(NODE, new Map([plums, later.message.id, ladder.id].map((m) => [m, answer])))
  return { id, plums, ladder: ladder.id, answer }
}
const repliesOf = async (id: string, message: string) => (await read(id)).messages.find((m) => m.id === message)?.replies ?? []

it('his words under one item leave the unread answers of another item unread, though one answer covered both', async () => {
  const { id, plums, ladder, answer } = await twoItems()
  await hisWords(id, 'And please cut the hedge tomorrow.', ladder, answer.at)
  const older = (await repliesOf(id, plums)).filter((r) => r.text !== answer.text)
  expect(older.map((r) => [r.text, r.acted?.how])).toEqual([
    ['The plums come in August.', undefined], ['Two trees carry more than last year.', undefined], ['One branch is broken.', undefined],
  ])
})

it('they still read the answer he wrote under, in every item it stands in', async () => {
  const { id, answer, ladder } = await twoItems()
  await hisWords(id, 'And please cut the hedge tomorrow.', ladder, answer.at)
  const its = (await read(id)).messages.flatMap((m) => m.replies ?? []).filter((r) => r.text === answer.text)
  expect(its.length).toBeGreaterThan(0)
  expect(its.map((r) => r.acted?.how)).toEqual(its.map(() => 'reply'))
})

it('nor does the one answer as the card summary read the other item\'s updates written by thread_update', async () => {
  const { id, plums, ladder, answer } = await twoItems()
  await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id !== id ? t : { ...t, reply: answer.text, replyAt: answer.at, state: 'answered',
    messages: t.messages.map((m) => (m.id !== plums ? m : { ...m, replies: m.replies!.map((r) => (r.text === answer.text ? r : { ...r, from: 'summary' })) })) })) as OrgThread[] } }))
  await hisWords(id, 'And please cut the hedge tomorrow.', ladder, answer.at)
  expect((await repliesOf(id, plums)).filter((r) => r.text !== answer.text).map((r) => r.acted?.how)).toEqual([undefined, undefined, undefined])
})
