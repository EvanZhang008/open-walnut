/**
 * The 2026-12-18 report of a lead (src/core/org/reflection/guidance-merge.ts, state.ts): with the team guidance full,
 * four lessons of one day read "file full, not added" and never went in. The node's own daily tidy had stamped 13 of
 * its 15 lines as the node's, and a stamp held a line from every merge for a week, so no lesson had a line to merge
 * into; a lesson given up after two tries was never tried again, and lessons fell out of the backlog after 7 days.
 *
 * Guard: a lesson that finds the file full is never dropped. It is placed (added, merged, or said by a line already)
 * or it still waits in the backlog, however many days pass; a test where one is neither fails.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit24'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, readGuidance, reflectionDayFileOf, reflectionDayJsonOf, renderGuidance, type GuidanceLine } from '../../../src/core/org/reflection/records.js'
import { GUIDANCE_LINES_MAX } from '../../../src/core/org/reflection/guidance-budget.js'
import { backfillDropped, droppedLessons, mergeGuidance, BACKFILL_CALLS_PER_DAY_MAX, BACKFILL_OWN_WORDS_DAYS, MERGE_CALLS_PER_DAY_MAX, NO_OWN_LINE, type MergeDeps } from '../../../src/core/org/reflection/guidance-merge.js'
import { localDate, readReflectionState, teamKeptLines, updateReflectionState, BACKFILL_CARRIED_MAX, TEAM_LINE_KEPT_FULL_MS, TEAM_LINE_KEPT_MS } from '../../../src/core/org/reflection/state.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'
import { stepCheckKey } from '../../../src/core/org/reflection/step-gate.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'

const NOW = Date.parse('2026-12-18T20:00:00Z')
const DAY_MS = 24 * 3600_000
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

// Test data: four made-up lessons of the kinds the report named (a thread to update, approval cards, a number fix).
const LESSONS = [
  'Update the matching thread when a merge or deploy moves on, and close it once done.',
  'A card asking approval to send in his name carries the full text that will go out.',
  'When a number is corrected, check the status words of the same draft agree with it.',
  'A card asking approval for a write names the resource, the account and the exact command.',
]

const ruleText = (i: number) => `Rule ${i} of the team, said once and kept short.`
/** A full file: GUIDANCE_LINES_MAX lines with the reflection's source notes, the node's tidy having rewritten them `stampedAgo` ms ago. */
async function fullFile(stampedAgo: number, over: (i: number) => Partial<GuidanceLine> = () => ({})): Promise<GuidanceLine[]> {
  const lines = Array.from({ length: GUIDANCE_LINES_MAX }, (_, i) => ({ text: ruleText(i), from: 'reflection of 2026-12-08', date: '2026-12-08', ...over(i) }))
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines))
  const at = new Date(NOW - stampedAgo).toISOString()
  await updateReflectionState(vp.id, (s) => {
    s.teamWrote = lines.map((l) => ({ key: normalizeForQuote(l.text), at }))
    s.guidanceSeen = { at, lines: lines.map((l) => l.text) }
  }, NOW)
  return lines
}

/** Lessons the day record of `daysAgo` holds as not added, the way the pipeline writes them on a full file. */
async function droppedOn(daysAgo: number, lessons: readonly string[]): Promise<void> {
  const date = localDate(NOW - daysAgo * DAY_MS)
  const entries = lessons.map((text, i) => ({
    at: new Date(NOW - daysAgo * DAY_MS - i * 60_000).toISOString(), signal: 'frustration', task: { id: 'w-1', title: 'Upgrade the dock page' }, corrected: 'sent',
    finding: { kind: 'question_not_for_user', session_quote: 'x', user_quote: '', rule_quote: '', what_went_wrong: 'x', correct_action: 'x', already_fixed: false, correction: 'x', guidance: text, same_as: 0, skill: null, pain: null },
    rule: { kind: 'none', text: `not added (file_full; not merged: today's merges are spent): ${text}` },
  }))
  const f = reflectionDayJsonOf(vp.id, date)
  await fs.mkdir(path.dirname(f), { recursive: true })
  await fs.writeFile(f, JSON.stringify({ schemaVersion: 1, nodeId: vp.id, nodeName: 'Marina VP', date, entries }))
}

