/**
 * Several questions under one message of the user, whose explanations are word for word the same: each is a message of its
 * own, told from the others by its id (ThreadReply.id), never by its words. Each stands once with its own options, its own
 * pick and the user's own answer to it, while the others wait, once all are answered, and after the agent wrote again.
 * Drawn by the page's own functions. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { OrgThread as Page } from '../../web/src/api/org-threads'
import { askedIn } from '../../web/src/components/org/request-each'
import { answerOf, piecesOf } from '../../web/src/components/org/request-pieces'
import { requestPageBoxes, requestSwitches } from '../helpers/request-page'

beforeAll(() => requestSwitches(true))
afterAll(() => requestSwitches(false))

const at = (min: number) => new Date(Date.parse('2026-12-20T08:00:00.000Z') + min * 60_000).toISOString()
const WHY = 'About the farm: each would do there.'
const ASKS = [
  { ask: 'What colour is the farm gate?', labels: ['Green gate', 'White gate'] },
  { ask: 'When do we sow the beans?', labels: ['In May', 'In June'] },
  { ask: 'Which cart do we take?', labels: ['Hand cart', 'Horse cart'] },
]
const HIS = 'What about the farm?', DONE = 'All three are noted in the farm book.'

interface Made { /** How many questions. */ n: number; /** Answered, by place, in the order he did. */ done: readonly number[]; /** Each question's explanation. */ why?: (i: number) => string; /** All put at one moment. */ together?: boolean; /** In words of his own, by place. */ typed?: Record<number, string>; /** The agent's reply after. */ reply?: string; /** No reply has an id, as on an old thread. */ old?: boolean; more?: (i: number) => object }
function farm({ n, done, why = () => WHY, together = false, typed = {}, reply, old = false, more = () => ({}) }: Made): OrgThread {
  const when = (i: number) => at(20 + done.indexOf(i)), says = (i: number) => typed[i] ?? ASKS[i]!.labels[1]!
  // The last one he has not answered is the card's own question; those before it stand beside it.
  const waits = ASKS.slice(0, n).map((_, i) => i).filter((i) => !done.includes(i)).at(-1)
  const replies: object[] = ASKS.slice(0, n).map(({ ask, labels }, i) => ({
    ...(old ? {} : { id: `rp-00000000000${i + 1}` }), name: `A${i + 1}`, at: at(together ? 5 : 5 + i), filedAt: at(together ? 5 : 5 + i), kind: 'ask', from: 'ask', text: why(i), ask, askId: `ask-00000000000${i + 1}`, options: labels,
    ...(done.includes(i) ? { acted: { at: when(i), how: typed[i] ? 'reply' : 'choice', ...(typed[i] ? {} : { pick: { label: labels[1] } }) } } : i !== waits ? { undecided: true, keptOpen: at(10) } : {}), ...more(i),
  }))
  if (reply) replies.push({ id: 'rp-000000000009', name: 'A9', at: at(40), filedAt: at(40), kind: 'answer', from: 'answer', text: reply })
  return {
    id: 'th-000000000001', title: 'The farm', titled: true, by: 'human', createdAt: at(0), updatedAt: at(50), tno: 1,
    state: waits !== undefined ? 'needs' : 'answered', reply: reply ?? why(waits ?? n - 1), replyAt: reply ? at(40) : at(together ? 5 : 5 + (waits ?? n - 1)),
    ...(waits !== undefined ? { ask: ASKS[waits]!.ask, askId: `ask-00000000000${waits + 1}`, needsAt: at(together ? 5 : 5 + waits), options: ASKS[waits]!.labels.map((label) => ({ label })) } : {}),
    messages: [
      { id: 'tm-000000000001', at: at(1), text: HIS, via: 'chat', req: 1, replies },
      ...done.map((i) => ({ id: `tm-00000000001${i}`, at: when(i), text: says(i), via: 'follow-up', req: 1, answers: { ask_id: `ask-00000000000${i + 1}` } })),
    ],
  } as unknown as OrgThread
}

/** Each question the card draws: its words, its options, what he chose, and his own message on it; then what else it says. */
function drawn(raw: OrgThread) {
  const { t, boxes } = requestPageBoxes(raw) as unknown as { t: Page; boxes: { decision: unknown; open: never[]; earlier: never[] } }
  const pieces = [...boxes.earlier, ...boxes.open].flatMap((b) => piecesOf(t, b)).filter((x) => !!x.p.text?.trim())
  const asked = pieces.filter((x) => x.p.askOf || x.p.decided || x.p.chose)
  return {
    questions: asked.map((x) => [x.p.decided, answerOf(x).chose?.options.map((o) => o.label), answerOf(x).chose?.pick, answerOf(x).answered?.[0]?.text, x.each.ended?.pick]),
    ids: asked.map((x) => x.each.asks), keys: pieces.map((x) => x.key), other: pieces.filter((x) => !asked.includes(x)).map((x) => x.p.text), boxes, pieces,
  }
}
const whole = (i: number, said = ASKS[i]!.labels[1]!) => [ASKS[i]!.ask, ASKS[i]!.labels, ASKS[i]!.labels.includes(said) ? said : undefined, said, ASKS[i]!.labels.includes(said) ? said : undefined]

