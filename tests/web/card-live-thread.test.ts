/**
 * The live reply is one typed row of the card's own row models (threads_card_stream;
 * web/src/components/org/card-live-thread.ts; 2026-12-10 review of the whole change, B1, M2 and M3):
 *  - the rows are the stored card's rows once the store files the answer, in the same places, the
 *    answer a row marked `live` with no text of its own (StreamWords draws the stream's words);
 *  - nothing the models hand out holds the build words (B1: a marker reached the decision box, the
 *    held ask, the open conversation and the task chips);
 *  - the stored thread itself is untouched: every other reader of the card reads it as stored;
 *  - which of his messages it answers is the store's own rule (reply-part.ts turnMessages).
 * The rows of the live card are compared with the rows of the stored one. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { partWords, REPLY_PART_MAX } from '../../src/core/org/reply-part'
import { cardDrawn, boxesAckAll } from '../../web/src/components/org/thread-card-ack'
import { liveBoxes, liveHeadOf, liveRow, liveRows, liveRowsThread, liveWordsOf } from '../../web/src/components/org/card-live-thread'
import { fileMessage } from '../../src/core/org/threads-model'
import { openCardLatest } from '../../web/src/components/org/thread-reply-card-model'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { earlierNoteOf } from '../../src/core/org/thread-reply-view'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { NO_ACTION_TAG } from '../../src/lib/turn-end-marker'
import { requestPageBoxes, requestSwitches } from '../helpers/request-page.js'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & { state: string; closed?: unknown; replyIs?: string; latest?: string; latest_at?: string; replyAt?: string; reply?: string }
const LIVE_AT = at(0)
const msg = (id: string, minAgo: number, text: string, answer?: { text: string; minAgo: number; interim?: boolean }, extra: Partial<M> = {}): M => ({
  id, at: at(minAgo), text, readsNothing: true,
  ...(answer ? { answer: { text: answer.text, at: at(answer.minAgo), part: true, ...(answer.interim ? { interim: true } : {}) } } : {}),
  ...extra,
} as M)
const GATES = { replyCard: true, asked: false, held: false, known: false }
/** The build words of the rows thread (card-live-thread.ts FILL): never in a row handed out. */
const FILL = '\u2063'

/** What the card without boxes draws of a thread: its rows (entries and holding rows), each marked live or not. */
function rows(t: T, live = false) {
  const r = live ? liveRowsThread(t as never, { at: LIVE_AT }) : null
  const card = cardView((r?.t ?? t) as never, new Set(), { reply: true })
  const d = cardDrawn(card, GATES)
  const entries = liveRows(d.entries)
  const holding = liveRows(d.holding)
  const desc = card.summary.whole ? liveRow(card.summary) : null
  return {
    entries: entries.map((e) => [e.kind, e.exchange?.messages.map((m) => m.id) ?? [], !!e.live]),
    holding: holding.map((h) => [h.messages.map((m) => m.id), !!h.live]),
    desc: desc ? !!(desc as { live?: true }).live : null,
    out: JSON.stringify([entries, holding, desc]),
  }
}
const boxes = (t: T, live = false) => {
  const x = (live ? liveRowsThread(t as never, { at: LIVE_AT }).t : t) as never
  return liveBoxes(boxesOfCard(x, cardView(x, new Set(), { reply: true }), new Set(), false, NOW))
}
const SHORT = 'All twelve posts are in, set in gravel.'
/** The thread as the store holds it after the turn (threads-model.ts updateThread with the card line's part). */
const filed = (t: T, ids: string[]): T => {
  const answer = { text: SHORT, at: LIVE_AT, part: true }
  const next = { ...t, state: 'answered', messages: t.messages.map((m) => (ids.includes(m.id) ? { ...m, answer } : m)) } as T
  if (!ids.length) Object.assign(next, { reply: SHORT, replyIs: 'reply', replyAt: LIVE_AT })
  return next
}
/** The stored card's rows with its answer row taken as the live one (the hand-over's same rows). */
const asLive = (r: ReturnType<typeof rows>, key: number) => r.entries.map((e, i) => (i === key ? [e[0], e[1], true] : e))

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

