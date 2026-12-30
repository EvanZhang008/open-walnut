/**
 * A host's Walnut server is said to be not running, stopped or not started only on the host's own
 * word: a check that got no answer in time, or a link that was down, says only that
 * (src/core/host-server/status-unanswered.ts). 2026-12-11 17:47:18Z: host_get for a dev host said
 * "Its Walnut server is not running (stopped on an error)." while that server ran the whole time;
 * this Mac had just woken and the link was in an outage, and the reader passed it on as "the server
 * did not start".
 *
 * Each producer of the host server view's `error` is driven with a link failure of every kind, and
 * every surface that reads the view (the fleet card behind host_get and host_list, its long-running
 * reasons, Walnut Health's item, the leader switch's setup page) is checked for those words. A
 * source ratchet makes a new producer of `phase: 'error'` in manager.ts say which it is.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { QUIET_SETUPS_PER_LINK, createHostServerManager, type HostServerSettings, type HostServerView, type ManagerDeps } from '../../src/core/host-server/manager.js'
import type { HostFile, HostFileSource } from '../../src/core/host-server/host-file.js'
import { hostServerUnanswered, STATUS_UNANSWERED_GRACE_MS, unansweredMessage, unansweredPhaseWords, withWakeWords } from '../../src/core/host-server/status-unanswered.js'
import { wokeLabelNow } from '../../src/core/host-server/woke-now.js'
import { noteHostSignal, resetHostSignalForTest, WAKE_GRACE_MS } from '../../src/providers/daemon-reconnect-cause.js'
import { hostServerHealthItem, hostServerHealthTitle } from '../../src/core/host-server/health-item.js'
import { buildFleetHost, withPlacement, SERVER_PHASE_WORDS, type FleetInputs } from '../../src/core/hosts/fleet-model.js'
import { placesFor } from '../../src/core/leader/switch/setup-plan.js'
import { fakeHost as makeFakeHost, type FakeHost } from '../helpers/host-server-fake-host.js'
import { RemoteCommandError, RemoteShellNoiseError } from '../../src/providers/remote-sh.js'
import { UploadTransferError } from '../../src/providers/ssh-upload-route.js'
import { __setTransferConnectionResolverForTesting, TransferServerStoppingError, writeFileInParts } from '../../src/core/transfer/daemon-transfer-client.js'
import { markServerStopping, resetServerStopping } from '../../src/core/server-stopping.js'
import { LINK_FAILURE_KINDS, markLinkFailure, markLinkSilent, type LinkFailureKind } from '../../src/providers/link-failure.js'

/** Words that say the server is not there: only the host's own word earns them. */
const SAYS_DOWN = /not running|did not start|stopped on an error|has stopped|is down\b|isn't running/i

const HOME = '/Users/me/.open-walnut'
const NOW = 1_800_000_000_000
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
    firstReportMs: 50,
    ...over,
  }
}

/** What the pool throws for each kind (daemon-connection.ts tags them where it raises them). */
function linkError(kind: LinkFailureKind, cmd: string): Error {
  const words = kind === 'no-answer' ? `daemon command timeout: ${cmd} (10000ms)`
    : kind === 'lost' ? 'DaemonConnection not connected to devbox: the link stopped answering'
      : 'the request did not reach the host devbox: the host devbox is not connected'
  return markLinkFailure(new Error(words), kind)
}

/** The fleet card for this view, as fleet.ts serverOf builds its input (host_get, host_list). */
function cardOf(v: HostServerView, status: FleetInputs['status'] = { connected: true, phase: 'connected', phaseLabel: 'Connected' }) {
  return withPlacement(buildFleetHost({
    host: 'devbox', label: 'Dev box', local: false, kind: 'host-network', status, rttMs: null, profile: null, vitals: null,
    spendUsd: null, spendFrom: null, daemon: null, now: NOW,
    server: {
      enabled: v.enabled, program: v.program ?? null, phase: v.phase, build: v.build ?? null, phone: null, message: v.message ?? null,
      ...(v.phase === 'error' && v.unanswered ? { unanswered: v.unanswered } : {}),
    },
  }))
}

