/**
 * A remote host's read copy (`host.slice`) is paced by its size
 * (src/providers/host-slice-pace.ts, wired in DaemonConnection.pushHostSlice).
 *
 * 2026-10-29: the copy for a busy host is about 1.5 MB and was re-pushed whole
 * after every 3 s debounce of task churn. Through an SSH path behind a WebSocket
 * relay, an upload burst gets the whole connection dropped, and the copy rides
 * the ControlMaster every session link to that host shares: 330 of 492 drops in
 * three days had a copy in flight. Pinned here: after a large copy the next
 * changed one waits (at most a minute), a small one keeps the debounce's pace,
 * a copy naming a new session goes at once, the first copy of a link goes at
 * once, and this machine's own copy never waits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

const slices = vi.hoisted(() => ({ next: null as null | (() => Record<string, unknown>) }))
vi.mock('../../src/core/host-slice.js', () => ({
  ensureHostSliceSync: () => {},
  hostSliceJson: (slice: unknown) => JSON.stringify(slice),
  buildHostSlice: async () => slices.next!(),
  // The push round's build: every one here is a copy the test made (a changed one or not).
  buildChangedHostSlice: async () => slices.next!(),
}))
// These tests pace one link's copies; which aliases share its daemon is not read from disk here.
vi.mock('../../src/core/hosts/same-daemon-record.js', () => ({
  recordedSameDaemon: async () => [], rememberSameDaemon: async () => {}, forgetSameDaemon: async () => {},
  targetIdentityOf: async () => null, configuredIdentityOf: async () => null,
}))
vi.mock('../../src/core/offline-handover.js', () => ({ runOfflineHandover: async () => {} }))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { HOST_SLICE_MAX_GAP_MS, changeRoundWaitMs, hostSliceWaitMs } from '../../src/providers/host-slice-pace.js'
import { readFileSync } from 'node:fs'

let version = 0
/** A copy of about `bytes` naming `sids`; every call is a changed copy (new hash). */
function copyOf(bytes: number, sids: string[] = ['sid-a']): Record<string, unknown> {
  version++
  return {
    v: 1, home: '/home', host: 'devbox',
    sessions: sids.map((sid) => ({ sid })),
    tasks: [{ id: 't', description: 'x'.repeat(bytes) }],
    requests: [], boards: [], boardOf: {},
    hash: `h${version}`, asOf: version,
  }
}

function connected(host: string): { conn: DaemonConnection; send: ReturnType<typeof vi.fn> } {
  const conn = new DaemonConnection(host, { hostname: host })
  const c = conn as unknown as Record<string, unknown>
  c._capabilities = ['offline-host-v1']
  c._connected = true
  const send = vi.fn(async () => ({ ok: true, changed: true }))
  ;(conn as unknown as { send: unknown }).send = send
  return { conn, send }
}

