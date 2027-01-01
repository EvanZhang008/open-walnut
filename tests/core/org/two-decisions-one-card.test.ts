/**
 * A card that asks two decisions, however they came together, draws each with its question and its choices, and a task that waits on
 * either is told the answer to that one. When two cards that each ask one are merged, the older question must be drawn beside the
 * newer, not only after the newer is answered, and an answer given in its own field must reach the task that waits on it. So what
 * the decision's box leaves out is read also while the thread is in needs (web kept-question.ts besideBox), and an answer typed or
 * pressed in a question's own box is read as the answer to that question, not as words about a box (thread-picked.ts
 * answeredInBox). Through the real store, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-two-decisions'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { decisionsAsked } from '../../../src/core/org/ask-alike.js'
import { cardAsk, cardPointed, hisAnswersSince, pointerTo, repliesToPointed, type DecisionPointer } from '../../../src/core/org/card-pointer.js'
import { askedOnThreads } from '../../../src/core/org/card-decision.js'
import { decisionMessage } from '../../../src/core/org/choice-reads.js'
import { boxFields } from '../../../src/core/org/thread-capture.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, openNodeThread, patchThread, readThreads, splitThread } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { decisionsUpPart } from '../../../src/core/sessions/status-thread-asked.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import type { Task } from '../../../src/core/types.js'
import { cardBoxStatus, conversationsOf } from '../../../web/src/components/org/conversation-status'
import { askedNow, besideBox, boxesAsking } from '../../../web/src/components/org/kept-question'
import { askedIn } from '../../../web/src/components/org/request-each'
import { heardOn } from '../../../web/src/components/org/thread-drawn-now'
import { leftOnPress } from '../../../web/src/components/org/thread-pressed'
import { boxesIn, itemsOfThread } from '../../../web/src/components/org/thread-time-model'
import { requestBoxes } from '../../../web/src/components/org/request-one-answer'
import { inAskedOrder, requestHeads, runOfBox, runsOf } from '../../../web/src/components/org/request-runs'
import { cardView } from '../../../src/core/org/thread-view.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { requestSwitches } from '../../helpers/request-page'

type Raw = Record<string, any>
/** Three decisions; `more`: what stands with the question. */
const ASKS = {
  bed: { q: 'Larch or oak for the raised bed?', options: ['Larch', 'Oak'], more: 'Oak lasts longer, larch is cheaper.' },
  pump: { q: 'Carry on with the pump?', options: ['Yes', 'No'], more: 'The hose is loose at one end.' },
  net: { q: 'Which net for the ferns?', options: ['The green one', 'The black one'], more: 'Both are in the shed.' },
} as const
type Which = keyof typeof ASKS
type How = 'his' | 'his, kept' | 'node' | 'node, kept'
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }
const LATER = 'The soil came today.'
const NONE = new Set<string>()
let N = ''

