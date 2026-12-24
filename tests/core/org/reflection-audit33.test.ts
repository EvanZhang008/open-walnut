/**
 * What a reflection may never lose (2026-12-23, the user's lead, for the user), for every node that reflects:
 * - a lesson learned while the guidance is full: it waits beside the file, the team's sessions read it from that pass on;
 * - a guidance its lead tidied: the rewrite stands, and only the user's own words and rules go back; what else it dropped
 *   is kept word for word;
 * - a moment the day's judge calls did not reach: his own words are judged first, the rest wait however long it takes,
 *   and the day's record says how many wait now.
 * All data below is invented.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { limitsAnswer, withLimits, type SaidLimits } from '../../helpers/reflection-limits.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-audit33'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { BURST_MAX, foldBursts, hisWords, MOMENT_MAX_AGE_MS, type Candidate } from '../../../src/core/org/reflection/candidates.js'
import { answerObject } from '../../../src/core/org/reflection/answer-json.js'
import { normalizeForQuote, verifyFinding } from '../../../src/core/org/reflection/judge.js'
import { quotesSomeone, GUIDANCE_LINE_MAX, GUIDANCE_LINES_MAX, GUIDANCE_WAITING_ROOM, lineMaxFor } from '../../../src/core/org/reflection/guidance-budget.js'
import { LIMIT_KEPT_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'
import { LIMITS_UNREAD_MAX, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { droppedLessons, MERGE_SYSTEM, mergeGuidance } from '../../../src/core/org/reflection/guidance-merge.js'
import { writeWaitingFile } from '../../../src/core/org/reflection/guidance-waiting.js'
import { reflectForNode, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { appendDayEntry, guidanceFileOf, parseGuidance, readDayEntries, readGuidance, readWaitingKept, reflectionDayFileOf, renderGuidance, waitingFileOf } from '../../../src/core/org/reflection/records.js'
import { messageSignals, REFLECTION_SIGNALS } from '../../../src/core/org/reflection/signals.js'
import { ASKS_KEPT_IN_EVENING, ASKS_LEND_FROM_HOUR, claimCandidate, spareAskCalls, DAILY_CALLS_EASE_DAYS, DAILY_CALLS_MAX, DAILY_ASKS_MAX, JUDGE_TRIES_MAX, localDate, PENDING_STALE_MS, readReflectionState, releaseClaim, REFUSED_TRIES_MAX, UNREAD_WAIT_MAX_MS, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { teamGuidanceIdentity, teamGuidanceText, waitingShown } from '../../../src/core/org/reflection/team-guidance-hint.js'

const NOW = Date.parse('2026-12-22T22:00:00Z')
const HOUR = 3600_000
const iso = (minAgo: number, now = NOW) => new Date(now - minAgo * 60_000).toISOString()
const BEFORE = 'Shipped the new card layout.'
const LESSON = 'Say only what he proposed when you tell his plan back.'

const NODES = [
  { id: 'node-main', title: 'Main', org_role: 'main', phase: 'IN_PROGRESS', session_id: 'sess-n' },
  { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-n' },
  { id: 'lead-acme', title: 'Acme lead', project: 'Acme', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-n' },
] as Task[]
const workerOf = (node: Task) => ({ id: 'w-1', title: 'Upgrade the dock page', project: node.project ?? 'Inbox', phase: 'IN_PROGRESS', session_id: 'sess-1', ...(node.project ? {} : { parent_task_id: node.id }) }) as Task

const answer = (over: Record<string, unknown> = {}) => JSON.stringify({ verdict: 'bad_decision', why: 'x', finding: {
  kind: 'misread_question', session_quote: BEFORE, user_quote: '', rule_quote: '', what_went_wrong: 'It told his plan with parts he never said.',
  correct_action: 'Tell it as he said it.', already_fixed: false, correction: 'Tell his plan back as he said it.', guidance: LESSON, same_as: 0, skill: null, ...over,
} })

type Msg = { id: string; at: string; text: string }
function deps(node: Task, messages: Msg[], over: Partial<ReflectDeps> = {}) {
  const calls: Array<{ system: string; user: string }> = []
  const sent: string[] = []
  const now = over.nowMs?.() ?? NOW
  const d: ReflectDeps = {
    readTranscript: async () => [
      { role: 'assistant', text: BEFORE, timestamp: new Date(Math.min(now, ...messages.map((m) => Date.parse(m.at))) - HOUR).toISOString() },
      ...messages.map((m) => ({ role: 'user', text: m.text, timestamp: m.at, sentBy: 'person' })),
    ] as never,
    readMessages: async (id) => (id === 'w-1' ? messages : []),
    readThreads: async () => [],
    callModel: async (system, user) => { calls.push({ system, user }); return /THE MOMENT:/.test(user) ? answer({ user_quote: messages.find((m) => user.includes(`THE MOMENT: ${m.at}`))?.text ?? '' }) : '{}' },
    send: async (_t, text) => { sent.push(text); return true },
    confirmSend: async () => true,
    rulesText: async () => '',
    replyLanguage: async () => null,
    nowMs: () => now,
    ...over,
  }
  return { d, calls, sent, judged: () => calls.filter((c) => /THE MOMENT:/.test(c.user)) }
}

const settle = (node: Task, calls: number, now = NOW, sinceDays = 1) => updateReflectionState(node.id, (s) => {
  s.since = new Date(now - sinceDays * 24 * HOUR).toISOString()
  s.day = { date: localDate(now), calls, asks: Math.min(calls, DAILY_ASKS_MAX) }
  s.callsFrom = new Date(now - (DAILY_CALLS_EASE_DAYS + 1) * 24 * HOUR).toISOString()
}, now)
const writeLines = async (node: Task, lines: Array<{ text: string; from?: string; date?: string }>) => {
  await fs.mkdir(path.dirname(guidanceFileOf(node.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(node.id), renderGuidance(node.title, lines))
}
const TOPICS = ['pier', 'anchor', 'harvest', 'lantern', 'canvas', 'bridge', 'orchard', 'violin', 'kettle', 'saddle', 'marble', 'thicket', 'compass', 'ledger', 'pottery']
const fullFile = () => TOPICS.slice(0, GUIDANCE_LINES_MAX).map((t) => ({ text: `Check the ${t} before the ${t} review.`, from: 'x', date: '2026-12-01' }))
const dayText = (node: Task, now = NOW) => fs.readFile(reflectionDayFileOf(node.id, localDate(now)), 'utf-8')

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('his own words come first in the day\'s judge calls', () => {
  it('every signal but an ask that waits on him is his own words (a new one is classed here)', () => {
    expect(REFLECTION_SIGNALS.filter((signal) => !hisWords({ signal }))).toEqual(['needs_ask'])
  })

  it.each(NODES)('$title: with no ask call left, his anger is judged and an ask waits, said in the record', async (node) => {
    await settle(node, DAILY_ASKS_MAX)
    const asking = { ...workerOf(node), id: 'w-2', title: 'Name the dock', user_status: { state: 'needs', source: 'session', ask: 'Which name do you want?', at: iso(20), checkedAt: iso(20), askSessionId: 'sess-2' } } as unknown as Task
    const { d, judged } = deps(node, [{ id: 'm1', at: iso(30), text: 'this is stupid' }])
    const r = await reflectForNode(node, node.title, [node, workerOf(node), asking], d)
    expect(r.findings.map((f) => f.candidate.signal)).toEqual(['frustration'])
    expect(judged()).toHaveLength(1)
    expect(r.skipped).toBe(1)
    expect(await dayText(node)).toMatch(/> Note: Judge budget: 1 moment is not judged yet \(0 of his own words, 1 ask waiting on him\): 1 in "Name the dock" \(w-2\)\./)
  })

  // 2026-12-23: one count for both; his own words passed the asks' limit and one ask was judged all day.
  it.each(NODES)('$title: with the calls for his own words spent, an ask is still judged and his words wait, said in the record', async (node) => {
    const noon = new Date(2026, 11, 22, 12).getTime()
    await settle(node, 0, noon)
    await updateReflectionState(node.id, (s) => { s.day = { date: localDate(noon), calls: DAILY_CALLS_MAX - DAILY_ASKS_MAX } }, noon)
    const asking = { ...workerOf(node), id: 'w-2', title: 'Name the dock', user_status: { state: 'needs', source: 'session', ask: 'Which name do you want?', at: iso(20, noon), checkedAt: iso(20, noon), askSessionId: 'sess-2' } } as unknown as Task
    const { d } = deps(node, [{ id: 'm1', at: iso(30, noon), text: 'this is stupid' }], { nowMs: () => noon })
    const r = await reflectForNode(node, node.title, [node, workerOf(node), asking], d)
    expect(r.findings.map((f) => f.candidate.signal)).toEqual(['needs_ask'])
    expect(r.skipped).toBe(1)
    const s = await readReflectionState(node.id, noon)
    expect(s.day).toMatchObject({ calls: DAILY_CALLS_MAX - DAILY_ASKS_MAX + 1, asks: 1 })
    expect(await dayText(node, noon)).toContain(`${DAILY_CALLS_MAX - DAILY_ASKS_MAX} of today's ${DAILY_CALLS_MAX - DAILY_ASKS_MAX} judge calls for his own words and 1 of ${DAILY_ASKS_MAX} for asks are spent`)
  })

  // 2026-12-24: his 96 calls were spent at 23:31 with 12 of his moments waiting, while 16 of the asks' 32 went unused.
  it.each(NODES)('$title: in the evening his words use the calls the asks left, and an ask that waits keeps its own', async (node) => {
    const late = new Date(2026, 11, 22, 23).getTime()
    const his = DAILY_CALLS_MAX - DAILY_ASKS_MAX
    await settle(node, 0, late)
    await updateReflectionState(node.id, (s) => { s.day = { date: localDate(late), calls: his + DAILY_ASKS_MAX - ASKS_KEPT_IN_EVENING - 1, asks: DAILY_ASKS_MAX - ASKS_KEPT_IN_EVENING - 1 } }, late)
    const asking = { ...workerOf(node), id: 'w-2', title: 'Name the dock', user_status: { state: 'needs', source: 'session', ask: 'Which name do you want?', at: iso(20, late), checkedAt: iso(20, late), askSessionId: 'sess-2' } } as unknown as Task
    const { d } = deps(node, [{ id: 'm1', at: iso(50, late), text: 'this is stupid' }, { id: 'm2', at: iso(30, late), text: 'why is it wrong again' }], { nowMs: () => late })
    const r = await reflectForNode(node, node.title, [node, workerOf(node), asking], d)
    // One call past those kept for asks was left: his words got it, and the ask that waits one of its own.
    expect(r.findings.map((f) => f.candidate.signal === 'needs_ask').sort()).toEqual([false, true])
    expect((await readReflectionState(node.id, late)).day).toMatchObject({ calls: his + DAILY_ASKS_MAX - ASKS_KEPT_IN_EVENING + 1, asks: DAILY_ASKS_MAX - ASKS_KEPT_IN_EVENING })
    expect(spareAskCalls({ date: '', calls: 0 }, 0, new Date(2026, 11, 22, ASKS_LEND_FROM_HOUR - 1, 59).getTime())).toBe(0)
  })

  it('reads as anger what he says when he is not understood', () => {
    for (const t of [
      'the list was there yesterday, come on!', 'did u miss context?', 'did u missi context?', 'please if u don\'t udnersadn understand it, don\'t be like this come on', 'can u refelct on it', 'come on', 'don\'t be like this come on',
      // Test data: "I feel you did not understand at all"; "you do not understand"; "is something wrong with your head"; "no, no, no".
      '\u6211\u89c9\u5f97\u4f60\u6839\u672c\u5c31\u6ca1\u6709\u7406\u89e3', '\u4f60\u4e0d\u7406\u89e3', '\u4f60\u8111\u5b50\u6709\u95ee\u9898\u5427', '\u4e0d\u5bf9\uff0c\u4e0d\u5bf9\uff0c\u8fd9\u4e2a\u592a\u6162',
    ]) expect(messageSignals(t), t).toContain('frustration')
    for (const t of ['The lights come on at night.', 'If you do not understand a rule, ask me.', 'You never lose the context.', '\u6211\u8111\u5b50\u6709\u4e2a\u60f3\u6cd5', 'Add the context to the page.', 'I do not understand Rust yet, teach me.', 'Deploy it when the tests pass.', '\u6211\u7406\u89e3\u4e86']) expect(messageSignals(t), t).toEqual([])
  })
})

describe('a moment the budget left', () => {
  it.each(NODES)('$title: waits past the judging window, counted in each day\'s record, and is judged when a call is there', async (node) => {
    const all = [node, workerOf(node)]
    const messages = [{ id: 'm1', at: iso(30), text: 'this is stupid' }, { id: 'm2', at: iso(90), text: 'the list used to show' }]
    await settle(node, DAILY_CALLS_MAX)
    expect((await reflectForNode(node, node.title, all, deps(node, messages).d)).skipped).toBe(2)
    expect(await dayText(node)).toContain(`Judge budget: 2 moments are not judged yet (2 of his own words, 0 asks waiting on him): 2 in "Upgrade the dock page" (w-1). All ${DAILY_CALLS_MAX} judge calls of today are spent; they wait for the next calls`)
    // A day later the count is that day's own; the older record keeps its last word.
    // Past the window (72 hours), every day's budget spent: still there, never dropped.
    for (const days of [1, 5]) {
      const later = NOW + days * 24 * HOUR
      await updateReflectionState(node.id, (s) => { s.day = { date: localDate(later), calls: DAILY_CALLS_MAX, asks: DAILY_ASKS_MAX } }, later)
      const r = await reflectForNode(node, node.title, all, deps(node, messages, { nowMs: () => later }).d)
      expect(r.skipped, `${days} days on`).toBe(2)
      expect(await dayText(node, later)).toContain('Judge budget: 2 moments are not judged yet')
    }
    const free = NOW + 6 * 24 * HOUR
    expect(free - Date.parse(messages[0]!.at)).toBeGreaterThan(MOMENT_MAX_AGE_MS)
    // The new day's record named none yet: it still says that the ones of days before are judged.
    await updateReflectionState(node.id, (s) => { s.day = { date: localDate(free), calls: 0 } }, free)
    const last = deps(node, messages, { nowMs: () => free })
    const r = await reflectForNode(node, node.title, all, last.d)
    expect(r.findings.map((f) => f.candidate.messages[0]!.id).sort()).toEqual(['m1', 'm2'])
    const s = await readReflectionState(node.id, free)
    expect(Object.keys(s.leftAt ?? {})).toEqual([])
    expect(await dayText(node, free)).toContain('Judge budget: 0 moments wait: every one the budget had left is judged (the last in "Upgrade the dock page")')
  })

  it('is given back by a restart at any age, and a waiting long talk keeps its session', async () => {
    const node = NODES[1]!
    const H = HOUR
    const at = (m: number) => new Date(NOW - 100 * H + m * 60_000).toISOString()
    // Six messages in ten minutes, three of them follow-ups: a long talk of four days ago.
    const talk = ['Add the list.', 'wait', 'so what now', 'Make it blue.', 'then what', 'Ship it.'].map((text, i) => ({ id: `r${i}`, at: at(i * 2), text }))
    const one = { id: 'old', at: at(60), text: 'this is stupid' }
    await settle(node, 0, NOW, 10)
    await updateReflectionState(node.id, (s) => {
      s.leftAt = { 'msg:w-1:old': iso(90 * 60), 'rounds:w-1:r0': iso(90 * 60) }
      // Its judge call was cut by a restart half an hour ago.
      s.seen['msg:w-1:old'] = { at: iso(30), verdict: 'pending', momentAt: one.at }
    }, NOW)
    const { d } = deps(node, [...talk, one])
    d.readTranscript = async (sid: string) => (sid ? [{ role: 'assistant', text: BEFORE, timestamp: at(-5) }, ...[...talk, one].map((m) => ({ role: 'user', text: m.text, timestamp: m.at, sentBy: 'person' }))] : []) as never
    const r = await reflectForNode(node, node.title, [node, workerOf(node)], d)
    expect(r.findings.map((f) => f.candidate.key).sort()).toEqual(['msg:w-1:old', 'rounds:w-1:r0'])
    expect(r.findings.map((f) => f.candidate.sessionId)).toEqual(['sess-1', 'sess-1'])
    expect(r.findings.every((f) => f.verdict.verdict === 'bad_decision')).toBe(true)
  })

  it('from before the switch went on is never judged, waiting or not', async () => {
    const node = NODES[1]!
    await settle(node, 0)
    await updateReflectionState(node.id, (s) => { s.since = iso(60); s.leftAt = { 'msg:w-1:m1': iso(80) } }, NOW)
    expect((await reflectForNode(node, node.title, [node, workerOf(node)], deps(node, [{ id: 'm1', at: iso(90), text: 'this is stupid' }]).d)).judged).toBe(0)
  })

  it('the record\'s count is kept current in one line, in its Markdown and its JSON', async () => {
    const node = NODES[1]!
    const messages = [{ id: 'm1', at: iso(60), text: 'this is stupid' }]
    await settle(node, DAILY_CALLS_MAX)
    await reflectForNode(node, node.title, [node, workerOf(node)], deps(node, messages).d)
    await reflectForNode(node, node.title, [node, workerOf(node)], deps(node, [...messages, { id: 'm2', at: iso(30), text: 'this is so dumb' }]).d)
    const md = await dayText(node)
    expect(md.match(/> Note: Judge budget:/g)).toHaveLength(1)
    expect(md).toContain('Judge budget: 2 moments are not judged yet')
    const json = JSON.parse(await fs.readFile(reflectionDayFileOf(node.id, localDate(NOW)).replace(/\.md$/, '.json'), 'utf-8')) as { notes: Array<{ text: string }> }
    expect(json.notes.filter((n) => n.text.startsWith('Judge budget:')).map((n) => n.text)).toEqual([expect.stringContaining('2 moments')])
  })

  it('nothing in the reflection marks a moment dropped for its age or the budget (a ratchet)', async () => {
    const dir = path.resolve(__dirname, '../../../src/core/org/reflection')
    for (const f of (await fs.readdir(dir)).filter((x) => x.endsWith('.ts'))) expect(await fs.readFile(path.join(dir, f), 'utf-8'), f).not.toContain('skipped_dropped')
  })
})

describe('a judge answer', () => {
  it('with text or a stray brace after its object is read as the answer it is', () => {
    const whole = answer({ user_quote: 'why } is "it" {' })
    expect(answerObject(`Here it is:\n${whole}}`)).toBe(whole)
    expect(answerObject(`${whole}\n\nDone {ok}.`)).toBe(whole)
    // Cut off before it closes: from its first brace to the last there is, for the readers that take what is complete.
    expect(answerObject('{"edits":[{"lines":[1],"text":"a"},{"lines":[2')).toBe('{"edits":[{"lines":[1],"text":"a"}')
    expect(answerObject('no json')).toBe('')
    expect(verifyFinding(`${answer({ user_quote: 'this is stupid' })}}`, { signal: 'frustration', sessionText: BEFORE, userText: 'this is stupid', rulesText: '', guidance: [], pains: [] }).verdict).toBe('bad_decision')
  })

  it('is read in one place (a ratchet)', async () => {
    const dir = path.resolve(__dirname, '../../../src/core/org/reflection')
    for (const f of (await fs.readdir(dir)).filter((x) => x.endsWith('.ts') && x !== 'answer-json.ts')) {
      const src = await fs.readFile(path.join(dir, f), 'utf-8')
      expect(src, f).not.toMatch(/lastIndexOf\('\}'\)/)
      expect(src, f).not.toContain('[\\s\\S]*\\}/')
    }
  })

  it.each(NODES)('$title: refused on his words, it is asked again on a later pass, then named in the record', async (node) => {
    await settle(node, 0)
    const messages = [{ id: 'm1', at: iso(30), text: 'this is stupid' }]
    const bad = async () => answer({ user_quote: 'words he never wrote anywhere' })
    const all = [node, workerOf(node)]
    await reflectForNode(node, node.title, all, deps(node, messages, { callModel: bad }).d)
    expect((await readReflectionState(node.id, NOW)).seen['msg:w-1:m1']).toBeUndefined()
    expect(await dayText(node)).toContain('Judge budget: 1 moment is not judged yet')
    const later = NOW + 10 * 60_000
    await reflectForNode(node, node.title, all, deps(node, messages, { callModel: bad, nowMs: () => later }).d)
    expect((await readReflectionState(node.id, later)).seen['msg:w-1:m1']?.verdict).toBe('unverified')
    const md = await dayText(node)
    expect(md).toContain('Not judged: the judge answered 2 times on the user\'s words of 2026-12-22 21:30 UTC in "Upgrade the dock page" (w-1)')
    expect(md).toContain('"this is stupid"')
  })
})

describe('messages minutes apart', () => {
  const burst = [
    { id: 'b1', at: iso(40), text: 'this is stupid' }, { id: 'b2', at: iso(37), text: 'did u miss context?' }, { id: 'b3', at: iso(35), text: 'come on, the list used to show' },
  ]
  // Few enough calls left that they share one: his moments would take over half of them.
  const SHORT = DAILY_CALLS_MAX - 7

  it('each get a call of their own while calls are plenty, and another complaint does always', async () => {
    const node = NODES[1]!
    await settle(node, 0)
    const plenty = deps(node, burst)
    await reflectForNode(node, node.title, [node, workerOf(node)], plenty.d)
    expect(plenty.judged()).toHaveLength(3)
    const other = foldBursts([
      { key: 'msg:w-1:a', signal: 'regression', task: { id: 'w-1' } as Task, sessionId: 's', messages: [{ id: 'a', at: iso(9), text: 'the list used to show' }], from: iso(9), to: iso(9), why: '' },
      { key: 'msg:w-1:b', signal: 'frustration', task: { id: 'w-1' } as Task, sessionId: 's', messages: [{ id: 'b', at: iso(7), text: 'this is stupid' }], from: iso(7), to: iso(7), why: '' },
    ])
    expect(other).toHaveLength(2)
  })

  it('that wait together while calls are short are judged in one call, all of them read, each settled with it', async () => {
    const node = NODES[1]!
    await settle(node, SHORT)
    const { d, judged } = deps(node, [...burst, { id: 'far', at: iso(10), text: 'why is it slow' }])
    const r = await reflectForNode(node, node.title, [node, workerOf(node)], d)
    expect(judged()).toHaveLength(2)
    const one = r.findings.find((f) => f.candidate.folded)!
    expect(one.candidate.messages.map((m) => m.id)).toEqual(['b1', 'b2', 'b3'])
    // The specific fault leads the anger, as in one message.
    expect(one.candidate.signal).toBe('regression')
    expect(one.candidate.also).toContain('frustration')
    const s = await readReflectionState(node.id, NOW)
    expect(['b1', 'b2', 'b3'].map((id) => s.seen[`msg:w-1:${id}`]?.verdict)).toEqual(['bad_decision', 'bad_decision', 'bad_decision'])
    expect((await readDayEntries(node.id, localDate(NOW)))!.find((e) => e.together)?.together).toBe(3)
    expect(await dayText(node)).toContain('3 messages of his, minutes apart, judged together.')
  })

  it('all wait again when their call fails, said in the record', async () => {
    const node = NODES[1]!
    await settle(node, DAILY_CALLS_MAX - 3)
    const { d } = deps(node, burst, { callModel: async () => { throw new Error('the link dropped') } })
    await reflectForNode(node, node.title, [node, workerOf(node)], d)
    const s = await readReflectionState(node.id, NOW)
    expect(['b1', 'b2', 'b3'].filter((id) => s.seen[`msg:w-1:${id}`])).toEqual([])
    expect(Object.keys(s.leftAt ?? {}).sort()).toEqual(['msg:w-1:b1', 'msg:w-1:b2', 'msg:w-1:b3'])
    expect(await dayText(node)).toContain('Judge budget: 3 moments are not judged yet (3 of his own words, 0 asks waiting on him)')
    expect(await dayText(node)).toContain('The judge model gave no answer a short while ago')
    const later = NOW + HOUR
    const next = deps(node, burst, { nowMs: () => later })
    await reflectForNode(node, node.title, [node, workerOf(node)], next.d)
    expect(next.judged()).toHaveLength(1)
  })

  it('stay apart across tasks, sessions, threads and long gaps, and a call holds only so many', () => {
    const c = (i: number, minute: number, over: Partial<Candidate> = {}): Candidate => ({ key: `msg:w-1:m${i}`, signal: 'frustration', task: { id: 'w-1' } as Task, sessionId: 's1', messages: [{ id: `m${i}`, at: iso(100 - minute), text: 'why' }], from: iso(100 - minute), to: iso(100 - minute), why: '', ...over })
    expect(foldBursts([c(1, 0), c(2, 1, { sessionId: 's2' }), c(3, 2, { task: { id: 'w-2' } as Task }), c(4, 3, { thread: { id: 'th-1', title: 'x' } })])).toHaveLength(4)
    expect(foldBursts([c(1, 0), c(2, 6)])).toHaveLength(2)
    const many = Array.from({ length: BURST_MAX + 1 }, (_, i) => c(i, i))
    expect(foldBursts(many).map((x) => x.messages.length).sort()).toEqual([1, BURST_MAX])
    // Every message stays in exactly one candidate.
    expect(foldBursts(many).flatMap((x) => x.messages.map((m) => m.id)).sort()).toEqual(many.map((x) => x.messages[0]!.id).sort())
  })
})

describe('a lesson learned while the guidance is full', () => {
  it.each(NODES)('$title: waits beside the file, is read by the team\'s sessions from that pass, and leaves once a line holds it', async (node) => {
    await settle(node, 0)
    await writeLines(node, fullFile())
    // Every merge is refused: the rewrite shares nothing with its line.
    const messages = [{ id: 'm1', at: iso(30), text: 'this is stupid' }]
    const { d } = deps(node, messages)
    const base = d.callModel
    d.callModel = async (system, user, id, o) => (system === MERGE_SYSTEM ? JSON.stringify({ line: 1, text: 'Something else entirely.' }) : base(system, user, id, o))
    await reflectForNode(node, node.title, [node, workerOf(node)], d)
    expect((await readGuidance(node.id)).map((l) => l.text)).not.toContain(LESSON)
    expect(await fs.readFile(waitingFileOf(node.id), 'utf-8')).toContain(`- ${LESSON}  (from reflection, ${localDate(NOW)})`)
    expect(await dayText(node)).toMatch(/Rule: none \(not added \(file_full; not merged: .*It waits for a place in guidance-more\.md/)
    const waiting = await readWaitingKept(node.id)
    expect(waiting).toEqual([LESSON])
    const state = { node: node.title, lines: (await readGuidance(node.id)).map((l) => l.text), file: guidanceFileOf(node.id), waiting }
    expect(teamGuidanceText(state)).toContain(`New lessons, not merged into the lines above yet; follow them too:\n- ${LESSON}`)
    expect(teamGuidanceIdentity(state)).toContain(LESSON)
    // A line is freed: the lesson goes in, and the file beside is gone.
    await writeLines(node, fullFile().slice(1))
    const later = NOW + HOUR
    await reflectForNode(node, node.title, [node, workerOf(node)], deps(node, messages, { nowMs: () => later }).d)
    expect((await readGuidance(node.id)).map((l) => l.text)).toContain(LESSON)
    expect(await readWaitingKept(node.id)).toEqual([])
  })

  it('takes only its own room of the hint, the newest first', () => {
    const waiting = Array.from({ length: 9 }, (_, i) => `Lesson ${i} ${'x'.repeat(90)}`)
    const shown = waitingShown({ waiting })
    expect(shown[0]).toBe(waiting[0])
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.length).toBeLessThan(waiting.length)
    const text = teamGuidanceText({ node: 'Marina VP', lines: ['One rule.'], file: 'f', waiting })
    expect(text.length - teamGuidanceText({ node: 'Marina VP', lines: ['One rule.'], file: 'f' }).length).toBeLessThanOrEqual(GUIDANCE_WAITING_ROOM + 1)
  })

  it('lists the day\'s newest first, stays as it is while the step check gives no answer, and says the older ones', async () => {
    const node = NODES[1]!
    await updateReflectionState(node.id, () => {}, NOW)
    await writeLines(node, fullFile())
    const said = { violet: 'Name the harbour in every notice.', crimson: 'Count the boats twice before supper.', amber: 'Fold old sails into the dry shed.', cobalt: 'Ring the bell when fog arrives.' }
    const words = Object.keys(said) as Array<keyof typeof said>
    for (const [i, w] of words.entries()) await appendDayEntry(node.id, node.title, localDate(NOW), {
      at: iso(60 - i * 10), signal: 'frustration', task: { id: 'w-1', title: 'x' }, finding: JSON.parse(answer({ guidance: said[w] })).finding,
      corrected: 'off', rule: { kind: 'none', text: 'not added (file_full; not merged: x): x' },
    })
    await writeWaitingFile(node, node.title, {}, NOW)
    const listed = await readWaitingKept(node.id)
    expect(listed.map((t) => words.find((w) => t === said[w]))).toEqual([...words].reverse())
    // A gate version reset empties the kept verdicts and the model is down: the list stays.
    await updateReflectionState(node.id, (s) => { s.stepChecked = {} }, NOW)
    let asked = 0
    await writeWaitingFile(node, node.title, { checkStep: async () => { asked++; throw new Error('down') } }, NOW)
    expect(await readWaitingKept(node.id)).toEqual(listed)
    expect(asked).toBeLessThanOrEqual(3)
  })

  it('joins a line longer than the usual limit without growing it, and a refused answer is tried once more with the reason', async () => {
    const node = NODES[1]!
    await updateReflectionState(node.id, () => {}, NOW)
    const long = `Check a status at its source before you report it, name where you read it and when; never state a guess as the cause; ${'say what the number counts, the unit and the base it is compared with, '.repeat(2)}then the conclusion first.`
    expect(long.length).toBeGreaterThan(GUIDANCE_LINE_MAX)
    expect(lineMaxFor([long])).toBe(long.length)
    await writeLines(node, [{ text: long, from: 'x', date: '2026-12-01' }])
    const good = 'Check a status at its source before you report it, name where you read it and when; never state a guess as the cause; say what the number counts, its unit and base, the conclusion first; tell his plan back with only what he proposed.'
    expect(good.length).toBeGreaterThan(GUIDANCE_LINE_MAX)
    const asked: string[] = []
    const model = async (system: string, user: string) => {
      if (system !== MERGE_SYSTEM) return JSON.stringify({ limits: [{ edit: 1, limit: 'never state a guess as the cause', kept: user.split('NEW: ')[1]!.includes('never state a guess') ? 'never state a guess as the cause' : '' }], lost: [] })
      asked.push(user)
      return JSON.stringify({ line: 1, text: asked.length === 1 ? good.replace('never state a guess as the cause; ', '') : good })
    }
    const r = await mergeGuidance(node, node.title, { text: LESSON, from: 'x', date: '2026-12-22' }, { callModel: model, replyLanguage: async () => null }, NOW)
    expect(r).toMatchObject({ kind: 'merged', text: good })
    expect(asked).toHaveLength(2)
    expect(asked[0]).not.toContain('REFUSED BEFORE')
    expect(asked[1]).toContain('REFUSED BEFORE: your last answer was not taken: the rewrite drops a limit: "never state a guess as the cause"')
  })
})

describe('a guidance its lead tidied', () => {
  const LIMIT = 'Never state a guess as the cause of an outage.'
  const PLAIN = 'Rewrite a card so it reads alone, the recommendation first.'
  const QUOTE = 'Colours: his words: "only ever use the blue one on the dock page"'
  const HIS = 'Never move the anchor list.'
  // No limit, no quote, no source note: his all the same.
  const HIS_PLAIN = 'Write every page title in plain English words.'
  const SHORT = 'A card reads alone, the recommendation first.'

  it.each(NODES)('$title: stands as written; his words and his own line go back word for word, and what else it dropped is kept beside it', async (node) => {
    await updateReflectionState(node.id, () => {}, NOW)
    await writeLines(node, [{ text: LIMIT, from: 'x', date: '2026-12-01' }, { text: PLAIN, from: 'x', date: '2026-12-01' }, { text: QUOTE, from: 'the user', date: '2026-12-01' }, { text: HIS }, { text: HIS_PLAIN }])
    await markGuidanceSeen(node.id, NOW)
    await writeLines(node, [{ text: SHORT, from: 'your team', date: '2026-12-22' }])
    const sent: string[] = []
    const rules = 'Dock page: "only ever use the blue one on the dock page".'
    // The model reads his plain line as gone, every other sentence as said by the short one.
    const callModel = withLimits(async (system: string, user: string) => {
      if (!system.includes('"lost"')) return '{}'
      const n = user.split('\n').findIndex((l) => l.includes('plain English'))
      return JSON.stringify({ lost: n > 0 ? [n] : [] })
    }, { [LIMIT]: [{ limit: LIMIT }], [HIS]: [{ limit: HIS }] })
    expect(await tellLostGuidance(node, { send: async (_t, text) => { sent.push(text); return true }, userRules: async () => rules, callModel }, NOW + 60_000)).toBe(true)
    const now = await readGuidance(node.id)
    expect(now[0]).toEqual({ text: SHORT, from: 'your team', date: '2026-12-22' })
    expect(now.map((l) => l.text).sort()).toEqual([SHORT, QUOTE, HIS, HIS_PLAIN].sort())
    // His own line still reads as his: no source note came with it.
    expect(now.find((l) => l.text === HIS)?.from).toBeUndefined()
    await writeWaitingFile(node, node.title, {}, NOW + 60_000)
    const more = await fs.readFile(waitingFileOf(node.id), 'utf-8')
    expect(parseGuidance(more).map((l) => l.text)).toEqual([LIMIT])
    // Kept for the lead, never a lesson for the sessions.
    expect(await readWaitingKept(node.id)).toEqual([])
    expect(sent[0]).toContain('Your rewrite of the team guidance stands.')
    expect(sent[0]).toContain(`- ${LIMIT}`)
    expect(await dayText(node, NOW + 60_000)).toContain('Kept beside the guidance: 1 line or sentence')
    // The next pass leaves the file as it is.
    const before = await fs.readFile(guidanceFileOf(node.id), 'utf-8')
    await tellLostGuidance(node, { send: async () => true, userRules: async () => rules, callModel }, NOW + 120_000)
    expect(await fs.readFile(guidanceFileOf(node.id), 'utf-8')).toBe(before)
    // An older build that ran meanwhile dropped the state's list: the file gives it back.
    await updateReflectionState(node.id, (s) => { delete s.setAside }, NOW + 150_000)
    await writeWaitingFile(node, node.title, {}, NOW + 150_000)
    expect((await readReflectionState(node.id, NOW + 150_000)).setAside).toEqual([{ at: '2026-12-22', text: LIMIT }])
    // Said again in a line: it leaves the list.
    await writeLines(node, [{ text: SHORT, from: 'x', date: '2026-12-22' }, { text: LIMIT, from: 'x', date: '2026-12-22' }])
    await writeWaitingFile(node, node.title, {}, NOW + 180_000)
    expect(await fs.access(waitingFileOf(node.id)).then(() => true, () => false)).toBe(false)
  })

  it('is told once what it left out, never the next day again, and a line the step check held is kept beside it too', async () => {
    const node = NODES[1]!
    // Invented: a line an earlier step check named, with a rule of its own beside the step.
    const HELD = 'Post the notes yourself; never write a key into a document.'
    await updateReflectionState(node.id, (s) => { s.linesHeldTold = [normalizeForQuote(HELD)] }, NOW)
    await writeLines(node, [{ text: LIMIT, from: 'x', date: '2026-12-01' }, { text: HELD, from: 'x', date: '2026-12-01' }])
    await markGuidanceSeen(node.id, NOW)
    await writeLines(node, [{ text: SHORT, from: 'x', date: '2026-12-22' }])
    const sent: string[] = []
    const send = async (_t: Task, text: string) => { sent.push(text); return true }
    await tellLostGuidance(node, { send }, NOW + 60_000)
    await writeWaitingFile(node, node.title, {}, NOW + 60_000)
    expect(parseGuidance(await fs.readFile(waitingFileOf(node.id), 'utf-8')).map((l) => l.text).sort()).toEqual([HELD, LIMIT].sort())
    expect(sent).toHaveLength(1)
    for (const h of [1, 25, 49]) await tellLostGuidance(node, { send }, NOW + h * HOUR)
    expect(sent).toHaveLength(1)
  })

  it('reads short labels in straight quotes as no quote of anyone', () => {
    expect(quotesSomeone('Never write "here", "it" or "that one" on a card; name the thing.')).toBe(false)
    expect(quotesSomeone('His words: "never the red one on the dock page".')).toBe(true)
  })

  it('keeps every sentence of a long rewrite, uncut and past the ones a note names', async () => {
    const node = NODES[1]!
    await updateReflectionState(node.id, () => {}, NOW)
    const lines = TOPICS.map((t) => `Never paint the ${t} without the ${t} keeper beside the ${t} gate ${'and a second look at every corner of it '.repeat(8)}today.`)
    await writeLines(node, lines.map((text) => ({ text, from: 'x', date: '2026-12-01' })))
    await markGuidanceSeen(node.id, NOW)
    await writeLines(node, [{ text: SHORT, from: 'x', date: '2026-12-22' }])
    await tellLostGuidance(node, { send: async () => true }, NOW + 60_000)
    await writeWaitingFile(node, node.title, {}, NOW + 60_000)
    const more = parseGuidance(await fs.readFile(waitingFileOf(node.id), 'utf-8')).map((l) => l.text)
    for (const l of lines) expect(more).toContain(l)
  })
})

/** A sentence is gone when no line of NEW FILE holds it; `limits` are those the model reads in the old lines. */
const rewriteModel = (log: string[] = [], limits: SaidLimits = {}) => async (system: string, user: string) => {
  log.push(system === LIMIT_KEPT_SYSTEM ? 'limits' : 'meaning')
  if (system === LIMIT_KEPT_SYSTEM) return limitsAnswer(user, limits)
  const [asked, file] = user.split('NEW FILE') as [string, string]
  return JSON.stringify({ limits: [], lost: asked.split('\n').flatMap((l) => { const m = /^(\d+)\. (.*)$/.exec(l); return m && !normalizeForQuote(file).includes(normalizeForQuote(m[2]!)) ? [Number(m[1])] : [] }) })
}

