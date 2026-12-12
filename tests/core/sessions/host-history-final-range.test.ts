/**
 * A range of a host-judged transcript that lies inside the file is answered from the copy this
 * leader keeps, with no call to the host (src/core/sessions/host-history-final-range.ts), and an
 * older page planned from a size probe the host answered moments ago asks nothing of its own
 * (src/core/session-history-pages.ts). 2026-12-11, a 1 GB session behind the user's relay: each older
 * page asked its host 3 to 5 times, every answer already kept here (`same`), 250 to 450 ms an ask:
 * 1.2 to 1.5 s a page. After a leader restart a page asked 13 times, ran out of its time budget, and
 * showed 13 rows where the next try showed 237.
 *
 * Both ends are real in one process, joined by a caller that carries each call as JSON (as the wire
 * does) and records what the host answered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-final-range'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = new Map<string, Record<string, unknown>>()
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))

import { CLAUDE_HOME } from '../../../src/constants.js'
import { encodeProjectPath, readSessionHistoryRange, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { readSessionHistoryBefore, _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { FINAL_RANGE_RECHECK_MS, PAGE_PROBE_HOLD_MS, RANGE_PROBE_FRESH_MS } from '../../../src/core/sessions/host-history-final-range.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { isHistoryUserTurn } from '../../../src/lib/history-turn-window.js'
import { newPageTally, runWithPageProbe, runWithPageTally, runWithReadAsk } from '../../../src/core/hosts/read-progress.js'
import { PROBE_KEEPS, PROBE_KEEP_EVERY_MS, PROBE_KEEP_FOR_MS, _probeKeepsForTesting, _resetProbeKeepsForTesting, _runProbeKeepsForTesting, keepProbeFresh } from '../../../src/core/sessions/host-history-probe-keep.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000f7'
const CWD = '/tmp/host-history-final-range-project'
const MB = 1024 * 1024
const WINDOW = 4 * MB

const routes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'host-history-final-range-prompts'),
  owns: async () => true,
})
const sent: Array<{ member: string; args: unknown[]; kind?: string }> = []
async function wireCaller(_host: string, body: { member: string; args: unknown[] }): Promise<unknown> {
  const entry: (typeof sent)[number] = { member: body.member, args: body.args }
  sent.push(entry)
  const r = await routes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body)))
  const a = JSON.parse(JSON.stringify(r.body)) as { ok: boolean; value?: { k?: string }; error?: string }
  entry.kind = a.value?.k
  if (a.ok !== true) throw new Error(`${body.member}: ${a.error ?? 'refused'}`)
  return a.value
}
const reads = () => sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead')
const probes = () => reads().filter((s) => JSON.stringify(s.args) === '[0,0]')

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = () => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)
const PAD = 2000
function turn(i: number): string[] {
  const at = new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + i * 2000)
  return [
    line({ type: 'user', uuid: `fu${i}`, parentUuid: i ? `fa${i - 1}` : null, timestamp: at.toISOString(), message: { role: 'user', content: `question ${i} ${'q'.repeat(PAD)}` } }),
    line({ type: 'assistant', uuid: `fa${i}`, parentUuid: `fu${i}`, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(PAD)}` }] } }),
  ]
}
const turns = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => turn(from + k)).flat().join('\n') + '\n'
/** About 10.5 MB: two whole 4 MiB windows and the last one, still being written. */
const TURNS = 2600
async function writeTranscript(): Promise<void> {
  await fsp.mkdir(path.dirname(transcriptPath()), { recursive: true })
  await fsp.writeFile(transcriptPath(), turns(0, TURNS))
}
async function restartLeader(): Promise<void> {
  setHostHistoryCaller(null)
  await flushKeptAnswers()
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHistoryPagesForTests()
  _resetHistoryCacheForTesting()
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
}
const probe = () => readSessionHistoryRange(SID, CWD, HOST, 0, 0)
const range = (start: number, end: number) => readSessionHistoryRange(SID, CWD, HOST, start, end)
const local = (start: number, end: number) => readSessionHistoryRange(SID, CWD, undefined, start, end)
const ids = (r: { messages: Array<{ msgId?: string }> } | null) => r?.messages.map((m) => m.msgId)

