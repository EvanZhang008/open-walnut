/**
 * The word, the key, the head and the group of a thread drawn as Requests come from one rule: what is not acted on yet.
 * Separate rules could contradict each other: unread news under a card that says WIP, a card in the WIP group whose
 * head says Needs you, handled words with a key. The page's own functions, no page.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, listedForHim, setChoiceReadsRead, setEachMessageRead, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view'
import { decisionBoxSeen, decisionPick } from '../../src/core/org/choice-reads'
import { decisionRepeats } from '../../src/core/org/thread-card-boxes'
import { standsIn } from '../../src/core/org/thread-text-stands'
import { groupLabel, headOf, drawDoneGroup, setStatusReads, setWorkingByTaskRead, threadGroupWhy } from '../../src/core/org/thread-groups'
import { DECISION_KEY, status5Of } from '../../src/core/org/thread-status5'
import type { ReplyAct, ReplyKind } from '../../src/core/org/thread-requests'
import { setAckEveryCard } from '../../web/src/components/org/ack-every-card'
import { cardBoxStatus, cardHeadStatus, conversationsOf, greyBox, heldHeadStatus, onMessage, STATUS_LOOK } from '../../web/src/components/org/conversation-status'
import { eachOf, eachWord } from '../../web/src/components/org/request-each'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { headOfBox, requestHeads } from '../../web/src/components/org/request-runs'
import { everyBoxAck } from '../../web/src/components/org/thread-card-ack'
import { boxesIn, itemsOfThread } from '../../web/src/components/org/thread-time-model'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { pressedReplies } from '../../src/core/org/thread-press-replies'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import { messageRowsOf } from '../../web/src/components/org/thread-message-rows'
import { named } from '../../src/core/org/which-message-name.js'

/** `working`: words that only tell how the work goes, as the server hands them out (`told`). */
type KeptKind = ReplyKind | 'working'

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const NOW = Date.parse(at(600))
const NONE = new Set<string>()

const switches = (on: boolean) => {
  setReadsNothingRead(() => on); setChoiceReadsRead(() => on); setEachMessageRead(() => on)
  setHoldingAckRead(() => (on ? '2025-12-01T00:00:00.000Z' : undefined)); setAckEveryCard(() => on)
  drawDoneGroup(on); setWorkingByTaskRead(() => on); setStatusReads(() => on)
}
beforeAll(() => switches(true))
afterAll(() => switches(false))

let made = 0
const said = (kind: KeptKind, min: number, text: string, act?: [ReplyAct, number], extra: object = {}) => {
  made += 1
  return { id: `rp-${String(made).padStart(12, '0')}`, n: made, name: `A${made}`, kind, text, at: at(min), filedAt: at(min), from: kind === 'answer' ? 'answer' : 'summary', placed: true, ...(kind === 'working' ? { kind: 'update', told: true, acted: { how: 'told', at: at(min) } } : {}), ...(act ? { acted: { how: act[0], at: at(act[1]) } } : {}), ...extra }
}
type Said = ReturnType<typeof said>
const his = (id: string, req: number, min: number, replies: Said[] = [], extra: object = {}) => ({ id: `tm-${id}`, req, round: 'A', via: 'chat', at: at(min), by: 'human', text: `When do the ${id} go out?`, replies, ...extra })
const read = (r: Said, min?: number) => ({ answer: { text: r.text, at: r.at, ...(min === undefined ? {} : { readAt: at(min) }) } })
const thread = (messages: Array<{ replies: Said[] }>, extra: object = {}) => {
  const summary = messages.flatMap((m) => m.replies).filter((r) => r.from === 'summary').sort((a, b) => a.at.localeCompare(b.at)).pop()
  return named({ id: 'th-garden000001', title: 'Beds by the wall', state: 'working', tno: 1, createdAt: at(0), updatedAt: at(500), messages, ...(summary ? { reply: summary.text, replyAt: summary.at } : {}), ...extra })
}

/** The items of `raw` in the Time view by conversation. */
const inTime = (raw: ReturnType<typeof thread>, once = true) => itemsOfThread({ ...raw, status5: status5Of(raw as never, NOW) } as never, NONE, NOW, { decision: (x) => ({ stored: x, decides: x.state === 'needs' }), everyAck: true, once, status: true })

/** What the page draws of `raw`: the thread's group and head, and each box and Request with its word and key. */
function drawn(raw: ReturnType<typeof thread>) {
  const t = { ...raw, status5: status5Of(raw as never, NOW) } as never as Parameters<typeof requestHeads>[0]
  const conv = conversationsOf(t)!
  const boxes = requestBoxes(messageRowsOf(everyBoxAck(boxesOfCard(t, cardView(t, NONE, { reply: true }), NONE, raw.state === 'needs', NOW)), { title: t.title } as never), t, conv)
  const heads = requestHeads(t)
  const lines = [...boxes.open.map((b) => ({ b, earlier: false })), ...boxes.earlier.map((b) => ({ b, earlier: true }))]
    .map((x) => ({ ...x, request: headOfBox(heads, x.b)?.n, says: cardBoxStatus(conv, boxes, x.b, { earlier: x.earlier, below: true }) }))
  const word = (s: ReturnType<typeof onMessage>) => (s ? STATUS_LOOK[s.status].word : null)
  return {
    decision: boxes.decision,
    boxes: lines.map((x) => ({ b: x.b, open: !x.earlier, says: x.says?.status, grey: greyBox(conv, boxes, x.b, x.earlier) })),
    unread: Object.entries((t as { status5: { messages: Record<string, string> } }).status5.messages).filter(([, s]) => s === 'read').map(([id]) => id),
    group: groupLabel(headOf(threadGroupWhy(t as never, listedForHim([t as never], NOW).length > 0, NOW).group)),
    head: STATUS_LOOK[cardHeadStatus(conv, { closed: false })].word,
    lines: lines.map((x) => ({ text: x.b.text ?? '', request: x.request, word: word(onMessage(x.says)), key: !!x.b.ack, open: !x.earlier })),
  }
}

