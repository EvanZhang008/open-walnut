/**
 * The look at older threads asks what his page draws unread today by one rule of its own
 * (src/core/org/one-record-look-page.ts drawnUnread), as the server cannot run the page's code. Here that
 * rule is held to the page's own: over made-up threads of every shape nothing the page draws unread is
 * missing from it. Then what the look says of a reading that turns such words read. Invented garden words.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { boxesOfCard } from '../../src/core/org/thread-card-boxes.js'
import { cardView, setAnswerReplacedRead, setChoiceReadsRead, setHeldReadRecorded, setHoldingAckRead, setReadsNothingRead, sharedAnswers } from '../../src/core/org/thread-view.js'
import { bad, lookAtNode, lookTotals, type LookRow } from '../../src/core/org/one-record-look.js'
import { drawnUnread, LEFT_NEEDS_YOU, READ_FOR, UNREAD_THEN_READ } from '../../src/core/org/one-record-look-page.js'
import { oneRecordSteps } from '../../src/core/org/thread-one-record.js'
import type { OrgThread, ThreadsFile } from '../../src/core/org/threads-model.js'
import { everyBoxAck } from '../../web/src/components/org/thread-card-ack.js'
import { requestBoxes } from '../../web/src/components/org/request-one-answer.js'
import { setAckEveryCard } from '../../web/src/components/org/ack-every-card.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../helpers/made-up-threads.js'

const SINCE = '2025-01-01T00:00:00.000Z'
const AT = new Date(MADE_UP_NOW).toISOString()
const MARKS = { req: 1, thread: 1 }
const line = (s: string): string => s.replace(/\s+/g, ' ').trim()
const nodeOf = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'node-look', threads })
/** Made-up threads, five to a node, as the look meets them (a node's threads can share an answer). */
const nodes = (seed: number, n: number, long = false): ThreadsFile[] => {
  const random = seeded(seed)
  const all = Array.from({ length: n }, (_, i) => madeUpThread(random, i, long))
  return Array.from({ length: Math.ceil(n / 5) }, (_, i) => nodeOf(all.slice(i * 5, i * 5 + 5)))
}
/** What the page draws unread in sight: its own code, from the thread as served to the boxes of the card. */
const byPage = (t: OrgThread, shared: ReadonlySet<string>): string[] => {
  const boxes = requestBoxes(everyBoxAck(boxesOfCard(t as never, cardView(t, shared, { reply: true }), shared, t.state === 'needs' && !t.closed, MADE_UP_NOW)) as never, t as never) as unknown as { open: Array<{ kind: string; text?: string; ack?: unknown; unread?: unknown }> }
  return boxes.open.filter((b) => (b.ack || b.unread) && b.kind !== 'decision' && b.text?.trim()).map((b) => line(b.text!))
}
const looked = (files: ThreadsFile[], steps = oneRecordSteps): LookRow[] => files.flatMap((f) => [...lookAtNode(structuredClone(f), MARKS, AT, steps)].filter((r): r is LookRow => !!r && typeof r === 'object'))

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => SINCE); setHeldReadRecorded(() => SINCE); setAnswerReplacedRead(() => true); setAckEveryCard(() => true) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined); setHeldReadRecorded(() => undefined); setAnswerReplacedRead(() => false); setAckEveryCard(() => false) })

describe('what his page draws unread today', () => {
  it.each([[1, false], [2, true]])('the look knows all of it: 2,000 made-up threads (seed %i, long texts: %s)', (seed, long) => {
    let drawn = 0
    for (const f of nodes(seed, 2000, long)) {
      const shared = sharedAnswers(f.threads)
      for (const t of f.threads) {
        const mine = drawnUnread(t as never, shared, MADE_UP_NOW).map((x) => line(x.text))
        // Of words the store cut, the page draws the whole where another message still holds it.
        const known = (w: string) => mine.some((x) => x === w || (x.endsWith('\u2026') && w.startsWith(x.slice(0, -1).trimEnd())))
        const page = byPage(t, shared)
        drawn += page.length
        expect(page.filter((w) => !known(w)), t.id).toEqual([])
      }
    }
    expect(drawn).toBeGreaterThan(1000)
  })
})

describe('not pressed means not read', () => {
  it.each([[3, false], [4, true]])('nothing it draws unread is read after, but for a reason of the list, and no thread leaves Needs you by itself: 2,000 made-up threads (seed %i, long texts: %s)', (seed, long) => {
    const rows = looked(nodes(seed, 2000, long))
    const totals = lookTotals(rows)
    expect(totals).toMatchObject({ unreadThenRead: [], leftNeedsYou: [], faults: {} })
    const why = totals.readFor as Record<string, number>
    expect(Object.keys(why).filter((k) => !(Object.values(READ_FOR) as string[]).includes(k))).toEqual([])
    // Those marked `working` are shown whole and ask nothing of him, however many.
    const { [READ_FOR.working]: _working, ...others } = why
    expect(Object.values(others).reduce((a, b) => a + b, 0)).toBeLessThan((totals.drawn as number) / 5)
  })
  it('a reading that turns one of them read is told, with the thread that leaves Needs you by it, and is not ready', () => {
    const files = nodes(5, 1500)
    const turned = new Set<string>()
    const rows = looked(files, function* (file, marks) {
      const shared = sharedAnswers(file.threads)
      for (const x of oneRecordSteps(file, marks)) {
        if (!x?.made) { yield x; continue }
        const drawn = new Set(drawnUnread(x.was as never, shared, MADE_UP_NOW).map((u) => line(u.text)))
        const read = (h: { replies?: Array<{ text: string; kind: string; at: string; acted?: unknown }> } | undefined) => h && ({ ...h, ...(h.replies ? { replies: h.replies.map((r) => {
          if (r.acted || r.kind === 'ask' || r.kind === 'working' || !drawn.has(line(r.text))) return r
          turned.add(x.was.id)
          return { ...r, acted: { at: r.at, how: 'legacy' } }
        }) } : {}) })
        yield { ...x, thread: { ...x.thread, ...(x.thread.opener ? { opener: read(x.thread.opener as never) } : {}), messages: x.thread.messages.map((m) => read(m as never)) } as never }
      }
    })
    const totals = lookTotals(rows)
    expect(turned.size).toBeGreaterThan(300)
    // One whose words another unread message or the decision says too stays in his sight.
    const told = new Set(totals.unreadThenRead as string[])
    expect([...turned].filter((id) => !told.has(id)).length).toBeLessThan(turned.size / 20)
    expect((totals.leftNeedsYou as string[]).length).toBeGreaterThan(50)
    expect(rows.filter((r) => r.faults?.[UNREAD_THEN_READ] || r.faults?.[LEFT_NEEDS_YOU]).every(bad)).toBe(true)
  })
})
