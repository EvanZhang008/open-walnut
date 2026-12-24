/**
 * The Mac's host-server manager (src/core/host-server/manager.ts) against a fake
 * host: what it asks the host's daemon, what it runs over SSH, what it sends on
 * a stream to the host server, and what it tells the person. The scripts
 * themselves run for real in host-server-install.test.ts and
 * host-server-target.test.ts, the real install and start of the compiled file in
 * host-server-file-e2e.test.ts; a whole host server in tests/e2e/host-server-e2e.test.ts.
 */
import type { SendLeave } from '../../src/core/replication/send-withdrawn.js'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createHostServerManager, type HostServerSettings, type ManagerDeps } from '../../src/core/host-server/manager.js'
import { NoHostFile, type HostFile, type HostFileSource } from '../../src/core/host-server/host-file.js'
import { registerExposeProvider, _resetExposeProvidersForTesting } from '../../src/core/expose/registry.js'
import { fakeHost as makeFakeHost, type FakeHost } from '../helpers/host-server-fake-host.js'
import { registerPluginKeepsTasks, resetPluginTaskVisibilityForTesting } from '../../src/core/plugins/plugin-task-visibility.js'

const HOME = '/Users/me/.open-walnut'

/**
 * Reads of the real config (config-manager.ts getConfig) while this file runs. A pass under this
 * file's fakes reads none: the manager reads it only where its deps inject nothing (copyless.ts
 * copylessWanted), and its first read in a run loads the config module and its imports inside the
 * pass, so a first test's one-second wait timed that load too (765 to 1,043 ms of it at a load of
 * about 110 on 48 cores, 2026-12-14).
 */
const configReads = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../src/core/config-manager.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/config-manager.js')>()
  return { ...real, getConfig: (...args: Parameters<typeof real.getConfig>) => { configReads.n += 1; return real.getConfig(...args) } }
})

/** The host server's end of a stream: what the Mac posts to it. */
let follower: http.Server
let followerPort = 0
let posted: Array<{ url: string; body: string }> = []

const fakeHost = (): FakeHost => makeFakeHost({ followerPort: () => followerPort })

let dir = ''
let settings: HostServerSettings
let tunnelPort = 5555
let released: string[] = []
let held: string[] = []
let targets: Array<{ id: string; post?: (body: Record<string, unknown>, opts?: SendLeave) => Promise<Response>; copies?: () => Promise<Record<string, boolean> | undefined> }> = []
/** Each `ready` the copy target heard: `<host>` or `<host> restarted`. */
let readies: string[] = []

/** This Mac's build as the walnut file: what it was asked for, and what it said while getting it. */
let fileAsks: string[] = []
function fakeFiles(over: Partial<HostFileSource> = {}): HostFileSource {
  return {
    buildId: async () => ({ id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234' }),
    file: async (target, say) => {
      fileAsks.push(target)
      say?.(`Building Walnut 0.6.7-abc1234 for ${target} on this computer (about a minute, once per build).`)
      return { id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234', target, gz: Buffer.alloc(3 * 2 ** 20), sha256: 'c'.repeat(64), gzSha256: 'd'.repeat(64) } satisfies HostFile
    },
    ...over,
  }
}

function deps(over: Partial<ManagerDeps> = {}): ManagerDeps {
  return {
    settingsOf: async () => settings,
    label: async () => 'Dev box',
    walnutId: async () => 'wmac01',
    home: HOME,
    holdTunnelPort: async (holder) => { held.push(holder); return tunnelPort },
    releaseTunnelPort: async (holder) => { released.push(holder) },
    hostFile: fakeFiles(),
    stateFile: path.join(dir, 'host-servers.json'),
    now: Date.now,
    registerTarget: (hostKey, post, copies) => {
      targets.push({ id: `+${hostKey}`, post, copies })
      return { unregister: () => targets.push({ id: `-${hostKey}` }), ready: (restarted) => readies.push(restarted ? `${hostKey} restarted` : hostKey) }
    },
    installPollMs: 1,
    pollMs: 60_000,
    // This build has served for long: a newer build is never held back (update-hold.ts) unless a test says so.
    servingSince: 0,
    // The experiment service_without_copy as it ships (off), not read from the real config (configReads).
    copylessWanted: async () => false,
    ...over,
  }
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsm-'))
  settings = { enabled: true, expose: { enabled: false, provider: null, options: {} } }
  fileAsks = []
  tunnelPort = 5555
  released = []
  held = []
  targets = []
  readies = []
  posted = []
  _resetExposeProvidersForTesting()
  follower = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      posted.push({ url: req.url!, body })
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, need: [] }))
    })
  })
  await new Promise<void>((r) => follower.listen(0, '127.0.0.1', () => r()))
  followerPort = (follower.address() as net.AddressInfo).port
})

afterEach(() => {
  follower.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const ids = () => targets.map((t) => t.id)

describe('host server manager: a link that drops while the build goes over', () => {
  it('reads the upload, not "not connected", and is back to the upload\'s progress at once on reconnect', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    let release!: () => void
    host.gate = new Promise<void>((r) => { release = r })
    const run = m.connected(host)
    await vi.waitFor(() => expect(m.view('devbox').message).toMatch(/Sending Walnut .*\(50%, 3 MB\)/))
    // The daemon link drops; the upload goes on over its own connections.
    host.connected = false
    m.disconnected('devbox')
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    expect(m.view('devbox').message).toMatch(/link to the host dropped for a moment.*Sending Walnut .*50%/)
    expect(m.view('devbox').message).not.toMatch(/not connected/)
    // Back within seconds: the view says the upload again, before the running reconcile ends.
    host.connected = true
    void m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'installing' })
    expect(m.view('devbox').message).toMatch(/^Sending Walnut .*50%/)
    release()
    await run
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
  })

  it('an install poll that finds the link down waits for it instead of failing the install', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.pollsUntilReady = 3
    let dropped = false
    host.onStatePoll = () => {
      if (dropped) return
      dropped = true
      host.connected = false
      m.disconnected('devbox')
      setTimeout(() => { host.connected = true; void m.connected(host) }, 30)
    }
    await m.connected(host)
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
    expect(m.view('devbox').install?.state).toBe('ready')
  })

  it('a step made while the link is down is what shows on reconnect, never the older progress', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.pollsUntilReady = 3
    let release!: () => void
    host.gate = new Promise<void>((r) => { release = r })
    const run = m.connected(host)
    await vi.waitFor(() => expect(m.view('devbox').message).toMatch(/Sending Walnut .*\(50%, 3 MB\)/))
    host.connected = false
    m.disconnected('devbox')
    // The upload ends and the install starts while the link is still down.
    release()
    await vi.waitFor(() => expect(m.view('devbox').message).toMatch(/link to the host dropped for a moment.*Installing Walnut/))
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    host.connected = true
    void m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'installing' })
    expect(m.view('devbox').message).toMatch(/^Installing Walnut/)
    await run
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
  })

  it('a drop before the install (checking) reads as not connected: those steps need the link', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    let seen: { phase: string; message?: string } | null = null
    host.onStatePoll = () => {
      if (seen) return
      host.connected = false
      m.disconnected('devbox')
      seen = { ...m.view('devbox') }
      host.connected = true
      void m.connected(host)
    }
    await m.connected(host)
    expect(seen).toMatchObject({ phase: 'waiting-for-host', message: 'The host is not connected right now.' })
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
  })

  it('with nothing running, a dropped link reads as before', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    await m.connected(host)
    host.connected = false
    m.disconnected('devbox')
    expect(m.view('devbox')).toMatchObject({ phase: 'waiting-for-host', message: 'The host is not connected right now.' })
  })
})