const WARM = 'The soil is warm enough by the wall.'
const DUG = 'Both beds are dug and the beans are in.'
const MAY = 'In May, after the last frost.'
const NORTH = 'What do we do with the north bed?'
const FULL = 'The north bed gets the most rain. Mulch holds it, a drain carries it off.'

describe('unread words under a Request', () => {
  const answered = said('answer', 3, MAY, ['ack', 5])
  const later = said('answer', 30, `${MAY} By the wall.`)
  const shapes: Record<string, ReturnType<typeof thread>> = {
    'news after "on it"': thread([his('beans', 1, 1, [said('working', 2, 'On it.'), said('update', 9, WARM)])]),
    'news, and newer news on the thread': thread([his('beans', 1, 1, [said('update', 9, WARM)])], { reply: DUG, replyAt: at(20) }),
    'news after the answer he acknowledged': thread([his('beans', 1, 1, [answered, said('update', 9, WARM)], read(answered, 5))]),
    'an answer after the one he read': thread([his('beans', 1, 1, [said('answer', 3, MAY), later], read(later, 31))]),
    'news, then "on it" again': thread([his('beans', 1, 1, [said('update', 9, WARM), said('working', 12, 'Digging the second bed.')])]),
    'news, and a newer question he is through with': thread([his('beans', 1, 1, [said('update', 9, WARM)]), his('peas', 2, 20, [said('answer', 25, 'In March.', ['ack', 26])])]),
    'news, and a newer question with no answer': thread([his('beans', 1, 1, [said('update', 9, WARM)]), his('peas', 2, 20)]),
  }
  it.each(Object.entries(shapes))('%s: group, head and box say Needs you, and the words have a key in view', (_name, t) => {
    const d = drawn(t)
    expect([d.group, d.head]).toEqual(['Needs you', 'Needs you'])
    const asks = d.lines.filter((x) => x.word === 'Needs you')
    expect(asks.length).toBeGreaterThan(0)
    for (const x of asks) expect(x).toMatchObject({ key: true, open: true, text: expect.stringMatching(/\S/) })
  })

  // 2026-12-25: the answer stood twice, as the decision's words and as a message, or his choice read it with no press on it.
  it.each([['only asks', 'Which bed first?'], ['says more', 'The north bed is dry already.']])('the ask %s: the decision says its own words, the answer before it is a message with its own key, and his choice reads the decision alone', (_name, words) => {
    const first = said('answer', 3, 'In May, after the last frost.')
    const ask = said('ask', 100, words, undefined, { from: 'ask', ask: 'Which bed first?', askId: 'ak-1', options: ['North', 'South'] })
    const asked = (summary: object, news: Said[] = []) => thread([his('beds', 1, 1, [first, ask, ...news], { answer: { text: first.text, at: first.at, part: true } })],
      { state: 'needs', needsAt: at(100), ask: 'Which bed first?', askId: 'ak-1', options: [{ id: 'o1', label: 'North' }, { id: 'o2', label: 'South' }], ...summary })
    for (const [t, others] of [
      [asked({ reply: undefined, replyAt: undefined }), [first.text]],
      // News written after the question is the card's summary then: it stood as the decision's words, with no key of its own.
      [asked({ reply: WARM, replyAt: at(120) }, [said('update', 120, WARM)]), [first.text, WARM]],
    ] as const) {
      const list = drawn(t).decision!, time = inTime(t).flatMap((c) => boxesIn(c).map((b) => ({ b })))
      expect([list.text, time.filter((c) => c.b!.kind === 'decision').map((c) => [c.b!.text, c.b!.more])]).toEqual([words, [[words, undefined]]])
      const beside = time.filter((c) => c.b!.kind !== 'decision').flatMap((c) => [c.b!.text, ...(c.b!.more ?? []).map((r) => r.text)])
      expect(beside.sort()).toEqual([...others].sort())
      expect(time.filter((c) => c.b!.kind !== 'decision').every((c) => !!c.b!.ack)).toBe(true)
      expect(decisionBoxSeen(t as never, NONE)).toBeNull()
    }
  })

  it('the decision says its own time, with news said after it and with no summary at all', () => {
    const first = said('answer', 3, 'In May, after the last frost.', ['ack', 5])
    const ask = said('ask', 100, 'The north bed is dry already.', undefined, { from: 'ask', ask: 'Which bed first?', askId: 'ak-1', options: ['North', 'South'] })
    for (const [news, summary] of [[[said('update', 120, WARM)], { reply: WARM, replyAt: at(120) }], [[], { reply: undefined, replyAt: undefined }]] as const) {
      const t = thread([his('beds', 1, 1, [first, ask, ...news])], { state: 'needs', needsAt: at(100), ask: 'Which bed first?', askId: 'ak-1', options: [{ id: 'o1', label: 'North' }, { id: 'o2', label: 'South' }], ...summary })
      expect(drawn(t).decision).toMatchObject({ text: 'The north bed is dry already.', at: at(100) })
      expect(inTime(t).find((c) => c.b!.kind === 'decision')!.b!.at).toBe(at(100))
    }
  })

  it('a first post the summary says again, not the decision, is his to read: his choice leaves it', () => {
    const post = 'The soil is warm enough by the wall.'
    const ask = said('ask', 100, 'The north bed is dry already.', undefined, { from: 'ask', ask: 'Which bed first?', askId: 'ak-1', options: ['North', 'South'] })
    const news = `${post}\nThe beans are in.`
    const t = thread([his('beds', 1, 50, [ask, said('update', 120, news)], { readsNothing: true })], { state: 'needs', needsAt: at(100), ask: 'Which bed first?', askId: 'ak-1', options: [{ id: 'o1', label: 'North' }, { id: 'o2', label: 'South' }], reply: news, replyAt: at(120),
      opener: { id: 'rp-post00000000', from: 'node', by: 'agent', at: at(0), text: post, req: 90, round: 'A', replies: [{ id: 'rp-post00000000', name: 'A1', at: at(0), filedAt: at(0), kind: 'answer', text: post, from: 'opener' }] } })
    expect(decisionRepeats(t as never, cardView(t as never, NONE, { reply: true }))).toEqual([])
    expect(drawn(t).lines.filter((x) => x.text === post).map((x) => x.key)).toEqual([true])
  })

  it('with threads_request_response off, a decision is drawn and read as before: on the summary, or the answer before it', () => {
    setEachMessageRead(() => false)
    try {
      const first = said('answer', 3, MAY)
      const ask = said('ask', 100, 'The north bed is dry already.', undefined, { from: 'ask', ask: 'Which bed first?', askId: 'ak-1', options: ['North', 'South'] })
      const asked = (news: Said[], summary: object) => thread([his('beds', 1, 1, [first, ask, ...news], { answer: { text: MAY, at: at(3), part: true } })], { state: 'needs', needsAt: at(100), ask: 'Which bed first?', askId: 'ak-1', options: [{ id: 'o1', label: 'North' }, { id: 'o2', label: 'South' }], ...summary })
      for (const [t, says, seen] of [
        [asked([said('update', 120, WARM)], { reply: WARM, replyAt: at(120) }), WARM, { id: 'description', at: at(120) }],
        [asked([], { reply: undefined, replyAt: undefined }), MAY, { id: 'tm-beds', at: at(3) }],
      ] as const) {
        const b = boxesOfCard(t as never, cardView(t as never, NONE, { reply: true }), NONE, true, NOW).decision!
        expect([b.text, b.more]).toEqual([says, undefined])
        expect(decisionBoxSeen(t as never, NONE)).toEqual(seen)
      }
    } finally { setEachMessageRead(() => true) }
  })

  it('in Time his words with news to read under them are unread, under the answer they had, though another message of his has a copy of it', () => {
    const last = said('answer', 10, MAY, ['reply', 12])
    const t = thread([
      his('beans', 1, 4, [said('update', 6, 'The bed is dug.', ['legacy', 7]), said('update', 8, WARM), last], { answer: { text: MAY, at: last.at, part: true, readAt: at(11) } }),
      his('peas', 2, 12, [], { answer: { text: MAY, at: last.at, part: true } }),
      his('leeks', 3, 17, [said('update', 19, 'The leeks are in.', ['ack', 20])]),
    ], { state: 'pending' })
    expect(inTime(t).filter((c) => c.b!.ack).map((c) => [c.b!.kind, c.read, c.his, c.said])).toEqual([['answer', false, false, at(10)]])
  })

  it('news on a thread handed on is Needs you in the List and the Tree, and an item with a key in the Time view', () => {
    const t = thread([his('beans', 1, 1, [answered, said('update', 9, WARM)], read(answered, 5))], { state: 'pending' })
    // The List and the Tree place a card by this one badge.
    const badge = threadBadge(t as never, listedForHim([t as never], NOW).length > 0, NOW)
    expect([headOf(badge.group), badge.label]).toEqual(['needs', 'Needs you'])
    // There it stands in the item of the question it is news to.
    expect(inTime(t).filter((x) => [x.b?.text, ...(x.b?.more ?? []).map((r) => r.text)].includes(WARM)).map((x) => [x.read, !!x.b?.ack])).toEqual([[false, true]])
  })

  it('no box he is through with has a key, and none has one without saying Needs you', () => {
    for (const [name, t] of Object.entries(shapes)) for (const x of drawn(t).lines) expect(x.key, `${name}: ${x.text}`).toBe(x.word === 'Needs you')
  })

  it('words that only tell how the work goes ask nothing of him, the newest on a thread handed back as answered too: Done in every place', () => {
    const d = drawn(thread([his('beans', 1, 1, [answered, said('working', 30, DUG)], read(answered, 5))], { state: 'answered' }))
    expect([d.group, d.head, d.lines.some((x) => x.key)]).toEqual(['Done', 'Done', false])
  })

  it('two unread summaries each have a key of their own', () => {
    expect(drawn(shapes['news, and newer news on the thread']!).lines.map((x) => [x.text, x.key])).toEqual([[DUG, true], [WARM, true]])
  })
})