/** A model that merges each lesson into the next line it may rewrite: the old line and the lesson said together. */
function merger(): { deps: MergeDeps; calls: string[] } {
  const calls: string[] = []
  let next = 0
  const deps: MergeDeps = {
    callModel: async (system, user) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      calls.push(user)
      const lesson = user.split('THE NEW LESSON:\n')[1]?.trim() ?? ''
      const nums = [...user.matchAll(/^(\d+)\. (.+?)( \(kept as it is\))?$/gm)].filter((m) => !m[3]).map((m) => ({ n: Number(m[1]), text: m[2]! }))
      const pick = nums[next++ % Math.max(1, nums.length)]
      if (!pick) return '{}'
      return JSON.stringify({ line: pick.n, text: `${pick.text.replace(/\.$/, '')}; ${lesson}` })
    },
    checkStep: async () => ({ steps: [], why: 'fine', by: 'model' }),
    replyLanguage: async () => null,
  }
  return { deps, calls }
}

/** The lessons neither placed (a line says it, or a merge took it) nor still waiting in the backlog: lost. */
async function lostOnes(lessons: readonly string[], nowMs: number): Promise<string[]> {
  const lines = (await readGuidance(vp.id)).map((l) => normalizeForQuote(l.text))
  const s = await readReflectionState(vp.id, nowMs)
  const merged = new Set((s.mergedLessons ?? []).map((m) => m.lesson))
  const gaveUp = new Set(s.backfillGaveUp ?? [])
  const done = new Set((s.backfilled ?? []).filter((k) => !gaveUp.has(k)))
  const waiting = new Set((await droppedLessons(vp.id, nowMs)).map((l) => normalizeForQuote(l.text)).filter((k) => !done.has(k)))
  return lessons.filter((l) => {
    const k = normalizeForQuote(l)
    return !lines.some((x) => x.includes(k)) && !merged.has(k) && !waiting.has(k)
  })
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a full guidance whose lines the node tidied', () => {
  it('takes the lessons in once the node\'s stamps are a day old: all four placed, none lost', async () => {
    await fullFile(2 * DAY_MS)
    await droppedOn(1, LESSONS)
    const { deps } = merger()
    // A pass every five minutes for an hour.
    for (let i = 0; i < 12; i++) await backfillDropped(vp, 'Marina VP', deps, NOW + i * 300_000)
    const text = (await readGuidance(vp.id)).map((l) => l.text).join('\n')
    for (const l of LESSONS) expect(text).toContain(l)
    expect(await readGuidance(vp.id)).toHaveLength(GUIDANCE_LINES_MAX)
    expect(await lostOnes(LESSONS, NOW + DAY_MS)).toEqual([])
  })

  it('holds the node\'s lines two hours: the lessons wait, no try spent, and go in once it passed', async () => {
    await fullFile(30 * 60_000)
    await droppedOn(0, LESSONS)
    const { deps, calls } = merger()
    expect(await mergeGuidance(vp, 'Marina VP', { text: LESSONS[0]!, from: 'w', date: localDate(NOW) }, deps, NOW)).toEqual({ kind: 'failed', why: NO_OWN_LINE })
    await backfillDropped(vp, 'Marina VP', deps, NOW)
    expect(calls).toHaveLength(0)
    expect((await readReflectionState(vp.id, NOW)).backfillTries ?? {}).toEqual({})
    expect(await lostOnes(LESSONS, NOW)).toEqual([])
    const later = NOW + TEAM_LINE_KEPT_FULL_MS
    for (let i = 0; i < 4; i++) await backfillDropped(vp, 'Marina VP', deps, later + i * 300_000)
    const text = (await readGuidance(vp.id)).map((l) => l.text).join('\n')
    for (const l of LESSONS) expect(text).toContain(l)
  })

  it('never opens his own lines, lines with his words, or lines his rule let through, full and stamped long ago', async () => {
    // Line 1 has no source note (his own), line 2 quotes him, line 3 passed the step check only by his rule.
    const lines = await fullFile(3 * DAY_MS, (i) => (i === 0 ? { from: undefined, date: undefined } : i === 1 ? { text: 'Rule 1 of the team. His words: "tell me on the card itself, never on a page".' } : {}))
    await updateReflectionState(vp.id, (s) => {
      s.stepChecked = { [stepCheckKey(ruleText(2))]: { steps: [], why: 'his rule allows it', settled: [{ step: 'in_his_name', rule: 'x' }] } }
    }, NOW)
    const { deps, calls } = merger()
    await mergeGuidance(vp, 'Marina VP', { text: LESSONS[1]!, from: 'w', date: localDate(NOW) }, deps, NOW)
    expect(calls[0]).toMatch(/^1\. .* \(kept as it is\)$/m)
    expect(calls[0]).toMatch(/^2\. .* \(kept as it is\)$/m)
    expect(calls[0]).toMatch(/^3\. .* \(kept as it is\)$/m)
    expect(calls[0]).not.toMatch(/^4\. .* \(kept as it is\)$/m)
    const after = await readGuidance(vp.id)
    expect(after.slice(0, 3).map((l) => l.text)).toEqual(lines.slice(0, 3).map((l) => l.text))
  })

  it('keeps the week\'s hold while the file has room: a lesson then goes in as a new line', () => {
    const s = { teamWrote: [{ key: 'a line the node wrote', at: new Date(NOW - 2 * DAY_MS).toISOString() }] }
    expect(teamKeptLines(s, NOW, [], false).has('a line the node wrote')).toBe(true)
    expect(teamKeptLines(s, NOW, [], true).has('a line the node wrote')).toBe(false)
    expect(teamKeptLines(s, NOW + TEAM_LINE_KEPT_MS, [], false).size).toBe(0)
  })
})