/** Let the push's async chain run without moving the clock. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await vi.advanceTimersByTimeAsync(0)
}

const slicePushes = (send: ReturnType<typeof vi.fn>) => send.mock.calls.filter((c) => c[0] === 'host.slice').length

describe('host copy pacing', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('after a 1.5 MB copy, the next changed copy waits instead of going 3 s later', async () => {
    const { conn, send } = connected('devbox')
    slices.next = () => copyOf(1_500_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(1)

    // The debounce fires again 3 s later with a changed copy: it is held.
    await vi.advanceTimersByTimeAsync(3_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(1)
    // More churn meanwhile neither sends nor stacks timers.
    await vi.advanceTimersByTimeAsync(10_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(1)

    // It goes once the gap (capped at 3 minutes) has passed, by itself.
    await vi.advanceTimersByTimeAsync(HOST_SLICE_MAX_GAP_MS - 13_000 + 50)
    await settle()
    expect(slicePushes(send)).toBe(2)
  })

  it('a small copy keeps the debounce pace', async () => {
    const { conn, send } = connected('devbox')
    slices.next = () => copyOf(15_000)
    conn.pushHostSlice()
    await settle()
    await vi.advanceTimersByTimeAsync(3_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(2)
  })

  it('a copy naming a session the last one did not goes at once', async () => {
    const { conn, send } = connected('devbox')
    slices.next = () => copyOf(1_500_000, ['sid-a'])
    conn.pushHostSlice()
    await settle()
    slices.next = () => copyOf(1_500_000, ['sid-a', 'sid-new'])
    await vi.advanceTimersByTimeAsync(1_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(2)
    expect(conn.hostSliceNames('sid-new')).toBe(true)
  })

  describe('a session a switch or a move replaces', () => {
    it('leaves its host\'s copy at once, and the caller waits until the host holds that copy', async () => {
      const { conn, send } = connected('devbox')
      slices.next = () => copyOf(1_500_000, ['sid-a', 'sid-old'])
      conn.pushHostSlice()
      await settle()
      await vi.advanceTimersByTimeAsync(1_000)
      let answer!: (r: unknown) => void
      send.mockImplementationOnce(() => new Promise((r) => { answer = r }))
      slices.next = () => copyOf(1_500_000, ['sid-a'])
      let told: boolean | null = null
      void conn.hostCopyWithout('sid-old', 5_000).then((r) => { told = r })
      await settle()
      expect(slicePushes(send)).toBe(2)
      expect(told).toBeNull()
      answer({ ok: true, changed: true })
      await settle()
      expect(told).toBe(true)
      expect(conn.hostSliceNames('sid-old')).toBe(false)
    })

    it('a host that takes the word alone is told at once, on a link a second old too, and the next copy goes whatever the last one was', async () => {
      const { conn, send } = connected('devbox')
      ;(conn as unknown as { _capabilities: string[] })._capabilities.push('session-left-v1')
      const whole = { ...copyOf(1_500_000, ['sid-a', 'sid-old']), hash: 'same' }
      slices.next = () => whole
      conn.pushHostSlice()
      await settle()
      expect(await conn.hostCopyWithout('sid-old', 5_000)).toBe(true)
      expect(send.mock.calls.at(-1)!.slice(0, 2)).toEqual(['session.left', { home: expect.any(String), sid: 'sid-old', at: expect.any(Number) }])
      expect(conn.hostSliceNames('sid-old')).toBe(false)
      expect(slicePushes(send)).toBe(1)
      // The move failed: the very copy sent before is sent again, for the host changed the one it held.
      conn.markHostSliceUrgent()
      conn.pushHostSlice()
      await settle()
      expect(slicePushes(send)).toBe(2)
      // No answer: the host may have taken the word, so that copy goes once more.
      send.mockResolvedValueOnce({ ok: false, error: 'not now' })
      await expect(conn.hostCopyWithout('sid-old', 5_000)).rejects.toThrow('not now')
      conn.markHostSliceUrgent()
      conn.pushHostSlice()
      await settle()
      expect(slicePushes(send)).toBe(3)
    })

    it('a host with no copy to note it on gets the copy without the session, and the caller waits for that one', async () => {
      const { conn, send } = connected('devbox')
      ;(conn as unknown as { _capabilities: string[] })._capabilities.push('session-left-v1')
      slices.next = () => copyOf(1_500_000, ['sid-a', 'sid-old'])
      conn.pushHostSlice()
      await settle()
      slices.next = () => copyOf(1_500_000, ['sid-a'])
      send.mockResolvedValueOnce({ ok: true, applied: false })
      expect(await conn.hostCopyWithout('sid-old', 5_000)).toBe(true)
      expect(slicePushes(send)).toBe(2)
      expect(conn.hostSliceNames('sid-old')).toBe(false)
    })

    it('a round that read the stores before is followed by one that has it', async () => {
      const { conn, send } = connected('devbox')
      slices.next = () => copyOf(1_500_000, ['sid-a', 'sid-old'])
      let answer!: (r: unknown) => void
      send.mockImplementationOnce(() => new Promise((r) => { answer = r }))
      conn.pushHostSlice()
      await settle()
      slices.next = () => copyOf(1_500_000, ['sid-a'])
      const told = conn.hostCopyWithout('sid-old', 5_000)
      answer({ ok: true, changed: true })
      await settle()
      expect(await told).toBe(true)
      expect(slicePushes(send)).toBe(2)
    })

    it('the caller goes on once the host holds the copy, while another round is still under way', async () => {
      const { conn, send } = connected('devbox')
      slices.next = () => copyOf(15_000, ['sid-a', 'sid-old'])
      conn.pushHostSlice()
      await settle()
      const answers: Array<(r: unknown) => void> = []
      send.mockImplementation(() => new Promise((r) => { answers.push(r) }))
      slices.next = () => copyOf(15_000, ['sid-a'])
      let told: boolean | null = null
      void conn.hostCopyWithout('sid-old', 5_000).then((r) => { told = r })
      await settle()
      // The board changes meanwhile: a next round is due, with a session no copy named yet, and the host is slow to take it.
      slices.next = () => copyOf(15_000, ['sid-a', 'sid-b'])
      conn.pushHostSlice()
      answers[0]({ ok: true, changed: true })
      await settle()
      expect(answers).toHaveLength(2)
      expect(told).toBe(true)
    })

    it('an urgent push asked while an older copy is on its way still goes past the pace, once', async () => {
      const { conn, send } = connected('devbox')
      slices.next = () => copyOf(1_500_000)
      let answer!: (r: unknown) => void
      send.mockImplementationOnce(() => new Promise((r) => { answer = r }))
      conn.pushHostSlice()
      await settle()
      conn.markHostSliceUrgent()
      conn.pushHostSlice()
      answer({ ok: true, changed: true })
      await settle()
      expect(slicePushes(send)).toBe(2)
      conn.pushHostSlice()
      await settle()
      expect(slicePushes(send)).toBe(2)
    })

    it('a host that does not answer holds the caller no longer than asked, and gets the copy with the next round', async () => {
      const { conn, send } = connected('devbox')
      slices.next = () => copyOf(1_500_000, ['sid-a', 'sid-old'])
      conn.pushHostSlice()
      await settle()
      slices.next = () => copyOf(1_500_000, ['sid-a'])
      let fail!: (e: Error) => void
      send.mockImplementationOnce(() => new Promise((_r, no) => { fail = no }))
      let told: boolean | null = null
      void conn.hostCopyWithout('sid-old', 5_000).then((r) => { told = r })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(told).toBe(false)
      fail(new Error('no answer'))
      await settle()
      conn.pushHostSlice()
      await settle()
      expect(conn.hostSliceNames('sid-old')).toBe(false)
    })
  })

  it("this machine's own copy never waits", async () => {
    const { conn, send } = connected('__local__')
    slices.next = () => copyOf(1_500_000)
    conn.pushHostSlice()
    await settle()
    await vi.advanceTimersByTimeAsync(3_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(2)
  })

  describe('a fresh link names the copy before sending it (host-slice-probe-v1)', () => {
    const fullPushes = (send: ReturnType<typeof vi.fn>) =>
      send.mock.calls.filter((c) => c[0] === 'host.slice' && (c[1] as Record<string, unknown>).slice !== undefined).length
    const probes = (send: ReturnType<typeof vi.fn>) =>
      send.mock.calls.filter((c) => c[0] === 'host.slice' && (c[1] as Record<string, unknown>).slice === undefined)

    function probing(have: boolean) {
      const { conn, send } = connected('devbox')
      ;(conn as unknown as { _capabilities: string[] })._capabilities = ['offline-host-v1', 'host-slice-probe-v1']
      send.mockImplementation(async (_cmd: string, params: Record<string, unknown>) =>
        params.slice === undefined ? { ok: true, have, ...(have ? { changed: false, pendingHandover: false } : {}) } : { ok: true, changed: true })
      return { conn, send }
    }

    it('a daemon that still holds it gets no copy, and the next change is paced behind it', async () => {
      const { conn, send } = probing(true)
      const first = copyOf(1_500_000)
      slices.next = () => first
      conn.pushHostSlice()
      await settle()
      expect(probes(send)).toHaveLength(1)
      expect(probes(send)[0][1]).toEqual({ home: '/home', hash: first.hash, asOf: first.asOf })
      expect(fullPushes(send)).toBe(0)
      expect(conn.hostSliceNames('sid-a')).toBe(true)
      // The same copy again: nothing at all goes.
      conn.pushHostSlice()
      await settle()
      expect(send.mock.calls.filter((c) => c[0] === 'host.slice')).toHaveLength(1)
      // A changed copy right after waits behind the one the daemon holds.
      slices.next = () => copyOf(1_500_000)
      await vi.advanceTimersByTimeAsync(3_000)
      conn.pushHostSlice()
      await settle()
      expect(fullPushes(send)).toBe(0)
      await vi.advanceTimersByTimeAsync(HOST_SLICE_MAX_GAP_MS)
      await settle()
      expect(fullPushes(send)).toBe(1)
      expect(probes(send)).toHaveLength(1)
    })

    it('a daemon that does not hold it gets the whole copy at once', async () => {
      const { conn, send } = probing(false)
      slices.next = () => copyOf(1_500_000)
      conn.pushHostSlice()
      await settle()
      expect(probes(send)).toHaveLength(1)
      expect(fullPushes(send)).toBe(1)
    })

    it('a daemon without the capability is never probed', async () => {
      const { conn, send } = connected('devbox')
      slices.next = () => copyOf(1_500_000)
      conn.pushHostSlice()
      await settle()
      expect(probes(send)).toHaveLength(0)
      expect(fullPushes(send)).toBe(1)
    })
  })

  // 2026-11-14 12:08Z: under an expired SSH certificate the bulk channel's own connection would
  // not open, and six whole copies (4.8 MB in 12 minutes) went bound on the session link until the
  // relay ended it; no new login worked, so the host stayed unreachable.
  it("while the bulk channel's own connection is wanted and down, the whole copy waits, and goes once it opens", async () => {
    const { conn, send } = connected('devbox')
    const c = conn as unknown as Record<string, unknown>
    c.bulkOwnWanted = true
    c.bulkOwnLink = false
    c.bulkOwnRefusal = 'Permission denied (publickey)'
    slices.next = () => copyOf(1_500_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(0)
    // Later changes meanwhile send nothing either.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    conn.pushHostSlice()
    await settle()
    expect(slicePushes(send)).toBe(0)
    // The own connection opens: the held copy goes by itself.
    c.bulkOwnWanted = false
    c.bulkOwnLink = true
    ;(conn as unknown as { pushHeldCopies(): void }).pushHeldCopies()
    await settle()
    expect(slicePushes(send)).toBe(1)
  })

  it('the wait: none for a first copy, in proportion to size, capped at 3 minutes', () => {
    expect(hostSliceWaitMs({ lastSentAt: 0, lastBytes: 2_000_000, now: 10, namesNewSession: false })).toBe(0)
    expect(hostSliceWaitMs({ lastSentAt: 1_000, lastBytes: 240_000, now: 4_000, namesNewSession: false })).toBe(37_000)
    expect(hostSliceWaitMs({ lastSentAt: 1_000, lastBytes: 15_000, now: 4_000, namesNewSession: false })).toBe(0)
    expect(hostSliceWaitMs({ lastSentAt: 1_000, lastBytes: 9_000_000, now: 1_000, namesNewSession: false })).toBe(HOST_SLICE_MAX_GAP_MS)
    expect(hostSliceWaitMs({ lastSentAt: 1_000, lastBytes: 9_000_000, now: 1_000, namesNewSession: true })).toBe(0)
  })

  // 2026-12-03, the Mac: every 3 s round of task churn built every connected host's copy (eight
  // links) and the pace then held all but this machine's: builds thrown away, a 0.5 to 0.9 MB text
  // each, in every memory burst's CPU profile. Churn now builds a remote copy only when it could go.
  describe('task churn builds a remote copy only when it could go (pushHostSliceOnChange)', () => {
    function counting(bytes: number) {
      let builds = 0
      slices.next = () => { builds++; return copyOf(bytes) }
      return { builds: () => builds }
    }

    it('a large copy: churn inside the pace builds nothing, and the pace timer builds the latest once', async () => {
      const { conn, send } = connected('devbox')
      const n = counting(1_500_000)
      conn.pushHostSlice()
      await settle()
      expect(n.builds()).toBe(1)
      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(3_000)
        conn.pushHostSliceOnChange()
        await settle()
      }
      expect(n.builds()).toBe(1)
      expect(slicePushes(send)).toBe(1)
      await vi.advanceTimersByTimeAsync(HOST_SLICE_MAX_GAP_MS)
      await settle()
      expect(n.builds()).toBe(2)
      expect(slicePushes(send)).toBe(2)
    })

    // The class: a churn round never holds a copy longer than its size pace (a fixed 30 s gap held
    // a small copy's Board change from its host: tests/e2e/copyless-away-cut-e2e.test.ts went red).
    it('a small copy keeps the debounce pace on churn: each round builds and sends it', async () => {
      const { conn, send } = connected('devbox')
      const n = counting(15_000)
      conn.pushHostSlice()
      await settle()
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(3_000)
        conn.pushHostSliceOnChange()
        await settle()
      }
      expect(n.builds()).toBe(5)
      expect(slicePushes(send)).toBe(5)
    })

    it('a large copy that came out unchanged paces the next build from that build', async () => {
      const { conn, send } = connected('devbox')
      const same = copyOf(1_500_000)
      let builds = 0
      slices.next = () => { builds++; return same }
      conn.pushHostSlice()
      await settle()
      // Past the pace: the round builds, finds the copy unchanged, sends nothing.
      await vi.advanceTimersByTimeAsync(HOST_SLICE_MAX_GAP_MS + 1_000)
      conn.pushHostSliceOnChange()
      await settle()
      expect(builds).toBe(2)
      expect(slicePushes(send)).toBe(1)
      // Churn right after builds nothing until the pace from that build has passed.
      await vi.advanceTimersByTimeAsync(3_000)
      conn.pushHostSliceOnChange()
      await settle()
      expect(builds).toBe(2)
      await vi.advanceTimersByTimeAsync(HOST_SLICE_MAX_GAP_MS)
      await settle()
      expect(builds).toBe(3)
    })

    it("this machine's own copy is built on every round", async () => {
      const { conn } = connected('__local__')
      const n = counting(1_500_000)
      conn.pushHostSlice()
      await settle()
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(3_000)
        conn.pushHostSliceOnChange()
        await settle()
      }
      expect(n.builds()).toBe(4)
    })

    it('a link with no copy yet, or a journal to drain, builds at once', async () => {
      const { conn } = connected('devbox')
      const n = counting(1_500_000)
      conn.pushHostSliceOnChange()
      await settle()
      expect(n.builds()).toBe(1)
      ;(conn as unknown as { drainJournalSoon(): void }).drainJournalSoon()
      await settle()
      expect(n.builds()).toBe(2)
    })

    it('the wait before a churn build', () => {
      const base = { local: false, holdsCopy: true, roundDue: false, lastSentAt: 1_000, lastBytes: 15_000, lastBuiltAt: 1_000, now: 4_000 }
      // 15 KB at 6 KB/s: 2.5 s, already past.
      expect(changeRoundWaitMs(base)).toBe(0)
      expect(changeRoundWaitMs({ ...base, lastBytes: 240_000 })).toBe(37_000)
      expect(changeRoundWaitMs({ ...base, lastBytes: 9_000_000 })).toBe(HOST_SLICE_MAX_GAP_MS - 3_000)
      // An unchanged build later than the last send paces from itself.
      expect(changeRoundWaitMs({ ...base, lastBytes: 240_000, lastBuiltAt: 3_000 })).toBe(39_000)
      expect(changeRoundWaitMs({ ...base, local: true })).toBe(0)
      expect(changeRoundWaitMs({ ...base, holdsCopy: false })).toBe(0)
      expect(changeRoundWaitMs({ ...base, roundDue: true })).toBe(0)
    })

    // The class: every churn caller goes through the paced entry, never the build-now one.
    it('the churn round asks each link through pushHostSliceOnChange', () => {
      const src = readFileSync(new URL('../../src/providers/daemon-connection.ts', import.meta.url), 'utf8')
      const start = src.indexOf('export function pushHostSliceOnChangeToAllHosts')
      const body = src.slice(start, src.indexOf('\n}', start))
      expect(body).toContain('conn.pushHostSliceOnChange()')
      expect(body).not.toContain('conn.pushHostSlice()')
      // And the debounce of task churn calls that round, never the push-now one.
      const sync = readFileSync(new URL('../../src/core/host-slice-sync.ts', import.meta.url), 'utf8')
      expect(sync).toContain('pushHostSliceOnChangeToAllHosts()')
      expect(sync).not.toMatch(/pushHostSliceToAllHosts\(\)/)
    })
  })

})