describe('right after he picks a choice', () => {
  const options = [{ label: 'The wall' }, { label: 'The field' }]
  const ask = (act?: [ReplyAct, number]) => said('ask', 9, 'Both spots are free.', act, { ask: 'Where do they go?', askId: 'ask-spot', options: ['The wall', 'The field'], from: 'ask' })
  const asked = { state: 'needs', ask: 'Where do they go?', askId: 'ask-spot', needsAt: at(9), options }

  it('the server says WIP by his act, while the thread is still stored as needs; a question asked again since is his', () => {
    expect(drawn(thread([his('beans', 1, 1, [ask()])], asked))).toMatchObject({ group: 'Needs you', head: 'Needs you' })
    const d = drawn(thread([his('beans', 1, 1, [ask(['choice', 12])])], asked))
    expect([d.group, d.head, d.lines.some((x) => x.key)]).toEqual(['WIP', 'WIP', false])
    expect(drawn(thread([his('beans', 1, 1, [ask(['choice', 12])])], { ...asked, needsAt: at(20) })).head).toBe('Needs you')
  })

  it('the page says WIP from the press that greys the card, and Needs you while an answer in another Request is unread', () => {
    const left = (messages: Parameters<typeof thread>[0]) => leftOnPress(thread(messages, asked) as never, [{ id: DECISION_KEY }], NOW).status
    expect(left([his('beans', 1, 1, [ask()])])).toBe('wip')
    // Before the server has answered the thread itself still asks; then it says WIP too.
    expect([heldHeadStatus('decide', 'decide', 'wip'), heldHeadStatus('decide', 'wip', 'wip')]).toEqual(['wip', 'wip'])
    expect(left([his('beans', 1, 1, [ask(), said('update', 10, WARM)])])).toBe('wip')
    expect(left([his('beans', 1, 1, [ask()]), his('leeks', 2, 2, [said('update', 10, WARM)])])).toBe('read')
  })

  it('news of its Request is read with his choice at the press; news that came after it is his: in view with its key, till he acts on it', () => {
    const news = said('update', 10, WARM), later = said('update', 13, WARM)
    const before = thread([his('beans', 1, 1, [ask(), news])], asked)
    // At the press: nothing on the card is his any more (ack-stay.ts elseWaits asks this).
    expect(leftOnPress(before as never, [{ id: DECISION_KEY }], NOW)).toEqual({ status: 'wip', his: false })
    for (const stored of [asked, { state: 'working' }]) {
      const d = drawn(thread([his('beans', 1, 1, [ask(['choice', 12]), later])], stored))
      expect([d.group, d.head]).toEqual(['Needs you', 'Needs you'])
      expect(d.lines.filter((x) => x.text === WARM)).toMatchObject([{ word: 'Needs you', key: true, open: true }])
      expect(d.boxes.filter((x) => x.b.text === WARM).map((x) => x.grey)).toEqual([false])
    }
    const read = { ...news, acted: { how: 'ack' as const, at: at(13) } }
    expect(drawn(thread([his('beans', 1, 1, [ask(['choice', 12]), read])], { state: 'working' }))).toMatchObject({ group: 'WIP', head: 'WIP' })
  })
})

