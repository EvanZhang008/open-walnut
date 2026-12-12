/**
 * A network change the Walnut server sees reaches walnut-net (net-core.ts networkChange, the
 * daemon's `net.recheck`, capability net-recheck-v1).
 *
 * 2026-12-11, a shuttle's Wi-Fi: the server saw the Mac's network change at 17:46:40 and walnut-net
 * logged nothing; the link to a dev host read as linked for about 30 s after its path died, and a
 * Walnut dial put on it hung its full 30 s. walnut-net 0.3.3 (control protocol 4) takes the op
 * `network-change` and dials every member fresh at once (native/walnut-net liveness_tests.rs).
 *
 * No walnut-net is needed: the spawn is a stand-in that answers on the control socket.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { createNetSupervisor, type NetDeps, type NetSupervisor } from '../../src/providers/net-core.js'
import { ADVERTISED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'
import { DOOR_CAPABILITIES } from '../../src/providers/daemon-update-gap.js'

const SELF = 'a'.repeat(64)
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wn-net-chg-')))
afterAll(() => { if (root.includes('wn-net-chg-')) fs.rmSync(root, { recursive: true, force: true }) })

let open: NetSupervisor[] = []
afterEach(async () => {
  for (const s of open) await s.stop()
  open = []
})

/** A stand-in walnut-net of control protocol `protocol`: records every op it is sent. */
function fakeNet(protocol: number) {
  const ops: string[] = []
  const spawn: NetDeps['spawn'] = (_cmd, args) => {
    const p = new EventEmitter() as ChildProcess
    const stdout = new PassThrough()
    Object.assign(p, { stdout, stderr: new PassThrough(), stdin: new PassThrough(), pid: 41000 })
    if (args[0] === 'id') {
      setTimeout(() => stdout.write(JSON.stringify({ id: SELF }) + '\n'), 1)
      setTimeout(() => p.emit('exit', 0, null), 20)
      return p
    }
    const cfg = JSON.parse(fs.readFileSync(args[2]!, 'utf8')) as { control: string }
    const server = net.createServer((sock) => {
      sock.setEncoding('utf8')
      sock.on('data', (d: string) => {
        const req = JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }
        ops.push(req.op)
        const answer = req.op === 'network-change' && protocol >= 4 ? { ok: true, refreshed: 2 } : req.op === 'status' ? { ok: true, peers: [] } : { ok: false, error: `unknown op "${req.op}"` }
        sock.end(JSON.stringify(answer) + '\n')
      })
    })
    let alive = true
    Object.assign(p, {
      kill: (sig?: string) => {
        if (alive) { alive = false; server.close(); fs.rmSync(cfg.control, { force: true }); setTimeout(() => p.emit('exit', null, sig ?? 'SIGTERM'), 5) }
        return true
      },
    })
    server.listen(cfg.control, () => stdout.write(JSON.stringify({ event: 'ready', id: SELF, protocol }) + '\n'))
    return p
  }
  return { spawn, ops }
}

async function running(name: string, protocol: number) {
  const dir = path.join(root, name)
  const portFile = path.join(dir, 'daemon.port')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(portFile, '1\n')
  const fake = fakeNet(protocol)
  const s = createNetSupervisor({ spawn: fake.spawn, stateDir: path.join(dir, 'net'), portFile, bin: () => '/fake/walnut-net' })
  open.push(s)
  const r = await s.configure({ relayMode: 'none', members: [] })
  expect(r.running).toBe(true)
  return { s, ops: fake.ops }
}

describe('a network change reaches walnut-net', () => {
  it('a walnut-net of protocol 4 is sent network-change and says how many members it dialled fresh', async () => {
    const { s, ops } = await running('p4', 4)
    expect(await s.networkChange()).toEqual({ sent: true, refreshed: 2 })
    expect(ops).toContain('network-change')
  })

  it('an older walnut-net (protocol 3) is left alone, and none running is not waited for', async () => {
    const { s, ops } = await running('p3', 3)
    expect(await s.networkChange()).toEqual({ sent: false, why: 'walnut-net is older than the network-change op' })
    expect(ops).not.toContain('network-change')
    await s.stopChild()
    // None running answers from its state at once, never by waiting for one to start.
    expect(await s.networkChange()).toEqual({ sent: false, why: 'walnut-net is not running' })
  })

  it('the daemon takes net.recheck under a capability the server checks, beside the host network it needs', () => {
    expect(ADVERTISED_DAEMON_CAPABILITIES).toContain('net-recheck-v1')
    // Without the WebSocket door there is no walnut-net to tell (net-v1 is left out there too).
    expect(DOOR_CAPABILITIES.has('net-recheck-v1')).toBe(true)
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    expect(src).toContain("'net.recheck': hostLocal('net.recheck', () => netSupervisor.networkChange()),")
  })
})
