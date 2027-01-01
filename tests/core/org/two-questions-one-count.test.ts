/**
 * A card that asks him two questions counts as one that needs him for as long as one of them waits: at his press on the other, as his
 * answer is out, once the server has it, and after a reload alike (web thread-sweep-page-model.ts pageSweep; the lighter bar's keys,
 * useLightBar.ts lightCount). Once the question of the decision's box is answered, the one the card keeps stands in that box, so his
 * press names the question it answered (thread-pressed.ts Press.asks): read as a press on the box alone it took the other one with it,
 * and the bar said "All seen". Every shape: which of the two he answers, by a pick, in words or by an Acknowledge, and an answer he has
 * not read beside one question. Through the real store. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-two-questions-count'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { DECISION_ACK_TEXT } from '../../../src/core/org/decision-ack.js'
import { boxFields } from '../../../src/core/org/thread-capture.js'
import { drawnGroups, groupThreads } from '../../../src/core/org/thread-groups.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { status5Of, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import type { OrgThread } from '../../../web/src/api/org-threads'
import { DECISION_BOX, elseWaits, NO_STAYS, stayBoxes, stayChose, type AckStays } from '../../../web/src/components/org/ack-stay'
import { ACK_WORD } from '../../../web/src/components/org/stay-words'
import { settleStays } from '../../../web/src/components/org/ack-stay-draw'
import { asAsked, askedNow, heldAsAsked } from '../../../web/src/components/org/kept-question'
import { heardOn, type HeardBox } from '../../../web/src/components/org/thread-drawn-now'
import { heldBy, pageSweep } from '../../../web/src/components/org/thread-sweep-page-model'
import { lightCount } from '../../../web/src/components/org/useLightBar'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { requestSwitches } from '../../helpers/request-page'

type Raw = Record<string, any>
const ASKS = { bed: { q: 'Larch or oak for the raised bed?', options: ['Larch', 'Oak'] }, net: { q: 'Which net for the ferns?', options: ['The green one', 'The black one'] } } as const
type Which = keyof typeof ASKS
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }
const NONE = new Set<string>()
let N = ''

beforeEach(async () => {
  closeThreadsDb(); _resetThreadsBackendForTesting(true)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); requestSwitches(true); setAnswerBeforeAsk(true)
  N = (await addTask({ title: 'Garden lead', project: 'Garden' } as never)).task.id
  await updateTaskRaw(N, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
})
afterAll(async () => { requestSwitches(false); setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** Each write at a time of its own. */
const tick = () => { const from = Date.now(); return vi.waitFor(() => { if (Date.now() <= from + 1) throw new Error('the clock has not moved') }, { interval: 1 }) }
const row = async (id: string): Promise<OrgThread> => { const t = (await readThreads(N)).threads.find((x) => x.id === id)!; return { ...t, status5: status5Of(t as never, Date.now()) } as never }
const patch = async (id: string, p: Raw) => { await tick(); await patchThread(N, id, p as never, `task:${N}` as never, {} as never, { author: true } as never) }
const ask = (id: string, w: Which) => patch(id, { state: 'needs', decision: 'new', ask: ASKS[w].q, reply: `${ASKS[w].q} Both are in the shed.`, options: ASKS[w].options, ...KIND })
const card = async (...asks: Which[]): Promise<string> => {
  const id = (await fileThreadMessage(N, { text: 'How is the bed?', at: new Date().toISOString(), via: 'chat', newThread: true, title: 'The garden' } as never)).thread.id
  for (const w of asks) await ask(id, w)
  return id
}

/** What the page says of the card `t` with the presses `m` on it: in how many cards he is needed, and the questions and answers of them. */
function said(t: OrgThread, m: AckStays = NO_STAYS) {
  const now = Date.now(), sweep = pageSweep({ groups: drawnGroups(groupThreads([t] as never, now)) as never, rows: [t], held: heldBy(m.stays), shown: () => true, shared: NONE }, undefined, now)
  const light = lightCount({ sweep, rows: [t], stays: m.stays, now } as never)
  return { cards: sweep.count.needs.length, decide: light.decide, read: light.read }
}

type How = 'a pick' | 'words' | 'an Acknowledge'
const words = (w: Which, how: How): string => (how === 'a pick' ? ASKS[w].options[0] : how === 'words' ? 'The one that lasts longer, please.' : DECISION_ACK_TEXT)

/**
 * His answer to `w` as the page makes it, and what it says at each step: the decision's own question by a press the card holds
 * (useAckStay.tsx hold), any other from the field it stands in. `m`: the presses before it.
 */