describe('a message of his nobody answered', () => {
  it('waits for its answer on a card whose other messages he is through with', () => {
    const raw = thread([his('beans', 1, 0, [said('answer', 10, DUG, ['ack', 20])]), his('leeks', 2, 30)], { state: 'answered' })
    const five = status5Of(raw as never, NOW)
    expect(five.unanswered).toEqual(['tm-leeks'])
    expect(five.boxes?.['tm-leeks']).toBeUndefined()
    const box = drawn(raw).boxes.find((x) => (x.b as { messages: Array<{ id: string }> }).messages.some((m) => m.id === 'tm-leeks'))!
    expect(box).toMatchObject({ says: 'wip', grey: false, open: true })
  })
})

describe('the option he clicked', () => {
  const picked = (extra: object = {}) => thread([his('beans', 1, 0, [said('ask', 10, NORTH, ['choice', 20], { from: 'ask', ask: NORTH, askId: 'ask-1', options: ['Mulch', 'A drain'], acted: { how: 'choice', at: at(20), pick: { label: 'Mulch' } } })]), his('pick', 2, 20, [], { text: 'Mulch', chose: true, readsNothing: true, ...extra })])
  const has = (raw: ReturnType<typeof thread>) => drawn(raw).boxes.some((x) => (x.b as { messages: Array<{ id: string }> }).messages.some((m) => m.id === 'tm-pick'))
  it('is said once, on the question it answered; words he typed stay', () => {
    expect(has(picked())).toBe(false)
    // One stored before the mark of a click: the store says it ended that question, whose option is marked, so no message says it beside it (2026-12-26).
    expect(has(picked({ chose: undefined }))).toBe(false)
    // The same words that ended no question of his are a message like any other.
    expect(has(picked({ chose: undefined, at: at(25) }))).toBe(true)
    expect(has(picked({ text: 'Mulch, but only half' }))).toBe(true)
  })
})

describe('a summary no reply records', () => {
  it('goes by the old marks, the same on the server and on the page, and unread wins', () => {
    const words = 'Both beds have beans.'
    const acked = his('beans', 1, 1, [said('answer', 3, WARM, ['ack', 5])])
    for (const messages of [[], [acked]]) {
      const t = thread(messages, { state: 'answered', reply: words, replyAt: at(20) })
      const d = drawn(t)
      expect(d, `${messages.length} messages`).toMatchObject({ group: 'Needs you', head: 'Needs you' })
      expect(d.boxes.filter((x) => x.b.text === words).map((x) => [x.says, x.open, !!x.b.ack])).toEqual([['read', true, true]])
      expect(drawn({ ...t, ackedAt: at(22), reactedAt: at(22), ackedResult: true, entriesRead: { description: at(20) } } as never), `${messages.length} messages, read`).toMatchObject({ group: 'Done', head: 'Done' })
    }
  })
})

