/**
 * A question he answered in words, which the task asks again knowing them (`same_ask_reason`), through the end of the turn that asked it: it waits
 * on one card, and the task's row says so, until he answers it there. So does a question that waits on a card of the task's own after a later
 * turn of it, whatever that turn's own report says.
 *
 * Through the real doors: his messages, the report's own route, the card lines of a reply at a real turn end and the status answer after it
 * (tests/helpers/reply-card-flow.ts). Mocked: constants and the Claude CLI. Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-asked-on-purpose', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getTask } from '../../src/core/task-manager.js'
import { patchThread, readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'
import { cardOf, cliStarts, cliTakes, flow, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SWITCHES = {
  ask_threads: true, task_threads: true, threads_one_card: true, threads_card_boxes: true, threads_ask_is_needs: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_pop_up: true, threads_ack_every_card: true, asks_once_across_org: true,
}
const SOON = { timeout: 15_000, interval: 100 }
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Working in the garden.'
const PICKS = ['Yes', 'No']
/** The status answer of a session that asks him `ask` at its turn's end. */
const asksAtTheEnd = (ask: string): string => [
  'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, 'FOR_USER_ASK_OWN: spending: it uses twice the seed packets set aside for the beds', 'FOR_USER_ASK_KIND: single',
  'FOR_USER_ASK_OPTIONS: Yes (recommended) | No', 'FOR_USER_NOW: All is laid out.', 'FOR_USER_NEXT: He picks, then I start.'].join('\n')

const stored = async (id: string): Promise<OrgThread> => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
/** The cards that wait on him, as his page reads them. */
async function waiting(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads?rows=whole&limit=100`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.filter((t) => !t.closed && asAsked(t as never).state === 'needs')
}
const asksOn = async (id: string): Promise<boolean> => (await waiting()).some((t) => t.id === id)
const report = async () => (await getTask(flow.taskId))!.status_report

/** The task's session asks `ask` in its report, by the route its task_report_set calls. */
async function reportAsks(ask: string, more: object = {}): Promise<string> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/report`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': flow.sid },
    body: JSON.stringify({ state: 'needs', ask, ask_more: 'The boards came this morning.', ask_kind: 'single', ask_options: PICKS, user_kind: 'user_own', user_kind_why: 'He works in the garden himself', ...more }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
  const id = (await report())!.ask_id!
  expect(id).toMatch(/^ask-/)
  return id
}
/** A subject he opened, answered at once. */
async function subject(title: string): Promise<string> {
  await say(`${title}: have a look at it, please.`)
  const rows = await cliTakes(), id = await cardOf(rows[0]!)
  flow.statusAnswer = WORKING
  await questionAfter(await turnEnds(rows, `I looked at it.\n\n<walnut-card thread="${id}" state="answered" title="${title}"/>`))
  return id
}
const line = (id: string, ask: string, why: string): string =>
  `<walnut-card thread="${id}" state="needs" ask="${ask}" summary="${why} After your pick I start on it the same day." options="Yes (recommended); No" kind="user_own" why="he works in the garden himself"/>`
/** One turn, started by a message of his on `on`, whose reply ends in these card lines. */
async function turnWith(on: string, lines: readonly string[], statusAnswer = WORKING): Promise<void> {
  await say('How far are you?', on)
  const rows = await cliTakes()
  flow.statusAnswer = statusAnswer
  await questionAfter(await turnEnds(rows, `Both are measured.\n\n${lines.join('\n')}`))
}
async function send(message: string, extra: object): Promise<void> {
  const ws = new WebSocket(`${flow.base.replace('http', 'ws')}/ws`, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: flow.sid, message, ...extra } })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}
/** He presses a choice of what the card asks him. */
async function picks(id: string, choice: string): Promise<void> {
  const shown = asAsked((await waiting()).find((t) => t.id === id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(choice, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(id)).messages.at(-1)?.text).toBe(choice), SOON)
}
/** Words of his that pick nothing, sent to the question the card asks him: they end it there, and wait for their answer. */
async function writesOn(id: string, words: string): Promise<void> {
  await send(words, { threadId: id, ...boxWire(keptQuestionOf(asAsked((await waiting()).find((t) => t.id === id) as never))?.box) })
  await vi.waitFor(async () => expect((await stored(id)).messages.map((m) => m.text)).toContain(words), SOON)
  expect((await stored(id)).state).not.toBe('needs')
}
/** The one question that waits on him, on one card, and the row that says so. */
async function waitsOnce(ask: string, when: string): Promise<string> {

  const now = async () => ({ asks: (await waiting()).map((t) => asAsked(t as never).ask), row: (await getTask(flow.taskId))?.user_status?.state })
  await vi.waitFor(async () => expect(await now(), when).toEqual({ asks: [ask], row: 'needs' }), SOON)

  await new Promise((r) => setTimeout(r, 400)); expect(await now(), `${when}, a moment later`).toEqual({ asks: [ask], row: 'needs' })
  return (await waiting())[0]!.id
}
const DONE = 'FOR_USER_STATE: done\nFOR_USER_NOW: The ladder is back in the shed.'
const NEW = { same_ask_reason: 'The price went up since he wrote.' }

beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-0000001dca3e', title: 'Garden jobs', project: 'Garden' })
  await setTag(true, SWITCHES)
}, 60_000)
afterAll(stopFlow)
beforeEach(async () => {
  for (const t of (await readThreads(flow.taskId)).threads.filter((x) => !x.closed)) await patchThread(flow.taskId, t.id, { close: 'dropped' }, 'human')
})