describe('host server manager', () => {
  it('the spec\'s settings name the plugins that keep their tasks, so a follower with no manifests stamps its away creates the same', async () => {
    const undo = registerPluginKeepsTasks('acme-sync')
    try {
      const m = createHostServerManager(deps())
      const host = fakeHost()
      await m.connected(host)
      expect(host.specs[0]!.settings.pluginsKeepTasks).toEqual(['acme-sync'])
    } finally {
      undo()
      resetPluginTaskVisibilityForTesting()
    }
  })

  it('a host without the setting gets nothing but a look at what its daemon runs', async () => {
    settings = { ...settings, enabled: false }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    await m.connected(host)
    expect(host.calls).toEqual(['send server.status'])
    expect(m.view('devbox')).toMatchObject({ enabled: false, phase: 'off' })
  })

  it('sets it up: the file for its system, its port, the door, the daemon spec with its tunnel, and a copy target over a stream', async () => {
    const messages: string[] = []
    const m = createHostServerManager(deps({ changed: (v) => { if (v.message && messages.at(-1) !== v.message) messages.push(v.message) } }))
    const host = fakeHost()
    await m.connected(host)
    // No Node anywhere: the probe says which file, the installed file itself finds the port.
    const file = '/home/me/.open-walnut-host/app/0.6.7-abc1234/walnut'
    // The status before the configure says which build ran (kept on the host until this one answers),
    // the prune after the first report removes the rest.
    expect(host.calls.filter((c) => c !== 'state')).toEqual(['probe', 'launch', `ports '${file}'`, 'send server.status', 'send server.configure', 'send server.status', 'prune'])
    expect(host.prunes).toEqual([['0.6.7-abc1234']])
    // The gz goes with its sha256: one already on the host (an earlier try) is not sent again.
    expect(host.uploadShas).toEqual(['d'.repeat(64), undefined])
    expect(fileAsks).toEqual(['linux-x64'])
    expect(host.uploads).toEqual([
      { path: '/home/me/.open-walnut-host/incoming/0.6.7-abc1234.gz', bytes: 3 * 2 ** 20 },
      { path: '/home/me/.open-walnut-host/incoming/0.6.7-abc1234.install.sh', bytes: expect.any(Number) },
    ])
    // The script installs that file: its version, its sha256, the host in words.
    expect(host.script).toContain("VERSION='0.6.7'")
    expect(host.script).toContain("COMMIT='abc1234'")
    expect(host.script).toContain(`SHA='${'c'.repeat(64)}'`)
    expect(host.script).toContain("HOSTDESC='Linux x86_64, glibc 2.26'")
    expect(host.script).toContain('ROOT="$HOME/.open-walnut-host"')
    expect(host.script).not.toMatch(/npm|node_modules\/|NODE=/)
    expect(messages).toEqual([
      'Checking the host.',
      'Getting Walnut 0.6.7-abc1234 for linux-x64.',
      'Building Walnut 0.6.7-abc1234 for linux-x64 on this computer (about a minute, once per build).',
      'Sending Walnut 0.6.7-abc1234 for linux-x64 to the host (3 MB).',
      'Installing Walnut 0.6.7-abc1234 on the host.',
      'Starting the server on the host.',
    ])
    const ports = JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8')).devbox
    expect(fs.statSync(path.join(dir, 'host-servers.json')).mode & 0o777).toBe(0o600)
    expect(Object.keys(ports).sort()).toEqual(['publicPort', 'working'])
    // The program that answered, kept for a build after it that does not.
    expect(ports.working).toMatchObject({ id: '0.6.7-abc1234', command: file, args: ['host-server'], cwd: '/home/me/.open-walnut-host/walnuts/wmac01/data', log: '/home/me/.open-walnut-host/walnuts/wmac01/logs/server.log' })
    // The door host server streams come in by, and a lane of their own to the host.
    expect(held).toEqual(['host-server:devbox'])
    expect(host.lane).toEqual([true])
    const spec = host.specs[0]!
    expect(spec).toMatchObject({
      home: HOME, walnutId: 'wmac01', command: file,
      args: ['host-server'],
      cwd: '/home/me/.open-walnut-host/walnuts/wmac01/data', log: '/home/me/.open-walnut-host/walnuts/wmac01/logs/server.log',
      port: ports.publicPort,
      settings: { expose: { enabled: false, definition: null, options: {} }, exposeRetry: 0 },
    })
    expect(spec.env).toEqual({
      // Its own run dir: the host server never writes the host daemon's /tmp/open-walnut (WP3).
      OPEN_WALNUT_HOME: '/home/me/.open-walnut-host/walnuts/wmac01/data', WALNUT_DAEMON_DIR: '/home/me/.open-walnut-host/walnuts/wmac01/run', WALNUT_HOST_SERVER: '1',
      WALNUT_HOST_SERVER_PORT: String(ports.publicPort),
      WALNUT_LEADER_HOME: HOME, WALNUT_WALNUT_ID: 'wmac01',
      WALNUT_HOST_LABEL: 'Dev box', WALNUT_NO_AUTO_UPDATE: '1',
    })
    expect(ids()).toEqual(['+devbox'])
    expect(m.view('devbox')).toMatchObject({ enabled: true, phase: 'running', build: '0.6.7-abc1234', install: { state: 'ready' }, server: { route: { kind: 'leader' } }, port: ports.publicPort })
    // A copy step goes to the host server on a stream through its daemon.
    const res = await targets[0]!.post!({ op: 'sync', kind: 'tasks', entries: [] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, need: [] })
    expect(host.streams).toEqual(['follower:replica'])
    expect(posted).toEqual([{ url: '/bridge/replica', body: JSON.stringify({ op: 'sync', kind: 'tasks', entries: [] }) }])
    // One that lost its leave while the stream opened: asked once it is open, and nothing is written.
    await expect(targets[0]!.post!({ op: 'embed' }, { stillMay: async () => { expect(host.streams).toHaveLength(2); return false } })).rejects.toThrow('send_withdrawn')
    expect(posted).toHaveLength(1)
    // One whose stream closed while it asked: failed at once, not after its whole time.
    const open = host.openStream.bind(host)
    let opened: Awaited<ReturnType<typeof open>> | undefined
    host.openStream = async (to, purpose) => (opened = await open(to, purpose))
    await expect(targets[0]!.post!({ op: 'embed' }, { stillMay: async () => { opened!.destroy(); return true } })).rejects.toThrow('closed before the request was written')
    host.openStream = open
    expect(posted).toHaveLength(1)
    // The host's choice of copied kinds (its Settings row) reaches the copy kinds, read at each round (WP4).
    expect(await targets[0]!.copies!()).toBeUndefined()
    settings = { ...settings, copies: { inbox_bodies: true, boards: false } }
    expect(await targets[0]!.copies!()).toEqual({ inbox_bodies: true, boards: false })
  })

  it('the next connect keeps its port, and installs nothing already installed', async () => {
    const m = createHostServerManager(deps())
    const first = fakeHost()
    await m.connected(first)
    const ports = JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8')).devbox
    const again = fakeHost()
    again.installState = 'ready'
    m.disconnected('devbox')
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    expect(ids()).toEqual(['+devbox', '-devbox'])
    expect(released).toEqual(['host-server:devbox'])
    fileAsks = []
    await m.connected(again)
    expect(again.calls).not.toContain('launch')
    expect(again.calls).not.toContain('probe')
    expect(again.calls.filter((c) => c.startsWith('ports'))).toEqual([])
    expect(again.uploads).toEqual([])
    // Installed already: the file is neither built nor downloaded again.
    expect(fileAsks).toEqual([])
    expect(again.specs[0]).toEqual(first.specs[0])
    expect(again.specs[0]!.port).toBe(ports.publicPort)
    expect(ids()).toEqual(['+devbox', '-devbox', '+devbox'])
  })

  // 2026-10-28 CI: the release threw (the expose runtime was still loading) and nothing caught it.
  it('a disconnect whose tunnel release fails leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const m = createHostServerManager(deps({ releaseTunnelPort: async () => { throw new ReferenceError('the expose runtime is still loading') } }))
      await m.connected(fakeHost())
      m.disconnected('devbox')
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).toEqual([])
      expect(m.view('devbox').phase).toBe('waiting-for-host')
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('sends the tunnel as a provider definition the host can run', async () => {
    registerExposeProvider('plugin-x', {
      id: 'mytunnel', title: 'My tunnel', command: '~/bin/tunnel', args: ['{port}', '{name}'],
      options: [{ key: 'name', label: 'Name', default: 'walnut' }], urlPattern: 'https://[a-z.]+',
    })
    settings = { ...settings, expose: { enabled: true, provider: 'mytunnel', options: { name: 'devbox' } } }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    await m.connected(host)
    expect(host.specs[0]!.settings.expose).toEqual({
      enabled: true,
      definition: expect.objectContaining({ id: 'mytunnel', command: '~/bin/tunnel', args: ['{port}', '{name}'] }),
      options: { name: 'devbox' },
    })
    // "Retry the tunnel": the same spec with a new count, so the daemon restarts nothing.
    await m.retryExpose('devbox')
    expect(host.specs[1]).toEqual({ ...host.specs[0], settings: { ...host.specs[0]!.settings, exposeRetry: 1 } })
  })

  it('a tunnel provider nobody provides is sent as off', async () => {
    settings = { ...settings, expose: { enabled: true, provider: 'gone', options: {} } }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    await m.connected(host)
    expect(host.specs[0]!.settings.expose).toEqual({ enabled: false, definition: null, options: {} })
  })

  it('a host there is no file for says so, and gets nothing', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.system = 'os=FreeBSD\narch=amd64\nlibc=\ntranslated=0\nglibc=\n'
    await m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'error' })
    expect(m.view('devbox').message).toMatch(/the host runs FreeBSD on amd64; the walnut file is built for Linux and macOS on x64 and arm64/)
    expect(fileAsks).toEqual([])
    expect(host.uploads).toEqual([])
    expect(host.specs).toEqual([])
  })

  it('the musl and arm64 systems get their own file', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.system = 'os=Linux\narch=aarch64\nlibc=musl\ntranslated=0\nglibc=\n'
    await m.connected(host)
    expect(fileAsks).toEqual(['linux-arm64-musl'])
    expect(host.script).toContain("HOSTDESC='Linux aarch64, musl'")
    expect(m.view('devbox').phase).toBe('running')
  })

  it('a build this Mac cannot get a file for says why in the host\'s status; nothing is installed on the host', async () => {
    const why = 'Walnut 0.6.7 is not a published release (https://example.invalid/v0.6.7/SHA256SUMS is not there), and this compiled walnut file has no checkout to build the walnut file for linux-x64 from.'
    const m = createHostServerManager(deps({ hostFile: fakeFiles({ file: async () => { throw new NoHostFile(why) } }) }))
    const host = fakeHost()
    await m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'error', message: why })
    expect(host.uploads).toEqual([])
    expect(host.calls).not.toContain('launch')
    expect(host.specs).toEqual([])
    // Running from source: not even an id, so the host is not asked anything about an install.
    const src = createHostServerManager(deps({ hostFile: fakeFiles({ buildId: async () => { throw new NoHostFile('This server runs from source, not from a build') } }) }))
    const h2 = fakeHost()
    await src.connected(h2)
    expect(src.view('devbox')).toMatchObject({ phase: 'error', message: 'This server runs from source, not from a build' })
    expect(h2.calls).toEqual([])
  })

  it('a failed install says why and starts nothing', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.pollsUntilReady = 1_000
    const run = m.connected(host)
    // The install fails once it was launched and is being polled.
    await vi.waitFor(() => { expect(host.calls).toContain('launch') }, { timeout: 10_000, interval: 10 })
    host.installState = 'failed'
    await run
    expect(m.view('devbox')).toMatchObject({ phase: 'error', install: { state: 'failed', logTail: 'boom' } })
    expect(m.view('devbox').message).toMatch(/the install of Walnut 0\.6\.7-abc1234 on the host failed: the walnut file does not start on this host \(Linux x86_64, glibc 2\.26\): boom/)
    expect(host.specs).toEqual([])
  })

  it('a failed install is not sent again on the next connect, only on Retry', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.installState = 'failed'
    await m.connected(host)
    // The same file would fail the same way after the same 50 MB upload.
    expect(host.uploads).toEqual([])
    expect(host.calls).not.toContain('launch')
    expect(m.view('devbox').message).toMatch(/the install of Walnut 0\.6\.7-abc1234 on the host failed: .*boom\. Press Retry to install it again\./)
    await m.connected(host)
    expect(host.uploads).toEqual([])
    // The person's Retry installs it again.
    host.pollsUntilReady = 1
    host.installState = 'failed'
    const retried = m.reconcile('devbox', { retry: true })
    await retried
    expect(host.calls).toContain('launch')
    expect(host.uploads.map((u) => path.basename(u.path))).toEqual(['0.6.7-abc1234.gz', '0.6.7-abc1234.install.sh'])
  })

  it('an upload whose own SSH login was refused runs again by itself until a login works', async () => {
    const m = createHostServerManager(deps({ tryLaterMs: { login: [20, 1_500] } }))
    const host = fakeHost()
    host.pollsUntilReady = 1
    let refusals = 2
    const upload = host.uploadFile.bind(host)
    host.uploadFile = async (p, data, opts) => {
      if (p.endsWith('.gz') && refusals > 0) {
        refusals -= 1
        // What daemon-connection.ts throws when the upload's fresh SSH login is refused.
        const err = new Error('a new SSH login to devbox was refused (proxy_login), the upload waits until a new login works')
        err.name = 'SshLoginRefusedError'
        throw err
      }
      return upload(p, data, opts)
    }
    await m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'error' })
    expect(m.view('devbox').message).toMatch(/refused \(proxy_login\).*Walnut tries again in 0 s\./)
    // No connect, no Retry: it tries again, twice, and the second one gets through.
    await expect.poll(() => host.calls.includes('launch'), { timeout: 10_000 }).toBe(true)
    expect(refusals).toBe(0)
    // Running, not merely out of 'error': the retry's upload has to have worked (which resets the
    // waits) before the next refusal is set, or that refusal lands in the retry still on its way.
    await expect.poll(() => m.view('devbox').phase, { timeout: 10_000 }).toBe('running')
    // A login that worked ends the waiting: a refusal days later starts again at the first wait.
    refusals = 1
    host.installState = 'absent'
    await m.reconcile('devbox', { retry: true })
    expect(m.view('devbox').message).toMatch(/tries again in 0 s\./)
    m.stop()
  })

  it('any other setup failure tries again by itself, later and later', async () => {
    const m = createHostServerManager(deps({ tryLaterMs: { login: [10], failed: [10, 60_000] } }))
    const host = fakeHost()
    let uploads = 0
    host.uploadFile = async () => { uploads += 1; throw new Error('disk full') }
    await m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'error', retryAt: expect.any(Number) })
    expect(m.view('devbox').message).toMatch(/^disk full/)
    // No connect, no Retry: the first wait runs it again, the next one is far off.
    await expect.poll(() => uploads, { timeout: 5_000 }).toBe(2)
    await new Promise((r) => setTimeout(r, 80))
    expect(uploads).toBe(2)
    m.stop()
  })

  it('a new build that does not answer gives the host back the one that did, until Retry', async () => {
    const host = fakeHost()
    // 0.6.6 was installed and answered.
    const m0 = createHostServerManager(deps({ hostFile: fakeFiles({ buildId: async () => ({ id: '0.6.6-aaa1111', version: '0.6.6', commit: 'aaa1111' }) }) }))
    host.reportBuild = { version: '0.6.6', commit: 'aaa1111' }
    await m0.connected(host)
    expect(m0.view('devbox').phase).toBe('running')
    const oldFile = '/home/me/.open-walnut-host/app/0.6.6-aaa1111/walnut'
    expect(host.specs.at(-1)!.command).toBe(oldFile)
    m0.stop()
    // This Mac now runs 0.6.7, whose file installs but never answers on the host.
    host.installState = 'absent'
    host.pollsUntilReady = 1
    host.answers = (command) => command === oldFile
    host.calls = []
    host.prunes = []
    const m1 = createHostServerManager(deps({ firstReportMs: 30 }))
    await m1.connected(host)
    const newFile = '/home/me/.open-walnut-host/app/0.6.7-abc1234/walnut'
    expect(host.specs.slice(-2).map((sp) => sp!.command)).toEqual([newFile, oldFile])
    const v = m1.view('devbox')
    expect(v.phase).toBe('running')
    expect(v.notice).toMatch(/^It runs Walnut 0\.6\.6-aaa1111, the build before this computer's: 0\.6\.7-abc1234 did not answer on the host \(the server on the host did not answer within a minute; its log is .*\)\. Try again to start 0\.6\.7-abc1234\.$/)
    // Nothing was removed on the host: the new build never answered.
    expect(host.prunes).toEqual([])
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8')).devbox
    expect(record.working.id).toBe('0.6.6-aaa1111')
    expect(record.refused.id).toBe('0.6.7-abc1234')
    // A later connect (a restart of this Mac's server too) keeps the old one: no switch back and forth.
    host.installState = 'ready'
    const m2 = createHostServerManager(deps({ firstReportMs: 30 }))
    const before = host.specs.length
    await m2.connected(host)
    expect(host.specs.slice(before).map((sp) => sp!.command)).toEqual([oldFile])
    expect(m2.view('devbox')).toMatchObject({ phase: 'running', notice: expect.stringContaining('Try again to start 0.6.7-abc1234') })
    // Retry tries the new build; once it answers it is the working one, and the old one may go.
    host.answers = () => true
    host.reportBuild = { version: '0.6.7', commit: 'abc1234' }
    await m2.reconcile('devbox', { retry: true })
    expect(host.specs.at(-1)!.command).toBe(newFile)
    expect(m2.view('devbox')).toMatchObject({ phase: 'running' })
    expect(m2.view('devbox').notice).toBeUndefined()
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8')).devbox
    expect(after.working.id).toBe('0.6.7-abc1234')
    expect(after.refused).toBeUndefined()
    // The one that ran before it stays on the host beside it.
    expect(host.prunes.at(-1)).toEqual(['0.6.7-abc1234', '0.6.6-aaa1111'])
  })

  it('a report from the process a configure replaced is not the new build answering', async () => {
    const host = fakeHost()
    // The daemon runs pid 5000 now; the report still comes from 4000, which is stopping.
    host.statusExtra = { pid: 5000 }
    host.reportPid = 4000
    const m = createHostServerManager(deps({ firstReportMs: 30 }))
    await m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'error' })
    expect(m.view('devbox').message).toMatch(/did not answer within a minute/)
    // Nothing was kept as working, nothing removed on the host.
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8')).devbox.working).toBeUndefined()
    expect(host.prunes).toEqual([])
    // Its own report counts.
    host.reportPid = 5000
    await m.connected(host)
    expect(m.view('devbox').phase).toBe('running')
  })

  it('the first switch from a Node build keeps that build on the host until the file answers', async () => {
    const host = fakeHost()
    // What the Node layout ran: the manager of then kept no record; its report names its build.
    host.daemonState = 'running'
    host.reportBuild = { version: '0.6.6', commit: 'f00dbab3' }
    host.answers = () => true
    const m = createHostServerManager(deps())
    await m.connected(host)
    expect(m.view('devbox').phase).toBe('running')
    expect(host.prunes).toEqual([['0.6.7-abc1234', '0.6.6-f00dbab3']])
  })

  it('an older daemon is told to update first', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.caps.delete('stream-relay-v1')
    await m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'unsupported' })
    expect(host.calls).toEqual([])
  })

  it('turning it off stops it there, drops the copy target and lets the door go', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    await m.connected(host)
    settings = { ...settings, enabled: false }
    await m.reconcile('devbox')
    expect(host.specs.at(-1)).toBeNull()
    expect(released).toEqual(['host-server:devbox'])
    expect(host.lane).toEqual([true, false])
    expect(ids()).toEqual(['+devbox', '-devbox'])
    expect(m.view('devbox')).toMatchObject({ enabled: false, phase: 'off' })
  })

  it('the program configured on a host outlives a disconnect (the walnut mount of its sessions, WP12) and goes when it is turned off', async () => {
    const m = createHostServerManager(deps())
    expect(m.programOf('devbox')).toBeNull()
    await m.connected(fakeHost())
    const program = { command: '/home/me/.open-walnut-host/app/0.6.7-abc1234/walnut', args: ['host-server'] }
    expect(m.programOf('devbox')).toEqual(program)
    // The Mac woke and the host is back: its drain asks before this host is configured again.
    m.disconnected('devbox')
    expect(m.programOf('devbox')).toEqual(program)
    settings = { ...settings, enabled: false }
    await m.reconcile('devbox')
    expect(m.programOf('devbox')).toBeNull()
  })

  it('the copy target hears when the server answers: once it runs, and again after it comes back', async () => {
    const phases: string[] = []
    const m = createHostServerManager(deps({ changed: (v) => phases.push(v.phase), pollMs: 5 }))
    const host = fakeHost()
    host.statusExtra = { pid: 4242 }
    try {
      await m.connected(host)
      // Registered at 'starting' (before the server answers), told at 'running'.
      expect(ids()).toEqual(['+devbox'])
      expect(phases.indexOf('starting')).toBeLessThan(phases.indexOf('running'))
      expect(readies).toEqual(['devbox restarted'])
      // A poll that sees the same running server tells nothing again.
      await new Promise((r) => setTimeout(r, 30))
      expect(readies).toEqual(['devbox restarted'])
      // The server stops answering for a while, then the same process answers again.
      host.reports = false
      await expect.poll(() => m.view('devbox').phase, { timeout: 5_000, interval: 5 }).toBe('starting')
      expect(readies).toEqual(['devbox restarted'])
      host.reports = true
      await expect.poll(() => m.view('devbox').phase, { timeout: 5_000, interval: 5 }).toBe('running')
      expect(readies).toEqual(['devbox restarted', 'devbox'])
      // A settings change reconciles: the phase cycles, the process is the same.
      await m.reconcile('devbox')
      const flow = phases.filter((p, i) => p !== phases[i - 1])
      expect(flow.slice(-3)).toEqual(['checking', 'starting', 'running'])
      expect(readies).toEqual(['devbox restarted', 'devbox', 'devbox'])
      // A restart on the host: another process answers (the daemon names its pid).
      host.reports = false
      await expect.poll(() => m.view('devbox').phase, { timeout: 5_000, interval: 5 }).toBe('starting')
      host.statusExtra = { pid: 5151, restarts: 1 }
      host.reports = true
      await expect.poll(() => readies.length, { timeout: 5_000, interval: 5 }).toBe(4)
      expect(readies.at(-1)).toBe('devbox restarted')
    } finally {
      m.stop()
    }
  })

  it('a host that is not connected waits for it', async () => {
    const m = createHostServerManager(deps())
    await m.reconcile('devbox')
    expect(m.view('devbox')).toMatchObject({ enabled: true, phase: 'waiting-for-host' })
  })

  it('a server that never reports through its daemon is an error that names its log', async () => {
    const m = createHostServerManager(deps({ firstReportMs: 30 }))
    const host = fakeHost()
    host.reports = false
    await m.connected(host)
    expect(m.view('devbox')).toMatchObject({ phase: 'error' })
    expect(m.view('devbox').message).toMatch(/did not answer within a minute; its log is \/home\/me\/\.open-walnut-host\/walnuts\/wmac01\/logs\/server\.log on the host/)
  })
})

