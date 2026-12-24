/**
 * 2026-12-18, Walnut VP (src/core/org/reflection/guidance-compact.ts, state.ts): with the team guidance full, waiting
 * lessons queued but never went in. Every line was one the node had rewritten in its daily tidy, held from the
 * compaction for a week, so no room was ever made, and a merge into a full hint may not grow its line. While lessons
 * wait, the compaction now holds the node's lines two hours, as a merge does (a day at first: on the lead's live file
 * the node's tidy wrote six lines again every morning, before a day had passed); a line it said shorter and the node put back
 * word for word holds nothing for PUT_BACK_UNHELD_MS, so the two never trade the same line back and forth.
 *
 * Guard: a full guidance with lessons waiting takes in at least one lesson every day, and stays inside what the
 * sessions read; a test where a day passes with none placed fails.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit26'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, readGuidance, reflectionDayJsonOf, renderGuidance, type GuidanceLine } from '../../../src/core/org/reflection/records.js'
import { GUIDANCE_LINES_MAX } from '../../../src/core/org/reflection/guidance-budget.js'
import { backfillDropped, type MergeDeps } from '../../../src/core/org/reflection/guidance-merge.js'
import { compactGuidance, COMPACT_ROOM_MIN, COMPACT_SYSTEM } from '../../../src/core/org/reflection/guidance-compact.js'
import { localDate, noteTeamWrote, readReflectionState, teamKeptLines, updateReflectionState, PUT_BACK_UNHELD_MS, TEAM_LINE_KEPT_FULL_MS } from '../../../src/core/org/reflection/state.js'
import { guidanceRoomLeft } from '../../../src/core/org/reflection/team-guidance-hint.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'

const NOW = Date.parse('2026-12-18T20:00:00Z')
const DAY_MS = 24 * 3600_000
const NAME = 'Marina VP'
const vp = { id: 'vp-marina', title: NAME, project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

// Test data: made-up lines in the shape of a full guidance, long enough that together they fill the sessions' hint.
const SUBJECTS = ['cards', 'threads', 'reviews', 'deploys', 'tests', 'reports', 'letters', 'tasks', 'notes', 'links', 'pictures', 'numbers', 'drafts', 'alarms', 'logs']
const lineOf = (i: number) => `For ${SUBJECTS[i]}, say first what he decides and what you recommend, then give each link in full and the proof he can open himself.`
// Test data: lessons waiting, each one more case of a line's subject.
const LESSONS = [
  'For cards, give the exact text that will go out before asking him to approve it.',
  'For threads, update the thread in the same turn the merge or deploy moves on.',
  'For numbers, check the status words of the draft agree with a corrected number.',
  'For reviews, name the reviewer and why him in the card that asks him.',
]

/** The node tidied every line `ago` ms ago: each is stamped as the node's. */
async function fullFile(ago: number): Promise<GuidanceLine[]> {
  const lines = Array.from({ length: GUIDANCE_LINES_MAX }, (_, i) => ({ text: lineOf(i), from: 'reflection of 2026-12-08', date: '2026-12-08' }))
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(NAME, lines))
  const at = new Date(NOW - ago).toISOString()
  await updateReflectionState(vp.id, (s) => {
    s.teamWrote = lines.map((l) => ({ key: normalizeForQuote(l.text), at }))
    s.guidanceSeen = { at, lines: lines.map((l) => l.text) }
  }, NOW)
  return lines
}

async function waiting(lessons: readonly string[], at = NOW - DAY_MS): Promise<void> {
  const date = localDate(at)
  const entries = lessons.map((text, i) => ({
    at: new Date(at - i * 60_000).toISOString(), signal: 'frustration', task: { id: 'w-1', title: 'Upgrade the dock page' }, corrected: 'sent',
    finding: { kind: 'question_not_for_user', session_quote: 'x', user_quote: '', rule_quote: '', what_went_wrong: 'x', correct_action: 'x', already_fixed: false, correction: 'x', guidance: text, same_as: 0, skill: null, pain: null },
    rule: { kind: 'none', text: `not added (file_full; not merged: the hint is full and the rewrite is longer than the line it replaces): ${text}` },
  }))
  const f = reflectionDayJsonOf(vp.id, date)
  await fs.mkdir(path.dirname(f), { recursive: true })
  await fs.writeFile(f, JSON.stringify({ schemaVersion: 1, nodeId: vp.id, nodeName: NAME, date, entries }))
}

