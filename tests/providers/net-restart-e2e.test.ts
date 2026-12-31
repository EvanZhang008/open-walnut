/**
 * walnut-net across a restart of its daemon, for real (experiment net_survives_restart,
 * src/providers/net-adopt.ts, the standalone daemon on bun, native/walnut-net 0.4.0): on, the
 * daemon's shutdown leaves walnut-net running, the next daemon takes it over, and the Mac's link to
 * the host stays the same connection all through; off, the restart ends it and the Mac gets a new
 * link, as before; a new walnut-net binary is replaced; a daemon with the experiment turned off after
 * being on replaces the leased one at once. Unit cases with a stand-in walnut-net: net-adopt.test.ts.
 *
 * Slow tier (tests/setup/slow-tests.ts): each case boots three daemons and real walnut-nets, and a
 * walnut-net start hashes its own binary (about 240 MB for a debug build).
 *
 * MACHINE SAFETY: tests/helpers/net-daemons.ts; a leased walnut-net outlives its daemon, so every
 * pid a daemon reported is SIGKILLed after each case (after a start-time check), and its 120 s lease ends it anyway.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { alive, BUN, NET_BIN, netDaemons, openWs, rpcOn, until, type Daemon } from '../helpers/net-daemons.js'

const { root, boot, notePid } = netDaemons('wn-net-restart-')

/** One host daemon and one Mac daemon, linked: the Mac reaches the host's daemon through a forward. */
async function linked(dir: string, env: Record<string, string>) {
  const host = await boot(path.join(dir, 'h'), env)
  const mac = await boot(path.join(dir, 'm'), env)
  const hostId = String((await host.rpc({ cmd: 'net.configure', relays: [], members: [] })).endpointId)
  const macId = String((await mac.rpc({ cmd: 'net.configure', relays: [], members: [] })).endpointId)
  const st = await host.rpc({ cmd: 'net.status' })
  const addrs = ((st.node as { addrs?: string[] })?.addrs ?? []).filter((a) => !a.startsWith('['))
  await host.rpc({ cmd: 'net.configure', relays: [], members: [{ id: macId, name: 'mac', accept: true }] })
  await mac.rpc({ cmd: 'net.configure', relays: [], members: [{ id: hostId, name: 'host', addrs }] })
  // On a loaded machine the first dial may fail: a forward is asked again, as the server does.
  let lastFwd: Record<string, unknown> = {}
  const fwd = await until(async () => { lastFwd = await mac.rpc({ cmd: 'net.forward', to: hostId }); return lastFwd.ok ? lastFwd : null }, 'the Mac\'s forward', 60_000)
    .catch((err: Error) => { throw new Error(`${err.message}: ${JSON.stringify(lastFwd)}`) })
  expect(fwd).toMatchObject({ ok: true, port: expect.any(Number) })
  await netPidOf(mac)
  // A forward dials when a stream comes: one hello through it opens the Mac's link to the host.
  expect(await throughForward(Number(fwd.port), 'first stream')).toBe((await host.rpc({ cmd: 'hello' })).instanceId)
  return { host, mac, hostId, port: Number(fwd.port) }
}

/** The Mac's connection to the host as its walnut-net reports it: its id, or null with none. */
async function macConn(mac: Daemon, hostId: string): Promise<number | null> {
  const st = await mac.rpc({ cmd: 'net.status' })
  await notePid(st.pid)
  const peer = ((st.node as { peers?: Array<{ id: string; link?: { conn?: number } }> })?.peers ?? []).find((p) => p.id === hostId)
  return typeof peer?.link?.conn === 'number' ? peer.link.conn : null
}

async function netPidOf(d: Daemon): Promise<number> {
  // A walnut-net start hashes its binary (a debug build is about 240 MB): slow on a loaded machine.
  const st = await until(async () => { const s = await d.rpc({ cmd: 'net.status' }); return s.running ? s : null }, 'walnut-net running', 90_000)
  await notePid(st.pid)
  return Number(st.pid)
}