describe('host server manager: a host two Walnuts share', () => {
  const file = '/home/me/.open-walnut-host/app/0.6.7-abc1234/walnut'
  const legacy = { cwd: '/home/me/.open-walnut-host/data', log: '/home/me/.open-walnut-host/logs/server.log' }
  const seed = () => fs.writeFileSync(path.join(dir, 'host-servers.json'), JSON.stringify({
    devbox: { publicPort: 45001, working: { id: '0.6.7-abc1234', command: file, args: ['host-server'], env: {}, ...legacy } },
  }))

  it('a fresh install gets its own data, log and run dirs, named by its walnut id', async () => {
    const host = fakeHost()
    await createHostServerManager(deps()).connected(host)
    expect(host.calls).not.toContain('legacy-owner')
    expect(host.specs[0]).toMatchObject({ cwd: '/home/me/.open-walnut-host/walnuts/wmac01/data' })
    expect(host.specs[0]!.env).toMatchObject({ WALNUT_DAEMON_DIR: '/home/me/.open-walnut-host/walnuts/wmac01/run' })
    // Its install checks itself in its own data home, never the shared one.
    expect(host.script).toContain(`DATA='/home/me/.open-walnut-host/walnuts/wmac01/data'`)
    expect(host.script).not.toContain('OPEN_WALNUT_HOME="$ROOT/data"')
  })

  it('a build another Walnut installed there already: this Walnut makes its own dirs before its server starts in them', async () => {
    const host = fakeHost()
    host.installState = 'ready'
    await createHostServerManager(deps()).connected(host)
    expect(host.uploads).toEqual([])
    expect(host.dirsMade).toEqual([
      "mkdir -p '/home/me/.open-walnut-host/walnuts/wmac01/data' '/home/me/.open-walnut-host/walnuts/wmac01/run' '/home/me/.open-walnut-host/walnuts/wmac01/logs' && echo dirs",
    ])
    expect(host.specs[0]).toMatchObject({ cwd: '/home/me/.open-walnut-host/walnuts/wmac01/data' })
  })

  it('a server this Walnut ran in the shared dirs from before the split stays there while they are its own', async () => {
    seed()
    const host = fakeHost()
    host.installState = 'ready'
    await createHostServerManager(deps()).connected(host)
    expect(host.calls).toContain('legacy-owner')
    expect(host.specs[0]).toMatchObject(legacy)
    expect(host.specs[0]!.env).toMatchObject({ OPEN_WALNUT_HOME: legacy.cwd, WALNUT_DAEMON_DIR: '/home/me/.open-walnut-host/run' })
  })

  it('shared dirs another Walnut marked since are not used: this Walnut moves to its own', async () => {
    seed()
    const host = fakeHost()
    host.installState = 'ready'
    host.legacyOwner = 'OTHER'
    await createHostServerManager(deps()).connected(host)
    expect(host.specs[0]).toMatchObject({ cwd: '/home/me/.open-walnut-host/walnuts/wmac01/data', log: '/home/me/.open-walnut-host/walnuts/wmac01/logs/server.log' })
  })
})