describe('the backlog of a full guidance', () => {
  it('never loses a lesson by age: one waiting 40 days is carried and goes in once a line is free', async () => {
    // Every line his own: nothing can merge, and the lesson waits.
    await fullFile(0, () => ({ from: undefined, date: undefined }))
    await droppedOn(20, [LESSONS[1]!])
    const { deps } = merger()
    for (let d = 0; d <= 20; d += 5) {
      await backfillDropped(vp, 'Marina VP', deps, NOW + d * DAY_MS)
      expect(await lostOnes([LESSONS[1]!], NOW + d * DAY_MS)).toEqual([])
    }
    expect((await readReflectionState(vp.id, NOW + 20 * DAY_MS)).backfillCarried?.map((l) => l.text)).toEqual([LESSONS[1]])
    // 40 days on, past every day the records read: a line becomes the reflection's, and the lesson goes in.
    expect(20 + 20).toBeGreaterThan(BACKFILL_OWN_WORDS_DAYS)
    const lines = await readGuidance(vp.id)
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((l, i) => (i === 4 ? { ...l, from: 'reflection', date: '2026-12-08' } : l))))
    await updateReflectionState(vp.id, (s) => { s.teamWrote = []; s.guidanceSeen = { at: new Date(NOW).toISOString(), lines: lines.map((l) => l.text) } }, NOW + 20 * DAY_MS)
    await backfillDropped(vp, 'Marina VP', deps, NOW + 20 * DAY_MS + 60_000)
    expect((await readGuidance(vp.id))[4]!.text).toContain(LESSONS[1])
    await backfillDropped(vp, 'Marina VP', deps, NOW + 20 * DAY_MS + 120_000)
    expect((await readReflectionState(vp.id, NOW + 20 * DAY_MS + 180_000)).backfillCarried ?? []).toEqual([])
  })

  it('tries a lesson given up on an earlier day again, never twice on one day', async () => {
    await fullFile(2 * DAY_MS)
    await droppedOn(1, [LESSONS[3]!])
    const key = normalizeForQuote(LESSONS[3]!)
    await updateReflectionState(vp.id, (s) => { s.backfilled = [key]; s.backfillGaveUp = [key]; s.backfillGaveUpOn = { [key]: localDate(NOW) } }, NOW)
    const { deps, calls } = merger()
    await backfillDropped(vp, 'Marina VP', deps, NOW)
    expect(calls).toHaveLength(0)
    expect(await lostOnes([LESSONS[3]!], NOW)).toEqual([])
    await backfillDropped(vp, 'Marina VP', deps, NOW + DAY_MS)
    expect((await readGuidance(vp.id)).some((l) => l.text.includes(LESSONS[3]!))).toBe(true)
  })

  it('gives a retried lesson a place each pass while new lessons arrive faster than the day\'s calls', async () => {
    await fullFile(2 * DAY_MS)
    const fresh = Array.from({ length: 8 }, (_, i) => `New lesson ${i}: name the page a report is in, every time.`)
    await droppedOn(2, [LESSONS[2]!])
    await droppedOn(1, fresh)
    const key = normalizeForQuote(LESSONS[2]!)
    // Given up yesterday once: it waits again today, behind none of the eight new ones.
    await updateReflectionState(vp.id, (s) => { s.backfilled = [key]; s.backfillGaveUp = [key]; s.backfillGaveUpOn = { [key]: localDate(NOW - DAY_MS) }; s.backfillRetried = { [key]: 1 } }, NOW)
    const { deps, calls } = merger()
    await backfillDropped(vp, 'Marina VP', deps, NOW)
    expect(calls.some((c) => c.includes(LESSONS[2]!))).toBe(true)
    expect((await readGuidance(vp.id)).some((l) => l.text.includes(LESSONS[2]!))).toBe(true)
    // Placed: its count of days given up goes with it.
    expect((await readReflectionState(vp.id, NOW)).backfillRetried?.[key]).toBeUndefined()
  })

  it('past its cap keeps his words and the newest, and says how many left in the day\'s record', async () => {
    await fullFile(0, () => ({ from: undefined, date: undefined }))
    const old = Array.from({ length: BACKFILL_CARRIED_MAX + 3 }, (_, i) => ({ text: `Old lesson ${i} of the backlog.`, date: localDate(NOW - (10 + i) * DAY_MS), own: false }))
    await updateReflectionState(vp.id, (s) => { s.backfillCarried = [...old, { text: 'His own lesson.', date: localDate(NOW - 60 * DAY_MS), own: true, said: { quote: 'keep it on the card', task: 'w-1' } }] }, NOW)
    await droppedOn(25, ['A lesson 25 days old.'])
    const { deps } = merger()
    await backfillDropped(vp, 'Marina VP', deps, NOW)
    const carried = (await readReflectionState(vp.id, NOW)).backfillCarried ?? []
    expect(carried).toHaveLength(BACKFILL_CARRIED_MAX)
    expect(carried.map((l) => l.text)).toContain('His own lesson.')
    expect(carried.map((l) => l.text)).toContain('A lesson 25 days old.')
    expect(carried.map((l) => l.text)).not.toContain(`Old lesson ${BACKFILL_CARRIED_MAX + 2} of the backlog.`)
    expect(await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8')).toContain(`Lessons over the backlog's ${BACKFILL_CARRIED_MAX}: the 5 oldest`)
  })

  it('carries only what the records will soon not reach: a busy node\'s 340 lessons of the last three weeks are no trim', async () => {
    await fullFile(0, () => ({ from: undefined, date: undefined }))
    for (let d = 6; d <= 22; d++) await droppedOn(d, Array.from({ length: 20 }, (_, i) => `Lesson ${i} of day ${d}, said once.`))
    const { deps } = merger()
    await backfillDropped(vp, 'Marina VP', deps, NOW)
    expect((await readReflectionState(vp.id, NOW)).backfillCarried ?? []).toEqual([])
    expect(await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8').catch(() => '')).not.toContain('over the backlog')
    expect((await droppedLessons(vp.id, NOW)).length).toBe(340)
  })

  it('judges a line with no kept verdict before a merge rewrites it: one his rule let through stays (after a gate reset)', async () => {
    await fullFile(2 * DAY_MS)
    const { deps, calls } = merger()
    const judged: string[] = []
    deps.checkStep = async (text) => { judged.push(text); return text === ruleText(5) ? { steps: ['in_his_name'], why: 'his rule allows it', by: 'model', settled: [{ step: 'in_his_name', rule: 'x' }] } : { steps: [], why: 'fine', by: 'model' } }
    await mergeGuidance(vp, 'Marina VP', { text: LESSONS[0]!, from: 'w', date: localDate(NOW) }, deps, NOW)
    expect(judged).toContain(ruleText(5))
    expect(calls[0]).toMatch(/^6\. .* \(kept as it is\)$/m)
  })

  it('gives a full day\'s lessons room in the merge calls', () => {
    // The reported node judged 28 to 42 moments a day; a merge takes two calls.
    expect(MERGE_CALLS_PER_DAY_MAX).toBeGreaterThanOrEqual(48)
    expect(BACKFILL_CALLS_PER_DAY_MAX).toBeGreaterThanOrEqual(24)
    expect(BACKFILL_CARRIED_MAX).toBeGreaterThanOrEqual(300)
  })
})
