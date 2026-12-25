/**
 * One press reads what stands by its key, whatever view it is pressed in (2026-12-25: an Acknowledge on the newest update in By
 * conversation read an older one on another item, and Acknowledge all the day before read words no card had shown). Every key
 * the List, the Tree and By thread (one card) and By conversation (one item) draw on threads written as agents write them is
 * pressed through the store, as the page sends it: the replies it reads are the ones drawn beside it, and its Undo gives
 * exactly those back. A new view, or a new way to name a press, goes in VIEWS. Invented garden data, on both backends.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-press-each-view'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { namingReplies } from '../../../web/src/api/org-threads'
import { conversationsOf } from '../../../web/src/components/org/conversation-status'
import { eachOf } from '../../../web/src/components/org/request-each'
import { acksOf, requestBoxes } from '../../../web/src/components/org/request-one-answer'
import { ackAnswersPatch, everyBoxAck } from '../../../web/src/components/org/thread-card-ack'
import { boxesOfCard } from '../../../web/src/components/org/thread-card-boxes-model'
import { messageRowsOf } from '../../../web/src/components/org/thread-message-rows'
import { itemsOfThread } from '../../../web/src/components/org/thread-time-model'
import { requestSwitches } from '../../helpers/request-page'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

type Shown = Parameters<typeof conversationsOf>[0]
type Box = ReturnType<typeof requestBoxes>['open'][number]
const NONE = new Set<string>()
let NODE = 'node-one-press'
let n = 0
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const SAID = ['One bed gets the noon water.', 'The hose by the shed leaked and has a new washer.', 'A second pump costs 40 and comes on Monday.', 'All three beds are wet by half past twelve, measured today.']

/** The boxes each view draws of a thread. */
const VIEWS: Record<string, (t: Shown, raw: OrgThread) => Box[]> = {
  'one card (List, Tree, By thread)': (t, raw) => requestBoxes(messageRowsOf(everyBoxAck(boxesOfCard(t as never, cardView(t as never, NONE, { reply: true }) as never, NONE, false, Date.now())), { title: raw.title }, false), t, conversationsOf(t)!).open,
  'By conversation': (t) => itemsOfThread(t as never, NONE, Date.now(), { decision: (x) => ({ stored: x, decides: false }), everyAck: true, once: true, status: true }).filter((c) => !c.read).map((c) => c.b as unknown as Box),
}

/** Threads as agents write them: `say` is a thread_update with a result for him (plain progress is handled as it is written), `ask` his message. */
const WRITTEN: Record<string, () => Promise<string>> = {
  'one the agent opened, each update after the last': async () => {
    const t = await store.openNodeThread(NODE, { from: 'node', title: 'Water at noon too', text: SAID[0]!, state: 'answered' } as never, 'agent')
    for (const words of SAID.slice(1)) await say(t.id, words)
    return t.id
  },
  'one his question opened, each update after the last': async () => {
    const id = await ask()
    for (const words of SAID) await say(id, words)
    return id
  },
  'one with every other update read before the next came': async () => {
    const id = await ask()
    for (const [i, words] of SAID.entries()) { await say(id, words); if (i % 2 === 0) await readAll(id) }
    return id
  },
  'one the agent opened, with every other update read before the next came': async () => {
    const t = await store.openNodeThread(NODE, { from: 'node', title: 'Water at noon too', text: SAID[0]!, state: 'answered' } as never, 'agent')
    await readAll(t.id)
    for (const [i, words] of SAID.slice(1).entries()) { await say(t.id, words); if (i % 2 === 1) await readAll(t.id) }
    return t.id
  },
}
const tick = () => new Promise((r) => setTimeout(r, 4))
async function ask(): Promise<string> {
  await tick()
  return (await store.fileThreadMessage(NODE, { text: 'Can all three beds get water at noon?', via: 'chat', at: new Date().toISOString() })).thread.id
}
async function say(id: string, words: string): Promise<void> { await tick(); await store.patchThread(NODE, id, { reply: words, state: 'answered' } as never, 'agent') }
/** He reads what stands on the thread now, each by its own name. */
async function readAll(id: string): Promise<void> {
  await tick()
  const names = requestsOf(await read(id) as never).flatMap((r) => r.replies.filter((x) => !x.acted).map((x) => ({ req: r.no!, ...(r.node ? { node: r.node } : {}), name: x.name })))
  await store.patchThread(NODE, id, { ack_replies: names } as never, 'human')
}
/** Each text said on the thread, and whether he read it. */
const acts = async (id: string) => Object.fromEntries(requestsOf(await read(id) as never).flatMap((r) => r.replies.map((x) => [x.text, x.acted?.how === 'ack'])))

/** Every key a box has, with the texts drawn beside it: the box's own, and each of its messages'. */
function keysOf(t: Shown, b: Box): Array<{ acks: Array<{ id: string; at: string }>; drawn: string[] }> {
  const pieces = [{ text: b.text, at: b.at }, ...(b.more ?? [])]
  const whole = b.ack ? [{ acks: acksOf(b), drawn: pieces.map((p) => p.text ?? '') }] : []
  return [...whole, ...pieces.map((p) => ({ acks: eachOf(t as never, b as never, p as never).acks, drawn: [p.text ?? ''] })).filter((k) => k.acks.length)]
}

afterAll(async () => {
  requestSwitches(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-one-press-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { threads: true, threads_ack_stays: true, threads_request_response: true } } as never)
    await refreshPromptInputs()
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    requestSwitches(true)
  })

  for (const [view, boxesOf] of Object.entries(VIEWS)) for (const [how, write] of Object.entries(WRITTEN)) {
    it(`${view}, ${how}: each key reads what stands by it alone, and its Undo gives that back`, async () => {
      let pressed = 0
      for (let k = 0; ; k++) {
        NODE = `node-one-press-${++n}`
        const id = await write()
        const raw = await read(id), t = { ...raw, status5: status5Of(raw as never, Date.now()) } as never as Shown
        const keys = boxesOf(t, raw).flatMap((b) => keysOf(t, b))
        if (k >= keys.length) break
        pressed++
        const before = await acts(id), { acks, drawn } = keys[k]!
        const right = Object.fromEntries(Object.entries(before).map(([text, was]) => [text, was || drawn.some((d) => d.includes(text))]))
        const { ack_answers } = ackAnswersPatch(acks) as { ack_answers: Array<{ id: string }> }
        const after = await store.patchThread(NODE, id, namingReplies(ackAnswersPatch(acks)) as never, 'human')
        expect(await acts(id), `key ${k} (${JSON.stringify(acks)}) beside ${JSON.stringify(drawn)}`).toEqual(right)
        const undo = (after as { ackUndo?: Array<{ at: string; boxes: string[] }> }).ackUndo?.at(-1)
        expect(undo, 'the press is kept for its Undo').toBeTruthy()
        await store.patchThread(NODE, id, { unack: { at: undo!.at, boxes: ack_answers.length ? undo!.boxes : [] } } as never, 'human')
        expect(await acts(id), `the Undo of key ${k}`).toEqual(before)
      }
      expect(pressed, 'he has something to press').toBeGreaterThan(0)
    })
  }
})
