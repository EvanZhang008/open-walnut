/**
 * The fixture of the final-range, probe-keep and held-row tests (host-history-final-range.test.ts,
 * host-history-probe-keep-pages.test.ts, host-history-held-row-frozen.test.ts): a host-judged session of about 10.5 MB (two whole 4 MiB
 * windows and the last one, still being written), and both ends of its reads in one process, joined
 * by a caller that carries each call as JSON (as the wire does) and records what the host answered.
 *
 * Each test file mocks the constants, the daemon file reader and the session tracker (its rows are
 * `hostRows`, hoisted there), then calls useFinalRangeFixture(hostRows) at its top.
 */
import { afterEach, beforeEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CLAUDE_HOME } from '../../../src/constants.js'
import { encodeProjectPath, readSessionHistoryRange, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { _resetProbeKeepsForTesting } from '../../../src/core/sessions/host-history-probe-keep.js'
import { isHistoryUserTurn } from '../../../src/lib/history-turn-window.js'

export const HOST = 'devbox'
export const SID = '60000000-0000-4000-8000-0000000000f7'
export const CWD = '/tmp/host-history-final-range-project'
export const MB = 1024 * 1024
export const WINDOW = 4 * MB
/** About 10.5 MB: two whole 4 MiB windows and the last one, still being written. */
export const TURNS = 2600
const PAD = 2000

const routes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'host-history-final-range-prompts'),
  owns: async () => true,
})
export const sent: Array<{ member: string; args: unknown[]; kind?: string }> = []
export async function wireCaller(_host: string, body: { member: string; args: unknown[] }): Promise<unknown> {
  const entry: (typeof sent)[number] = { member: body.member, args: body.args }
  sent.push(entry)
  const r = await routes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body)))
  const a = JSON.parse(JSON.stringify(r.body)) as { ok: boolean; value?: { k?: string }; error?: string }
  entry.kind = a.value?.k
  if (a.ok !== true) throw new Error(`${body.member}: ${a.error ?? 'refused'}`)
  return a.value
}
export const reads = () => sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead')
export const probes = () => reads().filter((s) => JSON.stringify(s.args) === '[0,0]')

const line = (o: Record<string, unknown>) => JSON.stringify(o)
export const transcriptPath = () => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)
function turn(i: number): string[] {
  const at = new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + i * 2000)
  return [
    line({ type: 'user', uuid: `fu${i}`, parentUuid: i ? `fa${i - 1}` : null, timestamp: at.toISOString(), message: { role: 'user', content: `question ${i} ${'q'.repeat(PAD)}` } }),
    line({ type: 'assistant', uuid: `fa${i}`, parentUuid: `fu${i}`, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(PAD)}` }] } }),
  ]
}
export const turns = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => turn(from + k)).flat().join('\n') + '\n'
async function writeTranscript(): Promise<void> {
  await fsp.mkdir(path.dirname(transcriptPath()), { recursive: true })
  await fsp.writeFile(transcriptPath(), turns(0, TURNS))
}
/** The leader restarts: its memory is gone, the copies its stop wrote stay on disk. */
export async function restartLeader(): Promise<void> {
  setHostHistoryCaller(null)
  await flushKeptAnswers()
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHistoryPagesForTests()
  _resetHistoryCacheForTesting()
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
}
export const probe = () => readSessionHistoryRange(SID, CWD, HOST, 0, 0)
export const range = (start: number, end: number) => readSessionHistoryRange(SID, CWD, HOST, start, end)
export const local = (start: number, end: number) => readSessionHistoryRange(SID, CWD, undefined, start, end)
export const ids = (r: { messages: Array<{ msgId?: string }> } | null) => r?.messages.map((m) => m.msgId)

/** An older page as the console asks it: 20 turns, before its held row by id. */
export const want = (beforeId: string) => ({ minMessages: 0, minText: 20, isText: isHistoryUserTurn as never, beforeId })
/** The console holds the last window's rows from this one on (the open's tail). */
export const HELD = 2500
export const heldTs = () => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + HELD * 2000).toISOString()

/** Moves this process's clock on (Date.now only: the reads' own timers run as they are). */
export const clock = { ahead: 0 }
const realNow = Date.now.bind(Date)

/** Each test starts with the session written, the host answering reads, nothing kept. */
export function useFinalRangeFixture(hostRows: Map<string, Record<string, unknown>>): void {
  beforeEach(async () => {
    await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
    _resetJudgeOfForTesting()
    _resetHistoryCacheForTesting()
    _resetHistoryPagesForTests()
    await _resetHostHistoryReadsForTesting()
    sent.length = 0
    clock.ahead = 0
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clock.ahead)
    hostRows.clear()
    hostRows.set(SID, { claudeSessionId: SID, cwd: CWD, taskId: 't-1', project: 'Acme', status: 'idle', judge: 'host' })
    noteHostJudged(SID, HOST)
    noteHostReadsHistory(HOST, 'answers')
    setHostHistoryCaller(wireCaller)
    await writeTranscript()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    setHostHistoryCaller(null)
    _resetProbeKeepsForTesting()
  })
}
