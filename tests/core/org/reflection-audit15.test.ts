/**
 * The 2026-12-09 audit of the reflection (src/core/org/reflection/): one compaction pass said nine lines as three,
 * merging its own merges twice more until a line had lost most of its rules, and one edit ended on half a word; on
 * another node a lesson written 35 minutes before was said shorter. A line an edit of the pass made is never an
 * edit's input again in that pass, a line the reflection wrote or rewrote is left as it is for a day (so its own line
 * is said shorter at most once a day, while the compaction still finds room on a busy node), and a rewrite that does
 * not end as a sentence is refused. And a held correction reached its session as a bare "a step to ask about": what it says besides the
 * step is written again when the first rest still holds a step, and a rest that asks for his yes is not "he said".
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit15'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { markGuidanceSeen } from '../../../src/core/org/reflection/guidance-lost.js'
import { COMPACT_SYSTEM, compactGuidance, readCompact } from '../../../src/core/org/reflection/guidance-compact.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'
import { addGuidance, guidanceFileOf, readGuidance, renderGuidance, GUIDANCE_NEW_PER_DAY_MAX } from '../../../src/core/org/reflection/records.js'
import { applyOwnGuidanceWrite, OWN_LINE_KEPT_MS, ownRecentLines, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'
import { GUIDANCE_LINES_MAX } from '../../../src/core/org/reflection/guidance-budget.js'
import { tidyNote } from '../../../src/core/org/reflection/guidance-tidy.js'

const NOW = Date.parse('2026-12-09T08:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
// Invented lines: three of the reflection's on one subject, and what each merge makes of them.
const A = 'Before you list what waits on the user, check its live state and say when you checked it.'
const B = 'Before you list open items for the user, check each one live and drop what is already done.'
const C = 'Before a card says a deploy waits on him, look the pipeline up first and say what it shows.'
const AB = 'Before you list what waits on the user, check each item live, drop what is done, and say when you checked.'
const ABC = 'Before telling the user anything waits on him, check it live and drop what is done.'
const filler = (i: number) => `Rule ${i}: keep every card short, put the recommendation first, link the plan page, and give buttons that say what a click does, so he answers in one click.`

async function write(lines: string[]) {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
}
const own = (lines: string[]) => updateReflectionState(vp.id, (s) => { s.written = lines.map(normalizeForQuote) }, NOW)
// The prompt's number of a line (two header lines come first).
const n = (user: string, t: string) => user.split('\n').findIndex((l) => l.includes(t)) - 2

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a line the reflection wrote or rewrote', () => {
  it('a merge made in a pass is not merged again in that pass: the next call sees it kept as it is', async () => {
    const all = [A, ...Array.from({ length: 22 }, (_, i) => filler(i)), B, C]
    await write(all)
    await own(all)
    await markGuidanceSeen(vp.id, NOW)
    const asked: string[] = []
    const callModel = async (system: string, user: string) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      expect(system).toBe(COMPACT_SYSTEM)
      asked.push(user)
      // First A with B; then the model asks to fold that merge's output with C.
      return asked.length === 1
        ? JSON.stringify({ edits: [{ lines: [n(user, A), n(user, B)], text: AB }] })
        : JSON.stringify({ edits: [{ lines: [n(user, AB), n(user, C)], text: ABC }] })
    }
    expect(await compactGuidance(vp, 'Marina VP', 5, { callModel }, NOW)).toBe(1)
    expect(asked[1]).toContain(`${AB} (kept as it is)`)
    const now = (await readGuidance(vp.id)).map((l) => l.text)
    expect(now).toContain(AB)
    expect(now).toContain(C)
    expect(now).not.toContain(ABC)
  })

  it('a lesson it added is kept as it is for a day, then may be said shorter', async () => {
    const all = [A, ...Array.from({ length: 12 }, (_, i) => filler(i)), B]
    await write(all)
    await own(all)
    await markGuidanceSeen(vp.id, NOW)
    expect(await addGuidance(vp.id, 'Marina VP', { text: C, from: 'reflection', date: '2026-12-09' }, { removed: [], addedToday: 0, nowMs: NOW })).toBe('added')
    await updateReflectionState(vp.id, (s) => { s.written.push(normalizeForQuote(C)) }, NOW)
    const s = await readReflectionState(vp.id, NOW)
    expect([...ownRecentLines(s, NOW + 35 * 60_000)]).toEqual([normalizeForQuote(C)])
    expect(ownRecentLines(s, NOW + OWN_LINE_KEPT_MS + 60_000).size).toBe(0)
    const prompts: string[] = []
    const callModel = async (system: string, user: string) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      prompts.push(user)
      return JSON.stringify({ edits: [{ lines: [n(user, B), n(user, C)], text: ABC }] })
    }
    // 35 minutes on: the new lesson is kept, and the edit naming it is refused.
    await compactGuidance(vp, 'Marina VP', 5, { callModel }, NOW + 35 * 60_000)
    expect(prompts[0]).toContain(`${C} (kept as it is)`)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(C)
    // A day on, it is one of the lines the compaction may say shorter.
    prompts.length = 0
    await compactGuidance(vp, 'Marina VP', 5, { callModel }, NOW + OWN_LINE_KEPT_MS + 60_000)
    expect(prompts[0]).not.toContain(`${C} (kept as it is)`)
  })

  it('a line taken out by a rewrite loses its stamp; the stamps survive a state write', async () => {
    await write([A, B])
    await own([A, B])
    await markGuidanceSeen(vp.id, NOW)
    await addGuidance(vp.id, 'Marina VP', { text: C, from: 'reflection', date: '2026-12-09' }, { removed: [], addedToday: 0, nowMs: NOW })
    // Any other state write (a pass's counters) keeps them.
    await updateReflectionState(vp.id, (s) => { s.written.push(normalizeForQuote(C)) }, NOW + 1000)
    expect((await readReflectionState(vp.id, NOW + 2000)).ownWrote).toEqual([{ key: normalizeForQuote(C), at: new Date(NOW).toISOString() }])
  })
})

describe('a rewrite that ends on half a word', () => {
  const lines = [{ text: A, from: 'x' }, { text: B, from: 'x' }]
  const one = (text: string) => JSON.stringify({ edits: [{ lines: [1, 2], text }] })
  it('is refused when the old lines end as sentences, in English and in Chinese', () => {
    expect(readCompact(one(AB.slice(0, -12)), lines, new Set([1, 2]))).toMatchObject({ edits: [], refused: [{ why: 'the rewrite does not end as a sentence: it reads as cut off' }] })
    expect(readCompact(one(AB), lines, new Set([1, 2]))).toMatchObject({ edits: [{ lines: [1, 2] }] })
    // Test data: two Chinese rules ending in a full stop, a rewrite ending mid-word and the same rewrite whole, escaped.
    const zh = [
      { text: '\u4ea4\u4ed8\u524d\u5bf9\u7167\u672c\u8f6e\u8981\u6c42\uff0c\u786e\u8ba4\u72ec\u7acb\u8bc4\u5ba1\u770b\u8fc7\u8bbe\u8ba1\uff0c\u5199\u660e\u8df3\u8fc7\u7684\u6b65\u9aa4\u3002', from: 'x' },
      { text: '\u9a8c\u8bc1\u65b0\u505a\u6cd5\u65f6\u81ea\u5efa\u4e00\u6b21\u6027\u6d4b\u8bd5\u5bf9\u8c61\u4eb2\u624b\u8dd1\uff0c\u4e0d\u7528\u4ed6\u5728\u7528\u7684\u771f\u5b9e\u5bf9\u8c61\u3002', from: 'x' },
    ]
    const cut = '\u4ea4\u4ed8\u524d\u5bf9\u7167\u8981\u6c42\u3001\u8bc4\u5ba1\u770b\u8bbe\u8ba1\u3001\u5199\u660e\u8df3\u6b65\uff0c\u65b0\u505a\u6cd5\u81ea\u5efa\u6d4b\u8bd5\u5bf9\u8c61\u9a8c'
    expect(readCompact(one(cut), zh, new Set([1, 2]))).toMatchObject({ edits: [], refused: [{ why: 'the rewrite does not end as a sentence: it reads as cut off' }] })
    expect(readCompact(one(`${cut}\u8bc1\uff0c\u4e0d\u7528\u4ed6\u7684\u771f\u5b9e\u5bf9\u8c61\u3002`), zh, new Set([1, 2]))).toMatchObject({ edits: [{ lines: [1, 2] }] })
  })
  it('lines that never ended as sentences ask no stop of the rewrite', () => {
    const bare = [{ text: A.slice(0, -1), from: 'x' }, { text: B.slice(0, -1), from: 'x' }]
    expect(readCompact(one(AB.slice(0, -1)), bare, new Set([1, 2]))).toMatchObject({ edits: [{ lines: [1, 2] }] })
  })
})

describe('a busy node, the shape the audit saw', () => {
  it(`with ${GUIDANCE_LINES_MAX} lines, as many new lessons a day as the day allows, room is still made every day`, async () => {
    // Day 0: a full file of the reflection's lines, all older than a day. Each day GUIDANCE_NEW_PER_DAY_MAX new lessons come in, stamped as
    // the reflection's writes (as addGuidance stamps them), and each edit joins the first two lines it may rewrite.
    // With a week's hold on its own lines the free lines run out within days (review of the 12-09 fix).
    const DAY_MS = 24 * 3600_000
    const line = (i: number) => `Keep the card number ${i} short, name its plan page, and say when you checked it.`
    let next = 0
    const start = Array.from({ length: GUIDANCE_LINES_MAX }, () => line(next++))
    await write(start)
    await own(start)
    await markGuidanceSeen(vp.id, NOW - 2 * DAY_MS)
    const shortPerDay: number[] = []
    let edit = 0
    for (let day = 0; day < 8; day++) {
      const at = NOW + day * DAY_MS + 60_000
      for (let k = 0; k < GUIDANCE_NEW_PER_DAY_MAX; k++) {
        const lesson = line(next++)
        await fs.appendFile(guidanceFileOf(vp.id), `- ${lesson}  (from reflection, 2026-12-09)\n`)
        await applyOwnGuidanceWrite(vp.id, [], [lesson], at)
        await updateReflectionState(vp.id, (s) => { s.written.push(normalizeForQuote(lesson)) }, at)
      }
      const callModel = async (system: string, user: string) => {
        if (system === EDIT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
        const free = user.split('\n').filter((l) => /^\d+\. /.test(l) && !l.endsWith('(kept as it is)')).map((l) => Number(l.split('.')[0]))
        if (free.length < 2) return '{"edits":[]}'
        return JSON.stringify({ edits: [{ lines: free.slice(0, 2), text: `Keep each card short, name its plan page, and say when you checked it (edit ${edit++}).` }] })
      }
      await compactGuidance(vp, 'Marina VP', 5, { callModel }, at + 60_000)
      // The file is back under its line cap: a waiting lesson has a line to go in.
      shortPerDay.push(GUIDANCE_LINES_MAX - (await readGuidance(vp.id)).length)
    }
    expect(shortPerDay).toEqual(shortPerDay.map(() => 1))
  })
})

// 2026-12-10 audit: asked to make room itself, a node cut a 131-character quote of the user to 25 characters; the
// reflection never rewrites such a line, and now the ask names it.
describe('the ask to make room', () => {
  it('names the lines quoting the user, to keep each quote whole; none named when none quotes him', () => {
    const note = tidyNote('/x/guidance.md', -1467, ['A lesson.'], [], false, [4, 9])
    expect(note).toContain("Lines 4, 9 quote the user's own words: keep each quote word for word, whole")
    expect(tidyNote('/x/guidance.md', -10, ['A lesson.'])).not.toContain('quote')
  })
})
