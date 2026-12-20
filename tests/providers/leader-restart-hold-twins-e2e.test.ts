/**
 * A session's call that needs the leader waits out the leader's restart, on a REAL standalone daemon
 * (daemon-standalone.ts under bun; leader-restart-hold.ts, 'leader-stop-notice-v1').
 *
 * 2026-11-30: at each deploy the Mac's server restarts for about 10 s, and a clouddev session's
 * host_exec, task_update or trigger_create made then came back `needs_leader` ("This needs your Mac,
 * which is not answering right now") marked final: 14 failed calls in 48 h. Now the stopping server
 * says so first (`leader.stopping`) and the daemon holds such a call for the next run:
 *
 *   1. the leader says it stops: a call made while its link is still open is not sent to it, and a
 *      call made after the link dropped is not answered here; both go to the next run once it binds,
 *      and that run's answer is the caller's
 *   2. a leader that drops WITHOUT saying it stops while it took calls (2026-12-06: at a deploy the
 *      server's links closed 1 to 10 ms after the stop's signal, so the notice reached a host only by
 *      luck, and three calls made in such restarts came back `needs_leader`): a call made within the
 *      grace of the drop is held and goes to the next run; when none comes back it ends as it does
 *      today once the grace ran out (not the window); with the grace off it is answered at once
 *   3. no leader comes back within the window: the call ends as it does today, after the window
 *   4. a host with no follower, and a client that names no wait (an older one): its "no server"
 *      (`hub_unreachable`, nothing sent) is held the same way after a notice, and is the answer at
 *      once without one
 *   5. the daemon itself restarts (its own update): a session's call made before the leader dials in
 *      again is held from the daemon's start and goes to the leader once it does (2026-12-02: 34 s of
 *      `needs_leader` after clouddev's daemon updated itself)
 *
 *   test as the Mac ==trusted WS==> daemon: hello {run}, start (a mock session), host.slice,
 *     leader.configure, server.configure; answers every gateway request with its run
 *   test as the host's Walnut server ==follower WS==> follower.hello {answersLocal}; answers what it
 *     is handed as the real one does with no leader: `needs_leader` marked final
 *
 * What's real: the daemon, its gateway socket, a mock session it runs. What's mocked: the Mac's
 * server (a WebSocket that says hello, pushes a copy and answers relays) and the host's own server.
 * MACHINE SAFETY: every dir is under a temp `base`; each daemon is stopped by the pid it wrote into its
 * own dir, the mock sessions by the pids they logged (cleanupFollowerTwins).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { WebSocket } from 'ws'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'
import { STOP_LINE, stopWhyOfSignal } from '../../src/providers/daemon-command-drain.js'
import { logLineLanded } from '../helpers/wall-clock-cures.js'
import {
  BUN, REPLICA_SPEC_ENV, cleanupFollowerTwins, cmd, connectWs, gatewayCall, linkFollower, nextFrameId, spawnFollowerTwin, startMockSession,
  waitFor, type Daemon,
} from '../helpers/follower-twin-rig.js'

const HOME = '/fixture/marina-home'
const WALNUT = 'wmarinahold01'
const SID = 'aaaaaaaa-9191-4191-8191-919191919191'
const TASK = 'mhold0-0001'
/** A call that needs the Mac: a host_exec on the Mac itself. */
const CALL = { name: 'host_exec', args: { host: '__local__', command: 'true' } }
/** The test daemon's shorter window (WALNUT_LEADER_RESTART_HOLD_MS). */
const SHORT_WINDOW_MS = 3_000

let base = ''
const started: number[] = []

/** One server run on the daemon, bound to HOME as a leader is; `asked` the ops relayed to it. */
interface Mac { ws: WebSocket; run: string; asked: string[]; close: () => Promise<void> }

