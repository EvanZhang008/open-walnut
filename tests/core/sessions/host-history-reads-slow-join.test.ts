/**
 * A page's read that joins a host-judged read already running longer than a whole request ceiling
 * answers "still loading" by POLLED_JOIN_SLOW_READ_MS (src/core/sessions/host-history-reads.ts
 * joinRead), and the host read goes on for whoever asks next. This covers a page's delta poll too: it
 * is no shared bound read, but its host read is the one the full polls join.
 *
 * 2026-12-10: after clouddev's server updated at 15:49Z and the Mac restarted at 15:50Z, page polls
 * (full and delta) each waited the whole 4.5 s on host reads that took 13 to 27 s.
 *
 * No wall clock is held to a number: the host's answer never comes until the test lets it, and the
 * joining read's own ceiling outlasts the test, so only the join rule can answer it. The run's age is
 * moved back with a test seam; the clock and the timers stay real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-slow-join'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _ageHostReadsForTesting, _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller, viaJudgingHost } from '../../../src/core/sessions/host-history-reads.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { runWithReadAsk } from '../../../src/core/hosts/read-progress.js'
import { HostStillLoadingError } from '../../../src/core/hosts/remote-read-bound.js'
import { POLLED_HOST_READ_MS, POLLED_JOIN_SLOW_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000e1'
let answer: () => void = () => {}
let asked = 0
const caller = vi.fn(async (_host: string, body: { member: string }) => {
  if (body.member === 'cancelRead') return { k: 'cancelled' }
  asked++
  await new Promise<void>((r) => { answer = r })
  return { k: 'full', version: 'v1', chars: 1, wire: { k: 'v', value: 'from-host' } }
})
const tail = () => viaJudgingHost(SID, HOST, 'readSessionHistoryTail', [4_194_304], async () => 'here')
/** A page's read with a ceiling that outlasts the test. */
const asPage = <T>(fn: () => Promise<T>) => runWithReadAsk({ answerByAt: Date.now() + 600_000, preferCopy: true }, fn)

beforeEach(async () => {
  await _resetHostHistoryReadsForTesting()
  _resetJudgeOfForTesting()
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME as string, 'host-history-readers.json'), JSON.stringify({ hosts: [HOST] }) + '\n')
  noteHostJudged(SID, HOST)
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(caller)
  asked = 0
})
afterEach(async () => {
  answer()
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting()
})

describe('a page\'s read joining a host read known slow', () => {
  it('answers still loading by the join ceiling; the host read goes on, once, for whoever waits on it', async () => {
    const first = tail()
    await vi.waitFor(() => expect(asked).toBe(1))
    // The host read has now run past a whole request ceiling.
    _ageHostReadsForTesting(POLLED_HOST_READ_MS + 500)
    // A read that is no page's (an agent's task_history) still waits for it, and both get its answer.
    // Started before the page's: it has joined the read by the time the page's join gave up.
    const agent = tail()
    const joined = await asPage(tail).catch((e) => e)
    expect(joined).toBeInstanceOf(HostStillLoadingError)
    answer()
    expect(await first).toBe('from-host')
    expect(await agent).toBe('from-host')
    expect(asked).toBe(1)
  })

  it('a page joining a host read younger than a whole ceiling waits for it as before', async () => {
    const first = tail()
    await vi.waitFor(() => expect(asked).toBe(1))
    const joined = asPage(tail)
    // Later than the join ceiling: a page cut by it would answer still loading instead.
    setTimeout(() => answer(), POLLED_JOIN_SLOW_READ_MS + 300)
    expect(await joined).toBe('from-host')
    expect(await first).toBe('from-host')
  })
})