/** Moves this process's clock on by `ms` (Date.now only: the reads' own timers run as they are). */
let clockAhead = 0
const realNow = Date.now.bind(Date)

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
  _resetJudgeOfForTesting()
  _resetHistoryCacheForTesting()
  _resetHistoryPagesForTests()
  await _resetHostHistoryReadsForTesting()
  sent.length = 0
  clockAhead = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockAhead)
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

describe('a range inside the file is answered from the copy the leader keeps', () => {
  it('asked again after a fresh size probe, it makes no call and answers the same rows', async () => {
    await probe()
    const first = await range(0, WINDOW)
    expect(first?.messages.length).toBeGreaterThan(0)
    sent.length = 0
    await probe()
    const again = await range(0, WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, 0]])
    expect(ids(again)).toEqual(ids(first))
    expect(ids(again)).toEqual(ids(await local(0, WINDOW)))
  })

  it('after a leader restart the copy on its disk answers it: only the size probe crosses', async () => {
    await probe()
    const first = await range(WINDOW, 2 * WINDOW)
    await restartLeader()
    sent.length = 0
    await probe()
    const again = await range(WINDOW, 2 * WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, 0]])
    expect(ids(again)).toEqual(ids(first))
  })

  it('asks the host when the size probe is older than RANGE_PROBE_FRESH_MS', async () => {
    await probe()
    await range(0, WINDOW)
    clockAhead = RANGE_PROBE_FRESH_MS + 1_000
    sent.length = 0
    await range(0, WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, WINDOW]])
  })

  it('asks the host when no size probe was answered at all', async () => {
    await range(0, WINDOW)
    sent.length = 0
    await range(0, WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, WINDOW]])
  })

  it('asks the host for a range that reaches the end of the file: those bytes still grow', async () => {
    await probe()
    await range(2 * WINDOW, 3 * WINDOW)
    sent.length = 0
    await probe()
    await range(2 * WINDOW, 3 * WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, 0], [2 * WINDOW, 3 * WINDOW]])
  })

  it('asks the host again for a range its host did not answer final: bytes it depends on were still to come', async () => {
    // The file ends inside the line that follows the window.
    const text = turns(0, TURNS)
    // Cut inside the line after the window's lines (the first starting at or past its end): it decides
    // whether tool results there belong to the window, and half written it cannot be told yet.
    const after = text.indexOf('\n', WINDOW - 1) + 1
    await fsp.writeFile(transcriptPath(), text.slice(0, after + 100))
    await probe()
    const first = await range(0, WINDOW)
    expect(first?.final).toBeUndefined()
    sent.length = 0
    await probe()
    await range(0, WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, 0], [0, WINDOW]])
    // Once those bytes are written, the host answers it final, and the copy answers from then on.
    await fsp.writeFile(transcriptPath(), text)
    await probe()
    expect((await range(0, WINDOW))?.final).toBe(true)
    sent.length = 0
    await probe()
    await range(0, WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, 0]])
  })

  it('asks the host once the session was rewound in place (its ranges answer null)', async () => {
    await probe()
    await range(0, WINDOW)
    await probe()
    hostRows.set(SID, { ...hostRows.get(SID)!, inPlaceRewinds: [{ uuid: 'fu10', lastUuidAtCommit: 'fa20', at: '2026-12-08T10:01:00.000Z' }] })
    sent.length = 0
    expect(await range(0, WINDOW)).toBeNull()
    expect(reads().map((s) => s.args)).toEqual([[0, WINDOW]])
  })

  it('asks the host when the file was replaced (another incarnation), and answers the new rows', async () => {
    await probe()
    await range(0, WINDOW)
    // The same name, a new file whose first window holds other rows.
    const next = transcriptPath() + '.next'
    await fsp.writeFile(next, turns(5000, 5000 + TURNS))
    await fsp.rename(next, transcriptPath())
    sent.length = 0
    await probe()
    const got = await range(0, WINDOW)
    expect(reads().map((s) => s.args)).toEqual([[0, 0], [0, WINDOW]])
    expect(got?.messages[0]?.msgId).toBe('fu5000')
  })

  it('a copy it serves is asked of the host again in the background, at most every FINAL_RANGE_RECHECK_MS', async () => {
    await probe()
    const first = await range(0, WINDOW)
    clockAhead = FINAL_RANGE_RECHECK_MS + 1_000
    await probe()
    sent.length = 0
    const served = await range(0, WINDOW)
    expect(ids(served)).toEqual(ids(first))
    await vi.waitFor(() => expect(reads().map((s) => [s.args, s.kind])).toEqual([[[0, WINDOW], 'same']]))
    sent.length = 0
    await range(0, WINDOW)
    expect(reads()).toEqual([])
  })

  it('a copy loaded back after a restart is asked again in the background only if the host last confirmed it FINAL_RANGE_RECHECK_MS ago', async () => {
    await probe()
    await range(0, WINDOW)
    await range(WINDOW, 2 * WINDOW)
    await restartLeader()
    await probe()
    sent.length = 0
    // Confirmed moments ago (its file's time): served, nothing asked.
    await range(0, WINDOW)
    expect(reads()).toEqual([])
    await restartLeader()
    clockAhead = FINAL_RANGE_RECHECK_MS + 1_000
    await probe()
    sent.length = 0
    await range(WINDOW, 2 * WINDOW)
    await vi.waitFor(() => expect(reads().map((s) => [s.args, s.kind])).toEqual([[[WINDOW, 2 * WINDOW], 'same']]))
  })
})

