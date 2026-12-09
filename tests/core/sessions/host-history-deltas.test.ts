/**
 * A changed answer of a host-judged read crosses as a delta of the answer the leader keeps
 * (src/core/sessions/host-history-answer.ts `deltas`, the leader's side
 * src/core/sessions/host-history-reads.ts applyDelta). 2026-12-08: every poll of a live session on
 * clouddev moved its whole parsed history again (5 MB for a 44 MB transcript, several MB for each
 * 4 MiB tail window), and on a busy link 22 reads in a day answered at the 4.5 s request ceiling,
 * the history route's p95 at 2.46 s. The guard: a poll after a turn moves only the new rows, equal
 * to the read here, and the rebuilt rows are the host's version (the next poll is `same`).
 *
 * Both ends are real in one process, joined by a caller that carries the body and the answer as
 * JSON (as the wire does) and counts the characters each answer moves; a slow link is one that
 * takes time for those characters.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-deltas'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = new Map<string, Record<string, unknown>>()
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))

import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import {
  encodeProjectPath, readSessionHistory, rewriteHistoryRemoteImages, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting,
} from '../../../src/core/session-history.js'
import {
  HOST_READ_SLOW_MS, _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller,
} from '../../../src/core/sessions/host-history-reads.js'
import { _forgetAnsweredRowsForTesting, _setHistoryPagingForTesting, answerHistoryRead } from '../../../src/core/sessions/host-history-answer.js'
import { SLOW_LOG_EVERY_MS, _resetSlowLinesForTesting, findRowDelta, slowLineDue } from '../../../src/core/sessions/host-history-delta.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { _resetLineParseCountForTesting, lineParsesOf } from '../../../src/providers/line-parse-count.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000d1'
const CWD = '/tmp/host-history-deltas-project'

const owned = new Set<string>()
const routes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'host-history-deltas-prompts'),
  owns: async (sid) => owned.has(sid),
})

type Read = { id: string; known?: string; asides?: boolean; deltas?: boolean; at?: number }
const sent: Array<{ member: string; read?: Read; chars: number; kind?: string; version?: string }> = []
/** The link's speed in characters a ms (0: instant): an answer takes chars / speed ms to arrive. */
let linkCharsPerMs = 0
/** A fixed wait on every call (the link's round trip). */
let roundTripMs = 0
async function wireCaller(_host: string, body: { sid: string; target: 'history'; member: string; args: unknown[]; read?: Read }): Promise<unknown> {
  const entry: (typeof sent)[number] = { member: body.member, read: body.read, chars: 0 }
  sent.push(entry)
  const r = await routes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body)))
  const text = JSON.stringify(r.body)
  entry.chars = text.length
  const wait = roundTripMs + (linkCharsPerMs > 0 ? text.length / linkCharsPerMs : 0)
  if (wait > 0) await new Promise((res) => setTimeout(res, wait))
  const a = JSON.parse(text) as { ok: boolean; value?: { k?: string; version?: string }; error?: string }
  entry.kind = a.value?.k
  entry.version = a.value?.version
  if (a.ok !== true) throw new Error(`${body.member} on ${_host}: ${a.error ?? 'refused'}`)
  return a.value
}
const reads = () => sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead')

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = () => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)
/** Turn `i` of a long session: a question and its answer, about `pad` characters each. */
function turn(i: number, pad: number): string[] {
  const at = new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + i * 2000)
  return [
    line({ type: 'user', uuid: `du${i}`, parentUuid: i ? `da${i - 1}` : null, timestamp: at.toISOString(), message: { role: 'user', content: `question ${i} ${'q'.repeat(pad)}` } }),
    line({ type: 'assistant', uuid: `da${i}`, parentUuid: `du${i}`, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(pad)}` }] } }),
  ]
}
async function writeTurns(turns: number, pad: number): Promise<void> {
  await fsp.mkdir(path.dirname(transcriptPath()), { recursive: true })
  await fsp.writeFile(transcriptPath(), Array.from({ length: turns }, (_, i) => turn(i, pad)).flat().join('\n') + '\n')
}
async function append(lines: string[]): Promise<void> {
  await fsp.appendFile(transcriptPath(), lines.join('\n') + '\n')
}
const whole = () => readSessionHistory(SID, CWD, HOST, undefined, { skipSubagents: true })
/** The same reader here, on the same file (what the host's answer must equal). */
async function local(): Promise<unknown> {
  return JSON.parse(JSON.stringify(await readSessionHistory(SID, CWD, undefined, undefined, { skipSubagents: true })))
}

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
  await fsp.rm(path.join(WALNUT_HOME as string, 'host-history-readers.json'), { force: true })
  const disk = await import('../../../src/core/history-disk-cache.js')
  disk.flushHistoryCacheWrites()
  await disk.deleteHistoryCache(SID)
  _resetJudgeOfForTesting()
  _resetHistoryCacheForTesting()
  _resetLineParseCountForTesting()
  await _resetHostHistoryReadsForTesting()
  _setHistoryPagingForTesting(null)
  _resetSlowLinesForTesting()
  sent.length = 0
  linkCharsPerMs = 0
  roundTripMs = 0
  owned.clear()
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
  _setHistoryPagingForTesting(null)
  vi.restoreAllMocks()
})

describe('a live session\'s poll moves only what changed', () => {
  it('after a turn the answer is a delta of the kept one: a few percent of it, equal to the read here, and the next poll is same', async () => {
    await writeTurns(60, 2_000)
    const first = await whole()
    await append(turn(60, 2_000))
    const second = await whole()
    const [a, b] = reads()
    expect(a!.kind).toBe('full')
    expect(b!.kind).toBe('delta')
    expect(b!.read?.deltas).toBe(true)
    expect(b!.chars).toBeLessThan(a!.chars * 0.1)
    expect(second.length).toBe(first.length + 2)
    // Only the rows here are this process's: the host parsed every line (none parsed here).
    expect(lineParsesOf(SID)).toBe(0)
    _resetHistoryCacheForTesting()
    expect(second).toEqual(await local())
    // The rows rebuilt from the delta are the host's version: an unchanged poll moves no body.
    _resetHistoryCacheForTesting()
    await whole()
    expect(reads()[2]!.kind).toBe('same')
  })

  it('a row the new line changes is sent again, the rows before it kept', async () => {
    await writeTurns(20, 500)
    // The last answer calls a tool; its result arrives on the next line and lands on that row.
    await append([line({ type: 'assistant', uuid: 'dt1', parentUuid: 'da19', timestamp: '2026-12-08T11:00:00.000Z', message: { role: 'assistant', content: [
      { type: 'text', text: 'Running it.' }, { type: 'tool_use', id: 'tool-d1', name: 'Bash', input: { command: 'ls' } },
    ] } })])
    await whole()
    await append([line({ type: 'user', uuid: 'dt2', parentUuid: 'dt1', timestamp: '2026-12-08T11:00:01.000Z', message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'tool-d1', content: 'alpha\nbeta' },
    ] } })])
    const got = await whole()
    expect(reads()[1]!.kind).toBe('delta')
    _resetHistoryCacheForTesting()
    expect(got).toEqual(await local())
  })

  it('a host that forgot the version the leader holds (it restarted) answers whole; so does a leader that asks for no delta', async () => {
    await writeTurns(10, 500)
    await whole()
    await append(turn(10, 500))
    _forgetAnsweredRowsForTesting()
    const got = await whole()
    expect(reads()[1]!.kind).toBe('full')
    _resetHistoryCacheForTesting()
    expect(got).toEqual(await local())
    // An older leader sends the version it holds and no `deltas`: it gets the whole answer.
    const held = reads()[1]!.version!
    await append(turn(11, 500))
    const older = await answerHistoryRead(SID, 'readSessionHistory', [{ skipSubagents: true }], { id: 'older', known: held })
    expect(older.ok && older.value.k).toBe('full')
    const newer = await answerHistoryRead(SID, 'readSessionHistory', [{ skipSubagents: true }], { id: 'newer', known: held, deltas: true })
    expect(newer.ok && newer.value.k).toBe('delta')
  })

  it('kept rows that are not the ones the host hashed (edited in place) are never the base: the read is asked again whole', async () => {
    await writeTurns(10, 500)
    const first = await whole()
    // A consumer that edits the kept array in place breaks the premise the version stands for.
    first.push({ ...first[0]!, text: 'not the host\'s row' })
    await append(turn(10, 500))
    const got = await whole()
    expect(reads().map((r) => r.kind)).toEqual(['full', 'delta', 'full'])
    expect(reads()[2]!.read?.known).toBeUndefined()
    _resetHistoryCacheForTesting()
    expect(got).toEqual(await local())
  })

  it('a kept row edited in place, the count unchanged, is caught by the version check: dropped, read again whole, never shown', async () => {
    await writeTurns(10, 500)
    const first = await whole()
    const warns: Array<[string, Record<string, unknown>]> = []
    vi.spyOn(log.session, 'warn').mockImplementation(((m: string, d?: Record<string, unknown>) => { warns.push([m, d ?? {}]) }) as never)
    // Same count, different text: the row-count guard alone cannot see it.
    const edited = first[3]!
    edited.text = 'not the host\'s row'
    await append(turn(10, 500))
    const got = await whole()
    expect(reads().map((r) => r.kind)).toEqual(['full', 'delta', 'full'])
    expect(warns.some(([m]) => m.startsWith('host history delta did not rebuild'))).toBe(true)
    expect(got.some((m) => m.text === 'not the host\'s row')).toBe(false)
    _resetHistoryCacheForTesting()
    expect(got).toEqual(await local())
    // The whole answer is kept now: the next change is a delta again, and right.
    await append(turn(11, 500))
    const next = await whole()
    expect(reads()[3]!.kind).toBe('delta')
    _resetHistoryCacheForTesting()
    expect(next).toEqual(await local())
  })

  it('remote images: the rewrite copies the rows it changes, the kept answer stays the host\'s, and deltas stay right', async () => {
    const shot = '/workspace/acme/charts/result-shot.png'
    await writeTurns(6, 200)
    await append([line({ type: 'assistant', uuid: 'di1', parentUuid: 'da5', timestamp: '2026-12-08T11:00:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: `Saved the chart to ${shot}` }] } })])
    const first = await whole()
    const imageRow = first.findIndex((m) => m.text.includes(shot))
    expect(imageRow).toBeGreaterThanOrEqual(0)
    const shown = await rewriteHistoryRemoteImages(first, HOST, SID, CWD)
    expect(shown).not.toBe(first)
    expect(shown[imageRow]!.text).not.toContain(shot)
    // The kept rows are untouched, and the rows with no image are the same objects.
    expect(first[imageRow]!.text).toContain(shot)
    expect(shown[0]).toBe(first[0])
    // A second rewrite of the same rows answers the same copies.
    expect((await rewriteHistoryRemoteImages(first, HOST, SID, CWD))[imageRow]).toBe(shown[imageRow])
    await append(turn(7, 200))
    const warns: string[] = []
    vi.spyOn(log.session, 'warn').mockImplementation(((m: string) => { warns.push(m) }) as never)
    const second = await whole()
    expect(reads()[1]!.kind).toBe('delta')
    expect(warns.filter((m) => m.startsWith('host history delta did not rebuild'))).toEqual([])
    expect(second[imageRow]!.text).toContain(shot)
    _resetHistoryCacheForTesting()
    expect(second).toEqual(await local())
    const shownAgain = await rewriteHistoryRemoteImages(second, HOST, SID, CWD)
    expect(shownAgain[imageRow]!.text).toBe(shown[imageRow]!.text)
  })

  it('a delta larger than a page answers in pages, whole, as before', async () => {
    await writeTurns(10, 500)
    await whole()
    _setHistoryPagingForTesting({ pageChars: 600 })
    await append([...turn(10, 500), ...turn(11, 500)])
    const got = await whole()
    expect(reads()[1]!.kind).toBe('paged')
    _resetHistoryCacheForTesting()
    expect(got).toEqual(await local())
  })

  it('every answer says what the host spent on it', async () => {
    await writeTurns(5, 100)
    const a = await answerHistoryRead(SID, 'readSessionHistory', [{ skipSubagents: true }], { id: 'timing' })
    expect(a.ok).toBe(true)
    const t = a.ok ? (a.value as { t?: { readMs: number; encodeMs: number } }).t : undefined
    expect(typeof t?.readMs).toBe('number')
    expect(typeof t?.encodeMs).toBe('number')
  })
})

describe('on a slow link a live session\'s poll stays under the history route\'s budget', () => {
  it('a ~2 MB history on a 1 MB/s link: the first read takes seconds, a poll after a turn a round trip', async () => {
    // 2026-12-08: about 5 MB a read of a 44 MB live session; host copies on the same link ran 4 to 6 MB/s.
    await writeTurns(250, 4_000)
    linkCharsPerMs = 1_000
    roundTripMs = 50
    const t0 = Date.now()
    await whole()
    const firstMs = Date.now() - t0
    expect(reads()[0]!.chars).toBeGreaterThan(1_500_000)
    expect(firstMs).toBeGreaterThan(1_500)
    await append(turn(250, 4_000))
    await whole()
    expect(reads()[1]!.kind).toBe('delta')
    // What a poll moves: a hundredth of the first read's bytes at most, so on the link that took
    // the first read seconds it costs a round trip (the route's budget is 2 s, the usage watch's p95).
    expect(reads()[1]!.chars).toBeLessThan(20_000)
    expect(reads()[1]!.chars).toBeLessThan(reads()[0]!.chars / 100)
  }, 60_000)

  it('a read past HOST_READ_SLOW_MS logs its steps: the host\'s read and encoding, the link\'s part, what moved', async () => {
    await writeTurns(5, 100)
    const infos: Array<[string, Record<string, unknown>]> = []
    vi.spyOn(log.session, 'info').mockImplementation(((m: string, d?: Record<string, unknown>) => { infos.push([m, d ?? {}]) }) as never)
    roundTripMs = HOST_READ_SLOW_MS + 100
    await whole()
    const slow = infos.find(([m]) => m === 'host history read slow')
    expect(slow).toBeTruthy()
    const d = slow![1]
    expect(d).toMatchObject({ host: HOST, sessionId: SID, member: 'readSessionHistory', answer: 'full', calls: 1 })
    expect(typeof d.hostReadMs).toBe('number')
    expect(typeof d.hostEncodeMs).toBe('number')
    expect(d.linkMs as number).toBeGreaterThanOrEqual(HOST_READ_SLOW_MS)
    expect(d.chars as number).toBeGreaterThan(0)
  }, 20_000)
})

describe('slow lines are throttled per session and reader', () => {
  it('one line each SLOW_LOG_EVERY_MS, the next one counting those it stood for', () => {
    expect(slowLineDue('k', 1_000)).toBe(1)
    expect(slowLineDue('k', 2_000)).toBe(0)
    expect(slowLineDue('k', 3_000)).toBe(0)
    expect(slowLineDue('other', 3_000)).toBe(1)
    expect(slowLineDue('k', 1_000 + SLOW_LOG_EVERY_MS)).toBe(3)
  })
})

describe('findRowDelta', () => {
  const chars = (n: number) => new Array(n).fill(10)
  /** Row hashes for rows named by single letters (two words a row). */
  const h = (...ids: string[]) => new Uint32Array(ids.flatMap((id) => [id.charCodeAt(0), id.length * 977]))
  it('keeps the longest run of the held rows the answer starts with, after a few rows of its own (a sliding window)', () => {
    expect(findRowDelta(h('a', 'b', 'c', 'd'), h('a', 'b', 'c', 'd', 'e'), chars(5), 1_000)).toEqual({ lead: 0, from: 0, keep: 4, sent: 10 })
    // The front fell off and the window's first row was cut differently: one row of its own, then b..d.
    expect(findRowDelta(h('a', 'b', 'c', 'd'), h('x', 'b', 'c', 'd', 'e'), chars(5), 1_000)).toEqual({ lead: 1, from: 1, keep: 3, sent: 20 })
    // The last held row changed: kept up to it, it and the rest sent.
    expect(findRowDelta(h('a', 'b', 'c'), h('a', 'b', 'c2', 'd'), chars(4), 1_000)).toEqual({ lead: 0, from: 0, keep: 2, sent: 20 })
  })
  it('a short row repeated early never hides the real run: every place a starting row occurs is tried', () => {
    expect(findRowDelta(h('x', 'r', 'y', 'r', 'a', 'b'), h('r', 'a', 'b', 'n'), chars(4), 1_000)).toEqual({ lead: 0, from: 3, keep: 3, sent: 10 })
  })
  it('rows that share 53 bits of their hash but not all 64 are different rows', () => {
    const a = new Uint32Array([0xffe00001, 7])
    const b = new Uint32Array([0x00000001, 7])
    expect(findRowDelta(a, b, chars(1), 1_000)).toBeNull()
  })
  it('answers null when nothing is shared, or what it would send is more than the cap', () => {
    expect(findRowDelta(h('a', 'b'), h('x', 'y'), chars(2), 1_000)).toBeNull()
    expect(findRowDelta(h(), h('x'), chars(1), 1_000)).toBeNull()
    expect(findRowDelta(h('a'), h('a', 'b', 'c'), chars(3), 15)).toBeNull()
  })
})
