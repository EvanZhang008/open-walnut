/**
 * walnut-net 0.4.0 can outlive the server that started it (`--lease-secs`, the `hello` and `hold`
 * ops, `running.json`: native/walnut-net/src/instance.rs), and a daemon takes it over across a
 * restart only with the experiment net_survives_restart on (net-adopt.ts; tests/providers/net-adopt.test.ts).
 * Off, which is every daemon unless someone turned it on, the supervisor (net-core.ts) still starts it
 * with `--exit-on-stdin-eof` and no lease, sends none of the lease's ops, and ends it at shutdown, so
 * nothing outlives a server. The walnut-net side of the same promise: native/walnut-net/tests/lease.rs
 * `started_the_way_todays_servers_start_it_nothing_new_is_on`.
 *
 * No walnut-net is needed: the spawn is a stand-in that records what it was given and every op.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { createNetSupervisor, type NetDeps } from '../../src/providers/net-core.js'

const SELF = 'b'.repeat(64)
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wn-net-lease-')))
afterAll(() => { if (root.includes('wn-net-lease-')) fs.rmSync(root, { recursive: true, force: true }) })

describe('the lease stays dormant for today\'s servers', () => {
  it('a server starts walnut-net to end with it, never asks hello or hold, and ends it on stop', async () => {
    const runs: Array<{ args: string[]; opts: SpawnOptions }> = []
    const ops: string[] = []
    const signals: string[] = []
    const spawn: NetDeps['spawn'] = (_cmd, args, opts) => {
      const p = new EventEmitter() as ChildProcess
      const stdout = new PassThrough()
      Object.assign(p, { stdout, stderr: new PassThrough(), stdin: new PassThrough(), pid: 42000 })
      if (args[0] === 'id') {
        setTimeout(() => stdout.write(JSON.stringify({ id: SELF }) + '\n'), 1)
        setTimeout(() => p.emit('exit', 0, null), 20)
        return p
      }
      runs.push({ args: [...args], opts })
      const cfg = JSON.parse(fs.readFileSync(args[2]!, 'utf8')) as { control: string }
      const server = net.createServer((sock) => {
        sock.setEncoding('utf8')
        sock.on('data', (d: string) => {
          const req = JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }
          ops.push(req.op)
          sock.end(JSON.stringify({ ok: true, peers: [] }) + '\n')
        })
      })
      let alive = true
      Object.assign(p, {
        kill: (sig?: string) => {
          signals.push(sig ?? 'SIGTERM')
          if (alive) { alive = false; server.close(); fs.rmSync(cfg.control, { force: true }); setTimeout(() => p.emit('exit', null, sig ?? 'SIGTERM'), 5) }
          return true
        },
      })
      // A 0.4.0 walnut-net says protocol 5 in its ready line.
      server.listen(cfg.control, () => stdout.write(JSON.stringify({ event: 'ready', id: SELF, protocol: 5 }) + '\n'))
      return p
    }
    const dir = path.join(root, 'today')
    const portFile = path.join(dir, 'daemon.port')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(portFile, '1\n')
    const configFile = path.join(dir, 'net', 'config.json')
    const s = createNetSupervisor({ spawn, stateDir: path.join(dir, 'net'), portFile, bin: () => '/fake/walnut-net' })
    const r = await s.configure({ relayMode: 'none', members: [] })
    expect(r.running).toBe(true)
    await s.status()
    await s.networkChange()

    // Started to end with it: stdin a pipe it watches, no lease, not detached.
    expect(runs).toHaveLength(1)
    expect(runs[0].args).toEqual(['run', '--config', configFile, '--exit-on-stdin-eof'])
    expect(runs[0].opts.detached).toBe(false)
    expect((runs[0].opts.stdio as unknown[])[0]).toBe('pipe')
    // Only the ops it always sent: never the lease's.
    expect(ops).not.toContain('hello')
    expect(ops).not.toContain('hold')
    expect(ops).not.toContain('stop')
    // Its stop ends walnut-net, as before.
    await s.stop()
    await vi.waitFor(() => expect(signals).toContain('SIGTERM'))
  })

  it('at daemon start and at its shutdown drain too: today\'s start, no lease op, walnut-net ended', async () => {
    const runs: string[][] = []
    const ops: string[] = []
    const signals: string[] = []
    const spawn: NetDeps['spawn'] = (_cmd, args) => {
      const p = new EventEmitter() as ChildProcess
      const stdout = new PassThrough()
      Object.assign(p, { stdout, stderr: new PassThrough(), stdin: new PassThrough(), pid: 42001 })
      if (args[0] === 'id') {
        setTimeout(() => stdout.write(JSON.stringify({ id: SELF }) + '\n'), 1)
        setTimeout(() => p.emit('exit', 0, null), 20)
        return p
      }
      runs.push([...args])
      const cfg = JSON.parse(fs.readFileSync(args[2]!, 'utf8')) as { control: string }
      const server = net.createServer((sock) => {
        sock.setEncoding('utf8')
        sock.on('data', (d: string) => { ops.push((JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }).op); sock.end(JSON.stringify({ ok: true, peers: [] }) + '\n') })
      })
      Object.assign(p, { kill: (sig?: string) => { signals.push(sig ?? 'SIGTERM'); server.close(); fs.rmSync(cfg.control, { force: true }); setTimeout(() => p.emit('exit', null, sig ?? 'SIGTERM'), 5); return true } })
      server.listen(cfg.control, () => stdout.write(JSON.stringify({ event: 'ready', id: SELF, protocol: 5 }) + '\n'))
      return p
    }
    const dir = path.join(root, 'boot')
    const portFile = path.join(dir, 'daemon.port')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(portFile, '1\n')
    const stateDir = path.join(dir, 'net')
    const first = createNetSupervisor({ spawn, stateDir, portFile, bin: () => '/fake/walnut-net' })
    await first.configure({ relayMode: 'none', members: [] })
    await first.shutdown()
    await vi.waitFor(() => expect(signals).toEqual(['SIGTERM']))
    // The next daemon's start: no look at what runs (no running.json), today's start.
    const next = createNetSupervisor({ spawn, stateDir, portFile, bin: () => '/fake/walnut-net' })
    next.start()
    await vi.waitFor(async () => expect(await next.status()).toMatchObject({ running: true }))
    expect(runs.map((a) => a.at(-1))).toEqual(['--exit-on-stdin-eof', '--exit-on-stdin-eof'])
    expect(ops.filter((o) => ['hello', 'hold', 'stop'].includes(o))).toEqual([])
    expect((await next.status()).leased).toBeUndefined()
    await next.shutdown()
    await vi.waitFor(() => expect(signals).toEqual(['SIGTERM', 'SIGTERM']))
  })
})