describe('host server manager: which program (WP2)', () => {
  const file = '/home/me/.open-walnut-host/app/0.6.7-abc1234/walnut'
  const hostServerEnv = (port: number) => ({
    OPEN_WALNUT_HOME: '/home/me/.open-walnut-host/walnuts/wmac01/data', WALNUT_DAEMON_DIR: '/home/me/.open-walnut-host/walnuts/wmac01/run', WALNUT_HOST_SERVER: '1',
    WALNUT_HOST_SERVER_PORT: String(port), WALNUT_LEADER_HOME: HOME, WALNUT_WALNUT_ID: 'wmac01',
    WALNUT_HOST_LABEL: 'Dev box', WALNUT_NO_AUTO_UPDATE: '1',
  })

  it('a host that opted in, on a daemon with replica-host-v1, runs web --replica with the host server as its fallback', async () => {
    settings = { ...settings, program: 'replica' }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.caps.add('replica-host-v1')
    await m.connected(host)
    const spec = host.specs[0]!
    expect(spec).toMatchObject({ command: file, args: ['web', '--replica'] })
    expect(spec.env).toEqual({
      ...hostServerEnv(spec.port), WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host',
      // WP6 reads this host's sessions and files on the replica itself; WP7's console tells them from the Mac's.
      WALNUT_HOST_KEY: 'devbox',
    })
    // The plain host server's env is unchanged: no host key.
    expect(spec.fallback).toEqual({ args: ['host-server'], env: hostServerEnv(spec.port) })
    expect(m.view('devbox')).toMatchObject({ phase: 'running', program: 'replica' })
  })

  it('the view says the daemon\'s fallback while it runs one, and the replica again once it is back', async () => {
    settings = { ...settings, program: 'replica' }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.caps.add('replica-host-v1')
    await m.connected(host)
    expect(m.view('devbox').program).toBe('replica')
    const fallback = { since: 1_000, until: 3_601_000, lastError: 'exit code 1' }
    host.statusExtra = { program: 'fallback', fallback }
    await m.reconcile('devbox')
    expect(m.view('devbox')).toMatchObject({ program: 'fallback', daemon: { program: 'fallback', fallback } })
    host.statusExtra = { program: 'primary' }
    await m.reconcile('devbox')
    expect(m.view('devbox').program).toBe('replica')
  })

  it('the opt-in on a daemon without replica-host-v1 runs host-server, with no fallback', async () => {
    settings = { ...settings, program: 'replica' }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    await m.connected(host)
    const spec = host.specs[0]!
    expect(spec).toMatchObject({ command: file, args: ['host-server'] })
    expect(spec.env).toEqual(hostServerEnv(spec.port))
    expect('fallback' in spec).toBe(false)
    expect(m.view('devbox').program).toBe('host-server')
  })

  it('D13: a daemon with replica-host-v1 runs the replica when the host names no program', async () => {
    settings = { enabled: true, expose: { enabled: false, provider: null, options: {} } }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.caps.add('replica-host-v1')
    await m.connected(host)
    const spec = host.specs[0]!
    expect(spec).toMatchObject({ command: file, args: ['web', '--replica'] })
    expect(spec.fallback?.args).toEqual(['host-server'])
    expect(m.view('devbox').program).toBe('replica')
  })

  it('the rollback: server_program host-server on a daemon with replica-host-v1 runs host-server exactly as before', async () => {
    for (const program of ['host-server'] as const) {
      settings = { enabled: true, expose: { enabled: false, provider: null, options: {} }, ...(program ? { program } : {}) }
      const m = createHostServerManager(deps())
      const host = fakeHost()
      host.caps.add('replica-host-v1')
      await m.connected(host)
      const spec = host.specs[0]!
      expect(spec).toMatchObject({ command: file, args: ['host-server'] })
      expect(spec.env).toEqual(hostServerEnv(spec.port))
      expect(Object.keys(spec)).toEqual(['v', 'home', 'walnutId', 'command', 'args', 'cwd', 'env', 'log', 'port', 'settings'])
    }
  })

  it('another root and a local app dir: no install, every path under that root', async () => {
    settings = { ...settings, program: 'replica' }
    const m = createHostServerManager(deps({ hostRoot: '/srv/marina-host', appDir: '/work/walnut-tree', appCommand: '/opt/js/bin/runtime' }))
    const host = fakeHost()
    host.caps.add('replica-host-v1')
    await m.connected(host)
    expect(host.uploads).toEqual([])
    expect(host.calls).not.toContain('launch')
    expect(host.calls).not.toContain('probe')
    expect(fileAsks).toEqual([])
    // Its port is asked of the runtime the app dir runs on (no BUN_BE_BUN: it is not the walnut file).
    expect(host.calls).toContain("ports '/opt/js/bin/runtime'")
    const spec = host.specs[0]!
    expect(spec).toMatchObject({ command: '/opt/js/bin/runtime', args: ['/work/walnut-tree/dist/cli.js', 'web', '--replica'], cwd: '/srv/marina-host/walnuts/wmac01/data', log: '/srv/marina-host/walnuts/wmac01/logs/server.log' })
    expect(spec.env).toMatchObject({ OPEN_WALNUT_HOME: '/srv/marina-host/walnuts/wmac01/data', WALNUT_DAEMON_DIR: '/srv/marina-host/walnuts/wmac01/run' })
  })

  it('a local app dir needs a bun: the compiled file is refused, never told to be bun for a whole server', async () => {
    settings = { ...settings, program: 'replica' }
    const { setSingleFile } = await import('../../src/lib/single-file.js')
    setSingleFile({ root: '/rt', daemonVersion: 'd', modules: {} })
    try {
      const m = createHostServerManager(deps({ hostRoot: '/srv/marina-host', appDir: '/work/walnut-tree' }))
      const host = fakeHost()
      host.caps.add('replica-host-v1')
      await m.connected(host)
      expect(host.specs).toEqual([])
      expect(m.view('devbox')).toMatchObject({ phase: 'error', message: expect.stringMatching(/needs bun/) })
    } finally {
      delete (globalThis as Record<string, unknown>).__WALNUT_SINGLE_FILE__
    }
  })

  it('another root takes the file and the install too', async () => {
    const m = createHostServerManager(deps({ hostRoot: '/srv/marina-host' }))
    const host = fakeHost()
    await m.connected(host)
    expect(host.uploads.map((u) => u.path)).toEqual(['/srv/marina-host/incoming/0.6.7-abc1234.gz', '/srv/marina-host/incoming/0.6.7-abc1234.install.sh'])
    expect(host.script).toContain('ROOT="/srv/marina-host"')
    expect(host.specs[0]).toMatchObject({ command: '/srv/marina-host/app/0.6.7-abc1234/walnut', args: ['host-server'], cwd: '/srv/marina-host/walnuts/wmac01/data' })
  })

  it('a root a shell would expand is refused', async () => {
    const m = createHostServerManager(deps({ hostRoot: '/srv/$(touch x)' }))
    await m.connected(fakeHost())
    expect(m.view('devbox')).toMatchObject({ phase: 'error' })
    expect(m.view('devbox').message).toMatch(/plain characters/)
  })
})

