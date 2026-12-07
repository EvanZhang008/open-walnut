/**
 * The web card of a short summary over a long result he has not read, as the web is sent it
 * (src/core/org/thread-reply-view.ts drawnSummary: the note apart), after a quick "ok": it keeps its
 * unread summary, its open box and that box's Acknowledge (2026-12-07: the web timed his reading on
 * the summary alone, read the card as read, and the result left his sight). With the merge's mark
 * that the note is words he had read, the card reads as read, as the server does. Read through the
 * card's own model (web/src/components/org/thread-card-boxes-model.ts), as the drawing reads it.
 * Cases: tests/fixtures/thread-read-text/cases.json. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, summaryUnread, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { drawnSummary } from '../../src/core/org/thread-reply-view'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'

type T = ViewThread<ViewMessage> & { id: string; state: string }
const fx = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../fixtures/thread-read-text/cases.json'), 'utf8')) as { now: string; cases: Array<{ name: string; thread: T }> }
const byName = (start: string) => fx.cases.find((c) => c.name.startsWith(start))!.thread
const drawnCard = (t: T) => {
  const d = drawnSummary(t) as T
  const card = cardView(d, new Set(), { reply: true })
  return { d, card, boxes: boxesOfCard(d, card, new Set(), false, Date.parse(fx.now)) }
}

describe('the web card of a summary over a long unread note, as the web is sent it', () => {
  it('after his ok 6 s later: still unread, its update open with an Acknowledge, the note with it', () => {
    const { d, card, boxes } = drawnCard(byName('a short summary over a long unread note'))
    expect(d.replyEarlier).toBeTruthy()
    expect(summaryUnread(d)).toBe(true)
    expect(card.entries?.map((e) => [e.kind, !!e.earlier])).toEqual([['description', true]])
    expect(boxes.open.map((b) => [b.kind, !!b.ack])).toEqual([['update', true]])
  })
  it('with the merge mark that the note is words he had read: read, nothing open', () => {
    const { d, boxes } = drawnCard(byName('the same with the merge mark'))
    expect(summaryUnread(d)).toBe(false)
    expect(boxes.open).toEqual([])
  })
})
