/**
 * A status read of a running host server that gets no answer on a slow link is no verdict: the view
 * keeps saying running (src/core/host-server/status-unanswered.ts). 2026-12-09: after a wake onto a
 * slow network the link to a dev host was up and its server ran, but its status reads queued behind
 * other bytes; the reconcile's first-report wait read that as "the server on the host did not answer
 * within a minute", set the view to error, and every history read of its sessions answered from the
 * cache for minutes (leader-boot.ts reads the view's phase as "answers reads").
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createHostServerManager, type HostServerSettings, type ManagerDeps } from '../../src/core/host-server/manager.js'
import type { HostFile, HostFileSource } from '../../src/core/host-server/host-file.js'
import { configureKeepsProcess, keepsRunningUnanswered, STATUS_UNANSWERED_GRACE_MS } from '../../src/core/host-server/status-unanswered.js'
import { fakeHost as makeFakeHost, type FakeHost } from '../helpers/host-server-fake-host.js'
import { markLinkFailure } from '../../src/providers/link-failure.js'

/** What DaemonConnection throws when a command's deadline passes with no answer on a link still up. */
const noAnswer = () => markLinkFailure(new Error('daemon command timeout: server.status (10000ms)'), 'no-answer')

const HOME = '/Users/me/.open-walnut'
let dir = ''
let follower: http.Server
let followerPort = 0
let settings: HostServerSettings
/** How far this test moved the manager's clock ahead of the real one. */
let skew = 0

function files(): HostFileSource {
  return {
    buildId: async () => ({ id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234' }),
    file: async (target) => ({ id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234', target, gz: Buffer.alloc(1024), sha256: 'c'.repeat(64), gzSha256: 'd'.repeat(64) }) satisfies HostFile,
  }
}

function deps(over: Partial<ManagerDeps> = {}): ManagerDeps {
  return {
    settingsOf: async () => settings,
    label: async () => 'Dev box',
    walnutId: async () => 'wmac01',
    home: HOME,
    holdTunnelPort: async () => 5555,
    releaseTunnelPort: async () => {},
    hostFile: files(),
    stateFile: path.join(dir, 'host-servers.json'),
    now: () => Date.now() + skew,
    installPollMs: 1,
    pollMs: 60_000,
    servingSince: 0,
    ...over,
  }
}

/** A host whose server runs and reports as the process the daemon runs (pid 4242). */
async function runningHost(over: Partial<ManagerDeps> = {}): Promise<{ h: FakeHost; m: ReturnType<typeof createHostServerManager> }> {
  const h = makeFakeHost({ followerPort: () => followerPort })
  h.reportPid = 4242
  h.statusExtra = { pid: 4242 }
  const m = createHostServerManager(deps({ firstReportMs: 50, ...over }))
  await m.connected(h)
  expect(m.view('devbox').phase).toBe('running')
  return { h, m }
}

/** From now on the daemon's status reads get no answer (they run past their window on a thin link). */
function statusUnanswered(h: FakeHost): () => void {
  const send = h.send.bind(h)
  h.send = async (cmd, params, ms) => {
    if (cmd === 'server.status') { h.calls.push('send server.status'); throw noAnswer() }
    return send(cmd, params, ms)
  }
  return () => { h.send = send }
}

/** Until the manager's own poll has asked the daemon two status reads that got no answer: each
 *  poll is a timer of its own, so the first one's handling has run once the second one asks. */
async function untilPolledUnanswered(h: FakeHost): Promise<void> {
  const before = h.calls.filter((c) => c === 'send server.status').length
  await vi.waitFor(() => { expect(h.calls.filter((c) => c === 'send server.status').length).toBeGreaterThan(before + 1) }, { timeout: 5_000, interval: 10 })
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsu-'))
  settings = { enabled: true, expose: { enabled: false, provider: null, options: {} } }
  skew = 0
  follower = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true,"need":[]}') })
  await new Promise<void>((r) => follower.listen(0, '127.0.0.1', () => r()))
  followerPort = (follower.address() as net.AddressInfo).port
})

afterEach(() => {
  follower.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('host server view: a status read with no answer on a connected link', () => {
  it('keeps a running server running (a poll\'s read)', async () => {
    const { h, m } = await runningHost({ pollMs: 20 })
    statusUnanswered(h)
    skew += 30_000
    await untilPolledUnanswered(h)
    expect(m.view('devbox').phase).toBe('running')
    expect(m.view('devbox').server).toBeTruthy()
    m.stop()
  })

  it('a reconcile on a slow link (its first-report wait gets no answer) leaves the running server running, not "did not answer within a minute"', async () => {
    const { h, m } = await runningHost()
    // The link drops (the Mac sleeps) and comes back: the reconnect's first look answers, and every
    // status read after it queues past its window (a thin link busy with the reconnect's catch-up).
    h.connected = false
    m.disconnected('devbox')
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    h.connected = true
    const send = h.send.bind(h)
    let asks = 0
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.status' && asks++ > 0) { h.calls.push('send server.status'); throw noAnswer() }
      return send(cmd, params, ms)
    }
    skew += 5_000
    await m.connected(h)
    expect(h.calls).toContain('send server.configure')
    expect(m.view('devbox').phase).toBe('running')
    expect(m.view('devbox').message ?? '').not.toMatch(/did not answer within a minute/)
    m.stop()
  })

  it('a refusal made here before anything was sent is a verdict as before, not "no answer"', async () => {
    const { h, m } = await runningHost()
    const send = h.send.bind(h)
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.status') throw markLinkFailure(new Error('DaemonConnection not connected to devbox: its sessions are moving'), 'no-link')
      return send(cmd, params, ms)
    }
    await m.retryExpose('devbox')
    expect(m.view('devbox').phase).toBe('error')
    m.stop()
  })

  it('takes the verdict once no read was answered for the whole grace', async () => {
    const { h, m } = await runningHost({ pollMs: 20 })
    statusUnanswered(h)
    skew += STATUS_UNANSWERED_GRACE_MS + 1
    await untilPolledUnanswered(h)
    await vi.waitFor(() => { expect(m.view('devbox').phase).toBe('error') }, { timeout: 5_000, interval: 10 })
    m.stop()
  })

  it('a tunnel retry\'s configure is an answer only when its reply names the process that reported', async () => {
    // The same process, running: the daemon answered now, whatever the status read after it does.
    const same = await runningHost()
    statusUnanswered(same.h)
    skew += STATUS_UNANSWERED_GRACE_MS + 1
    await same.m.retryExpose('devbox')
    expect(same.m.view('devbox').phase).toBe('running')
    same.m.stop()
    // Another process (the retry restarted it): nothing from before speaks for it.
    skew = 0
    const other = await runningHost()
    const send = other.h.send.bind(other.h)
    other.h.send = async (cmd, params, ms) => {
      if (cmd === 'server.configure') { await send(cmd, params, ms); return { ok: true, status: { state: 'running', since: 0, restarts: 1, pid: 5151 } } }
      if (cmd === 'server.status') throw noAnswer()
      return send(cmd, params, ms)
    }
    await other.m.retryExpose('devbox')
    expect(other.m.view('devbox').phase).not.toBe('running')
    other.m.stop()
  })

  it('a configure that started another process is never judged by answers from before it: no build is recorded working unheard', async () => {
    const { h, m } = await runningHost()
    // The next configure's spawn fails at once (its reply names no pid), and nothing is heard after it.
    const send = h.send.bind(h)
    let asks = 0
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.configure') { await send(cmd, params, ms); return { ok: true, status: { state: 'retrying', since: 0, restarts: 1 } } }
      if (cmd === 'server.status' && asks++ > 0) throw noAnswer()
      return send(cmd, params, ms)
    }
    h.connected = false
    m.disconnected('devbox')
    h.connected = true
    h.calls.length = 0
    await m.connected(h)
    expect(h.calls).toContain('send server.configure')
    expect(m.view('devbox').phase).not.toBe('running')
    expect(h.calls).not.toContain('prune')
    m.stop()
  })

  it('a new process whose first status reads get no answer on a slow link is waited for one more window, not refused', async () => {
    const { h, m } = await runningHost()
    const send = h.send.bind(h)
    let asks = 0
    let answerFrom = Infinity
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.configure') {
        const r = await send(cmd, params, ms)
        // Answers again once its first-report window (50 ms) has passed.
        answerFrom = Date.now() + 80
        return { ...r, status: { ...(r.status as object), pid: 5151 } }
      }
      if (cmd === 'server.status' && asks++ > 0) {
        if (Date.now() < answerFrom) throw noAnswer()
        h.reportPid = 5151
        h.statusExtra = { pid: 5151 }
      }
      return send(cmd, params, ms)
    }
    h.connected = false
    m.disconnected('devbox')
    h.connected = true
    await m.connected(h)
    expect(m.view('devbox').phase).toBe('running')
    expect(m.view('devbox').message ?? '').not.toMatch(/did not answer within a minute/)
    m.stop()
  })

  it('an answer always counts: a server its daemon says stopped reads so at once', async () => {
    const { h, m } = await runningHost()
    h.reports = false
    await m.retryExpose('devbox')
    expect(m.view('devbox').phase).not.toBe('running')
    m.stop()
  })
})

