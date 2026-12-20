/**
 * A reply the store marks replaced is drawn once, as the Earlier of the reply that replaced it, on
 * the card that draws his messages and their answers (thread-view.ts cardView, the reply as the card;
 * thread-answer-replaced.ts). And a result said again in a later turn that answered no message of his there is
 * filed as the node's newest word on that answer, not as a second card under his newest request
 * (thread-requests-replies.ts restatedAnswer).
 *
 * QA 2026-12-10, a real session with threads_reply_said on: (1) after replaces="#2" the store kept
 * A1 under A2, but the card drew A1's box beside A2's; (2) the corrected result re-sent in a later
 * turn was filed under his newest request, and the card drew it beside the corrected answer once his
 * joined message there was checked. The shapes are rebuilt here with invented garden data, through
 * the store's layer in the order a turn's end writes (the line's state and description, then the
 * part under his message).
 *
 * With threads_reply_said off the card reads no `replaces` at all (a slot rewrite files one with the
 * switch off too); on, what is replaced is the reply each slot was filed as, so a slot rewritten
 * A, B, A and one answer filed for two messages with only the later rewritten keep the slot's answer
 * current (review r1, B1). The shapes live in tests/helpers/said-replaced-shapes.ts.
 *
 * The guard at the end runs every scenario of this file: the node's newest word and every slot a
 * current reply holds are drawn, and a reply corrected since is never a current box or card.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OrgThread, ThreadsFile } from '../../src/core/org/threads-model'
import { requestsOf, type ThreadReply, type ThreadRequestView } from '../../src/core/org/thread-requests'
import { cardView, exchangesOf, setAnswerReplacedRead, setReadsNothingRead, type ViewThread } from '../../src/core/org/thread-view'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { AGAIN, BARK, FIRST, FIXED, LEAVES, MULCH, NOW, ask, at, corrected, file, get, put, revert, said, saidAgain, turn, twoForOne, twoForOneTwice, withoutReplaces, write } from '../helpers/said-replaced-shapes'

/** threads_reply_said in force, as the server's reader hands it in (reply-said-switch.ts). */
let saidOn = true
beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setAnswerReplacedRead(() => saidOn) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setAnswerReplacedRead(() => false) })

const shape = (f: ThreadsFile) => requestsOf(get(f) as never).map((r) => ({ no: r.no, replies: r.replies.map((x) => `${x.name}${x.replaces ? `>${x.replaces}` : ''}`) }))
/** The old card's open boxes with the node's words: the words each draws (his messages still waiting are no answer). */
const boxes = (f: ThreadsFile) => {
  const t = get(f) as unknown as ViewThread & { id: string; state: string }
  return boxesOfCard(t as never, cardView(t, new Set(), { reply: true }), new Set(), false, NOW).open.flatMap((b) => (b.text ? [b.text] : []))
}
/**
 * The replies of a request that stand as its node's current word: every reply but holding words and a
 * decision, an answer that replaces one taking its place (the one replaced folded under it), kept while
 * it or one it replaced is unread.
 */
function currentReplies(r: ThreadRequestView): ThreadReply[] {
  const shown: Array<{ reply: ThreadReply; earlier: ThreadReply[] }> = []
  for (const x of r.replies) {
    if (x.kind === 'working' || x.kind === 'ask') continue
    const i = x.kind === 'answer' && x.replaces ? shown.findIndex((c) => c.reply.name === x.replaces || c.earlier.some((y) => y.name === x.replaces)) : -1
    const old = i >= 0 ? shown.splice(i, 1)[0]! : null
    shown.push({ reply: x, earlier: old ? [...old.earlier, old.reply] : [] })
  }
  return shown.filter((c) => [c.reply, ...c.earlier].some((y) => !y.acted)).map((c) => c.reply)
}

describe('defect 1: a replaced answer beside the one that replaced it', () => {
  it('the store keeps A1 under A2; the card draws only the corrected answer (before the fix: A1 and A2, two boxes)', () => {
    const f = corrected()
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1', 'A2>A1'] }, { no: 2, replies: [] }])
    expect(boxes(f)).toEqual([FIXED])
  })

  it('a request with no correction keeps every answer current: two answers that both stand are two boxes', () => {
    let f = write(file([]), ask('tm-e00031', 0, 'How often should I water the tomatoes?'), 0)
    f = turn(f, FIRST, 5, said(), 'tm-e00031')
    f = write(f, ask('tm-e00032', 13, 'And the peppers?'), 13)
    f = turn(f, 'Peppers like it a little drier: every 3 to 4 days.', 18, said(), 'tm-e00032')
    expect(boxes(f)).toHaveLength(2)
  })
})