describe('any thread', () => {
  // A small fixed generator: the same threads on every run.
  let seed = 7
  const chance = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(chance() * xs.length)]!
  function anyThread() {
    let min = 1, req = 0, bed = 0
    const messages = Array.from({ length: 1 + Math.floor(chance() * 3) }, (_, j) => {
      if (!req || chance() < 0.7) req += 1
      const asked = (min += 1 + Math.floor(chance() * 5))
      const replies = Array.from({ length: Math.floor(chance() * 4) }, () => {
        const kind = pick(['working', 'update', 'answer', 'answer'] as const)
        const act = pick([null, null, 'ack', 'legacy', 'reply'] as const)
        min += 2
        const r = said(kind, min, `Bed ${bed && chance() < 0.15 ? bed : ++bed} is dug and warm enough.`, act ? [act, min + 1] : undefined, {
          ...(kind === 'working' && chance() < 0.5 ? { from: 'answer' } : {}),
          ...(chance() < 0.1 ? { snoozed: { until: at(900), at: at(min), by: 'human' } } : {}),
          // One reply can answer an earlier message of his as well, by its number.
          ...(req > 1 && chance() < 0.15 ? { for: [1 + Math.floor(chance() * (req - 1))] } : {}),
        })
        return chance() < 0.2 ? { ...r, placed: undefined as never } : r
      })
      // An older build kept the answer on the message too, with a read mark of its own.
      const old = replies.filter((r) => r.from === 'answer').pop()
      const marks = old && chance() < 0.8 ? { answer: { text: old.text, at: old.at, part: true, ...(old.told ? { interim: true } : {}), ...(chance() < 0.5 ? { readAt: at(min + 1) } : {}) } } : {}
      return his(`q${j}`, req, asked, replies, marks)
    })
    // The answer a reply gave to several of his messages was once copied onto each of them.
    const given = messages.flatMap((m) => m.replies).filter((r) => r.kind === 'update' || r.kind === 'answer')
    for (const m of messages) if (given.length && !m.replies.length && chance() < 0.6) { const r = pick(given); Object.assign(m, { answer: { text: r.text, at: r.at, part: true } }) }
    const state = pick(['working', 'answered', 'pending', 'needs'])
    const asked = messages[messages.length - 1]!
    // A first post the node opened it with, its own copy among its replies as the store files it, or none (an older one).
    const line = 'Which bed do we take?'
    const words = pick(['A bed by the wall is free this spring.', 'A bed by the wall is free this spring.', line])
    const post = chance() < 0.4 ? { opener: { id: 'rp-post00000000', from: 'node', by: 'agent', at: at(0), text: words, ...(chance() < 0.7 ? { req: 90, round: 'A', replies: [{ name: 'A1', at: at(0), filedAt: at(0), kind: 'answer', text: words, from: 'opener', ...(chance() < 0.4 ? { acted: { how: 'ack', at: at(1) } } : {}) }, ...(chance() < 0.4 ? [said(pick(['update', 'answer'] as const), (min += 2), `Bed ${++bed} is next to it.`)] : [])] } : {}) } } : {}
    // A decision he is asked, its question the words over it or words of its own.
    const over = pick([line, 'Both have sun till noon.'])
    if (state === 'needs') asked.replies.push(said('ask', (min += 2), over, undefined, { from: 'ask', ask: line, askId: 'ak-beds', options: ['The first', 'The second'] }))
    // The words it asks with are the answer of his message as well: its box then holds that message, and what was said on the way over them.
    if (state === 'needs' && chance() < 0.5) Object.assign(asked, { answer: { text: over, at: at(min), part: true } })
    const asks = state === 'needs' ? { ask: line, askId: 'ak-beds', needsAt: at(min), options: ['The first', 'The second'].map((label) => ({ label })), reply: over, replyAt: at(min) } : {}
    // The summary may say an earlier message's words, never the decision's.
    const earlier = messages.flatMap((m) => m.replies).filter((r) => r.kind !== 'ask' && !r.told && r.from === 'summary').pop()
    if (state === 'needs' && earlier && chance() < 0.4) Object.assign(asks, { reply: earlier.text, replyAt: chance() < 0.5 ? earlier.at : at(min + 1) })
    // A summary no reply records, read or not.
    const own = state !== 'needs' && chance() < 0.15 ? { reply: `Bed ${++bed} is measured.`, replyAt: at((min += 2)), ...(chance() < 0.5 ? { ackedAt: at(min + 1), reactedAt: at(min + 1), ackedResult: true, entriesRead: { description: at(min) } } : {}) } : {}
    return thread(messages, { state, ...post, ...asks, ...own,
      ...(state === 'pending' && chance() < 0.5 ? { ackedAt: at(min + 2), reactedAt: at(min + 2), ackedResult: true } : {}),
      ...(chance() < 0.05 ? { snoozed: { until: at(900), at: at(min + 2) } } : {}) })
  }

  /** A thread the node opened with a decision: a letter's, a Board choice's, or its own; its words the first post's, longer than that, or the question alone. */
  function anyAsked() {
    const post = pick([FULL, 'The north bed gets the most rain.', NORTH]), over = pick([FULL, NORTH])
    const item = { id: 'lt-beds', task: 'task-garden', options: ['The first', 'The second'].map((label, i) => ({ id: `o${i}`, label })) }
    const held = pick([{ letter: item }, { choice: item }, { options: item.options.map(({ label }) => ({ label })) }])
    const own = said('ask', 2, over, undefined, { from: 'ask', ask: NORTH, askId: 'ak-north', at: at(0) })
    const copy = { id: 'rp-post00000000', name: 'A1', at: at(0), filedAt: at(0), kind: 'update', text: post, from: 'opener', ...(chance() < 0.3 ? { acted: { how: 'ack', at: at(1) } } : {}) }
    return thread([], { title: NORTH, state: 'needs', ask: NORTH, askId: 'ak-north', needsAt: at(chance() < 0.5 ? 0 : 3), ...held, ...(over === FULL ? { reply: FULL, replyAt: at(0) } : {}),
      opener: { id: 'rp-post00000000', from: 'letter' in held ? 'letter' : 'node', by: 'agent', at: at(0), text: post, req: 1, round: 'A', replies: post === over ? [own] : [copy, own] } }) as never as ReturnType<typeof anyThread>
  }

  /** The decision's own words on `t`: the reply that asks, and the first post of what it holds; none that only say its title or its question. */
  const decisionWords = (t: ReturnType<typeof anyThread>): string[] => {
    const { opener: post, letter, choice, ask, title } = t as { opener?: { text: string; replies?: Said[] }; letter?: object; choice?: object; ask?: string; title: string }
    const asks = [...(post?.replies ?? []), ...t.messages.flatMap((m) => m.replies)].filter((r) => r.kind === 'ask').pop()
    return [...(letter || choice ? [post!.text] : []), ...(asks ? [asks.text] : [])].filter((x) => x !== ask && x !== title)
  }

  /** Every message of the node the server says asks him to read it, with its words; one no reply records is the summary. */
  const askingOf = (t: ReturnType<typeof anyThread>) => {
    const of = status5Of(t as never, NOW)
    const post = (t as { opener?: { id: string; text: string; replies?: Said[] } }).opener
    const all = [...(post ? [{ id: post.id, text: post.text }] : []), ...[...(post?.replies ?? []), ...t.messages.flatMap((m) => m.replies)].filter((r) => r.id)]
    return [...all.filter((r) => of.messages[r.id] === 'read').map((r) => r.text), ...(of.boxes.description === 'read' ? [(t as { reply?: string }).reply!] : [])]
  }
  const repliesOf = (t: ReturnType<typeof anyThread>) => t.messages.flatMap((m) => m.replies.map((r) => ({ ...r, req: (m as { req?: number }).req })))
  /** The first post's replies among them. */
  const everyReply = (t: ReturnType<typeof anyThread>) => { const post = (t as { opener?: { req?: number; replies?: Said[] } }).opener; return [...repliesOf(t), ...(post?.replies ?? []).map((r) => ({ ...r, req: post!.req }))] }
  const wordsOf = (b: { text?: string; more?: Array<{ text: string }> } | null) => [b?.text, ...(b?.more ?? []).map((y) => y.text)].filter((x): x is string => !!x)

  it('its head says the word of its group, and exactly the messages the server says ask him have a key, each in view, in the List and in Time', () => {
    const wrong = new Map<string, unknown>()
    for (let i = 0; i < 2000; i++) {
      const t = chance() < 0.2 ? anyAsked() : anyThread()
      const d = drawn(t), asking = askingOf(t)
      if (d.head !== d.group) wrong.set(`${d.head} in ${d.group}`, t)
      const list = d.boxes.map((x) => ({ b: x.b as typeof x.b | null, says: x.says as string | undefined, open: x.open, dot: x.says === 'read' }))
      const items = inTime(t).map((x) => boxesIn(x).map((b) => ({ x, b, says: cardBoxStatus(conversationsOf(x.t)!, { decision: null, open: [b] }, b, { earlier: false, below: true })?.status as string | undefined })))
      // A Request of several boxes has one dot, its item's: there exactly while one of them has a key, or its decision waits.
      for (const bs of items) if (bs.length > 1 && !bs.some((y) => y.says === 'wait') && (!bs[0]!.x.read && !bs[0]!.x.his) !== bs.some((y) => !!y.b.ack || (y.b.kind === 'decision' && t.state === 'needs'))) wrong.set('Time: the dot of a Request says otherwise than its boxes', t)
      const time = items.flatMap((bs) => bs.map(({ x, b, says }) => ({ b: b as typeof b | null, says, open: true, dot: bs.length > 1 ? !!b.ack || (b.kind === 'decision' && !x.read && !x.his) : !x.read && !x.his })))
      for (const [where, boxes] of [['List', list], ['Time', time]] as const) {
        if (t.state === 'needs') {
          const [box, ...more] = where === 'List' ? [d.decision] : boxes.filter((x) => x.b?.kind === 'decision').map((x) => x.b)
          // His choice reads the words it stands under, and no message with a key of its own.
          const read = decisionPick(t as never, cardView(t as never, NONE, { reply: true }))?.entry
          if (read && box && ![...wordsOf({ ...box, more: [] }), (t as { ask?: string }).ask!].some((x) => standsIn(read.text, x) || standsIn(x, read.text))) wrong.set(`${where}: his choice reads what the decision does not say`, t)
          if (box && asking.includes(box.text!) && ![...decisionWords(t), (t as { ask?: string }).ask].includes(box.text!)) wrong.set(`${where}: a message he has to read is the decision's words, with no key`, t)
          if (!box || more.length) wrong.set(`${where}: a decision that stands is drawn in ${box ? 2 : 0} boxes`, t)
          else for (const x of decisionWords(t)) if (!wordsOf(box).some((y) => y.includes(x))) wrong.set(`${where}: the choices without the decision's words`, t)
          for (const { b } of boxes) if (b && b !== box && decisionWords(t).some((x) => x.length > 30 && b.text === x) && !askingOf(t).includes(b.text!)) wrong.set(`${where}: the decision's words in a box of their own (${b.kind})`, t)
        }
        // What was said on the way to the decision stands over it, each with its key (RequestCard.tsx MessagesOver); in Time it is an item of its own.
        const box = where === 'List' ? d.decision : boxes.find((x) => x.b?.kind === 'decision')?.b
        const over = (where === 'List' ? box?.more ?? [] : []).filter((m) => eachOf({ ...t, status5: status5Of(t as never, NOW) } as never, box!, m as never).acks.length).map((m) => m.text)
        for (const { b, says, open, dot } of boxes) {
          if (b?.kind === 'decision') continue
          // One he put aside keeps its Acknowledge and says Snoozed. A first post written with the decision waits with it: its key is the choices.
          const key = !!b?.ack
          if (says !== 'wait' && !(says === 'decide' && !key) && dot !== key) wrong.set(`${where}: ${b?.kind} says ${says}, dot ${dot}, key ${key}`, t)
          if (says !== 'wait' && key && !asking.some((x) => wordsOf(b).some((y) => y.includes(x)))) wrong.set(`${where}: a key on ${b?.kind} ${b?.key.slice(0, 5)}, whose words ask nothing`, t)
          if (key && !open) wrong.set(`${where}: a key out of view`, t)
          if (t.state === 'needs' && !key && !b?.messages.length && boxes.some((x) => x.b?.kind === 'decision' && [x.b.text, (t as { ask?: string }).ask].includes(b?.text))) wrong.set(`${where}: the decision's words again in ${b?.kind}`, t)
        }
        // The Acknowledge of one box reads nothing that stands in another.
        for (const { b } of boxes) {
          const press = b?.ack && pressedReplies(t as never, [b.ack, ...(b.also ?? [])]).replies
          const beyond = press && everyReply(t).filter((r) => press.some((x) => x.name === r.name && x.req === r.req) && asking.includes(r.text) && !wordsOf(b!).some((w) => w.includes(r.text)))
          if (beyond?.length) wrong.set(`${where}: the key of ${b!.kind} reads words it does not draw`, t)
        }
        // Each message stands in one place.
        for (const x of asking) if (repliesOf(t).filter((r) => r.text === x).length === 1 && [...over, ...boxes.filter((y) => y.b?.kind !== 'decision').flatMap((y) => wordsOf(y.b))].filter((w) => w === x).length > 1) wrong.set(`${where}: a message drawn twice`, t)
        const keys = boxes.flatMap((x) => (x.b?.ack ? [x.b.ack, ...(x.b.also ?? [])] : []))
        if (keys.length && t.state !== 'needs' && !asking.includes((t as { reply?: string }).reply ?? '') && leftOnPress({ ...t, status5: status5Of(t as never, NOW) } as never, keys, NOW).his) wrong.set(`${where}: every key pressed, and something still asks`, t)
        for (const x of asking) if (!over.some((w) => w.includes(x)) && !boxes.some((y) => y.b?.ack && y.open && wordsOf(y.b).some((w) => w.includes(x)))) wrong.set(`${where}: ${/^(A|Which) bed/.test(x) ? 'the first post' : 'a message'} asks him, with no key (${boxes.filter((y) => wordsOf(y.b).some((w) => w.includes(x))).map((y) => `${y.b?.kind} ${y.says}`).join() || 'drawn nowhere'})`, t)
      }
    }
    expect([...wrong.keys()]).toEqual([])
  })
})

