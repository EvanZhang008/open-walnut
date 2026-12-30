/**
 * A background job's reads of a session on a host whose Walnut server is being replaced wait for it
 * (src/core/sessions/host-history-reads.ts waitBackForJob, src/core/transfer/link-wait.ts ReadWait).
 *
 * 2026-12-30: the first reopen of a task after a deploy failed with "the host does not answer reads
 * now". The host's server was replaced under it: the ask in flight lost its link, and the next read
 * waited a page's 4 s; the host was back after 5.75 s.
 *
 * The link lost under an ask is a real one here: the request is cut by a server that took it, through the
 * leader's own requestOverStream and the door's socket, so the tag the job acts on is the one production gives.
 *
 * Pinned, for a move and a switch in place, and for EVERY reader of HOST_CALL_ALLOWLIST.history: a
 * host out for longer than a page waits is waited for; a link lost under the ask is asked again; an
 * older kept copy never stands in for the newest turns. A host that stays away costs a job one bound,
 * a host long gone costs a switch nothing, another host the task once ran on is read as a page reads it,
 * and a page's reads give up as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-job'))
/** The leader's side of the host's session channel (leader-side.ts whenLinked). */
const { whenLinked, linkedNow } = vi.hoisted(() => ({ linkedNow: { on: false }, whenLinked: vi.fn(async (_host: string, _ms: number) => true) }))
vi.mock('../../../src/core/session-channel/leader-boot.js', () => ({ activeLeaderSide: () => ({ whenLinked, linked: () => linkedNow.on }) }))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  _resetHostHistoryReadsForTesting, _setBootGraceForTesting, _setStaleWaitForTesting, BACK_SOON_MS, noteHostReadsHistory,
  jobWaitsForHost, setHostHistoryCaller, viaJudgingHost, type HostHistoryRead,
} from '../../../src/core/sessions/host-history-reads.js'
import { HOST_CALL_ALLOWLIST, HOST_HISTORY_WIRE } from '../../../src/core/session-channel/host-calls.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { __setLinkWaitPollForTesting, noLinkWait, withLinkWait, withReadWait } from '../../../src/core/transfer/link-wait.js'
import { markServerStopping, resetServerStopping } from '../../../src/core/server-stopping.js'
import { linkFailureKind, markLinkFailure } from '../../../src/providers/link-failure.js'
import { requestOverStream, type ChannelSocket } from '../../../src/core/session-channel/leader-links.js'
import { linkDoorSocket } from '../../../src/core/session-channel/host-door.js'
import { HOST_SESSIONS_PATH } from '../../../src/core/session-channel/host-api.js'

const HOST = 'devbox'
const SID = '60000000-0000-4000-8000-0000000000d1'
const OTHER_SID = '60000000-0000-4000-8000-0000000000d2'
const READERS = HOST_CALL_ALLOWLIST.history.filter((m) => !(HOST_HISTORY_WIRE as readonly string[]).includes(m)) as HostHistoryRead[]
/** A page's wait here; every outage below that a job must outlast is longer. */
const PAGE_WAIT_MS = 50
const OUT_MS = 400
const LONG_MS = 600_000

let version = 'v1'
/** What the next asks do instead of answering: each is taken once. */
let failures: Array<() => Error | Promise<Error>> = []
const caller = vi.fn(async (_host: string, body: { member: string }) => {
  if (body.member === 'cancelRead') return { k: 'cancelled' }
  const fail = failures.shift()
  if (fail) throw await fail()
  return { k: 'full', version, chars: 1, wire: { k: 'v', value: `from-host ${version}` } }
})
const answered = () => caller.mock.calls.filter(([, b]) => b.member !== 'cancelRead').length
const read = (member: HostHistoryRead = 'readSessionHistoryTail', arg = 0) =>
  viaJudgingHost(SID, HOST, member, [arg], async () => 'here')
const lost = () => markLinkFailure(new Error('the link closed'), 'lost')
/** What a leader's request gets from a host's server that took it and was then replaced. */
async function cutUnderAsk(target = 'history'): Promise<Error> {
  const server = http.createServer((req) => { req.resume(); req.on('end', () => req.socket.destroy()) })
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)))
  try {
    return await requestOverStream(async () => net.connect(port, '127.0.0.1'), HOST, `${HOST_SESSIONS_PATH}/call`, { sid: SID, target, member: 'readActiveContext', args: [] }, 10_000)
      .then(() => new Error('answered'), (e: Error) => e)
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
  }
}
const back = (ms = OUT_MS) => setTimeout(() => noteHostReadsHistory(HOST, 'answers'), ms)

const JOBS = [
  ['a move', <T>(fn: () => Promise<T>) => withLinkWait(LONG_MS, () => withReadWait(LONG_MS, HOST, fn))],
  ['a switch in place', <T>(fn: () => Promise<T>) => withReadWait(LONG_MS, HOST, fn)],
] as const