describe('the live answer is a typed row where the stored one will be', () => {
  it('his question on holding words, then the answer: the holding row becomes the entry, as the store makes it', () => {
    const t: T = { id: 'th-0a1b2c3d4e01', title: 'Posts', state: 'working', messages: [msg('tm-0000000000m1', 10, 'Are the posts in?', { text: 'Asking the yard now.', minAgo: 9, interim: true })] } as never
    const l = rows(t, true)
    expect(l.entries).toEqual(asLive(rows(filed(t, ['tm-0000000000m1'])), 0))
    expect(l.holding).toEqual([])
  })

  it('a node\'s own update with no message waiting is the description (the slot the store most often gives it)', () => {
    const t: T = { id: 'th-0a1b2c3d4e02', title: 'Posts', state: 'answered', messages: [msg('tm-0000000000m2', 30, 'Is the gate primed?', { text: 'Yes.', minAgo: 29 }, { readAt: at(28) })] } as never
    const l = rows(t, true)
    const s = rows(filed(t, []))
    expect(l.entries.map((e) => e.slice(0, 2))).toEqual(s.entries.map((e) => e.slice(0, 2)))
    expect(l.entries.filter((e) => e[0] === 'description').every((e) => e[2])).toBe(true)
  })

  it('two messages of his with no answer: filed under his newest, as the store files a turn whose start a page cannot know (M2)', () => {
    const t: T = { id: 'th-0a1b2c3d4e03', title: 'Posts', state: 'working', messages: [msg('tm-0000000000m3', 6, 'Check the north posts'), msg('tm-0000000000m4', 5, 'also the gate')] } as never
    const l = rows(t, true)
    const s = rows(filed(t, ['tm-0000000000m4']))
    expect(l.entries.map((e) => e.slice(0, 2))).toEqual(s.entries.map((e) => e.slice(0, 2)))
    expect(l.entries.filter((e) => e[2]).length).toBe(1)
  })

  it('a box that already carries the card\'s only Acknowledge: the answer written into it brings no second one, and it is the live box', () => {
    const t: T = { id: 'th-0a1b2c3d4e06', title: 'Posts', state: 'working', messages: [msg('tm-0000000000m7', 10, 'Are the posts in?', { text: 'Asking the yard now.', minAgo: 9, interim: true })] } as never
    const l = boxes(t, true)
    expect(boxesAckAll(t, l)).toBeNull()
    expect(boxesAckAll(t, boxes(filed(t, ['tm-0000000000m7'])))).toBeNull()
    expect(l.open.map((b) => [b.key, !!b.live, b.text])).toEqual([['tm-0000000000m7', true, '']])
  })

  it('its time is never before what the thread holds, so its row is the newest whatever the page\'s clock', () => {
    const t: T = { id: 'th-0a1b2c3d4e07', title: 'Posts', state: 'answered', messages: [msg('tm-0000000000m8', 30, 'Gates?', { text: 'Two gates.', minAgo: 29 }), msg('tm-0000000000m9', 2, 'Posts?')] } as never
    // A page whose clock is an hour behind the server's.
    const behind = liveRowsThread(t as never, { at: at(60) }).t
    const box = liveBoxes(boxesOfCard(behind as never, cardView(behind as never, new Set(), { reply: true }), new Set(), false, NOW)).open
    expect(box.map((b) => [b.key, !!b.live])).toEqual([['tm-0000000000m8', false], ['tm-0000000000m9', true]])
  })
})

