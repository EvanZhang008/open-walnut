/**
 * The shared cases of "the result of the request a question was handed on as answers it"
 * (tests/fixtures/thread-handed-result/cases.json), as the threads route sends them: each held
 * message the server reads as replaced carries `hold_replaced` (src/web/routes/org-threads-v1.ts), so
 * the phone reads that mark and needs no rule of its own (ios-native: OrgThreadOneThing.swift
 * holdReplaced reads `hold_replaced` first). Here: the server's rule says the same as the file, both
 * which held words are replaced (the mark the route sends) and what the card reads from them. A
 * fixture of its own: tests/fixtures/thread-one-thing/cases.json is the phone's current rule's, and the
 * phone's current rule does not pass these. Invented bakery data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, exchangesOf, heldOpen, holdReplaced, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

type M = ViewMessage & { hold_replaced?: true }
type T = ViewThread<M> & { id: string; state: string }
type Case = { name: string; thread: T; expected: { heldOpen: boolean[]; known: boolean[]; asks: string[] } }
const file = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../fixtures/thread-handed-result/cases.json'), 'utf8')) as { now: string; cases: Case[] }

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setReadsNothingRead(() => on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))

describe('the result of the task a question went to: the shared cases', () => {
  it('holds every member: the reported card as stored, the linked result, as filed now, another request\'s result, a direct answer, an answer between, a hand-off row that is no holding part, an old row linked by the records, a settle with no result after it', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(9)
  })
  for (const c of file.cases) {
    it(c.name, () => {
      const t = c.thread
      // The mark the route sends is the server's rule.
      expect(t.messages.map((m) => m.hold_replaced === true)).toEqual(t.messages.map((m) => holdReplaced(t, m)))
      expect({
        heldOpen: t.messages.map((m) => heldOpen(t, m)),
        known: exchangesOf(t).map((x) => x.known),
        asks: (cardView(t, new Set(), { reply: true }).asks ?? []).flatMap((x) => x.messages.map((m) => m.id)),
      }).toEqual(c.expected)
    })
  }
})