async function macOn(d: Daemon, run: string, startSession = false): Promise<Mac> {
  const ws = await connectWs(d.port)
  const asked: string[] = []
  ws.on('message', (data) => {
    let m: Record<string, any>
    try { m = JSON.parse(String(data)) } catch { return }
    if (m.ev !== 'gateway-request') return
    asked.push(String(m.payload?.name ?? ''))
    ws.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, result: { run } }))
  })
  const beat = setInterval(() => { try { ws.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, 500)
  ws.once('close', () => clearInterval(beat))
  expect((await cmd(ws, { cmd: 'hello', run, binds: true })).ok).toBe(true)
  if (startSession) {
    const s = await startMockSession({ base, name: `${run}-s`, d, mac: ws, sid: SID, home: HOME, task: TASK })
    expect(s.ok, JSON.stringify(s)).toBe(true)
  }
  const slice = { v: 1, home: HOME, hash: `h-${run}`, asOf: Date.now(), host: 'h', sessions: [{ sid: SID, taskId: TASK, title: 'Work' }], tasks: [{ id: TASK, title: 'Work', phase: 'IN_PROGRESS' }], requests: [], boards: [], boardOf: {} }
  expect((await cmd(ws, { cmd: 'host.slice', slice })).ok).toBe(true)
  expect((await cmd(ws, { cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: false })).ok).toBe(true)
  const close = () => new Promise<void>((res) => {
    if (ws.readyState === WebSocket.CLOSED) return res()
    ws.once('close', () => res())
    ws.close()
  })
  return { ws, run, asked, close }
}

/**
 * The daemon with the Mac's first run on it (`run`, its session started) and this host's own Walnut
 * server linked as the follower, which refuses each call it is handed as the real one does while no
 * leader answers: `needs_leader`, final ("This needs your Mac").
 */
async function hostWithFollower(name: string, run: string, serverPort: number, env?: Record<string, string>): Promise<{ d: Daemon; mac: Mac; followerAsked: string[] }> {
  const d = await spawnFollowerTwin({ base, name, takeoverMs: 4_000, beatMs: 1_000, started, ...(env ? { env } : {}) })
  const mac = await macOn(d, run, true)
  const { follower, hello } = await linkFollower({ base, name, d, mac: mac.ws, home: HOME, walnutId: WALNUT, serverPort, env: { ...REPLICA_SPEC_ENV } })
  expect(hello.ok, JSON.stringify(hello)).toBe(true)
  const followerAsked: string[] = []
  follower.on('message', (data) => {
    let m: Record<string, any>
    try { m = JSON.parse(String(data)) } catch { return }
    if (m.ev !== 'gateway-request') return
    followerAsked.push(String(m.payload?.name ?? ''))
    follower.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, errorCode: 'needs_leader', error: 'Walnut API error (needs_leader): This needs your Mac, which is not answering right now.', detail: { final: true, retryAfterMs: 5_000 } }))
  })
  return { d, mac, followerAsked }
}

/** A session's call as the CLI makes it with a long wait (the rig's helper gives up at 60 s; a loaded host needs more). */
function longCall(d: Daemon, waitMs: number | null = 90_000): Promise<{ reply: GatewayResponse }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(d.sock)
    let buf = ''
    const t = setTimeout(() => { s.destroy(); reject(new Error('gateway call timeout')) }, (waitMs ?? 60_000) + 20_000)
    // `null`: a line with no `waitMs`, as an older client writes it.
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid: SID, ...(waitMs === null ? {} : { waitMs }), args: CALL }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1) { clearTimeout(t); s.destroy(); resolve({ reply: JSON.parse(buf.slice(0, nl)) }) }
    })
    s.on('error', (e) => { clearTimeout(t); reject(e) })
  })
}

/** True once a log line of the daemon in `d.dir` carries `text`. */
function logHas(d: Daemon, text: string): boolean {
  return fs.readdirSync(d.dir)
    .filter((f) => /^daemon-.*\.log$/.test(f) && !f.startsWith('daemon-exit-'))
    .some((f) => { try { return fs.readFileSync(path.join(d.dir, f), 'utf8').includes(text) } catch { return false } })
}
const countIn = (d: Daemon, text: string): number => fs.readdirSync(d.dir)
  .filter((f) => /^daemon-.*\.log$/.test(f) && !f.startsWith('daemon-exit-'))
  .reduce((n, f) => { try { return n + fs.readFileSync(path.join(d.dir, f), 'utf8').split(text).length - 1 } catch { return n } }, 0)