describe('every message of a card has a status (2026-12-25)', () => {
  const at = (min: number) => new Date(Date.parse('2026-12-25T09:00:00.000Z') + min * 60_000).toISOString()
  const say = (name: string, min: number, text: string, more: object = {}) => ({ id: `rp-0b00000000${name.toLowerCase()}`, name, from: 'summary', kind: 'update', at: at(min), filedAt: at(min), text, ...more })
  const ask = (name: string, min: number, text: string, askId: string, more: object = {}) => say(name, min, text, { from: 'ask', kind: 'ask', ask: text, askId, options: ['Yes', 'No'], ...more })
  const card = (messages: object[], more: object = {}) => named({ id: 'th-0b0000000000', title: 'Shed roof', state: 'needs', askId: 'ask-new', createdAt: at(-90), updatedAt: at(0), messages, ...more })
  const his = (id: string, req: number, min: number, text: string, replies: object[]) => ({ id, at: at(min), text, via: 'chat', by: 'human', req, n: req, replies })
  const served = (t: object, ended?: Record<string, 'replied' | 'history'>) => ({ ...t, status5: { ...status5Of(t as never, Date.parse(at(1))), ...(ended ? { ended } : {}) } }) as never
  const OLD = 'Felt or tiles for the roof?', NEW = 'Tiles: red or grey?'
  const t = card([his('tm-0b0000000001', 1, -60, 'Mend the shed roof.', [ask('A1', -50, OLD, 'ask-old', { acted: { at: at(-20), how: 'legacy' } }), say('A2', -40, 'The ladder is up.', { acted: { at: at(-20), how: 'ack' } }), ask('A3', -10, NEW, 'ask-new')])])
  const box = { messages: [{ id: 'tm-0b0000000001' }] } as never
  it('a letter or Board choice still live and asked twice was put in new words; ended, or with other choices, it was replaced', () => {
    const choices = [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }], more = { options: undefined, choices }
    const twice = (item: object, last: object = more) => card([his('tm-0b0000000001', 1, -60, 'Mend the shed roof.', [ask('A1', -50, OLD, 'ask-old', { ...more, acted: { at: at(-20), how: 'legacy' } }), ask('A3', -10, NEW, 'ask-new', last)])], item)
    const word = (x: object) => { const each = eachOf(served(x, { 'rp-0b00000000a1': 'history' }), box, { text: OLD, at: at(-50) } as never); return eachWord(each.status!, each.ended) }
    const letter = { id: 'lt-1', task: 'bed-a', options: choices }
    expect(word(twice({ letter }))).toBe('Asked again in new words')
    expect(word(twice({ choice: { board: 'b1', id: 'c1', options: choices.map((c) => ({ value: c.id, label: c.label })) } }))).toBe('Asked again in new words')
    expect(word(twice({ letter: { ...letter, done: true } }))).toBe('Replaced by a newer question')
    expect(word(twice({ letter }, { options: undefined, choices: [{ id: 'r', label: 'Red' }] }))).toBe('Replaced by a newer question')
    expect(word(twice({}))).toBe('Replaced by a newer question')
  })

  it('a question another one replaced says so, and is done with', () => {
    expect(eachOf(served(t), box, { text: OLD, at: at(-50) } as never)).toMatchObject({ status: 'acknowledged', acks: [] })
    const each = eachOf(served(t, { 'rp-0b00000000a1': 'history' }), box, { text: OLD, at: at(-50) } as never)
    expect(eachWord(each.status!, each.ended)).toBe('Replaced by a newer question')
    const said = eachOf(served(t, { 'rp-0b00000000a1': 'replied' }), box, { text: OLD, at: at(-50) } as never)
    expect(eachWord(said.status!, said.ended)).toBe('Replied')
  })
  // With two questions on one card, an answer to one must not make the older message of the other say "No longer asked" while it still waits.
  it('a question put again under a later message of his says so on the older one, whatever else was asked between', () => {
    const twice = (more: object = {}, newId = 'ask-new') => card([
      his('tm-0b0000000001', 1, -60, 'Mend the shed roof.', [ask('A1', -50, NEW, 'ask-new', { acted: { at: at(-10), how: 'legacy' } })]),
      his('tm-0b0000000002', 2, -30, 'Is grey dearer?', [ask('B1', -10, NEW, newId, more)]),
    ])
    const word = (x: object) => { const each = eachOf(served(x, { 'rp-0b00000000a1': 'history' }), box, { text: NEW, at: at(-50) } as never); return eachWord(each.status!, each.ended) }
    expect(word(twice())).toBe('Asked again')
    expect(word(twice({ undecided: true, keptOpen: at(-5) }))).toBe('Asked again')
    expect(word(twice({}, 'ask-other')), 'another question, in the same words: the write that filed it ended this one').toBe('Replaced by a newer question')
  })
  it('the question that stands is asked by its own box, never as a message beside it', () => {
    expect(eachOf(served(t), box, { text: NEW, at: at(-10) } as never).status).toBeUndefined()
  })
})

