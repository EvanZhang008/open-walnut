/**
 * What an agent says on a card after he acknowledged its last answer is on that card (2026-12-25: a result told in the
 * chat, its line `state="wip" needs="you"`, was on no card, and no refusal said so). His Acknowledge covers what he read,
 * so nothing it read comes back; new words of the chat reply are the agent's own, whatever state their line gives, and
 * whether he must read them is that state's to say. Through the turn end's own door, on both stores. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-after-ack'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards } from '../../../src/core/org/reply-card.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { ackHoldsResult } from '../../../src/core/org/thread-known.js'
import { unwrittenRefusals } from '../../../src/core/org/reply-card-told.js'
import { planThreadWrites } from '../../../src/core/sessions/status-threads.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

let n = 0, NODE = ''
const at = (sec: number) => new Date(Date.now() + sec * 1000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const OLD = 'The compost bin stands behind the shed.'
const NEW = 'The bin is full since this morning. A second one costs 40 dollars and fits beside it.'

/** A question of his, answered, the answer acknowledged on its card. */
async function acknowledged() {
  const q = await store.fileThreadMessage(NODE, { text: 'Where does the compost bin go?', via: 'chat', at: at(-600) })
  const id = q.thread.id
  await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: OLD, at: at(-500) }]]))
  await store.patchThread(NODE, id, { state: 'answered', reply: OLD }, `task:${NODE}`)
  await store.patchThread(NODE, id, { close: 'acked' }, 'human')
  expect(ackHoldsResult(await read(id) as never), 'his Acknowledge holds its result').toBe(true)
  return id
}
/** A turn no message of his started ends with these words on the card of `id`. */
const turnSays = (id: string, words: string, line: string) => applyReplyCards({
  task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: `sid-${NODE}`, endedAt: at(0),
  reply: `<walnut-card open="${id}"/>\n${words}\n\n<walnut-card thread="${id}" ${line}/>`, turn: { after: at(-60), upTo: at(0) } as never,
})
const said = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies.map((x) => ({ text: x.text, id: x.id })))

afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `garden-${++n}`
    _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
    setThreadsRequests(true); setRequestResponse(true); setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
  })

  it.each([
    ['an update while the work goes on', 'state="wip" needs="you" latest="The bin is full"', true],
    ['an update beside a snooze', 'state="snoozed" needs="you" until="4h" latest="The bin is full"', true],
    ['a result', 'state="done" latest="The bin is full"', true],
    ['a result, with a question he asked', 'state="done" asks="Is one bin enough?" latest="The bin is full"', true],
  ])('%s is on the card, his acknowledged answer stays acknowledged', async (_name, line, mustRead) => {
    const id = await acknowledged()
    const out = await turnSays(id, NEW, line)
    expect(out.refused).toEqual([])
    const t = await read(id), rows = await said(id), s = status5Of(t as never, Date.now())
    const stood = rows.filter((r) => r.text === NEW)
    expect(stood.length, JSON.stringify(rows)).toBe(1)
    expect(s.messages[stood[0]!.id!] === 'read' || s.messages[stood[0]!.id!] === 'decide', JSON.stringify(s)).toBe(mustRead)
    for (const r of rows.filter((x) => x.text === OLD)) expect(s.messages[r.id!]).toBe('acknowledged')
  })

  it('the words he acknowledged, said again, bring nothing back', async () => {
    const id = await acknowledged()
    await turnSays(id, OLD, 'state="wip" needs="you" latest="Behind the shed"')
    const s = status5Of(await read(id) as never, Date.now())
    for (const r of await said(id)) expect([r.text, s.messages[r.id!]]).toEqual([OLD, 'acknowledged'])
  })
  it('a line whose words are held off the card is never said to be written, though its latest line went on', async () => {
    const id = await acknowledged(), t = await read(id)
    const plan = planThreadWrites({ ...(await store.readThreads(NODE)) }, [{ id, title: t.title, state: 'working', progress: NEW, latest: 'The bin is full', upTo: t.messages.at(-1)!.id }], [])
    expect(plan.outcomes.map((o) => [o.why, o.news])).toEqual([['acked', true]])
    expect(unwrittenRefusals(plan.outcomes).map((r) => r.thread)).toEqual([id])
  })
})