const HELD = 'the leader is restarting; the call waits for its next run'
const DROPPED = 'link dropped with no notice while it took calls'
/** The test daemon's own grace after a drop with no notice (WALNUT_LEADER_DROP_GRACE_MS). */
const SHORT_GRACE_MS = 10_000

/** The daemon's log lines that carry `text`, parsed. */
function logLines(d: Daemon, text: string): Array<Record<string, any>> {
  return fs.readdirSync(d.dir)
    .filter((f) => /^daemon-.*\.log$/.test(f) && !f.startsWith('daemon-exit-'))
    .flatMap((f) => { try { return fs.readFileSync(path.join(d.dir, f), 'utf8').split('\n') } catch { return [] } })
    .filter((l) => l.includes(text))
    .flatMap((l) => { try { return [JSON.parse(l) as Record<string, any>] } catch { return [] } })
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.platform() === 'win32' ? os.tmpdir() : '/tmp', 'lrh-'))
})

afterAll(async () => {
  await cleanupFollowerTwins(base, started)
}, 60_000)

describe.skipIf(!BUN)('a call that needs the leader across its restart, standalone daemon (bun)', () => {
  let d: Daemon
  let first: Mac
  let followerAsked: string[] = []

  beforeAll(async () => {
    // A long grace: the next run of test 2 binds well inside it on a loaded host (the default is 30 s).
    ({ d, mac: first, followerAsked } = await hostWithFollower('hold', 'run-a', 41_251, { WALNUT_LEADER_DROP_GRACE_MS: '80000' }))
  }, 120_000)

  it('1: the leader says it stops: calls made before and after its drop go to its next run', async () => {
    expect(await cmd(first.ws, { cmd: 'leader.stopping' })).toMatchObject({ ok: true, held: true })
    // Its link still open: a new call is not sent to the stopping run (the daemon logged it, nothing relayed).
    const seen = countIn(d, CALL.name)
    const before = longCall(d)
    await waitFor(() => countIn(d, CALL.name) > seen, 30_000, 'the first call seen')
    await first.close()
    // The link gone: this host's follower may answer, refuses it ("needs your Mac"), and the daemon holds it.
    await waitFor(() => countIn(d, HELD) >= 1 && followerAsked.length >= 1, 30_000, 'the first call held after the follower refused it')
    // No leader connected now: a call made in the restart's gap is refused and held the same way.
    const after = longCall(d)
    await waitFor(() => countIn(d, HELD) >= 2 && followerAsked.length >= 2, 30_000, 'the second call held after the follower refused it')
    const next = await macOn(d, 'run-b')
    try {
      const [a, b] = await Promise.all([before, after])
      expect(a.reply, JSON.stringify(a.reply)).toEqual({ ok: true, result: { run: 'run-b' } })
      expect(b.reply, JSON.stringify(b.reply)).toEqual({ ok: true, result: { run: 'run-b' } })
      expect(first.asked).toEqual([])
      expect(next.asked).toEqual([CALL.name, CALL.name])
      // The line reaches the log a moment after the two replies (logLineLanded says why).
      await logLineLanded(() => logHas(d, 'gateway: the leader is back; the held call goes to it'))
      expect(logHas(d, 'gateway: the leader is back; the held call goes to it')).toBe(true)
    } finally {
      await next.close()
    }
  }, 180_000)

  it('2: a leader that drops without saying it stops while it took calls: a call made in the gap goes to its next run', async () => {
    const mac = await macOn(d, 'run-c')
    const held = countIn(d, HELD)
    const asked = followerAsked.length
    // Test 1's last run closed with no notice too: this drop's own line is one more.
    const dropped = countIn(d, DROPPED)
    await mac.close()
    await waitFor(() => countIn(d, DROPPED) > dropped, 30_000, 'the drop with no notice marked')
    // No leader connected, and none said it stops: the follower refuses it ("needs your Mac"), and the daemon holds it.
    const call = longCall(d)
    await waitFor(() => countIn(d, HELD) > held && followerAsked.length > asked, 30_000, 'the call held after the follower refused it')
    const next = await macOn(d, 'run-d')
    try {
      const { reply } = await call
      expect(reply, JSON.stringify(reply)).toEqual({ ok: true, result: { run: 'run-d' } })
      expect(mac.asked).toEqual([])
      expect(next.asked).toEqual([CALL.name])
    } finally {
      await next.close()
    }
  }, 180_000)
})