describe('a question nobody answered, By conversation', () => {
  it('waits for its reply when the agent answered what he asked later in another Request', () => {
    const min = (n: number) => new Date(NOW - n * 60_000).toISOString()
    const answered = (n: number, ago: number, asks: string) => ({ id: `tm-0000000bed0${n}`, at: min(ago), text: asks, asks, via: 'chat', readsNothing: true, req: n, round: 'A', readAt: min(ago - 2), answer: { text: `Answer ${n}.`, at: min(ago - 1), part: true },
      replies: [{ id: `rp-0000000bed0${n}`, name: `A${n}`, at: min(ago - 1), filedAt: min(ago - 1), kind: 'answer', text: `Answer ${n}.`, from: 'answer', placed: true, acted: { how: 'ack', at: min(ago - 2) } }] })
    const words = 'It is two feet deep, with clay below.'
    const items = inTime({
      id: 'th-0000000bed01', title: 'Two beds', titled: true, state: 'answered', createdAt: min(90), updatedAt: min(5), reply: words, replyAt: min(5), messages: [
        answered(1, 80, 'Does the far bed get sun?'), answered(2, 60, 'Does the near bed drain?'),
        { id: 'tm-far', at: min(20), ownAnswer: true, text: 'how wide is it', via: 'follow-up', re: 'tm-0000000bed01', sameAs: 'tm-0000000bed01', readsNothing: true, req: 3, round: 'C', result_since: true }, // as the server marks one the agent wrote past (still-waits.ts)
        { id: 'tm-near', at: min(15), ownAnswer: true, text: 'how deep is it', via: 'follow-up', re: 'tm-0000000bed02', sameAs: 'tm-0000000bed02', readsNothing: true, req: 4, round: 'D', answer: { text: words, at: min(5), part: true },
          replies: [{ id: 'rp-0000000bed04', name: 'D1', at: min(5), filedAt: min(5), kind: 'answer', text: words, from: 'answer', placed: true }] },
      ],
    } as never)
    const far = items.find((c) => c.b?.messages.some((m) => m.id === 'tm-far'))!
    expect([far.b!.text, far.b!.waits, far.read]).toEqual([undefined, undefined, false])
  })
})
