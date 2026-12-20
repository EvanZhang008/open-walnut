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
  encodeProjectPath, readSessionHistory, readSessionHistoryTail, rewriteHistoryRemoteImages, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting,
} from '../../../src/core/session-history.js'
import {
  HOST_READ_SLOW_MS, HOST_READ_STEPS_MS, _resetHostHistoryReadsForTesting, _setStaleWaitForTesting, dropIdleKeptHostHistory, keptHostHistoryOf, keptHostHistoryState,
  noteHostReadsHistory, setHostHistoryCaller,
} from '../../../src/core/sessions/host-history-reads.js'
import { FRESH_ANSWER_MS, _setFreshAnswerMsForTesting } from '../../../src/core/sessions/host-history-inflight.js'
import { flushKeptAnswers, keptOnDisk } from '../../../src/core/sessions/host-history-kept-disk.js'
import { _forgetAnsweredRowsForTesting, _setHistoryPagingForTesting, answerHistoryRead } from '../../../src/core/sessions/host-history-answer.js'
import { _forgetAnswerBasesForTesting, baseOwnerOf, flushAnswerBases, noteAnswered } from '../../../src/core/sessions/host-history-bases.js'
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
/** Runs once while the next answer is on its way back (what this leader does meanwhile). */
let whileAnswering: (() => void) | null = null
async function wireCaller(_host: string, body: { sid: string; target: 'history'; member: string; args: unknown[]; read?: Read }): Promise<unknown> {
  const entry: (typeof sent)[number] = { member: body.member, read: body.read, chars: 0 }
  sent.push(entry)
  const r = await routes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body)))
  const text = JSON.stringify(r.body)
  entry.chars = text.length
  if (whileAnswering) { const run = whileAnswering; whileAnswering = null; run() }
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
const tail = () => readSessionHistoryTail(SID, CWD, HOST, undefined)
/** This leader restarts (a deploy): its stop writes what is due (as server.ts's stop does), its kept answers in memory go; the host runs on. */
async function restartLeader(o: { hostAnswers?: boolean } = {}): Promise<void> {
  setHostHistoryCaller(null)
  await flushKeptAnswers()
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHistoryCacheForTesting()
  if (o.hostAnswers !== false) noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
}
const keptDir = () => path.join(WALNUT_HOME as string, 'cache', 'host-answers')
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
  whileAnswering = null
  owned.clear()
  hostRows.clear()
  hostRows.set(SID, { claudeSessionId: SID, cwd: CWD, taskId: 't-1', project: 'Acme', status: 'idle', judge: 'host' })
  owned.add(SID)
  noteHostJudged(SID, HOST)
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
  // Each read here is asked of the host, whose answers these tests are about: an answer of moments
  // ago standing for the next read is tested apart (tests/web/routes/sessions-history-wake-burst.test.ts).
  _setFreshAnswerMsForTesting(0)
})
afterEach(async () => {
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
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

  it('a host that lost the bases of the version the leader holds (none on its disk either) answers whole; so does a leader that asks for no delta', async () => {
    await writeTurns(10, 500)
    await whole()
    await append(turn(10, 500))
    _forgetAnsweredRowsForTesting()
    const info = vi.spyOn(log.session, 'info')
    const got = await whole()
    expect(reads()[1]!.kind).toBe('full')
    // The host says why the whole answer crossed.
    expect(info.mock.calls.some(([m, d]) => typeof m === 'string' && m.startsWith('host history answered whole: the held version is not among') && (d as { sessionId?: string }).sessionId === SID)).toBe(true)
    info.mockRestore()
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

  // 2026-12-10: after clouddev's server updated at 15:49Z every page's read of a session that had moved
  // on answered whole (616 KB to 1 MB each), and took 19 to 27 s to come back over the busy link.
  it('a host whose server restarted still answers the leader\'s held version as a delta: its bases come back from its disk', async () => {
    await writeTurns(60, 2_000)
    const first = await whole()
    // The host's server stops (its stop writes the bases) and starts again: its memory and parse caches are gone.
    await flushAnswerBases()
    _forgetAnswerBasesForTesting({ restartOnly: true })
    _resetHistoryCacheForTesting()
    await append(turn(60, 2_000))
    const second = await whole()
    const [a, b] = reads()
    expect(a!.kind).toBe('full')
    expect(b!.kind).toBe('delta')
    expect(b!.chars).toBeLessThan(a!.chars * 0.1)
    expect(second.length).toBe(first.length + 2)
    _resetHistoryCacheForTesting()
    expect(second).toEqual(await local())
    // And the version rebuilt from it is current: the next poll moves no body.
    _resetHistoryCacheForTesting()
    await whole()
    expect(reads()[2]!.kind).toBe('same')
  })

  // 2026-12-11: clouddev's 256 bases were full 30 minutes after its server restarted (46k of 200k rows):
  // the polls of its live sessions pushed out every quiet session's base, and 54 reads answered whole.
  it('a quiet session a page comes back to after an hour of other sessions\' polls answers a delta, across the host server\'s restart too', async () => {
    await writeTurns(60, 2_000)
    const first = await whole()
    // An hour of 30 live sessions' polls on this host, each poll a new version of 180 rows.
    for (let poll = 0; poll < 720; poll++) {
      for (let s = 0; s < 30; s++) noteAnswered(`live-${s}-v${poll}`, new Uint32Array(360).fill(poll), baseOwnerOf(`live-${s}`, 'readSessionHistory', [{ skipSubagents: true }]))
    }
    await flushAnswerBases()
    _forgetAnswerBasesForTesting({ restartOnly: true })
    _resetHistoryCacheForTesting()
    await append(turn(60, 2_000))
    const second = await whole()
    const [a, b] = reads()
    expect(a!.kind).toBe('full')
    expect(b!.kind).toBe('delta')
    expect(second.length).toBe(first.length + 2)
  })

  it('a `same` for a copy the budget dropped while the ask was out keeps that copy again: never read whole', async () => {
    await writeTurns(20, 500)
    const first = await whole()
    // Another kept answer, newer: the idle drop below spares only the newest.
    await tail()
    _resetHistoryCacheForTesting()
    whileAnswering = () => { dropIdleKeptHostHistory(Date.now() + 24 * 3600_000) }
    const again = await whole()
    const [, , c, d] = reads()
    expect(c!.kind).toBe('same')
    expect(d).toBeUndefined()
    expect(again).toEqual(first)
    expect(keptHostHistoryOf(SID)).toEqual(first)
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
    // A picture a person sent is in this machine's own store; a row that names it by its file
    // name reads as that picture. It is the one text the rewrite writes anew (a host's picture
    // keeps the words written, for every reader), so the one row it answers as a copy.
    const NAME = '1796951018835-993e0152bda6.jpg'
    const { IMAGES_DIR } = await import('../../../src/constants.js')
    const own = path.join(IMAGES_DIR, NAME)
    await fsp.mkdir(IMAGES_DIR, { recursive: true })
    await fsp.writeFile(own, 'jpg')
    await writeTurns(6, 200)
    // One reply names both: a picture of the host by its path, and the sent picture by its name.
    const said = `Saved the chart to ${shot} and copied \`${NAME}\` beside it`
    await append([line({ type: 'assistant', uuid: 'di1', parentUuid: 'da5', timestamp: '2026-12-08T11:00:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: said }] } })])
    const first = await whole()
    const imageRow = first.findIndex((m) => m.text.includes(shot))
    expect(imageRow).toBeGreaterThanOrEqual(0)
    expect(first[imageRow]!.text).toContain(NAME)
    // (The host picture's file is on this disk already: no read here asks the host for it.)
    const { sessionMirrorPath } = await import('../../../src/core/remote-image-mirror.js')
    await fsp.mkdir(path.dirname(sessionMirrorPath(SID, shot)), { recursive: true })
    await fsp.writeFile(sessionMirrorPath(SID, shot), 'png')
    const shown = await rewriteHistoryRemoteImages(first, HOST, SID, CWD)
    // The row is answered as a copy, in a new array: the name reads as the picture here, and
    // the host's path stays as written, its file here or not (its picture is drawn from the
    // words by a request of its own).
    expect(shown).not.toBe(first)
    expect(shown[imageRow]).not.toBe(first[imageRow])
    expect(shown[imageRow]!.text).toContain(own)
    expect(shown[imageRow]!.text).toContain(shot)
    expect(shown[imageRow]!.text).not.toContain(sessionMirrorPath(SID, shot))
    // The kept rows are untouched, and the rows the rewrite leaves alone are the same objects.
    expect(first[imageRow]!.text).not.toContain(own)
    expect(first[imageRow]!.text).toContain(`\`${NAME}\``)
    expect(shown[0]).toBe(first[0])
    // A second rewrite of the same rows answers the same copy.
    expect((await rewriteHistoryRemoteImages(first, HOST, SID, CWD))[imageRow]).toBe(shown[imageRow])
    await append(turn(7, 200))
    const warns: string[] = []
    vi.spyOn(log.session, 'warn').mockImplementation(((m: string) => { warns.push(m) }) as never)
    const second = await whole()
    expect(reads()[1]!.kind).toBe('delta')
    expect(warns.filter((m) => m.startsWith('host history delta did not rebuild'))).toEqual([])
    // The delta was built on the host's own rows: the row does not carry the rewrite.
    expect(second[imageRow]!.text).toContain(shot)
    expect(second[imageRow]!.text).not.toContain(own)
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

describe('an answer this leader forgot is never pulled whole over the link again', () => {
  // 2026-12-10: the Mac restarts about every 20 minutes and each restart emptied its kept answers; 208 of
  // 251 whole tail answers of a dev host's sessions in 3.5 hours were a session's first read since the
  // restart, 160 to 230 MB in each restart's first ten minutes, and every small answer waited behind them.
  it('after a restart the first read sends the version kept on disk: unchanged answers `same`, grown a delta, and the rows are the read here', async () => {
    await writeTurns(60, 2_000)
    const first = await whole()
    await restartLeader()
    const again = await whole()
    await append(turn(60, 2_000))
    await restartLeader()
    const grown = await whole()
    const [a, b, c] = reads()
    expect(a!.kind).toBe('full')
    expect(b!.kind).toBe('same')
    expect(b!.read?.known).toBe(a!.version)
    expect(b!.chars).toBeLessThan(200)
    expect(again).toEqual(first)
    expect(c!.kind).toBe('delta')
    expect(c!.chars).toBeLessThan(a!.chars * 0.1)
    _resetHistoryCacheForTesting()
    expect(grown).toEqual(await local())
    expect(lineParsesOf(SID)).toBe(0)
  })

  it('an answer dropped from memory for being idle comes back from disk, not over the link', async () => {
    await writeTurns(30, 1_000)
    await whole()
    await tail()
    await flushKeptAnswers()
    // Every entry but the newest (the tail) has sat unread past its idle age.
    dropIdleKeptHostHistory(Date.now() + 24 * 60 * 60_000)
    expect(keptHostHistoryState().entries).toBe(1)
    await whole()
    expect(reads().map((r) => r.kind)).toEqual(['full', 'full', 'same'])
  })

  it('a restart while the host does not answer serves the copy on disk, only one used as lately as a copy in memory would be', async () => {
    await writeTurns(10, 500)
    const before = await tail()
    await restartLeader({ hostAnswers: false })
    expect(await tail()).toEqual(before)
    expect(reads().length).toBe(1)
    // Unused for an hour (a copy in memory would have been dropped): the host's failure, as before.
    await restartLeader({ hostAnswers: false })
    const [name] = (await fsp.readdir(keptDir())).filter((n) => n.endsWith(".jsonl"))
    const anHourAgo = new Date(Date.now() - 60 * 60_000)
    await fsp.utimes(path.join(keptDir(), name!), anHourAgo, anHourAgo)
    await expect(tail()).rejects.toThrow()
    // The same copy loaded for a read the host then fails: still not an answer an hour old.
    await restartLeader()
    await fsp.utimes(path.join(keptDir(), name!), anHourAgo, anHourAgo)
    setHostHistoryCaller(async () => { throw new Error('no answer in 120000 ms') })
    await expect(tail()).rejects.toThrow()
  })

  it('the host\'s `same` makes a loaded copy current again; an old one never stands in for the whole history', async () => {
    await writeTurns(10, 500)
    const before = await tail()
    await whole()
    await restartLeader()
    const anHourAgo = new Date(Date.now() - 60 * 60_000)
    for (const name of await fsp.readdir(keptDir())) await fsp.utimes(path.join(keptDir(), name), anHourAgo, anHourAgo)
    // The host confirms the tail's copy: it serves while the host is away after that.
    await tail()
    expect(reads()[2]!.kind).toBe('same')
    setHostHistoryCaller(async () => { throw new Error('no answer in 120000 ms') })
    expect(await tail()).toEqual(before)
    // The whole history's copy, loaded for a read the host failed, was never confirmed: no stale stand-in.
    await expect(whole()).rejects.toThrow()
    expect(keptHostHistoryOf(SID)).toBeUndefined()
  })

  it('a read in the restart window loads its copy first, and asks the host that came back with its version', async () => {
    await writeTurns(10, 500)
    await tail()
    await restartLeader({ hostAnswers: false })
    _setStaleWaitForTesting(3_000)
    const read = tail()
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 150)
    await read
    expect(reads()[1]!.kind).toBe('same')
    expect(reads()[1]!.read?.known).toBe(reads()[0]!.version)
  })

  // 2026-12-20: after each of the leader's 32 starts in a day, the open sessions' reads took 2.1 to
  // 3.5 s, and no line said that the time went on this wait (the slow line's clock starts after it).
  it('a read that waited for its host in the restart window says how long, and whether the host came back', async () => {
    await writeTurns(10, 500)
    await tail()
    await restartLeader({ hostAnswers: false })
    _setStaleWaitForTesting(3_000)
    const infos: Array<[string, Record<string, unknown>]> = []
    vi.spyOn(log.session, 'info').mockImplementation(((m: string, d?: Record<string, unknown>) => { infos.push([m, d ?? {}]) }) as never)
    const read = tail()
    // The host is back 1 s after the read began: the copy's load and the wait together are far past
    // HOST_READ_STEPS_MS whatever this machine's load, and end before the 3 s wait gives up.
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 1_000)
    await read
    const waited = infos.filter(([m]) => m === 'host history read waited for its host')
    expect(waited).toHaveLength(1)
    const d = waited[0]![1]
    expect(d).toMatchObject({ host: HOST, sessionId: SID, member: 'readSessionHistoryTail', back: true })
    // `back: true` above: the wait ended with the host, not at its 3 s limit.
    expect((d.diskMs as number) + (d.waitMs as number)).toBeGreaterThanOrEqual(HOST_READ_STEPS_MS)
    expect(d.waitMs as number).toBeGreaterThan(0)
  })

  it('a read whose host answers at once in the restart window writes no wait line', async () => {
    await writeTurns(10, 500)
    await tail()
    await restartLeader({ hostAnswers: false })
    _setStaleWaitForTesting(3_000)
    const infos: string[] = []
    vi.spyOn(log.session, 'info').mockImplementation(((m: string) => { infos.push(m) }) as never)
    const read = tail()
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 20)
    await read
    expect(infos).not.toContain('host history read waited for its host')
  })

  it('the server\'s stop writes the copies still due, and one-off reads are never kept on disk', async () => {
    const server = await fsp.readFile(path.join(process.cwd(), 'src/web/server.ts'), 'utf8')
    const step = server.slice(server.indexOf("shutdownStep('kept caches flush'"))
    expect(step.slice(0, step.indexOf('budgetMs'))).toContain('flushKeptAnswers()')
    expect(keptOnDisk('readSessionHistory')).toBe(true)
    expect(keptOnDisk('readSessionHistoryTail')).toBe(true)
    expect(keptOnDisk('readSessionHistoryRange')).toBe(true)
    for (const m of ['readSessionBody', 'readSessionRowToolResult', 'readSingleSubagentHistory', 'readHistoryReachingAnchor']) expect(keptOnDisk(m)).toBe(false)
  })

  it('a copy whose rows are not its version (edited, cut short) is dropped and read whole, never shown', async () => {
    await writeTurns(10, 500)
    await whole()
    await flushKeptAnswers()
    const [name] = (await fsp.readdir(keptDir())).filter((n) => n.endsWith(".jsonl"))
    const file = path.join(keptDir(), name!)
    const text = await fsp.readFile(file, 'utf8')
    await fsp.writeFile(file, text.replace('answer 3 ', 'not the host answer 3 '))
    await restartLeader()
    const got = await whole()
    expect(reads()[1]!.kind).toBe('full')
    expect(reads()[1]!.read?.known).toBeUndefined()
    expect(got.some((m) => m.text.includes('not the host'))).toBe(false)
    // Cut short: dropped the same way.
    await restartLeader()
    await fsp.writeFile(file, text.slice(0, Math.floor(text.length / 2)))
    await whole()
    expect(reads()[2]!.kind).toBe('full')
    expect(reads()[2]!.read?.known).toBeUndefined()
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
    // `known`: whether it asked with a version it held (a first read holds none).
    expect(d).toMatchObject({ host: HOST, sessionId: SID, member: 'readSessionHistory', answer: 'full', calls: 1, known: false })
    expect(typeof d.hostReadMs).toBe('number')
    expect(typeof d.hostEncodeMs).toBe('number')
    expect(d.linkMs as number).toBeGreaterThanOrEqual(HOST_READ_SLOW_MS)
    expect(d.chars as number).toBeGreaterThan(0)
    // The link's legs, from the host's stamps: here the wait is all on the answer's way back (2026-12-11:
    // clouddev's small answers waited seconds behind multi-MB ones on the way back, or so the logs implied).
    expect(d.backMs as number).toBeGreaterThanOrEqual(HOST_READ_SLOW_MS)
    expect(d.outMs as number).toBeGreaterThanOrEqual(0)
    expect(d.outMs as number).toBeLessThan(HOST_READ_SLOW_MS)
    expect(typeof d.hostWaitMs).toBe('number')
    // One line, under the slow line's own name: its count over a day stays comparable.
    expect(infos.filter(([m]) => m === 'host history read steps')).toEqual([])
  }, 20_000)

  // 2026-12-20: 30 of 205 history requests a day took 0.3 to 2 s, with no line saying on which step.
  it('a read past what a click may take, not yet slow, logs the same steps under its own name', async () => {
    await writeTurns(5, 100)
    const infos: Array<[string, Record<string, unknown>]> = []
    vi.spyOn(log.session, 'info').mockImplementation(((m: string, d?: Record<string, unknown>) => { infos.push([m, d ?? {}]) }) as never)
    roundTripMs = HOST_READ_STEPS_MS + 100
    await whole()
    expect(infos.filter(([m]) => m === 'host history read slow')).toEqual([])
    const steps = infos.filter(([m]) => m === 'host history read steps')
    expect(steps).toHaveLength(1)
    const d = steps[0]![1]
    expect(d).toMatchObject({ host: HOST, sessionId: SID, member: 'readSessionHistory', answer: 'full', calls: 1 })
    expect(d.ms as number).toBeGreaterThanOrEqual(HOST_READ_STEPS_MS)
    expect(d.backMs as number).toBeGreaterThanOrEqual(HOST_READ_STEPS_MS)
    expect(typeof d.outMs).toBe('number')
    expect(typeof d.hostReadMs).toBe('number')
    // This leader's own part before the ask is in the line too.
    expect(typeof d.beforeAskMs).toBe('number')
    // One line per host each SLOW_LOG_EVERY_MS: a second such read at once writes none.
    await append(turn(5, 100))
    await whole()
    expect(reads()).toHaveLength(2)
    expect(infos.filter(([m]) => m === 'host history read steps')).toHaveLength(1)
  }, 20_000)

  it('a read within what a click may take logs no steps', async () => {
    await writeTurns(5, 100)
    const infos: string[] = []
    vi.spyOn(log.session, 'info').mockImplementation(((m: string) => { infos.push(m) }) as never)
    roundTripMs = 20
    await whole()
    expect(infos.filter((m) => m === 'host history read steps' || m === 'host history read slow')).toEqual([])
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

// 2026-12-11, the Mac's log for two hours after a deploy: 19 of 27 slow host reads were whole answers of
// 7 to 10.6 MB (2.6 to 4.4 s each, 181 MB on a link of about 2 MB/s), in pairs for one session: its whole
// history, then its tail 18 to 50 s later with the same size. Two causes, each guarded here.
describe('a whole history the leader already pulled never crosses again', () => {
  /** The tail a page polls, with a window smaller than these transcripts (the default is 4 MiB). */
  const tailOf = () => readSessionHistoryTail(SID, CWD, HOST, undefined, 40_000, { poll: true })

  // Cause 1: the host's tail reader served its own whole parse in the window's place (zero I/O there),
  // which as a delta of the window the leader held could not go (its first rows are in no window).
  it('a tail poll after the whole history was read moves no more than its window, never the whole parse the host holds', async () => {
    await writeTurns(60, 2_000)
    const w1 = (await tailOf())!
    const all = await whole()
    const w2 = (await tailOf())!
    const [a, b, c] = reads()
    expect([a!.member, a!.kind, b!.member, b!.kind]).toEqual(['readSessionHistoryTail', 'full', 'readSessionHistory', 'full'])
    expect(w1.length).toBeLessThan(all.length)
    // The window is unchanged: a few bytes, not the whole history the host just parsed.
    expect(c!.kind).toBe('same')
    expect(c!.chars).toBeLessThan(200)
    expect(w2).toEqual(w1)
    // After a turn the tail's change is a delta of its window, whatever the host's parse cache holds.
    await append(turn(60, 2_000))
    const all2 = await whole()
    const w3 = (await tailOf())!
    const d = reads()[4]!
    expect(d.kind).toBe('delta')
    expect(d.chars).toBeLessThan(b!.chars * 0.1)
    expect(w3.at(-1)).toEqual(all2.at(-1))
    expect(w3.length).toBeLessThan(all2.length)
    expect(lineParsesOf(SID)).toBe(0)
  })

  it('the reader itself: a caller on the machine that holds the whole parse still gets it for the tail; windowOnly gets the window', async () => {
    await writeTurns(60, 2_000)
    const all = await readSessionHistory(SID, CWD, undefined, undefined, { skipSubagents: true })
    expect(await readSessionHistoryTail(SID, CWD, undefined, undefined, 40_000)).toBe(all)
    const win = (await readSessionHistoryTail(SID, CWD, undefined, undefined, 40_000, { windowOnly: true }))!
    expect(win.length).toBeGreaterThan(0)
    expect(win.length).toBeLessThan(all.length)
    expect(win.at(-1)).toEqual(all.at(-1))
    // A transcript within the window is read whole either way (no window to take).
    expect((await readSessionHistoryTail(SID, CWD, undefined, undefined, 4 * 1024 * 1024, { windowOnly: true }))!.length).toBe(all.length)
  })

  it('an older leader\'s tail read (its arguments as they were) gets the window from this host too', async () => {
    await writeTurns(60, 2_000)
    const all = await whole()
    const old = await answerHistoryRead(SID, 'readSessionHistoryTail', [40_000, null], { id: 'older-leader' })
    expect(old.ok && old.value.k).toBe('full')
    const rows = old.ok && old.value.k === 'full' && old.value.wire.k === 'rows' ? old.value.wire.rows : []
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(all.length)
  })

  // Cause 2: a whole history past 8 MiB was never kept on the leader's disk, so after the shared budget let
  // go of it, or a restart, its next read asked with no version (2bab15be: 7 times in 55 minutes, 10.4 to 10.6 MB).
  it('a whole history past 8 MiB is kept on the leader\'s disk: after a restart its read sends its version and moves a delta', async () => {
    await writeTurns(300, 16_000)
    const first = await whole()
    const [a] = reads()
    expect(a!.kind).toBe('paged')
    expect(JSON.stringify(first).length).toBeGreaterThan(8 * 1024 * 1024)
    await restartLeader()
    await append(turn(300, 16_000))
    const grown = await whole()
    const b = reads()[1]!
    expect(b.read?.known).toBe(a!.version)
    expect(b.kind).toBe('delta')
    expect(b.chars).toBeLessThan(200_000)
    expect(grown.length).toBe(first.length + 2)
    expect(grown.at(-1)!.text).toContain('answer 300')
  }, 60_000)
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
