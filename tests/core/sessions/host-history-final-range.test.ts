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
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-final-range'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = vi.hoisted(() => new Map<string, Record<string, unknown>>())
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))


import fsp from 'node:fs/promises'
import { readSessionHistoryBefore } from '../../../src/core/session-history-pages.js'
import { FINAL_RANGE_RECHECK_MS, PAGE_PROBE_HOLD_MS, RANGE_PROBE_FRESH_MS } from '../../../src/core/sessions/host-history-final-range.js'
import { isHistoryUserTurn } from '../../../src/lib/history-turn-window.js'
import { newPageTally, runWithPageProbe, runWithPageTally, runWithReadAsk } from '../../../src/core/hosts/read-progress.js'
import { PROBE_KEEP_EVERY_MS, _runProbeKeepsForTesting, keepProbeFresh } from '../../../src/core/sessions/host-history-probe-keep.js'
import {
  CWD, HELD, HOST, SID, TURNS, WINDOW, clock, heldTs, ids, local, probe, probes, range, reads, restartLeader, sent, transcriptPath, turns,
  useFinalRangeFixture, want,
} from './final-range-fixture.js'

useFinalRangeFixture(hostRows)
const line = (o: Record<string, unknown>) => JSON.stringify(o)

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
    clock.ahead = RANGE_PROBE_FRESH_MS + 1_000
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
    clock.ahead = FINAL_RANGE_RECHECK_MS + 1_000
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
    clock.ahead = FINAL_RANGE_RECHECK_MS + 1_000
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

  // A row a later line still changes is not frozen in the copy: a background agent started before
  // the held row whose task notification comes later, a tool still waiting for its result.
  it('after a leader restart, a window copy with a background agent run before the held row is not taken: the window is asked', async () => {
    const at = (ms: number) => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + 2400 * 2000 + ms).toISOString()
    const agent = [
      line({ type: 'assistant', uuid: 'fbg-a', parentUuid: 'fa2400', timestamp: at(1500), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bg1', name: 'Agent', input: { description: 'look around', prompt: 'look' } }] } }),
      line({ type: 'user', uuid: 'fbg-u', parentUuid: 'fbg-a', timestamp: at(1600), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bg1', content: 'Async agent launched' }] } }),
    ].join('\n') + '\n'
    await fsp.writeFile(transcriptPath(), turns(0, 2401) + agent + turns(2401, TURNS))
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    expect(first?.messages.some((m) => m.tools?.some((t) => t.toolUseId === 'toolu_bg1' && !t.bgTaskFinished))).toBe(true)
    await restartLeader()
    await probe()
    sent.length = 0
    const tally = newPageTally()
    await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`)))
    expect(reads().map((s) => s.args)).toEqual([[2 * WINDOW, 3 * WINDOW]])
    expect(tally.heldCopies).toBe(0)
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
    clock.ahead = RANGE_PROBE_FRESH_MS + 1_000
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
    clock.ahead += PROBE_KEEP_EVERY_MS
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(reads().map((s) => s.args)).toEqual([[0, 0], [2 * WINDOW, 3 * WINDOW]])
    clock.ahead += 20_000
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
    clock.ahead += RANGE_PROBE_FRESH_MS - 1_000
    // Between the page's two windows the probe turns 60 s old (well inside the page's own budget).
    const tally = newPageTally()
    let finalAtMove: number | undefined
    const slow = { ...wide, isText: (m: Parameters<typeof isHistoryUserTurn>[0]) => {
      if (finalAtMove === undefined) { finalAtMove = tally.finalCopies; clock.ahead += 1_500 }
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
    clock.ahead += RANGE_PROBE_FRESH_MS + 10_000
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
    clock.ahead += RANGE_PROBE_FRESH_MS + 10_000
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