describe('a rewrite never takes a line without a trace', () => {
  const KEPT = { text: 'A card reads alone, the recommendation first.', from: 'x', date: '2026-12-22' }
  const node = NODES[1]!
  const rewrite = async (before: Array<{ text: string; from?: string; date?: string }>, after = [KEPT], over: Record<string, unknown> = {}) => {
    await updateReflectionState(node.id, () => {}, NOW)
    await writeLines(node, before)
    await markGuidanceSeen(node.id, NOW)
    await writeLines(node, after)
    await tellLostGuidance(node, { send: async () => true, callModel: rewriteModel(), ...over }, NOW + 60_000)
    await writeWaitingFile(node, node.title, {}, NOW + 60_000)
    return { lines: (await readGuidance(node.id)).map((l) => l.text), more: await fs.readFile(waitingFileOf(node.id), 'utf-8').catch(() => '') }
  }

  it.each([
    ['plain', 'Write every page title in plain English words.'],
    ['with a label in quotes', 'Call the first page "the dock overview page" in every title.'],
    ['a limit with a label in quotes', 'Never call the first page "the dock overview page" in a title.'],
    ['with a short label', 'Call the page "Dock" in every title.'],
  ])('a line he wrote himself goes back once, %s; the same line of a session is kept beside', async (_n, line) => {
    expect((await rewrite([{ text: line }, KEPT])).lines).toContain(line)
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    const other = await rewrite([{ text: line, from: 'some task', date: '2026-12-01' }, KEPT])
    expect(other.lines).toEqual([KEPT.text])
    expect(other.more).toContain(line.replace(/\.$/, ''))
  })

  it.each([[undefined], ['some task']])('what a line says beside a limit kept elsewhere is weighed too (source: %s)', async (from) => {
    const line = 'Never deploy on weekends; write every page title in plain English words.'
    const other = 'Friday releases are forbidden, do not start them.'
    const r = await rewrite([{ text: line, ...(from ? { from, date: '2026-12-01' } : {}) }], [{ ...KEPT, text: other }], { callModel: rewriteModel([], { [line]: [{ limit: 'Never deploy on weekends', keptBy: 'do not start them' }] }) })
    if (from) expect(r.more).toContain('write every page title in plain English words')
    else expect(r.lines).toContain(line)
  })

  it('what is kept beside the guidance survives an older build and a new loss before the first pass back', async () => {
    const a = 'Paint the pier green before the harvest review.'
    const b = 'Count the kettles twice before the orchard supper.'
    expect((await rewrite([{ text: a, from: 'x', date: '2026-12-01' }, KEPT])).more).toContain(a)
    // The older build drops the state fields it does not know; its last pass saw line b.
    await updateReflectionState(node.id, (s) => { delete s.setAside; delete s.lostAsks }, NOW + 2 * 60_000)
    const { more } = await rewrite([{ text: b, from: 'x', date: '2026-12-01' }, KEPT])
    expect(more).toContain(a)
    expect(more).toContain(b)
  })

  it('a line typed into guidance-more.md by hand changes nothing, pass after pass', async () => {
    const a = 'Paint the pier green before the harvest review.'
    await rewrite([{ text: a, from: 'x', date: '2026-12-01' }, KEPT])
    const file = waitingFileOf(node.id)
    await fs.appendFile(file, '- Ask the dock team before a lantern swap.\n')
    const passes: string[] = []
    for (let i = 0; i < 4; i++) { await writeWaitingFile(node, node.title, {}, NOW + (2 + i) * 60_000); passes.push(await fs.readFile(file, 'utf-8')) }
    expect(new Set(passes).size).toBe(1)
    expect((await readReflectionState(node.id, NOW)).setAside?.map((x) => x.text.replace(/\.$/, ''))).toEqual([a.replace(/\.$/, '')])
  })

  // What a rewrite forbids no longer could not be read: nothing is decided, and the next pass asks again.
  it('waits when the model cannot say what left, and is settled once it can', async () => {
    const line = 'Never deploy on weekends.'
    const old = [{ text: line, from: 'x', date: '2026-12-01' }, KEPT]
    const down = async () => { throw new Error('the link dropped') }
    const r = await rewrite(old, [KEPT], { callModel: down })
    expect(r.lines).toEqual([KEPT.text])
    expect(r.more).not.toContain('Never deploy')
    await tellLostGuidance(node, { send: async () => true, callModel: rewriteModel([], { [line]: [{ limit: line }] }) }, NOW + 5 * 60_000)
    expect((await readReflectionState(node.id, NOW)).setAside?.map((x) => x.text)).toEqual([line])
  })

  // Review of the 12-24 change: an answer that never reads would have stopped the check for good.
  it('is settled on the safe side when the model never says: his line goes back, another is set aside whole', async () => {
    const mine = 'Never move the anchor list.'
    const other = 'Never deploy on weekends.'
    let calls = 0
    const down = async () => { calls++; return 'cut off {"lines":[' }
    await rewrite([{ text: mine }, { text: other, from: 'x', date: '2026-12-01' }, KEPT], [KEPT], { callModel: down })
    for (let i = 2; i <= LIMITS_UNREAD_MAX; i++) {
      expect((await readGuidance(node.id)).map((l) => l.text)).toEqual([KEPT.text])
      await tellLostGuidance(node, { send: async () => true, callModel: down }, NOW + i * 5 * 60_000)
    }
    expect((await readGuidance(node.id)).map((l) => l.text)).toContain(mine)
    const s = await readReflectionState(node.id, NOW)
    expect(s.setAside?.map((x) => x.text)).toContain(other)
    expect(s.limitsUnread).toBeUndefined()
    const spent = calls
    for (let i = 5; i < 9; i++) await tellLostGuidance(node, { send: async () => true, callModel: down }, NOW + i * 5 * 60_000)
    expect(calls).toBe(spent)
  })

  const WEEKENDS: SaidLimits = { 'Never deploy on weekends.': [{ limit: 'Never deploy on weekends', keptBy: 'do not start them' }] }
  it.each([
    ['no session to tell', { confirmSend: async () => 'no_session' as const }],
    ['a note that fails', { send: async () => false }],
  ])('asks the model about one rewrite once, not at every pass: %s', async (_n, over) => {
    const log: string[] = []
    await rewrite([{ text: 'Never deploy on weekends.', from: 'x', date: '2026-12-01' }, { text: 'Fold the sails before supper.', from: 'x', date: '2026-12-01' }], [{ ...KEPT, text: 'Friday releases are forbidden, do not start them.' }], { callModel: rewriteModel(log, WEEKENDS), ...over })
    const first = log.length
    for (let i = 2; i <= 10; i++) await tellLostGuidance(node, { send: async () => true, callModel: rewriteModel(log, WEEKENDS), ...over }, NOW + i * 5 * 60_000)
    expect(log.length).toBe(first)
    expect((await dayText(node)).match(/Limits said in other words/g)).toHaveLength(1)
  })

  it('an inch mark opens no quote', () => {
    expect(quotesSomeone('On a 13" page: "only ever use the blue one".')).toBe(true)
  })
})

