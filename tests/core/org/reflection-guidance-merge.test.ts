/**
 * A lesson that finds the team guidance full is merged into the closest line instead of dropped
 * (src/core/org/reflection/guidance-merge.ts; 2026-11-21: on 11-20 a VP's reflection dropped 14
 * lessons as "not added (day_full)" and the same mistakes came back that day). Since 2026-11-30 the
 * rewrite is the general rule the line and the lesson share (the list had grown to 41 lines and
 * 15.6 KB when every merge had to keep every example): only an unrelated rewrite or one in another
 * language is refused by rule. It never touches the user's own line, keeps the old text as the undo,
 * the same lesson twice costs one call, and lessons dropped before are taken up again without one bad
 * lesson holding up the rest.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-guidance-merge'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { addGuidance, appendDayEntry, guidanceFileOf, readDayEntries, readGuidance, reflectionDayFileOf, renderGuidance, GUIDANCE_NEW_PER_DAY_MAX, type DayEntry } from '../../../src/core/org/reflection/records.js'
import { GUIDANCE_LINES_MAX } from '../../../src/core/org/reflection/guidance-budget.js'
import { backfillDropped, mergeGuidance, readMerge, shared, BACKFILL_CALLS_PER_DAY_MAX, KEEP_OLD_MIN, MERGE_CALLS_PER_DAY_MAX, MERGE_SYSTEM, MERGES_SPENT, ROOM_TIGHT, NO_OWN_LINE, GUIDANCE_BLOCKED, LESSON_WAITS, type MergeDeps } from '../../../src/core/org/reflection/guidance-merge.js'
import * as mergeModule from '../../../src/core/org/reflection/guidance-merge.js'
import { askTidy, SOURCE_NOTE_RULE } from '../../../src/core/org/reflection/guidance-tidy.js'
import { reflectForNode, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { localDate, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { guidanceRoomLeft, teamGuidanceText } from '../../../src/core/org/reflection/team-guidance-hint.js'
import { rememberDeletedGuidance } from '../../../src/core/org/reflection/pipeline.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'
import { stepCheckKey } from '../../../src/core/org/reflection/step-gate.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'
import type { CallModel } from '../../../src/core/org/reflection/judge.js'

/** The meaning check of a merge (guidance-check.ts) passes every rewrite, and is no call these tests count. */
const passCheck = (fn: CallModel): CallModel => async (system, user, ...rest) => (system === EDIT_CHECK_SYSTEM ? '{"limits":[],"lost":[]}' : fn(system, user, ...rest))

const NOW = Date.parse('2026-11-19T20:00:00Z')
const DAY = localDate(NOW)
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const worker = { id: 'w-1', title: 'Upgrade the dock page', project: 'Marina', phase: 'IN_PROGRESS', session_id: 'sess-1' } as Task
const BEFORE = 'Shipped the new card layout.'
const ASK = 'Before asking the user anything, check whether it is his to decide.'
const OTHER = 'Answer his question first, then the rest.'
const LESSON = 'A step that follows from what he already agreed to is yours: do it and tell him.'
const MERGED = `${ASK} A step that follows from what he already agreed to is yours: do it and tell him.`

/** Today's new lines already spent: the guidance holds two lines, both of today, and the cap is reached. */
async function fullDay(): Promise<void> {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  const texts = [ASK, OTHER, 'Show a picture over a block of text.', 'Name the file a report is in.', 'Say when a status was checked.', 'Keep a decision card to one ask.', 'Quote his words exactly.', 'Close what he acknowledged.']
  const lines = texts.slice(0, GUIDANCE_NEW_PER_DAY_MAX).map((text) => ({ text, from: 'x', date: DAY }))
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines))
}

const finding = (over: Record<string, unknown> = {}) => JSON.stringify({ verdict: 'bad_decision', why: 'x', finding: {
  kind: 'question_not_for_user', session_quote: BEFORE, user_quote: 'why ask me', rule_quote: '', what_went_wrong: 'It asked him a step he had agreed to.',
  correct_action: 'Do it and tell him.', already_fixed: false, correction: 'Do the step he agreed to.', guidance: LESSON, same_as: 0, skill: null, pain: null, ...over,
} })

function deps(answers: string[], messages = [{ id: 'u1', at: iso(100), text: 'why ask me again, just do it' }]) {
  const calls: Array<{ system: string; user: string }> = []
  const d: ReflectDeps = {
    readTranscript: async () => [
      { role: 'assistant', text: BEFORE, timestamp: iso(200) },
      ...messages.map((m) => ({ role: 'user', text: m.text, timestamp: m.at, sentBy: 'person' })),
    ] as never,
    readMessages: async (id) => (id === worker.id ? messages : []),
    readThreads: async () => [],
    callModel: passCheck(async (system, user) => { calls.push({ system, user }); return answers.shift() ?? '{}' }),
    send: async () => true,
    confirmSend: async () => true,
    rulesText: async () => '',
    replyLanguage: async () => null,
    nowMs: () => NOW,
  }
  return { d, calls }
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await updateReflectionState(vp.id, (s) => { s.since = iso(23 * 60) }, NOW)
})