/**
 * A model that says two lines on one subject as one shorter rule (the compaction), and a lesson with the line of its
 * subject in no more characters than that line (a merge into a full hint).
 */
function model(brief = false): MergeDeps {
  return {
    callModel: async (system, user) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"limits":[],"lost":[]}'
      const listed = [...user.matchAll(/^(\d+)\. (.+?)( \(kept as it is\))?$/gm)].map((m) => ({ n: Number(m[1]), text: m[2]!, kept: !!m[3] }))
      if (system === COMPACT_SYSTEM) {
        const free = listed.filter((l) => !l.kept)
        const edits = []
        for (let i = 0; i + 1 < free.length && edits.length < 4; i += 2) {
          const [a, b] = [free[i]!, free[i + 1]!]
          const sa = /^For ([^,]+),/.exec(a.text)?.[1] ?? 'these'
          const sb = /^For ([^,]+),/.exec(b.text)?.[1] ?? 'those'
          edits.push({ lines: [a.n, b.n], text: brief ? `For ${sa} and ${sb}, say first what he decides.` : `For ${sa} and ${sb}, say first what he decides and what you recommend, then give each link in full and the proof.` })
        }
        return JSON.stringify({ edits })
      }
      const lesson = user.split('THE NEW LESSON:\n')[1]?.trim() ?? ''
      const subject = /^For ([^,]+),/.exec(lesson)?.[1] ?? ''
      const into = listed.find((l) => !l.kept && l.text.includes(subject)) ?? listed.find((l) => !l.kept)
      if (!into) return '{}'
      // The lesson and the old line said together, longer than the line (as in the report): a full hint refuses it,
      // so only room the compaction made lets it in.
      const text = `${lesson.replace(/\.$/, '')}; ${into.text.replace(/^For [^,]+, /, '')}`
      return JSON.stringify({ line: into.n, text: text.length <= 158 ? text : `${text.slice(0, 158).replace(/[,;]?\s+\S*$/, '')}.` })
    },
    checkStep: async () => ({ steps: [], why: 'fine', by: 'model' }),
    replyLanguage: async () => null,
  }
}

/** The lessons in: added as a line, or merged into one. */
const placed = async (): Promise<string[]> => {
  const s = await readReflectionState(vp.id, NOW)
  const merged = new Set((s.mergedLessons ?? []).map((m) => m.lesson))
  const file = (await readGuidance(vp.id)).map((l) => normalizeForQuote(l.text))
  return LESSONS.filter((l) => merged.has(normalizeForQuote(l)) || file.includes(normalizeForQuote(l)))
}