async function answers(id: string, w: Which, how: How, m: AckStays = NO_STAYS) {
  const was = await row(id), as = askedNow(was, true).find((x) => x.ask === ASKS[w].q) as Raw, text = words(w, how), at = new Date().toISOString()
  expect(as, `${w} is asked`).toBeTruthy()
  const beside = !!as.kept && as !== asAsked(was), box: HeardBox | undefined = beside ? { re: as.kept.box.re, replies: as.kept.box.replies, answers: true, seen: null } : undefined
  const held = heldAsAsked(was), acked = how === 'an Acknowledge'
  const stays = beside ? m : stayChose(m, held, Date.now(), acked ? ACK_WORD : 'Replied', elseWaits(m, id, undefined, held, [{ id: DECISION_BOX, ...(acked ? { there: true, ack: true } : {}) }]), text)
  const out = heardOn(was, undefined, text, at, box)
  await tick()
  await replyOnThread({ viewer: N, node: N, threadId: id, text, by: 'human', at: new Date().toISOString(), ...(as.kept ? await boxFields({ threadId: id, box: as.kept.box }) : { askId: as.askId, ...(how === 'a pick' ? { pick: text } : {}) }) } as never)
  const now = await row(id), settle = (t: OrgThread) => settleStays(stays, [t], new Set([id]), true)
  return { now, stays: settle(now), says: {
    'at his press': said(was, stays), 'his answer out': said(out, stays), 'his answer out, settled': said(out, settle(out)),
    'the server has it': said(now, stays), 'the server has it, settled': said(now, settle(now)), 'after a reload': said(now),
  } }
}
const all = (says: Awaited<ReturnType<typeof answers>>['says'], is: ReturnType<typeof said>, but: readonly string[] = []) =>
  expect(says).toEqual(Object.fromEntries(Object.keys(says).map((k) => [k, but.includes(k) ? says[k as keyof typeof says] : is])))

const HOW: readonly How[] = ['a pick', 'words', 'an Acknowledge']
describe('two questions wait on one card', () => {
  for (const how of HOW) {
    it(`he answers the one in the decision's box by ${how}: the card counts for the other, before and after a reload`, async () => {
      const id = await card('bed', 'net')
      expect(said(await row(id))).toEqual({ cards: 1, decide: 2, read: 0 })
      all((await answers(id, 'net', how)).says, { cards: 1, decide: 1, read: 0 })
    })
    it(`he answers the one it keeps, in its own field, by ${how}: the card counts for the other`, async () => {
      const id = await card('bed', 'net')
      all((await answers(id, 'bed', how)).says, { cards: 1, decide: 1, read: 0 }, ['at his press'])
    })
  }
  it('with both answered, in either order, nothing needs him', async () => {
    for (const [first, second] of [['net', 'bed'], ['bed', 'net']] as const) {
      const id = await card('bed', 'net'), one = await answers(id, first, 'a pick')
      const { says } = await answers(id, second, 'words', one.stays)
      expect(says['the server has it'], first).toEqual({ cards: 0, decide: 0, read: 0 })
      expect(says['the server has it, settled'], first).toEqual({ cards: 0, decide: 0, read: 0 })
      expect(says['after a reload'], first).toEqual({ cards: 0, decide: 0, read: 0 })
    }
  })
  it('a third asked while his answer is out: that answer ends its own question, and the card counts for the two others', async () => {
    const id = await card('bed', 'net'), was = await row(id), held = heldAsAsked(was)
    const m = stayChose(NO_STAYS, held, Date.now(), 'Replied', true, 'The green one')
    await patch(id, { state: 'needs', decision: 'new', ask: 'Where does the butt go?', reply: 'Where does the butt go? It is heavy.', options: ['By the gate', 'By the shed'], ...KIND })
    expect(said(await row(id), m)).toEqual({ cards: 1, decide: 2, read: 0 })
  })
})

describe('a question and an answer he has not read, in another Request of the card', () => {
  const both = async () => {
    const id = await card(), at = new Date().toISOString()
    await patch(id, { state: 'answered', reply: 'The bed is dug and the soil is in.' })
    await tick()
    await fileThreadMessage(N, { text: 'And the ferns?', at, via: 'chat', threadId: id } as never)
    await ask(id, 'net')
    return id
  }
  for (const how of HOW) it(`he answers the question by ${how}: the card counts for the answer`, async () => {
    const id = await both()
    expect(said(await row(id))).toEqual({ cards: 1, decide: 1, read: 1 })
    all((await answers(id, 'net', how)).says, { cards: 1, decide: 0, read: 1 })
  })
  it('he acknowledges the answer: the card counts for the question', async () => {
    const id = await both(), was = await row(id), unread = statusItemsOf(was as never).find((x) => x.item.author === 'node' && x.item.kind !== 'ask' && !x.item.acted)!, seen = { id: unread.boxes![0]!, at: unread.reply!.r.at }
    const stays = stayBoxes(NO_STAYS, was, [seen.id], Date.now(), false, { [seen.id]: seen.at })
    expect(said(was, stays)).toEqual({ cards: 1, decide: 1, read: 0 })
    await tick()
    await patchThread(N, id, { ack_answers: [seen] } as never, 'human' as never)
    const now = await row(id)
    expect(said(now, stays)).toEqual({ cards: 1, decide: 1, read: 0 })
    expect(said(now)).toEqual({ cards: 1, decide: 1, read: 0 })
  })
})
