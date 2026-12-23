/**
 * A window of a session's file (readSessionHistoryRange, the older pages) answers the same however
 * far the file grows past it, so the host answers `same` for it and the leader's kept copy on disk is
 * never replaced with what it already holds (src/core/session-history.ts HistoryRange,
 * src/core/sessions/host-history-kept-disk.ts versionOnDisk).
 *
 * 2026-12-10: the range answer carried the file's live size, so the host's version of every window
 * of a growing 986 MB session changed at each turn. The leader pulled the same 4 MB windows whole over
 * the link about every 30 s (one 838 KB window 58 times in a day) and replaced their kept copies, 35
 * files in five minutes (32 of them one session's windows), 21 to 67 MB every 10 minutes.
 *
 * Both ends are real in one process, joined by a caller that carries the body and the answer as JSON.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-range-stable'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = new Map<string, Record<string, unknown>>()
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))

import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, readSessionHistoryRange, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting } from '../../../src/core/session-history.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { _resetDiskWritesForTesting, diskWritesSince } from '../../../src/core/observability/disk-writes.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000f1'
const CWD = '/tmp/host-history-range-stable-project'

const owned = new Set<string>()
const routes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'host-history-range-stable-prompts'),
  owns: async (sid) => owned.has(sid),
})
const sent: Array<{ member: string; args: unknown[]; known?: string; kind?: string; chars: number }> = []
async function wireCaller(_host: string, body: { member: string; args: unknown[]; read?: { known?: string } }): Promise<unknown> {
  const r = await routes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body)))
  const text = JSON.stringify(r.body)
  const a = JSON.parse(text) as { ok: boolean; value?: { k?: string }; error?: string }
  if (body.member !== 'cancelRead') sent.push({ member: body.member, args: body.args, known: body.read?.known, kind: a.value?.k, chars: text.length })
  if (a.ok !== true) throw new Error(a.error ?? 'refused')
  return a.value
}

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = () => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)
function turn(i: number): string {
  const at = new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + i * 2000).toISOString()
  return line({ type: 'user', uuid: `ru${i}`, parentUuid: i ? `ra${i - 1}` : null, timestamp: at, message: { role: 'user', content: `question ${i} ${'q'.repeat(400)}` } }) + '\n'
    + line({ type: 'assistant', uuid: `ra${i}`, parentUuid: `ru${i}`, timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(400)}` }] } }) + '\n'
}
const range = (start: number, end: number) => readSessionHistoryRange(SID, CWD, HOST, start, end)
/** This leader restarts (a deploy): its stop writes what is due, its kept answers in memory go; the host runs on. */
async function restartLeader(): Promise<void> {
  setHostHistoryCaller(null)
  await flushKeptAnswers()
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHistoryCacheForTesting()
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
}
/** Writes of the kept copy (`.jsonl`), or of the version record beside it (`.ver`, host-history-kept-side.ts). */
const keptWrites = (ext: '.jsonl' | '.ver') => diskWritesSince().filter((r) => r.kind.includes('host-answers') && r.kind.endsWith(ext)).reduce((n, r) => n + r.writes, 0)

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
  await fsp.mkdir(path.dirname(transcriptPath()), { recursive: true })
  await fsp.writeFile(transcriptPath(), Array.from({ length: 40 }, (_, i) => turn(i)).join(''))
  _resetJudgeOfForTesting()
  _resetHistoryCacheForTesting()
  await _resetHostHistoryReadsForTesting()
  _resetDiskWritesForTesting()
  sent.length = 0
  hostRows.clear()
  hostRows.set(SID, { claudeSessionId: SID, cwd: CWD, taskId: 't-1', project: 'Acme', status: 'idle', judge: 'host' })
  owned.add(SID)
  noteHostJudged(SID, HOST)
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
})
afterEach(async () => {
  await _settleHistoryWarmupsForTesting()
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting()
})

describe('a window inside a growing file answers the same', () => {
  it('after a turn and a restart the host answers `same` for it, and its kept copy is written once', async () => {
    const first = await range(0, 8_192)
    expect(first!.messages.length).toBeGreaterThan(0)
    // The callers' question, whether the file goes on past the window, answers as before.
    expect(first!.fileSize).toBeGreaterThan(8_192)
    for (let t = 40; t < 43; t++) {
      await fsp.appendFile(transcriptPath(), turn(t))
      await restartLeader()
      expect(await range(0, 8_192)).toEqual(first)
    }
    const asked = sent.filter((s) => s.member === 'readSessionHistoryRange')
    expect(asked.map((s) => s.kind)).toEqual(['full', 'same', 'same', 'same'])
    expect(asked.slice(1).every((s) => s.known !== undefined && s.chars < 300)).toBe(true)
    await flushKeptAnswers()
    expect(keptWrites('.jsonl')).toBe(1)
    expect(keptWrites('.ver')).toBe(1)
  })

  it('what does change still answers anew: the zero-length probe its file\'s size, the window that reaches the end its new rows', async () => {
    const size = (await fsp.stat(transcriptPath())).size
    const probe = await range(0, 0)
    const end = await range(size - 4_096, size + 4_096)
    expect(probe!.fileSize).toBe(size)
    expect(end!.fileSize).toBe(size)
    await fsp.appendFile(transcriptPath(), turn(40))
    await restartLeader()
    const grown = (await fsp.stat(transcriptPath())).size
    expect((await range(0, 0))!.fileSize).toBe(grown)
    const endAgain = await range(size - 4_096, size + 4_096)
    expect(endAgain!.fileSize).toBe(grown)
    expect(endAgain!.messages.length).toBeGreaterThan(end!.messages.length)
  })
})
