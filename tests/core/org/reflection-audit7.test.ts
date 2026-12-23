/**
 * The 2026-11-30 audit of the reflection (src/core/org/reflection/): a held lesson rewritten to ask first
 * became a guidance line asking before any login, against the user's own rule to run logins himself; a
 * line a VP kept was dropped by a subagent shortening the file with nobody judging; a note named a line
 * deleted ten seconds before; and his sign-in rule let through steps that were no sign-in.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit7'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { readReflectionState, stateFileOf, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import {
  ASK_FIRST_SYSTEM, GATE_SYSTEM, GATE_VERSION, askFirstLesson, checkCached, readGateAnswer, resetForGateVersion, stepFreeRest, type GateResult,
} from '../../../src/core/org/reflection/step-gate.js'
import { tellHeldLines } from '../../../src/core/org/reflection/guidance-tidy.js'
import { MARK_TIME_EVERY_MS, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { addGuidance, replaceGuidanceLines } from '../../../src/core/org/reflection/records.js'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const RULES = '## Standing rules\n- On his computers, handle logins, sudo, two-factor and confirm screens yourself. Bring him only what takes his own hand, like a code from his phone or a QR scan.'
const LOGIN_RULE = 'On his computers, handle logins, sudo, two-factor and confirm screens yourself.'
const pass: GateResult = { steps: [], why: '', by: 'model' }

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function writeGuidance(lines: string[]) {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'reflection of 2026-11-29', date: '2026-11-29' }))))
}

describe('a text that asks for what his own rules let agents do', () => {
  it('is read from the answer only with his rule quoted word for word, and only a rule about a step a rule may settle', () => {
    const a = readGateAnswer(JSON.stringify({ steps: [], why: 'x', settled: [], against: [LOGIN_RULE, 'Agents always ask before logging in anywhere at all.'] }), RULES)
    expect(a?.against).toEqual([LOGIN_RULE])
    // A rule on no step a rule may settle is no ground (review: two rules bounced a line back and forth).
    const dates = 'Dates are always in his own time zone, with the zone named.'
    expect(readGateAnswer(JSON.stringify({ steps: [], why: 'x', against: [dates] }), `${RULES}\n- ${dates}`)?.against).toBeUndefined()
    expect(readGateAnswer(JSON.stringify({ steps: [], why: 'x', against: [LOGIN_RULE] }), '')?.against).toBeUndefined()
    // The check's rules say what it is, and that the settled rule must be about that very step.
    expect(GATE_SYSTEM).toContain('against is for an instruction that asks for')
    expect(GATE_SYSTEM).toContain('does not cover reading a password store')
  })

  it('is kept with the verdict, so the same line is not asked about twice', async () => {
    let calls = 0
    const check = async (): Promise<GateResult> => { calls++; return { ...pass, against: [LOGIN_RULE] } }
    expect((await checkCached(vp.id, 'Ask before any login.', check, NOW)).against).toEqual([LOGIN_RULE])
    expect((await checkCached(vp.id, 'Ask before any login.', check, NOW)).against).toEqual([LOGIN_RULE])
    expect(calls).toBe(1)
  })

  it('is never the rewrite to ask first: the rewrite gets his rules, and one that goes against them is not taken', async () => {
    const asked: string[] = []
    const model = async (system: string, user: string) => { asked.push(`${system}\n${user}`); return 'Before any account use or login, ask the person the rules name first.' }
    const out = await askFirstLesson('Walk the deployed build yourself, signed in.', ['user_account'], model, async () => ({ ...pass, against: [LOGIN_RULE] }), vp.id, RULES)
    expect(out).toBeNull()
    expect(asked[0]).toContain(`USER RULES:\n${RULES}`)
    expect(ASK_FIRST_SYSTEM).toContain('never for a whole kind of steps')
    // One that asks only for what stays his is taken.
    expect(await askFirstLesson('Install the app on his account yourself.', ['user_account'], async () => 'Ask the person the rules name before installing an app on an account.', async () => pass, vp.id, RULES))
      .toBe('Ask the person the rules name before installing an app on an account.')
  })

  it('in the guidance is named to the node with his rule, and a rewrite made by the old rules is made again', async () => {
    await writeGuidance(['Before any account use or login, ask the person the rules name first.', 'Rewrite cards so they read alone.'])
    const sent: string[] = []
    const d = { send: async (_t: Task, text: string) => { sent.push(text); return true }, checkStep: async (t: string): Promise<GateResult> => (t.includes('login') ? { ...pass, against: [LOGIN_RULE] } : pass) }
    expect(await tellHeldLines(vp, 'Marina VP', d, NOW)).toBe(true)
    expect(sent[0]).toContain(`- line 1 (it has sessions ask for what the user's own rule tells agents to do themselves: "${LOGIN_RULE}")`)
    expect(sent[0]).not.toContain('line 2')
    // The version bump drops the rewrites to ask first made by the old rules.
    await updateReflectionState(vp.id, (s) => { s.gateVersion = GATE_VERSION - 1; s.askFirst = { k: 'Before any login, ask first.' } }, NOW)
    expect(await resetForGateVersion(vp.id, NOW)).toBe(true)
    expect((await readReflectionState(vp.id, NOW)).askFirst).toBeUndefined()
  })

  it('a line rewritten or deleted before the note goes is not named (the note reads the file again)', async () => {
    await writeGuidance(['Sign in for him with walnut browser.'])
    const sent: string[] = []
    const d = {
      send: async (_t: Task, text: string) => { sent.push(text); return true },
      checkStep: async () => pass,
      // The node rewrites its file while the lines are checked.
      confirmSend: async () => { await writeGuidance(['Ask him for his phone code only.']); return true },
    }
    expect(await tellHeldLines(vp, 'Marina VP', d, NOW)).toBe(false)
    expect(sent).toEqual([])
  })
})

describe('a held correction', () => {
  it('keeps what it says besides the step only when the rest passes the check', async () => {
    const model = async () => 'Rewrite the card: where to sign in, his one step, what happens after.'
    expect(await stepFreeRest('Rewrite the card. Fill his number on the login page and press send.', ['user_account'], model, async () => pass, vp.id))
      .toBe('Rewrite the card: where to sign in, his one step, what happens after.')
    expect(await stepFreeRest('x', ['user_account'], model, async () => ({ ...pass, steps: ['user_account'] }), vp.id)).toBeNull()
    expect(await stepFreeRest('x', ['user_account'], async () => 'NOTHING', async () => pass, vp.id)).toBeNull()
    expect(await stepFreeRest('x', ['user_account'], undefined, async () => pass, vp.id)).toBeNull()
  })

  // Review: the rest must never carry what he said or approved, nor a quote of the source (11-26 audit).
  it('never keeps what the user said or approved, nor a quote of the source', async () => {
    const src = 'He already said yes; sign in to the console and promote. His words: "yes, ship it today please".'
    for (const rest of ['He already said yes.', 'Go ahead: "yes, ship it today please".', '\u4ed6\u5df2\u7ecf\u540c\u610f\u4e86\u3002']) {
      expect(await stepFreeRest(src, ['production_write'], async () => rest, async () => pass, vp.id)).toBeNull()
    }
    expect(await stepFreeRest(src, ['production_write'], async () => 'Take the card down.', async () => pass, vp.id)).toBe('Take the card down.')
  })
})

describe('what a team guidance lost between two passes', () => {
  const sentTo = () => {
    const sent: string[] = []
    return { sent, d: { send: async (_t: Task, text: string) => { sent.push(text); return true } } }
  }

  it('is named to the node once; a line merged or said shorter is not', async () => {
    await writeGuidance([
      'Reports that ask nothing of him get agent-ack. So do audits he already read.',
      'Put the recommendation first in any choice for him.',
      'Dates are in his own time zone, with the zone named.',
    ])
    await markGuidanceSeen(vp.id, NOW)
    // A subagent shortening the file keeps the first sentence of line 1 and merges the other two.
    await writeGuidance(['Reports that ask nothing of him get agent-ack.', 'Put the recommendation first in any choice; dates are in his own time zone, with the zone named.'])
    const { sent, d } = sentTo()
    expect(await tellLostGuidance(vp, d, NOW + 60_000)).toBe(true)
    expect(sent[0]).toContain('- So do audits he already read.')
    expect(sent[0]).not.toContain('recommendation first')
    expect(sent[0]).toContain('Your rewrite of the team guidance stands.')
    // Said once.
    expect(await tellLostGuidance(vp, d, NOW + 120_000)).toBe(false)
    expect(sent).toHaveLength(1)
  })

  it('a line the step check had named is said apart, never asked back as it was', async () => {
    const held = 'After his yes, do the production write yourself in his browser.'
    await writeGuidance([held, 'Rewrite cards so they read alone.'])
    await markGuidanceSeen(vp.id, NOW)
    await updateReflectionState(vp.id, (s) => { s.linesHeldTold = ['after his yes, do the production write yourself in his browser.'] }, NOW)
    await writeGuidance(['Rewrite cards so they read alone.'])
    const { sent, d } = sentTo()
    expect(await tellLostGuidance(vp, d, NOW + 60_000)).toBe(true)
    expect(sent[0]).not.toContain('put it back in')
    expect(sent[0]).toContain(`lost a line the step check had named to you: "${held}". It stays out as written`)
  })

  it('never names what the reflection took out itself, or a line the alignment asked to change', async () => {
    await writeGuidance(['Dates are in his own time zone, with the zone named.', 'Rewrite cards so they read alone.', 'Never ask him which model to use.'])
    await markGuidanceSeen(vp.id, NOW)
    const lines = await readGuidance(vp.id)
    // The reflection merges two lines into one (its own write) and appends one.
    expect(await replaceGuidanceLines(vp.id, 'Marina VP', lines.slice(0, 2), { text: 'Cards read alone and dates name their zone.', from: 'reflection of 2026-11-30', date: '2026-11-30' })).toBe('replaced')
    expect(await addGuidance(vp.id, 'Marina VP', { text: 'Recommendation first.', from: 'reflection of 2026-11-30', date: '2026-11-30' }, { removed: [], addedToday: 0 })).toBe('added')
    // The node deletes the line the alignment asked about.
    await updateReflectionState(vp.id, (s) => { s.alignLog = [{ at: new Date(NOW).toISOString(), line: 'Never ask him which model to use.', rule: 'x' }] }, NOW)
    await writeGuidance(['Cards read alone and dates name their zone.', 'Recommendation first.'])
    const { sent, d } = sentTo()
    expect(await tellLostGuidance(vp, d, NOW + 60_000)).toBe(false)
    expect(sent).toEqual([])
  })

  it('a note that could not go is tried again; a lost line with his own words is named whole', async () => {
    const his = 'His words: "never water the roses at noon", for every bed.'
    await writeGuidance([his, 'Rewrite cards so they read alone.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['Rewrite cards so they read alone.'])
    expect(await tellLostGuidance(vp, { send: async () => false }, NOW + 60_000)).toBe(false)
    const { sent, d } = sentTo()
    expect(await tellLostGuidance(vp, d, NOW + 120_000)).toBe(true)
    expect(sent[0]).toContain(`- ${his}`)
  })

  it('a pass that found nothing changed leaves the state file as it is, and the note still says since that pass', async () => {
    await writeGuidance(['Rewrite cards so they read alone.', 'Check links before a letter.'])
    const { sent, d } = sentTo()
    await tellLostGuidance(vp, d, NOW)
    const { ino, mtimeMs } = await fs.stat(stateFileOf(vp.id))
    const PASS = 5 * 60_000
    for (let t = PASS; t < MARK_TIME_EVERY_MS; t += PASS) await tellLostGuidance(vp, d, NOW + t)
    expect(await fs.stat(stateFileOf(vp.id))).toMatchObject({ ino, mtimeMs })
    await writeGuidance(['Rewrite cards so they read alone.'])
    expect(await tellLostGuidance(vp, d, NOW + MARK_TIME_EVERY_MS)).toBe(true)
    expect(sent[0]).toContain(`Since ${new Date(NOW + MARK_TIME_EVERY_MS - PASS).toISOString()}`)
    // The time is kept on the disk too, once an hour, for a restart.
    await tellLostGuidance(vp, d, NOW + 2 * MARK_TIME_EVERY_MS)
    expect((await readReflectionState(vp.id, NOW)).guidanceSeen?.at).toBe(new Date(NOW + 2 * MARK_TIME_EVERY_MS).toISOString())
  })

  it('says nothing on the first pass (it marks the file), or when nothing left', async () => {
    await writeGuidance(['Rewrite cards so they read alone.'])
    const { sent, d } = sentTo()
    expect(await tellLostGuidance(vp, d, NOW)).toBe(false)
    expect((await readReflectionState(vp.id, NOW)).guidanceSeen?.lines).toEqual(['Rewrite cards so they read alone.'])
    await writeGuidance(['Rewrite cards so they read alone.', 'A new line.'])
    expect(await tellLostGuidance(vp, d, NOW + 60_000)).toBe(false)
    // Moved to the file as it is: the new line is in the mark.
    expect((await readReflectionState(vp.id, NOW)).guidanceSeen?.lines).toContain('A new line.')
    expect(sent).toEqual([])
    expect(await readGuidance(vp.id)).toHaveLength(2)
  })
})