/** Everything a person or an agent reads of the card's server. */
function cardWords(c: ReturnType<typeof cardOf>): string {
  return [c.server?.phaseLabel, c.server?.message, c.line, ...c.placement.longRunning.reasons].join('\n')
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsuw-'))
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

/** A host whose server runs and reports as the process the daemon runs. */
async function runningHost(over: Partial<ManagerDeps> = {}): Promise<{ h: FakeHost; m: ReturnType<typeof createHostServerManager> }> {
  const h = makeFakeHost({ followerPort: () => followerPort })
  h.reportPid = 4242
  h.statusExtra = { pid: 4242 }
  const m = createHostServerManager(deps(over))
  await m.connected(h)
  expect(m.view('devbox').phase).toBe('running')
  return { h, m }
}

describe('every producer of the view\'s error, given a link failure, says no answer, never stopped', () => {
  for (const kind of LINK_FAILURE_KINDS) {
    it(`a status read that failed with ${kind} (a Retry's look, no answer for the whole grace)`, async () => {
      const { h, m } = await runningHost()
      // Within the grace a running view outlasts a read with no answer (status-unanswered.ts): past it, the verdict.
      skew += STATUS_UNANSWERED_GRACE_MS + 1
      const send = h.send.bind(h)
      h.send = async (cmd, params, ms) => {
        // The retry's configure starts another process, which nothing from before speaks for.
        if (cmd === 'server.configure') { await send(cmd, params, ms); return { ok: true, status: { state: 'running', since: 0, restarts: 1, pid: 5151 } } }
        if (cmd === 'server.status') throw linkError(kind, cmd)
        return send(cmd, params, ms)
      }
      await m.retryExpose('devbox')
      const v = m.view('devbox')
      expect(v.phase).toBe('error')
      expect(v.unanswered).toBe(kind)
      expect(v.message).toBe(unansweredMessage(kind))
      expect(v.message).not.toMatch(SAYS_DOWN)
      const card = cardOf(v)
      expect(card.server?.phaseLabel).toBe(unansweredPhaseWords(kind))
      expect(cardWords(card)).not.toMatch(SAYS_DOWN)
      m.stop()
    })

    it(`a setup whose configure failed with ${kind} on a link still up: the view and the card; Walnut Health only for a host that did not answer`, async () => {
      const failed: Array<{ message: string; unanswered?: string }> = []
      const h = makeFakeHost({ followerPort: () => followerPort })
      const send = h.send.bind(h)
      h.send = async (cmd, params, ms) => {
        if (cmd === 'server.configure') throw linkError(kind, cmd)
        return send(cmd, params, ms)
      }
      const m = createHostServerManager(deps({ health: { failed: (_k, message, _r, unanswered) => { failed.push({ message, unanswered }) }, settled: () => {} } }))
      await m.connected(h)
      const v = m.view('devbox')
      expect(v.phase).toBe('error')
      expect(v.unanswered).toBe(kind)
      expect(v.message).not.toMatch(SAYS_DOWN)
      expect(cardWords(cardOf(v))).not.toMatch(SAYS_DOWN)
      if (kind === 'no-answer') {
        expect(failed).toHaveLength(1)
        expect(failed[0]!.unanswered).toBe(kind)
        expect(hostServerHealthItem('devbox', 'Dev box', failed[0]!.message, true, kind).title).not.toMatch(SAYS_DOWN)
      } else {
        // The link went: no verdict on the host, so nothing for Walnut Health and no retry ladder.
        expect(failed).toEqual([])
        expect(v.retryAt).toBeUndefined()
      }
      m.stop()
    })
  }

  // Ratchet: a setup's link failure reaches Walnut Health only when the host was heard and still did
  // not answer. A quiet link (not a byte from it all the while) is the link's own check and alarm to
  // judge (2026-12-16: on a phone hotspot every host's link stalled, and each stalled configure raised
  // a Health error on top). Walks every kind, so a new one must be placed here.
  for (const kind of LINK_FAILURE_KINDS) {
    for (const quiet of [false, true]) {
      const tells = kind === 'no-answer' && !quiet
      it(`a configure that failed with ${kind}${quiet ? ' on a link that heard nothing' : ''}: Walnut Health ${tells ? 'is told' : 'is not told'}; the view still says no answer`, async () => {
        const failed: string[] = []
        const h = makeFakeHost({ followerPort: () => followerPort })
        const send = h.send.bind(h)
        h.send = async (cmd, params, ms) => {
          if (cmd === 'server.configure') { const e = linkError(kind, cmd); throw quiet ? markLinkSilent(e) : e }
          return send(cmd, params, ms)
        }
        const m = createHostServerManager(deps({ health: { failed: (k) => { failed.push(k) }, settled: () => {} } }))
        await m.connected(h)
        const v = m.view('devbox')
        expect(v.phase).toBe('error')
        expect(v.unanswered).toBe(kind)
        expect(v.message).not.toMatch(SAYS_DOWN)
        expect(failed).toEqual(tells ? ['devbox'] : [])
        // A quiet link that stays up is tried again by itself: only the Health item is left out.
        if (kind === 'no-answer') expect(v.retryAt).toBeDefined()
        m.stop()
      })
    }
  }

  it('a new process whose status reads all went unanswered for two windows: the link\'s failure, not "stopped"', async () => {
    const failed: Array<string | undefined> = []
    const h = makeFakeHost({ followerPort: () => followerPort })
    const send = h.send.bind(h)
    let configured = false
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.configure') configured = true
      if (cmd === 'server.status' && configured) throw linkError('no-answer', cmd)
      return send(cmd, params, ms)
    }
    const m = createHostServerManager(deps({ health: { failed: (_k, _m, _r, unanswered) => { failed.push(unanswered) }, settled: () => {} } }))
    await m.connected(h)
    const v = m.view('devbox')
    expect(v.phase).toBe('error')
    expect(v.unanswered).toBe('no-answer')
    expect(cardWords(cardOf(v))).not.toMatch(SAYS_DOWN)
    expect(failed).toEqual(['no-answer'])
    m.stop()
  })

  it('the same wait on a link that heard nothing at all: the view says no answer, Walnut Health is not told', async () => {
    const failed: Array<string | undefined> = []
    const h = makeFakeHost({ followerPort: () => followerPort })
    const send = h.send.bind(h)
    let configured = false
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.configure') configured = true
      if (cmd === 'server.status' && configured) throw markLinkSilent(linkError('no-answer', cmd))
      return send(cmd, params, ms)
    }
    const m = createHostServerManager(deps({ health: { failed: (_k, _m, _r, unanswered) => { failed.push(unanswered) }, settled: () => {} } }))
    await m.connected(h)
    const v = m.view('devbox')
    expect(v.phase).toBe('error')
    expect(v.unanswered).toBe('no-answer')
    expect(failed).toEqual([])
    m.stop()
  })

  it(`past ${QUIET_SETUPS_PER_LINK} quiet setups on one connection that never drops, Walnut Health hears of the next (a host frozen under the link's own bound)`, async () => {
    const failed: string[] = []
    const h = makeFakeHost({ followerPort: () => followerPort })
    const send = h.send.bind(h)
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.configure') throw markLinkSilent(linkError('no-answer', cmd))
      return send(cmd, params, ms)
    }
    const m = createHostServerManager(deps({ health: { failed: (k) => { failed.push(k) }, settled: () => {} } }))
    await m.connected(h)
    // Each pass on the same connection (its epoch unchanged) meets the quiet link again.
    for (let i = 1; i < QUIET_SETUPS_PER_LINK; i++) await m.connected(h)
    expect(failed).toEqual([])
    await m.connected(h)
    expect(failed).toEqual(['devbox'])
    m.stop()
  })

  it('a link that drops during the setup leaves the view waiting for the host: no error, no Walnut Health item, nothing taken down', async () => {
    const failed: string[] = []
    const h = makeFakeHost({ followerPort: () => followerPort })
    const send = h.send.bind(h)
    h.send = async (cmd, params, ms) => {
      if (!h.connected) throw linkError('lost', cmd)
      const r = await send(cmd, params, ms)
      // The link goes as the new process is configured: the first-report wait has nothing to wait on.
      if (cmd === 'server.configure') { h.connected = false; m.disconnected('devbox') }
      return r
    }
    const m = createHostServerManager(deps({ health: { failed: (k) => { failed.push(k) }, settled: () => {} } }))
    await m.connected(h)
    const v = m.view('devbox')
    expect(v.phase).toBe('waiting-for-host')
    expect(v.unanswered).toBeUndefined()
    expect(failed).toEqual([])
    expect(h.calls.filter((c) => c === 'send server.configure')).toHaveLength(1)
    m.stop()
  })

  // A setup meets a host that went in more ways than a daemon command: the file it sends (over the
  // daemon link, or over SSH), a script over SSH, and its own waits. Each one untagged read as "the
  // Walnut server on this host did not start", on a host that had only gone, and Walnut Health kept it.
  const ssh = (code: number | null, timedOut = false) => new RemoteCommandError('Command failed: ssh devbox sh -s', { code, stdout: '', stderr: '', timedOut })
  const GONE_MID_SETUP: Record<string, () => Promise<never>> = {
    'the file over the daemon link': async () => { await writeFileInParts('devbox', '/x/a.gz', Buffer.from('a')); throw new Error('unreachable') },
    'the file over SSH': async () => { throw new UploadTransferError('upload failed: chunk 1/4 killed 6 times') },
    'a script ssh could not run': async () => { throw ssh(255) },
    'a script ssh got no answer to': async () => { throw ssh(null, true) },
    'a script a login proxy answered for': async () => { throw new RemoteShellNoiseError('devbox', 'sign in first') },
  }
  /** One setup whose upload ends in `step`, the link down by then unless `up`. */
  async function setupMeets(step: () => Promise<never>, up = false) {
    const failed: string[] = []
    const h = makeFakeHost({ followerPort: () => followerPort })
    h.uploadFile = async () => {
      if (!up) { h.connected = false; m.disconnected('devbox') }
      await step()
    }
    const m = createHostServerManager(deps({ health: { failed: (_k, message) => { failed.push(message) }, settled: () => {} } }))
    await m.connected(h)
    const v = m.view('devbox')
    m.stop()
    return { v, failed }
  }

  for (const [name, step] of Object.entries(GONE_MID_SETUP)) {
    it(`a host gone under ${name}: the view waits for the host, Walnut Health hears nothing`, async () => {
      __setTransferConnectionResolverForTesting(async () => [])
      try {
        const { v, failed } = await setupMeets(step)
        expect(failed).toEqual([])
        expect(v.phase).toBe('waiting-for-host')
        expect(v.retryAt).toBeUndefined()
      } finally { __setTransferConnectionResolverForTesting(null) }
    })
  }

  it('an SSH step that fails while the link is up is the setup\'s own failure: told, and tried again', async () => {
    const { v, failed } = await setupMeets(GONE_MID_SETUP['the file over SSH']!, true)
    expect(failed).toHaveLength(1)
    expect(v.phase).toBe('error')
    expect(v.retryAt).toBeDefined()
  })

  it('an SSH step that ran out on a link gone silent but not yet called down: retried, Walnut Health hears nothing', async () => {
    const failed: string[] = []
    const h = makeFakeHost({ followerPort: () => followerPort })
    const send = h.send.bind(h)
    h.send = async (cmd, params, ms) => {
      if (cmd === 'ping') throw markLinkSilent(linkError('no-answer', cmd))
      return send(cmd, params, ms)
    }
    h.uploadFile = async () => { throw ssh(null, true) }
    const m = createHostServerManager(deps({ health: { failed: (k) => { failed.push(k) }, settled: () => {} } }))
    await m.connected(h)
    expect(failed).toEqual([])
    expect(m.view('devbox')).toMatchObject({ phase: 'error', unanswered: 'no-answer' })
    expect(m.view('devbox').retryAt).toBeDefined()
    m.stop()
  })

  it('work of this computer that fails while the link is down is still told', async () => {
    const { failed } = await setupMeets(async () => { throw new Error('the walnut file does not match its checksum') })
    expect(failed).toHaveLength(1)
  })

  it('a host that stays away past the install\'s wait for its link: no Walnut Health item', async () => {
    const failed: string[] = []
    let gone = false
    // Each look at the clock is more than the wait for the link after the last one.
    const now = () => Date.now() + (gone ? skew += 61_000 : skew)
    const h = makeFakeHost({ followerPort: () => followerPort })
    const run = h.runRemoteScript.bind(h)
    h.runRemoteScript = async (script, ms) => {
      const out = await run(script, ms)
      if (out === 'launched') {
        h.connected = false
        m.disconnected('devbox')
        gone = true
      }
      return out
    }
    const m = createHostServerManager(deps({ now, health: { failed: (k) => { failed.push(k) }, settled: () => {} } }))
    await m.connected(h)
    expect(failed).toEqual([])
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    m.stop()
  })

  it('a setup this server\'s own stop cut short says nothing of the host', async () => {
    try {
      const { failed } = await setupMeets(async () => { markServerStopping(); throw new TransferServerStoppingError('devbox') })
      expect(failed).toEqual([])
    } finally { resetServerStopping() }
  })

  // Ratchet: an error the setup, its file copy or the host's connection raises because the host is gone
  // carries the link failure tag where it is made (around `new Error`, or in the class's own
  // constructor), so a new one cannot read as the host's server failing to start.
  const SAYS_GONE = /not connected|went away|link to the host dropped|not reachable|connection destroyed/
  function goneErrors(src: string): { tagged: number; bare: string[] } {
    let tagged = 0
    const bare: string[] = []
    for (const made of src.matchAll(/(markLinkFailure\(\s*)?(new Error|super)\(\s*(['"`])((?:\\.|(?!\3)[^\\])*)\3/g)) {
      if (!SAYS_GONE.test(made[4]!)) continue
      const own = made[2] === 'super' && src.slice(made.index, src.indexOf('\n}', made.index)).includes('markLinkFailure(this,')
      if (made[1] || own) tagged++
      else bare.push(made[4]!)
    }
    return { tagged, bare }
  }

  it('every "the host is gone" error of the host server, the transfer client and the connection is tagged', () => {
    const src = path.join(__dirname, '../../src')
    const files = [
      ...['core/host-server', 'core/transfer'].flatMap((d) => fs.readdirSync(path.join(src, d)).filter((n) => n.endsWith('.ts')).map((n) => `${d}/${n}`)),
      'providers/daemon-connection.ts',
    ]
    let tagged = 0
    const bare: string[] = []
    for (const f of files) {
      const r = goneErrors(fs.readFileSync(path.join(src, f), 'utf8'))
      tagged += r.tagged
      bare.push(...r.bare.map((b) => `${f}: ${b}`))
    }
    expect(tagged).toBeGreaterThan(5)
    expect(bare, 'wrap it in markLinkFailure(..., \'no-link\' or \'lost\') (providers/link-failure.ts)').toEqual([])
  })

  it('the ratchet sees a bare one, thrown or in a class of its own', () => {
    expect(goneErrors("throw new Error('the host went away')").bare).toHaveLength(1)
    expect(goneErrors("class A extends Error {\n  constructor() {\n    super(`not connected to x`)\n  }\n}\n").bare).toHaveLength(1)
    expect(goneErrors("class A extends Error {\n  constructor() {\n    super(`not connected to x`)\n    markLinkFailure(this, 'no-link')\n  }\n}\n").tagged).toBe(1)
  })

  it('a read the link\'s drop cut off leaves the drop\'s view as it is (the 17:47Z race: it set "error" after the drop)', async () => {
    const { h, m } = await runningHost({ pollMs: 20 })
    const send = h.send.bind(h)
    let cut: ((e: Error) => void) | null = null
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.status') return new Promise((_resolve, reject) => { cut = reject })
      return send(cmd, params, ms)
    }
    // The poll's read is in flight when the link drops.
    await vi.waitFor(() => { expect(cut).not.toBeNull() }, { timeout: 5_000, interval: 5 })
    h.connected = false
    m.disconnected('devbox')
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    cut!(linkError('lost', 'server.status'))
    // The read's rejection and what refreshStatus does with it are microtasks: all of them run first.
    await new Promise((r) => setImmediate(r))
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    expect(cardWords(cardOf(m.view('devbox'), { connected: false, phase: 'reconnecting', phaseLabel: 'Reconnecting to Dev box' }))).not.toMatch(SAYS_DOWN)
    m.stop()
  })

  it('the host\'s own word still says stopped, and a read with no answer after it never overwrites it', async () => {
    const { h, m } = await runningHost()
    const send = h.send.bind(h)
    let answers = true
    h.send = async (cmd, params, ms) => {
      if (cmd === 'server.status' && !answers) throw linkError('no-answer', cmd)
      if (cmd === 'server.status') return { ok: true, status: { state: 'retrying', since: 0, restarts: 2, lastError: 'exit 1' } }
      return send(cmd, params, ms)
    }
    await m.retryExpose('devbox')
    const said = m.view('devbox')
    expect(said.phase).toBe('error')
    expect(said.unanswered).toBeUndefined()
    expect(said.message).toMatch(/The server on the host stopped \(exit 1\)/)
    expect(cardOf(said).server?.phaseLabel).toBe(SERVER_PHASE_WORDS.error)
    answers = false
    skew += STATUS_UNANSWERED_GRACE_MS + 1
    await m.retryExpose('devbox')
    expect(m.view('devbox')).toMatchObject({ phase: 'error', message: said.message })
    expect(m.view('devbox').unanswered).toBeUndefined()
    m.stop()
  })
})

describe('the 2026-12-11 17:47:18Z card, as data', () => {
  // The link was in an outage just after this Mac woke; the server there (pid 28924) ran all along.
  const view: HostServerView = {
    hostKey: 'devbox', enabled: true, phase: 'error', since: NOW - 30_000, program: 'replica',
    unanswered: 'lost', message: unansweredMessage('lost'),
  }
  const status = { connected: false, phase: 'reconnecting', phaseLabel: 'Reconnecting to Dev box', error: 'Host network: Dev box is reachable, but its Walnut server did not answer in time' }

  it('host_get says the server is not reachable now, and that this does not mean it stopped', () => {
    const card = cardOf(view, status)
    expect(card.server?.phaseLabel).toBe('not reachable now')
    expect(card.line).toContain('Walnut server not reachable now')
    expect(card.placement.longRunning.reasons).toContain('Walnut cannot reach its Walnut server now; that does not mean it stopped.')
    expect(cardWords(card)).not.toMatch(SAYS_DOWN)
  })

  it('"just woke" is worked out when the view is read, so it never outlives the wake', () => {
    expect(withWakeWords(view, 'This Mac').message).toMatch(/^This Mac just woke, so its link may still be coming back\. The link to the host was down/)
    expect(withWakeWords(view, null).message).toBe(view.message)
    // Only a link failure's words get it: the host's own word is said as it is.
    const stopped = { ...view, unanswered: undefined, message: 'The server on the host stopped (exit 1).' }
    expect(withWakeWords(stopped, 'This Mac').message).toBe(stopped.message)
    resetHostSignalForTest()
    expect(wokeLabelNow(NOW)).toBeNull()
    noteHostSignal(NOW - 1_000, 'wake')
    expect(wokeLabelNow(NOW)).toMatch(/^This /)
    expect(wokeLabelNow(NOW + WAKE_GRACE_MS)).toBeNull()
    resetHostSignalForTest()
  })

  it('the leader switch\'s setup page does not call it not running', () => {
    const places = placesFor({ me: 'mac-1', companion: { why: 'not paired' }, hosts: [{ alias: 'devbox', label: 'Dev box', machine: 'm-dev', service: hostServerUnanswered(view) ? 'unanswered' : 'not-running', dialed: true }] })
    expect(places[0]!.why).not.toMatch(SAYS_DOWN)
    expect(places[0]!.why).toContain('has not answered')
  })

  it('a host Walnut still checks (it may have answered and need an update) is no "no answer"', () => {
    expect(hostServerUnanswered({ phase: 'checking' })).toBe(false)
    const places = placesFor({ me: 'mac-1', companion: { why: 'not paired' }, hosts: [{ alias: 'devbox', label: 'Dev box', machine: 'm-dev', service: 'checking', dialed: true }] })
    expect(places[0]!.why).toContain('still checking')
    expect(places[0]!.why).not.toMatch(/answered|not running/)
  })
})

describe('words for every phase', () => {
  it('no phase\'s long-running reason says not running unless Walnut knows it: a host not connected, checking or unanswered', () => {
    for (const phase of ['waiting-for-host', 'checking', 'starting', 'installing'] as const) {
      const card = cardOf({ hostKey: 'devbox', enabled: true, phase, since: NOW })
      expect(card.placement.longRunning.reasons.join(' '), phase).not.toMatch(SAYS_DOWN)
    }
    for (const kind of LINK_FAILURE_KINDS) {
      const card = cardOf({ hostKey: 'devbox', enabled: true, phase: 'error', since: NOW, unanswered: kind, message: unansweredMessage(kind, { during: 'setup', detail: 'x' }) })
      expect(cardWords(card), kind).not.toMatch(SAYS_DOWN)
    }
  })

  it('Walnut Health\'s title says did not start only for a failure that was not the link\'s', () => {
    expect(hostServerHealthTitle('Dev box')).toBe('Walnut\'s server on Dev box did not start')
    for (const kind of LINK_FAILURE_KINDS) expect(hostServerHealthTitle('Dev box', kind)).not.toMatch(SAYS_DOWN)
  })
})

describe('ratchet: every view the manager sets says whether its error was the link\'s', () => {
  // Every set() of a host server view in src/core/host-server/** is a site. A site whose phase can be
  // `error` (the literal, or a phase it does not spell out: a variable, a computed one, a whole view
  // passed on) carries `unanswered`, or is listed here with why and how many times it appears. A new
  // site, or another copy of a listed one, fails here until it says.
  const VERDICTS: Record<string, { n: number; why: string }> = {
    "set(hostKey, { phase: 'error', message })": { n: 1, why: 'UntilRetry: the same file would fail the same way (a refused build, no build for the system)' },
    "set(hostKey, { phase: 'error', message: raw })": { n: 1, why: 'the poll\'s own error that no link failure explains (linkFault said none)' },
    'set(host.hostKey, kept)': { n: 1, why: 'the view from before a drop, put back on reconnect: only an install, never an error' },
  }
  const ROOT = path.join(__dirname, '../../src/core/host-server')
  const files = fs.readdirSync(ROOT, { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).map((f) => path.join(ROOT, f))

  /** The text of each `set(<key>, ...)` call, to its closing parenthesis (strings and templates skipped). */
  function setCalls(src: string): string[] {
    const out: string[] = []
    for (const m of src.matchAll(/(?<![\w.])set\(\s*(?:hostKey|host\.hostKey)\s*,/g)) {
      let depth = 0
      let i = m.index!
      const stack: string[] = []
      for (; i < src.length; i++) {
        const c = src[i]!
        const top = stack.at(-1)
        if (top === "'" || top === '"') { if (c === '\\') i++; else if (c === top) stack.pop(); continue }
        if (top === '`') { if (c === '\\') i++; else if (c === '`') stack.pop(); else if (c === '$' && src[i + 1] === '{') { stack.push('${'); i++ } continue }
        if (c === "'" || c === '"' || c === '`') { stack.push(c); continue }
        if (c === '{') { stack.push('{'); continue }
        if (c === '}') { stack.pop(); continue }
        if (c === '(') depth++
        if (c === ')' && --depth === 0) break
      }
      out.push(src.slice(m.index!, i + 1).replace(/\s+/g, ' '))
    }
    return out
  }

  /** A site whose phase may be `error`: the literal, or one it does not spell out. */
  function mayBeError(call: string): boolean {
    const phases = [...call.matchAll(/\bphase(\s*:\s*('[a-z-]+'|[^,}]+)|\s*[,}])/g)]
    if (!phases.length) return !/\{/.test(call.slice(call.indexOf(',')))
    return phases.some((p) => !p[2] || p[2] === "'error'" || !p[2].startsWith("'"))
  }

  it('counts each site and finds every one that may set an error', () => {
    const seen = new Map<string, number>()
    let sites = 0
    for (const file of files) {
      for (const call of setCalls(fs.readFileSync(file, 'utf8'))) {
        sites++
        if (!mayBeError(call) || /\bunanswered\b/.test(call)) continue
        expect(VERDICTS[call], `${path.relative(ROOT, file)}: ${call}`).toBeDefined()
        seen.set(call, (seen.get(call) ?? 0) + 1)
      }
    }
    expect(sites).toBeGreaterThan(20)
    for (const [call, { n }] of Object.entries(VERDICTS)) expect(seen.get(call) ?? 0, call).toBe(n)
  })

  it('reads a phase it does not spell out, and one in a variable, as one that may be an error', () => {
    expect(mayBeError("set(hostKey, { phase: 'running', message })")).toBe(false)
    expect(mayBeError("set(hostKey, { phase: 'error', message })")).toBe(true)
    expect(mayBeError('set(hostKey, { phase, message })')).toBe(true)
    expect(mayBeError('set(hostKey, { phase: next, message })')).toBe(true)
    expect(mayBeError('set(hostKey, kept)')).toBe(true)
    expect(mayBeError('set(hostKey, { daemon: status })')).toBe(false)
  })

  it('the fleet card copies `unanswered` wherever it copies the phase', () => {
    const fleet = fs.readFileSync(path.join(__dirname, '../../src/core/hosts/fleet.ts'), 'utf8')
    const copies = [...fleet.matchAll(/phase: view\.phase,[\s\S]{0,400}?\n {2}\}/g)]
    expect(copies.length).toBeGreaterThan(0)
    for (const c of copies) expect(c[0]).toMatch(/unanswered/)
  })
})