describe.skipIf(!BUN)('no leader comes back within the grace of a drop with no notice, standalone daemon (bun)', () => {
  it('2b: the held call ends with today\'s answer once the grace ran out, not the window', async () => {
    // The window stays the default (90 s): only the grace is short.
    const { d, mac, followerAsked } = await hostWithFollower('grace', 'run-g', 41_253, { WALNUT_LEADER_DROP_GRACE_MS: String(SHORT_GRACE_MS) })
    await mac.close()
    await waitFor(() => logHas(d, DROPPED), 30_000, 'the drop with no notice marked')
    const call = gatewayCall(d, SID, CALL.name, CALL.args, 40_000)
    // Held first (a call that came after the grace would be answered at once and never log this).
    await waitFor(() => logHas(d, HELD) && followerAsked.length >= 1, 30_000, 'the call held after the follower refused it')
    const { reply } = await call
    expect(reply.ok, JSON.stringify(reply)).toBe(false)
    if (!reply.ok) expect(reply.error.code).toBe('needs_leader')
    // The daemon's log is written behind its answers: the line may land after the reply.
    await waitFor(() => logHas(d, 'gateway: the leader did not come back in time; the held call goes as before'), 30_000, 'the line that the hold ran out')
    // Held for what the grace had left, never for the window or the call's own time.
    const holds = logLines(d, HELD)
    expect(holds).toHaveLength(1)
    expect(holds[0]!.holdMs).toBeGreaterThan(0)
    expect(holds[0]!.holdMs).toBeLessThanOrEqual(SHORT_GRACE_MS) // wall-clock-ok: the hold the daemon planned and logged (until - now), not a span this test measured
    expect(logLines(d, DROPPED)[0]!.graceMs).toBe(SHORT_GRACE_MS)
    // Asked once when it came, and once more as today's way when the hold ran out.
    expect(followerAsked).toEqual([CALL.name, CALL.name])
    expect(mac.asked).toEqual([])
  }, 120_000)

  it('2c: with the grace off the follower\'s refusal is the answer at once, as before', async () => {
    const { d, mac, followerAsked } = await hostWithFollower('nograce', 'run-n', 41_254, { WALNUT_LEADER_DROP_GRACE_MS: '0' })
    await mac.close()
    const { reply } = await longCall(d)
    expect(reply.ok, JSON.stringify(reply)).toBe(false)
    if (!reply.ok) expect(reply.error.code).toBe('needs_leader')
    // Not held: a held call logs HELD as it starts waiting, and a marked drop logs DROPPED.
    expect(followerAsked).toEqual([CALL.name])
    expect(logHas(d, HELD)).toBe(false)
    expect(logHas(d, DROPPED)).toBe(false)
    expect(mac.asked).toEqual([])
  }, 120_000)
})