beforeEach(async () => {
  await _resetHostHistoryReadsForTesting()
  _resetJudgeOfForTesting()
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME as string, 'host-history-readers.json'), JSON.stringify({ hosts: [HOST] }) + '\n')
  noteHostJudged(SID, HOST)
  caller.mockClear()
  whenLinked.mockReset().mockResolvedValue(true)
  linkedNow.on = false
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
      failures = [async () => { const err = await cutUnderAsk(); noteHostReadsHistory(HOST, 'down'); back(PAGE_WAIT_MS * 2); return err }]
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

  it('fails rather than take an older kept copy when the host stays away', async () => {
    expect(await read()).toBe('from-host v1')
    vi.useFakeTimers({ toFake: ['Date'] })
    noteHostReadsHistory(HOST, 'down')
    vi.setSystemTime(Date.now() + BACK_SOON_MS + 1_000)
    await expect(job(() => read())).rejects.toThrow('does not answer reads now')
    expect(await read()).toBe('from-host v1') // a page still has it
  })

  it('a read of another host, down since before, is a page\'s: the job does not wait for it', async () => {
    noteHostJudged(OTHER_SID, 'oldbox')
    noteHostReadsHistory('oldbox', 'answers')
    noteHostReadsHistory('oldbox', 'down')
    // A read that waited as the job does would time this test out.
    await expect(job(() => viaJudgingHost(OTHER_SID, 'oldbox', 'readSessionHistoryTail', [0], async () => 'here'))).rejects.toThrow('does not answer reads now')
    noteHostReadsHistory(HOST, 'down')
    const got = job(() => read())
    back()
    expect(await got).toBe('from-host v1')
  })

  it('the step that stops the old session waits for the host\'s session channel too, which links after its first report', async () => {
    noteHostReadsHistory(HOST, 'down')
    let linked = false
    whenLinked.mockImplementation(async () => { await new Promise((r) => setTimeout(r, OUT_MS)); linked = true; return true })
    back()
    await job(() => jobWaitsForHost(HOST))
    expect(linked).toBe(true)
    expect(whenLinked).toHaveBeenCalledTimes(1)
  })

  it('that step waits for the channel when only the job\'s reads met the outage', async () => {
    noteHostReadsHistory(HOST, 'down')
    back()
    const waited = await job(async () => {
      await read()
      const first = await jobWaitsForHost(HOST)
      linkedNow.on = true
      return [first, await jobWaitsForHost(HOST)]
    })
    // True once: what was read before is read again then, and never for the same outage twice.
    expect(waited).toEqual([true, false])
    expect(whenLinked).toHaveBeenCalledTimes(1)
  })

  it('that step waits for nothing on a host that was never out, or outside a job', async () => {
    await job(() => jobWaitsForHost(HOST))
    await job(() => jobWaitsForHost(null))
    noteHostReadsHistory(HOST, 'down')
    await jobWaitsForHost(HOST)
    expect(whenLinked).not.toHaveBeenCalled()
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
    await withReadWait(200, HOST, async () => {
      await expect(Promise.all([read(undefined, 1), read(undefined, 2)])).rejects.toThrow('does not answer reads now')
      // The bound is used up: the next read is a page's.
      _setStaleWaitForTesting(0)
      await expect(read(undefined, 3)).rejects.toThrow('does not answer reads now')
    })
    expect(answered()).toBe(0)
  })

  it('a link that goes under every ask ends at the bound too', async () => {
    caller.mockImplementation(async (_h: string, b: { member: string }) => { if (b.member === 'cancelRead') return { k: 'cancelled' } as never; throw lost() })
    await expect(withReadWait(150, HOST, () => read())).rejects.toThrow('did not answer the read')
    expect(answered()).toBeGreaterThan(1)
  })

  it('a host back as an older service, which answers no reads, is read here', async () => {
    noteHostReadsHistory(HOST, 'down')
    const got = withReadWait(LONG_MS, HOST, () => read())
    setTimeout(() => noteHostReadsHistory(HOST, 'old'), 100)
    expect(await got).toBe('here')
  })

  it('ends with the job: what it left running reads as a page does', async () => {
    let later: Promise<unknown> | undefined
    let go = () => {}
    const gate = new Promise<void>((r) => { go = r })
    await withReadWait(LONG_MS, HOST, async () => { later = gate.then(() => read()) })
    noteHostReadsHistory(HOST, 'down')
    const failed = expect(later).rejects.toThrow('does not answer reads now')
    go()
    await failed
  })

  it('only a read cut under its ask says its link was lost; a write says nothing of itself', async () => {
    expect(linkFailureKind(await cutUnderAsk())).toBe('lost')
    expect(linkFailureKind(await cutUnderAsk('manager'))).toBeNull()
    // The same over a socket the host dialed in itself (host-door.ts).
    const ws = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1, send: () => {}, close: () => {}, terminate: () => {} })
    let sock: ChannelSocket | undefined
    linkDoorSocket(ws as never, { hostKey: HOST, name: 'host-m1' }, { log: () => {}, adopt: (_h: string, s: ChannelSocket) => { sock = s; return true } } as never)
    const asks = ['history', 'manager'].map((target) => sock!.call!('POST', `${HOST_SESSIONS_PATH}/call`, { sid: SID, target }, 10_000).then(() => 'answered', linkFailureKind))
    ws.emit('close')
    expect(await Promise.all(asks)).toEqual(['lost', null])
  })
})