describe('defect 2: the corrected result said again in a later turn', () => {
  it('filed as the newest word on #1, replacing A2; his newest request #3 gets no reply; one box (before the fix: C1 under #3, two boxes)', () => {
    const f = saidAgain()
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1', 'A2>A1', 'A3>A2'] }, { no: 2, replies: [] }, { no: 3, replies: [] }])
    expect(boxes(f)).toEqual([AGAIN])
  })

  it('a turn that answered a message of his there files by today\'s rule: under his newest request', () => {
    expect(shape(saidAgain(said())).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })

  it('words with other numbers are news, filed by today\'s rule', () => {
    const news = 'The barrel holds 600 litres; 10 plants need about 20 litres a day.'
    expect(shape(saidAgain(said({ answeredNone: true }), news)).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })

  it('words with no number at all are never read as the same result', () => {
    const f = write(file([]), ask('tm-e00031', 0, 'Should I mulch the tomatoes?'), 0)
    const a = turn(f, 'Yes, mulch them with straw once the soil is warm.', 5, said(), 'tm-e00031')
    const b = write(a, ask('tm-e00032', 13, 'And the beans?'), 13)
    expect(shape(turn(b, 'Yes: straw mulch on the tomatoes, once the soil is warm.', 30, said({ answeredNone: true }))).at(-1)).toEqual({ no: 2, replies: ['B1'] })
  })

  it('an answer he acted on is not folded: the restatement is a reply of its own', () => {
    const acted = (f: ThreadsFile) => put(f, { ...get(f), messages: get(f).messages.map((m) => ({ ...m, replies: (m as { replies?: Array<Record<string, unknown>> }).replies?.map((r) => ({ ...r, acted: { how: 'ack', at: at(30) } })) })) } as OrgThread)
    let f = write(corrected(), acted, 30)
    f = write(f, ask('tm-e00033', 40, 'Ask the neighbour about the barrel first.'), 40)
    expect(shape(turn(f, AGAIN, 60, said({ answeredNone: true }))).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })

  it('an answer he read on the card (his read mark, no act on its reply) is not folded either (review r1, M1)', () => {
    const read = (f: ThreadsFile) => put(f, { ...get(f), messages: get(f).messages.map((m) => (m.id === 'tm-e00032' ? { ...m, readAt: at(30) } : m)) } as OrgThread)
    let f = write(corrected(), read, 30)
    expect(exchangesOf(get(f) as never).find((x) => x.answer?.text === FIXED)?.known).toBe(true)
    f = write(f, ask('tm-e00033', 40, 'Ask the neighbour about the barrel first.'), 40)
    expect(shape(turn(f, AGAIN, 60, said({ answeredNone: true }))).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })

  it('the same numbers with other words are news: "Found 2 leaks" then "Fixed 2 leaks" files a new reply (review r1, M2)', () => {
    let f = write(file([]), ask('tm-e00061', 0, 'Can you check the garden hose?'), 0)
    f = turn(f, 'Found 2 leaks', 5, said(), 'tm-e00061')
    f = write(f, ask('tm-e00062', 13, 'And the rain barrel?'), 13)
    expect(shape(turn(f, 'Fixed 2 leaks', 30, said({ answeredNone: true })))).toEqual([{ no: 1, replies: ['A1'] }, { no: 2, replies: ['B1'] }])
  })

  it('a line with a place named keeps its place', () => {
    expect(shape(saidAgain(said({ answeredNone: true, reqs: [3] }))).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })
})

describe('the switch off reads `replaces` nowhere on the card; on, the reply each slot was filed as decides (review r1, B1)', () => {
  // The records they carry hold their `replaces` as stored: left out of the compare, every field drawn from them kept.
  const views = (t: OrgThread) => JSON.stringify({ ex: exchangesOf(t as never), card: cardView(t as never, new Set(), { reply: true }) }, (k, v) => (k === 'replaces' ? undefined : v))
  const off = <X>(fn: () => X): X => { saidOn = false; try { return fn() } finally { saidOn = true } }
  const shapes: Record<string, () => ThreadsFile> = { corrected, saidAgain: () => saidAgain(), revert, twoForOne, twoForOneTwice }

  for (const [name, build] of Object.entries(shapes)) {
    it(`${name}: switch off, exchangesOf and the card are byte-identical to the thread with no \`replaces\``, () => {
      const t = get(build())
      expect(JSON.stringify(t)).toContain('"replaces"')
      off(() => expect(views(t)).toBe(views(withoutReplaces(t))))
    })
  }

  it('revert A, B, A: the store keeps A2 replacing A1 and files nothing for the way back; the slot\'s answer A is current, switch on or off', () => {
    const f = revert()
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1', 'A2>A1'] }])
    expect(get(f).messages[0]!.answer?.text).toBe(MULCH)
    for (const on of [true, false]) {
      saidOn = on
      try {
        expect(exchangesOf(get(f) as never).map((x) => ({ words: x.answer?.text, known: x.known }))).toEqual([{ words: MULCH, known: false }])
        expect(boxes(f)).toEqual([MULCH])
      } finally { saidOn = true }
    }
  })

  it('one answer filed for two messages, only the later rewritten: the earlier message keeps its answer, unread, switch on or off', () => {
    const f = twoForOne()
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1'] }, { no: 2, replies: ['B1>A1', 'B2>B1'] }])
    expect((get(f).messages[1] as { replies?: Array<{ for?: number[] }> }).replies?.[0]?.for).toEqual([1])
    for (const on of [true, false]) {
      saidOn = on
      try {
        expect(exchangesOf(get(f) as never).map((x) => ({ words: x.answer?.text, known: x.known }))).toEqual([{ words: MULCH, known: false }, { words: BARK, known: false }])
        expect(boxes(f)).toEqual([MULCH, BARK])
      } finally { saidOn = true }
    }
  })

  it('the later slot rewritten twice: the earlier message still keeps its answer, unread, switch on or off (review r2, M1-r2)', () => {
    const f = twoForOneTwice()
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1'] }, { no: 2, replies: ['B1>A1', 'B2>B1', 'B3>B2'] }])
    for (const on of [true, false]) {
      saidOn = on
      try {
        expect(exchangesOf(get(f) as never).map((x) => ({ words: x.answer?.text, known: x.known }))).toEqual([{ words: MULCH, known: false }, { words: LEAVES, known: false }])
        expect(boxes(f)).toEqual([MULCH, LEAVES])
      } finally { saidOn = true }
    }
  })
})

/** A box draws these words: whole, or cut to a head (a capped or prefixed box still counts). */
const shows = (box: string, words: string): boolean => {
  const b = box.replace(/\s+/g, ' ').replace(/\u2026$/, '').trim(); const w = words.replace(/\s+/g, ' ').trim()
  return b.includes(w) || (b.length >= 20 && w.includes(b))
}

describe('guard: the node\'s current word is always drawn, and a reply corrected since is never drawn beside it', () => {
  const scenarios: Record<string, () => ThreadsFile> = {
    corrected,
    saidAgain: () => saidAgain(),
    'corrected twice': () => turn(corrected(), 'Corrected again: every day in summer, at dawn; every 2 to 3 days otherwise.', 300, said({ replaces: { req: 1 } })),
    revert,
    twoForOne,
    twoForOneTwice,
  }
  for (const [name, build] of Object.entries(scenarios)) {
    it(name, () => {
      const f = build()
      const t = get(f)
      const reqs = requestsOf(t as never)
      const all = reqs.flatMap((r) => r.replies)
      const drawn = boxes(f)
      const isDrawn = (words: string) => drawn.some((b) => shows(b, words))
      const current = reqs.flatMap(currentReplies)
      const slots = t.messages.flatMap((m) => (m.answer?.text ? [m.answer] : []))
      // The newest word the node said on the thread (a slot, or a current reply) is drawn.
      const newest = [...slots.map((a) => ({ at: a.at, text: a.text })), ...current.map((r) => ({ at: r.at, text: r.text }))].sort((a, b) => b.at.localeCompare(a.at))[0]!
      expect(isDrawn(newest.text), `newest: ${newest.text}`).toBe(true)
      // Every slot whose words a current reply holds is drawn.
      for (const a of slots) if (current.some((r) => r.text.includes(a.text))) expect(isDrawn(a.text), `current slot: ${a.text}`).toBe(true)
      // A reply corrected in the one request it answers, whose words no slot wrote after the correction
      // holds, is never drawn: only under the newer reply's Earlier.
      const replaced = all.filter((x) => !x.for?.length && all.some((y) => y.replaces === x.name))
      if (!name.startsWith('twoForOne')) expect(replaced.length).toBeGreaterThan(0)
      for (const x of replaced) {
        const by = all.find((y) => y.replaces === x.name)!
        if (slots.some((a) => a.at > by.at && x.text.includes(a.text))) continue
        expect(isDrawn(x.text), `replaced: ${x.name}`).toBe(false)
      }
    })
  }
})