describe('host server manager: the tunnel a host carries outlives this server stopping and restarting', () => {
  const DEF = {
    id: 'acme-tunnel', title: 'Acme Tunnel', command: '~/.acme/bin/tunnel', args: ['http', '{port}'],
    urlPattern: 'https://[a-z0-9.-]+\\.acme-tunnel\\.example',
  }
  const carrying = (): HostServerSettings => ({ enabled: true, carriesTunnel: true, buildEnv: {}, expose: { enabled: true, provider: 'acme-tunnel', options: {} } })

  it('frozen (stopping): a reconcile changes nothing on the host, also one that began before', async () => {
    registerExposeProvider('acme-plugin', DEF)
    settings = carrying()
    let frozen = false
    const m = createHostServerManager(deps({ frozen: () => frozen }))
    const host = fakeHost()
    await m.connected(host)
    expect(host.specs).toHaveLength(1)
    expect(host.specs[0]!.settings.expose).toMatchObject({ enabled: true, definition: { id: 'acme-tunnel' } })
    // The provider goes with the plugins while this server stops: nothing reaches the host.
    frozen = true
    _resetExposeProvidersForTesting()
    settings = { ...settings, enabled: false, carriesTunnel: undefined }
    await m.reconcile('devbox')
    expect(host.specs).toHaveLength(1)
    // A reconcile already past its settings read when the stop began (a slow install, say).
    frozen = false
    registerExposeProvider('acme-plugin', DEF)
    settings = carrying()
    const slow = createHostServerManager(deps({
      frozen: () => frozen,
      // A step between the settings read and the configure (the install, its port, the door).
      holdTunnelPort: async (holder) => {
        frozen = true
        _resetExposeProvidersForTesting()
        held.push(holder)
        return tunnelPort
      },
    }))
    const other = fakeHost()
    await slow.connected(other)
    expect(other.specs).toEqual([])
    // The stop begins while the settings are read (they then say the host carries nothing):
    // the host is not even asked what it runs, and its link and door stay.
    frozen = false
    settings = carrying()
    registerExposeProvider('acme-plugin', DEF)
    const reading = createHostServerManager(deps({
      frozen: () => frozen,
      settingsOf: async () => { frozen = true; return { ...settings, enabled: false, carriesTunnel: undefined } },
    }))
    const third = fakeHost()
    third.daemonState = 'running'
    released = []
    await reading.connected(third)
    // Only the first look, a read made before the settings (and before the stop began): nothing after it.
    expect(third.calls).toEqual(['send server.status'])
    expect(released).toEqual([])
  })

  it('the definition is the one read with the settings: a provider gone during the setup steps still goes to the host', async () => {
    registerExposeProvider('acme-plugin', DEF)
    settings = carrying()
    const m = createHostServerManager(deps({
      // A step between the settings read and the configure (the install, its port, the door).
      holdTunnelPort: async (holder) => {
        _resetExposeProvidersForTesting()
        held.push(holder)
        return tunnelPort
      },
    }))
    const host = fakeHost()
    await m.connected(host)
    expect(host.specs[0]!.settings.expose).toMatchObject({ enabled: true, definition: { id: 'acme-tunnel' } })
  })

  it('a host left as configured (the provider is not registered yet) is not touched at all', async () => {
    settings = { ...settings, enabled: false, keepAsConfigured: 'the tunnel provider "acme-tunnel" is not registered' }
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.daemonState = 'running'
    await m.connected(host)
    // No look, no stop: the server there keeps the tunnel it may carry.
    expect(host.calls).toEqual([])
    expect(host.specs).toEqual([])
  })

  it('the tunnel retry count a host was given is kept across a restart here (machine-local), so its tunnel is not restarted', async () => {
    registerExposeProvider('acme-plugin', DEF)
    settings = carrying()
    const retryFile = path.join(dir, 'local', 'host-server-tunnel-retries.json')
    const first = createHostServerManager(deps({ retryFile }))
    const host = fakeHost()
    await first.connected(host)
    expect(host.specs[0]!.settings.exposeRetry).toBe(0)
    await first.retryExpose('devbox')
    await first.retryExpose('devbox')
    expect(host.specs.at(-1)!.settings.exposeRetry).toBe(2)
    expect(JSON.parse(fs.readFileSync(retryFile, 'utf8'))).toEqual({ devbox: 2 })
    expect(fs.statSync(retryFile).mode & 0o777).toBe(0o600)
    // Not in the synced host record.
    const kept = JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8')).devbox
    expect(kept).toMatchObject({ publicPort: expect.any(Number) })
    expect(JSON.stringify(kept)).not.toContain('exposeRetry')
    first.stop()
    // The next server here sends the same count: the server there sees no change and keeps its tunnel.
    const next = createHostServerManager(deps({ retryFile }))
    await next.connected(host)
    expect(host.specs.at(-1)!.settings.exposeRetry).toBe(2)
    // Without the file (or before this change) the count would start over and restart it.
    const forgetful = createHostServerManager(deps())
    await forgetful.connected(host)
    expect(host.specs.at(-1)!.settings.exposeRetry).toBe(0)
  })
})