describe.skipIf(!BUN)('no leader comes back within the window, standalone daemon (bun)', () => {
  it('3: the held call ends with today\'s answer once the window ran out', async () => {
    const { d, mac, followerAsked } = await hostWithFollower('short', 'run-x', 41_252, { WALNUT_LEADER_RESTART_HOLD_MS: String(SHORT_WINDOW_MS) })
    expect(await cmd(mac.ws, { cmd: 'leader.stopping' })).toMatchObject({ ok: true, held: true, windowMs: SHORT_WINDOW_MS })
    const saidAt = Date.now()
    await mac.close()
    const { reply } = await gatewayCall(d, SID, CALL.name, CALL.args, 40_000)
    expect(reply.ok, JSON.stringify(reply)).toBe(false)
    if (!reply.ok) expect(reply.error.code).toBe('needs_leader')
    // Held from the drop until the window ran out, then answered as before.
    expect(Date.now() - saidAt).toBeGreaterThanOrEqual(SHORT_WINDOW_MS - 500)
    // The daemon's log is written behind its answers: the line that names why the hold ended may
    // land after the reply. It must come; a hang fails on the test's own timeout.
    await waitFor(() => logHas(d, 'gateway: the leader did not come back in time; the held call goes as before'), Infinity, 'the line that the hold ran out')
    expect(logHas(d, HELD)).toBe(true)
    // Asked once when it came, and once more as today's way when the hold ran out.
    expect(followerAsked).toEqual([CALL.name, CALL.name])
    expect(mac.asked).toEqual([])
  }, 120_000)
})

describe.skipIf(!BUN)('a host with no follower, an older client\'s call, standalone daemon (bun)', () => {
  let d: Daemon
  beforeAll(async () => {
    // An older client's call has the hub timeout: long enough that a loaded host's next run binds within it.
    // The grace after a drop with no notice is off here (tests 2, 2b and 2c are its own): 4a is the answer with none.
    d = await spawnFollowerTwin({ base, name: 'alone', takeoverMs: 4_000, beatMs: 1_000, started, env: { WALNUT_GATEWAY_TIMEOUT_MS: '60000', WALNUT_LEADER_DROP_GRACE_MS: '0' } })
  }, 90_000)

  it('4a: without a notice, and with no grace, its "no server" is the answer at once, as before', async () => {
    const mac = await macOn(d, 'run-p', true)
    await mac.close()
    const { reply } = await longCall(d, null)
    expect(reply.ok, JSON.stringify(reply)).toBe(false)
    if (!reply.ok) expect(reply.error.code).toBe('hub_unreachable')
    // Not held: a held call logs HELD as it starts waiting.
    expect(logHas(d, HELD)).toBe(false)
  }, 60_000)

  it('4b: after the notice it is held and answered by the next run', async () => {
    const first = await macOn(d, 'run-q')
    expect(await cmd(first.ws, { cmd: 'leader.stopping' })).toMatchObject({ ok: true, held: true })
    await first.close()
    const call = longCall(d, null)
    await waitFor(() => countIn(d, HELD) >= 1, 30_000, 'the call held')
    const next = await macOn(d, 'run-r')
    try {
      const { reply } = await call
      expect(reply, JSON.stringify(reply)).toEqual({ ok: true, result: { run: 'run-r' } })
      expect(first.asked).toEqual([])
      expect(next.asked).toEqual([CALL.name])
    } finally {
      await next.close()
    }
  }, 90_000)
})

