/**
 * The thread answers' older pages ask a host for lean window rows (src/core/sessions/history-lean-rows.ts):
 * what crosses the link for a chat of long tool output is its words, not every tool's arguments and
 * result and every thinking block. 2026-12-17 00:15Z, the Mac: the first read of a lead's chat on
 * clouddev after a restart paged back five pages (3,506 rows) and the server grew 449 MB in 2.3 s.
 *
 * Both ends are real in one process (as tests/core/sessions/host-history-reads.test.ts): the leader's
 * readers and the host's routes, joined by a caller that carries each body and answer as JSON and
 * counts the characters every answer moves. Made-up data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-lean-history-range'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const rowsOf = new Map<string, Record<string, unknown>>()
/** While the host answers a call: its own row names no host (the transcript is local to it). */
let onHost = false
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => {
    const r = rowsOf.get(sid)
    if (!r) return null
    return onHost ? r : { ...r, host: HOST }
  },
}))

import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, readSessionHistoryRange, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting } from '../../../src/core/session-history.js'
import { readSessionHistoryBefore, _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { FRESH_ANSWER_MS, _setFreshAnswerMsForTesting } from '../../../src/core/sessions/host-history-inflight.js'
import { _setHistoryPagingForTesting } from '../../../src/core/sessions/host-history-answer.js'
import { LEAN_ROWS_ARG, LEAN_THINKING_CHARS } from '../../../src/core/sessions/history-lean-rows.js'
import { HOST_HISTORY_WIRE } from '../../../src/core/session-channel/host-calls.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { _resetParsedWindowsForTests } from '../../../src/core/history-window-parsed.js'
import { _resetPageShareForTests } from '../../../src/core/transcript-page-share.js'
import { buildSessionTranscript } from '../../../src/core/session-projection.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000b1'
const CWD = '/tmp/lean-history-range-project'

const owned = new Set<string>()
const routes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'lean-history-range-prompts'),
  owns: async (sid) => owned.has(sid),
})

/** Every read the leader asked: its member, its arguments, and the characters its answer moved. */
const sent: Array<{ member: string; args: unknown[]; chars: number }> = []
/** A host from before the lean rows: it reads `[start, end]` of a range read and nothing more. */
let olderHost = false
async function wireCaller(_host: string, body: { sid: string; target: 'history'; member: string; args: unknown[] }): Promise<unknown> {
  const entry = { member: body.member, args: body.args, chars: 0 }
  sent.push(entry)
  const wire = JSON.parse(JSON.stringify(body)) as typeof body
  if (olderHost && wire.member === 'readSessionHistoryRange') wire.args = wire.args.slice(0, 2)
  onHost = true
  let r: { body: unknown }
  try { r = await routes.call('POST', '/host-api/sessions/call', wire) } finally { onHost = false }
  const text = JSON.stringify(r.body)
  entry.chars = text.length
  const a = JSON.parse(text) as { ok: boolean; value?: unknown; error?: string }
  if (a.ok !== true) throw new Error(`${body.member}: ${a.error ?? 'refused'}`)
  return a.value
}
/** The window reads (a range of rows, not the size probe nor a head). */
/** The range reads of rows (a window or a head; not the size probe). */
const windowReads = () => sent.filter((s) => s.member === 'readSessionHistoryRange' && Number(s.args[1]) > Number(s.args[0]))
const movedChars = () => sent.filter((s) => !(HOST_HISTORY_WIRE as readonly string[]).includes(s.member)).reduce((n, s) => n + s.chars, 0)

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = () => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)
const T0 = Date.UTC(2026, 10, 24, 10, 0, 0)
const at = (s: number) => new Date(T0 + s * 1000).toISOString()
/** Characters of each turn's long parts: a script written, a long command, its output, the reasoning. */
const WRITE_CHARS = 12_000
const OUTPUT_CHARS = 30_000
const THINKING_CHARS = 6_000
/**
 * A lead's busy chat: `turns` turns of his question, the reasoning, a few words, a Write of a long
 * file and a Bash call with a long output, then the answer. About 50 KB of transcript a turn.
 */