// 2026-12-11 on the Mac: a read that outlived its request (a shared read cut at the request's ceiling,
// a read ahead started after the answer) had no time left in that request's ask, skipped its copy on
// disk, and the host answered the whole window again.
describe('a read past its request\'s ceiling', () => {
  it('still loads its copy from disk, so the host answers `same`, not the whole answer', async () => {
    await probe()
    await range(2 * WINDOW, 3 * WINDOW)
    await restartLeader()
    sent.length = 0
    const got = await runWithReadAsk({ answerByAt: Date.now() - 1, preferCopy: false }, () => range(2 * WINDOW, 3 * WINDOW))
    expect(got?.messages.length).toBeGreaterThan(0)
    expect(reads().map((s) => [s.args, s.kind])).toEqual([[[2 * WINDOW, 3 * WINDOW], 'same']])
  })
})

describe('an older page asks the host only for what it does not already hold', () => {
  const want = (beforeId: string) => ({ minMessages: 0, minText: 20, isText: isHistoryUserTurn as never, beforeId })
  /** The console holds the last window's rows from this one on (the open's tail). */
  const HELD = 2500
  const heldTs = () => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + HELD * 2000).toISOString()

  it('the same page asked again makes no call', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    expect(first?.messages.length).toBeGreaterThan(0)
    sent.length = 0
    const again = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    expect(reads()).toEqual([])
    expect(ids(again)).toEqual(ids(first))
  })

  // 2026-12-12 on the Mac, after restarts: a first older page asked the window still being written
  // (687 and 1399 ms), though its copy on disk held every row before the held one.
  it('after a leader restart the page asks only the size probe: the window still being written comes from its copy on disk', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    const next = first!.messages[0]!
    const second = await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!))
    await restartLeader()
    sent.length = 0
    await probe()
    const page1 = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    const page2 = await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!))
    expect(reads().map((s) => s.args)).toEqual([[0, 0]])
    expect(ids(page1)).toEqual(ids(first))
    expect(ids(page2)).toEqual(ids(second))
  })

  // 2026-12-11 on the Mac: the page after the first asked its host again for the window still being
  // written (the first page's own), as the held row it pages before sits there. A page now answers
  // where it begins in the file, and the next page passed that start reads only whole windows below it.
  it('a page passed the start of the page before reads only whole windows below it: their final copies', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    expect(first?.windowStart).toMatchObject({ byte: 2 * WINDOW })
    const next = first!.messages.find((m) => m.timestamp)!
    const asToday = await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!))
    // Past "moments ago": the window still being written is asked again; a whole one inside the file is not.
    clockAhead = RANGE_PROBE_FRESH_MS + 1_000
    await probe()
    sent.length = 0
    const page2 = await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!), first!.windowStart)
    expect(reads()).toEqual([])
    expect(ids(page2)).toEqual(ids(asToday))
    expect(page2?.windowStart).toMatchObject({ byte: WINDOW })
    // The same page without the start: the window being written comes from its copy, which holds
    // the held row (heldRangeCopy), under the probe the host answered now.
    sent.length = 0
    const tally = newPageTally()
    const again = await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!)))
    expect(reads()).toEqual([])
    expect(ids(again)).toEqual(ids(asToday))
    expect(tally.heldCopies).toBe(1)
  })

  // 2026-12-12 on the Mac: a reader read the newest page for 70 s while the session wrote on, then
  // clicked "Load earlier": the probe was asked again (past 60 s), the window the held row is in was
  // asked again (its copy past "moments ago"), and the file, grown past a window, was searched by
  // stamp again: heads of windows never read before, over the link.
  it('a keep asks the held row\'s window again with its probe: after 70 s and a window more of file, the page asks nothing', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    keepProbeFresh(SID, CWD, HOST, { newest: true })
    // The session writes on, past the end of the window being written (a fourth window starts).
    await fsp.appendFile(transcriptPath(), turns(TURNS, TURNS + 600))
    clockAhead += PROBE_KEEP_EVERY_MS
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(reads().map((s) => s.args)).toEqual([[0, 0], [2 * WINDOW, 3 * WINDOW]])
    clockAhead += 20_000
    sent.length = 0
    const tally = newPageTally()
    const again = await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`)))
    expect(reads()).toEqual([])
    expect(ids(again)).toEqual(ids(first))
    expect({ asks: tally.asks, missed: tally.copyMissed }).toEqual({ asks: 0, missed: {} })
  })

  it('a start from another incarnation of the file (rewritten, replaced) is not used: the page reads as without it', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    const next = first!.messages.find((m) => m.timestamp)!
    const asToday = await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!))
    expect(first?.windowStart?.epoch).toEqual(expect.any(String))
    const other = { byte: WINDOW + 12_345, epoch: 'another-file' }
    const page = await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!), other)
    expect(ids(page)).toEqual(ids(asToday))
  })

  it('a page cut by time (no held row id) says no start to page on from', async () => {
    await probe()
    const page = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), { minMessages: 0, minText: 20, isText: isHistoryUserTurn as never })
    expect(page?.messages.length).toBeGreaterThan(0)
    expect(page?.windowStart).toBeUndefined()
  })

  // 2026-12-12 on the Mac: a page planned from a probe 59 s old ran past its 60 s halfway, and its last
  // window, final and kept, was asked of the host again (a `same`, 300 to 400 ms). The probe a page
  // plans from now holds for all of that page.
  it('a probe that was fresh when the page started holds for all its windows', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    const next = first!.messages.find((m) => m.timestamp)!
    // Two whole windows below the first page (1 and 0), kept final.
    const wide = { ...want(next.msgId!), minText: 5_000 }
    expect((await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, wide, first!.windowStart))?.windowsRead).toBe(2)
    await probe()
    clockAhead += RANGE_PROBE_FRESH_MS - 1_000
    // Between the page's two windows the probe turns 60 s old (well inside the page's own budget).
    const tally = newPageTally()
    let finalAtMove: number | undefined
    const slow = { ...wide, isText: (m: Parameters<typeof isHistoryUserTurn>[0]) => {
      if (finalAtMove === undefined) { finalAtMove = tally.finalCopies; clockAhead += 1_500 }
      return isHistoryUserTurn(m)
    } }
    sent.length = 0
    const page = await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, slow as never, first!.windowStart))
    // The clock moved after the first window and before the second.
    expect(finalAtMove).toBe(1)
    expect(page?.windowsRead).toBe(2)
    expect(reads()).toEqual([])
    expect({ final: tally.finalCopies, missed: tally.copyMissed }).toEqual({ final: 2, missed: {} })
  })

  it('a page\'s probe stands for its ranges only a short while (a page read on past its request), and a newer one comes first', async () => {
    await probe()
    await range(WINDOW, 2 * WINDOW)
    clockAhead += RANGE_PROBE_FRESH_MS + 10_000
    const p = { sid: SID, fileSize: TURNS * 4_000, epoch: (await local(0, 0))!.epoch }
    sent.length = 0
    // Held for 1 s: the range is served from its final copy.
    await runWithPageProbe({ ...p, at: Date.now() - 1_000 }, () => range(WINDOW, 2 * WINDOW))
    expect(reads()).toEqual([])
    // Held past PAGE_PROBE_HOLD_MS: the host is asked, as with no page.
    const tally = newPageTally()
    await runWithPageTally(tally, () => runWithPageProbe({ ...p, at: Date.now() - PAGE_PROBE_HOLD_MS - 1_000 }, () => range(WINDOW, 2 * WINDOW)))
    expect(reads().map((r) => r.args)).toEqual([[WINDOW, 2 * WINDOW]])
    expect(tally.copyMissed).toEqual({ 'no-fresh-probe': 1 })
    // A probe the host answered since names another file: that one decides, not the page's.
    await probe()
    sent.length = 0
    const other = newPageTally()
    await runWithPageTally(other, () => runWithPageProbe({ ...p, epoch: 'another-file', at: Date.now() }, () => range(WINDOW, 2 * WINDOW)))
    expect(other.copyMissed).toEqual({})
    expect(reads()).toEqual([])
  })

  it('a page\'s tally names its size probes apart, and why a window was not taken from a final copy', async () => {
    await probe()
    await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    // Written since, and held by the reader: the window's copy does not hold that row.
    await fsp.appendFile(transcriptPath(), turns(TURNS, TURNS + 20))
    const later = TURNS + 10
    const laterTs = new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + later * 2000).toISOString()
    // Past "moments ago": the page asks the probe again, and the window still being written.
    clockAhead += RANGE_PROBE_FRESH_MS + 10_000
    sent.length = 0
    const tally = newPageTally()
    await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, laterTs, want(`fu${later}`)))
    expect(reads().map((r) => r.args)).toEqual([[0, 0], [2 * WINDOW, 3 * WINDOW]])
    expect({ asks: tally.asks, probeAsks: tally.probeAsks, missed: tally.copyMissed, held: tally.heldCopies }).toEqual({ asks: 2, probeAsks: 1, missed: { 'reaches-end': 1 }, held: 0 })
  })

  // What a page spent its time on is counted at the source (the history route logs it per page).
  it('a page\'s tally names its host asks and the copies it took instead', async () => {
    await probe()
    const first = newPageTally()
    await runWithPageTally(first, () => readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`)))
    expect(first.asks).toBe(reads().length - 1)
    expect(first.asks).toBeGreaterThan(0)
    expect(first.askMs).toBeGreaterThanOrEqual(0)
    expect(first.probeReused).toBe(true)
    sent.length = 0
    const again = newPageTally()
    await runWithPageTally(again, () => readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`)))
    expect(reads()).toEqual([])
    // Its window is the one still being written: the copy the host answered moments ago.
    expect({ asks: again.asks, probeReused: again.probeReused, recent: again.recentCopies, final: again.finalCopies }).toEqual({ asks: 0, probeReused: true, recent: 1, final: 0 })
    // A page further back takes whole windows inside the file: from their `final` copies.
    const next = (await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`)))!.messages[0]
    await runWithPageTally(newPageTally(), () => readSessionHistoryBefore(SID, CWD, HOST, next!.timestamp, want(next!.msgId!)))
    sent.length = 0
    const back = newPageTally()
    await runWithPageTally(back, () => readSessionHistoryBefore(SID, CWD, HOST, next!.timestamp, want(next!.msgId!)))
    expect(reads()).toEqual([])
    expect(back.asks).toBe(0)
    expect(back.finalCopies).toBeGreaterThan(0)
  })

  // 2026-12-11 review: a page whose window was already being read for another caller (a poll, a read
  // ahead) asked nothing itself, so its line said 0 asks over a second of reading.
  it('a page that waits on a host read already in flight counts the wait as a join, not an ask', async () => {
    const { sharedHostRead } = await import('../../../src/core/sessions/host-history-inflight.js')
    let release!: (v: unknown) => void
    const started = sharedHostRead('join-key', HOST, () => new Promise((r) => { release = r }), async (got) => got)
    const tally = newPageTally()
    const joined = runWithPageTally(tally, () => sharedHostRead('join-key', HOST, async () => 'not asked', async (got) => got))
    release('answer')
    expect(await joined).toBe('answer')
    await started
    expect({ joins: tally.joins, asks: tally.asks }).toEqual({ joins: 1, asks: 0 })
    expect(tally.joinMs).toBeGreaterThanOrEqual(0)
  })

  it('a row written after the recent probe is still found', async () => {
    await probe()
    await fsp.appendFile(transcriptPath(), turns(TURNS, TURNS + 50))
    const at = new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + (TURNS + 20) * 2000).toISOString()
    const page = await readSessionHistoryBefore(SID, CWD, HOST, at, want(`fu${TURNS + 20}`))
    expect(page?.messages.at(-1)?.msgId).toBe(`fa${TURNS + 19}`)
  })

  it('a caller whose held bytes start past the recent probe asks the probe again', async () => {
    await probe()
    const size = (await fsp.stat(transcriptPath())).size
    await fsp.appendFile(transcriptPath(), turns(TURNS, TURNS + 50))
    const st = await fsp.stat(transcriptPath())
    const epoch = `${st.dev}:${st.ino}:${Math.floor(st.birthtimeMs)}`
    const at = new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + TURNS * 2000).toISOString()
    const page = await readSessionHistoryBefore(SID, CWD, HOST, at, { minMessages: 0, minText: 20, isText: isHistoryUserTurn as never }, { byte: size, epoch })
    expect(page?.messages.at(-1)?.msgId).toBe(`fa${TURNS - 1}`)
    expect(probes().length).toBe(2)
  })
})