describe('host server manager, a compiled Mac whose file is already the host\'s daemon', () => {
  it('takes the gz from the daemon slot on the host instead of sending the file again', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    const seeds: Array<{ sha256: string; gz: string }> = []
    host.seedFromDaemon = async (sha256, gz) => { seeds.push({ sha256, gz }); return true }
    await m.connected(host)
    expect(seeds).toEqual([{ sha256: 'c'.repeat(64), gz: '/home/me/.open-walnut-host/incoming/0.6.7-abc1234.gz' }])
    // Only the install script went over SSH: the file came from the host itself.
    expect(host.uploads.map((u) => u.path)).toEqual(['/home/me/.open-walnut-host/incoming/0.6.7-abc1234.install.sh'])
    expect(m.view('devbox').phase).toBe('running')
  })

  it('sends the file when the slot does not hold it, or the seed fails', async () => {
    for (const seed of [async () => false, async () => { throw new Error('ssh died') }]) {
      const m = createHostServerManager(deps())
      const host = fakeHost()
      host.seedFromDaemon = seed
      await m.connected(host)
      expect(host.uploads.map((u) => u.path)).toEqual([
        '/home/me/.open-walnut-host/incoming/0.6.7-abc1234.gz',
        '/home/me/.open-walnut-host/incoming/0.6.7-abc1234.install.sh',
      ])
      fs.rmSync(path.join(dir, 'host-servers.json'), { force: true })
    }
  })
})

// 2026-10-29: every deploy here (27 to 76 a day) sent the host a 61 MB file through a relay
// that cuts upload bursts; the host's links dropped all through each 10+ minute install.
describe('host server manager: a newer build waits for a quiet window (update-hold.ts)', () => {
  const MIN = 60_000
  const T0 = new Date(2026, 9, 29, 9, 0).getTime()
  const oldFile = '/home/me/.open-walnut-host/app/0.6.6-aaa1111/walnut'
  const newFile = '/home/me/.open-walnut-host/app/0.6.7-abc1234/walnut'
  const NOTICE = /^It runs Walnut 0\.6\.6-aaa1111; this computer's 0\.6\.7-abc1234 goes out after 30 quiet minutes with no newer deploy here \(at the latest by 3:00 PM\)\. Retry sends it now\.$/
  let clock = T0
  const managers: Array<ReturnType<typeof createHostServerManager>> = []
  const record = () => JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8')).devbox

  beforeEach(() => { clock = T0 })
  afterEach(() => { for (const m of managers.splice(0)) m.stop() })

  /** 0.6.6 installed and reporting (`id`: its build id); this Mac now runs 0.6.7, whose file is not on the host yet. */
  async function hostOn066(id = '0.6.6-aaa1111'): Promise<FakeHost> {
    const host = fakeHost()
    host.reportBuild = { version: '0.6.6', commit: 'aaa1111' }
    const m0 = createHostServerManager(deps({ hostFile: fakeFiles({ buildId: async () => ({ id, version: '0.6.6', commit: 'aaa1111' }) }) }))
    await m0.connected(host)
    m0.stop()
    expect(host.specs.at(-1)!.command).toBe(oldFile.replace('0.6.6-aaa1111', id))
    expect(record().working.id).toBe(id)
    host.installState = 'absent'
    host.pollsUntilReady = 1
    host.calls = []
    host.uploads = []
    fileAsks = []
    return host
  }

  /** A server of this Mac that started serving 0.6.7 at `clock`. */
  function mac(over: Partial<ManagerDeps> = {}) {
    const m = createHostServerManager(deps({ now: () => clock, servingSince: clock, updateQuietMs: 30 * MIN, updateMaxBehindMs: 360 * MIN, ...over }))
    managers.push(m)
    return m
  }

  it('is held while the host runs the working one, and goes by itself once the window passed', async () => {
    const host = await hostOn066()
    const m = mac({ pollMs: 5 })
    await m.connected(host)
    // Nothing built, probed or sent: the daemon is told to run the same program, so nothing restarts.
    expect(fileAsks).toEqual([])
    expect(host.uploads).toEqual([])
    // The first look before the settings (the server runs already), then the reconcile's own steps.
    expect(host.calls).toEqual(['send server.status', 'send server.status', 'send server.configure', 'send server.status'])
    expect(host.specs.at(-1)).toEqual(host.specs.at(-2))
    expect(m.view('devbox')).toMatchObject({ phase: 'running', build: '0.6.7-abc1234' })
    expect(m.view('devbox').notice).toMatch(NOTICE)
    expect(record()).toMatchObject({ working: { id: '0.6.6-aaa1111' }, behindSince: T0 })
    // The report poll keeps it while the window lasts.
    clock = T0 + 29 * MIN
    await new Promise((r) => setTimeout(r, 40))
    expect(host.uploads).toEqual([])
    // Then the poll sends it, and it becomes the working one.
    clock = T0 + 30 * MIN
    await expect.poll(() => record().working.id, { timeout: 5_000, interval: 5 }).toBe('0.6.7-abc1234')
    expect(host.uploads.map((u) => path.basename(u.path))).toEqual(['0.6.7-abc1234.gz', '0.6.7-abc1234.install.sh'])
    expect(host.specs.at(-1)!.command).toBe(newFile)
    expect(record().behindSince).toBeUndefined()
    await expect.poll(() => m.view('devbox').notice, { timeout: 5_000, interval: 5 }).toBeUndefined()
  })

  it('a working build from a checkout with changes is the build its report names: held the same way', async () => {
    // Its id carries the dirty mark (buildIdOf: -d and 6 hex); its report says only version and commit.
    const host = await hostOn066('0.6.6-aaa1111-dc0ffee')
    const m = mac()
    await m.connected(host)
    expect(host.uploads).toEqual([])
    expect(host.specs.at(-1)!.command).toBe(oldFile.replace('0.6.6-aaa1111', '0.6.6-aaa1111-dc0ffee'))
    expect(m.view('devbox')).toMatchObject({ phase: 'running', build: '0.6.7-abc1234' })
    expect(record()).toMatchObject({ working: { id: '0.6.6-aaa1111-dc0ffee' }, behindSince: T0 })
  })

  it('goes at once when nothing works there: no record, or a server that does not report now', async () => {
    const fresh = fakeHost()
    await mac().connected(fresh)
    expect(fresh.uploads.map((u) => path.basename(u.path))).toEqual(['0.6.7-abc1234.gz', '0.6.7-abc1234.install.sh'])
    fs.rmSync(path.join(dir, 'host-servers.json'), { force: true })
    // Turned off and on again: the record says 0.6.6 worked, but nothing runs there now.
    const host = await hostOn066()
    host.daemonState = 'off'
    await mac().connected(host)
    expect(host.uploads.map((u) => path.basename(u.path))).toEqual(['0.6.7-abc1234.gz', '0.6.7-abc1234.install.sh'])
    expect(record().working.id).toBe('0.6.7-abc1234')
    // The daemon's own fallback runs (the replica crash-looped): not the program that works either.
    fs.rmSync(path.join(dir, 'host-servers.json'), { force: true })
    const fallback = await hostOn066()
    fallback.statusExtra = { program: 'fallback' }
    await mac().connected(fallback)
    expect(fallback.uploads.length).toBe(2)
  })

  it('goes at once on Retry', async () => {
    const host = await hostOn066()
    const m = mac()
    await m.connected(host)
    expect(host.uploads).toEqual([])
    await m.reconcile('devbox', { retry: true })
    expect(host.uploads.map((u) => path.basename(u.path))).toEqual(['0.6.7-abc1234.gz', '0.6.7-abc1234.install.sh'])
    expect(record().working.id).toBe('0.6.7-abc1234')
    expect(m.view('devbox').notice).toBeUndefined()
  })

  it('goes at once when the settings ask for another program', async () => {
    const host = await hostOn066()
    // The working one is the plain host server; now the host's daemon can run the replica (the default).
    host.caps.add('replica-host-v1')
    await mac().connected(host)
    expect(host.uploads.length).toBe(2)
    expect(host.specs.at(-1)).toMatchObject({ command: newFile, args: ['web', '--replica'] })
  })

  it('goes at once when the program there is too old for this Mac\'s copies, also while held', async () => {
    const host = await hostOn066()
    await mac({ copiesNeedNewer: async () => 'sessions: schema_newer' }).connected(host)
    expect(host.uploads.length).toBe(2)
    fs.rmSync(path.join(dir, 'host-servers.json'), { force: true })
    const later = await hostOn066()
    let tooOld: string | null = null
    const m = mac({ pollMs: 5, copiesNeedNewer: async () => tooOld })
    await m.connected(later)
    expect(later.uploads).toEqual([])
    tooOld = 'boards: unknown_kind'
    await expect.poll(() => record().working.id, { timeout: 5_000, interval: 5 }).toBe('0.6.7-abc1234')
  })

  it('goes at the cap even under constant deploys, which never restart the 6 hours', async () => {
    const host = await hostOn066()
    // A deploy every 20 minutes: each new server holds again, with the same latest time.
    for (let k = 0; k * 20 < 340; k++) {
      clock = T0 + k * 20 * MIN
      const m = mac()
      await m.connected(host)
      expect(host.uploads).toEqual([])
      expect(m.view('devbox').notice).toMatch(NOTICE)
      m.stop()
    }
    expect(record().behindSince).toBe(T0)
    // The last one before the cap: its window would end after it, so the poll sends it at the cap.
    clock = T0 + 340 * MIN
    const m = mac({ pollMs: 5 })
    await m.connected(host)
    expect(host.uploads).toEqual([])
    clock = T0 + 359 * MIN
    await new Promise((r) => setTimeout(r, 40))
    expect(host.uploads).toEqual([])
    clock = T0 + 360 * MIN
    await expect.poll(() => record().working.id, { timeout: 5_000, interval: 5 }).toBe('0.6.7-abc1234')
    expect(host.uploads.length).toBe(2)
    // A deploy after the cap (one already behind for 6 h) sends at once.
    fs.rmSync(path.join(dir, 'host-servers.json'), { force: true })
    const again = await hostOn066()
    clock = T0 + 400 * MIN
    // As a server would have left it: held since T0.
    const all = JSON.parse(fs.readFileSync(path.join(dir, 'host-servers.json'), 'utf8'))
    all.devbox.behindSince = T0
    fs.writeFileSync(path.join(dir, 'host-servers.json'), JSON.stringify(all))
    await mac().connected(again)
    expect(again.uploads.length).toBe(2)
  })
})