/** A graceful stop (the drain runs, as at a deploy). */
async function stopDaemon(d: Daemon): Promise<void> {
  const exited = new Promise<void>((r) => d.proc.once('exit', () => r()))
  try { d.ws.close() } catch { /* closed */ }
  d.proc.kill('SIGTERM')
  await exited
}

/** The host daemon reached through the Mac's forward: its instance id. */
async function throughForward(port: number, when: string): Promise<unknown> {
  return until(async () => {
    try {
      const ws = await openWs(`ws://127.0.0.1:${port}`)
      const hello = await rpcOn(ws)({ cmd: 'hello' }, 10_000)
      ws.close()
      return hello.instanceId
    } catch { return null }
  }, `the host daemon through the forward (${when})`, 60_000)
}

/** The Mac's link to the host, read every 100 ms until stopped: every id it had. */
function watchLink(mac: Daemon, hostId: string): { stop: () => Promise<Array<number | null>> } {
  const seen: Array<number | null> = []
  let watching = true
  const run = (async () => {
    while (watching) {
      seen.push(await macConn(mac, hostId))
      await new Promise((r) => setTimeout(r, 100))
    }
  })()
  return { stop: async () => { watching = false; await run; return seen } }
}

// Long enough that a loaded host's drain and boot (each up to about 40 s at load 140) never run it out.
const SURVIVES = { WALNUT_NET_SURVIVES_RESTART: '1', WALNUT_NET_LEASE_SECS: '120' }