describe('nothing but the live row carries the live answer (B1)', () => {
  const CASES: Array<[string, T]> = [
    ['a question waiting', { id: 'th-0a1b2c3d4e11', title: 'Beds', state: 'working', messages: [msg('tm-0000000000p1', 6, 'How deep?')] } as never],
    ['holding words', { id: 'th-0a1b2c3d4e12', title: 'Beds', state: 'working', messages: [msg('tm-0000000000p2', 6, 'How deep?', { text: 'Measuring.', minAgo: 5, interim: true })] } as never],
    ['an update over a description', { id: 'th-0a1b2c3d4e13', title: 'Beds', state: 'needs', reply: 'Forty or sixty?', replyIs: 'reply', replyAt: at(20), messages: [] } as never],
    ['an update on a new thread', { id: 'th-0a1b2c3d4e14', title: 'Beds', state: 'working', messages: [] } as never],
  ]
  for (const [name, t] of CASES) {
    it(`${name}: the rows and boxes hold no build words, one row is live, and the stored thread is untouched`, () => {
      const before = JSON.stringify(t)
      const r = rows(t, true)
      const b = boxes(t, true)
      expect(r.out.includes(FILL), 'rows').toBe(false)
      expect(JSON.stringify(b).includes(FILL), 'boxes').toBe(false)
      // The body draws its entries, else its description (thread-reply-body.tsx): one of them is the live one.
      const drawn = r.entries.length + r.holding.length > 0 ? r.entries.filter((e) => e[2]).length + r.holding.filter((h) => h[1]).length : r.desc ? 1 : 0
      expect(drawn).toBe(1)
      expect([b.decision, ...b.open, ...b.earlier].filter((x) => x?.live).length).toBe(1)
      expect(JSON.stringify(t)).toBe(before)
    })
  }
})

describe('the words drawn are the words the store writes from the part (reply-part.ts partWords)', () => {
  it('Walnut\'s own lines out, capped at the part\'s cap', () => {
    expect(liveWordsOf(`${SHORT}\n${NO_ACTION_TAG}`)).toBe(SHORT)
    const long = 'x'.repeat(REPLY_PART_MAX + 50)
    expect(liveWordsOf(long)).toBe(partWords({ part: long, state: 'answered' }, true, REPLY_PART_MAX).progress)
    expect(liveWordsOf(long).length).toBeLessThanOrEqual(REPLY_PART_MAX)
  })
})

describe('an answer he has not read stays a message of its own while the next one is written (2026-12-26: it became an earlier note under the new words)', () => {
  beforeAll(() => requestSwitches(true))
  afterAll(() => requestSwitches(false))
  const RESULT = 'The soil test came back: pH 6.4, enough nitrogen, low on potassium.'
  const FIRST = 'I sent the soil to the lab.'
  const stored = (id: string, name: string, minAgo: number, text: string, from: string) => ({ id: `rp-${id}`, name, kind: from === 'answer' ? 'answer' : 'update', text, at: at(minAgo), filedAt: at(minAgo), from, placed: true })
  /** His question, its answer, and the node's news since: what the summary says. */
  const soil = (minAgo: number) => ({ id: 'th-0a1b2c3d4e21', title: 'Soil', state: 'answered', createdAt: at(60), updatedAt: at(minAgo), reply: RESULT, replyAt: at(minAgo), messages: [
    { ...msg('tm-0a1b2c3d4e31', 50, 'How is the soil?', { text: FIRST, minAgo: 45 }), via: 'chat', by: 'human', req: 1, round: 'A', replies: [stored('0a1b2c3d4e41', 'A1', 45, FIRST, 'answer'), stored('0a1b2c3d4e42', 'A2', minAgo, RESULT, 'summary')] },
  ] })
  const said = (t: object) => { const { boxes } = requestPageBoxes(t as never); return [...boxes.open, ...boxes.earlier].flatMap((b) => [b, ...(b.more ?? [])].map((x) => x.text ?? '')) }
  it.each([20, 1])('written %i minutes ago: once on the card, with the words being written beside it, and no note', (minAgo) => {
    const t = soil(minAgo), live = liveRowsThread(t as never, { at: LIVE_AT }).t
    expect(said(t).filter((x) => x.includes('pH 6.4'))).toHaveLength(1)
    const now = said(live)
    expect(now.filter((x) => x.includes('pH 6.4'))).toEqual([RESULT])
    expect(now.filter((x) => x.includes(FILL)), 'the words being written').toHaveLength(1)
    expect(earlierNoteOf(live as never)).toBeUndefined()
    expect(cardView(live as never, new Set(), { reply: true }).summary.earlier).toBeUndefined()
  })
})

