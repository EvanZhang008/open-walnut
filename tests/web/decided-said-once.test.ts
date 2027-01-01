import { describe, expect, it } from 'vitest'
import { cardView } from '@open-walnut/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'
import { NO_STAYS, type Stay } from '../../web/src/components/org/ack-stay'
import type { AckStaysStore } from '../../web/src/components/org/ack-stay-store'
import { standingIn } from '../../web/src/components/org/decision-answer'
import { boxesAsking } from '../../web/src/components/org/kept-question'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { boxesInTimeOrder } from '../../web/src/components/org/thread-card-boxes-model'
import { besidePictures, placeDecided, type LastDrawn } from '../../web/src/components/org/thread-decided'

/**
 * What he answered is on his card once while he looks: the greyed box he pressed in (thread-decided.ts), whatever box the
 * thread files the question in by then. The rows are as the server hands them back at each step; the boxes are the card's own.
 */
const NEWS = 'The beds were measured this morning: both take forty bulbs in four rows.', WHY = 'Two beds are free. The south bed warms first; the north bed keeps the frost longer.', Q = 'Which bed takes the bulbs?', REPLY = 'The bulbs are in the ground, four rows of ten.', TYPED = 'The north one, it is closer'
const at = (m: number) => new Date(Date.parse('2026-01-01T12:00:00Z') + m * 60_000).toISOString()
const OPTIONS = [{ id: 'a', label: 'South bed' }, { id: 'b', label: 'North bed' }]
/** `longer`: the card's summary is the agent's news and the question's explanation in one text; `split`: so too, with the explanation alone kept as the question's words; `apart`: the explanation alone; `own`: the first post asked itself. */
type Shape = 'longer' | 'split' | 'apart' | 'own'
type Step = 'asked' | 'answered' | 'replied'
function row(shape: Shape, step: Step, { typed = false, read = true } = {}): OrgThread {
  const over = step !== 'asked', own = shape === 'own', newsStatus = read ? 'acknowledged' : 'read'
  const news = { id: 'rp-1', name: 'A1', at: at(0), filedAt: at(0), kind: 'update', text: NEWS, from: 'opener', n: 1, ...(read ? { acted: { how: 'ack', at: at(1) } } : {}) }
  const ask = { id: 'rp-2', name: 'A2', at: at(20), filedAt: at(20), kind: 'ask', text: shape === 'longer' ? `${NEWS}\n\n${WHY}` : WHY, from: 'ask', ask: Q, askId: 'ask-1', options: OPTIONS.map((o) => o.label), choices: OPTIONS, n: 2, ...(over ? { acted: typed ? { how: 'reply', at: at(30), ended: true } : { how: 'choice', at: at(30), pick: OPTIONS[0] } } : {}) }
  const reply = { id: 'rp-3', name: 'A3', at: at(40), filedAt: at(40), kind: 'answer', text: REPLY, from: 'summary', n: 4 }
  const his = { id: 'tm-1', at: at(30), text: typed ? TYPED : 'South bed', via: 'follow-up', ownAnswer: true, readsNothing: true, ...(typed ? {} : { chose: true, picked: true }), took: { ask: Q, options: OPTIONS, askId: 'ask-1', needsAt: at(20) }, onQuestion: { askId: 'ask-1' }, reactsTo: { req: 1 }, n: 3, by: 'human' }
  return {
    id: 'th-1', title: 'Bulbs', titled: true, createdAt: at(0), updatedAt: at(40), latest: 'Waiting for the bed', description: 'Choose the bed.', ask: Q, askId: 'ask-1', needsAt: at(20),
    state: step === 'asked' ? 'needs' : step === 'answered' ? 'working' : 'answered', ...(over ? { entriesRead: { description: at(20) } } : { options: OPTIONS }),
    reply: step === 'replied' ? REPLY : shape === 'longer' || shape === 'split' ? `${NEWS}\n\n${WHY}` : WHY, replyAt: at(step === 'replied' ? 40 : 20),
    opener: { text: own ? WHY : NEWS, at: at(own ? 20 : 0), from: 'node', by: 'task:x', req: 1, round: 'A', n: 1, ...(read ? { readAt: at(1) } : {}), replies: [...(own ? [] : [news]), ask, ...(step === 'replied' ? [reply] : [])] },
    messages: over ? [his] : [],
    status5: { thread: 'read', messages: { 'rp-1': newsStatus, 'rp-2': over ? 'acknowledged' : 'decide', ...(step === 'replied' ? { 'rp-3': 'read' } : {}), ...(over ? { 'tm-1': 'acknowledged' } : {}) }, ...(over ? { ended: { 'rp-2': 'replied' } } : {}) },
  } as unknown as OrgThread
}
const boxesOf = (t: OrgThread) => requestBoxes(boxesAsking(t, cardView(t as never, new Set(), { reply: true }) as never, new Set(), t.state === 'needs', Date.parse(at(50))), t)
const store = (): AckStaysStore => ({ get: () => NO_STAYS, subscribe: () => () => {} })
const NAMES = [[NEWS, 'news'], [WHY, 'why'], [REPLY, 'reply']] as const
const say = (text: string | undefined): string[] => NAMES.flatMap(([w, n]) => (text?.includes(w) ? [n] : []))
/** What a box draws: a later copy that holds its own words stands in their place (request-more-answers.ts). */
const drawnIn = (b: ReturnType<typeof boxesOf>['open'][number]): string[] => [...(b.more?.some((r) => r.whole) ? [] : say(b.text)), ...(b.more ?? []).flatMap((r) => say(r.text))]
/** Each box of the card, in its place, by what it says; his own words beside them. */
function drawn(shape: Shape, opts: NonNullable<Parameters<typeof row>[2]> = {}): Record<Step, string[]> {
  const s = store(), asked = row(shape, 'asked', opts), parts = { question: Q, description: asked.reply! }
  let before: LastDrawn | null = null
  const out = {} as Record<Step, string[]>
  for (const step of ['asked', 'answered', 'replied'] as const) {
    const t = step === 'asked' ? asked : row(shape, step, opts), boxes = boxesOf(t)
    const stay = step === 'asked' ? undefined : { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: step === 'answered' || undefined, ...(opts.typed ? { word: 'Replied', sent: { text: TYPED, pictures: 0 } } : { word: 'Chose South bed', sent: { text: 'South bed', pictures: 0, pick: true } }) } as unknown as Stay
    const placed = placeDecided(s, 'card-1', t, stay, boxesInTimeOrder(boxes), parts, before), earlier = besidePictures(placed, boxes.earlier, t)
    before = { placed, earlier, parts }
    const words = (b: (typeof earlier)[number]) => [...say(b.text), ...(b.more ?? []).flatMap((r) => say(r.text)), ...b.messages.map((m) => `his: ${m.text}`)].join(', ') || 'nothing'
    out[step] = [...placed.map((x) => (x.b.kind === 'decision' ? `[${words(x.b)}]` : `${words(x.b)}${x.b.ack ? ' (to read)' : ''}`)), ...earlier.map((b) => `behind: ${words(b)}`)]
  }
  return out
}
/** What the card keeps drawn beside the box he pressed in, before his press and after it. */
const BESIDE: Record<Shape, string[]> = { longer: [], split: [], apart: ['news'], own: [] }
const DECISION: Record<Shape, string> = { longer: '[news, why]', split: '[news, why]', apart: '[why]', own: '[why]' }
/** In any place: a box he is done with goes behind the others, where it is one line. */
const words = (said: string[]) => said.map((x) => x.replace(/^behind: | \(to read\)$/g, '')).sort()

