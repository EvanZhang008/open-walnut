/**
 * The 2026-12-08 audit of the reflection (src/core/org/reflection/): a node put back lessons its guidance had lost,
 * and within minutes the reflection's own compaction said them shorter again (the reflection's writes are not
 * named to the node as losses); and a line quoting the user's own words was rewritten as a paraphrase. A line the
 * node wrote or put back is left as it is a while (a week, two hours since 2026-12-18, when room must be made:
 * guidance-compact.ts), and a line holding his words is never rewritten, by the compaction or by a merge.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit14'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { COMPACT_SYSTEM, compactGuidance } from '../../../src/core/org/reflection/guidance-compact.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'
import { rewritable } from '../../../src/core/org/reflection/guidance-merge.js'
import { addGuidance, guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { noteTeamWrote, readReflectionState, TEAM_LINE_KEPT_MS, teamKeptLines } from '../../../src/core/org/reflection/state.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'

const NOW = Date.parse('2026-12-08T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
async function write(lines: string[]) {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
}
const quiet = { send: async () => true, callModel: async () => '{"limits":[],"lost":[]}' }

// Invented lines: two of the reflection's on one subject, one the node puts back, one quoting the user.
const A = 'Before you list what waits on the user, check its live state and say when you checked it.'
const B = 'Before you list open items for the user, check each one live and drop what is already done.'
const MERGED = 'Before you list what waits on the user, check each item live, drop what is done, and say when you checked.'
const BACK = 'When a card names a change request, say in the card what it is, why it is done and what he must do, two lines each.'
const QUOTE = 'Write each status card so it reads alone. His words: "I never open the explainer page, tell me on the card."'
const filler = (i: number) => `Rule ${i}: keep every card short, put the recommendation first, link the plan page, and give buttons that say what a click does, so he answers in one click.`

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a line the node wrote or put back', () => {
  it('is noted when it comes in since the mark, and the reflection leaves it as it is for a week', async () => {
    await write([A, B])
    await markGuidanceSeen(vp.id, NOW)
    await write([A, B, BACK])
    await tellLostGuidance(vp, quiet, NOW + 60_000)
    const s = await readReflectionState(vp.id, NOW + 60_000)
    expect([...teamKeptLines(s, NOW + 60_000)]).toEqual([normalizeForQuote(BACK)])
    // The lines already there are not the node's by this: only what came in since the mark.
    expect(teamKeptLines(s, NOW + 60_000).has(normalizeForQuote(A))).toBe(false)
    const written = new Set<string>()
    expect(rewritable({ text: BACK, from: 'x' }, written, teamKeptLines(s, NOW + 60_000))).toBe(false)
    expect(rewritable({ text: BACK, from: 'x' }, written, teamKeptLines(s, NOW + TEAM_LINE_KEPT_MS + 120_000))).toBe(true)
  })

  it('a line holding his words is never rewritten, his or the reflection\'s', () => {
    expect(rewritable({ text: QUOTE, from: 'x' }, new Set(), new Set())).toBe(false)
    // Test data: "...his original words: ..." in Chinese, escaped.
    expect(rewritable({ text: '\u5361\u7247\u8981\u80fd\u5355\u72ec\u770b\u61c2\u3002\u4ed6\u7684\u539f\u8bdd\uff1a\u201c\u4f60\u5728\u5361\u4e0a\u5c31\u628a\u5b83\u662f\u4ec0\u4e48\u3001\u4e3a\u4ec0\u4e48\u505a\u8bf4\u6e05\u695a\uff0c\u6211\u4e0d\u53bb\u70b9\u8bb2\u89e3\u9875\u3002\u201d', from: 'x' }, new Set(), new Set())).toBe(false)
    expect(rewritable({ text: A, from: 'x' }, new Set(), new Set())).toBe(true)
    // A short quoted label, or a line that only says what he asked, is no quote of him (review).
    expect(rewritable({ text: 'Put the card under "Needs you" only when he must decide.', from: 'x' }, new Set(), new Set())).toBe(true)
    expect(rewritable({ text: 'When the user asked for a report, send it the same day.', from: 'x' }, new Set(), new Set())).toBe(true)
  })

  it("the reflection's own new line is never read as the node's; a line noted again keeps its first time", async () => {
    await write([A])
    await markGuidanceSeen(vp.id, NOW)
    await addGuidance(vp.id, 'Marina VP', { text: B, from: 'x', date: '2026-12-08' }, { removed: [], addedToday: 0 })
    await tellLostGuidance(vp, quiet, NOW + 60_000)
    expect([...teamKeptLines(await readReflectionState(vp.id, NOW + 60_000), NOW + 60_000)]).toEqual([])
    await noteTeamWrote(vp.id, [normalizeForQuote(BACK)], NOW)
    await noteTeamWrote(vp.id, [normalizeForQuote(BACK)], NOW + 6 * 24 * 3600_000)
    const s = await readReflectionState(vp.id, NOW + 6 * 24 * 3600_000)
    expect(s.teamWrote).toEqual([{ key: normalizeForQuote(BACK), at: new Date(NOW).toISOString() }])
    expect(teamKeptLines(s, NOW + TEAM_LINE_KEPT_MS + 1000).size).toBe(0)
  })

  it('a line put back during a pass, before the next pass notes it, is kept too', async () => {
    await write([A, B])
    await markGuidanceSeen(vp.id, NOW)
    const s = await readReflectionState(vp.id, NOW)
    expect([...teamKeptLines(s, NOW, [A, B, BACK])]).toEqual([normalizeForQuote(BACK)])
  })

  it('the compaction marks both as kept and refuses an edit naming them', async () => {
    const all = [A, ...Array.from({ length: 22 }, (_, i) => filler(i)), B, QUOTE]
    await write(all)
    await markGuidanceSeen(vp.id, NOW)
    await write([...all, BACK])
    await tellLostGuidance(vp, quiet, NOW + 60_000)
    const asked: string[] = []
    const callModel = async (system: string, user: string) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      expect(system).toBe(COMPACT_SYSTEM)
      asked.push(user)
      const n = (t: string) => user.split('\n').findIndex((l) => l.includes(t)) - 2 // the line's number in the prompt
      // Asks to fold the put-back line into A and to say the quote line shorter: both are refused.
      return JSON.stringify({ edits: [{ lines: [n(A), n(BACK)], text: MERGED }, { lines: [n(QUOTE)], text: 'Write each status card so it reads alone.' }] })
    }
    await compactGuidance(vp, 'Marina VP', 5, { callModel }, NOW + 120_000)
    expect(asked[0]).toContain(`${BACK} (kept as it is)`)
    expect(asked[0]).toContain(`${QUOTE} (kept as it is)`)
    const now = (await readGuidance(vp.id)).map((l) => l.text)
    expect(now).toContain(BACK)
    expect(now).toContain(QUOTE)
  })

  it('room is still made from the lines it may rewrite', async () => {
    const all = [A, ...Array.from({ length: 22 }, (_, i) => filler(i)), B, QUOTE]
    await write(all)
    await markGuidanceSeen(vp.id, NOW)
    const callModel = async (system: string, user: string) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      const n = (t: string) => user.split('\n').findIndex((l) => l.includes(t)) - 2
      return JSON.stringify({ edits: [{ lines: [n(A), n(B)], text: MERGED }] })
    }
    expect(await compactGuidance(vp, 'Marina VP', 5, { callModel }, NOW + 120_000)).toBe(1)
    const now = (await readGuidance(vp.id)).map((l) => l.text)
    expect(now).toContain(MERGED)
    expect(now).toContain(QUOTE)
    // The edit is the reflection's own write: the next pass does not read the merged line as the node's.
    await tellLostGuidance(vp, quiet, NOW + 180_000)
    expect(teamKeptLines(await readReflectionState(vp.id, NOW + 180_000), NOW + 180_000).has(normalizeForQuote(MERGED))).toBe(false)
  })
})
