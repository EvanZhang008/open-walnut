/**
 * The word, the key, the head and the group of a thread drawn as Requests come from one rule: what he has not acted on
 * (2026-12-24; made-up copies of the shapes QA found on his threads: unread news under a card that said WIP, a card in
 * the WIP group whose head said Needs you, handled words with a key). The page's own functions, no page.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, listedForHim, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { groupLabel, headOf, setDoneKindRead, setStatusReads, setWorkingByTaskRead, threadGroupWhy } from '../../src/core/org/thread-groups'
import { DECISION_KEY, status5Of } from '../../src/core/org/thread-status5'
import type { ReplyAct, ReplyKind } from '../../src/core/org/thread-requests'
import { setAckEveryCard } from '../../web/src/components/org/ack-every-card'
import { cardBoxStatus, cardHeadStatus, conversationsOf, greyBox, heldHeadStatus, onMessage, STATUS_LOOK } from '../../web/src/components/org/conversation-status'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { headOfBox, requestHeads } from '../../web/src/components/org/request-runs'
import { everyBoxAck } from '../../web/src/components/org/thread-card-ack'
import { itemsOfThread } from '../../web/src/components/org/thread-time-model'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import { messageRowsOf } from '../../web/src/components/org/thread-message-rows'

/** `working`: words that only tell how the work goes, as the server hands them out (`told`). */
type KeptKind = ReplyKind | 'working'

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const NOW = Date.parse(at(600))
const NONE = new Set<string>()

const switches = (on: boolean) => {
  setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setReadsNothingRead(() => on); setChoiceReadsRead(() => on)
  setHoldingAckRead(() => (on ? '2025-12-01T00:00:00.000Z' : undefined)); setAckEveryCard(() => on)
  setDoneKindRead(() => ({ counts: on, group: on })); setWorkingByTaskRead(() => on); setStatusReads(() => on)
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
  return { id: 'th-garden000001', title: 'Beds by the wall', state: 'working', tno: 1, createdAt: at(0), updatedAt: at(500), messages, ...(summary ? { reply: summary.text, replyAt: summary.at } : {}), ...extra }
}

/** The items of `raw` in the Time view by conversation. */
const inTime = (raw: ReturnType<typeof thread>) => itemsOfThread({ ...raw, status5: status5Of(raw as never, NOW) } as never, NONE, NOW, { decision: (x) => ({ stored: x, decides: false }), everyAck: true, once: true, status: true })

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
    boxes: lines.map((x) => ({ b: x.b, open: !x.earlier, says: x.says?.status, grey: greyBox(conv, boxes, x.b, x.earlier) })),
    unread: Object.entries((t as { status5: { messages: Record<string, string> } }).status5.messages).filter(([, s]) => s === 'read').map(([id]) => id),
    group: groupLabel(headOf(threadGroupWhy(t as never, listedForHim([t as never], NOW).length > 0, NOW).group)),
    head: STATUS_LOOK[cardHeadStatus(conv, boxes, { closed: false, cardKey: false })].word,
    lines: lines.map((x) => ({ text: x.b.text ?? '', request: x.request, word: word(onMessage(x.says)), key: !!x.b.ack, open: !x.earlier })),
  }
}