describe('the question he answered is on the card once while he looks', () => {
  for (const shape of ['longer', 'split', 'apart', 'own'] as const) for (const typed of [false, true]) for (const read of [true, false]) {
    it(`${shape}, ${typed ? 'answered in his own words' : 'one picked'}, the news ${read ? 'read' : 'not read'}`, () => {
      const card = drawn(shape, { typed, read }), was = [...BESIDE[shape], DECISION[shape]].sort()
      expect(words(card.asked), 'as he sees it before he answers').toEqual(was)
      expect(words(card.answered), 'his answer filed: the same').toEqual(was)
      expect(words(card.replied), 'the reply is added, and nothing else').toEqual([...was, 'reply'].sort())
      expect(card.replied.find((x) => x.includes('reply')), 'and is his to read').toBe('reply (to read)')
    })
  }
  // Known by its id: whatever the thread says of it by then, it is the question of the box he pressed in.
  type Ask = { kind: string; text: string; at: string }
  const SINCE: Record<string, (ask: Ask, t: OrgThread) => void> = {
    'has a later time': (ask) => { ask.at = at(35) },
    'says a sentence more': (ask) => { ask.text += ' The net is in the shed.' },
    'was put in other words': (ask) => { ask.text = 'Both beds are dug, and the net is in the shed.' },
  }
  for (const [how, since] of Object.entries(SINCE)) for (const typed of [false, true]) for (const read of [true, false]) {
    it(`the question ${how} once his answer is in: still once (${typed ? 'his own words' : 'one picked'}, the first post ${read ? 'read' : 'not read'})`, () => {
      const s = store(), asked = row('apart', 'asked', { typed, read }), parts = { question: Q, description: asked.reply! }
      let before: LastDrawn = { placed: boxesInTimeOrder(boxesOf(asked)).map((b) => ({ place: b.key, b })), parts }
      const stay = { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: true, ...(typed ? { word: 'Replied', sent: { text: TYPED, pictures: 0 } } : { word: 'Chose South bed', sent: { text: 'South bed', pictures: 0, pick: true } }) } as unknown as Stay
      for (const step of ['answered', 'replied'] as const) {
        const t = row('apart', step, { typed, read })
        since(((t.opener as unknown as { replies: Ask[] }).replies).find((r) => r.kind === 'ask')!, t)
        const boxes = boxesOf(t), placed = placeDecided(s, 'card-1', t, stay, boxesInTimeOrder(boxes), parts, before), earlier = besidePictures(placed, boxes.earlier, t)
        before = { placed, earlier, parts }
        const all = [...placed.map((x) => x.b), ...earlier]
        expect(placed.filter((x) => x.decided), `${step}: the box he pressed in`).toHaveLength(1)
        expect(all.flatMap((b) => [b, ...(b.more ?? [])]).filter((x) => x.decided || x.chose || x.askOf === 'rp-2').map((x) => ('kind' in x ? x.kind : 'more')), `${step}: the question is there alone`).toEqual(['decision'])
        expect(all.filter((b) => [b, ...(b.more ?? [])].some((x) => x.text?.includes(NEWS))), `${step}: the first post stands`).toHaveLength(1)
        expect(all.flatMap((b) => [b, ...(b.more ?? [])]).filter((x) => x.text?.includes(REPLY)), `${step}: and the reply`).toHaveLength(step === 'replied' ? 1 : 0)
      }
    })
  }
  it('the card drawn anew has each once too, in its Request', () => {
    for (const shape of ['longer', 'apart', 'own'] as const) {
      const { decision, open, earlier } = boxesOf(row(shape, 'replied')), said = [...open, ...earlier].flatMap(drawnIn)
      expect(decision, shape).toBeNull()
      expect([...open, ...earlier].flatMap((b) => [b.decided, ...(b.more ?? []).map((r) => r.decided)]).filter(Boolean), `${shape}: the question over its explanation`).toEqual([Q])
      expect(said.sort(), shape).toEqual(shape === 'own' ? ['reply', 'why'] : ['news', 'reply', 'why'])
    }
  })
  // The answer to a task's own question is kept in the form the session reads: it is told by what it answers, never by its words.
  it.each([TYPED, `Answer to "${Q}": ${TYPED}`])('what came on his own answer stands by itself under the box, never in the Request over it (kept as %s)', (text) => {
    const asked = row('apart', 'asked'), parts = { question: Q, description: asked.reply! }, before: LastDrawn = { placed: boxesInTimeOrder(boxesOf(asked)).map((b) => ({ place: b.key, b })), parts }
    const stay = { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: true, word: 'Replied', sent: { text: TYPED, pictures: 0 } } as unknown as Stay
    const t = row('apart', 'replied', { typed: true }), his = { ...t.messages[0]!, text }, box = { key: 'tm-1', ackId: 'tm-1', kind: 'answer', messages: [his], text: REPLY, at: at(40), ack: null, card: 'opener' } as const
    const [, came] = placeDecided(store(), 'card-1', { ...t, messages: [his] }, stay, [{ ...box, messages: [his] }], parts, before)
    expect(came!.b).toMatchObject({ text: REPLY, inDecision: ['tm-1'] })
    expect(came!.b.card).toBeUndefined()
  })
  // The question of the task's own status report: on the card as he presses, and a message of the thread only once his answer is in.
  it.each([false, true])('a question the thread had no message of at his press: still once as his answer and the reply come in (typed: %s)', (typed) => {
    const s = store(), whole = row('apart', 'asked', { typed }) as unknown as Record<string, any>, { needsAt: _none, ...rest } = whole
    const asked = { ...rest, updatedAt: at(0), replyAt: undefined, heldAsk: { id: 'ask-1', ask: Q, more: WHY, was: 'working', at: at(19) }, opener: { ...whole.opener, replies: whole.opener.replies.filter((r: { kind: string }) => r.kind !== 'ask') } } as unknown as OrgThread
    const parts = { question: Q, description: WHY }, stay = { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: true, ...(typed ? { word: 'Replied', sent: { text: TYPED, pictures: 0 } } : { word: 'Chose South bed', sent: { text: 'South bed', pictures: 0, pick: true } }) } as unknown as Stay
    let before: LastDrawn = { placed: boxesInTimeOrder(boxesOf(asked)).map((b) => ({ place: b.key, b })), parts }
    expect(before.placed.some((x) => x.b.kind === 'decision'), 'the question waits for him').toBe(true)
    for (const step of ['answered', 'replied'] as const) {
      const t = row('apart', step, { typed }), boxes = boxesOf(t), placed = placeDecided(s, 'card-1', t, stay, boxesInTimeOrder(boxes), parts, before), earlier = besidePictures(placed, boxes.earlier, t)
      before = { placed, earlier, parts }
      const all = [...placed.map((x) => x.b), ...earlier]
      expect(all.flatMap((b) => [b, ...(b.more ?? [])]).filter((x) => x.decided || x.chose || x.askOf === 'rp-2').map((x) => ('kind' in x ? x.kind : 'more')), `${step}: nowhere but in the box he pressed in`).toEqual([])
      expect(placed.filter((x) => x.decided), `${step}: which stands`).toHaveLength(1)
      expect(all.flatMap((b) => [b, ...(b.more ?? [])]).filter((x) => x.text?.includes(REPLY)), `${step}: and the reply`).toHaveLength(step === 'replied' ? 1 : 0)
    }
  })
  // His answer to a task's own question is kept in the form the session reads ("Answer to ..."), so his words are told by what the message answers.
  it.each(['answered', 'replied'] as const)('what he typed for the question of a report stands in that box alone (%s)', (step) => {
    const whole = row('apart', 'asked', { typed: true }) as unknown as Record<string, any>, bed = { id: 'tm-0', at: at(5), text: 'Dig the beds.', via: 'follow-up', by: 'human', req: 1, n: 1, replies: [] as unknown[] }
    const asked = { ...whole, opener: undefined, messages: [bed], heldAsk: { id: 'ask-1', ask: Q, more: WHY, was: 'working', at: at(19) } } as unknown as OrgThread
    const after = row('apart', step, { typed: true }) as unknown as Record<string, any>, ask = after.opener.replies.find((r: { kind: string }) => r.kind === 'ask'), his = { ...after.messages[0], text: `Answer to "${Q}": ${TYPED}`, reactsTo: undefined, req: 2 }
    const reply = after.opener.replies.filter((r: { id: string }) => r.id === 'rp-3'), t = { ...after, opener: undefined, messages: [{ ...bed, replies: [ask] }, { ...his, replies: reply }] } as unknown as OrgThread
    const parts = { question: Q, description: WHY }, stay = { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: true, word: 'Replied', sent: { text: TYPED, pictures: 0 } } as unknown as Stay
    const before: LastDrawn = { placed: boxesInTimeOrder(boxesOf(asked)).map((b) => ({ place: b.key, b })), parts }
    const boxes = boxesOf(t), placed = placeDecided(store(), 'card-1', t, stay, boxesInTimeOrder(boxes), parts, before), beside = [...placed.map((x) => x.b), ...besidePictures(placed, boxes.earlier, t)].filter((b) => b.kind !== 'decision')
    expect(placed.filter((x) => x.decided), 'the box he typed in').toHaveLength(1)
    expect(beside.flatMap((b) => standingIn(b).map((m) => m.id)).filter((id) => id === 'tm-1'), 'his words beside it').toEqual([])
    expect(beside.flatMap((b) => [b, ...(b.more ?? [])]).filter((x) => x.text?.includes(REPLY)), 'and what came on them').toHaveLength(step === 'replied' ? 1 : 0)
    // What he writes on with under the same question is a message of its own.
    const on = { ...t, messages: [...t.messages, { ...his, id: 'tm-2', at: at(45), text: 'And two rows of garlic.', req: 3 }] } as unknown as OrgThread, more = boxesOf(on), next = placeDecided(store(), 'card-1', on, stay, boxesInTimeOrder(more), parts, before)
    expect([...next.map((x) => x.b), ...besidePictures(next, more.earlier, on)].flatMap((b) => standingIn(b).map((m) => m.id)).filter((id) => id !== 'tm-0')).toEqual(['tm-2'])
  })
  // Between his press and his own message: only a person's is his answer (sent-in-place.ts sendOf asks the same).
  it.each([true, false])('an agent\'s message that names the question is not taken for his answer (typed: %s)', (typed) => {
    const asked = row('apart', 'asked', { typed }), parts = { question: Q, description: asked.reply! }, before: LastDrawn = { placed: boxesInTimeOrder(boxesOf(asked)).map((b) => ({ place: b.key, b })), parts }
    const stay = { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: true, ...(typed ? { word: 'Replied', sent: { text: TYPED, pictures: 0 } } : { word: 'Chose South bed', sent: { text: 'South bed', pictures: 0, pick: true } }) } as unknown as Stay
    const t = row('apart', 'answered', { typed }), his = t.messages[0]!, agents = { ...his, id: 'tm-0', at: at(29), by: 'task:y', delivery: { state: 'pending', by: 'task:y' } } as unknown as OrgThread['messages'][number], messages = [agents, his]
    const box = { key: 'tm-0', ackId: 'tm-0', kind: 'waiting', messages, at: at(29), ack: null } as const
    const placed = placeDecided(store(), 'card-1', { ...t, messages }, stay, [box], parts, before)
    expect(placed.filter((x) => !x.decided).flatMap((x) => standingIn(x.b)).map((m) => m.id)).toEqual(['tm-0'])
  })
  it('put again in the same words and answered elsewhere while the box stands: that one is another question, and stands too', () => {
    const s = store(), whole = row('apart', 'asked') as unknown as Record<string, any>
    const asked = { ...whole, updatedAt: at(0), replyAt: undefined, needsAt: undefined, opener: { ...whole.opener, replies: whole.opener.replies.filter((r: { kind: string }) => r.kind !== 'ask') } } as unknown as OrgThread
    const stay = { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: true, word: 'Chose South bed', sent: { text: 'South bed', pictures: 0, pick: true } } as unknown as Stay
    const box = (id: string, m: number) => ({ key: id, ackId: id, kind: 'update', messages: [], text: WHY, at: at(m), ack: null, askOf: id }) as const
    const t = row('apart', 'replied') as unknown as Record<string, any>, first = t.opener.replies.find((r: { kind: string }) => r.kind === 'ask')
    const twice = { ...t, opener: { ...t.opener, replies: [...t.opener.replies, { ...first, id: 'rp-9', at: at(45) }] } } as unknown as OrgThread
    const before: LastDrawn = { placed: [{ place: 'decision', b: { key: 'decision', ackId: 'description', kind: 'decision', messages: [], at: at(20), ack: null } }], parts: { question: Q, description: WHY } }
    expect(placeDecided(s, 'card-1', twice, stay, [box('rp-2', 20), box('rp-9', 45)], before.parts, before).map((x) => x.b.key)).toEqual(['decision', 'rp-9'])
  })
  it('the same words said again after his press are news', () => {
    const s = store(), asked = row('longer', 'asked'), parts = { question: Q, description: asked.reply! }, before: LastDrawn = { placed: boxesInTimeOrder(boxesOf(asked)).map((b) => ({ place: b.key, b })), parts }
    const stay = { row: asked, base: '', filed: true, done: false, whole: true, boxes: new Set(), said: true, word: 'Chose South bed', sent: { text: 'South bed', pictures: 0, pick: true } } as unknown as Stay
    const again = (m: number) => placeDecided(s, 'card-1', row('longer', 'replied'), stay, [{ key: 'new', ackId: 'new', kind: 'update', messages: [], text: NEWS, at: at(m), ack: null }], parts, before).map((x) => x.b.key)
    expect(again(60)).toEqual(['decision', 'new'])
    expect(again(10)).toEqual(['decision'])
  })
})

