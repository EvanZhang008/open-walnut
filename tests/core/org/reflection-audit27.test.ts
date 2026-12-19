/**
 * 2026-12-19, Walnut VP (src/core/org/reflection/team-guidance-hint.ts, guidance-tidy.ts): on a lead's live file three
 * lines quoting the user took 891 of the hint's 1,800 characters, nobody but him may say them shorter, and its last
 * lesson, line 11, reached no session. Lines quoting someone now have their own room (GUIDANCE_QUOTED_ROOM); one past
 * it is left out of the hint and the node is told which, never cut silently.
 *
 * Guard: a list in the lead's shape shows every line to the sessions, and a quoted line the hint leaves out is named
 * to the node; a test where either goes unsaid fails.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit27'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { mergeGuidance } from '../../../src/core/org/reflection/guidance-merge.js'
import { tellQuotedOver } from '../../../src/core/org/reflection/guidance-tidy.js'
import { compactGuidance, COMPACT_SYSTEM } from '../../../src/core/org/reflection/guidance-compact.js'
import { guidanceRoomLeft, teamGuidanceText } from '../../../src/core/org/reflection/team-guidance-hint.js'

const NOW = Date.parse('2026-12-19T20:00:00Z')
const DAY_MS = 24 * 3600_000
const NAME = 'Marina VP'
const vp = { id: 'vp-marina', title: NAME, project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

// Test data: made-up lines in the shape of the lead's file.
const quoting = (len: number, i: number) => `Rule ${i}, in his words: "${'keep the card short and say the decision first '.repeat(20)}`.slice(0, len - 1) + '"'
const own = (len: number, i: number) => `Rule ${i}: ${'check the live state before you say it is done '.repeat(20)}`.slice(0, len)
const LEADS = [quoting(313, 1), quoting(478, 2), own(392, 3), own(202, 4), quoting(100, 5), ...[6, 7, 8, 9, 10].map((i) => own(50, i)), 'When a merge or deploy moves on, update its thread in the same turn.']

async function file(texts: string[]): Promise<void> {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(NAME, texts.map((text) => ({ text, from: 'reflection of 2026-12-08', date: '2026-12-08' }))))
}

const sent: Array<{ text: string; title: string }> = []
const deps = { send: async (_t: Task, text: string, title: string) => { sent.push({ text, title }); return true } }

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  sent.length = 0
})

describe('lines quoting the user in the team guidance', () => {
  it('a list like the lead\'s reaches the sessions whole, its last lesson included, and the compaction leaves it', async () => {
    await file(LEADS)
    const text = teamGuidanceText({ node: NAME, lines: LEADS, file: guidanceFileOf(vp.id), skills: [{ name: 'a-skill', description: 'what it covers' }] })
    expect(text).toContain(`- ${LEADS[10]}`)
    expect(text).not.toContain('more in')
    expect(guidanceRoomLeft(NAME, LEADS)).toBeGreaterThanOrEqual(0)
    const calls: string[] = []
    await compactGuidance(vp, NAME, 0, { callModel: async (sys) => { calls.push(sys); return '{"edits":[]}' }, checkStep: async () => ({ steps: [], why: 'fine', by: 'model' }), replyLanguage: async () => null }, NOW)
    expect(calls.filter((c) => c === COMPACT_SYSTEM)).toHaveLength(0)
    // Nothing is cut, so the node hears nothing.
    expect(await tellQuotedOver(vp, deps, NOW)).toBe(false)
    expect(sent).toHaveLength(0)
  })

  it('names to the node each quoted line the hint leaves out, once, and a new one again', async () => {
    const over = [quoting(400, 1), own(80, 2), quoting(400, 3), quoting(400, 4), own(80, 5)]
    await file(over)
    expect(await tellQuotedOver(vp, deps, NOW)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain(`- line 4: ${over[3]}`)
    expect(sent[0]!.text).not.toContain('line 1:')
    expect(sent[0]!.text).toContain('never say them shorter yourself')
    // Once a day, and the same line never again.
    expect(await tellQuotedOver(vp, deps, NOW + 3600_000)).toBe(false)
    expect(await tellQuotedOver(vp, deps, NOW + DAY_MS)).toBe(false)
    expect(sent).toHaveLength(1)
    // Another quoted line past the room is told the next day.
    const more = [...over, quoting(500, 6)]
    await file(more)
    expect(await tellQuotedOver(vp, deps, NOW + 2 * DAY_MS)).toBe(true)
    expect(sent[1]!.text).toContain(`- line 6: ${more[5]}`)
    expect(sent[1]!.text).not.toContain('line 4:')
  })

  it('a send that fails is not repeated the same day, and is the next', async () => {
    await file([quoting(400, 1), quoting(400, 2), quoting(400, 3)])
    expect(await tellQuotedOver(vp, { send: async () => false }, NOW)).toBe(false)
    expect(await tellQuotedOver(vp, deps, NOW + 60_000)).toBe(false)
    expect(await tellQuotedOver(vp, deps, NOW + DAY_MS)).toBe(true)
    expect(sent[0]!.text).toContain('- line 3:')
  })

  it('refuses a merge that would make a line quote him when his quoted lines fill their room', async () => {
    // Review of the 12-19 diff: a lesson quoting him merged into a line of the reflection's moved that line into the
    // quoted room unchecked, and a quoted line after it, of his, fell out of the hint.
    const texts = [quoting(395, 1), quoting(395, 2), quoting(395, 3), 'For cards, keep the card short and say the decision first.']
    await file(texts)
    const rewrite = 'For cards, keep the card short and say the decision first: "short cards, the decision on top".'
    const r = await mergeGuidance(vp, NAME, { text: 'For cards, he said "short cards, the decision on top".', from: 'reflection of 2026-12-19', date: '2026-12-19' }, {
      callModel: async () => JSON.stringify({ line: 4, text: rewrite }),
      checkStep: async () => ({ steps: [], why: 'fine', by: 'model' }),
      replyLanguage: async () => null,
    }, NOW)
    expect(r.kind).toBe('failed')
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual(texts)
  })
})