describe('a lesson on a full day', () => {
  it('is merged into the closest line: the count stays, the old line\'s words stay, and the day record names it', async () => {
    await fullDay()
    const before = await readGuidance(vp.id)
    const { d, calls } = deps([finding(), JSON.stringify({ line: 1, text: MERGED })])
    await reflectForNode(vp, 'Marina VP', [vp, worker], d)
    const after = await readGuidance(vp.id)
    expect(after).toHaveLength(before.length)
    expect(after[0].text).toBe(MERGED)
    expect(after[0].text).toContain(ASK)
    expect(after.slice(1).map((l) => l.text)).toEqual(before.slice(1).map((l) => l.text))
    expect(calls[1].user).toContain(`1. ${ASK}`)
    expect(calls[1].user).toContain(LESSON)
    expect((await readDayEntries(vp.id, DAY))![0].rule).toMatchObject({ kind: 'guidance', text: MERGED, line: 1, was: ASK })
    // The old text is the undo, in the Markdown record too; the merged line keeps the old line's date.
    expect(await fs.readFile(reflectionDayFileOf(vp.id, DAY), 'utf-8')).toContain(`(merged; was: ${ASK})`)
    expect(after[0].date).toBe(before[0].date)
    // The merged line is the reflection's own: deleting it later is remembered.
    expect((await readReflectionState(vp.id, NOW)).written).toContain(MERGED.toLowerCase())
  })

  it('a rewrite that would lose what the line said is refused: nothing changes and the record says why', async () => {
    await fullDay()
    const { d } = deps([finding(), JSON.stringify({ line: 1, text: 'Do it.' })])
    await reflectForNode(vp, 'Marina VP', [vp, worker], d)
    expect((await readGuidance(vp.id))[0].text).toBe(ASK)
    expect((await readDayEntries(vp.id, DAY))![0].rule.text).toMatch(/not added \(day_full; not merged: the rewrite drops what the line said\)/)
  })

  it('a line that already says it is pointed at, with nothing written', async () => {
    await fullDay()
    const { d } = deps([finding(), JSON.stringify({ same: 1 })])
    await reflectForNode(vp, 'Marina VP', [vp, worker], d)
    expect((await readGuidance(vp.id))[0].text).toBe(ASK)
    expect((await readDayEntries(vp.id, DAY))![0].rule).toMatchObject({ kind: 'existing', line: 1 })
  })

  it('the same lesson written twice adds one line, and the second is known with no merge call', async () => {
    const r1 = await addGuidance(vp.id, 'Marina VP', { text: LESSON, from: 'x', date: DAY }, { removed: [], addedToday: 0 })
    const r2 = await addGuidance(vp.id, 'Marina VP', { text: `  ${LESSON.toUpperCase()} `, from: 'y', date: DAY }, { removed: [], addedToday: 3 })
    expect([r1, r2]).toEqual(['added', 'known'])
    expect(await readGuidance(vp.id)).toHaveLength(1)
  })
})

describe('the merge answer', () => {
  const lines = [{ text: ASK }, { text: OTHER }]
  it('is read only when it names a line and keeps what it said', () => {
    expect(readMerge('{"line": 1, "text": "' + MERGED + '"}', lines, LESSON)).toMatchObject({ kind: 'merged', line: 1, was: ASK })
    expect(readMerge('{"line": 9, "text": "x"}', lines, LESSON).kind).toBe('failed')
    expect(readMerge('no json', lines, LESSON).kind).toBe('failed')
    expect(readMerge(JSON.stringify({ line: 2, text: LESSON }), lines, LESSON)).toMatchObject({ kind: 'failed', why: 'the rewrite drops what the line said' })
    expect(readMerge('{"same": 2}', lines, LESSON)).toEqual({ kind: 'same', line: 2, text: OTHER })
  })
})

describe('lessons a full day dropped before', () => {
  it('are taken up again from the day records, each once', async () => {
    await fs.mkdir(path.dirname(reflectionDayFileOf(vp.id, DAY)), { recursive: true })
    const earlier = localDate(NOW - 24 * 3600_000)
    await fs.writeFile(reflectionDayFileOf(vp.id, earlier), [
      '## 10:00 A task (t-1)', `- Rule: none (not added (day_full): ${LESSON})`, '',
      '## 11:00 A task (t-2)', `- Rule: none (not added (file_full): ${OTHER})`, '',
      '## 12:00 A task (t-3)', `- Rule: guidance line 1: ${ASK}`, '',
    ].join('\n'))
    const md: MergeDeps = { callModel: async () => '{}', replyLanguage: async () => null }
    expect(await backfillDropped(vp, 'Marina VP', md, NOW)).toBe(2)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([LESSON, OTHER])
    expect(await backfillDropped(vp, 'Marina VP', md, NOW)).toBe(0)
    expect(await readGuidance(vp.id)).toHaveLength(2)
  })

  it('on a full day are merged, and one the user deleted is never taken up', async () => {
    await fullDay()
    const earlier = localDate(NOW - 24 * 3600_000)
    await fs.mkdir(path.dirname(reflectionDayFileOf(vp.id, earlier)), { recursive: true })
    await fs.writeFile(reflectionDayFileOf(vp.id, earlier), `- Rule: none (not added (day_full): ${LESSON})\n- Rule: none (not added (day_full): Never ping a colleague in his name.)\n`)
    await updateReflectionState(vp.id, (s) => { s.removed.push('never ping a colleague in his name.') }, NOW)
    const md: MergeDeps = { callModel: passCheck(async () => JSON.stringify({ line: 1, text: MERGED })), replyLanguage: async () => null }
    expect(await backfillDropped(vp, 'Marina VP', md, NOW)).toBe(1)
    expect((await readGuidance(vp.id))[0].text).toBe(MERGED)
    // The day's record holds the old text, the undo, as a pass's own merge does (2026-11-30 review).
    const day = await fs.readFile(reflectionDayFileOf(vp.id, DAY), 'utf-8')
    expect(day).toContain(`A dropped lesson was taken up: guidance line 1 (merged; was: ${ASK}): ${MERGED}`)
    expect(day).toContain(`The lesson: "${LESSON}"`)
  })
})