describe('keepsRunningUnanswered', () => {
  const view = { phase: 'running', server: { pid: 7 }, daemon: { pid: 7, state: 'running' }, daemonEpoch: 3 }
  const now = 1_000_000
  const at = { connected: true, connectionEpoch: 3, answeredAt: now - 1_000, now }

  it('keeps a running view whose last answer is recent on the same link', () => {
    expect(keepsRunningUnanswered(view, at)).toBe(true)
  })

  it('never keeps a view not running, without a report, off its link, past the grace, after a reconnect, or for another process', () => {
    expect(keepsRunningUnanswered({ ...view, phase: 'starting' }, at)).toBe(false)
    expect(keepsRunningUnanswered({ ...view, server: null }, at)).toBe(false)
    expect(keepsRunningUnanswered(view, { ...at, connected: false })).toBe(false)
    expect(keepsRunningUnanswered(view, { ...at, answeredAt: undefined })).toBe(false)
    expect(keepsRunningUnanswered(view, { ...at, answeredAt: now - STATUS_UNANSWERED_GRACE_MS })).toBe(false)
    expect(keepsRunningUnanswered(view, { ...at, connectionEpoch: 4 })).toBe(false)
    expect(keepsRunningUnanswered({ ...view, daemon: { pid: 8, state: 'running' } }, at)).toBe(false)
    expect(keepsRunningUnanswered({ ...view, daemon: { state: 'running' } }, at)).toBe(false)
    expect(keepsRunningUnanswered({ ...view, server: {} }, at)).toBe(false)
    expect(keepsRunningUnanswered({ ...view, daemon: { pid: 7, state: 'retrying' } }, at)).toBe(false)
  })

  it('a configure reply counts as an answer only for the very process that reported, running', () => {
    expect(configureKeepsProcess(view, { pid: 7, state: 'running' })).toBe(true)
    expect(configureKeepsProcess(view, { pid: 8, state: 'running' })).toBe(false)
    expect(configureKeepsProcess(view, { state: 'retrying' })).toBe(false)
    expect(configureKeepsProcess({ ...view, phase: 'starting' }, { pid: 7, state: 'running' })).toBe(false)
  })
})