async function writeBusyChat(turns: number): Promise<void> {
  const lines: string[] = []
  let parent: string | null = null
  for (let i = 0; i < turns; i++) {
    const s = i * 10
    lines.push(line({ type: 'user', uuid: `u${i}`, parentUuid: parent, timestamp: at(s), message: { role: 'user', content: `question ${i}: how is the deploy going` } }))
    lines.push(line({ type: 'assistant', uuid: `a${i}`, parentUuid: `u${i}`, timestamp: at(s + 1), message: { id: `msg_a${i}`, role: 'assistant', content: [
      { type: 'thinking', thinking: `thinking about turn ${i} ${'t'.repeat(THINKING_CHARS)}`, signature: 'sig' },
      { type: 'text', text: `Checking turn ${i}.` },
      { type: 'tool_use', id: `w${i}`, name: 'Write', input: { file_path: `/tmp/f${i}.ts`, content: 'w'.repeat(WRITE_CHARS) } },
      { type: 'tool_use', id: `b${i}`, name: 'Bash', input: { command: `ls -la ${'x'.repeat(400)}`, description: 'list files' } },
    ] } }))
    lines.push(line({ type: 'user', uuid: `r${i}`, parentUuid: `a${i}`, timestamp: at(s + 2), message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: `w${i}`, content: 'File written' },
      { type: 'tool_result', tool_use_id: `b${i}`, content: 'o'.repeat(OUTPUT_CHARS) },
    ] } }))
    lines.push(line({ type: 'assistant', uuid: `f${i}`, parentUuid: `r${i}`, timestamp: at(s + 3), message: { id: `msg_f${i}`, role: 'assistant', content: [{ type: 'text', text: `Turn ${i} is done: the deploy is green.` }] } }))
    parent = `f${i}`
  }
  await fsp.mkdir(path.dirname(transcriptPath()), { recursive: true })
  await fsp.writeFile(transcriptPath(), lines.join('\n') + '\n')
}
const TURNS = 100
/** The fields an answer row is read by (org/thread-row-words.ts AnswerRow, topics/topic-replies.ts ReplyRow). */
const words = (r: Record<string, unknown>) => ({
  role: r.role, text: r.text, timestamp: r.timestamp, kind: r.kind, msgId: r.msgId, opensTurn: r.opensTurn, cliError: r.cliError,
  hidden: r.hidden, sentBy: r.sentBy, textWithoutContext: r.textWithoutContext, personText: r.personText, about: r.about,
})

async function resetAll(): Promise<void> {
  const disk = await import('../../../src/core/history-disk-cache.js')
  disk.flushHistoryCacheWrites()
  await disk.deleteHistoryCache(SID)
  _resetHistoryCacheForTesting()
  _resetParsedWindowsForTests()
  _resetHistoryPagesForTests()
  _resetPageShareForTests()
  await _resetHostHistoryReadsForTesting()
  // The reset forgets which hosts answer reads: this one does.
  noteHostReadsHistory(HOST, 'answers')
  sent.length = 0
}

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
  await fsp.rm(path.join(WALNUT_HOME as string, 'host-history-readers.json'), { force: true })
  _resetJudgeOfForTesting()
  _setHistoryPagingForTesting(null)
  olderHost = false
  owned.clear()
  rowsOf.clear()
  rowsOf.set(SID, { claudeSessionId: SID, cwd: CWD, taskId: 't-1', project: 'Acme', status: 'idle', judge: 'host' })
  owned.add(SID)
  noteHostJudged(SID, HOST)
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
  _setFreshAnswerMsForTesting(0)
  await writeBusyChat(TURNS)
  await resetAll()
})
afterEach(async () => {
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
  await _settleHistoryWarmupsForTesting()
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting()
})