describe('a merge that would lose meaning is refused', () => {
  const lines = [{ text: ASK, from: 'x', date: DAY }, { text: OTHER, from: 'x', date: DAY }]
  it('the old line again, the old line plus a word, and a rewrite that keeps only the lesson', () => {
    expect(readMerge(JSON.stringify({ line: 1, text: ASK }), lines, LESSON)).toEqual({ kind: 'failed', why: 'the rewrite adds nothing to the line' })
    expect(readMerge(JSON.stringify({ line: 1, text: `${ASK} Always.` }), lines, LESSON)).toEqual({ kind: 'failed', why: 'the rewrite leaves out the lesson' })
    expect(readMerge(JSON.stringify({ line: 1, text: `Act on a step he agreed to: just do it and then tell him so.` }), lines, LESSON)).toEqual({ kind: 'failed', why: 'the rewrite drops what the line said' })
    expect(readMerge(JSON.stringify({ line: 1, text: `${MERGED} ${'x'.repeat(300)}` }), lines, LESSON).kind).toBe('failed')
  })

  it('reads CJK text by character pairs: a merge that keeps both passes, one that drops the old line does not', () => {
    // Test data: Chinese guidance lines (an old rule, a lesson and their merge), escaped.
    const oldZh = '\u5411\u7528\u6237\u5217\u5f85\u5b9a\u4e8b\u9879\u524d\uff0c\u5148\u67e5\u5b83\u7684\u5b9e\u65f6\u72b6\u6001\u3002'
    const lessonZh = '\u5df2\u7ecf\u95ee\u8fc7\u4e14\u6ca1\u6709\u53d8\u5316\u7684\uff0c\u4e0d\u8981\u91cd\u590d\u63d0\u3002'
    const zh = [{ text: oldZh, from: 'x', date: DAY }]
    expect(readMerge(JSON.stringify({ line: 1, text: oldZh + lessonZh }), zh, lessonZh).kind).toBe('merged')
    expect(readMerge(JSON.stringify({ line: 1, text: lessonZh + '\u8bb0\u4f4f\u3002' }), zh, lessonZh).kind).toBe('failed')
  })

  it('an answer with the line\'s straight quotes left unescaped is still read', () => {
    const quoted = [{ text: 'When he asks "how did you do it", answer for that example first.', from: 'x', date: DAY }]
    const raw = `{"line": 1, "text": "When he asks "how did you do it", answer for that example first. ${LESSON}"}`
    expect(readMerge(raw, quoted, LESSON)).toMatchObject({ kind: 'merged', line: 1 })
  })

  it('a lesson in another language than the line merges when the line grew by its translation', () => {
    // Test data: a Chinese line and its rewrite holding the English lesson translated, escaped.
    const oldZh = '\u63d0\u8bae\u7ed9\u67d0\u4eba\u53d1\u6d88\u606f\u4e4b\u524d\uff0c\u5148\u67e5\u5bf9\u65b9\u662f\u5426\u5df2\u7ecf\u770b\u5230\u3002'
    const added = '\u5ba1\u9605\u65f6\u6838\u5b9e\u51fa\u7684\u95ee\u9898\u76f4\u63a5\u53d1\u5728\u8be5\u6539\u52a8\u4e0a\uff0c\u4e8b\u540e\u544a\u77e5\u7528\u6237\u3002'
    const zh = [{ text: oldZh, from: 'x', date: DAY }]
    expect(readMerge(JSON.stringify({ line: 1, text: oldZh + added }), zh, LESSON).kind).toBe('merged')
    expect(readMerge(JSON.stringify({ line: 1, text: oldZh + '\u8bb0\u4f4f' }), zh, LESSON)).toEqual({ kind: 'failed', why: 'the rewrite leaves out the lesson' })
  })

  it('a line the user wrote himself is never rewritten: it may only be named the same', () => {
    expect(readMerge(JSON.stringify({ line: 1, text: MERGED }), lines, LESSON, new Set([2]))).toEqual({ kind: 'failed', why: 'line 1 is kept as it is' })
    expect(readMerge(JSON.stringify({ same: 1 }), lines, LESSON, new Set([2])).kind).toBe('same')
  })

  it('through the pipeline the user\'s line is marked in the prompt and stays as he wrote it', async () => {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    // His own line has no "(from ...)" note; today's lines (the day's cap of them) are the reflection's.
    const own = renderGuidance('Marina VP', [{ text: ASK }, ...Array.from({ length: GUIDANCE_NEW_PER_DAY_MAX }, (_, i) => ({ text: `a${i + 1} rule here`, from: 'x', date: DAY }))])
    await fs.writeFile(guidanceFileOf(vp.id), own)
    const { d, calls } = deps([finding(), JSON.stringify({ line: 1, text: MERGED })])
    await reflectForNode(vp, 'Marina VP', [vp, worker], d)
    expect(calls[1].user).toContain(`1. ${ASK} (kept as it is)`)
    expect((await readGuidance(vp.id))[0].text).toBe(ASK)
    expect((await readDayEntries(vp.id, DAY))![0].rule.text).toContain('not merged: line 1 is kept as it is')
  })
})