describe('questions with one explanation under one message', () => {
  it.each([2, 3])('%i answered and loaded again: each stands once, with its options and his answer under it', (n) => {
    const all = [...Array(n).keys()], page = drawn(farm({ n, done: all }))
    expect(page.questions).toEqual(all.map((i) => whole(i)))
    expect(page.ids).toEqual(all.map((i) => `rp-00000000000${i + 1}`))
    expect(page.other).toEqual([])
  })

  it('the same with the agent\'s reply after them, which is a message beside them', () => {
    const page = drawn(farm({ n: 3, done: [0, 1, 2], reply: DONE }))
    expect(page.questions).toEqual([0, 1, 2].map((i) => whole(i)))
    expect(page.other).toEqual([DONE])
  })

  it('one answered in words of his own has them under it, no option marked', () => {
    expect(drawn(farm({ n: 3, done: [0, 1, 2], typed: { 1: 'When the frost is over' } })).questions).toEqual([whole(0), whole(1, 'When the frost is over'), whole(2)])
  })

  it('answered one after the other, in any order: those he answered stand each with its answer beside the one that waits', () => {
    for (const done of [[2], [2, 0], [0], [0, 1], [1]]) {
      const page = drawn(farm({ n: 3, done })), answered = page.pieces.filter((x) => answerOf(x).chose)
      expect(answered.map((x) => [x.p.decided, answerOf(x).chose?.pick, answerOf(x).answered?.[0]?.text]), `answered ${done}`).toEqual([...done].sort().map((i) => [ASKS[i]!.ask, ASKS[i]!.labels[1], ASKS[i]!.labels[1]]))
      // The last one he has not answered is the decision's box; those before it ask him here, each by its own name.
      const left = [0, 1, 2].filter((i) => !done.includes(i)).slice(0, -1)
      expect(page.pieces.filter((x) => x.p.asks).map((x) => [x.each.asks, x.each.status]), `answered ${done}`).toEqual(left.map((i) => [`rp-00000000000${i + 1}`, 'decide']))
    }
  })

  it('one he just answered, drawn still as it was asked, is no longer a question that stands, and never another one that waits', () => {
    const { t } = requestPageBoxes(farm({ n: 3, done: [] })) as unknown as { t: Page }, now = (requestPageBoxes(farm({ n: 3, done: [0] })) as unknown as { t: Page }).t
    const b = { messages: [t.messages[0]!] }, p = { asks: true as const, askOf: 'rp-000000000001', text: WHY }
    expect(askedIn(t, b, p)?.ask).toBe(ASKS[0]!.ask)
    expect(askedIn(now, b, p)).toBeUndefined()
    expect(askedIn(now, b, { ...p, askOf: 'rp-000000000002' })?.ask).toBe(ASKS[1]!.ask)
  })

  it('put at one moment: each stands, and each has a key of its own', () => {
    const page = drawn(farm({ n: 3, done: [0, 1, 2], together: true }))
    expect(page.questions).toEqual([0, 1, 2].map((i) => whole(i)))
    expect(new Set(page.keys).size).toBe(page.keys.length)
  })

  it('on a thread from before replies had ids, each by its name and its time', () => {
    // How one ended is served by id alone (Status5.ended), so an old one does not say it.
    expect(drawn(farm({ n: 3, done: [0, 1, 2], old: true })).questions).toEqual([0, 1, 2].map((i) => [...whole(i).slice(0, 4), undefined]))
  })

  it('an explanation that holds another one whole stands for its own question alone', () => {
    const why = (i: number) => (i === 2 ? `${WHY} The cart can wait.` : WHY)
    expect(drawn(farm({ n: 3, done: [0, 1, 2], why })).questions).toEqual([0, 1, 2].map((i) => whole(i)))
  })

  it('one question put again in other words, its explanation the same, is one question: it stands once', () => {
    const page = drawn(farm({ n: 2, done: [1], more: (i) => (i ? { replaces: 'A1' } : {}) }))
    expect(page.questions.map(([ask, , pick]) => [ask, pick])).toEqual([[ASKS[1]!.ask, 'In June']])
  })
})