describe('an older page read for its words asks its host for lean rows', () => {
  const before = at(TURNS * 10)
  const want = { minMessages: 4, minText: 0, isText: () => true, maxWindows: 4 }

  it('the same rows and words cross, at a fraction of the characters, and every window read asks lean', async () => {
    const size = (await fsp.stat(transcriptPath())).size
    expect(size).toBeGreaterThan(4 * 1024 * 1024)
    const whole = await readSessionHistoryBefore(SID, CWD, HOST, before, want)
    const wholeChars = movedChars()
    expect(windowReads().length).toBeGreaterThan(0)
    expect(windowReads().every((s) => s.args.length === 2)).toBe(true)
    await resetAll()
    const lean = await readSessionHistoryBefore(SID, CWD, HOST, before, { ...want, lean: true })
    const leanChars = movedChars()
    expect(windowReads().length).toBeGreaterThan(0)
    expect(windowReads().every((s) => JSON.stringify(s.args[2]) === JSON.stringify(LEAN_ROWS_ARG))).toBe(true)
    // Every row, as many and in the same place, with the same words.
    const pick = (m: Record<string, unknown>) => ({ role: m.role, text: m.text, timestamp: m.timestamp, msgId: m.msgId, tools: (m.tools as Array<{ name: string }> | undefined)?.map((t) => t.name) })
    expect(lean!.messages.length).toBe(whole!.messages.length)
    expect(lean!.messages.map((m) => pick(m as never))).toEqual(whole!.messages.map((m) => pick(m as never)))
    expect(lean!.reachedStart).toBe(whole!.reachedStart)
    // What a card draws stays on the host.
    for (const m of lean!.messages) {
      expect(m.rawText).toBeUndefined()
      for (const t of m.tools ?? []) { expect(t.result ?? '').toBe(''); expect(t.input).toEqual({}) }
      expect((m.thinking ?? '').length).toBeLessThanOrEqual(LEAN_THINKING_CHARS)
    }
    const rows = lean!.messages.length
    // Before: each history message moved its 12 K script, 5 K of output and 6 K of reasoning (about 7 K a message here).
    expect(wholeChars / rows).toBeGreaterThan(5_000)
    // After: its words, its tools' names and the head of its reasoning.
    expect(leanChars / rows).toBeLessThan(800)
    expect(leanChars * 8).toBeLessThan(wholeChars)
  })

  it('a host from before the lean rows answers whole rows, and the page reads the same', async () => {
    const whole = await readSessionHistoryBefore(SID, CWD, HOST, before, want)
    await resetAll()
    olderHost = true
    const got = await readSessionHistoryBefore(SID, CWD, HOST, before, { ...want, lean: true })
    expect(got!.messages).toEqual(JSON.parse(JSON.stringify(whole!.messages)))
  })

  it('a lean answer kept is never a whole read\'s answer: each is kept by its own arguments', async () => {
    const lean = await readSessionHistoryRange(SID, CWD, HOST, 0, 4 * 1024 * 1024, { lean: true })
    const whole = await readSessionHistoryRange(SID, CWD, HOST, 0, 4 * 1024 * 1024)
    expect(lean!.messages.length).toBe(whole!.messages.length)
    expect(whole!.messages.some((m) => m.tools?.some((t) => typeof t.result === 'string' && t.result.length > 1_000))).toBe(true)
    // A lean tool keeps that it has a result (an empty one), never its words.
    expect(lean!.messages.some((m) => m.tools?.some((t) => !!t.result))).toBe(false)
    // Two asks of the host: the whole read did not take the lean answer kept for its window.
    expect(windowReads().map((s) => s.args.length)).toEqual([3, 2])
  })

  it('the thread answers\' page (lean): the same answer rows as a rich page, none of a card\'s fields, a fraction of the characters', async () => {
    const page = { live: true, rich: true, visible: 200, since: at(0), ids: true, reach: at(0), before }
    const rich = await buildSessionTranscript(SID, page)
    const richChars = movedChars()
    await resetAll()
    const lean = await buildSessionTranscript(SID, { ...page, lean: true })
    const leanChars = movedChars()
    expect(windowReads().length).toBeGreaterThan(0)
    expect(windowReads().every((s) => s.args.length === 3)).toBe(true)
    expect(lean.messages.length).toBeGreaterThan(100)
    expect(lean.messages.map((r) => words(r as never))).toEqual(rich.messages.map((r) => words(r as never)))
    for (const r of lean.messages as Array<Record<string, unknown>>) {
      for (const k of ['detail', 'inputPreview', 'resultPreview', 'thinkingText', 'detailRef', 'agent']) expect(r[k]).toBeUndefined()
    }
    expect(leanChars * 8).toBeLessThan(richChars)
  })
})
