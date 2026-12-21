/**
 * The live card's picture is a function of what the page holds, whatever order its feeds arrive in
 * (threads_card_stream; web/src/components/org/card-live-thread.ts; 2026-12-11). The page draws a
 * card being written from three feeds: the session's live words (L), the thread store's row with his
 * message (R) and the queue's row (Q). Every arrival order of the three is enumerated; after each
 * prefix the card draws either the picture before the turn (no words of the turn) or the final
 * picture (all three held): the words in the same row, the same head above them. Never a third.
 * The read that brings R starts before the words began (it was on its way) or after them: the card
 * draws the words only once it holds a read begun after them, or one holding a filed message of his
 * they are filed under (card-live-hold.ts liveHeld).
 * Both layouts: his follow-ups as boxes (thread-card-boxes-model.ts) and as entries (thread-card-ack.ts
 * cardDrawn). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { cardView, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { cardDrawn } from '../../web/src/components/org/thread-card-ack'
import { isLive, liveBoxes, liveHeadOf, liveRow, liveRows, liveRowsThread } from '../../web/src/components/org/card-live-thread'
import { liveHeld, type HeldRead } from '../../web/src/components/org/card-live-hold'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { openCardLatest } from '../../web/src/components/org/thread-reply-card-model'
import { fileMessage } from '../../src/core/org/threads-model'

const NOW = Date.parse('2026-12-11T09:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const SID = 'sess-orders-1'
type T = ViewThread<ViewMessage> & { state: string; latest?: string; latest_at?: string; queued?: Record<string, string[]> }
const GATES = { replyCard: true, asked: false, held: false, known: false }
/** The words came to the page at page-clock 4_000 (page-clock.ts); `at` is the same moment on the server clock estimate. */
const LIVE = { writing: true, at: at(4), seen: 4_000 }
/** When a read left the page (page clock): before the live words came (the thread's own first read, or one on its way when they came), or after them. */
const READ_BEFORE = 3_000
const READ_AFTER = 4_500

type Feed = 'L' | 'R' | 'Q'
/** Every order of the feeds. */
function orders<X>(xs: readonly X[]): X[][] {
  if (xs.length <= 1) return [[...xs]]
  return xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

/** What the card draws of thread `t` with the live words or not: where the words are, in both layouts, and the head above them. */
function picture(t: T, live: typeof LIVE | null, read: HeldRead): string {
  if (!live || liveHeld(t as never, live, read, SID)) return 'before'
  const rows = liveRowsThread(t as never, live, SID).t as never
  const card = cardView(rows, new Set(), { reply: true })
  const d = cardDrawn(card, GATES)
  const desc = card.summary.whole ? liveRow(card.summary) : null
  const entries = [
    ...liveRows(d.entries).filter(isLive).map((e) => e.exchange?.messages.map((m) => m.id).join('+') ?? e.kind),
    ...liveRows(d.holding).filter(isLive).map((h) => h.messages.map((m) => m.id).join('+')),
    ...(desc && isLive(desc) ? ['description'] : []),
  ]
  const b = liveBoxes(boxesOfCard(rows, card, new Set(), false, NOW))
  const boxes = [...(b.decision ? [b.decision] : []), ...b.open, ...b.earlier].filter((x) => isLive(x)).map((x) => (x as { key?: string }).key ?? '?')
  const head = liveHeadOf(t as never, live) as unknown as T
  const stored = cardView(t as never, new Set(), { reply: true })
  const line = openCardLatest(head, stored.summary.whole ? stored.summary : null)?.text ?? '-'
  return `entries=${[...new Set(entries)].join(',') || '-'} boxes=${boxes.join(',') || '-'} head=${line}|${head.state}`
}

const ask = (id: string, minAgo: number, text: string, answer?: { text: string; minAgo: number }): ViewMessage => ({
  id, at: at(minAgo), text, via: 'chat', readsNothing: true,
  ...(answer ? { answer: { text: answer.text, at: at(answer.minAgo), part: true } } : {}),
} as ViewMessage)

/** One race: the thread before any feed, and what each feed adds to what the page holds. */
interface Race { name: string; base: T; R: (t: T) => T; Q: (t: T) => T }
const RACES: Race[] = [
  {
    // thread-card-live-box.spec.ts case 1: the turn answers his first question; his second, sent on the
    // card while the words are written, waits in the queue.
    name: 'his second question queued behind the turn',
    base: { id: 'th-0a1b2c3d4f01', title: 'Seed frames', state: 'working', createdAt: at(10), updatedAt: at(9), messages: [ask('tm-0000000000r1', 9, 'Where do the seed frames go?')] } as never,
    R: (t) => ({ ...t, messages: [...t.messages, { ...ask('tm-0000000000r2', 2, 'Glass lids or plastic?'), via: 'follow-up' } as ViewMessage] }),
    Q: (t) => ({ ...t, queued: { [SID]: ['tm-0000000000r2'] } }),
  },
  {
    // card-stream-onscreen.spec.ts: his follow-up on an answered card starts the turn, and the words
    // come before the page holds the row with it; the queue's read names nothing (the turn took it).
    // With L alone the words would be the node's own update (the description row), with R under his
    // follow-up's entry, 20 px lower on the entries card (2026-12-11 races report, item 2): they wait.
    name: 'his follow-up that starts the turn, held after the first words',
    base: { id: 'th-0a1b2c3d4f02', title: 'Lettuce bed', state: 'answered', createdAt: at(40), updatedAt: at(30), latest: 'Bed dug', latest_at: at(30), messages: [ask('tm-0000000000r3', 40, 'Is the bed dug?', { text: 'The lettuce bed was dug last week.', minAgo: 30 })] } as never,
    R: (t) => fileMessage({ version: 1, threads: [t] } as never, { text: 'Plant the rows?', via: 'follow-up', threadId: t.id, at: at(3) } as never).thread as unknown as T,
    Q: (t) => ({ ...t, queued: { [SID]: [] } }),
  },
]

describe('every arrival order of the live words, his message\'s row and the queue\'s row draws the picture before the turn or the final one', () => {
  for (const race of RACES) {
    it(race.name, () => {
      // `late`: the read that brings R began after the words (so it comes after L).
      // R once: the store gives his message a new id per filing.
      const withR = race.R(race.base)
      const held = (feeds: ReadonlySet<Feed>, late: boolean) => {
        let t = feeds.has('R') ? withR : race.base
        if (feeds.has('Q')) t = race.Q(t)
        return picture(t, feeds.has('L') ? LIVE : null, { seen: feeds.has('R') && late ? READ_AFTER : READ_BEFORE, failed: false })
      }
      const all = new Set<Feed>(['L', 'R', 'Q'])
      const final = held(all, false)
      expect(held(all, true)).toBe(final)
      const before = held(new Set(), false)
      expect(final).not.toBe(before)
      const seen: string[] = []
      for (const late of [false, true]) for (const order of orders<Feed>(['L', 'R', 'Q'])) {
        if (late && order.indexOf('R') < order.indexOf('L')) continue
        for (let k = 0; k <= order.length; k++) {
          const p = held(new Set(order.slice(0, k)), late)
          seen.push(`${late ? 'late' : 'early'} ${order.join('')}:${k} ${p}`)
          expect([before, final], `${late ? 'a read begun after the words' : 'a read begun before them'}, ${order.join(' ')}, after ${order.slice(0, k).join(' ') || 'nothing'}`).toContain(p)
        }
      }
      expect(seen).toHaveLength(36)
    })
  }
})