const WARM = 'The soil is warm enough by the wall.'
const DUG = 'Both beds are dug and the beans are in.'
const MAY = 'In May, after the last frost.'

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

  it('news on a thread handed on is Needs you in the List and the Tree, and an item with a key in the Time view', () => {
    const t = thread([his('beans', 1, 1, [answered, said('update', 9, WARM)], read(answered, 5))], { state: 'pending' })
    // The List and the Tree place a card by this one badge.
    const badge = threadBadge(t as never, listedForHim([t as never], NOW).length > 0, NOW)
    expect([headOf(badge.group), badge.label]).toEqual(['needs', 'Needs you'])
    expect(inTime(t).filter((x) => x.b?.text === WARM).map((x) => [x.read, !!x.b?.ack])).toEqual([[false, true]])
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

  it('the page says WIP from the press that greys the card, and Needs you while another answer is unread', () => {
    const left = (messages: Parameters<typeof thread>[0]) => leftOnPress(thread(messages, asked) as never, [{ id: DECISION_KEY }], NOW).status
    expect(left([his('beans', 1, 1, [ask()])])).toBe('wip')
    // Before the server has answered the thread itself still asks; then it says WIP too.
    expect([heldHeadStatus('decide', 'decide', 'wip'), heldHeadStatus('decide', 'wip', 'wip')]).toEqual(['wip', 'wip'])
    expect(left([his('beans', 1, 1, [ask(), said('update', 10, WARM)])])).toBe('read')
  })

  it('news he has not read beside the decision stays his: at the press, once the server answered and after a reload, in view with its key, till he acts on it', () => {
    const news = said('update', 10, WARM)
    const before = thread([his('beans', 1, 1, [ask(), news])], asked)
    // At the press: something on the card is still his, so the choice greys the decision alone (ack-stay.ts elseWaits asks this).
    expect(leftOnPress(before as never, [{ id: DECISION_KEY }], NOW)).toEqual({ status: 'read', his: true })
    for (const stored of [asked, { state: 'working' }]) {
      const d = drawn(thread([his('beans', 1, 1, [ask(['choice', 12]), news])], stored))
      expect([d.group, d.head]).toEqual(['Needs you', 'Needs you'])
      expect(d.lines.filter((x) => x.text === WARM)).toMatchObject([{ word: 'Needs you', key: true, open: true }])
      expect(d.boxes.filter((x) => x.b.text === WARM).map((x) => x.grey)).toEqual([false])
    }
    const read = { ...news, acted: { how: 'ack' as const, at: at(13) } }
    expect(drawn(thread([his('beans', 1, 1, [ask(['choice', 12]), read])], { state: 'working' }))).toMatchObject({ group: 'WIP', head: 'WIP' })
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
        })
        return chance() < 0.2 ? { ...r, placed: undefined as never } : r
      })
      // An older build kept the answer on the message too, with a read mark of its own.
      const old = replies.filter((r) => r.from === 'answer').pop()
      const marks = old && chance() < 0.8 ? { answer: { text: old.text, at: old.at, part: true, ...(old.told ? { interim: true } : {}), ...(chance() < 0.5 ? { readAt: at(min + 1) } : {}) } } : {}
      return his(`q${j}`, req, asked, replies, marks)
    })
    const state = pick(['working', 'answered', 'pending'])
    return thread(messages, { state,
      ...(state === 'pending' && chance() < 0.5 ? { ackedAt: at(min + 2), reactedAt: at(min + 2), ackedResult: true } : {}),
      ...(chance() < 0.05 ? { snoozed: { until: at(900), at: at(min + 2) } } : {}) })
  }

  it('its head says the word of its group, and each reply he has not acted on is in a box in view that says Needs you, with a key', () => {
    const wrong = new Map<string, unknown>()
    for (let i = 0; i < 2000; i++) {
      const t = anyThread()
      const d = drawn(t)
      if (d.head !== d.group) wrong.set(`${d.head} in ${d.group}`, t)
      // One he put aside keeps its Acknowledge and says Snoozed.
      for (const x of d.boxes) if (x.says !== 'wait' && (x.says === 'read') !== !!(x.b.ack || x.b.readBy)) wrong.set(`says ${x.says}, key ${!!x.b.ack}`, t)
      // The Time view asks for nothing the card does not.
      if (!d.unread.length && t.state !== 'needs') for (const x of inTime(t)) if (x.b?.ack && !d.boxes.some((y) => y.says === 'wait')) wrong.set('an item of the Time view with a key, and nothing unread', t)
      // Its dot, its key and the word at its foot are one: unread exactly while it asks for a press.
      for (const x of inTime(t)) {
        const says = cardBoxStatus(conversationsOf(x.t)!, { decision: null, open: [x.b!] }, x.b!, { earlier: false, below: true })?.status
        const key = !!(x.b?.ack || x.b?.readBy)
        if (says !== 'wait' && (!x.read && !x.his) !== key) wrong.set(`an item of the Time view, ${x.b?.kind} that says ${says}: dot ${!x.read && !x.his}, key ${key}`, t)
      }
      for (const m of t.messages) for (const r of m.replies) {
        if (!d.unread.includes(r.id)) continue
        const at = d.boxes.filter((x) => [x.b.text, ...(x.b.more ?? []).map((y) => y.text)].some((y) => y?.includes(r.text)))
        if (!inTime(t).some((x) => !x.read && (x.b?.ack || x.b?.readBy) && [x.b.text, ...(x.b.more ?? []).map((y) => y.text)].some((y) => y?.includes(r.text)))) wrong.set(`an unread ${r.kind} no item of the Time view asks him to read`, t)
        if (!at.some((x) => x.says === 'read' && x.open && !x.grey)) wrong.set(`an unread ${r.kind} no box asks him to read: ${at.map((x) => `${x.says}${x.grey ? ' grey' : ''}`).join()}`, t)
      }
    }
    expect([...wrong.keys()]).toEqual([])
  })
})
