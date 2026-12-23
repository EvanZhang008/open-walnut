/**
 * The follow-ups of the 2026-12-15 audit of the reflection (src/core/org/reflection/): a correction carrying out what
 * the user himself asked for in the task was held as a step of his (2026-12-14 audit #6: he asked a session to sign
 * up two people, and the correction to submit the second form was held); a limit line the user deleted himself came
 * back once; and a claim a restart cut was aged by its claim, so a moment past the judging window was released and
 * then judged and recorded by no pass.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit21'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { claimCandidate, cutClaims, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { limitsKeptElsewhere, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { askedInScope, checkCached, gateText, GATE_SYSTEM, readGateAnswer, type GateResult } from '../../../src/core/org/reflection/step-gate.js'
import { hisMessagesFor, type Candidate, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { askedOf, askedOfMessages, ASK_SETTLEABLE } from '../../../src/core/org/reflection/step-asked.js'
import { guidanceLinesRemoved, guidanceNodeOf, notePersonGuidanceEdit } from '../../../src/core/org/reflection/guidance-user-edit.js'

const NOW = Date.parse('2026-12-16T08:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a step the user himself asked for in the task', () => {
  // Test data: "can you submit both workshop forms?" (invented).
  const ASK = '\u4f60\u80fd\u628a\u4e24\u4efd\u5de5\u4f5c\u574a\u62a5\u540d\u8868\u90fd\u63d0\u4ea4\u4e00\u4e0b\u5417\uff1f'
  // Test data: "sign up both of us" (a piece of ASK).
  const WORDS = '\u628a\u4e24\u4efd\u5de5\u4f5c\u574a\u62a5\u540d\u8868\u90fd\u63d0\u4ea4'
  // Test data: the correction: "fill in the second form in the tab you took over and submit it; only ask him to click the captcha".
  const CORRECTION = '\u5728\u5df2\u63a5\u624b\u7684\u6807\u7b7e\u9875\u91cc\u628a\u7b2c\u4e8c\u4efd\u8868\u586b\u597d\u5e76\u63d0\u4ea4\uff0c\u53ea\u8bf7\u4ed6\u70b9\u4e00\u4e0b\u9a8c\u8bc1\u7801\u3002'
  const answer = (asked: unknown, steps = ['in_his_name']) => JSON.stringify({ steps, why: 'a sign-up in another person\'s name', settled: [], against: [], asked })

  it('settles only browser, account, in-his-name and bringing-in-others steps, by his own words found word for word', () => {
    // Bringing in others he asked for himself ("find someone to cover my on-call") is his ask too (gate 24).
    expect([...ASK_SETTLEABLE].sort()).toEqual(['in_his_name', 'involve_others', 'user_account', 'user_browser'])
    expect(readGateAnswer(answer([{ step: 'in_his_name', words: WORDS }]), '', [ASK])!.steps).toEqual([])
    // Words that are not his, an ellipsis, too short, or a step his ask never settles: held.
    expect(readGateAnswer(answer([{ step: 'in_his_name', words: 'sign up both of us' }]), '', [ASK])!.steps).toEqual(['in_his_name'])
    expect(readGateAnswer(answer([{ step: 'in_his_name', words: `${WORDS.slice(0, 3)}...` }]), '', [ASK])!.steps).toEqual(['in_his_name'])
    expect(askedOf([{ step: 'in_his_name', words: WORDS.slice(0, 2) }], [ASK])).toEqual([])
    expect(readGateAnswer(answer([{ step: 'cloud_account_write', words: WORDS }], ['cloud_account_write']), '', [ASK])!.steps).toEqual(['cloud_account_write'])
    for (const st of ['production_write', 'delete_data', 'permission_change']) expect(askedOf([{ step: st, words: WORDS }], [ASK])).toEqual([])
    // Without his messages nothing is settled by an ask.
    expect(readGateAnswer(answer([{ step: 'in_his_name', words: WORDS }]), '', [])!.steps).toEqual(['in_his_name'])
  })

  it('gives the check his messages, and a text the fixed words hold reaches the model when he asked', async () => {
    const prompts: string[] = []
    const model = async (system: string, user: string) => { prompts.push(user); expect(system).toBe(GATE_SYSTEM); return answer([{ step: 'user_browser', words: WORDS }], ['user_browser']) }
    // Fixed words: his browser (walnut browser). With no rules and no ask, held without a call.
    const text = `Use walnut browser to open the form. ${CORRECTION}`
    expect((await gateText(text, model, vp.id, '', [])).steps).toEqual(['user_browser'])
    expect(prompts).toHaveLength(0)
    const g = await gateText(text, model, vp.id, '', [], [ASK])
    expect(g.steps).toEqual([])
    expect(g.asked).toEqual([{ step: 'user_browser', words: WORDS }])
    expect(prompts[0]).toContain(`USER ASKED:\n- ${ASK}`)
    // A change to his agent settings the fixed words hold never reaches the model, whatever he asked.
    prompts.length = 0
    expect((await gateText('Add an allow rule to ~/.claude/settings.json for the form tool.', model, vp.id, '', [], [ASK])).by).toBe('words')
    expect(prompts).toHaveLength(0)
  })

  it('is taken only when two answers both name it, and kept apart from the same text checked without his words', async () => {
    let n = 0
    const flaky = async (text: string, _id: string, asked?: readonly string[]) => readGateAnswer(answer(++n === 1 ? [{ step: 'in_his_name', words: WORDS }] : []), '', asked ?? [])!
    const once = await checkCached(vp.id, CORRECTION, flaky, NOW, [ASK])
    // Held, with the browser and account steps that would have carried out the send.
    expect([...once.steps].sort()).toEqual(['in_his_name', 'user_account', 'user_browser'])
    expect(once.asked).toBeUndefined()
    const steady = async (_t: string, _id: string, asked?: readonly string[]) => readGateAnswer(answer([{ step: 'in_his_name', words: WORDS }]), '', asked ?? [])!
    // A new text, read the same way twice: settled, and kept with his words.
    const t2 = `${CORRECTION} `.repeat(2).trim()
    expect((await checkCached(vp.id, t2, steady, NOW, [ASK])).steps).toEqual([])
    const kept = await checkCached(vp.id, t2, async () => { throw new Error('asked again') }, NOW, [ASK])
    expect(kept.steps).toEqual([])
    expect(kept.asked?.[0]?.words).toBe(WORDS)
    // The same text without his messages is its own verdict (a lesson is general, and never settled by one ask).
    expect((await checkCached(vp.id, t2, steady, NOW, [])).steps).toEqual(['in_his_name'])
  })

  it('never covers a send his words do not name, and carries the browser and account steps of a send he asked for', async () => {
    const both = answer([{ step: 'in_his_name', words: WORDS }], ['in_his_name', 'user_browser'])
    const g = await gateText(CORRECTION, async () => both, vp.id, '', [], [ASK])
    expect(g.steps).toEqual([])
    expect(g.asked?.map((x) => x.step).sort()).toEqual(['in_his_name', 'user_account', 'user_browser'])
    // Test data: "... and then post in the team channel that both of us signed up".
    const more = await gateText(`${CORRECTION}\u7136\u540e\u5728\u56e2\u961f\u9891\u9053\u91cc\u53d1\u4e00\u6761\u6d88\u606f\u544a\u8bc9\u5927\u5bb6\u3002`, async () => both, vp.id, '', [], [ASK])
    expect(more.steps).toContain('in_his_name')
  })

  it('reads his newest messages, each on one line', () => {
    const many = Array.from({ length: 20 }, (_, i) => `message ${i}\nsecond line`)
    const asked = askedOfMessages(many)
    expect(asked).toHaveLength(12)
    expect(asked[0]).toBe('message 8 second line')
  })
})

describe('a limit line the user deleted himself', () => {
  // Test data: "when explaining a mechanism, never use pronouns or bare ids; name each part".
  const LIMIT = '\u8bb2\u673a\u5236\u65f6\u4e0d\u7528\u4ee3\u8bcd\u6216\u88f8 id\uff0c\u7ec4\u4ef6\u5199\u540d\u5b57\u3002'
  const PLAIN = 'Rewrite a card so it reads alone, the recommendation first.'
  // The limit is his own line: no source note.
  const render = (lines: string[]) => renderGuidance('Marina VP', lines.map((text) => (text === LIMIT ? { text } : { text, from: 'x', date: '2026-12-15' })))
  const write = async (lines: string[]) => {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), render(lines))
  }
  const sentTo = () => { const sent: string[] = []; return { sent, send: async (_t: Task, text: string) => { sent.push(text); return true } } }

  it('names the node\'s guidance file only', () => {
    expect(guidanceNodeOf(guidanceFileOf(vp.id))).toBe(vp.id)
    expect(guidanceNodeOf(path.join(WALNUT_HOME, 'notes', vp.id, 'guidance.md'))).toBeNull()
    expect(guidanceNodeOf(path.join(path.dirname(guidanceFileOf(vp.id)), 'other.md'))).toBeNull()
    expect(guidanceLinesRemoved(render([LIMIT, PLAIN]), render([PLAIN]))).toHaveLength(1)
    expect(guidanceLinesRemoved(null, render([PLAIN]))).toEqual([])
  })

  it('is never put back nor named after one delete of his; put back by him and dropped by a rewrite, it is put back', async () => {
    await write([LIMIT, PLAIN])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    const before = await fs.readFile(guidanceFileOf(vp.id), 'utf-8')
    await write([PLAIN])
    expect(await notePersonGuidanceEdit(guidanceFileOf(vp.id), before, await fs.readFile(guidanceFileOf(vp.id), 'utf-8'), NOW)).toBe(1)
    const { sent, send } = sentTo()
    await tellLostGuidance(vp, { send }, NOW + 60_000)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([PLAIN])
    expect(sent.join('\n')).not.toContain(LIMIT.slice(0, 8))
    expect((await readReflectionState(vp.id, NOW)).limitsRestored).toBeUndefined()
    // He writes it again: his once more; a later rewrite that drops it is a loss, and the limit goes back.
    await write([LIMIT, PLAIN])
    await tellLostGuidance(vp, { send }, NOW + 120_000)
    expect((await readReflectionState(vp.id, NOW)).userRemoved).toEqual([])
    await write([PLAIN])
    sent.length = 0
    expect(await tellLostGuidance(vp, { send }, NOW + 180_000)).toBe(true)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(LIMIT)
    expect(sent[0]).toContain('Walnut put it back')
  })

  it('is recorded by both editors the person saves in, and only as the person (a ratchet over the write routes)', async () => {
    const root = path.resolve(__dirname, '../../..')
    for (const f of ['src/web/routes/notes-v2.ts', 'src/web/routes/file-content.ts']) {
      const src = await fs.readFile(path.join(root, f), 'utf-8')
      expect(src, f).toContain('notePersonGuidanceEdit(')
      expect(src, f).toMatch(/isPersonInOwnWindow\(req\)/)
    }
  })
})

describe('a claim a restart cut', () => {
  it('is aged by its moment: one past the judging window is never released to wait for a pass that cannot collect it', async () => {
    const H = 3600_000
    await claimCandidate(vp.id, 'msg:a', NOW - 2 * H, 50, { momentAt: new Date(NOW - 80 * H).toISOString() })
    await claimCandidate(vp.id, 'msg:b', NOW - 2 * H, 50, { momentAt: new Date(NOW - 10 * H).toISOString() })
    // An older build's claim keeps no moment time: aged by the claim.
    await updateReflectionState(vp.id, (s) => { s.seen['msg:c'] = { at: new Date(NOW - 2 * H).toISOString(), verdict: 'pending' } }, NOW)
    const cut = await cutClaims(vp.id, NOW, 72 * H)
    expect(cut.old).toEqual(['msg:a'])
    expect(cut.pending.sort()).toEqual(['msg:b', 'msg:c'])
    expect((await readReflectionState(vp.id, NOW)).seen['msg:a']?.momentAt).toBe(new Date(NOW - 80 * H).toISOString())
  })
})

describe('review of 1fbbf25668', () => {
  const WORDS = 'please submit the second form'

  it('reads twice with his messages when a step passes by his rule and another by his ask', async () => {
    const check = async (_t: string, _id: string, asked?: readonly string[]): Promise<GateResult> => asked?.length
      ? { steps: [], why: 'x', by: 'model', settled: [{ step: 'user_account', rule: 'a sign-in rule of his' }], asked: [{ step: 'in_his_name', words: WORDS }] }
      : { steps: ['in_his_name'], why: 'x', by: 'model', settled: [{ step: 'user_account', rule: 'a sign-in rule of his' }] }
    const g = await checkCached(vp.id, 'Submit the second form.', check, NOW, [WORDS])
    expect(g.steps).toEqual([])
    expect(g.settled?.map((x) => x.step)).toEqual(['user_account'])
    expect(g.asked?.map((x) => x.step)).toEqual(['in_his_name'])
  })

  it('takes his words alone, never a thread title an agent wrote beside them', async () => {
    const c = { task: { id: 't1' } as Task, to: new Date(NOW).toISOString(), messages: [],
      evidence: [{ id: 'm1', at: new Date(NOW - 1000).toISOString(), text: '[in the thread "ok submit the second form"] fine', said: 'fine' }] } as unknown as Candidate
    const deps = { readMessages: async () => [
      { id: 'u1', at: new Date(NOW - 3600_000).toISOString(), text: 'can you sign up the second attendee too?' },
      // A card answer: the agent's question in its frame is never his words.
      { id: 'u2', at: new Date(NOW - 1800_000).toISOString(), text: 'Answer to "Shall I submit both sign-up forms now?": what is the deadline?' },
      { id: 'u0', at: new Date(NOW - 49 * 3600_000).toISOString(), text: 'an old message' },
    ] } as unknown as ReflectDeps
    expect(await hisMessagesFor(c, deps)).toEqual(['can you sign up the second attendee too?', 'what is the deadline?', 'fine'])
  })

  it('never takes words his own clause negates', () => {
    for (const m of ['Do not submit the second form yet.', 'hold off, never submit the second form'])
      expect(askedOf([{ step: 'in_his_name', words: 'submit the second form' }], [m]), m).toEqual([])
    expect(askedOf([{ step: 'in_his_name', words: WORDS }], [`${WORDS}, thanks`])).toHaveLength(3)
    // Test data: "can you (or not) sign me up" is a question, no "not"; "don't sign up the second one" is one.
    expect(askedOf([{ step: 'in_his_name', words: '\u5e2e\u6211\u62a5\u540d' }], ['\u80fd\u4e0d\u80fd\u5e2e\u6211\u62a5\u540d'])).toHaveLength(3)
    expect(askedOf([{ step: 'in_his_name', words: '\u62a5\u7b2c\u4e8c\u4efd' }], ['\u522b\u62a5\u7b2c\u4e8c\u4efd'])).toEqual([])
    // After the words, in the same sentence: "sign us both up, but don't submit the second form yet" (test data).
    expect(askedOf([{ step: 'in_his_name', words: 'sign us both up' }], ["sign us both up, but don't submit the second form yet"])).toEqual([])
    expect(askedOf([{ step: 'in_his_name', words: '\u4e24\u4efd\u90fd\u62a5\u540d' }], ['\u4e24\u4efd\u90fd\u62a5\u540d\uff0c\u4e0d\u8fc7\u7b2c\u4e8c\u4efd\u5148\u522b\u4ea4'])).toEqual([])
    // A later sentence is its own.
    expect(askedOf([{ step: 'in_his_name', words: 'sign us both up' }], ['sign us both up. No rush.'])).toHaveLength(3)
  })

  it('a send his words name stays his ask; another kind of send takes it back with its browser and account steps', () => {
    const g: GateResult = { steps: [], why: 'x', by: 'model', asked: [{ step: 'in_his_name', words: 'reply to Dana' }, { step: 'user_browser', words: 'reply to Dana' }, { step: 'user_account', words: 'reply to Dana' }] }
    expect(askedInScope('Reply to Dana with the date.', g).steps).toEqual([])
    const more = askedInScope('Reply to Dana with the date, then post it in the team channel.', g)
    expect([...more.steps].sort()).toEqual(['in_his_name', 'user_account', 'user_browser'])
    expect(more.asked).toBeUndefined()
  })

  it('a limit is kept by another line only when that line forbids something itself, and the record says so', async () => {
    const LIMIT = 'Never state a guess as the cause.'
    const ok = 'Check a cause at its source before you report it; a guess is never told as one.'
    const plain = 'Check a cause at its source before you report it.'
    const keptAt = (line: number, words: string) => async () => JSON.stringify({ kept: [{ line, words }] })
    expect([...(await limitsKeptElsewhere([LIMIT], [plain, ok], keptAt(2, 'a guess is never told as one'), vp.id))]).toEqual([[LIMIT, ok]])
    expect((await limitsKeptElsewhere([LIMIT], [plain, ok], keptAt(1, 'Check a cause at its source'), vp.id)).size).toBe(0)
    // Words that are not in the line it names, or a bare line number, keep nothing (2026-12-20 audit).
    expect((await limitsKeptElsewhere([LIMIT], [plain, ok], keptAt(2, 'never state a guess'), vp.id)).size).toBe(0)
    expect((await limitsKeptElsewhere([LIMIT], [plain, ok], async () => '{"kept":[2]}', vp.id)).size).toBe(0)
    expect((await limitsKeptElsewhere([LIMIT], [plain, ok], async () => 'no json', vp.id)).size).toBe(0)
    // Through the pass: kept by the folded line, not put back, said in the day's record.
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    const render = (lines: string[]) => renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'x', date: '2026-12-15' })))
    await fs.writeFile(guidanceFileOf(vp.id), render([LIMIT, plain]))
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    await fs.writeFile(guidanceFileOf(vp.id), render([ok]))
    const model = async (system: string) => (system.includes('forbids something') && system.includes('"kept"') ? JSON.stringify({ kept: [{ line: 1, words: 'a guess is never told as one' }] }) : '{"lost":[]}')
    await tellLostGuidance(vp, { send: async () => true, callModel: model }, NOW + 60_000)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([ok])
    const day = await fs.readFile(path.join(path.dirname(guidanceFileOf(vp.id)), 'reflections', '2026-12-16.md'), 'utf-8')
    expect(day).toContain('Limits said in other words: 1 guidance line')
  })

  it('a held correction keeps his messages for its check at the send', async () => {
    await updateReflectionState(vp.id, (s) => { s.held = [{ taskId: 't1', at: 'a', date: '2026-12-16', entryAt: 'a', text: 'x', asked: [WORDS] }] }, NOW)
    expect((await readReflectionState(vp.id, NOW)).held?.[0]?.asked).toEqual([WORDS])
    const src = await fs.readFile(path.resolve(__dirname, '../../../src/core/org/reflection/held-corrections.ts'), 'utf-8')
    expect(src).toMatch(/checkCached\(node\.id, h\.text, checkStepOf\(deps\), nowMs, asked\)/)
  })
})