describe('host server manager: the last report is kept while the server does not answer', () => {
  it('keeps the version, commit and tunnel it last reported, with when, through a stale report and a failed status read', async () => {
    const m = createHostServerManager(deps())
    const host = fakeHost()
    host.reportBuild = { version: '0.6.7', commit: 'abc1234' }
    await m.connected(host)
    expect(m.view('devbox').phase).toBe('running')
    const first = m.view('devbox')
    expect(first.lastReport).toMatchObject({ version: '0.6.7', commit: 'abc1234' })
    expect(typeof first.lastReportAt).toBe('number')

    // The server stops answering its daemon: no report now.
    host.reports = false
    await m.retryExpose('devbox')
    let v = m.view('devbox')
    expect(v.phase).toBe('starting')
    expect(v.server).toBeNull()
    expect(v.lastReport).toMatchObject({ version: '0.6.7', commit: 'abc1234' })
    expect(v.lastReportAt).toBe(first.lastReportAt)

    // The daemon's status read itself fails: still kept.
    const send = host.send.bind(host)
    host.send = async (cmd, params, t) => { if (cmd === 'server.status') throw new Error('timed out'); return send(cmd, params, t) }
    await m.retryExpose('devbox')
    v = m.view('devbox')
    expect(v.phase).toBe('error')
    expect(v.lastReport).toMatchObject({ version: '0.6.7', commit: 'abc1234' })

    // A new report replaces it.
    host.send = send
    host.reports = true
    host.reportBuild = { version: '0.6.8', commit: 'def5678' }
    await m.retryExpose('devbox')
    v = m.view('devbox')
    expect(v.phase).toBe('running')
    expect(v.lastReport).toMatchObject({ version: '0.6.8', commit: 'def5678' })
    expect(v.lastReportAt!).toBeGreaterThanOrEqual(first.lastReportAt!)
    m.stop()
  })
})

