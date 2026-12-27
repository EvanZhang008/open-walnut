/**
 * What the 2026-12-23 audit found, each kind held by a test. All data below is invented.
 * - The step check reads the whole text by its meaning: no word list holds, passes or changes one, and a text goes whole
 *   or not at all (tests/live/reflection-step-gate.live.test.ts puts a real model through the wordings).
 * - A lead whose rewrite drops a rule is told that rule, not the whole old line.
 * - Covered lessons with no record are asked about until none is left, the same day.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { withLimits } from '../../helpers/reflection-limits.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-audit34'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { COVERED_BATCH, settleCovered } from '../../../src/core/org/reflection/guidance-tidy.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'
import { guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { gatedPoint, heldPoint, holdCorrection, sendHeld } from '../../../src/core/org/reflection/held-corrections.js'
import { checkCached, findingInstruction, GATE_SYSTEM, GATE_VERSION, gateText, resetForGateVersion, verdictOf, type GateResult } from '../../../src/core/org/reflection/step-gate.js'
import { localDate, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'

const NOW = Date.parse('2026-12-23T18:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-n' } as Task
beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('the step check', () => {
  const REF = path.resolve(import.meta.dirname, '../../../src/core/org/reflection')

  it('asks the model about every text, whatever words it holds, and takes its answer as it is', async () => {
    const asked: string[] = []
    const says = (steps: string[]) => async (system: string, user: string) => { expect(system).toBe(GATE_SYSTEM); asked.push(user); return JSON.stringify({ steps, why: 'x', settled: [], against: [], asked: [] }) }
    const words = 'Do not touch walnut browser code; the page lost the user\'s login state, and a request with reviewers shows no list.'
    expect(verdictOf(await gateText(words, says([])))).toBe('pass')
    expect(verdictOf(await gateText('Have the right eyes land on the change.', says(['in_his_name'])))).toBe('held')
    expect(asked[0]).toContain(words)
  })

  it('gives no verdict when the call fails or its answer cannot be read, so nothing goes', async () => {
    for (const m of [async () => { throw new Error('busy') }, async () => '', async () => 'fine', async () => '{"steps":["made_up"]}']) expect(verdictOf(await gateText('Fix the card.', m))).toBe('failed')
  })

  it('reads the text that is sent, its quotes included', () => {
    const f = { correction: 'Do the thing in the line you wrote last.', what_went_wrong: 'It was only said.', correct_action: 'Do it.', session_quote: 'I could ask Bob to review the change.', user_quote: 'well?', rule_quote: 'Finish what you start.' }
    for (const part of Object.values(f)) expect(findingInstruction(f)).toContain(part)
  })

  it('takes a pass that rests on his rule only when read so twice; a second read that fails is no verdict', async () => {
    const rule = { steps: [], why: 'his rule', by: 'model' as const, settled: [{ step: 'user_account' as const, rule: 'x' }] }
    const reads = (...rs: GateResult[]) => async () => rs.shift()!
    expect(verdictOf(await checkCached(vp.id, 'one', reads(rule, rule), NOW))).toBe('pass')
    expect(verdictOf(await checkCached(vp.id, 'two', reads(rule, { steps: ['user_account'], why: 'no', by: 'model' }), NOW))).toBe('held')
    expect(verdictOf(await checkCached(vp.id, 'three', reads(rule, { steps: [], why: 'busy', by: 'failed' }), NOW))).toBe('failed')
    expect(verdictOf(await checkCached(vp.id, 'three', reads(rule, rule), NOW))).toBe('pass')
  })

  it('drops a held correction an older version had cut, and keeps a whole one', async () => {
    const h = (text: string) => ({ taskId: 't-pier', at: new Date(NOW).toISOString(), date: '2026-12-23', entryAt: new Date(NOW).toISOString(), text, checked: true as const })
    await updateReflectionState(vp.id, (s) => { s.gateVersion = GATE_VERSION - 1; s.held = [h('Rewrite it.\nOne step was left out of it: a fix that would have you post.'), h('Rewrite it, and [...]'), h('Rewrite it whole.')] }, NOW)
    await resetForGateVersion(vp.id, NOW)
    expect((await readReflectionState(vp.id, NOW)).held?.map((x) => x.text)).toEqual(['Rewrite it whole.'])
  })

  // Guard: a word list beside the model comes back as one more file or one more pattern.
  it('has no word list: its files test a text against no words of a step', async () => {
    expect((await fs.readdir(REF)).filter((f) => /^step-/.test(f)).sort()).toEqual(['step-asked.ts', 'step-gate.ts', 'step-left-out.ts'])
    for (const f of ['step-gate.ts', 'step-asked.ts', 'step-left-out.ts']) {
      const code = (await fs.readFile(path.join(REF, f), 'utf8')).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
      expect(code, f).not.toMatch(/new RegExp|String\.raw/)
      // The patterns left read an answer's form (an ellipsis, a quote mark, a space, the one word CONFLICTS or NOTHING).
      expect([...code.matchAll(/\.(?:test|match|matchAll)\(/g)].length, f).toBeLessThanOrEqual(3)
    }
  })

  // 2026-12-24: what a guidance line forbids is the model's to read too (guidance-check.ts), never a list of negative words.
  it('nor has the check of a guidance rewrite', async () => {
    expect(await fs.readdir(REF)).not.toContain('guidance-limits.ts')
    const code = (await fs.readFile(path.join(REF, 'guidance-check.ts'), 'utf8')).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/new RegExp|String\.raw|\.(?:test|match|matchAll)\(|\\u4e0d/)
    for (const f of (await fs.readdir(REF)).filter((x) => /^guidance-/.test(x)))
      expect(await fs.readFile(path.join(REF, f), 'utf8'), f).not.toMatch(/limitCores|keepsLimit/)
  })
})

describe('a held correction', () => {
  const task = { id: 't-pier', title: 'Pier page', project: 'Marina', phase: 'IN_PROGRESS', session_id: 's-pier' } as Task
  const LIMIT = 'His yes to the tool is no yes to send the other CRs to anyone.'
  const send = async (verdict: GateResult, text: string) => {
    await updateReflectionState(vp.id, () => {}, NOW)
    await holdCorrection(vp, 'Marina VP', task.title, { taskId: task.id, at: new Date(NOW).toISOString(), date: '2026-12-23', entryAt: new Date(NOW).toISOString(), text, saidAt: new Date(NOW).toISOString() }, NOW)
    const sent: string[] = []
    await sendHeld(vp, 'Marina VP', [task], new Set(), { send: async (_t, t) => { sent.push(t); return true }, confirmSend: async () => true, checkStep: async () => verdict }, NOW + 60_000)
    return sent
  }

  it('goes whole, its limit and its last word included, or with none of its words', async () => {
    const long = `Rewrite the card. ${'Say what each change does for the pier. '.repeat(40)}${LIMIT}`
    expect(heldPoint({ correction: long, correct_action: '', user_quote: '' } as never, '')).toBe(long)
    expect((await send({ steps: [], why: '', by: 'model' }, long))[0]).toContain(long)
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    const held = await send({ steps: ['in_his_name'], why: 'x', by: 'model' }, long)
    expect(held[0]).toContain(gatedPoint(['in_his_name']))
    expect(held[0]).not.toContain('Rewrite the card')
    expect(held[0]).not.toContain(LIMIT)
  })

  it('stays kept, and nothing goes, when the check gives no verdict', async () => {
    expect(await send({ steps: [], why: 'busy', by: 'failed' }, `Rewrite the card. ${LIMIT}`)).toEqual([])
    expect((await readReflectionState(vp.id, NOW)).held?.[0]?.text).toContain(LIMIT)
  })
})

describe('a rewrite that dropped a rule', () => {
  it('is told that rule alone, a short label in quotes or not, and keeps it beside the file', async () => {
    const write = async (lines: string[]) => {
      await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
      await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(vp.title, lines.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
    }
    await updateReflectionState(vp.id, () => {}, NOW)
    const A = ['\u6539\u540e\u91cd\u8bc4\u8981\u62a5\u65b0\u5206\u6570', '\u4e0a\u7ebf\u540e\u8d70\u5b8c\u6574\u9875', '\u538b\u7f29\u5b88\u5219\u65f6\u4e0d\u4e22\u4efb\u4f55\u300c\u4e0d\u8bb8\u300d\u7684\u6761\u76ee']
    const B = ['Read the log first', 'Name every rule you drop', 'Keep the deck dry in winter']
    await write([A.join('\uff1b') + '\u3002', B.join('; ') + '.'])
    await markGuidanceSeen(vp.id, NOW)
    await write([`${A[1]}\uff1b${A[2]}\u3002`, 'Read the log first; keep the deck dry in winter.'])
    const sent: string[] = []
    const callModel = withLimits(async (_s: string, user: string) => {
      const [asked, file] = user.split('NEW FILE') as [string, string]
      return JSON.stringify({ lost: asked.split('\n').flatMap((l) => { const m = /^(\d+)\. (.*)$/.exec(l); return m && !normalizeForQuote(file).includes(normalizeForQuote(m[2]!)) ? [Number(m[1])] : [] }) })
    })
    await tellLostGuidance(vp, { send: async (_t, text) => { sent.push(text); return true }, callModel }, NOW + 60_000)
    const named = sent[0]!.split('\n').filter((l) => l.startsWith('- '))
    expect(named.sort()).toEqual([`- ${A[0]}`, `- ${B[1]}`].sort())
    expect((await readReflectionState(vp.id, NOW)).setAside?.map((x) => x.text).sort()).toEqual([A[0], B[1]].sort())
  })
})

describe('a line of his own a rewrite dropped', () => {
  it('goes back though the step check fails that once', async () => {
    const LINE = 'Before a layout change, "show me the picture of the gate first, always" (his words)'
    const write = async (lines: Array<{ text: string; from?: string }>) => {
      await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
      await fs.writeFile(guidanceFileOf(vp.id), renderGuidance(vp.title, lines.map((l) => ({ ...l, ...(l.from ? { date: '2026-12-01' } : {}) })) as never))
    }
    await updateReflectionState(vp.id, () => {}, NOW)
    await write([{ text: LINE }, { text: 'Keep the deck dry in winter.', from: 'x' }])
    await markGuidanceSeen(vp.id, NOW)
    await write([{ text: 'Keep the deck dry in winter.', from: 'x' }])
    await tellLostGuidance(vp, { send: async () => true, checkStep: async () => ({ steps: [], why: 'busy', by: 'failed' }) }, NOW + 60_000)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(LINE)
  })
})

describe('covered lessons with no record', () => {
  it('are asked about a batch a pass until none is left, on a day already checked too', async () => {
    const keys = Array.from({ length: COVERED_BATCH + 18 }, (_, i) => `lesson number ${i} about the pier`)
    await updateReflectionState(vp.id, (s) => { s.covered = [...keys]; s.coveredChecked = localDate(NOW) }, NOW)
    let calls = 0
    const d = { callModel: async () => { calls++; return '{"covered":[],"same":[]}' }, userRules: async () => 'x', orgSkills: async () => [] } as never
    for (let i = 0; i < 4; i++) await settleCovered(vp, ['a waiting lesson'], ['a line'], d, NOW + i * 60_000)
    expect(calls).toBe(2)
    expect((await readReflectionState(vp.id, NOW)).covered ?? []).toEqual([])
  })
})
