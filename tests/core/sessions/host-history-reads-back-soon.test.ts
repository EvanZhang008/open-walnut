/**
 * A transcript read of a host's session in a window the host is expected back from waits for it,
 * and reads from it once it answers (src/core/sessions/host-history-reads.ts backSoon / waitBack).
 *
 * 2026-12-04: in a day, 522 reads of clouddev sessions answered "the host clouddev does not answer
 * reads now" while its link was up: 444 within 20 s of one of the Mac's 40 restarts (the leader's
 * start before the host's first report), 78 within seconds of a reconnect (a link drop, a daemon
 * swap). Each window lasted a few seconds (median 7.6 s), and every read in it, task_history
 * included, answered the stale copy.
 *
 * Pinned: the leader's start window; a host that answered moments ago; a host back in time for
 * EVERY reader of HOST_CALL_ALLOWLIST.history (a new reader goes through the same wait); a host
 * that never comes back degrades at the deadline, never hangs; a host long gone and a stopping
 * leader answer stale at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-back-soon'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  _resetHostHistoryReadsForTesting, _setBootGraceForTesting, _setStaleWaitForTesting, BACK_SOON_MS, GAVE_UP_MS, noteHostReadsHistory,
  setHostHistoryCaller, STALE_WAIT_MS, viaJudgingHost, type HostHistoryRead,
} from '../../../src/core/sessions/host-history-reads.js'
import { SLOW_READ_MS } from '../../../src/core/usage-watch/record.js'
import { POLLED_HOST_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { HOST_CALL_ALLOWLIST, HOST_HISTORY_WIRE } from '../../../src/core/session-channel/host-calls.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { runWithReadAsk } from '../../../src/core/hosts/read-progress.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000c1'
const READERS = HOST_CALL_ALLOWLIST.history.filter((m) => !(HOST_HISTORY_WIRE as readonly string[]).includes(m)) as HostHistoryRead[]
const knownFile = () => path.join(WALNUT_HOME as string, 'host-history-readers.json')

const caller = vi.fn(async (_host: string, body: { member: string }) => {
  if (body.member === 'cancelRead') return { k: 'cancelled' }
  return { k: 'full', version: 'v1', chars: 1, wire: { k: 'v', value: 'from-host' } }
})
const answered = () => caller.mock.calls.filter(([, b]) => b.member !== 'cancelRead').length

/** One read of `member`: the host's answer, or what its degraded path gives ('failed' for a throw). */
const read = (member: HostHistoryRead = 'readSessionHistoryTail', arg = 0) =>
  viaJudgingHost(SID, HOST, member, [arg], async () => 'here').catch(() => 'failed')

beforeEach(async () => {
  await _resetHostHistoryReadsForTesting()
  _resetJudgeOfForTesting()
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  // The host answered reads before (on disk): its sessions are never parsed here.
  await fsp.writeFile(knownFile(), JSON.stringify({ hosts: [HOST] }) + '\n')
  noteHostJudged(SID, HOST)
  caller.mockClear()
  _setStaleWaitForTesting(2_000)
})
afterEach(async () => {
  vi.useRealTimers()
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting()
})