// 2026-12-12: a reader who read one older page for a minute and clicked the next paid a host round trip
// for the size probe (200 to 400 ms on the user's relay), on a page whose windows were all kept final
// here. While a session is paged back, its probe is kept fresh (host-history-probe-keep.ts).
describe('a reader who pages back keeps the size probe fresh', () => {
  const want = (beforeId: string) => ({ minMessages: 0, minText: 20, isText: isHistoryUserTurn as never, beforeId })
  const HELD = 2500
  const heldTs = () => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + HELD * 2000).toISOString()

  it('reads a page for 70 s, then clicks: the click asks the host nothing', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    const next = first!.messages.find((m) => m.timestamp)!
    // As the history route does on an older-page request, and its read ahead of the next page.
    keepProbeFresh(SID, CWD, HOST)
    await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!), first!.windowStart)
    clockAhead += PROBE_KEEP_EVERY_MS
    await _runProbeKeepsForTesting()
    clockAhead += 70_000 - PROBE_KEEP_EVERY_MS
    sent.length = 0
    const tally = newPageTally()
    const page = await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!), first!.windowStart))
    expect(page?.messages.length).toBeGreaterThan(0)
    expect(reads()).toEqual([])
    expect({ asks: tally.asks, probeReused: tally.probeReused }).toEqual({ asks: 0, probeReused: true })
  })

  it('a round asks the probe once it is PROBE_KEEP_EVERY_MS old, and the keep ends PROBE_KEEP_FOR_MS after the last page', async () => {
    await probe()
    keepProbeFresh(SID, CWD, HOST)
    sent.length = 0
    // A probe younger than due (here, one a click just asked) is not asked again.
    clockAhead += PROBE_KEEP_EVERY_MS - 1_000
    await _runProbeKeepsForTesting()
    expect(reads()).toEqual([])
    clockAhead += 1_000
    await _runProbeKeepsForTesting()
    expect(reads().map((r) => r.args)).toEqual([[0, 0]])
    clockAhead += PROBE_KEEP_FOR_MS
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(reads()).toEqual([])
    expect(_probeKeepsForTesting()).toEqual([])
  })

  it('a paging burst costs at most six probes after its last page, failed ones included', async () => {
    await probe()
    keepProbeFresh(SID, CWD, HOST)
    sent.length = 0
    let tries = 0
    // Every other ask fails at once: a round the host did not confirm is no reason to ask sooner.
    setHostHistoryCaller(async (host, body) => {
      if (JSON.stringify(body.args) === '[0,0]' && tries++ % 2 === 1) { sent.push({ member: body.member, args: body.args }); throw new Error('refused') }
      return wireCaller(host, body)
    })
    for (let at = 0; at <= PROBE_KEEP_FOR_MS + PROBE_KEEP_EVERY_MS; at += 5_000) {
      clockAhead += 5_000
      await _runProbeKeepsForTesting()
    }
    expect(tries).toBeGreaterThan(1)
    // One every PROBE_KEEP_EVERY_MS of PROBE_KEEP_FOR_MS: the sixth falls past the end when the asks took any time.
    expect(probes().length).toBeGreaterThanOrEqual(PROBE_KEEP_FOR_MS / PROBE_KEEP_EVERY_MS - 1)
    expect(probes().length).toBeLessThanOrEqual(PROBE_KEEP_FOR_MS / PROBE_KEEP_EVERY_MS)
    expect(_probeKeepsForTesting()).toEqual([])
  })

  it('a new older page restarts the five minutes', async () => {
    await probe()
    keepProbeFresh(SID, CWD, HOST)
    clockAhead += PROBE_KEEP_FOR_MS - 60_000
    keepProbeFresh(SID, CWD, HOST)
    clockAhead += 2 * 60_000
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(reads().map((r) => r.args)).toEqual([[0, 0]])
    expect(_probeKeepsForTesting()).toEqual([SID])
  })

  it('one timer per session, due when its probe is PROBE_KEEP_EVERY_MS old; a session dropped by the cap loses its timer', async () => {
    await probe()
    clockAhead += 20_000
    const set = vi.spyOn(globalThis, 'setTimeout')
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    keepProbeFresh(SID, CWD, HOST)
    keepProbeFresh(SID, CWD, HOST)
    // The clock may have moved on a millisecond since the probe (a loaded test host).
    expect(set.mock.calls.map((c) => c[1])).toHaveLength(1)
    expect(set.mock.calls[0]![1]).toBeGreaterThan(PROBE_KEEP_EVERY_MS - 20_000 - 1_000)
    expect(set.mock.calls[0]![1]).toBeLessThanOrEqual(PROBE_KEEP_EVERY_MS - 20_000)
    const timer = set.mock.results[0]!.value
    // A session never probed waits a whole PROBE_KEEP_EVERY_MS.
    const others = Array.from({ length: PROBE_KEEPS }, (_, i) => `${SID.slice(0, -2)}${String(i).padStart(2, '0')}`)
    for (const sid of others) keepProbeFresh(sid, CWD, HOST)
    expect(set.mock.calls.slice(1).map((c) => c[1])).toEqual(others.map(() => PROBE_KEEP_EVERY_MS))
    expect(_probeKeepsForTesting()).toEqual(others)
    expect(clear).toHaveBeenCalledWith(timer)
  })

  it('a round the host did not confirm (away, or failed) waits a whole PROBE_KEEP_EVERY_MS for the next', async () => {
    await probe()
    keepProbeFresh(SID, CWD, HOST)
    clockAhead += PROBE_KEEP_EVERY_MS
    noteHostReadsHistory(HOST, 'down')
    let set = vi.spyOn(globalThis, 'setTimeout')
    await _runProbeKeepsForTesting()
    expect(set.mock.calls.filter((c) => c[1] === 0)).toEqual([])
    expect(set.mock.calls.at(-1)?.[1]).toBe(PROBE_KEEP_EVERY_MS)
    set.mockRestore()
    noteHostReadsHistory(HOST, 'answers')
    setHostHistoryCaller(async (host, body) => {
      if (JSON.stringify(body.args) === '[0,0]') { sent.push({ member: body.member, args: body.args }); throw new Error('refused') }
      return wireCaller(host, body)
    })
    sent.length = 0
    set = vi.spyOn(globalThis, 'setTimeout')
    await _runProbeKeepsForTesting()
    expect(probes().length).toBeGreaterThan(0)
    expect(set.mock.calls.at(-1)?.[1]).toBe(PROBE_KEEP_EVERY_MS)
    expect(_probeKeepsForTesting()).toEqual([SID])
  })

  it('a probe that answers null (no file) ends the keep', async () => {
    await probe()
    keepProbeFresh(SID, CWD, HOST)
    await fsp.rm(transcriptPath())
    clockAhead += PROBE_KEEP_EVERY_MS
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(probes().length).toBe(1)
    expect(_probeKeepsForTesting()).toEqual([])
  })

  it('at most PROBE_KEEPS sessions are kept: the one paged longest ago goes first', async () => {
    const sids = Array.from({ length: PROBE_KEEPS + 1 }, (_, i) => `${SID.slice(0, -2)}${String(i).padStart(2, '0')}`)
    for (const sid of sids) keepProbeFresh(sid, CWD, HOST)
    expect(_probeKeepsForTesting()).toEqual(sids.slice(1))
    // Paged again, the oldest becomes the newest.
    keepProbeFresh(sids[1]!, CWD, HOST)
    keepProbeFresh(sids[0]!, CWD, HOST)
    expect(_probeKeepsForTesting()).toEqual([...sids.slice(3), sids[1], sids[0]])
  })

  it('a keep whose session has no probe confirmed yet asks on its first round', async () => {
    keepProbeFresh(SID, CWD, HOST)
    clockAhead += PROBE_KEEP_EVERY_MS
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(reads().map((r) => r.args)).toEqual([[0, 0]])
  })

  it('a newest read starts a short keep once, never in a reader\'s place, and goes first past the cap', async () => {
    const sids = Array.from({ length: PROBE_KEEPS }, (_, i) => `${SID.slice(0, -2)}${String(i).padStart(2, '0')}`)
    for (const sid of sids) keepProbeFresh(sid, CWD, HOST)
    keepProbeFresh(SID, CWD, HOST, { newest: true })
    expect(_probeKeepsForTesting()).toEqual(sids)
    _resetProbeKeepsForTesting()
    keepProbeFresh(SID, CWD, HOST, { newest: true })
    for (const sid of sids) keepProbeFresh(sid, CWD, HOST)
    expect(_probeKeepsForTesting()).toEqual(sids)
    // Its two rounds, then it ends (a reader's page would have kept it five minutes).
    _resetProbeKeepsForTesting()
    await probe()
    keepProbeFresh(SID, CWD, HOST, { newest: true })
    keepProbeFresh(SID, CWD, HOST, { newest: true })
    sent.length = 0
    for (let i = 0; i < 4; i++) {
      clockAhead += PROBE_KEEP_EVERY_MS
      await _runProbeKeepsForTesting()
    }
    expect(probes()).toHaveLength(2)
    expect(_probeKeepsForTesting()).toEqual([])
  })

  it('no round asks while the host does not answer reads, and the keep goes on for when it does', async () => {
    await probe()
    keepProbeFresh(SID, CWD, HOST)
    clockAhead += PROBE_KEEP_EVERY_MS
    noteHostReadsHistory(HOST, 'down')
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(sent).toEqual([])
    expect(_probeKeepsForTesting()).toEqual([SID])
    noteHostReadsHistory(HOST, 'answers')
    await _runProbeKeepsForTesting()
    expect(reads().map((r) => r.args)).toEqual([[0, 0]])
  })
})
