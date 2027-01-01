/**
 * Several questions under one message of the user, whose explanations are word for word the same: each is a message of its
 * own, told from the others by its id (ThreadReply.id), never by its words. Each stands once with its own options, its own
 * pick and the user's own answer to it, while the others wait, once all are answered, and after the agent wrote again.
 * Drawn by the page's own functions. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { earlierAsksOf } from '../../src/core/org/ask-earlier.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { OrgThread as Page } from '../../web/src/api/org-threads'
import { askedIn } from '../../web/src/components/org/request-each'
import { asAsked } from '../../web/src/components/org/kept-question'
import { answerOf, piecesOf } from '../../web/src/components/org/request-pieces'
import { requestPageBoxes, requestSwitches } from '../helpers/request-page'

beforeAll(() => requestSwitches(true))
afterAll(() => requestSwitches(false))

const at = (min: number) => new Date(Date.parse('2026-12-20T08:00:00.000Z') + min * 60_000).toISOString()
const WHY = 'About the farm: each would do there.'
const FARM = [
  { ask: 'What colour is the farm gate?', labels: ['Green gate', 'White gate'] },
  { ask: 'When do we sow the beans?', labels: ['In May', 'In June'] },
  { ask: 'Which cart do we take?', labels: ['Hand cart', 'Horse cart'] },
]
const ASKS = FARM
const HIS = 'What about the farm?', DONE = 'All three are noted in the farm book.'

interface Made { /** What each asks: its own question by default. */ asks?: typeof FARM; /** How many questions. */ n: number; /** Answered, by place, in the order he did. */ done: readonly number[]; /** Each question's explanation. */ why?: (i: number) => string; /** All put at one moment. */ together?: boolean; /** In words of his own, by place. */ typed?: Record<number, string>; /** The agent's reply after. */ reply?: string; /** No reply has an id, as on an old thread. */ old?: boolean; more?: (i: number) => object }
function farm({ n, done, why = () => WHY, together = false, typed = {}, reply, old = false, more = () => ({}), asks: ASKS = FARM }: Made): OrgThread {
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

describe('questions in the very same words, said to be different ones', () => {
  const asks = [FARM[1]!, FARM[1]!, FARM[1]!]
  it.each([[[]], [[0]], [[1]], [[2]], [[2, 0]], [[0, 1, 2]]])('answered %j: each that waits asks him by its own id, and his answer stands on its own alone', (done) => {
    for (const why of [() => WHY, (i: number) => `${WHY} That is bed ${i + 1}.`]) {
      const raw = farm({ n: 3, done, asks, why }), page = drawn(raw), waits = [0, 1, 2].filter((i) => !done.includes(i)), id = (i: number) => `rp-00000000000${i + 1}`
      expect(page.pieces.filter((x) => x.p.asks).map((x) => [x.each.asks, x.each.status]), 'beside the one in the decision box').toEqual(waits.slice(0, -1).map((i) => [id(i), 'decide']))
      expect(page.pieces.filter((x) => answerOf(x).chose).map((x) => [x.each.asks, answerOf(x).chose!.pick])).toEqual([...done].sort().map((i) => [id(i), 'In June']))
      expect(earlierAsksOf(raw), 'one that waits too is no earlier version of the newest').toEqual([])
    }
  })
  it('his own message after the first, before the second: the first is still no earlier version of it', () => {
    const raw = farm({ n: 2, done: [], asks }) as unknown as { messages: object[] }
    raw.messages.push({ id: 'tm-000000000019', at: new Date(Date.parse(at(5)) + 30_000).toISOString(), text: 'How deep is the bed?', via: 'chat', req: 2, replies: [] })
    expect(earlierAsksOf(raw)).toEqual([])
  })
})

/** One question the agent put four times under one message, each in the place of the one before, with one id: the user sees its newest wording. */
describe('one question written again', () => {
  const ASK = 'When do we sow the beans?', ID = 'ask-000000000001', LABELS = ['In May', 'In June', 'In July', 'Not this year']
  const W1 = 'The beans can go in once the nights stay warm.', W2 = `${W1} The bed by the wall is ready.`, W3 = 'The soil is at twelve degrees, so the beans can go in any week now.'
  const WORDS = [W1, W1, W2, W3]
  type Act = { at: string; how: string; pick?: { label: string }; ended?: true }
  interface Again { /** How the newest ended; none: it waits. */ last?: 'pick' | 'words'; /** His own message to the question, by the place of the wording he had before him. */ wrote?: Record<number, string>; more?: (i: number) => object; words?: readonly string[] }
  const put = (i: number) => at(5 + i * 5)
  function beans({ last, wrote = {}, more = () => ({}), words = WORDS }: Again = {}): OrgThread {
    const n = words.length, his = last ? { ...wrote, [n - 1]: last === 'pick' ? LABELS[1]! : 'After the frost' } : wrote, on = (i: number) => at(7 + i * 5)
    const acted = (i: number): Act | undefined => (his[i] !== undefined ? (LABELS.includes(his[i]!) ? { at: on(i), how: 'choice', pick: { label: his[i]! } } : { at: on(i), how: 'reply', ended: true }) : i < n - 1 ? { at: put(i + 1), how: 'legacy' } : undefined)
    const replies = words.map((text, i) => ({ id: `rp-00000000000${i + 1}`, name: `A${i + 3}`, at: put(i), filedAt: put(i), kind: 'ask', from: 'ask', text, ask: ASK, askId: ID, options: LABELS, ...(i ? { replaces: `A${i + 2}` } : {}), ...(acted(i) ? { acted: acted(i) } : {}), ...more(i) }))
    return {
      id: 'th-000000000002', title: 'The beans', titled: true, by: 'human', createdAt: at(0), updatedAt: at(50), tno: 2,
      state: last ? 'answered' : 'needs', reply: words[n - 1], replyAt: put(n - 1), ...(last ? {} : { ask: ASK, askId: ID, needsAt: put(n - 1), options: LABELS.map((label) => ({ label })) }),
      messages: [
        { id: 'tm-000000000001', at: at(1), text: 'What about the beans?', via: 'chat', req: 1, replies },
        ...Object.entries(his).map(([i, text]) => ({ id: `tm-00000000001${i}`, at: on(Number(i)), text, via: 'follow-up', req: 1, answers: { ask_id: ID } })),
      ],
    } as unknown as OrgThread
  }
  /** The wordings the card draws as messages, by id, the decision's box aside; and the earlier versions behind the line of `of`. */
  const stand = (raw: OrgThread) => drawn(raw).pieces.map((x) => x.p.askOf)
  const behind = (raw: OrgThread, of: number) => earlierAsksOf(raw, `rp-00000000000${of}`).map((v) => [v.id, v.unread])

  it.each([['an option', 'pick', 'In June'], ['words of his own', 'words', 'After the frost']] as const)('answered by %s: its newest wording alone stands, with its options and his answer', (_, last, said) => {
    const page = drawn(beans({ last })), pick = last === 'pick' ? said : undefined
    expect(page.pieces.map((x) => x.p.text)).toEqual([W3])
    expect(page.questions).toEqual([[ASK, LABELS, pick, said, pick]])
    expect(page.ids).toEqual(['rp-000000000004'])
  })

  it('still waiting: the decision asks in its newest words, and no older wording stands beside it', () => {
    const page = drawn(beans())
    expect((page.boxes.decision as { text?: string } | undefined)?.text).toBe(W3)
    expect(page.pieces.map((x) => x.p.text)).toEqual([])
  })

  it('a wording he answered stands with his answer, and so does the one put after it under the same id, in the same words too', () => {
    for (const words of [WORDS, [W1, W1, W1, W1]]) for (const last of ['pick', undefined] as const) {
      const raw = beans({ ...(last ? { last } : {}), wrote: { 1: 'In May' }, words })
      expect(stand(raw), `${last}`).toEqual(['rp-000000000002', ...(last ? ['rp-000000000004'] : [])])
      expect(drawn(raw).pieces.map((x) => answerOf(x).answered?.[0]?.text)).toEqual(['In May', ...(last ? ['In June'] : [])])
    }
  })

  it('two wordings he answered each show what he did on that one: words on one, an option on the other', () => {
    expect(drawn(beans({ last: 'pick', wrote: { 1: 'Which bed?' } })).questions).toEqual([[ASK, LABELS, undefined, 'Which bed?', undefined], [ASK, LABELS, 'In June', 'In June', 'In June']])
    expect(drawn(beans({ last: 'words', wrote: { 1: 'In May' } })).questions).toEqual([[ASK, LABELS, 'In May', 'In May', 'In May'], [ASK, LABELS, undefined, 'After the frost', undefined]])
  })

  it('a wording he wrote on stands, though the store only says that the next one ended it', () => {
    const raw = beans({ last: 'pick', wrote: { 1: 'Which bed?' }, more: (i) => (i === 1 ? { acted: { at: put(2), how: 'legacy' } } : {}) })
    expect(stand(raw)).toEqual(['rp-000000000002', 'rp-000000000004'])
  })

  // 2027-01-01: he had read none of them as the agent asked again, and no view said there was an older one: it came as a message once he had answered.
  describe('older wordings nothing was done to, so he has not read them', () => {
    const UNREAD = [['the first', [0]], ['the one before the newest', [2]], ['each of them', [0, 1, 2]]] as const
    const untouched = (which: readonly number[], more: object = {}) => (i: number) => (which.includes(i) ? { acted: undefined, ...more } : {})
    const open = (raw: OrgThread) => earlierAsksOf(raw).map((v) => [v.text, v.unread])
    it.each(UNREAD)('%s: behind the one line as not read while the newest waits, no message of the card, its options once', (_, which) => {
      // W1 stands whole in W2, which then says it.
      const behindIt = which.includes(2) ? [[W2, true]] : [[W1, true]]
      for (const more of [{}, { undecided: true, keptOpen: put(1) }]) {
        const raw = beans({ more: untouched(which, more) }), page = drawn(raw)
        expect([page.pieces.map((x) => x.p.text), open(raw)]).toEqual([[], behindIt])
        expect((page.boxes.decision as { text?: string }).text).toBe(W3)
      }
    })
    it.each(UNREAD)('%s: once he answered, behind the line of the one he answered, and nothing of it unread', (_, which) => {
      const raw = beans({ last: 'pick', more: untouched(which) })
      expect(stand(raw)).toEqual(['rp-000000000004'])
      expect(behind(raw, 4)).toEqual([[`rp-00000000000${which.includes(2) ? 3 : 1}`, undefined]])
    })
    // The store writes his one act on every wording of the question (real store, 2027-01-01): what he had not read was then on no line.
    it.each([['pick', 'choice'], ['words', 'reply'], ['words', 'ack']] as const)('each, once he answered by %s and the store wrote that act, a %s, on all of them: behind the line of the newest still', (last, how) => {
      const raw = beans({ last, more: (i) => (i < 3 ? { acted: { at: at(22), how, ended: true } } : {}) })
      expect(stand(raw)).toEqual(['rp-000000000004'])
      expect(behind(raw, 4)).toEqual([['rp-000000000003', undefined]])
    })
    it.each(['answered', 'working'])('with the card %s and the question only kept open on it: the decision has the line, its dot too', (state) => {
      const raw = beans({ more: (i) => (i < 3 ? { acted: undefined } : { undecided: true, keptOpen: put(4) }) }) as unknown as Record<string, unknown>
      for (const k of ['ask', 'askId', 'needsAt', 'options']) delete raw[k]
      raw.state = state
      expect(open(asAsked(raw as never) as never)).toEqual([[W2, true]])
    })
    it('asked again under his next message, with nothing he wrote between: behind the line too', () => {
      const raw = beans({ words: [W1, W3], more: untouched([0]) }) as unknown as { messages: Array<{ replies?: object[] }> }, [first, newest] = raw.messages[0]!.replies!
      raw.messages = [{ ...raw.messages[0], replies: [first!] }, { ...raw.messages[0], id: 'tm-000000000002', at: at(2), req: 2, text: 'And the peas?', replies: [newest!] } as never]
      expect(open(raw as never)).toEqual([[W1, true]])
      expect(drawn(raw as never).pieces.map((x) => x.p.text)).toEqual([])
    })
    it('one that asks him still, by an id of its own, is a question beside it and no older wording', () => {
      const raw = beans({ words: [W1, W3], more: (i) => (i ? {} : { acted: undefined, askId: 'ask-000000000009', undecided: true, keptOpen: put(1) }) })
      expect([stand(raw), open(raw)]).toEqual([['rp-000000000001'], []])
    })
    it.each([
      ['its card closed with the newest still open', (raw: OrgThread) => ({ ...raw, state: 'answered', closed: { at: at(9), how: 'acked' } }) as never, {}],
      ['he chose the next wording, and it was asked once more', (raw: OrgThread) => raw, { acted: { at: put(1), how: 'choice' } }],
    ] as const)('one the line does not come to stays a message of the card: %s', (_, then, next) => {
      const raw = then(beans({ words: [W1, 'Which bed has the sun?', W3], more: (i) => (i === 0 ? { acted: undefined } : i === 1 ? next : {}) }))
      expect(stand(raw)).toContain('rp-000000000001')
      expect(open(raw)).toEqual([])
    })
    it('one he acknowledged, or wrote on, is read: no line says it is not', () => {
      expect(open(beans({ more: (i) => (i === 2 ? { acted: { at: put(3), how: 'ack' } } : {}) }))).toEqual([])
      for (const more of [() => ({}), untouched([2])]) expect(open(beans({ wrote: { 2: 'Which bed?' }, more })).filter(([, unread]) => unread)).toEqual([])
    })
  })

  it('a wording the agent took back as it asked again is one of them', () => {
    const back = (i: number, n = 4) => (i < n - 1 ? { kind: 'answer', voidWhy: 'Asked again below.' } : {})
    expect(stand(beans({ last: 'pick', more: back }))).toEqual(['rp-000000000004'])
    expect(stand(beans({ last: 'pick', more: (i) => back(i, 2), words: [W1, W1] }))).toEqual(['rp-000000000002'])
    // Not read before it was taken back: it stands, unless the newest wording is the very same.
    const unread = (i: number) => ({ ...back(i, 2), ...(i ? {} : { acted: undefined }) })
    expect(stand(beans({ last: 'pick', more: unread, words: [W1, W3] }))).toEqual(['rp-000000000001', 'rp-000000000002'])
    expect(stand(beans({ last: 'pick', more: unread, words: [W1, W1] }))).toEqual(['rp-000000000002'])
  })

  it('told by the chain alone, where each wording got an id of its own', () => {
    expect(stand(beans({ last: 'pick', more: (i) => ({ askId: `ask-00000000000${i + 1}`, ...(i === 3 ? { askId: ID } : {}) }) }))).toEqual(['rp-000000000004'])
  })

  it('two ids with no chain are two questions, whatever their title and words', () => {
    const two = (i: number) => ({ replaces: undefined, askId: i === 3 ? ID : `ask-00000000001${i}` })
    expect(stand(beans({ last: 'pick', more: two, words: [W1, W1, W1, W1] }))).toEqual([1, 2, 3, 4].map((i) => `rp-00000000000${i}`))
  })

  it('a wording left out that answered him is behind the line under the newest one, as while it waited', () => {
    const answers = (i: number) => (i === 2 ? { from: 'answer' } : {})
    expect(behind(beans({ more: answers }), 4)).toEqual([['rp-000000000003', true]])
    // He is through with it once he answered: no unread mark on it any more.
    expect(behind(beans({ last: 'pick', more: answers }), 4)).toEqual([['rp-000000000003', undefined]])
    // One the agent wrote anew by itself is replaced whole, and one that stands as a message is behind no line.
    expect(behind(beans({ last: 'pick' }), 4)).toEqual([])
    expect(behind(beans({ last: 'pick', wrote: { 2: 'Which bed?' } }), 4)).toEqual([])
  })

  it('an older wording kept in the one place his message had for an answer is drawn from there no more than from its own', () => {
    for (const last of ['pick', undefined] as const) {
      const raw = beans({ ...(last ? { last } : {}) }) as unknown as { messages: object[] }
      raw.messages[0] = { ...raw.messages[0], answer: { text: W2, at: put(2) } }
      expect(drawn(raw as never).pieces.map((x) => x.p.text), `${last}`).toEqual(last ? [W3] : [])
    }
  })

  it('what else the message was told stays, though an older wording said it too', () => {
    const raw = beans({ last: 'pick' }) as unknown as { messages: Array<{ replies: object[] }> }
    raw.messages[0]!.replies.push({ id: 'rp-000000000008', name: 'A8', at: at(6), filedAt: at(6), kind: 'answer', from: 'answer', text: 'The bed by the wall is ready.' })
    expect(drawn(raw as never).pieces.map((x) => x.p.text)).toEqual(['The bed by the wall is ready.', W3])
  })
})