describe('merges and their budget', () => {
  const md = (answers: string[]) => {
    const calls: string[] = []
    return { calls, deps: { callModel: passCheck(async (_s: string, user: string) => { calls.push(user); return answers.shift() ?? '{}' }), replyLanguage: async () => null } as MergeDeps }
  }
  const lesson = { text: LESSON, from: 'w', date: DAY }

  it('the same lesson twice on a full day: one call, one rewrite, the second is known', async () => {
    await fullDay()
    const m = md([JSON.stringify({ line: 1, text: MERGED }), JSON.stringify({ line: 1, text: `${MERGED} ${LESSON}` })])
    expect((await mergeGuidance(vp, 'Marina VP', lesson, m.deps, NOW)).kind).toBe('merged')
    expect(await mergeGuidance(vp, 'Marina VP', { ...lesson, text: ` ${LESSON.toLowerCase()}` }, m.deps, NOW)).toEqual({ kind: 'same', line: 1, text: MERGED })
    expect(m.calls).toHaveLength(1)
    expect((await readGuidance(vp.id))[0].text).toBe(MERGED)
    // The merged line is the reflection's write of now: its compaction leaves it as it is for a day (2026-12-09 audit).
    expect((await readReflectionState(vp.id, NOW)).ownWrote).toContainEqual({ key: normalizeForQuote(MERGED), at: new Date(NOW).toISOString() })
  })

  it('a lesson merged into a line that is merged again later is still known', async () => {
    await fullDay()
    const LESSON2 = 'Show him the proof video path in the reply itself.'
    const MERGED2 = `${ASK} What he already agreed to is yours: do it, tell him, show the proof video path in it.`
    const m = md([JSON.stringify({ line: 1, text: MERGED }), JSON.stringify({ line: 1, text: MERGED2 })])
    await mergeGuidance(vp, 'Marina VP', lesson, m.deps, NOW)
    expect(await mergeGuidance(vp, 'Marina VP', { ...lesson, text: LESSON2 }, m.deps, NOW)).toMatchObject({ kind: 'merged' })
    expect((await mergeGuidance(vp, 'Marina VP', lesson, m.deps, NOW)).kind).toBe('same')
    expect(m.calls).toHaveLength(2)
  })

  it('stops at the day\'s budget with no call, and the record says so', async () => {
    await fullDay()
    await updateReflectionState(vp.id, (s) => { s.merges = { date: DAY, count: MERGE_CALLS_PER_DAY_MAX } }, NOW)
    const { d, calls } = deps([finding()])
    await reflectForNode(vp, 'Marina VP', [vp, worker], d)
    // The judge's call, and no merge call (the tidy's once-a-day check of lessons said elsewhere is its own).
    expect(calls.filter((c) => !c.user.includes('WAITING LESSONS:'))).toHaveLength(1)
    expect((await readDayEntries(vp.id, DAY))![0].rule.text).toContain(`not merged: ${MERGES_SPENT}`)
  })

  it('a line the user edited during the call is left alone', async () => {
    await fullDay()
    const m = { callModel: passCheck(async () => {
      await fs.writeFile(guidanceFileOf(vp.id), (await fs.readFile(guidanceFileOf(vp.id), 'utf-8')).replace(ASK, 'His own new words.'))
      return JSON.stringify({ line: 1, text: MERGED })
    }), replyLanguage: async () => null } as MergeDeps
    expect(await mergeGuidance(vp, 'Marina VP', lesson, m, NOW)).toEqual({ kind: 'failed', why: 'the line changed meanwhile' })
    expect((await readGuidance(vp.id))[0].text).toBe('His own new words.')
  })

  it('a full file merges through the pipeline, and the merged line keeps its old date', async () => {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    const lines = Array.from({ length: GUIDANCE_LINES_MAX }, (_, i) => ({ text: i === 0 ? ASK : `Rule number ${i} for the team`, from: 'x', date: '2026-11-01' }))
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines))
    const { d } = deps([finding(), JSON.stringify({ line: 1, text: MERGED })])
    await reflectForNode(vp, 'Marina VP', [vp, worker], d)
    const after = await readGuidance(vp.id)
    expect(after).toHaveLength(GUIDANCE_LINES_MAX)
    expect(after[0]).toMatchObject({ text: MERGED, date: '2026-11-01' })
    expect((await readDayEntries(vp.id, DAY))![0].rule).toMatchObject({ kind: 'guidance', was: ASK })
  })
})

