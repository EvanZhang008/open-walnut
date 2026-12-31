/**
 * The class guard of a person's answer to a task's own question settling the needs card that certainly
 * asks it (src/core/org/one-decision-answered.ts answersStanding): a question answered in the box at
 * the top of the chat must not stay open on the node's needs card for it.
 *
 *  - Every way a person answers a task's question is a send into its session, and each is read from the
 *    source: every call of prepareHintedSend or prepareQueuedHintedSend under src/ is listed here by
 *    file, with the way it is and how it reaches the settle. A way whose words are filed on the task's
 *    Threads (hint-send.ts captureThread, or the reply route) names its case in the e2e
 *    tests/e2e/task-ask-node-card-one-decision.test.ts, or the listed way whose door it shares. A new
 *    way, or a new call in a listed file, fails until it is listed with its settle case.
 *  - The door they share is held from the source: a person's send files its words through
 *    captureThread; fileThreadMessage reads the task's standing question before the write and hands it
 *    to fileAfterHisMessage, which hands it to settleSameDecision.
 *  - The rule itself, pure: a person's own message at or after the report asked settles a needs card that
 *    certainly asks the question's decision id; never a card whose id was given by likeness of words,
 *    one asking under an id of its own, a letter's or a Board choice's card, nor the question's place;
 *    never a message from before the ask, nor one a person did not write.
 *
 * A Board choice and a decision letter are answered at their own doors (the Board's choice route, the
 * letter's answer): their cards are item cards, which the settle leaves to those doors.
 *
 * Invented garden data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { answersStanding, fileAfterHisMessage, settleSameDecision } from '../../../src/core/org/one-decision-answered.js'
import { decisionKey } from '../../../src/core/org/thread-merge-way.js'
import type { FileMessageResult, OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const E2E = 'tests/e2e/task-ask-node-card-one-decision.test.ts'

/**
 * Every file under src/ that calls prepareHintedSend or prepareQueuedHintedSend, with its number of
 * calls, the way a person answers through it, and how it reaches the settle:
 *  - files: the person's words are filed on the task's Threads (captureThread, or the reply route): `e2e` names
 *    its case, or `door` the listed file whose case holds the same door;
 *  - no_task: never a task's chat (a side thread: threads false, nothing filed).
 */
const WAYS: Record<string, { calls: number; way: string; reach: 'files' | 'no_task'; e2e?: string[]; door?: string }> = {
  'src/web/routes/session-chat.ts': {
    calls: 1, way: 'the web console\'s session:send: the box at the top of the chat, his chat words, a held card\'s option', reach: 'files',
    e2e: ['the box at the top of the chat (session:send, no thread)', 'his chat words (session:send)', 'the held option on his request card (session:send with its thread)'],
  },
  'src/web/routes/session-send-v1.ts': { calls: 1, way: 'the phone\'s route, POST /api/v1/sessions/:id/messages', reach: 'files', e2e: ['the phone\'s route (POST /api/v1/sessions/:id/messages)'] },
  'src/core/org/thread-reply.ts': { calls: 1, way: 'his press or reply on a card, the reply route (it files the message itself)', reach: 'files', e2e: ['his reply on his request card (the reply route)', 'his answer on the node\'s card leaves nothing asking'] },
  'src/web/routes/quick-input-v1.ts': { calls: 1, way: 'his quick input into a running session', reach: 'files', door: 'src/web/routes/session-chat.ts' },
  'src/providers/daemon-connection.ts': { calls: 1, way: 'his message relayed from the companion (the phone away from home)', reach: 'files', door: 'src/web/routes/session-send-v1.ts' },
  'src/core/org/thread-follow.ts': { calls: 1, way: 'his Follow up on a card that moved, sent where it lives now', reach: 'files', door: 'src/core/org/thread-reply.ts' },
  'src/core/session-message-queue.ts': { calls: 1, way: 'a queued send of a person\'s source (prepareQueuedHintedSend)', reach: 'files', door: 'src/web/routes/session-chat.ts' },
  'src/core/hints/hint-send.ts': {
    calls: 2, way: 'prepareQueuedHintedSend itself, into prepareHintedSend; and previewNextSendHints, a preview that sends and files nothing (threads: false)', reach: 'files', door: 'src/web/routes/session-chat.ts',
  },
  'src/core/sessions/side-thread-manager.ts': { calls: 2, way: 'a side thread (threads: false): no task\'s question is asked there', reach: 'no_task' },
}

function srcFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? srcFiles(p) : /\.ts$/.test(e.name) ? [p] : []
  })
}
/** The calls of the send doors in `source` (comments and the declarations left out). */
function callsIn(source: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  return [...code.matchAll(/(?<![\w$])prepare(?:Queued)?HintedSend\s*\(/g)].filter((m) => !/function\s*$/.test(code.slice(Math.max(0, m.index - 20), m.index))).length
}
function ways(extra: Record<string, string> = {}): Record<string, number> {
  const out: Record<string, number> = {}
  const files = Object.fromEntries(srcFiles(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f), readFileSync(f, 'utf8')]))
  for (const [file, source] of Object.entries({ ...files, ...extra })) {
    const n = callsIn(source)
    if (n) out[file] = n
  }
  return out
}
/** What the guard says about the ways it reads: each listed with its calls, and its settle case found. */
function unlisted(found: Record<string, number>): string[] {
  const e2e = readFileSync(path.join(ROOT, E2E), 'utf8')
  const out: string[] = []
  for (const [file, n] of Object.entries(found)) {
    const w = WAYS[file]
    if (!w || w.calls !== n) { out.push(`${file}: ${n} send(s) into a session not listed: say which way he answers a task's question there and give it a settle case in ${E2E} (or the listed door it shares)`); continue }
    if (w.reach !== 'files') continue
    if (!w.e2e?.length && !(w.door && WAYS[w.door]?.e2e?.length)) out.push(`${file}: no settle case: name its case in ${E2E}, or a listed door that has one`)
    for (const title of w.e2e ?? []) if (!e2e.includes(title)) out.push(`${file}: no case "${title}" in ${E2E}`)
  }
  for (const file of Object.keys(WAYS)) if (!found[file]) out.push(`${file}: listed, but sends into a session no more`)
  return out
}

const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')
const bodyOf = (source: string, head: string): string => {
  const start = source.indexOf(head)
  expect(start, head).toBeGreaterThan(-1)
  return source.slice(start, source.indexOf('\n}\n', start))
}

describe('every way he answers a task\'s question is listed with its settle case', () => {
  it('the ways read from the source are the ones listed', () => {
    expect(unlisted(ways())).toEqual([])
  })

  it('a new way with no settle case fails', () => {
    const planted = { 'src/web/routes/garden-answer.ts': 'export async function x(){ await prepareHintedSend(sid, record, text, { sentBy: "person" }) }' }
    expect(unlisted(ways(planted))).toEqual([expect.stringContaining('src/web/routes/garden-answer.ts: 1 send(s) into a session not listed')])
  })

  it('the door they share hands the task\'s standing question to the settle', () => {
    // A person's send files its words on the task's Threads.
    const send = bodyOf(read('src/core/hints/hint-send.ts'), 'async function hintedSendInScope(')
    expect(send).toMatch(/const thread = usersWords \? await captureThread\(/)
    // The filing reads the question before its write and hands it to the settle.
    const filing = bodyOf(read('src/core/org/threads-store.ts'), 'export async function fileThreadMessage(')
    expect(filing).toMatch(/const standing = [^\n]*await standingAskOf\(taskId\)/)
    expect(filing.indexOf('standingAskOf(taskId)')).toBeLessThan(filing.indexOf('mutateThreads('))
    expect(filing).toMatch(/fileAfterHisMessage\(input, r, was, standing\)/)
    expect(read('src/core/org/one-decision-answered.ts')).toMatch(/settleSameDecision\(r\.file, was, r\.thread, input\.at, answersStanding\(standing, r\.message\), r\.message\)/)
  })
})

const AT = '2026-12-15T10:00:00.000Z'
const LATER = '2026-12-15T10:05:00.000Z'
const card = (id: string, extra: Partial<OrgThread>): OrgThread => ({
  id, title: 'Bean bed', titled: true, state: 'needs', createdAt: AT, updatedAt: AT, by: 'task:t1', messages: [],
  options: [{ id: 'o1', label: 'South bed' }, { id: 'o2', label: 'East bed' }], ...extra,
} as OrgThread)
const fileOf = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 't1', threads })
const his = (at: string): ThreadMessage => ({ id: 'tm-1', at, text: 'South bed', via: 'chat' } as ThreadMessage)