describe('a moment that could not be judged is judged later or named', () => {
  const node = NODES[1]!
  const all = [node, workerOf(node)]
  const angry: Msg[] = [{ id: 'm1', at: iso(30), text: 'this is stupid' }]
  const unpause = () => updateReflectionState(node.id, (s) => { delete s.judgeFailedAt }, NOW)

  it('one whose call fails each time is named after the last try, never called judged', async () => {
    await settle(node, 0)
    const { d } = deps(node, angry, { callModel: async () => { throw new Error('prompt too long') } })
    for (let i = 0; i < JUDGE_TRIES_MAX; i++) { await unpause(); await reflectForNode(node, node.title, all, d) }
    const text = await dayText(node)
    expect(text).toMatch(/Not judged: the judge failed \d+ times on the user's words .* "this is stupid"/)
    expect(text).toContain('or named under "Not judged" here')
  })

  it.each([
    ['throws', async () => { throw new Error('host offline') }],
    ['answers nothing', async () => [] as never],
  ])('one whose session %s waits at no cost and is judged once it can be read', async (_n, readTranscript) => {
    await settle(node, 5)
    const off = deps(node, angry, { readTranscript })
    for (let i = 0; i < JUDGE_TRIES_MAX + 2; i++) await reflectForNode(node, node.title, all, off.d)
    expect(off.judged()).toHaveLength(0)
    const s = await readReflectionState(node.id, NOW)
    expect(s.day.calls).toBe(5)
    expect(Object.keys(s.leftAt ?? {})).toEqual(['msg:w-1:m1'])
    expect(await dayText(node)).toContain('the session of 1 could not be read')
    const on = deps(node, angry)
    expect((await reflectForNode(node, node.title, all, on.d)).findings[0]?.verdict.verdict).toBe('bad_decision')
  })

  it('a call given back returns to its own kind', async () => {
    await settle(node, 0)
    await claimCandidate(node.id, 'ask:w-2:a1', NOW, DAILY_ASKS_MAX, { ask: true })
    await claimCandidate(node.id, 'msg:w-1:m1', NOW, DAILY_CALLS_MAX, {})
    expect((await readReflectionState(node.id, NOW)).day).toMatchObject({ calls: 2, asks: 1 })
    await releaseClaim(node.id, 'ask:w-2:a1', NOW, { unread: true, ask: true })
    expect((await readReflectionState(node.id, NOW)).day).toMatchObject({ calls: 1, asks: 0 })
    await releaseClaim(node.id, 'msg:w-1:m1', NOW, { unread: true })
    expect((await readReflectionState(node.id, NOW)).day).toMatchObject({ calls: 0, asks: 0 })
  })

  it('waits for its session from the first failed read, not from when it first waited for a call', async () => {
    await settle(node, 0, NOW, 10)
    await updateReflectionState(node.id, (s) => { s.leftAt = { 'msg:w-1:m1': new Date(NOW - UNREAD_WAIT_MAX_MS - HOUR).toISOString() } }, NOW)
    await reflectForNode(node, node.title, all, deps(node, angry, { readTranscript: async () => { throw new Error('host offline') } }).d)
    expect((await readReflectionState(node.id, NOW)).seen['msg:w-1:m1']).toBeUndefined()
    expect(await dayText(node)).not.toContain('Not judged: the session')
  })

  it('an empty window of one moment holds back no other of its session', async () => {
    await settle(node, 0)
    const two: Msg[] = [{ id: 'm1', at: iso(200), text: 'this is stupid' }, { id: 'm2', at: iso(30), text: 'this is so dumb' }]
    const { d, judged } = deps(node, two)
    const read = d.readTranscript
    d.readTranscript = async (id, o) => (o.before && Date.parse(o.before) > NOW - HOUR ? [] : read(id, o))
    await reflectForNode(node, node.title, all, d)
    expect(judged()).toHaveLength(1)
    expect(Object.keys((await readReflectionState(node.id, NOW)).leftAt ?? {})).toEqual(['msg:w-1:m2'])
  })

  it('one whose session stays unreadable is named in the end', async () => {
    await settle(node, 0)
    const readTranscript = async () => { throw new Error('host offline') }
    await reflectForNode(node, node.title, all, deps(node, angry, { readTranscript }).d)
    const later = NOW + UNREAD_WAIT_MAX_MS + HOUR
    await reflectForNode(node, node.title, all, deps(node, angry, { readTranscript, nowMs: () => later }).d)
    expect(await dayText(node, later)).toContain('Not judged: the session could not be read for')
    expect((await readReflectionState(node.id, later)).leftAt ?? {}).toEqual({})
  })

  it('an ask whose judgment is refused is judged once more, then named', async () => {
    await settle(node, 0)
    const asking = { ...workerOf(node), user_status: { state: 'needs', source: 'session', ask: 'Pick the dock colour?', at: iso(20), checkedAt: iso(20), askSessionId: 'sess-1' } } as unknown as Task
    const { d, calls } = deps(node, [], { callModel: async (system, user) => { calls.push({ system, user }); return 'no answer I can give' } })
    for (let i = 0; i < REFUSED_TRIES_MAX + 1; i++) await reflectForNode(node, node.title, [node, asking], d)
    // One judgment asks twice when no JSON comes back (judge.ts).
    expect(calls.filter((c) => /THE MOMENT:/.test(c.user))).toHaveLength(2 * REFUSED_TRIES_MAX)
    expect(await dayText(node)).toMatch(/Not judged: the judge answered .* on the ask of .*Pick the dock colour/)
  })

  it('one written just before the server stood still for days is still read', async () => {
    await settle(node, 0, NOW, 10)
    const late: Msg[] = [{ id: 'm1', at: iso(1), text: 'this is stupid' }]
    // Too fresh: its session may still be answering.
    expect((await reflectForNode(node, node.title, all, deps(node, late).d)).judged).toBe(0)
    const later = NOW + MOMENT_MAX_AGE_MS + 24 * HOUR
    expect((await reflectForNode(node, node.title, all, deps(node, late, { nowMs: () => later }).d)).judged).toBe(1)
  })

  it('a lesson whose record cannot be written is kept until it can be', async () => {
    await settle(node, 0)
    const dir = path.dirname(reflectionDayFileOf(node.id, localDate(NOW)))
    await fs.mkdir(path.dirname(dir), { recursive: true })
    // No room for a line: the lesson lives in the day's record alone.
    await writeLines(node, fullFile())
    await fs.writeFile(dir, 'not a directory')
    const { d, sent, judged } = deps(node, angry)
    await reflectForNode(node, node.title, all, d)
    const passes = [NOW + PENDING_STALE_MS + 60_000, NOW + PENDING_STALE_MS + 6 * 60_000, NOW + PENDING_STALE_MS + 11 * 60_000]
    await reflectForNode(node, node.title, all, { ...d, nowMs: () => passes[0]! })
    expect(Object.keys((await readReflectionState(node.id, NOW)).judgedFindings ?? {})).toEqual(['msg:w-1:m1'])
    await fs.rm(dir)
    await reflectForNode(node, node.title, all, { ...d, nowMs: () => passes[1]! })
    await reflectForNode(node, node.title, all, { ...d, nowMs: () => passes[2]! })
    expect((await droppedLessons(node.id, NOW)).map((l) => l.text)).toContain(LESSON)
    expect(await readDayEntries(node.id, localDate(NOW))).toHaveLength(1)
    expect((await readReflectionState(node.id, NOW)).judgedFindings ?? {}).toEqual({})
    // Judged and sent once.
    expect(judged()).toHaveLength(1)
    expect(sent.filter((t) => t.includes('Tell his plan back'))).toHaveLength(1)
  })
})

describe('what stays apart and what stays quick', () => {
  it('two faults he names minutes apart keep a call each; anger beside one shares it', () => {
    const c = (i: number, signal: Candidate['signal'], also: Candidate['also'] = []): Candidate => ({ key: `msg:w-1:m${i}`, signal, ...(also.length ? { also } : {}), task: { id: 'w-1' } as Task, sessionId: 's1', messages: [{ id: `m${i}`, at: iso(10 - i), text: 'why' }], from: iso(10 - i), to: iso(10 - i), why: '' })
    expect(foldBursts([c(1, 'regression', ['frustration']), c(2, 'not_for_user', ['frustration'])])).toHaveLength(2)
    expect(foldBursts([c(1, 'regression', ['frustration']), c(2, 'frustration'), c(3, 'not_for_user', ['frustration'])])).toHaveLength(2)
    expect(foldBursts([c(1, 'regression', ['frustration']), c(2, 'frustration')])).toHaveLength(1)
  })
})