describe('the page drawn anew after his own answer, and the reply that comes then', () => {
  const cards = (shape: Shape, step: Step, typed: boolean) => {
    const t = row(shape, step, { typed }), { open, earlier } = boxesOf(t), by = new Map<string, string[]>()
    for (const b of [...earlier, ...open]) by.set(b.card ?? b.key, [...(by.get(b.card ?? b.key) ?? []), ...drawnIn(b), ...[b, ...(b.more ?? [])].flatMap((x) => x.answered?.map((m) => `his: ${m.text}`) ?? [])])
    return Object.fromEntries([...by].filter(([, said]) => said.length))
  }
  for (const shape of ['longer', 'apart', 'own'] as const) for (const typed of [true, false]) {
    it(`${shape}, ${typed ? 'his own words' : 'one picked'}: the question stands in one card with his answer, before the reply and after it`, () => {
      const before = cards(shape, 'answered', typed), after = cards(shape, 'replied', typed)
      expect(Object.keys(before)).toHaveLength(1)
      const [card] = Object.keys(before)
      expect(before[card!]).toEqual(expect.arrayContaining(['why', `his: ${typed ? TYPED : 'South bed'}`]))
      expect(after[card!]!.sort(), 'and the reply comes in it').toEqual([...before[card!]!, 'reply'].sort())
      expect(Object.keys(after), 'nowhere else').toEqual([card])
    })
  }
})