afterAll(async () => { requestSwitches(false); setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const by = () => `task:${N}` as const
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); requestSwitches(true); setAnswerBeforeAsk(true)
    N = (await addTask({ title: 'Garden lead', project: 'Garden' } as never)).task.id
    await updateTaskRaw(N, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  })
  const rows = async () => (await readThreads(N)).threads
  const read = async (id: string) => (await rows()).find((t) => t.id === id)!
  const patch = (id: string, p: Raw) => patchThread(N, id, p as never, by(), {} as never, { author: true } as never)
  /** Each write at a time of its own. */
  const tick = () => { const from = Date.now(); return vi.waitFor(() => { if (Date.now() <= from + 1) throw new Error('the clock has not moved') }, { interval: 1 }) }

  /** A card that asks `which`: under a message of his, or opened by the node; `kept`: the agent answered something else there since. */
  async function card(which: Which, how: How, more: string = ASKS[which].more): Promise<string> {
    const { q, options } = ASKS[which], words = `${q} ${more}`.trim()
    await tick()
    let id: string
    if (how.startsWith('node')) id = (await openNodeThread(N, { title: `About the ${which}`, from: 'node', text: words, ask: q, state: 'needs', options, ...KIND } as never, by())).id
    else {
      id = (await fileThreadMessage(N, { text: `How is the ${which}?`, at: new Date().toISOString(), via: 'chat', newThread: true, title: `About the ${which}` } as never)).thread.id
      await tick()
      await patch(id, { state: 'needs', ask: q, reply: words, options, ...KIND })
    }
    if (how.endsWith('kept')) { await tick(); await patch(id, { state: 'answered', done: true, reply: LATER }) }
    return id
  }
  /** The pointer of a task that waits on the one decision of the card `id`, set before anything happens to it. */
  const pointer = async (id: string): Promise<DecisionPointer> => { const p = pointerTo(cardAsk(await getTask(N) as Task, decisionsAsked(await read(id))[0]!)); await tick(); return p }
  const stands = async (ref: DecisionPointer) => cardPointed(await getTask(N) as Task, await rows(), ref)

  /** The card as its page draws it. */
  const page = async (id: string, seen: (t: never) => unknown = (x) => x) => {
    const raw = await read(id), t = { ...raw, status5: status5Of(raw as never, Date.now()) } as never as Parameters<typeof conversationsOf>[0]
    return drawnOf(raw, seen(t as never) as never as typeof t)
  }
  const drawnOf = (raw: Awaited<ReturnType<typeof read>>, t: Parameters<typeof conversationsOf>[0]) => {
    const decides = decisionsAsked(raw).length > 0, conv = conversationsOf(t)!
    const boxes = requestBoxes(boxesAsking(t as never, cardView(t as never, NONE, { reply: true }) as never, NONE, decides, Date.now()), t, conv)
    return { t, conv, boxes }
  }
  /** Each question the page draws with its choices: its words and them, the decision's box last. */
  async function drawn(id: string): Promise<Array<{ ask: string; options: string[]; says: string; word?: string; box?: { re: string; replies?: string[] } }>> {
    const { t, conv, boxes } = await page(id)
    const beside = [...boxes.earlier, ...boxes.open].flatMap((b) => [...(b.asks ? [b] : []), ...(b.more ?? []).filter((p) => p.asks)].map((p) => {
      const as = askedIn(t, b, p) as Raw
      return { ask: as.ask as string, options: as.options.map((o: Raw) => o.label), says: p.text!, word: cardBoxStatus(conv, boxes, b, { earlier: false, below: true })?.status, box: as.kept.box }
    }))
    const own = boxes.decision && (askedNow(t, true)[0] as Raw)
    return [...beside, ...(own ? [{ ask: own.ask, options: own.options.map((o: Raw) => o.label), says: boxes.decision!.text ?? '', word: cardBoxStatus(conv, boxes, boxes.decision!, { earlier: false, below: true })?.status }] : [])]
  }
  /** How many questions the Time view asks him, where each message is an item of its own. */
  async function inTime(id: string): Promise<number> {
    const { t } = await page(id), items = itemsOfThread(t as never, NONE, Date.now(), { decision: (x) => ({ stored: x, decides: true }), everyAck: true, once: true, status: true })
    const beside = items.flatMap((c) => boxesIn(c) as Raw[]).flatMap((x) => [x, ...(x.more ?? [])]).filter((x) => x.asks)
    return items.filter((c) => (c.b as Raw | null)?.kind === 'decision').length + new Set(beside.map((x) => x.text)).size
  }
  /** He answers as the page sends it: the thread's own question by its id, any other from the box it stands in. */
  async function answers(id: string, which: Which, text: string): Promise<void> {
    await tick()
    const { t } = await page(id), as = askedNow(t, true).find((x) => x.ask === ASKS[which].q) as Raw
    expect(as, `${which} is asked`).toBeTruthy()
    const names = as.kept ? await boxFields({ threadId: id, box: as.kept.box }) : { askId: as.askId, pick: text }
    await replyOnThread({ viewer: N, node: N, threadId: id, text, by: 'human', at: new Date().toISOString(), ...names } as never)
  }
  /** The message of the card `id` that asks `which`. */
  const holding = async (id: string, which: Which) => (await read(id)).messages.find((m) => (m as Raw).replies?.some((r: Raw) => r.ask === ASKS[which].q))!
  const each = (...of: Which[]) => of.map((w) => [ASKS[w].q, ASKS[w].options] as const).sort()
  const asked = (list: Awaited<ReturnType<typeof drawn>>) => list.map((x) => [x.ask, x.options] as const).sort()

  /** The older card, the newer, which goes into which, and whether the caller must say they are one (thread-merge-way.ts). */
  const MERGES: ReadonlyArray<readonly [How, How, 'older' | 'newer', boolean]> = [
    ['his', 'his', 'older', true], ['node', 'node', 'older', true], ['node', 'his', 'older', true],
    ['his, kept', 'his', 'newer', false], ['his, kept', 'node', 'newer', false], ['node, kept', 'node', 'newer', false], ['node, kept', 'his', 'newer', false],
    ['his', 'his, kept', 'older', false], ['node', 'node, kept', 'older', false],
    ['his, kept', 'his, kept', 'newer', false], ['node, kept', 'node, kept', 'newer', false],
  ]
  describe.each(MERGES)('the older card (%s) and the newer (%s), the %s one kept', (a, b, keeps, sameDecision) => {
    const merged = async (): Promise<{ id: string; bed: DecisionPointer; pump: DecisionPointer }> => {
      const one = await card('bed', a), two = await card('pump', b), refs = { bed: await pointer(one), pump: await pointer(two) }
      const [from, into] = keeps === 'older' ? [two, one] : [one, two]
      await mergeThread(N, from, into, 'human', sameDecision ? { sameDecision } : {})
      return { id: into, ...refs }
    }
    it('each is drawn once, with its question, its own words and its choices, and needs him', async () => {
      const { id } = await merged(), list = await drawn(id)
      expect(asked(list)).toEqual(each('bed', 'pump'))
      for (const x of list) {
        const [mine, other] = x.ask === ASKS.bed.q ? [ASKS.bed, ASKS.pump] : [ASKS.pump, ASKS.bed]
        expect(x.says, x.ask).toContain(mine.more)
        expect(x.says, x.ask).not.toContain(other.more)
        expect(x.word, x.ask).toBe('decide')
      }
      expect(await inTime(id), 'in Time').toBe(2)
      // His answer on its way, before the server has it: the question's own field says it, so nothing is drawn beside it, and each Request keeps its place on the card (request-runs.ts inAskedOrder), whatever that answer reads.
      const texts = (p: Awaited<ReturnType<typeof page>>) => inAskedOrder(runsOf([...p.boxes.open, ...p.boxes.earlier].map((b) => ({ b })), (b) => runOfBox(requestHeads(p.t), b as never))).flat().flatMap(({ b }) => b.messages.map((m) => m.text)), was = texts(await page(id))
      for (const { box } of list) if (box) expect(texts(await page(id, (x) => heardOn(x, undefined, 'Oak', new Date().toISOString(), { re: box.re, answers: true, seen: null } as never)))).toEqual(was)
      // His answer to the one in the decision's box, or words on the whole card, leaves the other his: the card does not grey whole.
      for (const press of [[{ id: 'decision' }], 'card'] as const) expect(leftOnPress((await page(id)).t as never, press as never), String(press)).toMatchObject({ his: true, status: 'decide' })
      const own = decisionMessage(await read(id) as never)?.reply.ask
      if (own) expect(own, 'the words of the card\'s own question').toBe((await read(id)).ask)
    })
it('the one in the decision\'s box is said at the time of its own message', async () => {
      const { id } = await merged(), { boxes } = await page(id), raw = await read(id)
      const its = raw.messages.concat(raw.opener as never ?? []).flatMap((m) => ((m as Raw).replies ?? []) as Raw[]).find((r) => r.kind === 'ask' && r.ask === raw.ask)
      if (its) expect(boxes.decision!.saidAt ?? boxes.decision!.at).toBe(its.at)
    })
    it('by conversation on the lighter card, each says its words once', async () => {
      const { id } = await merged(), { t, items } = { t: (await page(id)).t, items: [] as Raw[] }
      items.push(...itemsOfThread(t as never, NONE, Date.now(), { everyAck: true, status: true, once: true, joined: true, decision: (x: never) => ({ stored: x, decides: true }) } as never))
      const said = items.flatMap((c) => (boxesIn(c as never) as Raw[]).flatMap((b) => [b, ...(b.more ?? [])])).map((b) => String(b.text ?? ''))
      for (const w of ['bed', 'pump'] as const) expect(said.filter((x) => x.includes(ASKS[w].more)), JSON.stringify(items.map((c) => [c.id, boxesIn(c as never)]), null, 1)).toHaveLength(1)
    })
        it.each([['the older first', ['bed', 'pump']], ['the newer first', ['pump', 'bed']]] as const)('his answers, %s: each ends that one alone, and is told to who waits on it alone', async (_order, order) => {
      const m = await merged(), said = { bed: 'Oak', pump: 'Yes' }, [first, then] = order
      await answers(m.id, first, said[first])
      expect(asked(await drawn(m.id))).toEqual(each(then))
      expect(await stands(m[first])).toMatchObject({ ask: ASKS[first].q, answered: true })
      expect(await stands(m[then])).toMatchObject({ ask: ASKS[then].q, card: m.id })
      expect((await stands(m[then]))?.answered).toBeUndefined()
      await answers(m.id, then, said[then])
      expect(asked(await drawn(m.id))).toEqual([])
      expect(await stands(m[then])).toMatchObject({ ask: ASKS[then].q, answered: true })
      const now = await read(m.id)
      for (const w of order) {
        const ref = { ...m[w], thread: m.id }
        expect(hisAnswersSince(now, ref), w).toEqual([said[w]])
        expect(now.messages.filter((x) => repliesToPointed(now, ref, x)).map((x) => x.text), w).toEqual([said[w]])
      }
    })
  })

  it('no merge: his answer to a question the card keeps, in its own field, is told', async () => {
    const id = await card('bed', 'his, kept'), ref = await pointer(id)
    await answers(id, 'bed', 'Oak')
    expect(await stands(ref)).toMatchObject({ ask: ASKS.bed.q, answered: true })
  })
  it('words he types in another box of its Request are his answer to it, and in one of another Request none', async () => {
    const id = await card('bed', 'his, kept'), ref = await pointer(id), m = (await read(id)).messages[0]!
    await replyOnThread({ viewer: N, node: N, threadId: id, text: 'Oak', by: 'human', at: new Date().toISOString(), ...await boxFields({ threadId: id, box: { re: m.id } }) } as never)
    expect(await stands(ref)).toMatchObject({ ask: ASKS.bed.q, answered: true })
    const other = await card('pump', 'his, kept'), its = await pointer(other)
    const more = (await fileThreadMessage(N, { text: 'Is the net up?', at: new Date().toISOString(), via: 'chat', threadId: other } as never)).message
    await replyOnThread({ viewer: N, node: N, threadId: other, text: 'Yes', by: 'human', at: new Date().toISOString(), ...await boxFields({ threadId: other, box: { re: more.id } }) } as never)
    expect(await stands(its)).toMatchObject({ ask: ASKS.pump.q })
    expect((await stands(its))?.answered).toBeUndefined()
  })
  it.each([['his', true], ['his, kept', false], ['node', true], ['node, kept', false]] as const)('three decisions (%s): each is drawn, and each answer is told to its own', async (how, sameDecision) => {
    const ids = [await card('bed', how), await card('pump', how), await card('net', how)] as const
    const refs = { bed: await pointer(ids[0]), pump: await pointer(ids[1]), net: await pointer(ids[2]) }
    for (const from of [ids[1], ids[2]]) { await tick(); await mergeThread(N, from, ids[0], 'human', sameDecision ? { sameDecision } : {}) }
    expect(asked(await drawn(ids[0]))).toEqual(each('bed', 'pump', 'net'))
    for (const x of await drawn(ids[0])) expect(x.word, x.ask).toBe('decide')
    const left: Which[] = ['pump', 'net', 'bed'], said = { bed: 'Oak', pump: 'No', net: 'The black one' }
    while (left.length) {
      const w = left.shift()!
      await answers(ids[0], w, said[w])
      expect(asked(await drawn(ids[0])), `after ${w}`).toEqual(each(...left))
      expect(await stands(refs[w]), w).toMatchObject({ ask: ASKS[w].q, answered: true })
      for (const o of left) expect((await stands(refs[o])), `${o} after ${w}`).not.toHaveProperty('answered')
    }
  })

  it.each(['his', 'his, kept', 'node', 'node, kept'] as const)('a question whose words are the question alone (the older card %s, then a plain reply) is drawn beside the newer', async (how) => {
    // The box with the older question's words is no repeat of the card's own `ask`: it asks him.
    const one = await card('bed', how, ''), two = await card('pump', how.startsWith('node') ? 'node, kept' : 'his, kept')
    if (!how.endsWith('kept')) { await tick(); await patch(one, { state: 'answered', done: true, reply: LATER }) }
    await mergeThread(N, two, one, 'human')
    expect(decisionsAsked(await read(one)).map((q) => q.ask).sort()).toEqual([ASKS.bed.q, ASKS.pump.q].sort())
    expect(asked(await drawn(one))).toEqual(each('bed', 'pump'))
    expect(await inTime(one)).toBe(2)
  })

  it.each([['his, kept', 'his'], ['node, kept', 'node'], ['his, kept', 'node'], ['node, kept', 'his']] as const)('a question the card keeps (%s), asked again word for word on a card (%s) that asks another: it is asked once, and the other waits on', async (a, b) => {
    const one = await card('bed', a), two = await card('pump', b), pump = await pointer(two)
    await mergeThread(N, one, two, 'human')
    await tick()
    const { q, options, more } = ASKS.bed
    await patch(two, { state: 'needs', ask: q, reply: `${q} ${more}`, options, ...KIND })
    expect(asked(await drawn(two))).toEqual(each('bed', 'pump'))
    expect(await inTime(two)).toBe(2)
    // Nothing of its earlier asking stands on the card a second time.
    const { boxes } = await page(two), said = [...boxes.earlier, ...boxes.open, boxes.decision!].flatMap((b) => [b.text, ...(b.more ?? []).map((m) => m.text)]).filter((x) => x?.includes(more))
    expect(said).toHaveLength(1)
    expect(await stands(pump)).toMatchObject({ ask: ASKS.pump.q, card: two })
    expect((await stands(pump))?.answered).toBeUndefined()
    await answers(two, 'bed', 'Oak')
    expect(asked(await drawn(two))).toEqual(each('pump'))
    // Another question, new to the card, takes the place of the card's own, as ever.
    await answers(two, 'pump', 'Yes')
    expect(asked(await drawn(two))).toEqual([])
  })

  it.each([['its choices the same, other words under it', ['Yes', 'No']], ['other choices', ['Order it', 'Wait']]] as const)('a question kept, and one of the same few words about another matter (%s): the kept one waits on, and so does the card\'s own', async (_n, options) => {
    const one = await card('bed', 'his, kept', 'The beds are cleared for good.'), two = await card('pump', 'his'), go = 'Shall I go on?'
    await patch(one, { state: 'needs', ask: go, reply: `${go} The beds are cleared for good.`, options: ['Yes', 'No'], ...KIND, decision: 'new' })
    await tick(); await patch(one, { state: 'answered', done: true, reply: LATER }); await tick()
    await mergeThread(N, one, two, 'human')
    const kept = decisionsAsked(await read(two)).filter((q) => q.ask === go)
    expect(kept).toHaveLength(1)
    await tick()
    await patch(two, { state: 'needs', ask: go, reply: `${go} The compost costs 90 euros.`, options, ...KIND })
    const now = decisionsAsked(await read(two))
    // The very question with the very choices is the kept one shown again (a write repeated); with other choices it is another.
    expect(now.filter((q) => q.ask === go)).toHaveLength(options.length === 2 && options[0] === 'Yes' ? 1 : 2)
    expect(now.some((q) => q.ask === ASKS.pump.q)).toBe(true)
  })

  it('two questions of the same words the card keeps already stay two when an unrelated card is merged in as the same decision', async () => {
    const go = 'Shall I go on?', of = async (more: string) => { const id = await card('bed', 'his'); await tick(); await patch(id, { state: 'needs', ask: go, reply: `${go} ${more}`, options: ['Yes', 'No'], ...KIND, decision: 'new' }); return id }, later = async (id: string) => { await tick(); await patch(id, { state: 'answered', done: true, reply: LATER }); await tick() }
    const one = await of('The beds are cleared for good.'), two = await of('The compost costs 90 euros.'), pump = await card('pump', 'his')
    await later(two)
    await mergeThread(N, two, one, 'human')
    expect(decisionsAsked(await read(one)).filter((q) => q.ask === go)).toHaveLength(2)
    await later(pump)
    await mergeThread(N, pump, one, 'human', { sameDecision: true })
    expect(decisionsAsked(await read(one)).filter((q) => q.ask === go)).toHaveLength(2)
  })

  it('a question new to the card takes the place of none: not of the one it asks, nor of one it keeps from a merge', async () => {
    const one = await card('bed', 'his, kept'), two = await card('pump', 'his')
    await mergeThread(N, one, two, 'human')
    await tick()
    const { q, options, more } = ASKS.net
    await patch(two, { state: 'needs', ask: q, reply: `${q} ${more}`, options, ...KIND })
    expect(asked(await drawn(two))).toEqual(each('bed', 'net', 'pump'))
  })

  it.each(['his', 'node'] as const)('two cards (%s) with one question and the same choices, merged as the same decision: asked once, and his answer is told to who waited on either', async (how) => {
    const one = await card('bed', how), two = await card('bed', how), refs = [await pointer(one), await pointer(two)]
    await mergeThread(N, two, one, 'human', { sameDecision: true })
    expect(asked(await drawn(one))).toEqual(each('bed'))
    expect(await inTime(one)).toBe(1)
    await answers(one, 'bed', 'Oak')
    expect(asked(await drawn(one))).toEqual([])
    for (const ref of refs) expect(await stands(ref)).toMatchObject({ ask: ASKS.bed.q, answered: true })
  })

  it('words of his an agent files on the card leave both drawn', async () => {
    const one = await card('bed', 'his, kept'), two = await card('pump', 'his')
    await mergeThread(N, one, two, 'human')
    await tick()
    await fileThreadMessage(N, { text: 'The gate sticks too.', at: new Date().toISOString(), via: 'import', threadId: two, writer: by() } as never)
    expect(asked(await drawn(two))).toEqual(each('bed', 'pump'))
  })

  it('split again, the older taken out: each card draws its own, and who waits on either follows it', async () => {
    const one = await card('bed', 'his, kept'), two = await card('pump', 'his'), refs = { bed: await pointer(one), pump: await pointer(two) }
    await mergeThread(N, one, two, 'human')
    // One points there only now, by the id of the card that holds both.
    const late = { ...refs.bed, thread: two }
    await tick()
    const { thread: { id: out } } = await splitThread(N, two, (await holding(two, 'bed')).id, by(), { keepOpen: true } as never)
    expect(asked(await drawn(out))).toEqual(each('bed'))
    expect(asked(await drawn(two))).toEqual(each('pump'))
    for (const ref of [refs.bed, late]) expect(await stands(ref)).toMatchObject({ ask: ASKS.bed.q, card: out })
    expect(await stands(refs.pump)).toMatchObject({ ask: ASKS.pump.q, card: two })
    await answers(out, 'bed', 'Oak')
    for (const ref of [refs.bed, late]) expect(await stands(ref)).toMatchObject({ ask: ASKS.bed.q, answered: true })
    expect(await stands(refs.pump)).not.toHaveProperty('answered')
  })
  // The question a card in needs waits with stays on it, under the message that is left (undecided-write.ts keepMoved): two of one Request.
  it('split again, the message of the card\'s own question taken out: that card goes on asking both, each drawn', async () => {
    const one = await card('bed', 'his, kept'), two = await card('pump', 'his'), refs = { bed: await pointer(one), pump: await pointer(two) }
    await mergeThread(N, one, two, 'human')
    await splitThread(N, two, (await holding(two, 'pump')).id, by(), { keepOpen: true } as never)
    expect(asked(await drawn(two))).toEqual(each('bed', 'pump'))
    await answers(two, 'bed', 'Oak')
    expect(asked(await drawn(two))).toEqual(each('pump'))
    expect(await stands(refs.bed)).toMatchObject({ ask: ASKS.bed.q, answered: true })
    expect(await stands(refs.pump)).not.toHaveProperty('answered')
  })

  it('five put up one after another: the status question names the newest three, the one just put up first', async () => {
    const t = await openNodeThread(N, { title: 'Garden fence', text: 'The fence is next.', from: 'node', state: 'answered', reply: 'The fence is next.' } as never, by())
    for (const q of ['One?', 'Two?', 'Three?', 'Four?', 'Five?']) { await patch(t.id, { state: 'needs', ask: q, reply: `${q} Both are ready.`, options: [{ label: 'Yes' }, { label: 'No' }], decision: 'new', ...KIND }); await new Promise((r) => setTimeout(r, 5)) }
    expect(decisionsUpPart(askedOnThreads((await getTask(N))!, await rows()))).toContain(`${t.id} "Five?"; ${t.id} "Four?"; ${t.id} "Three?".`)
  })

  it('no question is beside the one a card asks alone', async () => {
    for (const how of ['his', 'node', 'his, kept', 'node, kept'] as const) {
      const { t } = await page(await card('bed', how))
      expect(besideBox(t, true), how).toEqual([])
      expect(askedNow(t, true).map((x) => x.ask), how).toEqual([ASKS.bed.q])
    }
  })
})