describe('the head while a reply is written is the live state\'s, whichever feed came first (2026-12-11, card-stream-onscreen.spec.ts)', () => {
  // As the card draws its head (OrgThreads.tsx): its latest line, its state (data-state) and its word.
  const head = (t: T, live: object | null) => {
    const h = liveHeadOf(t as never, live) as unknown as T
    const card = cardView(t as never, new Set(), { reply: true })
    return `${openCardLatest(h, card.summary.whole ? card.summary : null)?.text ?? '-'}|${h.state}|${threadBadge(h as never, true, NOW).label}`
  }
  const LIVE = { writing: true, at: LIVE_AT }
  // His card after an answer of the node's, its own latest line.
  const answered: T = { id: 'th-0a1b2c3d4e31', title: 'Lettuce bed', state: 'answered', createdAt: at(40), updatedAt: at(30), latest: 'Bed dug', latest_at: at(30),
    messages: [msg('tm-0000000000q1', 40, 'Is the bed dug?', { text: 'The lettuce bed was dug last week.', minAgo: 30 })] } as never
  // The same card with his follow-up filed by the store's own rule (the node's move).
  const followed = fileMessage({ version: 1, threads: [answered] } as never, { text: 'Plant the rows?', via: 'follow-up', threadId: answered.id, at: at(1) } as never).thread as unknown as T

  it('the row without his follow-up and the row with it draw one head while the words are written', () => {
    expect(followed.state).toBe('working')
    expect(head(answered, LIVE)).toBe(head(followed, LIVE))
    expect(head(answered, LIVE)).toBe(head({ ...followed, latest: undefined, latest_at: undefined } as T, LIVE))
    expect(head(answered, LIVE).split('|').slice(0, 2)).toEqual(['-', 'working'])
  })
  it('with nothing written, each row draws its own head, as stored', () => {
    expect(head(answered, null).split('|').slice(0, 2)).toEqual(['Bed dug', 'answered'])
    expect(liveHeadOf(answered as never, null)).toBe(answered)
  })
})

describe('the live card keeps the holding words\' fill while it streams, whatever other threads hold (QA r28, review r1 M2 and M3)', () => {
  // Home: q1 held by holding words, q2 answered in full since. Which threads the turn's lines name is known only at the turn's
  // end, so the store's stray rule (reply-part.ts heldFills) is never read here: the words draw under q1 from the first delta
  // to the end, and in the one shape the store files them elsewhere they move once, at the swap to the stored card.
  const home = { id: 'th-0a1b2c3d4e31', title: 'Bean poles', state: 'working', messages: [
    msg('tm-0000000000r1', 12, 'How tall should the poles be?', { text: 'Checking the seed packet.', minAgo: 11, interim: true }),
    msg('tm-0000000000r2', 9, 'And how far apart?', { text: 'About thirty centimetres apart along the row, two rows.', minAgo: 8 }),
  ] } as unknown as T
  it('streaming and at the end, the words go under q1', () => {
    for (const ends of [false, true]) {
      const r = liveRowsThread(home as never, { at: LIVE_AT, ends }).t as unknown as T
      expect(r.messages.map((m) => m.answer?.text === FILL), `ends=${ends}`).toEqual([true, false])
    }
  })
  it('no web file reads the store\'s stray rule (heldFills)', () => {
    const files: string[] = []
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p) } }
    walk(join(__dirname, '../../web/src'))
    const hits = files.filter((f) => /\bheldFills\b/.test(readFileSync(f, 'utf8')))
    expect(hits).toEqual([])
  })
})
