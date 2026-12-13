/**
 * The host network on the daemon booted for real (net-v1, src/providers/net-core.ts,
 * native/walnut-net): each daemon runs its own walnut-net once configured; one daemon
 * ("the Mac") reaches the other ("the host") through a forward, and the socket it gets is
 * the host DAEMON's own (its hello names the host's instance); a member the host no longer
 * lets in is cut and gets no new stream; a walnut-net that dies comes back; `enabled:false`
 * stops it; a daemon that dies takes its walnut-net with it. Across a daemon restart:
 * tests/providers/net-restart-e2e.test.ts.
 *
 * Needs the walnut-net binary (tests/helpers/net-daemons.ts); without it the suite is skipped.
 * No relay: the Mac is given the host's direct addresses, so nothing leaves this machine.
 *
 * MACHINE SAFETY: tests/helpers/net-daemons.ts; the only process signalled by pid here is a
 * walnut-net this test's daemon reported.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { alive, BUN, NET_BIN, netDaemons, openWs, rpcOn, until } from '../helpers/net-daemons.js'

const { root, boot } = netDaemons('wn-net-twins-')

describe.skipIf(!NET_BIN || !BUN)('standalone daemon (bun)', () => {
  it('runs walnut-net, carries the Mac to the host daemon, cuts a removed member, restarts a dead one', async () => {
    const dir = path.join(root, 'standalone')
    const host = await boot(path.join(dir, 'h'))
    const mac = await boot(path.join(dir, 'm'))
    const helloHost = await host.rpc({ cmd: 'hello' })
    expect(helloHost.capabilities as string[]).toContain('net-v1')

    // Off until configured; the executable is found.
    expect(await host.rpc({ cmd: 'net.status' })).toMatchObject({ ok: true, available: true, enabled: false, running: false })
    expect(await host.rpc({ cmd: 'net.forward', to: 'nothex' })).toMatchObject({ ok: false })
    expect(await host.rpc({ cmd: 'net.configure', members: [{ id: 'zz' }] })).toMatchObject({ ok: false, error: expect.stringContaining('bad member id') })

    const h0 = await host.rpc({ cmd: 'net.configure', relays: [], members: [] })
    expect(h0).toMatchObject({ ok: true, running: true, endpointId: expect.stringMatching(/^[0-9a-f]{64}$/) })
    const m0 = await mac.rpc({ cmd: 'net.configure', relays: [], members: [] })
    const hostId = String(h0.endpointId)
    const macId = String(m0.endpointId)
    // The key stays put across configures; it is 0600 and outside any synced dir.
    const keyFile = path.join(dir, 'h', 'd', 'net', 'net.key')
    expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600)
    expect((await host.rpc({ cmd: 'net.configure', relays: [], members: [] })).endpointId).toBe(hostId)

    const st = await host.rpc({ cmd: 'net.status' })
    const addrs = ((st.node as { addrs?: string[] })?.addrs ?? []).filter((a) => !a.startsWith('['))
    expect(addrs.length).toBeGreaterThan(0)
    await host.rpc({ cmd: 'net.configure', relays: [], members: [{ id: macId, name: 'mac', accept: true }] })
    await mac.rpc({ cmd: 'net.configure', relays: [], members: [{ id: hostId, name: 'host', addrs }] })

    // Through the Mac's forward, the socket is the host daemon's own.
    const fwd = await mac.rpc({ cmd: 'net.forward', to: hostId })
    expect(fwd).toMatchObject({ ok: true, port: expect.any(Number) })
    const through = await openWs(`ws://127.0.0.1:${fwd.port}`)
    const hello = await rpcOn(through)({ cmd: 'hello' })
    expect(hello.instanceId).toBe(helloHost.instanceId)
    expect(await mac.rpc({ cmd: 'net.forward', to: hostId })).toMatchObject({ port: fwd.port })
    const probe = await mac.rpc({ cmd: 'net.probe', to: hostId })
    expect(probe).toMatchObject({ ok: true, path: 'direct' })

    // The host no longer lets the Mac in: the live socket is cut, a new one gets nothing.
    const closed = new Promise<void>((r) => through.once('close', () => r()))
    await host.rpc({ cmd: 'net.configure', relays: [], members: [{ id: macId, name: 'mac', accept: false }] })
    await closed
    await expect(openWs(`ws://127.0.0.1:${fwd.port}`)).rejects.toThrow()

    // A walnut-net that dies is started again.
    const pid = Number((await host.rpc({ cmd: 'net.status' })).pid)
    expect(pid).toBeGreaterThan(1)
    process.kill(pid, 'SIGKILL')
    const back = await until(async () => {
      const s = await host.rpc({ cmd: 'net.status' })
      return s.running && s.pid !== pid ? s : null
    }, 'walnut-net to come back')
    expect(back).toMatchObject({ running: true, endpointId: hostId })
    expect(Number(back.restarts)).toBeGreaterThanOrEqual(1)

    // enabled:false stops it and forgets the config; the key stays.
    const hostPid = Number(back.pid)
    expect(await host.rpc({ cmd: 'net.configure', enabled: false })).toMatchObject({ ok: true, running: false, endpointId: hostId })
    expect(await host.rpc({ cmd: 'net.status' })).toMatchObject({ enabled: false, running: false })
    await until(async () => !alive(hostPid), 'the stopped walnut-net to exit', 10_000)
    expect(fs.existsSync(keyFile)).toBe(true)

    // A daemon that dies takes its walnut-net with it (its pipe closes).
    const macPid = Number((await mac.rpc({ cmd: 'net.status' })).pid)
    expect(alive(macPid)).toBe(true)
    mac.proc.kill('SIGKILL')
    await until(async () => !alive(macPid), "the dead daemon's walnut-net to exit", 10_000)
  }, 120_000)
})
