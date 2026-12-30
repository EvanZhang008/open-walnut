/**
 * A background job's reads of a session on a host whose Walnut server is being replaced wait for it
 * (src/core/sessions/host-history-reads.ts waitBackForJob, src/core/transfer/link-wait.ts ReadWait).
 *
 * 2026-12-30: the first reopen of a task after a deploy failed with "the host does not answer reads
 * now". The host's server was replaced under it: the ask in flight lost its link, and the next read
 * waited a page's 4 s; the host was back after 5.75 s.
 *
 * Pinned, for a move and a switch in place, and for EVERY reader of HOST_CALL_ALLOWLIST.history: a
 * host out for longer than a page waits is waited for; a link lost under the ask is asked again; an
 * older kept copy never stands in for the newest turns. A host that stays away costs a job one bound,
 * a host long gone costs a switch nothing, and a page's reads give up as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-job'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  _resetHostHistoryReadsForTesting, _setBootGraceForTesting, _setStaleWaitForTesting, BACK_SOON_MS, noteHostReadsHistory,
  setHostHistoryCaller, viaJudgingHost, type HostHistoryRead,
} from '../../../src/core/sessions/host-history-reads.js'
import { HOST_CALL_ALLOWLIST, HOST_HISTORY_WIRE } from '../../../src/core/session-channel/host-calls.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { __setLinkWaitPollForTesting, noLinkWait, withLinkWait, withReadWait } from '../../../src/core/transfer/link-wait.js'
import { markServerStopping, resetServerStopping } from '../../../src/core/server-stopping.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000d1'
const READERS = HOST_CALL_ALLOWLIST.history.filter((m) => !(HOST_HISTORY_WIRE as readonly string[]).includes(m)) as HostHistoryRead[]
/** A page's wait here; every outage below that a job must outlast is longer. */
const PAGE_WAIT_MS = 50
const OUT_MS = 400
const LONG_MS = 600_000

let version = 'v1'
/** What the next asks do instead of answering: each is taken once. */
let failures: Array<() => Error> = []
const caller = vi.fn(async (_host: string, body: { member: string }) => {
  if (body.member === 'cancelRead') return { k: 'cancelled' }
  const fail = failures.shift()
  if (fail) throw fail()
  return { k: 'full', version, chars: 1, wire: { k: 'v', value: `from-host ${version}` } }
})
const answered = () => caller.mock.calls.filter(([, b]) => b.member !== 'cancelRead').length
const read = (member: HostHistoryRead = 'readSessionHistoryTail', arg = 0) =>
  viaJudgingHost(SID, HOST, member, [arg], async () => 'here')
const lost = () => markLinkFailure(new Error('the link closed'), 'lost')
const back = (ms = OUT_MS) => setTimeout(() => noteHostReadsHistory(HOST, 'answers'), ms)

const JOBS = [
  ['a move', <T>(fn: () => Promise<T>) => withLinkWait(LONG_MS, fn)],
  ['a switch in place', <T>(fn: () => Promise<T>) => withReadWait(LONG_MS, fn)],
] as const

beforeEach(async () => {
  await _resetHostHistoryReadsForTesting()
  _resetJudgeOfForTesting()
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME as string, 'host-history-readers.json'), JSON.stringify({ hosts: [HOST] }) + '\n')
  noteHostJudged(SID, HOST)
  caller.mockClear()
  version = 'v1'
  failures = []
  _setStaleWaitForTesting(PAGE_WAIT_MS)
  __setLinkWaitPollForTesting(20)
  setHostHistoryCaller(caller)
  _setBootGraceForTesting(0)
  noteHostReadsHistory(HOST, 'answers')
})
afterEach(async () => {
  vi.useRealTimers()
  resetServerStopping()
  __setLinkWaitPollForTesting(null)
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting()
})

describe.each(JOBS)('the reads of %s while its host\'s server is replaced', (_name, job) => {
  it('every reader waits past a page\'s wait and is answered by the host', async () => {
    noteHostReadsHistory(HOST, 'down')
    const reads = job(() => Promise.all(READERS.map((m, i) => read(m, i))))
    back()
    expect(await reads).toEqual(READERS.map(() => 'from-host v1'))
  })

  it('every reader asks again when the link goes under its ask', async () => {
    for (const [i, m] of READERS.entries()) {
      failures = [() => { noteHostReadsHistory(HOST, 'down'); back(PAGE_WAIT_MS * 2); return lost() }]
      expect(await job(() => read(m, i)), m).toBe('from-host v1')
    }
  })

  it('asks again too when the host\'s report never said it was gone', async () => {
    failures = [lost, lost]
    expect(await job(() => read())).toBe('from-host v1')
    expect(answered()).toBe(3)
  })

  it('never takes an older kept copy in place of the newest turns', async () => {
    expect(await read()).toBe('from-host v1') // kept here now
    version = 'v2'
    noteHostReadsHistory(HOST, 'down')
    const got = job(() => read())
    back()
    expect(await got).toBe('from-host v2')
  })

  it('waits though a page\'s wait just gave up on the host', async () => {
    noteHostReadsHistory(HOST, 'down')
    await expect(read()).rejects.toThrow('does not answer reads now')
    const got = job(() => read(undefined, 1))
    back()
    expect(await got).toBe('from-host v1')
  })

  it('ends at once when this server stops', async () => {
    noteHostReadsHistory(HOST, 'down')
    const got = job(() => read())
    setTimeout(markServerStopping, 50)
    await expect(got).rejects.toMatchObject({ code: 'server_restarting' })
  })

  it('a host out long before the job began is not waited for', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    noteHostReadsHistory(HOST, 'down')
    vi.setSystemTime(Date.now() + BACK_SOON_MS + 1_000)
    // A read that waited would time this test out.
    await expect(job(() => read())).rejects.toThrow('does not answer reads now')
  })

  it('a read that is not asked again: a host that said nothing for the whole deadline', async () => {
    failures = [() => markLinkFailure(new Error('no answer'), 'no-answer')]
    await expect(job(() => read())).rejects.toThrow('did not answer the read')
    expect(answered()).toBe(1)
  })

  it('a step that leaves the job\'s wait reads as a page does', async () => {
    noteHostReadsHistory(HOST, 'down')
    await expect(job(() => noLinkWait(() => read()))).rejects.toThrow('does not answer reads now')
  })
})

describe('a job\'s wait for its reads', () => {
  it('is one bound for the whole job, however many reads it has, and then fails as before', async () => {
    noteHostReadsHistory(HOST, 'down')
    await withReadWait(200, async () => {
      await expect(Promise.all([read(undefined, 1), read(undefined, 2)])).rejects.toThrow('does not answer reads now')
      // The bound is used up: the next read is a page's.
      _setStaleWaitForTesting(0)
      await expect(read(undefined, 3)).rejects.toThrow('does not answer reads now')
    })
    expect(answered()).toBe(0)
  })

  it('a link that goes under every ask ends at the bound too', async () => {
    caller.mockImplementation(async (_h: string, b: { member: string }) => { if (b.member === 'cancelRead') return { k: 'cancelled' } as never; throw lost() })
    await expect(withReadWait(150, () => read())).rejects.toThrow('did not answer the read')
    expect(answered()).toBeGreaterThan(1)
  })

  it('a host back as an older service, which answers no reads, is read here', async () => {
    noteHostReadsHistory(HOST, 'down')
    const got = withReadWait(LONG_MS, () => read())
    setTimeout(() => noteHostReadsHistory(HOST, 'old'), 100)
    expect(await got).toBe('here')
  })
})
