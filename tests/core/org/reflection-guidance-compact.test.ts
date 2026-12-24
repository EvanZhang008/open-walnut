/**
 * A full team guidance makes its own room (src/core/org/reflection/guidance-compact.ts). 2026-11-26, Walnut
 * VP: with the hint's room spent, 58 and 42 lessons waited and two VPs compacted their files by hand, one for
 * the third time. The reflection says lines on one subject (two or more) as one shorter general rule, a few
 * a day, never a line the user wrote, and only then asks the node (and not on a day it made room itself).
 * Since 2026-11-30 it also runs with no lesson waiting when the list is over what the sessions read (one
 * node's list had grown to 41 lines and 15.6 KB), and an edit may drop examples and detail.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-compact'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { COMPACT_CALLS_PER_DAY_MAX, COMPACT_EDIT_LINES_MAX, COMPACT_MAX_TOKENS, COMPACT_ROOM_MIN, COMPACT_SYSTEM, compactGuidance, readCompact } from '../../../src/core/org/reflection/guidance-compact.js'
import { EDIT_CHECK_SYSTEM as COMPACT_CHECK_SYSTEM, readEditCheck } from '../../../src/core/org/reflection/guidance-check.js'
import { GUIDANCE_LINES_MAX } from '../../../src/core/org/reflection/guidance-budget.js'
import { guidanceFileOf, readGuidance, renderGuidance, reflectionDayFileOf, reflectionDayJsonOf, replaceGuidanceLines } from '../../../src/core/org/reflection/records.js'
import { localDate, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { guidanceRoomLeft } from '../../../src/core/org/reflection/team-guidance-hint.js'
import { askTidy } from '../../../src/core/org/reflection/guidance-tidy.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'

const NOW = Date.parse('2026-11-26T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const A = 'Before you list what waits on the user, check its live state and say when you checked it.'
const B = 'Before you list open items for the user, check each one live and drop what is already done.'
const MERGED = 'Before you list what waits on the user, check each item live, drop what is done, and say when you checked.'
const OWN = 'My own rule: never ping my manager.'
const UNRELATED = 'Run the phone layout tests before a release ships.'
// Three lines of one subject, each with its incident, and the general rule they share (2026-11-30).
const L1 = 'Before you list what waits on the user, check its live state and say when you checked it: on 11-24 the Brief listed a change as waiting two days after it merged.'
const L2 = 'When a status card says a deploy waits on him, look up the pipeline first, because on 11-28 a card said waiting while the deploy was already live.'
const L3 = 'Before you put open items in a letter to the user, check each one live and drop what is already done, as the 11-26 letter listed three closed items.'
const GENERAL = 'Before telling the user something waits on him, look at where it stands now, leave out what is finished, and say when you looked.'
// Lines long enough that the hint has no room left: the shape of the 11-26 files.
const filler = (i: number) => `Rule ${i}: keep every card short, put the recommendation first, link the plan page, and give buttons that say what a click does, so he answers in one click.`

async function writeLines(lines: Array<{ text: string; from?: string }>) {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((l) => ({ text: l.text, ...(l.from ? { from: l.from, date: '2026-11-20' } : {}) }))))
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('the answer is checked before two lines become one', () => {
  const lines = [{ text: A, from: 'x', date: '2026-11-20' }, { text: B, from: 'x', date: '2026-11-20' }, { text: OWN }]
  const both = new Set([1, 2])
  const one = (l: number[], text: string) => JSON.stringify({ edits: [{ lines: l, text }] })
  it('a line that keeps both and is shorter is taken (the single-pair answer too)', () => {
    expect(readCompact(one([1, 2], MERGED), lines, both)).toEqual({ kind: 'read', edits: [{ lines: [1, 2], text: MERGED }], refused: [] })
    expect(readCompact(JSON.stringify({ lines: [1, 2], text: MERGED }), lines, both)).toEqual({ kind: 'read', edits: [{ lines: [1, 2], text: MERGED }], refused: [] })
  })
  it('one that names a line of the user, frees no room, is too long, is about something else, or is no JSON is refused with its reason', () => {
    const why = (raw: string) => { const r = readCompact(raw, lines, both); return r.kind === 'read' ? (r.edits.length ? '' : r.refused[0]?.why) : r.why }
    expect(why(one([1, 3], MERGED))).toContain('the user wrote')
    expect(why(one([1, 2], `${A} ${B}`))).toContain('over 160 characters')
    expect(why(one([1, 2], UNRELATED))).toContain('is not drawn from the old lines')
    expect(why('no json')).toContain('not JSON')
    expect(why(one([2, 2], MERGED))).toContain(`not 1 to ${COMPACT_EDIT_LINES_MAX} different lines`)
    // One long line said in fewer words is an edit too; one that frees nothing is not.
    const long = `${A} Do it every time, without exception, each and every time.`
    expect(why(one([1], A))).toContain('frees no room')
    expect(readCompact(one([1], A), [{ text: long, from: 'x' }], new Set([1])).kind === 'read').toBe(true)
    expect(why(one([3], OWN.slice(0, 10)))).toContain('the user wrote')
  })
  it('an answer cut off by its token limit keeps the edits written out whole before the cut', () => {
    const cut = `{"edits": [${JSON.stringify({ lines: [1, 2], text: MERGED })}, {"lines": [3], "text": "My own rule: never pi`
    expect(readCompact(cut, lines, both)).toEqual({ kind: 'read', edits: [{ lines: [1, 2], text: MERGED }], refused: [] })
  })
  it('three lines on one subject become one general rule that drops their examples; a line in another language is refused', () => {
    const three = [{ text: L1, from: 'x' }, { text: L2, from: 'x' }, { text: L3, from: 'x' }]
    expect(readCompact(one([1, 2, 3], GENERAL), three, new Set([1, 2, 3]))).toEqual({ kind: 'read', edits: [{ lines: [1, 2, 3], text: GENERAL }], refused: [] })
    // Test data: the general rule in Chinese, escaped.
    const zh = '\u544a\u8bc9\u7528\u6237\u67d0\u4e8b\u5728\u7b49\u4ed6\u4e4b\u524d\uff0c\u5148\u67e5\u5b9e\u65f6\u72b6\u6001\uff0c\u5e76\u8bf4\u660e\u67e5\u7684\u65f6\u95f4\u3002'
    expect(readCompact(one([1, 2, 3], zh), three, new Set([1, 2, 3]))).toMatchObject({ refused: [{ why: 'the lines are in another language than the rewrite' }] })
    // More lines than one edit may join.
    const many = Array.from({ length: COMPACT_EDIT_LINES_MAX + 1 }, (_, i) => ({ text: `${L1} (${i})`, from: 'x' }))
    expect(readCompact(one(many.map((_, i) => i + 1), GENERAL), many, new Set(many.map((_, i) => i + 1)))).toMatchObject({ edits: [] })
  })

  // 2026-11-30 review: the together-ratio alone let an edit name six lines and restate one, deleting five.
  it('an edit that names lines its new line says nothing of is a deletion, refused (Chinese too)', () => {
    const others = ['Run the phone layout tests before a release ships.', 'Name the plan page in every card you post.', 'Quote his words exactly when you cite him.', 'Keep a decision card to one question only.', 'Close the thread he acknowledged at once.']
    const six = [L1, ...others].map((text) => ({ text, from: 'x' }))
    const all = new Set([1, 2, 3, 4, 5, 6])
    expect(readCompact(one([1, 2, 3, 4, 5, 6], A), six, all)).toMatchObject({ edits: [], refused: [{ why: 'the rewrite says nothing of line 2' }] })
    expect(readCompact(one([1], A), six, all)).toMatchObject({ edits: [{ lines: [1], text: A }] })
    // Test data: Chinese lines (a rule with its incident, a second rule, an unrelated one) and their general rule, escaped.
    const zh1 = '\u5411\u7528\u6237\u5217\u5f85\u5b9a\u4e8b\u9879\u524d\uff0c\u5148\u67e5\u5b83\u7684\u5b9e\u65f6\u72b6\u6001\uff1a11\u670824\u65e5\u7b80\u62a5\u628a\u5df2\u5408\u5e76\u7684\u6539\u52a8\u5217\u6210\u5f85\u529e\u3002'
    const zh2 = '\u5df2\u7ecf\u95ee\u8fc7\u4e14\u6ca1\u6709\u53d8\u5316\u7684\uff0c\u4e0d\u8981\u91cd\u590d\u63d0\u3002'
    const zhOther = '\u6d4b\u8bd5\u524d\u5148\u8dd1\u624b\u673a\u5e03\u5c40\u68c0\u67e5\u3002'
    const zhGeneral = '\u5411\u7528\u6237\u5217\u4e8b\u9879\u524d\u5148\u67e5\u5b9e\u65f6\u72b6\u6001\uff0c\u6ca1\u6709\u53d8\u5316\u7684\u4e0d\u8981\u91cd\u590d\u63d0\u3002'
    const zh = [zh1, zh2, zhOther].map((text) => ({ text, from: 'x' }))
    expect(readCompact(one([1, 2], zhGeneral), zh, new Set([1, 2, 3]))).toMatchObject({ edits: [{ lines: [1, 2] }] })
    expect(readCompact(one([1, 2, 3], zhGeneral), zh, new Set([1, 2, 3]))).toMatchObject({ edits: [], refused: [{ why: 'the rewrite says nothing of line 3' }] })
  })

  it('the prompts ask for general rules, and the check refuses only a rule acted against or joined to another subject', () => {
    expect(COMPACT_SYSTEM).toContain('ONE general rule')
    expect(COMPACT_SYSTEM).toContain('drop the incident\'s detail, examples, dates, names and numbers')
    expect(COMPACT_SYSTEM).not.toMatch(/losing nothing|Every point/)
    expect(COMPACT_CHECK_SYSTEM).toContain('would act AGAINST what an old line tells them to do')
    expect(COMPACT_CHECK_SYSTEM).toContain('nor is one lesser step of an old line that the general line no longer states')
    // 2026-12-12 audit: a line said shorter dropped five steps of one rule (who sees it first, one screen at a time).
    expect(COMPACT_CHECK_SYSTEM).toContain('drops two or more of the steps or orders that line sets')
  })

  it('several edits of one answer are each checked, and a line is in one edit only', () => {
    const four = [...lines.slice(0, 2), { text: A.replace('the user', 'him'), from: 'x' }, { text: B.replace('the user', 'him'), from: 'x' }]
    const r = readCompact(JSON.stringify({ edits: [{ lines: [1, 2], text: MERGED }, { lines: [2, 3], text: MERGED }, { lines: [3, 4], text: MERGED.replace('the user', 'him') }] }), four, new Set([1, 2, 3, 4]))
    expect(r.kind === 'read' && r.edits.map((m) => m.lines)).toEqual([[1, 2], [3, 4]])
    expect(r.kind === 'read' && r.refused[0]?.why).toContain('another edit')
  })
})

describe('a full guidance with lessons waiting', () => {
  it('merges two of its own lines into one, keeps the user\'s line, and says it in the day record (the undo)', async () => {
    const all = [{ text: A, from: 'x' }, ...Array.from({ length: 22 }, (_, i) => ({ text: filler(i), from: 'x' })), { text: B, from: 'x' }, { text: OWN }]
    await writeLines(all)
    expect(guidanceRoomLeft('Marina VP', all.map((l) => l.text))).toBeLessThan(200)
    const asked: string[] = []
    const checked: string[] = []
    const callModel = async (system: string, user: string, _n?: string, opts?: { maxTokens?: number }) => {
      if (system === COMPACT_CHECK_SYSTEM) { checked.push(user); return '{"limits":[],"lost":[]}' }
      expect(system).toBe(COMPACT_SYSTEM)
      expect(opts?.maxTokens).toBe(COMPACT_MAX_TOKENS)
      asked.push(user)
      const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2 // the line's number in the prompt
      return JSON.stringify({ edits: [{ lines: [n(A), n(B)], text: MERGED }] })
    }
    const freed = await compactGuidance(vp, 'Marina VP', 5, { callModel }, NOW)
    expect(freed).toBe(1)
    // The second call names lines no longer there: it makes no edit, and the pass ends there.
    expect(asked).toHaveLength(2)
    expect(checked).toHaveLength(1)
    expect(asked[0]).toContain(`${OWN} (kept as it is)`)
    expect(asked[0]).toMatch(/NEEDED: at least \d+ characters fewer/)
    expect(checked[0]).toContain(`OLD: ${A}`)
    expect(checked[0]).toContain(`NEW: ${MERGED}`)
    const texts = (await readGuidance(vp.id)).map((l) => l.text)
    expect(texts).toContain(MERGED)
    expect(texts).not.toContain(A)
    expect(texts).not.toContain(B)
    expect(texts).toContain(OWN)
    const s = await readReflectionState(vp.id, NOW)
    expect(s.compacts?.freed).toBeGreaterThanOrEqual(1)
    // The old lines live on in the new one: deleting it deletes them too (review of 57063edbcd).
    const key = (t: string) => s.mergedLessons?.find((m) => m.lesson === normalizeForQuote(t))?.line
    expect(key(A)).toBe(normalizeForQuote(MERGED))
    expect(key(B)).toBe(normalizeForQuote(MERGED))
    expect(s.written).toContain(normalizeForQuote(MERGED))
    expect(s.written).not.toContain(normalizeForQuote(A))
    const md = await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8')
    expect(md).toContain('2 lines said as one rule')
    expect(md).toContain(A)
  })

  it(`spends at most ${COMPACT_CALLS_PER_DAY_MAX} calls a day, and none with room left, or with the list inside the room and no lesson waiting`, async () => {
    let calls = 0
    const bad = async () => { calls++; return 'no json' }
    // Inside the room but under the headroom: only a waiting lesson asks for room.
    const fits: string[] = []
    while (guidanceRoomLeft('Marina VP', [...fits, filler(fits.length)]) >= 0) fits.push(filler(fits.length))
    expect(guidanceRoomLeft('Marina VP', fits)).toBeLessThan(COMPACT_ROOM_MIN)
    await writeLines(fits.map((text) => ({ text, from: 'x' })))
    expect(await compactGuidance(vp, 'Marina VP', 0, { callModel: bad }, NOW)).toBe(0)
    expect(calls).toBe(0)
    await writeLines([{ text: A, from: 'x' }])
    expect(await compactGuidance(vp, 'Marina VP', 3, { callModel: bad }, NOW)).toBe(0)
    expect(calls).toBe(0)
    await writeLines(Array.from({ length: 24 }, (_, i) => ({ text: filler(i), from: 'x' })))
    // A call that makes no edit ends its pass: one call a pass, up to the day's calls.
    await compactGuidance(vp, 'Marina VP', 3, { callModel: bad }, NOW)
    expect(calls).toBe(1)
    for (let i = 0; i < COMPACT_CALLS_PER_DAY_MAX + 3; i++) await compactGuidance(vp, 'Marina VP', 3, { callModel: bad }, NOW)
    expect(calls).toBe(COMPACT_CALLS_PER_DAY_MAX)
  })

  it('with no lesson waiting, a list over the room comes down until it fits, at most the day\'s calls', async () => {
    await writeLines(Array.from({ length: 30 }, (_, i) => ({ text: filler(i), from: 'x' })))
    let edits = 0
    let checks = 0
    // Each call says two of the long lines as one short rule.
    const callModel = async (system: string, user: string) => {
      if (system === COMPACT_CHECK_SYSTEM) { checks++; return '{"limits":[],"lost":[]}' }
      edits++
      const nums = user.split('\n').flatMap((l) => (/^\d+\. Rule \d+: .*link the plan page/.test(l) ? [Number(l.split('.')[0])] : [])).slice(0, 2)
      return JSON.stringify({ edits: [{ lines: nums, text: `Rule ${100 + edits}: keep every card short and put the recommendation first.` }] })
    }
    expect(await compactGuidance(vp, 'Marina VP', 0, { callModel }, NOW)).toBe(COMPACT_CALLS_PER_DAY_MAX)
    expect(edits).toBe(COMPACT_CALLS_PER_DAY_MAX)
    expect(checks).toBe(COMPACT_CALLS_PER_DAY_MAX)
    const left = (await readGuidance(vp.id)).map((l) => l.text)
    expect(left).toHaveLength(30 - COMPACT_CALLS_PER_DAY_MAX)
    // Still over: the next pass today makes no call; tomorrow's does, and stops once the list fits (room >= 0, no headroom asked).
    expect(guidanceRoomLeft('Marina VP', left)).toBeLessThan(0)
    expect(await compactGuidance(vp, 'Marina VP', 0, { callModel }, NOW)).toBe(0)
    expect(edits).toBe(COMPACT_CALLS_PER_DAY_MAX)
    const made = await compactGuidance(vp, 'Marina VP', 0, { callModel }, NOW + 24 * 3600_000)
    const room = guidanceRoomLeft('Marina VP', (await readGuidance(vp.id)).map((l) => l.text))
    expect(room).toBeGreaterThanOrEqual(0)
    expect(room).toBeLessThan(COMPACT_ROOM_MIN)
    expect(edits).toBe(COMPACT_CALLS_PER_DAY_MAX + made)
  })

  it(`with a lesson waiting, a file at ${GUIDANCE_LINES_MAX} lines is made a line shorter even with room left`, async () => {
    const words = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'hollow', 'inlet', 'jetty', 'knoll', 'larch', 'marsh', 'nectar', 'oasis', 'prairie']
    const short = words.map((w) => ({ text: `Keep the ${w} card short and name its plan page.`, from: 'x' }))
    await writeLines(short)
    expect(guidanceRoomLeft('Marina VP', short.map((l) => l.text))).toBeGreaterThanOrEqual(COMPACT_ROOM_MIN)
    let calls = 0
    const callModel = async (system: string, user: string) => {
      if (system === COMPACT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      calls++
      expect(user).toMatch(/NEEDED: at least \d+ lines? fewer/)
      // Each call joins two lines not yet rewritten: a line an edit just made is kept as it is (2026-12-09 audit).
      const at = calls === 1 ? [1, 2] : [2, 3]
      return JSON.stringify({ edits: [{ lines: at, text: `Keep each card short and name its plan page, ${['one', 'two', 'three'][calls - 1]}.` }] })
    }
    // Nothing waits: the line count alone asks for nothing.
    expect(await compactGuidance(vp, 'Marina VP', 0, { callModel }, NOW)).toBe(0)
    expect(calls).toBe(0)
    expect(await compactGuidance(vp, 'Marina VP', 1, { callModel }, NOW)).toBe(2)
    expect(calls).toBe(2)
    expect(await readGuidance(vp.id)).toHaveLength(GUIDANCE_LINES_MAX - 1)
  })

  it('a list over the room comes down with no lesson waiting: three lines become one general rule in place of the first', async () => {
    const all = [{ text: L1, from: 'x' }, ...Array.from({ length: 12 }, (_, i) => ({ text: filler(i), from: 'x' })), { text: L2, from: 'x' }, { text: L3, from: 'x' }, { text: OWN }]
    await writeLines(all)
    expect(guidanceRoomLeft('Marina VP', all.map((l) => l.text))).toBeLessThan(0)
    const asked: string[] = []
    const callModel = async (system: string, user: string) => {
      if (system === COMPACT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      asked.push(user)
      const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2
      return JSON.stringify({ edits: [{ lines: [n(L1), n(L2), n(L3)], text: GENERAL }] })
    }
    expect(await compactGuidance(vp, 'Marina VP', 0, { callModel }, NOW)).toBe(1)
    // The first call made the edit; the second named lines no longer there, made none, and ended the pass.
    expect(asked).toHaveLength(2)
    const texts = (await readGuidance(vp.id)).map((l) => l.text)
    expect(texts[0]).toBe(GENERAL)
    expect(texts).not.toContain(L2)
    expect(texts).not.toContain(L3)
    expect(texts).toHaveLength(all.length - 2)
    expect(texts.at(-1)).toBe(OWN)
    const s = await readReflectionState(vp.id, NOW)
    for (const t of [L1, L2, L3]) expect(s.mergedLessons?.find((m) => m.lesson === normalizeForQuote(t))?.line).toBe(normalizeForQuote(GENERAL))
    const md = await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8')
    expect(md).toContain('Guidance made room to fit what the sessions read: 3 lines said as one rule')
    expect(md).toContain(L2)
  })

  it('a list the user\'s own lines fill spends no call', async () => {
    await writeLines([...Array.from({ length: 12 }, (_, i) => ({ text: filler(i) })), { text: A, from: 'x' }])
    let calls = 0
    expect(await compactGuidance(vp, 'Marina VP', 3, { callModel: async () => { calls++; return 'no json' } }, NOW)).toBe(0)
    expect(await compactGuidance(vp, 'Marina VP', 0, { callModel: async () => { calls++; return 'no json' } }, NOW)).toBe(0)
    expect(calls).toBe(0)
  })

  it('a call that fails gives the day\'s call back and ends the pass (2026-11-28: four failed calls on a loaded Mac spent the day)', async () => {
    await writeLines(Array.from({ length: 24 }, (_, i) => ({ text: filler(i), from: 'x' })))
    let calls = 0
    const down = async () => { calls++; throw new Error('model call timed out') }
    for (let i = 0; i < COMPACT_CALLS_PER_DAY_MAX + 2; i++) expect(await compactGuidance(vp, 'Marina VP', 3, { callModel: down }, NOW)).toBe(0)
    // One call a pass, and none of them spent: the day's calls are all still there for an answer.
    expect(calls).toBe(COMPACT_CALLS_PER_DAY_MAX + 2)
    expect((await readReflectionState(vp.id, NOW)).compacts).toMatchObject({ count: 0 })
    let after = 0
    for (let i = 0; i < COMPACT_CALLS_PER_DAY_MAX + 2; i++) await compactGuidance(vp, 'Marina VP', 3, { callModel: async () => { after++; return 'no json' } }, NOW)
    expect(after).toBe(COMPACT_CALLS_PER_DAY_MAX)
  })

  it('a pair the rule check refused is named, with its reason, in the next call (the next pass)', async () => {
    await writeLines([{ text: A, from: 'x' }, ...Array.from({ length: 22 }, (_, i) => ({ text: filler(i), from: 'x' })), { text: B, from: 'x' }])
    const asked: string[] = []
    const callModel = async (_s: string, user: string) => {
      asked.push(user)
      const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2
      return JSON.stringify({ edits: [{ lines: [n(A), n(B)], text: UNRELATED }] })
    }
    await compactGuidance(vp, 'Marina VP', 2, { callModel }, NOW)
    expect(asked).toHaveLength(1)
    await compactGuidance(vp, 'Marina VP', 2, { callModel }, NOW)
    expect(asked).toHaveLength(2)
    expect(asked[0]).not.toContain('REFUSED BEFORE')
    expect(asked[1]).toContain('REFUSED BEFORE:')
    expect(asked[1]).toContain(A.slice(0, 40))
    expect(asked[1]).toContain('is not drawn from the old lines')
  })

  it('an edit the check call says loses a point is not made, and is named next time; an unreadable check makes none', async () => {
    const all = [{ text: A, from: 'x' }, ...Array.from({ length: 22 }, (_, i) => ({ text: filler(i), from: 'x' })), { text: B, from: 'x' }]
    for (const check of ['{"limits":[],"lost":[1],"why":{"1":"the when-you-checked part"}}', 'not json']) {
      await fs.rm(WALNUT_HOME, { recursive: true, force: true })
      await writeLines(all)
      const asked: string[] = []
      const callModel = async (system: string, user: string) => {
        if (system === COMPACT_CHECK_SYSTEM) return check
        asked.push(user)
        const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2
        return JSON.stringify({ edits: [{ lines: [n(A), n(B)], text: MERGED }] })
      }
      expect(await compactGuidance(vp, 'Marina VP', 2, { callModel }, NOW)).toBe(0)
      expect(await compactGuidance(vp, 'Marina VP', 2, { callModel }, NOW)).toBe(0)
      expect(asked).toHaveLength(2)
      expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(A)
      if (check !== 'not json') expect(asked[1]).toContain('it loses the when-you-checked part')
    }
    expect(readEditCheck('{"limits":[],"lost":[2]}', [1, 2, 3].map((n) => ({ old: [`old ${n}`], text: `new ${n}` })))).toEqual(new Map([[2, 'it loses a point of a line']]))
    // A loss that names no edit is still a loss said: the answer is not read as a pass.
    for (const lost of [[2, 9], ['1'], [{ edit: 1 }]]) expect(readEditCheck(JSON.stringify({ limits: [], lost }), [1, 2, 3].map((n) => ({ old: [`old ${n}`], text: `new ${n}` })))).toBeNull()
    // An answer that names no limits, or a limit of no edit, was not the check: no edit is made on it.
    const one = [{ old: ['Never ring the bell; paint the pier.'], text: 'Paint the pier, no bell.' }]
    expect(readEditCheck('{"lost":[]}', one)).toBeNull()
    expect(readEditCheck('{"limits":[{"edit":4,"limit":"Never ring the bell","kept":"no bell"}],"lost":[]}', one)).toBeNull()
    // A limit is kept only by words that stand in the new line, whatever `lost` says.
    expect(readEditCheck('{"limits":[{"edit":1,"limit":"Never ring the bell","kept":"no bell"}],"lost":[]}', one)).toEqual(new Map())
    for (const kept of ['never ring it', '', null]) expect(readEditCheck(JSON.stringify({ limits: [{ edit: 1, limit: 'Never ring the bell', kept }], lost: [] }), one)).toEqual(new Map([[1, 'the rewrite drops a limit: "Never ring the bell"']]))
  })

  it('a new line the step check holds is not written', async () => {
    await writeLines([{ text: A, from: 'x' }, ...Array.from({ length: 22 }, (_, i) => ({ text: filler(i), from: 'x' })), { text: B, from: 'x' }])
    const callModel = async (system: string, user: string) => {
      if (system === COMPACT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2
      return JSON.stringify({ edits: [{ lines: [n(A), n(B)], text: MERGED }] })
    }
    const checkStep = async (t: string) => (t === MERGED ? { steps: ['user_account' as const], why: 'x', by: 'model' as const } : { steps: [], why: '', by: 'model' as const })
    expect(await compactGuidance(vp, 'Marina VP', 2, { callModel, checkStep }, NOW)).toBe(0)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(A)
  })

  it('a node is not asked to tidy on a day the reflection made room itself', async () => {
    await writeLines(Array.from({ length: 24 }, (_, i) => ({ text: filler(i), from: 'x' })))
    const day = localDate(NOW)
    const f = reflectionDayJsonOf(vp.id, day)
    await fs.mkdir(path.dirname(f), { recursive: true })
    await fs.writeFile(f, JSON.stringify({ schemaVersion: 1, nodeId: vp.id, nodeName: 'Marina VP', date: day, entries: [{
      at: new Date(NOW - 3600_000).toISOString(), signal: 'frustration', task: { id: 'w-1', title: 'x' }, corrected: 'sent', rule: { kind: 'none', text: 'not added (day_full): Name the plan page in every card.' },
      finding: { kind: 'other', session_quote: 's', user_quote: 'where is the plan', rule_quote: '', what_went_wrong: 'w', correct_action: 'c', already_fixed: false, correction: 'c', guidance: 'Name the plan page in every card.', same_as: 0, skill: null },
    }] }))
    let sent = 0
    const d = { send: async () => { sent++; return true } }
    // The control: with no room made today, the node is asked.
    expect(await askTidy(vp, 'Marina VP', d, NOW)).toBe(true)
    await updateReflectionState(vp.id, (s) => { delete s.tidyAsked; s.compacts = { date: day, count: 1, freed: 1 } }, NOW)
    expect(await askTidy(vp, 'Marina VP', d, NOW)).toBe(false)
    expect(sent).toBe(1)
  })
})

// 2026-11-30 review: two lines that read the same matched one row, so the edit read as 'gone' forever, and a
// line the user wrote could be taken for a reflection line of the same text.
describe('lines replaced in the file', () => {
  const NEW = 'Check what waits on the user live before you list it.'
  it('two lines that read the same are two rows, and the user\'s line of the same text is never taken', async () => {
    await writeLines([{ text: A, from: 'x' }, { text: A.toUpperCase(), from: 'x' }, { text: A }, { text: B, from: 'x' }])
    const lines = await readGuidance(vp.id)
    expect(await replaceGuidanceLines(vp.id, 'Marina VP', [lines[0]!, lines[1]!], { text: NEW, from: 'x', date: '2026-11-20' })).toBe('replaced')
    const after = await readGuidance(vp.id)
    expect(after.map((l) => l.text)).toEqual([NEW, A, B])
    // The line left with A's text is the user's own (no source note): untouched.
    expect(after[1]).toEqual({ text: A })
    // Asked for the reflection's line of that text again: it is gone, and his line is not taken for it.
    expect(await replaceGuidanceLines(vp.id, 'Marina VP', [lines[0]!], { text: 'Another rule.', from: 'x', date: '2026-11-20' })).toBe('gone')
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([NEW, A, B])
  })

  it('a new line that reads as another line already there is refused, and the edit is named with why next time', async () => {
    await writeLines([{ text: A, from: 'x' }, { text: B, from: 'x' }, { text: MERGED, from: 'x' }])
    const lines = await readGuidance(vp.id)
    expect(await replaceGuidanceLines(vp.id, 'Marina VP', [lines[0]!, lines[1]!], { text: ` ${MERGED.toUpperCase()}`, from: 'x', date: '2026-11-20' })).toBe('exists')
    expect(await readGuidance(vp.id)).toEqual(lines)
    // Through a compaction: not written, not the reflection's, and the next call hears it.
    const all = [{ text: A, from: 'x' }, ...Array.from({ length: 12 }, (_, i) => ({ text: filler(i), from: 'x' })), { text: B, from: 'x' }, { text: MERGED, from: 'x' }]
    await writeLines(all)
    await updateReflectionState(vp.id, (s) => { s.written = [] }, NOW)
    const asked: string[] = []
    const callModel = async (system: string, user: string) => {
      if (system === COMPACT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      asked.push(user)
      const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2
      return JSON.stringify({ edits: [{ lines: [n(A), n(B)], text: MERGED }] })
    }
    expect(await compactGuidance(vp, 'Marina VP', 0, { callModel }, NOW)).toBe(0)
    expect(asked).toHaveLength(1)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual(all.map((l) => l.text))
    expect((await readReflectionState(vp.id, NOW)).written).not.toContain(normalizeForQuote(MERGED))
    await compactGuidance(vp, 'Marina VP', 0, { callModel }, NOW)
    expect(asked[1]).toContain('the new line reads as another line already in the list')
  })
})