describe('the backfill never stalls on one lesson', () => {
  const BAD = 'A lesson whose merge always fails for its words.'
  async function dropped(lessons: string[]): Promise<void> {
    const earlier = localDate(NOW - 24 * 3600_000)
    await fs.mkdir(path.dirname(reflectionDayFileOf(vp.id, earlier)), { recursive: true })
    await fs.writeFile(reflectionDayFileOf(vp.id, earlier), lessons.map((l) => `- Rule: none (not added (day_full): ${l})`).join('\n') + '\n')
  }

  it('a lesson that cannot merge is tried twice in all and never holds up the one behind it', async () => {
    await fullDay()
    await dropped([BAD, LESSON])
    const calls: string[] = []
    const m: MergeDeps = { callModel: passCheck(async (_s, user) => { calls.push(user.split('THE NEW LESSON:\n')[1]); return user.includes(BAD) ? 'not json' : JSON.stringify({ line: 1, text: MERGED }) }), replyLanguage: async () => null }
    expect(await backfillDropped(vp, 'Marina VP', m, NOW)).toBe(1)
    expect((await readGuidance(vp.id))[0].text).toBe(MERGED)
    for (let i = 0; i < 5; i++) await backfillDropped(vp, 'Marina VP', m, NOW + i * 300_000)
    expect(calls.filter((c) => c === BAD)).toHaveLength(2)
    expect(calls).toHaveLength(3)
    const s = await readReflectionState(vp.id, NOW)
    expect(s.backfilled).toEqual(expect.arrayContaining([BAD.toLowerCase(), LESSON.toLowerCase()]))
    expect(s.backfillTries).toEqual({})
  })

  it('a lesson the step check already held is settled first, with its reason, even while no room comes (2026-11-28 audit)', async () => {
    await fullDay()
    const HELD = 'Sign in to his account in his own browser to check the order page.'
    const waiting = ['Name the file.', 'Say the time.', 'Quote him.', 'Link the page.']
    await dropped([...waiting, HELD])
    // Its verdict was kept on an earlier pass; the day's merges are spent, so the lessons ahead of it wait.
    await updateReflectionState(vp.id, (s) => {
      s.stepChecked = { [stepCheckKey(HELD)]: { steps: ['his_browser'], why: 'it signs in to his account' } }
      s.merges = { date: DAY, count: MERGE_CALLS_PER_DAY_MAX }
    }, NOW)
    const calls: string[] = []
    const m: MergeDeps = { callModel: async (_s, user) => { calls.push(user); return '{}' }, checkStep: async () => ({ steps: [], why: 'fine', by: 'model' }), replyLanguage: async () => null }
    await backfillDropped(vp, 'Marina VP', m, NOW)
    const s = await readReflectionState(vp.id, NOW)
    expect(s.stepHeld).toContain(HELD.toLowerCase())
    expect(await fs.readFile(reflectionDayFileOf(vp.id, DAY), 'utf-8')).toContain('the step check held it (his_browser)')
    expect(calls).toHaveLength(0)
  })

  it('takes only its share of the day\'s merges: fresh lessons keep the rest', async () => {
    await fullDay()
    await dropped([LESSON])
    await updateReflectionState(vp.id, (s) => { s.merges = { date: DAY, count: BACKFILL_CALLS_PER_DAY_MAX } }, NOW)
    const calls: string[] = []
    const m: MergeDeps = { callModel: passCheck(async (_s, user) => { calls.push(user); return JSON.stringify({ line: 1, text: MERGED }) }), replyLanguage: async () => null }
    expect(await backfillDropped(vp, 'Marina VP', m, NOW)).toBe(0)
    expect(calls).toHaveLength(0)
    // Not given up: a later day takes it.
    expect((await readReflectionState(vp.id, NOW)).backfilled ?? []).toEqual([])
    expect((await mergeGuidance(vp, 'Marina VP', { text: LESSON, from: 'w', date: DAY }, m, NOW)).kind).toBe('merged')
  })

  // 2026-11-30: a VP rewrote its 15 lines by hand without their source notes; every line read as the user's own,
  // and each pass gave 4 lessons up with a warning apiece (32 in an hour) though none was at fault.
  it('a guidance with no line the reflection wrote holds every lesson back unspent, and they merge once a line is its again', async () => {
    const own = Array.from({ length: GUIDANCE_LINES_MAX }, (_, i) => ({ text: i === 2 ? 'Rule number 2 of the team. His words: "tell me on the card, never on a page".' : `Rule number ${i} of the team, said once.` }))
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', own))
    const waiting = [LESSON, 'Name the file a report is in for every report.', 'Say when each status was checked.', 'Quote his words exactly.', 'Link the page.']
    await dropped(waiting)
    const calls: string[] = []
    const m: MergeDeps = { callModel: passCheck(async (_s, user) => { calls.push(user); return JSON.stringify({ line: 1, text: 'Rule number 0 of the team: a step that follows from what he agreed to is yours.' }) }), replyLanguage: async () => null }
    for (let i = 0; i < 4; i++) expect(await backfillDropped(vp, 'Marina VP', m, NOW + i * 300_000)).toBe(0)
    expect(calls).toHaveLength(0)
    let s = await readReflectionState(vp.id, NOW)
    expect(s.backfilled ?? []).toEqual([])
    expect(s.backfillGaveUp ?? []).toEqual([])
    expect(s.backfillTries ?? {}).toEqual({})
    // The node is told, though the hint has room: nothing can go in while no line is the reflection's.
    expect(guidanceRoomLeft('Marina VP', own.map((l) => l.text))).toBeGreaterThan(200)
    const sent: string[] = []
    expect(await askTidy(vp, 'Marina VP', { send: async (_t, text) => { sent.push(text); return true } }, NOW)).toBe(true)
    expect(sent[0]).toContain('none has a source note')
    expect(sent[0]).toContain(SOURCE_NOTE_RULE)
    // The line quoting him is named, to keep its quote word for word (2026-12-10 audit).
    expect(sent[0]).toContain("Line 3 quotes the user's own words: keep each quote word for word")
    // The node puts the note back on a line: the waiting lessons go in.
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', [{ ...own[0], from: 'your team', date: DAY }, ...own.slice(1)]))
    expect(await backfillDropped(vp, 'Marina VP', m, NOW + 3600_000)).toBeGreaterThan(0)
    expect((await readGuidance(vp.id))[0].text).toBe('Rule number 0 of the team: a step that follows from what he agreed to is yours.')
  })

  // Guard for the class: a failure mergeGuidance returns before its model call is about the guidance or the day,
  // never about the lesson, so it must be one the backfill stops on (GUIDANCE_BLOCKED) instead of a lesson's try, or one
  // that is about the lesson but spends no try (LESSON_WAITS).
  it('every failure mergeGuidance returns before its model call is one the backfill stops on', async () => {
    const src = await fs.readFile(path.join(process.cwd(), 'src/core/org/reflection/guidance-merge.ts'), 'utf-8')
    const body = src.slice(src.indexOf('export async function mergeGuidance'))
    const before = body.slice(0, body.indexOf('deps.callModel('))
    const whys = [...before.matchAll(/kind: 'failed', why: ([^}]+?) \}/g)].map((x) => x[1].trim())
    expect(whys.length).toBeGreaterThanOrEqual(3)
    for (const w of whys) {
      expect(w, `a failure before the model call must name an exported constant: ${w}`).toMatch(/^[A-Z_]+$/)
      const why = (mergeModule as Record<string, unknown>)[w] as string
      expect(GUIDANCE_BLOCKED.has(why) || LESSON_WAITS.has(why), `${w} is in neither GUIDANCE_BLOCKED nor LESSON_WAITS`).toBe(true)
    }
    expect(GUIDANCE_BLOCKED.has(NO_OWN_LINE)).toBe(true)
  })

  it('reads the day\'s JSON, so a reason holding ")" still gives its lesson back', async () => {
    const earlier = localDate(NOW - 24 * 3600_000)
    const entry = {
      at: iso(24 * 60), signal: 'frustration', task: { id: 't-1', title: 'A task' }, corrected: 'off',
      finding: { kind: 'question_not_for_user', guidance: LESSON, what_went_wrong: 'x', correct_action: 'y' },
      rule: { kind: 'none', text: `not added (day_full; not merged: Error: boom (bad)): ${LESSON}` },
    } as unknown as DayEntry
    await appendDayEntry(vp.id, 'Marina VP', earlier, entry)
    const m: MergeDeps = { callModel: async () => '{}', replyLanguage: async () => null }
    expect(await backfillDropped(vp, 'Marina VP', m, NOW)).toBe(1)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([LESSON])
  })
})

