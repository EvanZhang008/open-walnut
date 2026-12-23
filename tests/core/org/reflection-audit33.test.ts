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

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-audit33'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { BURST_MAX, foldBursts, hisWords, MOMENT_MAX_AGE_MS, type Candidate } from '../../../src/core/org/reflection/candidates.js'
import { GUIDANCE_LINE_MAX, GUIDANCE_LINES_MAX, GUIDANCE_WAITING_ROOM, lineMaxFor } from '../../../src/core/org/reflection/guidance-budget.js'
import { markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { MERGE_SYSTEM, mergeGuidance } from '../../../src/core/org/reflection/guidance-merge.js'
import { writeWaitingFile } from '../../../src/core/org/reflection/guidance-waiting.js'
import { reflectForNode, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { guidanceFileOf, parseGuidance, readDayEntries, readGuidance, readWaitingKept, reflectionDayFileOf, renderGuidance, waitingFileOf } from '../../../src/core/org/reflection/records.js'
import { messageSignals, REFLECTION_SIGNALS } from '../../../src/core/org/reflection/signals.js'
import { DAILY_CALLS_EASE_DAYS, DAILY_CALLS_MAX, DAILY_CALLS_RESERVED, localDate, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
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
    callModel: async (system, user) => { calls.push({ system, user }); return /THE MOMENT:/.test(user) ? answer({ user_quote: messages.find((m) => user.includes(m.text))?.text ?? '' }) : '{}' },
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
  s.day = { date: localDate(now), calls }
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

  it.each(NODES)('$title: with only the kept calls left, his anger is judged and an ask waits, said in the record', async (node) => {
    await settle(node, DAILY_CALLS_MAX - DAILY_CALLS_RESERVED)
    const asking = { ...workerOf(node), id: 'w-2', title: 'Name the dock', user_status: { state: 'needs', source: 'session', ask: 'Which name do you want?', at: iso(20), checkedAt: iso(20), askSessionId: 'sess-2' } } as unknown as Task
    const { d, judged } = deps(node, [{ id: 'm1', at: iso(30), text: 'this is stupid' }])
    const r = await reflectForNode(node, node.title, [node, workerOf(node), asking], d)
    expect(r.findings.map((f) => f.candidate.signal)).toEqual(['frustration'])
    expect(judged()).toHaveLength(1)
    expect(r.skipped).toBe(1)
    expect(await dayText(node)).toMatch(/> Note: Judge budget: 1 moment is not judged yet \(0 of his own words, 1 ask waiting on him\): 1 in "Name the dock" \(w-2\)\./)
  })

  it('reads as anger what he says when he is not understood', () => {
    for (const t of [
      'did u miss context?', 'did u missi context?', 'please if u don\'t udnersadn understand it, don\'t be like this', 'can u refelct on it', 'come on',
      // Test data: "I feel you did not understand at all"; "you do not understand"; "is something wrong with your head"; "no, no, no".
      '\u6211\u89c9\u5f97\u4f60\u6839\u672c\u5c31\u6ca1\u6709\u7406\u89e3', '\u4f60\u4e0d\u7406\u89e3', '\u4f60\u8111\u5b50\u6709\u95ee\u9898\u5427', '\u4e0d\u5bf9\uff0c\u4e0d\u5bf9\uff0c\u8fd9\u4e2a\u592a\u6162',
    ]) expect(messageSignals(t), t).toContain('frustration')
    for (const t of ['Add the context to the page.', 'I do not understand Rust yet, teach me.', 'Deploy it when the tests pass.', '\u6211\u7406\u89e3\u4e86']) expect(messageSignals(t), t).toEqual([])
  })
})

describe('a moment the budget left', () => {
  it.each(NODES)('$title: waits past the judging window, counted in each day\'s record, and is judged when a call is there', async (node) => {
    const all = [node, workerOf(node)]
    const messages = [{ id: 'm1', at: iso(30), text: 'this is stupid' }, { id: 'm2', at: iso(90), text: 'the list used to show' }]
    await settle(node, DAILY_CALLS_MAX)
    expect((await reflectForNode(node, node.title, all, deps(node, messages).d)).skipped).toBe(2)
    expect(await dayText(node)).toContain('Judge budget: 2 moments are not judged yet (2 of his own words, 0 asks waiting on him): 2 in "Upgrade the dock page" (w-1). All 64 judge calls of today are spent; they wait for the next calls')
    // A day later the count is that day's own; the older record keeps its last word.
    // Past the window (72 hours), every day's budget spent: still there, never dropped.
    for (const days of [1, 5]) {
      const later = NOW + days * 24 * HOUR
      await updateReflectionState(node.id, (s) => { s.day = { date: localDate(later), calls: DAILY_CALLS_MAX } }, later)
      const r = await reflectForNode(node, node.title, all, deps(node, messages, { nowMs: () => later }).d)
      expect(r.skipped, `${days} days on`).toBe(2)
      expect(await dayText(node, later)).toContain('Judge budget: 2 moments are not judged yet')
    }
    const free = NOW + 6 * 24 * HOUR
    expect(free - Date.parse(messages[0]!.at)).toBeGreaterThan(MOMENT_MAX_AGE_MS)
    await updateReflectionState(node.id, (s) => { s.day = { date: localDate(free), calls: 0, budgetLeft: ['x'], budgetLeftCount: 1, leftSaid: 'x' } }, free)
    const last = deps(node, messages, { nowMs: () => free })
    const r = await reflectForNode(node, node.title, all, last.d)
    expect(r.findings.map((f) => f.candidate.messages[0]!.id).sort()).toEqual(['m1', 'm2'])
    const s = await readReflectionState(node.id, free)
    expect(Object.keys(s.leftAt ?? {})).toEqual([])
    expect(await dayText(node, free)).toContain('Judge budget: 0 moments wait')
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

describe('messages minutes apart', () => {
  const burst = [
    { id: 'b1', at: iso(40), text: 'this is stupid' }, { id: 'b2', at: iso(37), text: 'did u miss context?' }, { id: 'b3', at: iso(35), text: 'come on, the list used to show' },
  ]

  it('that wait together are judged in one call, all of them read, each settled with it', async () => {
    const node = NODES[1]!
    await settle(node, 0)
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

  it('all wait again when their call fails', async () => {
    const node = NODES[1]!
    await settle(node, 0)
    const { d } = deps(node, burst, { callModel: async () => { throw new Error('the link dropped') } })
    await reflectForNode(node, node.title, [node, workerOf(node)], d)
    const s = await readReflectionState(node.id, NOW)
    expect(['b1', 'b2', 'b3'].filter((id) => s.seen[`msg:w-1:${id}`])).toEqual([])
    const later = NOW + 2 * HOUR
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
      if (system !== MERGE_SYSTEM) return '{"lost":[]}'
      asked.push(user)
      return JSON.stringify({ line: 1, text: asked.length === 1 ? good.replace('never state a guess as the cause; ', '') : good })
    }
    const r = await mergeGuidance(node, node.title, { text: LESSON, from: 'x', date: '2026-12-22' }, { callModel: model, replyLanguage: async () => null }, NOW)
    expect(r).toMatchObject({ kind: 'merged', text: good })
    expect(asked).toHaveLength(2)
    expect(asked[0]).not.toContain('REFUSED BEFORE')
    expect(asked[1]).toContain('REFUSED BEFORE: your last answer was not taken: the rewrite drops a limit of the line')
  })
})

describe('a guidance its lead tidied', () => {
  const LIMIT = 'Never state a guess as the cause of an outage.'
  const PLAIN = 'Rewrite a card so it reads alone, the recommendation first.'
  const QUOTE = 'Colours: his words: "only ever use the blue one on the dock page"'
  const HIS = 'Never move the anchor list.'
  const SHORT = 'A card reads alone, the recommendation first.'

  it.each(NODES)('$title: stands as written; his words and his own line go back word for word, and what else it dropped is kept beside it', async (node) => {
    await updateReflectionState(node.id, () => {}, NOW)
    await writeLines(node, [{ text: LIMIT, from: 'x', date: '2026-12-01' }, { text: PLAIN, from: 'x', date: '2026-12-01' }, { text: QUOTE, from: 'the user', date: '2026-12-01' }, { text: HIS }])
    await markGuidanceSeen(node.id, NOW)
    await writeLines(node, [{ text: SHORT, from: 'your team', date: '2026-12-22' }])
    const sent: string[] = []
    const rules = 'Dock page: "only ever use the blue one on the dock page".'
    const callModel = async (system: string) => (system.includes('"lost"') ? '{"lost":[]}' : '{}')
    expect(await tellLostGuidance(node, { send: async (_t, text) => { sent.push(text); return true }, userRules: async () => rules, callModel }, NOW + 60_000)).toBe(true)
    const now = await readGuidance(node.id)
    expect(now[0]).toEqual({ text: SHORT, from: 'your team', date: '2026-12-22' })
    expect(now.map((l) => l.text).sort()).toEqual([SHORT, QUOTE, HIS].sort())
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
    // Said again in a line: it leaves the list.
    await writeLines(node, [{ text: SHORT, from: 'x', date: '2026-12-22' }, { text: LIMIT, from: 'x', date: '2026-12-22' }])
    await writeWaitingFile(node, node.title, {}, NOW + 180_000)
    expect(await fs.access(waitingFileOf(node.id)).then(() => true, () => false)).toBe(false)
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
