/**
 * Mac-side bridge visibility — DaemonConnection records the daemon's
 * bridge liveness from the bridge.configure reply and WARNs when the bridge
 * is enabled but still not connected once its dial had time (RC3 of the 2-day cloud-bridge wedge: zero
 * observability, /api/system/health said nothing about bridge state).
 *
 * Real layer: a real DaemonConnection over a real WebSocket to MockDaemon;
 * only the bridge-config derivation (cloud remote + token mint) is mocked.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { MockDaemon } from '../helpers/mock-daemon.js'
import { DaemonConnection, getDaemonPoolStatus } from '../../src/providers/daemon-connection.js'
import { _setBridgeDialGraceForTesting } from '../../src/providers/bridge-dial-watch.js'
import { log } from '../../src/logging/index.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { holdOwnBridge } from '../../src/core/leader/own-bridge-hold.js'

// Bridge provisioning normally requires a cloud git remote + a token mint
// round-trip; stub the derivation so pushBridgeConfig() exercises only the
// RPC + recording path under test.
const bridgeConfigMock = vi.hoisted(() => ({
  payload: { enabled: false } as Record<string, unknown>,
  failure: false,
  /** While set, a read of the config waits here after taking the payload (a push in flight). */
  gate: null as Promise<void> | null,
  /** Called when a read reaches the gate (the push is in flight there). */
  entered: null as (() => void) | null,
  /** What revalidateBridgeToken answers, call by call (then false). */
  reminted: [] as boolean[],
  revalidated: [] as string[],
}))
vi.mock('../../src/integrations/cloud-bridge-config.js', () => ({
  getBridgeConfigForHost: vi.fn(async () => {
    if (bridgeConfigMock.failure) throw new Error('Cloud pairing read failed')
    const payload = bridgeConfigMock.payload
    if (bridgeConfigMock.gate) { bridgeConfigMock.entered?.(); await bridgeConfigMock.gate }
    return payload
  }),
  revalidateBridgeToken: vi.fn(async (host: string) => {
    bridgeConfigMock.revalidated.push(host)
    return bridgeConfigMock.reminted.shift() ?? false
  }),
}))

const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }

async function waitFor(pred: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('DaemonConnection bridge visibility', () => {
  let daemon: MockDaemon
  let conn: DaemonConnection | null = null

  beforeEach(async () => {
    bridgeConfigMock.failure = false
    bridgeConfigMock.gate = null
    daemon = new MockDaemon()
    await daemon.start()
  })

  afterEach(async () => {
    try { conn?.disconnect() } catch { /* best effort */ }
    conn = null
    _setBridgeDialGraceForTesting(null)
    await daemon.stop()
    vi.restoreAllMocks()
  })

  it('the leader switch\'s hold: this machine\'s own daemon is pushed no bridge while it holds, another host still is', async () => {
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example.invalid/bridge', token: 'fixture', hostAlias: 'h-local' }
    const commands = () => daemon.getCommandHistory().filter((c) => c.cmd === 'bridge.configure').length
    try {
      conn = new DaemonConnection('__local__', TARGET)
      await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
      await waitFor(() => commands() >= 1)
      await waitFor(() => !(conn as unknown as { bridgePushInFlight: boolean }).bridgePushInFlight)
      const before = commands()
      holdOwnBridge(true)
      ;(conn as unknown as { pushBridgeConfig(): void }).pushBridgeConfig()
      // Held, the push returns before it starts anything: no push is out, none was sent.
      expect((conn as unknown as { bridgePushInFlight: boolean }).bridgePushInFlight).toBe(false)
      expect(commands()).toBe(before)
      conn.disconnect()
      conn = new DaemonConnection('bridge-hold-other', TARGET)
      await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
      await waitFor(() => commands() > before)
    } finally { holdOwnBridge(false) }
  })

  it('a push already reading its config when the hold starts sends nothing after it', async () => {
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example.invalid/bridge', token: 'fixture', hostAlias: 'h-local' }
    const commands = () => daemon.getCommandHistory().filter((c) => c.cmd === 'bridge.configure').length
    try {
      conn = new DaemonConnection('__local__', TARGET)
      await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
      await waitFor(() => commands() >= 1)
      const inFlight = () => (conn as unknown as { bridgePushInFlight: boolean }).bridgePushInFlight
      await waitFor(() => !inFlight())
      const before = commands()
      let release!: () => void
      bridgeConfigMock.gate = new Promise<void>((r) => { release = r })
      const entered = new Promise<void>((r) => { bridgeConfigMock.entered = r })
      ;(conn as unknown as { pushBridgeConfig(): void }).pushBridgeConfig()
      // The push has passed its first check and reads the config: the hold starts now.
      await entered
      bridgeConfigMock.entered = null
      holdOwnBridge(true)
      release()
      bridgeConfigMock.gate = null
      // The push that was out ends without a send (the check before the send saw the hold).
      await waitFor(() => !inFlight())
      expect(commands()).toBe(before)
    } finally { holdOwnBridge(false) }
  })

  it('failed configuration reads never disable a live bridge, and a later explicit disable still applies', async () => {
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example.invalid/bridge', token: 'fixture', hostAlias: 'h-live' }
    daemon.setBridgeConnected(true)
    const warn = vi.spyOn(log.session, 'warn')
    conn = new DaemonConnection('bridge-vis-preserved', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    await waitFor(() => conn!.lastBridgeConnected === true)
    const checkedAt = conn.lastBridgeCheckedAt
    const commands = () => daemon.getCommandHistory().filter((c) => c.cmd === 'bridge.configure')
    const repush = () => (conn as unknown as { pushBridgeConfig(): void }).pushBridgeConfig()
    for (let i = 0; i < 3; i++) {
      bridgeConfigMock.failure = true
      const n = warn.mock.calls.length
      repush()
      await waitFor(() => warn.mock.calls.length > n)
      expect(commands()).toHaveLength(1)
      expect(conn.lastBridgeConnected).toBe(true)
      expect(conn.lastBridgeCheckedAt).toBe(checkedAt)
    }
    bridgeConfigMock.failure = false
    bridgeConfigMock.payload = { enabled: false }
    repush()
    await waitFor(() => conn!.lastBridgeConnected === null)
    expect(commands()).toHaveLength(2)
  })

  it('a push asked for while one is out runs after it, with the config as it is then', async () => {
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example.invalid/bridge', token: 'old', hostAlias: 'h-again' }
    daemon.setBridgeConnected(true)
    conn = new DaemonConnection('bridge-vis-again', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    const commands = () => daemon.getCommandHistory().filter((c) => c.cmd === 'bridge.configure')
    await waitFor(() => commands().length === 1)
    const repush = () => (conn as unknown as { pushBridgeConfig(): void }).pushBridgeConfig()
    let release!: () => void
    bridgeConfigMock.gate = new Promise<void>((r) => { release = r })
    repush() // reads the old token, then waits
    await new Promise((r) => setTimeout(r, 50))
    bridgeConfigMock.payload = { ...bridgeConfigMock.payload, token: 'new' } // a new machine token
    repush()
    repush() // coalesced with the one before
    bridgeConfigMock.gate = null
    release()
    await waitFor(() => commands().length === 3)
    await new Promise((r) => setTimeout(r, 100))
    expect(commands()).toHaveLength(3)
    expect(commands().map((c) => c.payload.token)).toEqual(['old', 'old', 'new'])
  })

  const downWarnings = (warn: { mock: { calls: unknown[][] } }) =>
    warn.mock.calls.filter(([msg]) => typeof msg === 'string' && msg.includes('bridge enabled but NOT connected'))

  it('records lastBridgeConnected=false and WARNs when the bridge is still not connected after its dial had time', async () => {
    _setBridgeDialGraceForTesting(50)
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example/bridge', token: 't', hostAlias: 'h1' }
    daemon.setBridgeConnected(false)
    const warnSpy = vi.spyOn(log.session, 'warn')

    conn = new DaemonConnection('bridge-vis-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)

    await waitFor(() => conn!.lastBridgeConnected !== null)
    expect(conn.lastBridgeConnected).toBe(false)
    expect(conn.lastBridgeCheckedAt).toBeGreaterThan(Date.now() - 10_000)
    expect(downWarnings(warnSpy)).toHaveLength(1)
    expect(daemon.getCommandHistory().filter((c) => c.cmd === 'bridge.configure')).toHaveLength(2)
    // Known down: the next push says so at once, with no new wait.
    ;(conn as unknown as { pushBridgeConfig(): void }).pushBridgeConfig()
    await waitFor(() => downWarnings(warnSpy).length === 2)
    // A new token (a rotation) makes the host dial anew: dialing again, then judged on its own.
    _setBridgeDialGraceForTesting(60_000)
    bridgeConfigMock.payload = { ...bridgeConfigMock.payload, token: 't2' }
    ;(conn as unknown as { pushBridgeConfig(): void }).pushBridgeConfig()
    await waitFor(() => conn!.lastBridgeConnected === null)
    expect(downWarnings(warnSpy)).toHaveLength(2)
  })

  it('a link that closes while its bridge dials asks nothing more; the next link starts a new wait', async () => {
    _setBridgeDialGraceForTesting(60_000)
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example/bridge', token: 't', hostAlias: 'h-closed' }
    daemon.setBridgeConnected(false)
    conn = new DaemonConnection('bridge-vis-closed', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    const waiting = () => (conn as unknown as { bridgeDial: { timer: unknown } }).bridgeDial.timer !== null
    await waitFor(waiting)
    conn.disconnect()
    expect(waiting()).toBe(false)
  })

  // Every first push to a new host starts its first dial, so its answer is always "not connected":
  // a batch of new hosts must read as dialing, never as that many broken bridges.
  it('new hosts whose first dial is under way log no warning, and read connected once asked again', async () => {
    _setBridgeDialGraceForTesting(2000)
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example/bridge', token: 't', hostAlias: 'h-new' }
    daemon.setBridgeConnected(false)
    const warnSpy = vi.spyOn(log.session, 'warn')
    const conns = ['a', 'b', 'c'].map((n) => new DaemonConnection(`bridge-vis-new-${n}`, TARGET))
    try {
      await Promise.all(conns.map((c) => c.connectDirect(`ws://127.0.0.1:${daemon.port}`)))
      await waitFor(() => conns.every((c) => c.lastBridgeCheckedAt !== null))
      expect(conns.map((c) => c.lastBridgeConnected)).toEqual([null, null, null])
      daemon.setBridgeConnected(true)
      await waitFor(() => conns.every((c) => c.lastBridgeConnected === true))
      expect(downWarnings(warnSpy)).toEqual([])
    } finally { for (const c of conns) c.disconnect() }
  })

  it('an enabled bridge that is not connected asks the companion about its token; a re-mint is pushed at once', async () => {
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example/bridge', token: 't', hostAlias: 'h-remint' }
    bridgeConfigMock.reminted = [true]
    bridgeConfigMock.revalidated = []
    daemon.setBridgeConnected(false)

    conn = new DaemonConnection('bridge-vis-remint', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)

    // The first push, the question about the token, then a second push with the new one.
    await waitFor(() => daemon.getCommandHistory().filter((c) => c.cmd === 'bridge.configure').length >= 2)
    expect(bridgeConfigMock.revalidated[0]).toBe('bridge-vis-remint')
  })

  it('a token the companion still accepts is not pushed again (the network is the problem)', async () => {
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example/bridge', token: 't', hostAlias: 'h-ok' }
    bridgeConfigMock.reminted = []
    bridgeConfigMock.revalidated = []
    daemon.setBridgeConnected(false)

    conn = new DaemonConnection('bridge-vis-no-remint', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)

    await waitFor(() => bridgeConfigMock.revalidated.length === 1)
    await new Promise((r) => setTimeout(r, 300))
    expect(daemon.getCommandHistory().filter((c) => c.cmd === 'bridge.configure')).toHaveLength(1)
  })

  it('records lastBridgeConnected=true when the daemon reports a live bridge', async () => {
    bridgeConfigMock.payload = { enabled: true, url: 'wss://cloud.example/bridge', token: 't', hostAlias: 'h2' }
    daemon.setBridgeConnected(true)

    conn = new DaemonConnection('bridge-vis-host-2', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)

    await waitFor(() => conn!.lastBridgeConnected !== null)
    expect(conn.lastBridgeConnected).toBe(true)
  })

  it('keeps lastBridgeConnected null when the bridge is disabled (not applicable, not an outage)', async () => {
    bridgeConfigMock.payload = { enabled: false }
    daemon.setBridgeConnected(false)

    conn = new DaemonConnection('bridge-vis-host-3', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)

    // The push happens fire-and-forget; wait for the configure RPC to land.
    await waitFor(() => daemon.getCommandHistory().some((c) => c.cmd === 'bridge.configure'))
    // Give the reply-processing microtask a beat.
    await new Promise((r) => setTimeout(r, 100))
    expect(conn.lastBridgeConnected).toBeNull()
  })

  // A daemon with walnut-scope-v1 keeps one link per Walnut, so every host is
  // told which Walnut pushes; an older one hears it only where it binds the feature relay.
  it.each([
    { host: '__local__', featureRelay: true, walnutScope: false, hasHome: true },
    { host: '__local__', featureRelay: false, walnutScope: false, hasHome: false },
    { host: 'fixture-remote', featureRelay: true, walnutScope: false, hasHome: false },
    { host: 'fixture-remote', featureRelay: false, walnutScope: true, hasHome: true },
    { host: '__local__', featureRelay: false, walnutScope: true, hasHome: true },
  ])('names this Walnut on the bridge push: $host/$featureRelay/$walnutScope', async ({ host, featureRelay, walnutScope, hasHome }) => {
    bridgeConfigMock.payload = { enabled: false }
    conn = new DaemonConnection(host, null)
    const hasCapability = conn.hasCapability.bind(conn)
    vi.spyOn(conn, 'hasCapability').mockImplementation((name) =>
      name === 'feature-relay-v1' ? featureRelay : name === 'walnut-scope-v1' ? walnutScope : hasCapability(name))
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    await waitFor(() => daemon.getCommandHistory().some((c) => c.cmd === 'bridge.configure'))
    const command = daemon.getCommandHistory().find((c) => c.cmd === 'bridge.configure')!
    if (hasHome) expect(command.payload.home).toBe(WALNUT_HOME)
    else expect(command.payload).not.toHaveProperty('home')
  })

  it('getDaemonPoolStatus surfaces bridgeConnected per host', async () => {
    // Not pool-registered (we constructed the connection directly), so just
    // lock the shape contract: every entry carries bridgeConnected.
    for (const entry of getDaemonPoolStatus()) {
      expect('bridgeConnected' in entry).toBe(true)
    }
  })
})
