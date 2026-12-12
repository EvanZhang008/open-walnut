/**
 * A reader who pages back through a host-judged session keeps its size probe fresh
 * (src/core/sessions/host-history-probe-keep.ts): a click after a minute of reading finds the
 * windows' final copies usable with no ask. 2026-12-12 on the Mac: the first older page after a 70 s
 * pause took 1460 ms and 4 asks, 14 ms with none right after the open. The fixture is the
 * final-range tests' (final-range-fixture.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-probe-keep-pages'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = vi.hoisted(() => new Map<string, Record<string, unknown>>())
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))


import fsp from 'node:fs/promises'
import { readSessionHistoryBefore } from '../../../src/core/session-history-pages.js'
import { noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { newPageTally, runWithPageTally } from '../../../src/core/hosts/read-progress.js'
import { PROBE_KEEPS, PROBE_KEEP_EVERY_MS, PROBE_KEEP_FOR_MS, _probeKeepsForTesting, _resetProbeKeepsForTesting, _runProbeKeepsForTesting, keepProbeFresh } from '../../../src/core/sessions/host-history-probe-keep.js'
import { CWD, HELD, HOST, SID, clock, heldTs, probe, probes, reads, sent, transcriptPath, useFinalRangeFixture, want, wireCaller } from './final-range-fixture.js'

useFinalRangeFixture(hostRows)

describe('a reader who pages back keeps the size probe fresh', () => {

  it('reads a page for 70 s, then clicks: the click asks the host nothing', async () => {
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    const next = first!.messages.find((m) => m.timestamp)!
    // As the history route does on an older-page request, and its read ahead of the next page.
    keepProbeFresh(SID, CWD, HOST)
    await readSessionHistoryBefore(SID, CWD, HOST, next.timestamp, want(next.msgId!), first!.windowStart)
    clock.ahead += PROBE_KEEP_EVERY_MS
    await _runProbeKeepsForTesting()
    clock.ahead += 70_000 - PROBE_KEEP_EVERY_MS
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
    clock.ahead += PROBE_KEEP_EVERY_MS - 1_000
    await _runProbeKeepsForTesting()
    expect(reads()).toEqual([])
    clock.ahead += 1_000
    await _runProbeKeepsForTesting()
    expect(reads().map((r) => r.args)).toEqual([[0, 0]])
    clock.ahead += PROBE_KEEP_FOR_MS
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
      clock.ahead += 5_000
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
    clock.ahead += PROBE_KEEP_FOR_MS - 60_000
    keepProbeFresh(SID, CWD, HOST)
    clock.ahead += 2 * 60_000
    sent.length = 0
    await _runProbeKeepsForTesting()
    expect(reads().map((r) => r.args)).toEqual([[0, 0]])
    expect(_probeKeepsForTesting()).toEqual([SID])
  })

  it('one timer per session, due when its probe is PROBE_KEEP_EVERY_MS old; a session dropped by the cap loses its timer', async () => {
    await probe()
    clock.ahead += 20_000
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
    clock.ahead += PROBE_KEEP_EVERY_MS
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
    clock.ahead += PROBE_KEEP_EVERY_MS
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
    clock.ahead += PROBE_KEEP_EVERY_MS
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
      clock.ahead += PROBE_KEEP_EVERY_MS
      await _runProbeKeepsForTesting()
    }
    expect(probes()).toHaveLength(2)
    expect(_probeKeepsForTesting()).toEqual([])
  })

  it('no round asks while the host does not answer reads, and the keep goes on for when it does', async () => {
    await probe()
    keepProbeFresh(SID, CWD, HOST)
    clock.ahead += PROBE_KEEP_EVERY_MS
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