describe('the rule: his answer to the task\'s question settles only the cards that certainly ask it', () => {
  const words = card('th-words', { askId: 'ask-beans1', askIdByWords: 'ask-beans1' })
  const own = card('th-ownid', { askId: 'ak-0a0a0a0a0a' })
  const other = card('th-other', { askId: 'ask-peas01' })
  const certain = card('th-certain', { askId: 'ask-beans1' })
  const letter = card('th-letter', { askId: 'ask-beans1', letter: { id: 'lt-1' } as never })
  const place = card('th-place', { state: 'working', options: undefined, reportAsk: { id: 'ask-beans1', at: AT } })
  const filed = card('th-filed', { state: 'new', options: undefined, messages: [his(LATER)] })
  const before = fileOf(words, own, other, certain, letter, place, filed)

  it('a needs card under the question\'s decision id settles; every other card stays as it was', () => {
    const key = answersStanding({ id: 'ask-beans1', at: AT }, his(LATER))
    expect(key).toEqual(decisionKey('report', 'ask-beans1'))
    const after = settleSameDecision(before, undefined, filed, LATER, key)
    const of = (id: string) => after.threads.find((t) => t.id === id)!
    expect(of('th-certain')).toMatchObject({ state: 'working' })
    expect(of('th-certain').options).toBeUndefined()
    for (const t of [words, own, other, letter, place, filed]) expect(of(t.id), t.id).toEqual(t)
  })

  it('a message from before the question was asked answers nothing', () => {
    expect(answersStanding({ id: 'ask-beans1', at: LATER }, his(AT))).toBeUndefined()
    expect(answersStanding(null, his(LATER))).toBeUndefined()
  })

  it('a question a card took off the report is that card\'s: chat words end it no more, words that name it do', () => {
    const onCard = { id: 'ask-beans1', at: AT, onCard: true as const }
    expect(answersStanding(onCard, his(LATER))).toBeUndefined()
    expect(answersStanding(onCard, { ...his(LATER), answers: { ask_id: 'ask-peas01' } } as ThreadMessage)).toBeUndefined()
    expect(answersStanding(onCard, { ...his(LATER), answers: { ask_id: 'ask-beans1' } } as ThreadMessage)).toEqual(decisionKey('report', 'ask-beans1'))
  })

  it('a filing that is not his settles nothing, his own does', () => {
    const r = { file: before, thread: filed, message: his(LATER), created: true, duplicate: false } as FileMessageResult
    expect(fileAfterHisMessage({ writer: 'task:t1', at: LATER }, r, undefined, { id: 'ask-beans1', at: AT })).toBe(before)
    expect(fileAfterHisMessage({ at: LATER }, { ...r, message: { ...his(LATER), delivery: { state: 'pending', at: LATER, by: 'task:lead' } } as ThreadMessage }, undefined, { id: 'ask-beans1', at: AT })).toBe(before)
    expect(fileAfterHisMessage({ at: LATER }, r, undefined, { id: 'ask-beans1', at: AT }).threads.find((t) => t.id === 'th-certain')!.state).toBe('working')
  })
})