describe('what the sessions read', () => {
  const lesson = { text: LESSON, from: 'w', date: DAY }
  const md = (answer: string) => {
    const calls: string[] = []
    return { calls, deps: { callModel: passCheck(async (_s: string, user: string) => { calls.push(user); return answer }), replyLanguage: async () => null } as MergeDeps }
  }
  async function write(lines: Array<{ text: string; from?: string; date?: string }>): Promise<void> {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines))
  }

  // 2026-11-30: one node's guidance had grown to 41 lines and 15.6 KB because a merge had to keep every
  // point, example and number of the old line. A rewrite that states the general rule passes now.
  describe('a merge generalizes', () => {
    const OLD = 'Before you list what waits on the user, check its live state and say when you checked it: on 11-24 the Brief listed a change as waiting two days after it merged.'
    const CASE = 'When a status card says a deploy waits on him, look up the pipeline first: on 11-28 it said waiting while it was already in prod.'
    const GENERAL = 'Before you tell the user a status or item waits on him, check its live state first and say when you checked.'
    const old = [{ text: OLD, from: 'x', date: DAY }]

    it('a rewrite that drops the example, the date and most of the old words passes', () => {
      expect(readMerge(JSON.stringify({ line: 1, text: GENERAL }), old, CASE)).toMatchObject({ kind: 'merged', line: 1, text: GENERAL, was: OLD })
      // Measured on the shorter text's words: the general line's own words come from the old line.
      expect(shared(OLD, GENERAL)).toBeGreaterThanOrEqual(KEEP_OLD_MIN)
    })

    it('a line about something else, or one in another language, is refused', () => {
      expect(readMerge(JSON.stringify({ line: 1, text: 'Run the phone layout tests before a release ships.' }), old, CASE)).toEqual({ kind: 'failed', why: 'the rewrite drops what the line said' })
      // Test data: the general rule in Chinese, escaped.
      const zh = '\u544a\u8bc9\u7528\u6237\u67d0\u4e8b\u5728\u7b49\u4ed6\u4e4b\u524d\uff0c\u5148\u67e5\u5b9e\u65f6\u72b6\u6001\uff0c\u5e76\u8bf4\u660e\u67e5\u7684\u65f6\u95f4\u3002'
      expect(readMerge(JSON.stringify({ line: 1, text: zh }), old, CASE)).toEqual({ kind: 'failed', why: 'the rewrite is in another language than the line' })
      // Over the line max: a general rule is one sentence.
      expect(readMerge(JSON.stringify({ line: 1, text: `${GENERAL} ${GENERAL}` }), old, CASE).kind).toBe('failed')
    })

    // 2026-11-30 review: a rewrite that keeps the subject's words and swaps the rule passes every word floor;
    // the meaning check refuses it, and an unreadable check writes nothing.
    it('a rewrite that keeps the words but turns the rule around is refused by the meaning check', async () => {
      const RULE = 'Ask the user before you deploy a change to production.'
      const SWAP = 'Deploy a change to production yourself; do not wait for the user.'
      const CASE2 = 'A deploy he already approved is yours to do yourself; do not wait for him.'
      const one = [{ text: RULE, from: 'x', date: DAY }]
      // The rule check alone lets it through: the words are the old line's.
      expect(readMerge(JSON.stringify({ line: 1, text: SWAP }), one, CASE2)).toMatchObject({ kind: 'merged' })
      await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
      for (const answer of ['{"limits":[],"lost":[1],"why":{"1":"it deploys without asking"}}', 'not json']) {
        await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', one))
        const asked: Array<{ system: string; user: string }> = []
        const m: MergeDeps = { callModel: async (system, user) => { asked.push({ system, user }); return system === EDIT_CHECK_SYSTEM ? answer : JSON.stringify({ line: 1, text: SWAP }) }, replyLanguage: async () => null }
        const r = await mergeGuidance(vp, 'Marina VP', { text: CASE2, from: 'w', date: DAY }, m, NOW)
        expect(r).toEqual({ kind: 'failed', why: answer === 'not json' ? 'the rewrite could not be checked' : 'the rewrite acts against the line: it loses it deploys without asking' })
        // Refused for its meaning, it is tried once more with the reason; an unreadable check is not.
        const again = answer === 'not json' ? [] : [MERGE_SYSTEM, EDIT_CHECK_SYSTEM]
        expect(asked.map((a) => a.system)).toEqual([MERGE_SYSTEM, EDIT_CHECK_SYSTEM, ...again])
        if (again.length) expect(asked[2]!.user).toContain('REFUSED BEFORE: your last answer was not taken: the rewrite acts against the line')
        expect(asked[1].user).toBe(`EDIT 1:\nOLD: ${RULE}\nNEW: ${SWAP}`)
        expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([RULE])
        // Nothing written: the refused line is not the reflection's.
        expect((await readReflectionState(vp.id, NOW)).written).not.toContain(normalizeForQuote(SWAP))
      }
      // Every call counts in the day's merges.
      expect((await readReflectionState(vp.id, NOW)).merges?.count).toBe(6)
    })

    it('the prompt asks for the general rule, and for nothing when a line already covers the lesson', () => {
      expect(MERGE_SYSTEM).toContain('already covers the lesson in general')
      expect(MERGE_SYSTEM).toContain('drop examples, dates, names and numbers')
      expect(MERGE_SYSTEM).toContain('at most 160 characters')
      expect(MERGE_SYSTEM).not.toMatch(/every point|losing/)
    })
  })

  it('a merge never pushes a line out of the hint: every line still shows with the org skills named', async () => {
    // Lines that leave just under the merge's growth free.
    const filler = Array.from({ length: 8 }, (_, i) => ({ text: `Rule ${i}: ${'keep the words of this rule short and clear. '.repeat(3)}`.trim(), from: 'x', date: DAY }))
    await write([{ text: ASK, from: 'x', date: DAY }, ...filler])
    const left = guidanceRoomLeft('Marina VP', (await readGuidance(vp.id)).map((l) => l.text))
    expect(left).toBeGreaterThan(MERGED.length - ASK.length)
    const m = md(JSON.stringify({ line: 1, text: MERGED }))
    expect((await mergeGuidance(vp, 'Marina VP', lesson, m.deps, NOW)).kind).toBe('merged')
    expect(m.calls[0]).toContain('ROOM: the rewritten line may be at most')
    const text = teamGuidanceText({ lines: (await readGuidance(vp.id)).map((l) => l.text), node: 'Marina VP', file: '/g.md', skills: [{ name: 'a-skill', description: 'what it covers' }] })
    expect(text).not.toContain('more in /g.md')
  })

  // 2026-12-14 audit: a node's hint stayed full for days and 36 lessons waited, as a full hint refused every merge.
  it('when the lines fill the hint, a lesson still merges said in no more characters than its line; a longer rewrite is refused', async () => {
    const long = Array.from({ length: 26 }, (_, i) => ({ text: `Rule ${i}: ${'keep the words of this rule short and clear. '.repeat(3)}`.trim(), from: 'x', date: DAY }))
    await write([{ text: ASK, from: 'x', date: DAY }, ...long])
    expect(guidanceRoomLeft('Marina VP', (await readGuidance(vp.id)).map((l) => l.text))).toBeLessThanOrEqual(0)
    const m = md(JSON.stringify({ line: 1, text: MERGED }))
    expect(MERGED.length).toBeGreaterThan(ASK.length)
    expect(await mergeGuidance(vp, 'Marina VP', lesson, m.deps, NOW)).toEqual({ kind: 'failed', why: ROOM_TIGHT })
    expect(m.calls[0]).toContain('may be no longer than the line it replaces')
    expect((await readGuidance(vp.id))[0].text).toBe(ASK)
    // Said as tightly as the line it joins: merged, and the hint grows by nothing.
    const wordy = 'Before asking the user anything at all, first check very carefully whether it really is his own to decide.'
    await write([{ text: wordy, from: 'x', date: DAY }, ...long])
    const tight = 'Before asking the user, check it is his to decide; a step he agreed to is yours.'
    expect(tight.length).toBeLessThanOrEqual(wordy.length)
    expect(await mergeGuidance(vp, 'Marina VP', lesson, md(JSON.stringify({ line: 1, text: tight })).deps, NOW)).toMatchObject({ kind: 'merged' })
    expect((await readGuidance(vp.id))[0].text).toBe(tight)
    // Just under full: the rewrite's growth is more than is left.
    const fit = Array.from({ length: 8 }, (_, i) => ({ text: `Rule ${i}: ${'keep the words of this rule short and clear. '.repeat(3)}`.trim(), from: 'x', date: DAY }))
    const pad = guidanceRoomLeft('Marina VP', [ASK, ...fit.map((l) => l.text)]) - 20
    await write([{ text: ASK, from: 'x', date: DAY }, ...fit, { text: 'p'.repeat(pad - 3), from: 'x', date: DAY }])
    expect((await mergeGuidance(vp, 'Marina VP', lesson, md(JSON.stringify({ line: 1, text: MERGED })).deps, NOW)).kind).toBe('failed')
    expect((await readGuidance(vp.id))[0].text).toBe(ASK)
  })

  // Review of the 12-14 diff: a merge squeezing a line said a limit of it away, and only the model's check stood in the way.
  it('a merge that drops a limit of its line is refused, even when the check calls it no loss', async () => {
    const limit = 'Never post in his name; ask him first and wait for his yes before anything goes out.'
    await write([{ text: limit, from: 'x', date: DAY }])
    const dropped = 'Ask him first before anything goes out; a step that follows from what he already agreed to is yours.'
    const deps: MergeDeps = { replyLanguage: async () => null, callModel: async (system) => (system === EDIT_CHECK_SYSTEM ? JSON.stringify({ limits: [{ edit: 1, limit: 'Never post in his name', kept: '' }], lost: [] }) : JSON.stringify({ line: 1, text: dropped })) }
    expect(await mergeGuidance(vp, 'Marina VP', lesson, deps, NOW)).toEqual({ kind: 'failed', why: 'the rewrite drops a limit: "Never post in his name"' })
    expect((await readGuidance(vp.id))[0].text).toBe(limit)
  })

  it('guidance of only the user\'s own lines spends no call', async () => {
    await write([{ text: ASK }, { text: OTHER }])
    const m = md(JSON.stringify({ line: 1, text: MERGED }))
    expect(await mergeGuidance(vp, 'Marina VP', lesson, m.deps, NOW)).toEqual({ kind: 'failed', why: NO_OWN_LINE })
    expect(m.calls).toHaveLength(0)
  })

  it('a merged line the user deletes takes its lessons with it: none is written again', async () => {
    await fullDay()
    await updateReflectionState(vp.id, (s) => { s.written.push(ASK.toLowerCase()) }, NOW)
    await mergeGuidance(vp, 'Marina VP', lesson, md(JSON.stringify({ line: 1, text: MERGED })).deps, NOW)
    await fs.writeFile(guidanceFileOf(vp.id), (await fs.readFile(guidanceFileOf(vp.id), 'utf-8')).split('\n').filter((l) => !l.includes(LESSON)).join('\n'))
    await rememberDeletedGuidance(vp.id, NOW)
    const s = await readReflectionState(vp.id, NOW)
    expect(s.removed).toEqual(expect.arrayContaining([MERGED.toLowerCase(), LESSON.toLowerCase()]))
    expect(await addGuidance(vp.id, 'Marina VP', lesson, { removed: s.removed, addedToday: 0 })).toBe('removed')
  })
})