/** What he writes: to the question, in its own box or field; asking back; or to the card alone, naming no question of it. */
const SAID = { 'a plain sentence': 'Not from that yard please.', 'a question back': 'Could it also come in June?', 'words to the card alone': 'Mind the new seedlings by the gate.' } as const
type Said = keyof typeof SAID
async function says(card: string, said: Said): Promise<void> {
  if (said !== 'words to the card alone') return writesOn(card, SAID[said])
  await send(SAID[said], { threadId: card })
  await vi.waitFor(async () => expect((await stored(card)).messages.map((m) => m.text)).toContain(SAID[said]), SOON)
}
/** The task asks it again in its report: with its reason at once; without one a refusal tells it his words first, and the same again goes through. */
async function asksAgain(ask: string, reason: boolean): Promise<void> {
  if (reason) { await reportAsks(ask, NEW); return }
  const put = () => fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/report`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': flow.sid }, body: JSON.stringify({ state: 'needs', ask, ask_kind: 'single', ask_options: PICKS, user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }) })
  const first = await put(); if (first.status === 200) return
  expect(first.status).toBe(409); const again = await put(); expect(again.status, await again.text()).toBe(200)
}

/** Who asks it: a card line of the task; its report, in the turn that answers a message of his; or its report in a turn of its own, where no card is open. */
const KINDS = ['a card line asks it', 'the report asks it as he writes on a card', 'the report asks it with no card open'] as const
async function asked(kind: (typeof KINDS)[number], ask: string): Promise<string> {
  if (kind === KINDS[2]) {
    flow.statusAnswer = WORKING
    await reportAsks(ask)
    await questionAfter(await noticeTurnEnds('The tool task wrote: both are measured.', 'Both are measured.'))
  } else {
    const card = await subject(`Stones for ${ask.toLowerCase().replace('?', '')}`)
    if (kind === KINDS[0]) await turnWith(card, [line(card, ask, 'The yard closes at six.')])
    else { await say('How far are you?', card); const rows = await cliTakes(); cliStarts(rows); await reportAsks(ask); flow.statusAnswer = WORKING; await questionAfter(await turnEnds(rows, 'Both are measured.')) }
  }
  return waitsOnce(ask, 'asked')
}

describe.each(KINDS)('%s', (kind) => {
  it.each((Object.keys(SAID) as Said[]).flatMap((what) => [true, false].map((reason, i) => [what, reason ? 'with its reason' : 'with no reason', i ? DONE : WORKING, reason] as const)))('he writes %s and the turn that read it asks the same again %s: it waits once, after that turn and the next, until he picks', async (what, _r, said, reason) => {
    const ask = `Order the gravel ${KINDS.indexOf(kind)} ${what} ${reason}?`, card = await asked(kind, ask)
    await says(card, what)
    const rows = await cliTakes(); cliStarts(rows)
    await asksAgain(ask, reason)
    flow.statusAnswer = said
    await questionAfter(await turnEnds(rows, 'I asked the yard for the new price.'))
    expect(await waitsOnce(ask, 'after the turn that asked it again'), 'on the card it stood on').toBe(card)
    flow.statusAnswer = DONE
    await questionAfter(await noticeTurnEnds('The tool task wrote: the ladder is free.', 'The ladder is free.'))
    const on = await waitsOnce(ask, 'after a later turn')
    await picks(on, 'Yes')
    await vi.waitFor(async () => expect(await waiting()).toEqual([]), SOON)
  }, 120_000)
  // The report stops asking a moment after his words, before the task asks again; and the status answer names no state.
  it.each((['a plain sentence', 'a question back'] as const).flatMap((what) => [true, false].map((reason) => [what, reason ? 'with its reason' : 'with no reason', reason] as const)))('he writes %s, the report asks nothing by then, and the same is asked again %s in a turn that ends with no state: it waits once, until he picks', async (what, _r, reason) => {
    const ask = `Order the fleece ${KINDS.indexOf(kind)} ${what} ${reason}?`, card = await asked(kind, ask)
    await says(card, what)
    const rows = await cliTakes(); cliStarts(rows)
    await vi.waitFor(async () => expect((await report())?.ask).toBeUndefined(), SOON)
    await asksAgain(ask, reason)
    flow.statusAnswer = 'FOR_USER_NOW: The price is asked for.'
    await questionAfter(await turnEnds(rows, 'I asked the yard for the new price.'))
    const on = await waitsOnce(ask, 'after the turn that asked it again')
    expect(on, 'on the card it stood on').toBe(card)
    await picks(on, 'Yes')
    await vi.waitFor(async () => expect(await waiting()).toEqual([]), SOON)
  }, 120_000)
  it.each(Object.keys(SAID) as Said[])('he writes %s and the status answer of the turn that read it asks the same again: it waits once, until he picks', async (what) => {
    const ask = `Order the edging ${KINDS.indexOf(kind)} ${what}?`, card = await asked(kind, ask)
    await says(card, what)
    flow.statusAnswer = asksAtTheEnd(ask)
    await questionAfter(await turnEnds(await cliTakes(), 'I asked the yard for the new price.'))
    const on = await waitsOnce(ask, 'after the turn that asked it again')
    expect(on, 'on the card it stood on').toBe(card)
    await picks(on, 'Yes')
    await vi.waitFor(async () => expect(await waiting()).toEqual([]), SOON)
  }, 120_000)
  it('asked and not answered: a later turn whose own report says done leaves the row at Needs you', async () => {
    const ask = `Order the slabs ${KINDS.indexOf(kind)}?`
    await asked(kind, ask)
    flow.statusAnswer = DONE
    await questionAfter(await noticeTurnEnds('The tool task wrote: the ladder is free.', 'The ladder is free.'))
    await waitsOnce(ask, 'after a later turn')
  }, 120_000)
})