describe('a read in a window its host is expected back from', () => {
  it('the leader just started: a read waits for the host\'s first report and is answered by the host', async () => {
    setHostHistoryCaller(caller)
    const got = read()
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 200)
    expect(await got).toBe('from-host')
    expect(answered()).toBe(1)
  })

  it('a host that answered moments ago (a link drop, a daemon swap) is waited for too', async () => {
    setHostHistoryCaller(caller)
    _setBootGraceForTesting(0)
    noteHostReadsHistory(HOST, 'answers')
    noteHostReadsHistory(HOST, 'down')
    const got = read()
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 200)
    expect(await got).toBe('from-host')
  })

  it('every reader of the host\'s history goes through the same wait', async () => {
    setHostHistoryCaller(caller)
    const reads = READERS.map((m, i) => read(m, i))
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 200)
    const got = await Promise.all(reads)
    expect(got.filter((g) => g === 'from-host')).toHaveLength(READERS.length)
  })

  it('a host that never comes back: the read degrades at the deadline, never hangs', async () => {
    setHostHistoryCaller(caller)
    _setStaleWaitForTesting(300)
    const t0 = Date.now()
    expect(await read()).toBe('failed')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250)
    expect(answered()).toBe(0)
  })

  it('the wait stays under the slow-read line and the polled host-read wait', () => {
    expect(STALE_WAIT_MS).toBeLessThan(SLOW_READ_MS)
    expect(STALE_WAIT_MS).toBeLessThanOrEqual(POLLED_HOST_READ_MS)
  })

  // The cases that must answer at once set a wait far past the test's own timeout: a read that
  // waited would time the test out, so no elapsed time is measured.
  const NEVER = 600_000

  it('after one wait ran out, the next reads answer stale at once until the give-up time passes', async () => {
    setHostHistoryCaller(caller)
    vi.useFakeTimers({ toFake: ['Date'] })
    _setStaleWaitForTesting(300)
    expect(await read()).toBe('failed')
    _setStaleWaitForTesting(NEVER)
    expect(await read(undefined, 1)).toBe('failed')
    // Past the give-up time, still in the leader's start window: one more wait, answered this time.
    vi.setSystemTime(Date.now() + GAVE_UP_MS + 1_000)
    const got = read(undefined, 2)
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 200)
    expect(await got).toBe('from-host')
  })

  it('a host gone longer than the window, or a stopping leader, answers stale at once', async () => {
    setHostHistoryCaller(caller)
    _setBootGraceForTesting(0)
    _setStaleWaitForTesting(NEVER)
    vi.useFakeTimers({ toFake: ['Date'] })
    noteHostReadsHistory(HOST, 'answers')
    noteHostReadsHistory(HOST, 'down')
    vi.setSystemTime(Date.now() + BACK_SOON_MS + 1_000)
    expect(await read()).toBe('failed')
    vi.useRealTimers()
    // The leader side stops: nothing to wait for.
    setHostHistoryCaller(null)
    expect(await read()).toBe('failed')
  })

  it('a read for a request with a ceiling waits no longer than the request has left, and that cut wait gives up on nothing', async () => {
    // 2026-12-05: deltas with a 4.5 s ceiling waited the whole 4 s here; one that came in late answered 503.
    setHostHistoryCaller(caller)
    _setStaleWaitForTesting(NEVER)
    // 600 ms left, minus the margin for the degraded answer: a short wait, then stale.
    expect(await runWithReadAsk({ answerByAt: Date.now() + 600, preferCopy: false }, () => read())).toBe('failed')
    // The cut wait did not mark the host as given up on: the next read still waits for it.
    _setStaleWaitForTesting(2_000)
    const got = read(undefined, 1)
    setTimeout(() => noteHostReadsHistory(HOST, 'answers'), 200)
    expect(await got).toBe('from-host')
  })

  it('a page\'s wait, cut by its ceiling to just under a whole one, gives up on the host: the next reads answer at once', async () => {
    // Review of 204ed24da7: a page's ceiling (request arrival + 4.5 s, minus the margin) always cut the
    // 4 s wait a few ms short, so no wait counted as run out and every page read waited ~3.9 s again.
    setHostHistoryCaller(caller)
    _setStaleWaitForTesting(300)
    // A page's ceiling as POLLED_HOST_READ_MS is to STALE_WAIT_MS, scaled: the wait comes out a few ms short.
    expect(await runWithReadAsk({ answerByAt: Date.now() + 300 + 500 - 10, preferCopy: true }, () => read())).toBe('failed')
    _setStaleWaitForTesting(NEVER)
    expect(await runWithReadAsk({ answerByAt: Infinity, preferCopy: true }, () => read(undefined, 1))).toBe('failed')
  })

  it('a page\'s read with a copy kept here answers that copy at once while the host is away', async () => {
    setHostHistoryCaller(caller)
    _setBootGraceForTesting(0)
    noteHostReadsHistory(HOST, 'answers')
    expect(await read()).toBe('from-host') // kept here now
    noteHostReadsHistory(HOST, 'down') // a daemon swap: back soon
    _setStaleWaitForTesting(NEVER)
    expect(await runWithReadAsk({ answerByAt: Infinity, preferCopy: true }, () => read())).toBe('from-host')
    expect(answered()).toBe(1) // the copy, not a second read
  })

  it('a stop while a read waits ends the wait at once', async () => {
    setHostHistoryCaller(caller)
    _setStaleWaitForTesting(NEVER)
    const got = read()
    setTimeout(() => setHostHistoryCaller(null), 100)
    expect(await got).toBe('failed')
  })
})