describe('host server manager: a server that runs already reads as running before the settings', () => {
  // 2026-12-04: the settings wait for every plugin to load (about 12 s at this Mac's restart), and until
  // the view said running, every history read of the host's sessions waited 4 s and answered from the cache.
  /** This Mac set up a server on the host before (its record): what a restart finds. */
  const seedRecord = () => fs.writeFileSync(path.join(dir, 'host-servers.json'), JSON.stringify({
    devbox: { publicPort: 45001, working: { id: '0.6.7-abc1234', command: '/home/me/.open-walnut-host/app/0.6.7-abc1234/walnut', args: ['host-server'], env: {}, cwd: '/home/me/.open-walnut-host/data', log: '/home/me/.open-walnut-host/logs/server.log' } },
  }))

  it('a fresh report of the running server sets the view running while the settings still wait, and it stays running', async () => {
    seedRecord()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const phases: string[] = []
    const m = createHostServerManager(deps({ settingsOf: async () => { await gate; return settings }, changed: (v) => { if (phases.at(-1) !== v.phase) phases.push(v.phase) } }))
    const host = fakeHost()
    host.daemonState = 'running' // the host's server ran on while this Mac restarted
    host.installState = 'ready' // its build is there
    const run = m.connected(host)
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
    expect(m.view('devbox').server).toBeTruthy()
    release()
    await run
    // The reconcile's own steps (checking, starting) never read it away: its readers would close what they opened.
    expect(phases).toEqual(['running'])
    // The copy target registered while it ran is told ready at once (no phase change would say so).
    expect(readies).toEqual(['devbox restarted'])
  })

  it('a connect while a reconcile already waits on the settings reads running at once, and the older pass never reads it away', async () => {
    // 2026-12-05: a config write's soft pass began before clouddev connected and waited for the plugins;
    // the connect's reconcile queued behind it, so its first look ran 9 s after the connect.
    seedRecord()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const phases: string[] = []
    const m = createHostServerManager(deps({ settingsOf: async () => { await gate; return settings }, changed: (v) => { if (phases.at(-1) !== v.phase) phases.push(v.phase) } }))
    const before = m.reconcile('devbox', { soft: true }) // no link yet: it holds none
    const host = fakeHost()
    host.daemonState = 'running'
    host.installState = 'ready'
    const run = m.connected(host)
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
    release()
    await Promise.all([before, run])
    expect(m.view('devbox').phase).toBe('running')
    // Neither the older pass (no link: "waiting for the host") nor the queued one (checking, starting) read it away.
    expect(phases).toEqual(['running'])
    expect(readies).toEqual(['devbox restarted'])
    // The queued pass did the host's steps: its configure went out.
    expect(host.calls).toContain('send server.configure')
  })

  it('a connect while the running pass is past its settings (a configure, an upload) asks nothing outside it', async () => {
    seedRecord()
    const m = createHostServerManager(deps())
    const old = fakeHost() // no server there yet: the pass goes on to its configure
    let releaseConfigure!: () => void
    const configureGate = new Promise<void>((r) => { releaseConfigure = r })
    const send = old.send.bind(old)
    let configuring = false
    old.send = async (cmd, params, timeoutMs) => {
      if (cmd === 'server.configure') { configuring = true; await configureGate }
      return send(cmd, params, timeoutMs)
    }
    const first = m.connected(old)
    await vi.waitFor(() => expect(configuring).toBe(true))
    const next = fakeHost()
    next.daemonState = 'running' // its report would read running
    const second = m.connected(next)
    // The fake host answers in microtasks: a look started by the connect would have asked by the next macrotask.
    await new Promise((r) => setImmediate(r))
    // The configure owns the view: no look over the new link reads it running in the middle of it.
    expect(next.calls).not.toContain('send server.status')
    releaseConfigure()
    await Promise.all([first, second])
  })

  it('an early look that answers after its pass ended counts for no later pass: a Retry queued then still cycles', async () => {
    seedRecord()
    let releaseSettings!: () => void
    const settingsGate = new Promise<void>((r) => { releaseSettings = r })
    let reads = 0
    const phases: string[] = []
    const m = createHostServerManager(deps({
      settingsOf: async () => { if (reads++ === 0) await settingsGate; return settings },
      changed: (v) => { if (phases.at(-1) !== v.phase) phases.push(v.phase) },
    }))
    const before = m.reconcile('devbox', { soft: true }) // waits on the settings, no link
    const host = fakeHost()
    host.daemonState = 'running'
    host.installState = 'ready'
    let releaseStatus!: () => void
    const statusGate = new Promise<void>((r) => { releaseStatus = r })
    let releaseConfigure!: () => void
    const configureGate = new Promise<void>((r) => { releaseConfigure = r })
    let statusAsks = 0
    const send = host.send.bind(host)
    host.send = async (cmd, params, timeoutMs) => {
      if (cmd === 'server.status' && statusAsks++ === 0) { // the early look's ask is slow
        await statusGate
        const r = await send(cmd, params, timeoutMs)
        earlyAnswered = true
        return r
      }
      if (cmd === 'server.configure') { configuring = true; await configureGate }
      return send(cmd, params, timeoutMs)
    }
    let configuring = false
    let earlyAnswered = false
    const run = m.connected(host)
    await vi.waitFor(() => expect(statusAsks).toBe(1))
    releaseSettings() // the older pass ends; the connect's pass runs its own look and goes on
    await vi.waitFor(() => expect(configuring).toBe(true))
    releaseStatus() // the early look answers now, its pass long gone
    await vi.waitFor(() => expect(earlyAnswered).toBe(true))
    await new Promise((r) => setImmediate(r)) // and its last steps ran
    const retry = m.reconcile('devbox', { retry: true })
    phases.length = 0
    releaseConfigure()
    await Promise.all([before, run, retry])
    // The Retry's pass shows its steps (stepPatch keeps running only for a pass whose own first look ran).
    expect(phases).toContain('checking')
  })

  it('a connect before the running pass reached its settings wait looks once it gets there', async () => {
    seedRecord()
    let releaseSettings!: () => void
    const settingsGate = new Promise<void>((r) => { releaseSettings = r })
    let reads = 0
    const m = createHostServerManager(deps({ settingsOf: async () => { if (reads++ === 0) await settingsGate; return settings } }))
    const old = fakeHost() // no server there: its own first look finds none
    let releaseLook!: () => void
    const lookGate = new Promise<void>((r) => { releaseLook = r })
    let asked = false
    const send = old.send.bind(old)
    old.send = async (cmd, params, timeoutMs) => {
      if (cmd === 'server.status' && !asked) { asked = true; await lookGate }
      return send(cmd, params, timeoutMs)
    }
    const first = m.connected(old)
    await vi.waitFor(() => expect(asked).toBe(true)) // the pass is in its own first look, not its settings wait
    const next = fakeHost()
    next.daemonState = 'running'
    next.installState = 'ready'
    const second = m.connected(next)
    expect(next.calls).not.toContain('send server.status')
    releaseLook() // the pass goes on to its settings wait, and the new link's look runs there
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
    expect(reads).toBe(1) // before the settings came back
    releaseSettings()
    await Promise.all([first, second])
    expect(m.view('devbox').phase).toBe('running')
  })

  it('a config write\'s soft pass leaves a running server\'s view running all through it', async () => {
    // 2026-12-11: each config write's pass read every running host as checking until its settings came
    // back, and the leader's session side closed the host's channel for it (host-judged-session-cluster-e2e S6).
    seedRecord()
    const phases: string[] = []
    const m = createHostServerManager(deps({ changed: (v) => { phases.push(v.phase) } }))
    const host = fakeHost()
    host.daemonState = 'running'
    host.installState = 'ready'
    await m.connected(host)
    expect(m.view('devbox').phase).toBe('running')
    phases.length = 0
    await m.reconcile('devbox', { soft: true })
    await m.reconcile('devbox', { soft: true })
    expect(phases.filter((p) => p !== 'running')).toEqual([])
    expect(m.view('devbox')).toMatchObject({ phase: 'running' })
    expect(m.view('devbox').server).toBeTruthy()
  })

  it('a pass begun with no link still says it waits for the host when no link came up meanwhile', async () => {
    seedRecord()
    const m = createHostServerManager(deps())
    await m.reconcile('devbox', { soft: true })
    expect(m.view('devbox').phase).toBe('waiting-for-host')
  })

  it('a link that drops while the settings wait leaves no running view behind', async () => {
    seedRecord()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const m = createHostServerManager(deps({ settingsOf: async () => { await gate; return settings } }))
    const host = fakeHost()
    host.daemonState = 'running'
    const run = m.connected(host)
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
    host.connected = false
    m.disconnected('devbox')
    expect(m.view('devbox').phase).toBe('waiting-for-host')
    release()
    await run.catch(() => {})
  })

  it('a host with no server running shows nothing new while the settings wait: no error, no running', async () => {
    seedRecord()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let asked = 0
    const m = createHostServerManager(deps({ settingsOf: async () => { asked++; await gate; return settings } }))
    const host = fakeHost() // daemonState 'off': no server there
    const run = m.connected(host)
    await vi.waitFor(() => expect(asked).toBe(1))
    expect(host.calls).toContain('send server.status') // the first look asked, before the settings
    expect(m.view('devbox').phase).toBe('off')
    release()
    await run
  })

  it('a host this Mac never set up a server on is not asked before its settings', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let asked = 0
    const m = createHostServerManager(deps({ settingsOf: async () => { asked++; await gate; return settings } }))
    const host = fakeHost()
    host.daemonState = 'running'
    const run = m.connected(host)
    await vi.waitFor(() => expect(asked).toBe(1))
    expect(host.calls).not.toContain('send server.status')
    expect(m.view('devbox').phase).toBe('off')
    release()
    await run
  })

  it('a configure that replaces the running process reads starting until the new one reports, and its copy hears ready only then', async () => {
    seedRecord()
    const phases: string[] = []
    const m = createHostServerManager(deps({ changed: (v) => { if (phases.at(-1) !== v.phase) phases.push(v.phase) } }))
    const host = fakeHost()
    host.daemonState = 'running'
    host.installState = 'ready'
    // The process that ran on through the restart; the configure replaces it (the daemon then names pid 4242).
    host.reportPid = 1111
    host.statusExtra = { pid: 1111 }
    const send = host.send.bind(host)
    host.send = async (cmd, params, timeoutMs) => {
      const r = await send(cmd, params, timeoutMs)
      if (cmd === 'server.configure') host.statusExtra = { pid: 4242 }
      return r
    }
    const run = m.connected(host)
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('starting'))
    expect(phases[0]).toBe('running')
    expect(readies).toEqual([])
    host.reportPid = 4242 // the new process reports
    await run
    expect(m.view('devbox').phase).toBe('running')
    expect(readies).toEqual(['devbox restarted'])
  })
})

describe('host server manager: what this file fakes', () => {
  it('a pass to running reads no real config, so no wait here times the load of its module', async () => {
    configReads.n = 0
    const m = createHostServerManager(deps())
    await m.connected(fakeHost())
    await vi.waitFor(() => expect(m.view('devbox').phase).toBe('running'))
    expect(configReads.n).toBe(0)
  })
})
