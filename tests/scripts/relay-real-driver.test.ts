/**
 * The Mac shape on another machine (rehearsal (b), scenario `mac-shaped`): the proofs that nobody can dial the
 * candidate (scripts/leader-switch/isolation.ts), the agent's two new operations (`http`, `probeIsolation`), the
 * transport's `unreverse` (the real tunnel red control), and the world's plan for what a Mac dials. The whole scenario
 * runs in the fake-B run (`--real-fake <dir> --only mac-shaped`), recorded in the task's evidence.
 *
 * Nothing here signals a process, writes outside a temp folder, or connects anywhere but this computer's own addresses.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { FakeTransport, SshTransport } from '../../scripts/leader-switch/transport.js'
import { isolationVerdicts, judgeTunnels, sameNumberVerdict, nonLoopbackAddresses, probeIsolation, tryConnect, type DialResult, type MacRemotePlan, type ProbeRecord, type TunnelLog } from '../../scripts/leader-switch/isolation.js'
import { rehearsalListens, runOp } from '../../scripts/leader-switch/machine-ops.js'
import { commitAfterServerGone } from '../../scripts/leader-switch/own-commit.js'

const dirs: string[] = []
const servers: net.Server[] = []
const tmp = (name: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `rr-${name}-`)); dirs.push(d); return d }
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()))
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const listen = (host: string): Promise<net.Server> => new Promise((resolve) => {
  const s = net.createServer((c) => c.destroy())
  servers.push(s)
  s.listen(0, host, () => resolve(s))
})
const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port
const freePort = async () => { const s = await listen('127.0.0.1'); const p = portOf(s); servers.splice(servers.indexOf(s), 1); await new Promise<void>((r) => s.close(() => r())); return p }

describe('tryConnect and the probe that runs on the candidate\'s machine', () => {
  it('says open for a listener and refused for a closed port', async () => {
    const s = await listen('127.0.0.1')
    expect(await tryConnect('127.0.0.1', portOf(s))).toBe('open')
    expect(await tryConnect('127.0.0.1', await freePort())).toBe('refused')
  })
  it('opens nothing for a listener on 127.0.0.1 reached through another address of the machine (127.0.0.2 stands in: a loopback-only socket does not answer it)', async () => {
    const s = await listen('127.0.0.1')
    const r = await probeIsolation({ listening: [portOf(s)], loopbackPorts: [], addresses: ['127.0.0.2'] })
    expect(r.tried).toBe(1)
    expect(r.opened).toEqual([])
    expect(r.inconclusive).toEqual([])
  })
  it('red control: a listener on every interface answers through the other address and is named', async () => {
    const s = await listen('0.0.0.0')
    const r = await probeIsolation({ listening: [portOf(s)], loopbackPorts: [], addresses: ['127.0.0.2'] })
    expect(r.opened).toEqual([`127.0.0.2:${portOf(s)}`])
  })
  it('a port that must not listen on the loopback: nothing there is fine, a listener there is named', async () => {
    const quiet = await freePort()
    const taken = portOf(await listen('127.0.0.1'))
    const r = await probeIsolation({ listening: [], loopbackPorts: [quiet, taken], addresses: [] })
    expect(r.tried).toBe(2)
    expect(r.opened).toEqual([`127.0.0.1:${taken}`])
  })
  it('the agent runs it by name (the operation the driver sends) and the addresses it reads are never loopback', async () => {
    const s = await listen('127.0.0.1')
    const r = await runOp('probeIsolation', [{ listening: [portOf(s)], loopbackPorts: [] }])
    expect(r.opened).toEqual([])
    for (const a of nonLoopbackAddresses()) expect(a.startsWith('127.')).toBe(false)
    expect(r.addresses).toEqual(nonLoopbackAddresses())
  })
})

describe('the tunnels against the plan (judgeTunnels)', () => {
  const plan: MacRemotePlan = {
    reverse: [{ port: 41001, what: 'the companion\'s TLS front' }, { port: 41002, what: 'the companion\'s plain door' }, { port: 41003, what: 'the link to A\'s daemon' }, { port: 41004, what: 'the link to H\'s daemon' }, { port: 41005, what: 'A\'s door for hosts' }],
    forbidden: [{ port: 42001, what: 'w-a\'s TLS front' }, { port: 42002, what: 'w-h\'s TLS front' }, { port: 42003, what: 'w-b\'s TLS front' }, { port: 42004, what: 'B\'s server' }],
  }
  const good: TunnelLog = { forward: [43001, 43002], reverse: [41001, 41002, 41003, 41004, 41005], daemonPorts: [43001, 43002] }
  it('is silent for exactly the plan: B\'s daemon (as it moves) forwarded, the five ports a Mac dials reversed', () => {
    expect(judgeTunnels(good, plan)).toEqual([])
  })
  it('red controls: an extra -L, an extra -R, a missing -R, and each forbidden port either way', () => {
    expect(judgeTunnels({ ...good, forward: [43001, 44000] }, plan).join()).toMatch(/a -L to 44000/)
    expect(judgeTunnels({ ...good, reverse: [...good.reverse, 44001] }, plan).join()).toMatch(/a -R for 44001/)
    expect(judgeTunnels({ ...good, reverse: good.reverse.slice(1) }, plan).join()).toMatch(/no -R for 41001 \(the companion's TLS front\)/)
    for (const f of plan.forbidden) {
      expect(judgeTunnels({ ...good, reverse: [...good.reverse, f.port] }, plan).join()).toContain(`${f.what} (${f.port}) is reachable from B (-R)`)
      expect(judgeTunnels({ ...good, forward: [...good.forward, f.port], daemonPorts: [...good.daemonPorts, f.port] }, plan).join()).toContain(`${f.what} (${f.port}) is forwarded to B (-L)`)
    }
  })
})

describe('the checks a run prints (isolationVerdicts)', () => {
  const plan: MacRemotePlan = { reverse: [{ port: 1, what: 'k' }], forbidden: [{ port: 2, what: 'w-a' }] }
  const tunnels: TunnelLog = { forward: [9], reverse: [1], daemonPorts: [9], local: [{ port: 9, here: 40009 }], belowEphemeral: 32768 }
  const probe = (label: string, o: { opened?: string[]; inconclusive?: string[]; addresses?: string[]; tried?: number; dialHere?: DialResult | null } = {}): ProbeRecord => ({
    label, at: 'now', dialHere: o.dialHere === undefined ? 'refused' : o.dialHere,
    result: { addresses: o.addresses ?? ['10.0.0.5'], tried: o.tried ?? 4, opened: o.opened ?? [], inconclusive: o.inconclusive ?? [] },
  })
  const three = [probe('after the setup'), probe('B leads'), probe('the end')]
  const run = (over: Partial<Parameters<typeof isolationVerdicts>[0]> = {}) => isolationVerdicts({ label: 'ssh olddev', real: true, tunnels, plan, probes: three, bServerPort: 7, ...over })
  it('passes when the tunnels are the plan, three probes opened nothing, and every dial from here was refused', () => {
    const v = run()
    expect(v.map((x) => x.ok)).toEqual([true, true, true])
    expect(sameNumberVerdict(tunnels, { tunnelsBind: true })).toMatchObject({ ok: true, detail: 'forward 9 here 40009; reverse 1, all below 32768' })
    expect(v[1]!.detail).toMatch(/3 probes, 12 connects, through 10\.0\.0\.5: none opened/)
    expect(v[2]!.detail).toMatch(/3 of 3 probes made the dial/)
  })
  it('red controls: a probe that opened, an inconclusive connect, too few probes, a tunnel off the plan', () => {
    const open = run({ probes: [probe('a', { opened: ['10.0.0.5:5555'] }), probe('b'), probe('c')] })
    expect(open[1]).toMatchObject({ ok: false })
    expect(open[1]!.detail).toMatch(/^opened .*: 10\.0\.0\.5:5555 \(a\)$/)
    expect(run({ probes: [probe('a', { inconclusive: ['10.0.0.5:5 (error EMFILE)'] }), probe('b'), probe('c')] })[1]!.detail).toMatch(/^inconclusive: .*EMFILE/)
    expect(run({ probes: three.slice(0, 2) })[1]!.ok).toBe(false)
    expect(run({ tunnels: { ...tunnels, reverse: [1, 2] } })[0]!.ok).toBe(false)
  })
  it('a probe that had no address of the machine to connect through proves nothing on a real transport (and is no failure on the fake one, which makes none)', () => {
    const none = [probe('a', { addresses: [], tried: 0 }), probe('b'), probe('c')]
    expect(run({ probes: none })[1]).toMatchObject({ ok: false, detail: 'no address of the machine to connect through in: a' })
    expect(run({ probes: none.map((p) => ({ ...p, dialHere: null })), real: false })[1]!.ok).toBe(true)
  })
  it('red controls: a dial from here that opened, a probe made without the dial, fewer than three dials', () => {
    const bad = run({ probes: [probe('a'), probe('B leads', { dialHere: 'open' }), probe('c')] })
    expect(bad[2]).toMatchObject({ ok: false, detail: 'answered (B leads)' })
    expect(run({ probes: [probe('a'), probe('b'), probe('c', { dialHere: null })] })[2]!.ok).toBe(false)
    expect(run({ probes: three.slice(0, 2) })[2]!.ok).toBe(false)
  })
  it('makes no dial-from-here check where none were made (the fake transport: both machines are one loopback)', () => {
    expect(run({ real: false, probes: three.map((p) => ({ ...p, dialHere: null })) }).length).toBe(2)
  })
  it('red: the c509f8 shapes, a forward bound here under B\'s own number or with no port of its own recorded, and a reverse of a port inside an ephemeral range, each fail (the fake Mac\'s S0 prints the same check)', () => {
    const last = (t: TunnelLog) => sameNumberVerdict(t, { tunnelsBind: true })!
    // Run c509f8: B's daemon took 53092 on the Mac; the old forward listened at 53092 here and recorded no port of its own.
    expect(last({ ...tunnels, forward: [53092], daemonPorts: [53092], local: [] })).toMatchObject({ ok: false, detail: expect.stringMatching(/^forward 53092: no port of this computer is recorded/) })
    expect(last({ ...tunnels, forward: [53092], daemonPorts: [53092], local: [{ port: 53092, here: 53092 }] })).toMatchObject({ ok: false, detail: expect.stringMatching(/^forward 53092: listens here under B's own number 53092/) })
    const { local: _l, belowEphemeral: _b, ...old } = tunnels
    expect(last({ ...old, forward: [9] }).ok).toBe(false)
    // A reverse at a port this computer's OS picked (inside both ephemeral ranges) binds that number on B.
    expect(last({ ...tunnels, reverse: [50123] })).toMatchObject({ ok: false, detail: expect.stringMatching(/^reverse 50123: B binds this computer's number 50123, which is not below both ephemeral ranges \(from 32768\)/) })
    expect(last({ ...tunnels, belowEphemeral: null }).ok).toBe(false)
    // The same number is safe below both ephemeral ranges (B's server of the one-ssh shape, a port the run chose).
    expect(last({ ...tunnels, forward: [9, 4803], local: [{ port: 9, here: 40009 }, { port: 4803, here: 4803 }] }).ok).toBe(true)
  })
  it('red: the pure fake (FakeTransport: one loopback, no tunnel stand-in) binds nothing, so it has no same-number check; every transport that binds a link has it', () => {
    // What --real-fake --only mac-shaped records: a forward "here" under B's own number (one loopback: B's port is this port) and the
    // world's reverses, with no ephemeral range read. Nothing listens for them, so no number can clash.
    const pure: TunnelLog = { forward: [53092], reverse: [50123], daemonPorts: [53092], local: [{ port: 53092, here: 53092 }], belowEphemeral: null }
    expect(new FakeTransport().tunnelsBind).toBe(false)
    expect(sameNumberVerdict(pure, new FakeTransport())).toBeNull()
    const ssh = new SshTransport({ host: 'h', socket: path.join(os.tmpdir(), 'nosuch', 'm.sock') })
    expect(ssh.tunnelsBind).toBe(true)
    expect(sameNumberVerdict(pure, ssh)).toMatchObject({ ok: false })
  })
})

describe('the agent\'s http operation: B\'s API is reached through it, never through a tunnel', () => {
  async function server(): Promise<{ port: number; seen: Array<{ method: string; url: string; body: string; header: string | undefined }> }> {
    const seen: Array<{ method: string; url: string; body: string; header: string | undefined }> = []
    const s = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => { body += d })
      req.on('end', () => { seen.push({ method: req.method!, url: req.url!, body, header: req.headers['x-walnut-op-id'] as string | undefined }); res.setHeader('x-answer', 'yes'); res.statusCode = 201; res.end(JSON.stringify({ ok: true })) })
    })
    servers.push(s)
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
    return { port: (s.address() as net.AddressInfo).port, seen }
  }
  it('makes the request on the loopback of the machine it runs on and returns the status, the headers and the body text', async () => {
    const srv = await server()
    const r = await runOp('http', [{ port: srv.port, method: 'POST', path: '/api/x?y=1', headers: { 'content-type': 'application/json', 'x-walnut-op-id': 'op1' }, body: '{"a":1}' }])
    expect(r.status).toBe(201)
    expect(JSON.parse(r.body)).toEqual({ ok: true })
    expect(Object.fromEntries(r.headers)['x-answer']).toBe('yes')
    expect(srv.seen).toEqual([{ method: 'POST', url: '/api/x?y=1', body: '{"a":1}', header: 'op1' }])
  })
  it('refuses a port that is not a port, a path that is not a path on that machine, and a method it does not use', async () => {
    for (const bad of [{ port: 0, path: '/a' }, { port: 70000, path: '/a' }, { port: 1.5, path: '/a' }, { port: 80, path: 'http://other.example/a' }, { port: 80, path: '//other.example/a' }, { port: 80, path: 'a' }, { port: 80, path: '/a', method: 'TRACE' }]) {
      await expect(runOp('http', [{ method: 'GET', ...bad }])).rejects.toThrow(/refused/)
    }
  })
  it('a connection that fails is an error (what the driver\'s fetch did), not an answer', async () => {
    await expect(runOp('http', [{ port: await freePort(), method: 'GET', path: '/api/leader/status', timeoutMs: 2_000 }])).rejects.toThrow()
  })
  it('does not follow a redirect: it would leave the server it was asked of', async () => {
    const s = http.createServer((_req, res) => { res.statusCode = 302; res.setHeader('location', 'http://other.example/x'); res.end() })
    servers.push(s)
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
    const r = await runOp('http', [{ port: (s.address() as net.AddressInfo).port, method: 'GET', path: '/a' }])
    expect(r.status).toBe(302)
    expect(Object.fromEntries(r.headers).location).toBe('http://other.example/x')
  })
})

describe('on another machine the agent asks only the ports of the rehearsal (rehearsalListens)', () => {
  it('says yes for a port a process under the root listens on and no for any other, a port of this test included', async () => {
    const root = fs.realpathSync(tmp('root'))
    const port = await freePort()
    // A process whose cwd is the root, listening on its loopback: the shape of B's server.
    const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${port}, '127.0.0.1')`], { cwd: root, stdio: 'ignore' })
    try {
      const start = Date.now()
      while (!rehearsalListens(root, port)) { if (Date.now() - start > 10_000) throw new Error('the child never listened'); await new Promise((r) => setTimeout(r, 50)) }
      expect(rehearsalListens(root, port)).toBe(true)
      // This test's own listener is no process of the root.
      const other = portOf(await listen('127.0.0.1'))
      expect(rehearsalListens(root, other)).toBe(false)
      expect(rehearsalListens(tmp('empty'), port)).toBe(false)
    } finally { child.kill('SIGKILL') }
  })
})

describe('SshTransport.unreverse: the real tunnel red control cuts B\'s way to one port of this computer and puts it back', () => {
  function master() {
    const calls: string[][] = []
    const spawnSsh = (args: string[]) => { calls.push(args); return spawn('/bin/sh', ['-c', 'exit 0'], { stdio: ['pipe', 'pipe', 'pipe'] }) }
    return { calls, spawnSsh }
  }
  const setup = () => { const dir = tmp('un'); fs.chmodSync(dir, 0o700); return { dir, socket: path.join(dir, 'm') } }
  it('cancels exactly the -R it asked for, closes its relay and removes its socket; reverse again asks for the same spec; close cancels it once', async () => {
    const { dir, socket } = setup()
    const m = master()
    const t = new SshTransport({ host: 'olddev', socket, spawnSsh: m.spawnSsh })
    const svc = await listen('127.0.0.1')
    const P = portOf(svc)
    await t.reverse(P)
    const spec = `127.0.0.1:${P}:${dir}/r-${P}.sock`
    expect(m.calls.at(-1)).toEqual([...t.clientArgs(), '-O', 'forward', '-R', spec, 'olddev'])
    expect(fs.existsSync(`${dir}/r-${P}.sock`)).toBe(true)
    await t.unreverse(P)
    expect(m.calls.at(-1)).toEqual([...t.clientArgs(), '-O', 'cancel', '-R', spec, 'olddev'])
    expect(fs.existsSync(`${dir}/r-${P}.sock`)).toBe(false)
    // Cutting what is not open asks the master for nothing.
    const n = m.calls.length
    await t.unreverse(P)
    expect(m.calls.length).toBe(n)
    await t.reverse(P)
    expect(m.calls.at(-1)).toEqual([...t.clientArgs(), '-O', 'forward', '-R', spec, 'olddev'])
    await t.close()
    expect(m.calls.filter((c) => c.includes('cancel') && c.includes('-R')).length).toBe(2)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

describe('the commit against the old leader\'s end on two clocks (own-commit.ts commitAfterServerGone)', () => {
  const mayAct = (t: number) => [{ machine: 'machine-b', record: 31, t, at: new Date(t).toISOString() }] as unknown as Parameters<typeof commitAfterServerGone>[0]['mayAct']
  const base = { machine: 'machine-b', handover: 30, goneSeenAt: 1_000_000 }
  const clock = { offsetMs: 250, boundMs: 2, said: 'ssh olddev: offset 250 ms' }
  it('passes when B\'s commit, taken to this computer\'s clock by the measured offset, is after the end by more than the bound', () => {
    // B's clock reads 250 ms ahead: its commit at 1_001_250 is 1_001_000 here, 1000 ms after the end.
    const r = commitAfterServerGone({ ...base, mayAct: mayAct(1_001_250), oneClock: false, clock })
    expect(r.ok).toBe(true)
    expect(r.why).toMatch(/1000\.0 ms after on this computer's clock \(bound 2\.0 ms/)
  })
  it('red controls: a commit before the end, one inside the bound, the old answer with no clock, and a server never seen gone', () => {
    expect(commitAfterServerGone({ ...base, mayAct: mayAct(1_000_100), oneClock: false, clock }).ok).toBe(false)
    const inside = commitAfterServerGone({ ...base, mayAct: mayAct(1_000_251), oneClock: false, clock })
    expect(inside.ok).toBe(false)
    expect(inside.why).toMatch(/within the clocks' bound of 2\.0 ms: the order cannot be told/)
    expect(commitAfterServerGone({ ...base, mayAct: mayAct(1_001_250), oneClock: false }).why).toMatch(/their clocks cannot order/)
    expect(commitAfterServerGone({ ...base, goneSeenAt: null, mayAct: mayAct(1_001_250), oneClock: false, clock }).ok).toBe(false)
  })
  it('on one clock it reads as before', () => {
    expect(commitAfterServerGone({ ...base, mayAct: mayAct(1_000_500), oneClock: true }).ok).toBe(true)
    expect(commitAfterServerGone({ ...base, mayAct: mayAct(999_999), oneClock: true }).ok).toBe(false)
  })
})