describe.skipIf(!NET_BIN || !BUN)('a restart of the host daemon (net_survives_restart)', () => {
  it('on: walnut-net keeps running, the next daemon takes it over, and the Mac\'s link never drops', async () => {
    const dir = path.join(root, 'survives')
    const { host, mac, hostId, port } = await linked(dir, SURVIVES)
    expect((await host.rpc({ cmd: 'hello' })).capabilities as string[]).toContain('net-adopt-v1')
    expect(await host.rpc({ cmd: 'net.status' })).toMatchObject({ leased: true, adopted: false })
    const netPid = await netPidOf(host)
    const conn0 = await until(() => macConn(mac, hostId), "the Mac's link to the host")

    // The Mac's link, looked at all through the restart.
    const watch = watchLink(mac, hostId)
    await stopDaemon(host)
    expect(alive(netPid)).toBe(true)
    const host2 = await boot(path.join(dir, 'h'), SURVIVES)
    const st = await until(async () => { const s = await host2.rpc({ cmd: 'net.status' }); return s.running ? s : null }, 'the next daemon to take walnut-net over', 60_000)
    expect(st).toMatchObject({ pid: netPid, leased: true, adopted: true, endpointId: hostId })
    // The forward reaches the new daemon, over the same walnut-net.
    expect(await throughForward(port, 'after the restart')).toBe((await host2.rpc({ cmd: 'hello' })).instanceId)
    const seen = await watch.stop()
    expect(seen.length).toBeGreaterThan(0)
    expect(new Set(seen)).toEqual(new Set([conn0]))
    expect(await host2.rpc({ cmd: 'net.status' })).toMatchObject({ pid: netPid })
  }, 240_000)

  // 2026-12-31: a Mac with no CPU to give kept walnut-net from running for 14.5 s; it was ended as hung
  // and every host link dropped. SIGSTOP is that, for one process. 21 s: past the 19 s in which two missed
  // hellos and a stop nobody answers used to end it, and under QUIC's 30 s.
  it('a walnut-net taken over that runs nothing for 21 s keeps its pid and the link; one that never runs again is replaced', async () => {
    const dir = path.join(root, 'starved')
    const { host, mac, hostId, port } = await linked(dir, SURVIVES)
    const netPid = await netPidOf(host)
    const conn0 = await until(() => macConn(mac, hostId), "the Mac's link to the host")
    await stopDaemon(host)
    const host2 = await boot(path.join(dir, 'h'), SURVIVES)
    await until(async () => { const s = await host2.rpc({ cmd: 'net.status' }); return s.running && s.adopted ? s : null }, 'the next daemon to take walnut-net over', 60_000)

    process.kill(netPid, 'SIGSTOP')
    await new Promise((r) => setTimeout(r, 21_000))
    process.kill(netPid, 'SIGCONT')
    expect(await throughForward(port, 'after the freeze')).toBe((await host2.rpc({ cmd: 'hello' })).instanceId)
    expect(await macConn(mac, hostId)).toBe(conn0)
    expect(await netPidOf(host2)).toBe(netPid)

    process.kill(netPid, 'SIGSTOP')
    const next = await until(async () => { const s = await host2.rpc({ cmd: 'net.status' }); return s.running && s.pid !== netPid ? s : null }, 'a hung walnut-net to be replaced', 90_000)
    await notePid(next.pid)
    expect(await throughForward(port, 'after the replacement')).toBe((await host2.rpc({ cmd: 'hello' })).instanceId)
  }, 300_000)

  it('off: the restart ends walnut-net and the Mac\'s link is a new one, as before', async () => {
    const dir = path.join(root, 'drops')
    const { host, mac, hostId, port } = await linked(dir, {})
    expect((await host.rpc({ cmd: 'net.status' })).leased).toBeUndefined()
    const netPid = await netPidOf(host)
    const conn0 = await until(() => macConn(mac, hostId), "the Mac's link to the host")
    await stopDaemon(host)
    await until(async () => !alive(netPid), 'walnut-net to end with its daemon', 10_000)
    const host2 = await boot(path.join(dir, 'h'))
    expect(await netPidOf(host2)).not.toBe(netPid)
    expect(await throughForward(port, 'after the restart')).toBe((await host2.rpc({ cmd: 'hello' })).instanceId)
    const conn1 = await until(() => macConn(mac, hostId), "the Mac's new link")
    expect(conn1).not.toBe(conn0)
  }, 240_000)

  // Appending a byte keeps an ELF runnable; a macOS binary would lose its signature.
  it.skipIf(process.platform !== 'linux')('a new walnut-net binary: the next daemon replaces the one running', async () => {
    const dir = path.join(root, 'newbin')
    const { host } = await linked(dir, SURVIVES)
    const netPid = await netPidOf(host)
    const newer = path.join(dir, 'walnut-net-newer')
    fs.copyFileSync(NET_BIN!, newer)
    fs.appendFileSync(newer, Buffer.from([0]))
    fs.chmodSync(newer, 0o755)
    await stopDaemon(host)
    const host2 = await boot(path.join(dir, 'h'), { ...SURVIVES, WALNUT_NET_BIN: newer })
    const pid2 = await netPidOf(host2)
    expect(pid2).not.toBe(netPid)
    expect(await host2.rpc({ cmd: 'net.status' })).toMatchObject({ leased: true, adopted: false })
    await until(async () => !alive(netPid), 'the older walnut-net to end', 15_000)
  }, 240_000)

  it('the experiment turned off after being on: the next daemon replaces the leased walnut-net at once', async () => {
    const dir = path.join(root, 'turned-off')
    const { host, port } = await linked(dir, SURVIVES)
    const netPid = await netPidOf(host)
    await stopDaemon(host)
    expect(alive(netPid)).toBe(true)
    const host2 = await boot(path.join(dir, 'h'))
    const pid2 = await netPidOf(host2)
    expect(pid2).not.toBe(netPid)
    expect((await host2.rpc({ cmd: 'net.status' })).leased).toBeUndefined()
    await until(async () => !alive(netPid), 'the leased walnut-net to end', 15_000)
    expect(await throughForward(port, 'after the restart')).toBe((await host2.rpc({ cmd: 'hello' })).instanceId)
  }, 240_000)
})
