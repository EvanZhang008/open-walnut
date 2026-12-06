/**
 * The shared cases of "one reply is one thing" (tests/fixtures/thread-one-thing/cases.json): the
 * server's rules read each thread as the file says, and the phone's Swift twin
 * (ios-native/Walnut/Views/Org/OrgThreadEntries.swift) reads the same file and must say the same:
 * which entry the summary is (`reply_of`), what a client is sent (`drawn`: the summary without the
 * earlier note a write carried, the note apart in `replyEarlier`), whether the summary is unread, whether that
 * note is unread (`earlierUnread`: read with the summary unless a card drew it apart), whether the card is listed
 * for him, its entries, and which held questions are still owed. Invented orchard data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, earlierNoteUnread, exchangesOf, heldOpen, listedForHim, summaryUnread, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { drawnSummary, summaryHost } from '../../../src/core/org/thread-reply-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

type T = ViewThread<ViewMessage> & { id: string; state: string }
type Case = { name: string; thread: T; expected: { reply_of: string | null; summaryUnread: boolean; earlierUnread: string | null; listed: boolean; entries: Array<{ kind: string; key: string; ackId?: string }>; heldOpen: boolean[]; known: boolean[]; drawn: { reply: string | null; replyEarlier: string | null } } }
const file = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../fixtures/thread-one-thing/cases.json'), 'utf8')) as { now: string; cases: Case[] }

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))

describe('one reply is one thing: the shared cases', () => {
  it('holds every member: the reported card, one question and its answer, the held question (M3, same request or not, answered or pending), the summary older than an answer (M1), the carried note read apart (M2), an older answer of the same words (M5)', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(17)
  })
  for (const c of file.cases) {
    it(c.name, () => {
      const t = c.thread
      const card = cardView(t, new Set(), { reply: true })
      expect({
        reply_of: summaryHost(t, exchangesOf(t), new Set(), true)?.messages[0]?.id ?? null,
        summaryUnread: summaryUnread(t),
        earlierUnread: earlierNoteUnread(t) ?? null,
        listed: listedForHim([t], Date.parse(file.now)).length > 0,
        entries: (card.entries ?? []).map((e) => ({ kind: e.kind, key: e.key, ...(e.ackId ? { ackId: e.ackId } : {}) })),
        heldOpen: t.messages.map((m) => heldOpen(t, m)),
        known: exchangesOf(t).map((x) => x.known),
        drawn: { reply: drawnSummary(t).reply ?? null, replyEarlier: drawnSummary(t).replyEarlier ?? null },
      }).toEqual(c.expected)
    })
  }
})
