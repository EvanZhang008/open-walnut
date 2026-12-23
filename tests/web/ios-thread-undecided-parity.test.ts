/**
 * A card whose decision the user's question set aside (experiment threads_answer_before_ask) says "Not
 * decided yet" on the phone as on the web: the same words, by the same rule, on the open card and on
 * its folded row. The rule is ported to Swift (OrgThreadModel.swift `undecided`), so both are read from
 * the sources here, where a land runs it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')

it('the phone says "Not decided yet" where the web does', () => {
  const web = read('web/src/components/org/thread-fold.tsx')
  const card = read('web/src/components/org/OrgThreads.tsx')
  const model = read('ios-native/Walnut/Views/Org/OrgThreadModel.swift')
  const view = read('ios-native/Walnut/Views/Org/OrgThreadsView.swift')
  const words = /static let undecidedLabel = "([^"]+)"/.exec(model)?.[1]
  expect(words).toBeTruthy()
  for (const src of [web, card]) expect(/data-testid="org-thread-undecided" title=\{UNDECIDED_TITLE\}>([^<{]+)/.exec(src)?.[1]).toBe(words)
  // The rule: set aside, not waiting on him again, and open.
  expect(web).toContain("!!t.askAfterAnswer && t.state !== 'needs' && !t.closed")
  expect(model).toContain('t.askAfterAnswer != nil && t.state != "needs" && t.closed == nil')
  // The open card's head and the folded row, snoozed or not, draw it.
  expect(view.split('undecided: OrgThreadModel.undecided(t)').length - 1).toBe(3)
})

it('a card he acknowledged with its decision still open waits on him on both, and never says it closes by itself', () => {
  const web = read('web/src/components/org/ThreadKnown.tsx')
  const phone = read('ios-native/Walnut/Views/Org/OrgThreadKnownBlock.swift')
  const words = /export const WAITS_ON_HIS_DECISION = '([^']+)'/.exec(web)?.[1]
  expect(words).toBeTruthy()
  expect(/static let waitsOnHisDecision = "([^"]+)"/.exec(phone)?.[1]).toBe(words)
  expect(web).toContain('!w.letter && !w.undecided;')
  expect(web).toContain('w?.undecided && <p')
  expect(phone).toContain('w.letter != true && w.undecided != true')
  expect(phone).toContain('if thread.awaits?.undecided == true {')
  // The server's word both read.
  expect(read('src/core/org/thread-ack-outcome.ts')).toContain('...(undecided ? { undecided } : {})')
})