describe.skipIf(!BUN)('the daemon restarts itself, standalone daemon (bun)', () => {
  it('5: a call made before the leader dials in again waits for it; a later drop without notice is answered at once', async () => {
    const name = 'boot'
    // Its sessions outlive it, as a host's daemon's do across its update.
    // The grace after a drop with no notice is off (tests 2, 2b and 2c are its own), so the last drop below is answered at once.
    const env = { WALNUT_GATEWAY_TIMEOUT_MS: '60000', WALNUT_DAEMON_KEEP_SESSIONS: '1', WALNUT_DAEMON_SHUTDOWN_DRAIN_MS: '2000', WALNUT_LEADER_DROP_GRACE_MS: '0' }
    const first = await spawnFollowerTwin({ base, name, takeoverMs: 4_000, beatMs: 1_000, started, env })
    const mac = await macOn(first, 'run-s', true)
    // The daemon stops with the leader linked (its own pid, from its own dir), and starts again on the same dir.
    process.kill(first.pid, 'SIGTERM')
    await waitFor(() => { try { process.kill(first.pid, 0); return false } catch { return true } }, 30_000, 'the first daemon gone')
    await mac.close()
    expect(fs.existsSync(path.join(first.dir, 'leader-links.json'))).toBe(true)
    // The rig waits for these files to appear: a stale pair would read as the new daemon. Not what a host does.
    for (const f of ['daemon.port', 'daemon.pid']) fs.rmSync(path.join(first.dir, f), { force: true })
    const d = await spawnFollowerTwin({ base, name, takeoverMs: 4_000, beatMs: 1_000, started, env })
    expect(d.pid).not.toBe(first.pid)
    await waitFor(() => logHas(d, 'this daemon restarted while a leader was linked'), 30_000, 'the leaders of the last daemon marked')
    const call = longCall(d, null)
    await waitFor(() => countIn(d, HELD) >= 1, 30_000, 'the call held for the leader')
    const next = await macOn(d, 'run-t')
    try {
      const { reply } = await call
      expect(reply, JSON.stringify(reply)).toEqual({ ok: true, result: { run: 'run-t' } })
      expect(next.asked).toEqual([CALL.name])
    } finally {
      await next.close()
    }
    // The leader took calls since the start: with no grace, its drop without a notice is answered at once, as before.
    const held = countIn(d, HELD)
    const { reply } = await longCall(d, null)
    expect(reply.ok, JSON.stringify(reply)).toBe(false)
    if (!reply.ok) expect(reply.error.code).toBe('hub_unreachable')
    // Not held: a held call logs HELD as it starts waiting.
    expect(countIn(d, HELD)).toBe(held)
    // The file is read once: a start after this one holds nothing for it.
    expect(fs.existsSync(path.join(d.dir, 'leader-links.json'))).toBe(false)
    // A stop with no leader linked leaves no file (and removes an old one).
    fs.writeFileSync(path.join(d.dir, 'leader-links.json'), JSON.stringify({ v: 1, at: Date.now(), walnuts: ['/stale'] }))
    process.kill(d.pid, 'SIGTERM')
    await waitFor(() => { try { process.kill(d.pid, 0); return false } catch { return true } }, 30_000, 'the second daemon gone')
    expect(fs.existsSync(path.join(d.dir, 'leader-links.json'))).toBe(false)
  }, 180_000)

  // 2026-12-20: a host's server replaced by an update closed its own leader link as it stopped and
  // logged it as a drop with no notice; twelve a day were read as an outage (daemon-stop-why.test.ts).
  it('6: a server that stops with the leader linked says why it stops, and logs no drop of its own making', async () => {
    // The grace is on, so a drop with no notice would be marked and logged (tests 2 and 2b).
    const env = { WALNUT_GATEWAY_TIMEOUT_MS: '60000', WALNUT_DAEMON_KEEP_SESSIONS: '1', WALNUT_DAEMON_SHUTDOWN_DRAIN_MS: '2000', WALNUT_LEADER_DROP_GRACE_MS: '80000' }
    const d = await spawnFollowerTwin({ base, name: 'stops', takeoverMs: 4_000, beatMs: 1_000, started, env })
    const mac = await macOn(d, 'run-u', true)
    // The leader takes a call, as it had on the host: only a leader that took calls is marked at a drop.
    const { reply } = await longCall(d, null)
    expect(reply, JSON.stringify(reply)).toEqual({ ok: true, result: { run: 'run-u' } })
    process.kill(d.pid, 'SIGTERM')
    await waitFor(() => { try { process.kill(d.pid, 0); return false } catch { return true } }, 30_000, 'the server gone')
    await mac.close()
    // One reason, said at one moment. The exit's synchronous flush may land the batch in flight a second
    // time (log-appender-core.ts flushSync), so rows are told apart by their time.
    const said = logLines(d, STOP_LINE)
    expect([...new Set(said.map((row) => `${row.ts} ${row.why}`))]).toHaveLength(1)
    expect(said[0]!.why).toBe(stopWhyOfSignal('SIGTERM'))
    expect(countIn(d, DROPPED)).toBe(0)
  }, 120_000)
})