/** One day of passes, every five minutes for two hours, the compaction making room first. */
async function day(d: number, deps: MergeDeps): Promise<void> {
  for (let i = 0; i < 24; i++) {
    const now = NOW + d * DAY_MS + i * 300_000
    await backfillDropped(vp, NAME, { ...deps, makeRoom: (n) => compactGuidance(vp, NAME, n, deps, now) }, now)
  }
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a full guidance the node tidied, with lessons waiting', () => {
  it('starts over the sessions\' hint, every line held from the compaction for a week before the fix', async () => {
    const lines = await fullFile(2 * DAY_MS)
    expect(guidanceRoomLeft(NAME, lines.map((l) => l.text))).toBeLessThan(0)
    const s = await readReflectionState(vp.id, NOW)
    expect(teamKeptLines(s, NOW, lines.map((l) => l.text), false).size).toBe(GUIDANCE_LINES_MAX)
    expect(teamKeptLines(s, NOW, lines.map((l) => l.text), true).size).toBe(0)
  })

  it('makes room and takes in a lesson every day until none waits, inside the hint', async () => {
    await fullFile(2 * DAY_MS)
    await waiting(LESSONS)
    const deps = model()
    let before = 0
    for (let d = 0; d < 3 && before < LESSONS.length; d++) {
      await day(d, deps)
      const now = (await placed()).length
      // The guard: a day with lessons waiting that places none fails.
      expect(now, `day ${d}`).toBeGreaterThan(before)
      before = now
    }
    expect(await placed()).toEqual(LESSONS)
    expect(guidanceRoomLeft(NAME, (await readGuidance(vp.id)).map((l) => l.text))).toBeGreaterThanOrEqual(0)
  })

  it('takes a lesson in every day while the node says its lines again each morning (the lead\'s live file)', async () => {
    await fullFile(2 * DAY_MS)
    await waiting(LESSONS)
    const deps = model()
    let before = 0
    for (let d = 0; d < 3 && before < LESSONS.length; d++) {
      // The node's morning tidy, three hours before the passes: every line of the team's said again in other words.
      const morning = NOW + d * DAY_MS - 3 * 3600_000
      const redone = (await readGuidance(vp.id)).map((l) => ({ ...l, text: l.text.includes('say first') ? l.text.replace('say first', 'first say') : l.text.replace('first say', 'say first') }))
      await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(NAME, redone))
      await noteTeamWrote(vp.id, redone.filter((l) => /say first|first say/.test(l.text)).map((l) => normalizeForQuote(l.text)), morning)
      await updateReflectionState(vp.id, (st) => { st.guidanceSeen = { at: new Date(morning).toISOString(), lines: redone.map((l) => l.text) } }, morning)
      await day(d, deps)
      const now = (await placed()).length
      expect(now, `day ${d}`).toBeGreaterThan(before)
      before = now
    }
    expect(await placed()).toEqual(LESSONS)
  })

  it('never gives a line it said shorter back its hold when the node puts it back word for word', async () => {
    const lines = await fullFile(2 * DAY_MS)
    await waiting(LESSONS)
    const deps = model()
    await day(0, deps)
    const s = await readReflectionState(vp.id, NOW)
    const away = (s.compactedAway ?? []).map((x) => x.key)
    expect(away.length).toBeGreaterThan(0)
    // The node puts the old lines back as they were the next day.
    const back = lines.filter((l) => away.includes(normalizeForQuote(l.text)))
    const now = NOW + DAY_MS
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(NAME, [...(await readGuidance(vp.id)), ...back]))
    await noteTeamWrote(vp.id, back.map((l) => normalizeForQuote(l.text)), now)
    const kept = teamKeptLines(await readReflectionState(vp.id, now), now, (await readGuidance(vp.id)).map((l) => l.text), false)
    for (const l of back) expect(kept.has(normalizeForQuote(l.text))).toBe(false)
    // A line put back in other words is the node's: held two hours, then free to say shorter.
    const reworded = `${back[0]!.text.replace(/\.$/, '')}, every time.`
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(NAME, [...(await readGuidance(vp.id)), { text: reworded, from: 'reflection of 2026-12-08', date: '2026-12-08' }]))
    await noteTeamWrote(vp.id, [normalizeForQuote(reworded)], now)
    const st = await readReflectionState(vp.id, now)
    expect(teamKeptLines(st, now + 3600_000, [], true).has(normalizeForQuote(reworded))).toBe(true)
    expect(teamKeptLines(st, now + TEAM_LINE_KEPT_FULL_MS + 60_000, [], true).has(normalizeForQuote(reworded))).toBe(false)
    // The node put back more than the hint holds. The next day's passes, with a new lesson waiting, say the put-back
    // lines shorter again; the lesson goes in, or waits to be tried again the next day, never dropped.
    const next = 'Keep the newest version on top and say which one was last shown to him.'
    await waiting([next], now)
    await day(1, deps)
    const after = (await readGuidance(vp.id)).map((l) => normalizeForQuote(l.text))
    expect(back.filter((l) => after.includes(normalizeForQuote(l.text))).length).toBeLessThan(back.length / 2)
    const st2 = await readReflectionState(vp.id, now + DAY_MS)
    const key = normalizeForQuote(next)
    const isIn = (st2.mergedLessons ?? []).some((m) => m.lesson === key) || after.some((l) => l.includes(key))
    expect(isIn || (st2.backfillGaveUp ?? []).includes(key)).toBe(true)
  })

  it('brings the list inside what the sessions read when lessons wait and the headroom they need is out of reach', async () => {
    // 2026-12-19, a lead's live file: lines the compaction may not touch filled most of the room, lessons waited, and
    // no call was made because the 200 characters of headroom were out of reach, so the list stayed 453 over. (There
    // they quoted him, and quoted lines now have a room of their own: here three long lines the node wrote half an
    // hour ago, held from the compaction for two hours, stand in for them.)
    const held = (i: number) => `For ${SUBJECTS[i]}, ${'tell me on the card itself and never on a separate page, '.repeat(7)}`.slice(0, 394).trimEnd() + '.'
    const lines = [0, 1, 2].map((i) => ({ text: held(i), from: 'reflection of 2026-12-08', date: '2026-12-08' }))
      .concat(Array.from({ length: 6 }, (_, k) => ({ text: lineOf(k + 3), from: 'reflection of 2026-12-08', date: '2026-12-08' })))
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(NAME, lines))
    const at = (ago: number) => new Date(NOW - ago).toISOString()
    await updateReflectionState(vp.id, (st) => {
      st.teamWrote = lines.map((l, i) => ({ key: normalizeForQuote(l.text), at: at(i < 3 ? 30 * 60_000 : 2 * DAY_MS) }))
      st.guidanceSeen = { at: at(30 * 60_000), lines: lines.map((l) => l.text) }
    }, NOW)
    const kept = guidanceRoomLeft(NAME, lines.slice(0, 3).map((l) => l.text))
    expect(kept).toBeGreaterThanOrEqual(0)
    expect(kept).toBeLessThan(COMPACT_ROOM_MIN)
    expect(guidanceRoomLeft(NAME, lines.map((l) => l.text))).toBeLessThan(0)
    await waiting(LESSONS)
    await compactGuidance(vp, NAME, LESSONS.length, model(true), NOW)
    const after = (await readGuidance(vp.id)).map((l) => l.text)
    expect(guidanceRoomLeft(NAME, after)).toBeGreaterThanOrEqual(0)
    // The lines it may not touch stay as they are.
    for (const l of lines.slice(0, 3)) expect(after).toContain(l.text)
  })

  it('leaves a line the node wrote within two hours as it is, over the hint and with no lesson waiting', async () => {
    // The node's tidy half an hour ago: the compaction never undoes it while it may still be under way.
    const lines = await fullFile(30 * 60_000)
    const deps = model()
    const calls: string[] = []
    await compactGuidance(vp, NAME, 0, { ...deps, callModel: async (sys, u, ...r) => { calls.push(sys); return deps.callModel(sys, u, ...r) } }, NOW)
    expect(calls.filter((c) => c === COMPACT_SYSTEM)).toHaveLength(0)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual(lines.map((l) => l.text))
  })

  it('makes no call for a list that fits with no lesson waiting', async () => {
    const short = Array.from({ length: 8 }, (_, i) => ({ text: `For ${SUBJECTS[i]}, say what he decides first.`, from: 'reflection of 2026-12-08', date: '2026-12-08' }))
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(NAME, short))
    expect(guidanceRoomLeft(NAME, short.map((l) => l.text))).toBeGreaterThanOrEqual(0)
    const deps = model()
    const calls: string[] = []
    await compactGuidance(vp, NAME, 0, { ...deps, callModel: async (sys, u, ...r) => { calls.push(sys); return deps.callModel(sys, u, ...r) } }, NOW)
    expect(calls.filter((c) => c === COMPACT_SYSTEM)).toHaveLength(0)
  })

  it('brings a list over what the sessions read back inside it with no lesson waiting, though the node tidied it this morning', async () => {
    // 2026-12-19, a lead's live file: its last lesson went in as line 11 of 11, and the sessions read 3 of them.
    const lines = await fullFile(3 * 3600_000)
    expect(guidanceRoomLeft(NAME, lines.map((l) => l.text))).toBeLessThan(0)
    const deps = model()
    await day(0, deps)
    const after = (await readGuidance(vp.id)).map((l) => l.text)
    expect(guidanceRoomLeft(NAME, after)).toBeGreaterThanOrEqual(0)
    // Said shorter to fit: put back word for word, those lines hold nothing either.
    expect(((await readReflectionState(vp.id, NOW + DAY_MS)).compactedAway ?? []).length).toBeGreaterThan(0)
  })
})
