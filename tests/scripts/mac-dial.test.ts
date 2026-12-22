/**
 * The Mac's dial-in transport (scripts/leader-switch/mac-dial.ts, machine-agent.ts `--dial`): the plan's checks, the only two
 * tunnel changes an agent may ask of the ssh master, and, over a real unix socket and a real agent process, the hello, the
 * token, and the agent's operations. The ssh master itself is replaced by a stand-in program that records its arguments;
 * that a real master carries these bytes is shown only by the first dry run on a Mac (design/mac-step-commands.md).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { AGENT_ERRORS } from '../../scripts/leader-switch/mac-codes.js'
import { AgentIO } from '../../scripts/leader-switch/machine-io.js'
import { daemonLockPort, DAEMON_LOCK_PORT_BASE, DAEMON_LOCK_PORT_SPAN } from '../../src/providers/daemon-instance-lock.js'
import { FakeTransport } from '../../scripts/leader-switch/transport.js'
import { agentEnvFor, agentSocket, DialTransport, dialDriver, fixedRange, forwardSocket, judgePlan, judgePlanPorts, PLAN_FLOOR, macReversePorts, masterArgs, parseEphemeralRange, pickFixedPort, sshReversePorts, pickServerPorts, reverseProblem, planRange, portAllowed, portsOutsidePlan, rangeUncovered, runLockPort, masterSocket, reverseSocket, tunnelCommand, validateTunnelSpec, type DialPlan } from '../../scripts/leader-switch/mac-dial.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c() })
const tmp = (n: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `md-${n}-`))); cleanups.push(() => fs.rmSync(d, { recursive: true, force: true })); return d }

const plan = (over: Partial<DialPlan> = {}): DialPlan => ({ run: 'ab12cd', root: '/private/tmp/wrb-ab12cd', sd: '/home/u/s', cd: 'clouddev', control: 24680, range: [30000, 65535], fixed: [30000, 32767], never: [3456, 3457, 3491], ...over })

describe('agentEnvFor: the Mac shape runs ps from its root and the server\'s stall recorder off', () => {
  it('red: the Mac shape records the pid of each lsof of the rehearsal\'s own checks in the root (Mac run c7a0ba), another machine not', () => {
    expect(agentEnvFor('/private/tmp/wrb-1', true).WALNUT_REHEARSAL_CHECK_PIDS).toBe('/private/tmp/wrb-1/run/check-pids')
    expect(agentEnvFor('/tmp/f/b2b-real', false, true).WALNUT_REHEARSAL_CHECK_PIDS).toBe('/tmp/f/b2b-real/run/check-pids')
    expect(agentEnvFor('/tmp/f/b2b-real', false)).not.toHaveProperty('WALNUT_REHEARSAL_CHECK_PIDS')
  })
  it('names the root\'s ps and turns the stall recorder off for the Mac and the fake Mac, not for another machine', () => {
    expect(agentEnvFor('/private/tmp/wrb-1', true)).toMatchObject({ WALNUT_PS_PROGRAM: '/private/tmp/wrb-1/psbin/ps', WALNUT_STALL_RECORDER: '0', PATH: '/private/tmp/wrb-1/bin:/usr/bin:/bin' })
    expect(agentEnvFor('/tmp/f/b2b-real', false, true)).toMatchObject({ WALNUT_PS_PROGRAM: '/tmp/f/b2b-real/psbin/ps', WALNUT_STALL_RECORDER: '0' })
    expect(agentEnvFor('/tmp/f/b2b-real', false)).not.toHaveProperty('WALNUT_PS_PROGRAM')
  })
})

describe('judgePlan', () => {
  it('accepts a good plan', () => { expect(judgePlan(plan())).toBeNull() })
  it.each([
    ['a socket path over 103 bytes', { sd: `/home/u/${'d'.repeat(90)}` }, /at most 103/],
    ['a control port that is the production\'s', { control: 3456 }, /control port/],
    ['a control port inside the range', { control: 40000 }, /inside the tunnel range/],
    ['a range that holds 3456', { range: [3000, 4000] as [number, number] }, /range/],
    ['a root outside /private/tmp', { root: '/Users/sam/x' }, /\/private\/tmp/],
    ['an alias with a space or a dash-option shape', { cd: '-oProxyCommand=x y' }, /plain/],
  ])('refuses %s', (_n, over, re) => { expect(judgePlan(plan(over))).toMatch(re) })
})

describe('the master and its tunnel changes', () => {
  it('the master carries the control tunnel only, strict host keys, batch mode, no known_hosts update, no agent or X11 forwarding', () => {
    const a = masterArgs(plan()).join(' ')
    expect(a).toContain('-M -N -S /private/tmp/wrb-ab12cd/run/c')
    expect(a).toContain('-L 127.0.0.1:24680:/home/u/s/ag-ab12cd.sock')
    for (const o of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'ForwardAgent=no', 'ForwardX11=no', 'ExitOnForwardFailure=yes']) expect(a).toContain(o)
    expect(a.match(/ -[LR] /g)).toHaveLength(1)
  })
  const p = plan()
  it('accepts exactly the two forms a run uses, for a port in the range', () => {
    expect(validateTunnelSpec(p, 'forward', ['-L', `127.0.0.1:40001:${reverseSocket(p, 40001)}`])).toBeNull()
    expect(validateTunnelSpec(p, 'cancel', ['-R', `${forwardSocket(p, 40002)}:127.0.0.1:40002`])).toBeNull()
  })
  it.each([
    ['an operation that is not forward or cancel', 'exit', ['-L', 'x'], /not forward or cancel/],
    ['a dynamic or other flag', 'forward', ['-D', '1080'], /only -L and -R/],
    ['a bind to every interface', 'forward', ['-L', `0.0.0.0:40001:${reverseSocket(p, 40001)}`], /not 127\.0\.0\.1/],
    ['the production\'s port', 'forward', ['-L', `127.0.0.1:3456:${reverseSocket(p, 3456)}`], /outside the plan's range/],
    ['the control port', 'forward', ['-L', `127.0.0.1:24680:${reverseSocket(p, 24680)}`], /outside the plan's range/],
    ['a port outside the range', 'forward', ['-L', `127.0.0.1:20001:${reverseSocket(p, 20001)}`], /outside the plan's range/],
    ['the first real run\'s A port 4822 (below the plan\'s floor)', 'forward', ['-L', `127.0.0.1:4822:${reverseSocket(p, 4822)}`], /outside the plan's range 30000 to 65535/],
    ['a port right below the floor', 'cancel', ['-R', `${forwardSocket(p, 29999)}:127.0.0.1:29999`], /outside the plan's range 30000 to 65535/],
    ['a socket that is not the plan\'s for that port', 'forward', ['-L', '127.0.0.1:40001:/etc/passwd'], /the socket must be/],
    ['a -R to a host and port instead of the plan\'s socket', 'forward', ['-R', '9000:127.0.0.1:40001'], /the socket must be/],
    ['an extra word (a second option smuggled in one value)', 'forward', ['-L', `127.0.0.1:40001:${reverseSocket(p, 40001)} -D 1`], /the socket must be/],
    ['three words', 'forward', ['-L', 'a', 'b'], /exactly one/],
  ])('refuses %s', (_n, op, spec, re) => { expect(validateTunnelSpec(p, op, spec)).toMatch(re) })
  it('the command is /usr/bin/ssh with no config, talking to the master\'s control socket (the test stand-in only under the test flag)', () => {
    const c = tunnelCommand(p, 'forward', ['-L', `127.0.0.1:40001:${reverseSocket(p, 40001)}`])
    expect(c.file).toBe('/usr/bin/ssh')
    expect(c.args.slice(0, 5)).toEqual(['-F', '/dev/null', '-S', masterSocket(p), '-O'])
    expect(c.args.at(-1)).toBe('clouddev')
    expect(() => tunnelCommand(p, 'forward', ['-D', '1'])).toThrow(/tunnel refused/)
    const old = { t: process.env.WALNUT_REHEARSAL_TEST, s: process.env.WALNUT_REHEARSAL_SSH }
    process.env.WALNUT_REHEARSAL_SSH = '/tmp/evil'
    delete process.env.WALNUT_REHEARSAL_TEST
    try { expect(tunnelCommand(p, 'cancel', ['-R', `${forwardSocket(p, 40002)}:127.0.0.1:40002`]).file).toBe('/usr/bin/ssh') } finally { if (old.s === undefined) delete process.env.WALNUT_REHEARSAL_SSH; else process.env.WALNUT_REHEARSAL_SSH = old.s; if (old.t !== undefined) process.env.WALNUT_REHEARSAL_TEST = old.t }
  })
})

describe('dialDriver (the agent\'s end)', () => {
  it('refuses an address that is not loopback, before connecting', async () => {
    await expect(dialDriver('10.0.0.5:4000', 't')).rejects.toThrow(/loopback only/)
    await expect(dialDriver('localhost:4000', 't')).rejects.toThrow(/loopback only/)
  })
  it('gives up after its wait, saying where it dialed', async () => { await expect(dialDriver('127.0.0.1:1', 't', { waitMs: 50 })).rejects.toThrow(/no dial to 127\.0\.0\.1:1/) })
})

/** A root of the agent with its staged files, the plan and a stand-in ssh that records its arguments. */
function agentWorld() {
  const R = tmp('root')
  const sd = tmp('sd')
  fs.chmodSync(sd, 0o700)
  for (const d of ['run', 'tmp', 'machine', 'bin']) fs.mkdirSync(path.join(R, d), { recursive: true })
  const control = 20000 + Math.floor(Math.random() * 9000)
  const pl = plan({ root: R.startsWith('/private/tmp/') ? R : '/private/tmp/wrb-test-x', sd, control })
  const token = 'tok-' + Math.random().toString(36).slice(2)
  fs.writeFileSync(path.join(R, 'run', 'token'), `${token}\n`, { mode: 0o600 })
  fs.writeFileSync(path.join(R, 'run', 'plan.json'), JSON.stringify(pl))
  const log = path.join(R, 'ssh.log')
  const ssh = path.join(R, 'bin', 'fake-ssh')
  fs.writeFileSync(ssh, `#!/bin/sh\necho "$@" >> ${log}\nexit 0\n`, { mode: 0o755 })
  const env = { ...agentEnvFor(R, false), PATH: process.env.PATH ?? '', WALNUT_REHEARSAL_TEST: '1', WALNUT_REHEARSAL_SSH: ssh }
  return { R, sd, control, pl, token, log, env }
}
function startAgent(w: ReturnType<typeof agentWorld>, token?: string): ChildProcess {
  if (token) fs.writeFileSync(path.join(w.R, 'run', 'token'), `${token}\n`)
  const child = spawn(process.execPath, ['scripts/leader-switch/machine-agent.ts', '--dial', `127.0.0.1:${w.control}`, '--token-file', path.join(w.R, 'run', 'token')], { cwd: REPO, env: w.env, stdio: ['ignore', 'pipe', 'pipe'] })
  cleanups.push(() => { child.kill('SIGKILL') })
  return child
}

describe('the dial-in transport with a real agent over a real unix socket', () => {
  it('the agent dials, says hello with the token, and answers ping, the whitelisted watch, addresses and a validated tunnel change', async () => {
    const w = agentWorld()
    const logs: string[] = []
    const t = new DialTransport({ plan: w.pl, token: w.token, log: (s) => logs.push(s), fakeControlRelay: true })
    cleanups.push(() => t.close())
    await t.listen()
    expect((fs.statSync(agentSocket(w.pl)).mode & 0o777).toString(8)).toBe('600')
    const child = startAgent(w)
    const io = new AgentIO('mac', t.spawn('agent') as never)
    t.attach(io)
    const hello = await io.hello
    expect(hello.repo).toBe(REPO)
    expect(logs.join('\n')).toContain('the agent on the Mac connected')

    expect((await t.sh('true')).code).toBe(0)
    expect(typeof (await io.op('ping'))).toBe('number')
    // The Mac's processes are judged by the agent's watch there: no operation returns its process list, and no shell script runs here.
    expect((await t.sh('@op:snapshot.sh', { args: [w.R] })).code).toBe(2)
    await expect(io.op('snapshot' as never)).rejects.toThrow(/^snapshot on mac: refused-unclassified$/)
    await expect(io.op('dialogs' as never)).rejects.toThrow(/^dialogs on mac: refused-unclassified$/)
    // The real Mac's watch needs the GO gate in the root, with the sha256 of the facts clouddev judged.
    await expect(io.op('watchStart', { gateSha256: 'a'.repeat(64) })).rejects.toThrow(/^watchStart on mac: gate-missing$/)
    fs.writeFileSync(path.join(w.R, 'run', 'gate.txt'), '@@ uname\nDarwin arm64\n')
    await expect(io.op('watchStart', { gateSha256: 'a'.repeat(64) })).rejects.toThrow(/^watchStart on mac: gate-mismatch$/)
    const start = await io.op('watchStart', { also: [REPO] })
    expect(Object.keys(start).sort()).toEqual(['kind', 'procs'])
    expect(start.kind).toBe('same')
    expect(Object.keys(await io.op('watchSample')).sort()).toEqual(['kind', 'procs'])
    expect(Array.isArray(await io.op('dialogWatch'))).toBe(true)
    expect(Array.isArray(await io.op('addresses'))).toBe(true)
    // A read outside the root, and a pid that is no process of the run, are refused; listeners come back by pid and address only.
    await expect(io.op('text', '/etc/hostname')).rejects.toThrow(/^text on mac: refused-outside-root$/)
    await expect(io.op('processesIn', [w.R, os.homedir()])).rejects.toThrow(/^processesIn on mac: refused-outside-root$/)
    await expect(io.op('procInfo', 1)).rejects.toThrow(/^procInfo on mac: refused-pid$/)
    // The root's run/ folder stays on the Mac; any other file of the root is read.
    await expect(io.op('text', path.join(w.R, 'run', 'gate.txt'))).rejects.toThrow(/^text on mac: refused-outside-root$/)
    fs.writeFileSync(path.join(w.R, 'machine', 'note'), 'a note\n')
    expect(await io.op('text', path.join(w.R, 'machine', 'note'))).toBe('a note\n')
    // Each refusal's full text is in the root, for the person at the Mac.
    const errors = fs.readFileSync(path.join(w.R, AGENT_ERRORS), 'utf8')
    expect(errors).toContain('/etc/hostname')
    expect(errors).toContain('in no class of agent-dial-policy.ts')
    expect(fs.statSync(path.join(w.R, AGENT_ERRORS)).mode & 0o777).toBe(0o600)
    for (const l of await io.op('listenersUnder', w.R)) expect(Object.keys(l).sort()).toEqual(['addr', 'pid'])
    // Any other shell script is not run from here.
    expect(await t.sh('echo hi')).toMatchObject({ code: 2 })

    // A reverse tunnel: the master gets `-O forward -L 127.0.0.1:P:<socket>`; a refused spec never reaches ssh.
    await t.reverse(31001)
    const here = await t.forward(41002)
    // This computer's end of the forward is a port of its own pick, never B's 41002 (run c509f8).
    expect(here).not.toBe(41002)
    expect(here).toBeGreaterThan(0)
    await expect(io.op('tunnel', 'forward', ['-L', `127.0.0.1:3456:${reverseSocket(w.pl, 3456)}`])).rejects.toThrow(/^tunnel on mac: tunnel-refused$/)
    await t.unreverse(31001)
    await t.unforward(41002)
    const calls = fs.readFileSync(w.log, 'utf8').trim().split('\n')
    expect(calls).toEqual([
      `-F /dev/null -S ${masterSocket(w.pl)} -O forward -L 127.0.0.1:31001:${reverseSocket(w.pl, 31001)} clouddev`,
      `-F /dev/null -S ${masterSocket(w.pl)} -O forward -R ${forwardSocket(w.pl, 41002)}:127.0.0.1:41002 clouddev`,
      `-F /dev/null -S ${masterSocket(w.pl)} -O cancel -L 127.0.0.1:31001:${reverseSocket(w.pl, 31001)} clouddev`,
      `-F /dev/null -S ${masterSocket(w.pl)} -O cancel -R ${forwardSocket(w.pl, 41002)}:127.0.0.1:41002 clouddev`,
    ])
    await io.close(5_000)
    child.kill('SIGKILL')
  }, 60_000)

  it('red: an agent with a wrong token is dropped and the transport never sees an agent', async () => {
    const w = agentWorld()
    const t = new DialTransport({ plan: w.pl, token: w.token, fakeControlRelay: true })
    cleanups.push(() => t.close())
    await t.listen()
    const sock = await new Promise<net.Socket>((res, rej) => { const s = net.connect({ host: '127.0.0.1', port: w.control }, () => res(s)); s.once('error', rej) })
    sock.write('HELLO not-the-token\n')
    await new Promise<void>((res) => sock.once('close', () => res()))
    expect(t.rejected.join(' ')).toMatch(/wrong hello/)
    expect(t.rejected.join(' ')).not.toContain(w.token)
  })

  it('red: a second dial while the first agent is connected is refused, and the first keeps working', async () => {
    const w = agentWorld()
    const t = new DialTransport({ plan: w.pl, token: w.token, fakeControlRelay: true })
    cleanups.push(() => t.close())
    await t.listen()
    const child = startAgent(w)
    const io = new AgentIO('mac', t.spawn('agent') as never)
    t.attach(io)
    await io.hello
    const second = await new Promise<net.Socket>((res, rej) => { const s = net.connect({ host: '127.0.0.1', port: w.control }, () => res(s)); s.once('error', rej) })
    second.write(`HELLO ${w.token}\n`)
    await new Promise<void>((res) => second.once('close', () => res()))
    expect(t.rejected.join(' ')).toMatch(/second dial/)
    expect(typeof (await io.op('ping'))).toBe('number')
    await io.close(5_000)
    child.kill('SIGKILL')
  }, 60_000)

  it('red: an agent told to dial any port but the plan\'s control port (the production\'s 3456, say) exits without dialing', async () => {
    const w = agentWorld()
    const child = spawn(process.execPath, ['scripts/leader-switch/machine-agent.ts', '--dial', '127.0.0.1:3456', '--token-file', path.join(w.R, 'run', 'token')], { cwd: REPO, env: w.env, stdio: ['ignore', 'pipe', 'pipe'] })
    cleanups.push(() => { child.kill('SIGKILL') })
    let err = ''
    child.stderr.on('data', (d) => { err += String(d) })
    const code = await new Promise<number | null>((res) => child.once('exit', res))
    expect(code).toBe(2)
    expect(err).toMatch(/is not the plan's control port/)
  }, 30_000)

  it('a world path shorter than 103 bytes is required: a longer shared folder is refused when the transport is made (the fake too), not at the first tunnel', () => {
    const w = agentWorld()
    const long = path.join(w.sd, 'x'.repeat(90))
    expect(() => new DialTransport({ plan: { ...w.pl, sd: long }, token: w.token, inner: { sh: async () => ({ code: 0, out: '', err: '' }), close: async () => {} } as never })).toThrow(/at most 103/)
  })
})

describe('the fake Mac refuses what the real agent refuses (the first real run died at a port the fake let through, 2026-12-05)', () => {
  const fakeOf = (over: Partial<DialPlan> = {}) => new DialTransport({ plan: plan({ root: '/tmp/fake-root-here', sd: tmp('fk'), ...over }), token: 't', inner: new FakeTransport() })
  it.each([
    ['A\'s fixed port 4822, below the range (the real run\'s refusal)', 4822],
    ['the production\'s port', 3456],
    ['the control port', 24680],
    ['a port right below the plan\'s floor', 29999],
  ])('reverse and forward of %s are refused with the real agent\'s words', async (_n, port) => {
    const t = fakeOf()
    await expect(t.reverse(port)).rejects.toThrow(/tunnel refused: -L 127\.0\.0\.1:\d+:.*outside the plan's range 30000 to 65535 or is the production's/)
    await expect(t.forward(port)).rejects.toThrow(/tunnel refused: -R .*outside the plan's range/)
  })
  it('a port in the range goes through (a reverse in the plan\'s fixed ports), and so do the closes of it', async () => {
    const t = fakeOf()
    const b = net.createServer((s) => s.end('b'))
    await new Promise<void>((r) => b.listen(0, '127.0.0.1', () => r()))
    cleanups.push(() => new Promise<void>((r) => b.close(() => r())))
    const P = (b.address() as net.AddressInfo).port
    await t.reverse(30001); await t.forward(P); await t.unreverse(30001); await t.unforward(P)
    await t.close()
  })
  it('red: the fake\'s forward listens here for real at a port of its own pick that reaches B\'s port, never at B\'s number, which B itself holds on the one loopback (run c509f8\'s EADDRINUSE would be every S0\'s)', async () => {
    const t = fakeOf()
    cleanups.push(() => t.close())
    // B's daemon on the fake Mac: a listener of this computer at the port its listen(0) took.
    const b = net.createServer((s) => s.end('from B'))
    await new Promise<void>((r) => b.listen(0, '127.0.0.1', () => r()))
    cleanups.push(() => new Promise<void>((r) => b.close(() => r())))
    const P = (b.address() as net.AddressInfo).port
    const here = await t.forward(P)
    expect(typeof here).toBe('number')
    expect(here).not.toBe(P)
    const got = await new Promise<string>((res, rej) => { const c = net.connect(here, '127.0.0.1'); let x = ''; c.on('data', (d) => { x += d }); c.on('end', () => res(x)); c.on('error', rej) })
    expect(got).toBe('from B')
    // Asked again (the follower of a moving daemon port): the same relay; and twice at once, still one.
    expect(await t.forward(P)).toBe(here)
    await t.unforward(P)
    const [x, y] = await Promise.all([t.forward(P), t.forward(P)])
    expect(x).toBe(y)
    await t.unforward(P)
    const refused = await new Promise<boolean>((res) => { const c = net.connect(x, '127.0.0.1'); c.on('connect', () => { c.destroy(); res(false) }); c.on('error', () => res(true)) })
    expect(refused).toBe(true)
    // red: a forward asked while the unforward runs is a new one, opened after the teardown, never the relay being closed.
    const first = await t.forward(P)
    const [, again] = await Promise.all([t.unforward(P), t.forward(P)])
    expect(again).not.toBe(first)
    const back = await new Promise<string>((res, rej) => { const c = net.connect(again, '127.0.0.1'); let z = ''; c.on('data', (d) => { z += d }); c.on('end', () => res(z)); c.on('error', rej) })
    expect(back).toBe('from B')
  })
  it('red: a reverse outside the plan\'s fixed ports is refused, fake and real alike: the master\'s -L binds this computer\'s number on the Mac, and only a number below both ephemeral ranges is one no process there is handed', async () => {
    const t = fakeOf()
    await expect(t.reverse(50123)).rejects.toThrow(/reverse 50123: port 50123 is not one of the plan's fixed ports 30000 to 32767 \(below both computers' ephemeral ranges\)/)
    const real = new DialTransport({ plan: plan(), token: 't' })
    await expect(real.reverse(50123)).rejects.toThrow(/is not one of the plan's fixed ports/)
    expect(reverseProblem(plan({ fixed: undefined }), 30001)).toMatch(/no fixed ports/)
    expect(reverseProblem(plan(), 32767)).toBeNull()
  })
  it('pickFixedPort takes a port of the plan\'s fixed ports that is not held, not the decoy and not one already taken', async () => {
    const tries = [40000, 30005, 30006, 30007]
    const pick = async () => tries.shift()!
    expect(await pickFixedPort(plan({ decoy: 30006 }), new Set([30005]), pick)).toBe(30007)
    await expect(pickFixedPort(plan({ fixed: undefined }), new Set())).rejects.toThrow(/no fixed-port range/)
  })
  it('the reverse pickers of real-world.ts 1b (the plan\'s fixed ports) and 1c (below both ranges, free on the other machine) take each port once', async () => {
    const tries = [30005, 30005, 30006, 30007]
    const picked: string[] = []
    const mac = macReversePorts(plan({ decoy: 30006 }), new Set<number>(), (port, what) => picked.push(`${port} ${what}`), async () => tries.shift()!)
    expect([await mac('w-a link'), await mac('front k')]).toEqual([30005, 30007])
    expect(picked).toEqual(['30005 w-a link', '30007 front k'])
    expect(parseEphemeralRange('32768\t60999\n')).toEqual([32768, 60999])
    expect(parseEphemeralRange('49152\n65535')).toEqual([49152, 65535])
    for (const bad of ['', 'x y', '80 90', '50000 40000', '49152 70000', '49152 65536']) expect(parseEphemeralRange(bad)).toBeNull()
    expect(parseEphemeralRange('49152 65535')).toEqual([49152, 65535])
    // The gate's own reading is the same function (mac-judge.ts parseGate).
    const src = (await import('node:fs')).readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/mac-judge.ts'), 'utf8')
    expect(src).toMatch(/ephemeral: parseEphemeralRange\(g\('ephemeral'\)\)/)
    const held = new Set([31001])
    const ssh = sshReversePorts([31000, 32000], new Set([31000]), async (p) => !held.has(p), (() => { let n = 31000; return async () => n++ })())
    expect([await ssh('a'), await ssh('b')]).toEqual([31002, 31003])
  })
  it('the same refusal as the agent\'s own: the fake and validateTunnelSpec say one thing', async () => {
    const t = fakeOf()
    const p = t.o.plan
    const real = validateTunnelSpec(p, 'forward', ['-L', `127.0.0.1:4822:${reverseSocket(p, 4822)}`])
    await expect(t.reverse(4822)).rejects.toThrow(real!)
  })
  it('a port the Mac is made to listen on without a tunnel (B\'s server) follows the same rule, real and fake alike', () => {
    for (const t of [fakeOf(), new DialTransport({ plan: plan(), token: 't' })]) {
      expect(() => t.macListens(4823, 'B\'s server')).toThrow(/B's server: port 4823 is outside the plan's range/)
      expect(() => t.macListens(3456, 'B\'s server')).toThrow(/production's/)
      expect(() => t.macListens(45000, 'B\'s server')).not.toThrow()
    }
  })
  it('the fake checks the plan\'s ports like a real one (its folders are the only difference)', () => {
    expect(() => fakeOf({ control: 40000 })).toThrow(/inside the tunnel range/)
    expect(() => fakeOf({ range: [3000, 4000] })).toThrow(/range/)
    expect(judgePlanPorts(plan())).toBeNull()
  })
})

describe('every port of a Mac run comes from the plan\'s range (the 4800 base of the other modes never reaches a Mac)', () => {
  it('the plan\'s range runs from 30000 (below both ephemeral ranges) to the top of either: this computer\'s 32768-60999 and the Mac\'s 49152-65535 make 30000-65535', () => {
    expect(planRange([32768, 60999], [49152, 65535])).toEqual([PLAN_FLOOR, 65535])
    expect(planRange([32768, 60999], [32768, 60999])).toEqual([30000, 60999])
    // An OS that picks from lower still has its whole range held (and then no fixed part below it: fixedRange is null).
    expect(planRange([28000, 60999], [49152, 65535])).toEqual([28000, 65535])
  })
  it('the fixed ports come from the part below both ephemeral ranges (30000 to 32767 for a Linux box and a Mac), or from nowhere', () => {
    expect(fixedRange([30000, 65535], [32768, 60999], [49152, 65535])).toEqual([30000, 32767])
    expect(fixedRange([30000, 65535], [49152, 65535], [49152, 65535])).toEqual([30000, 49151])
    expect(fixedRange([28000, 65535], [28000, 60999], [49152, 65535])).toBeNull()
  })
  it('red: a range of this computer only (the first real run\'s 32768-60999) does not hold a Mac daemon\'s port above 60999', () => {
    expect(rangeUncovered([32768, 60999], { 'this computer': [32768, 60999], 'the Mac': [49152, 65535] })).toEqual(['the Mac: its OS picks ports from 49152 to 65535, outside the plan\'s range 32768 to 60999'])
    expect(rangeUncovered([30000, 65535], { 'this computer': [32768, 60999], 'the Mac': [49152, 65535] }, [30000, 32767])).toEqual([])
  })
  it('red: an OS whose ephemeral range reaches into the plan\'s fixed ports is refused (a fixed port there can be taken before its server binds)', () => {
    expect(rangeUncovered([30000, 65535], { 'this computer': [31000, 60999] }, [30000, 32767])).toEqual(['this computer: its OS picks ports from 31000, inside the plan\'s fixed ports 30000 to 32767'])
  })
  it('red: an ephemeral range nobody read (a gate from before it) is not covered', () => {
    expect(rangeUncovered([30000, 65535], { 'the Mac': null })).toEqual(['the Mac: its ephemeral port range is unknown'])
  })
  it('portAllowed is the agent\'s rule: in range, not the production\'s, not the control port', () => {
    const p = plan({ range: [32768, 65535] })
    expect(portAllowed(p, 4822)).toBe(false)
    expect(portAllowed(p, 3456)).toBe(false)
    expect(portAllowed(p, 24680)).toBe(false)
    expect(portAllowed(p, 65536)).toBe(false)
    expect(portAllowed(p, 32768)).toBe(true)
    expect(portAllowed(p, 65535)).toBe(true)
  })
  it('A\'s and B\'s ports are picked in the fixed part, differ, and skip a port the gate saw listening on the Mac', async () => {
    const p = plan()
    const offered = [4822, 4823, 31000, 31000, 31500, 31501]
    const got = await pickServerPorts(p, new Set([31500]), async () => offered.shift()!)
    expect(got).toEqual({ portA: 31000, portB: 31501 })
    for (const n of [got.portA, got.portB]) expect(portAllowed(p, n)).toBe(true)
  })
  it('red: a port inside an ephemeral range is never a fixed port, though the agent allows it for a tunnel (an OS may hand it out before the server binds it)', async () => {
    const p = plan()
    const asked: Array<[number, number]> = []
    const offered = [40000, 50000, 31000, 31001]
    const got = await pickServerPorts(p, new Set(), async (r) => { asked.push(r); return offered.shift()! })
    expect(got).toEqual({ portA: 31000, portB: 31001 })
    expect(asked.every(([lo, hi]) => lo === 30000 && hi === 32767)).toBe(true)
    expect(portAllowed(p, 40000)).toBe(true)
  })
  it('red: the self test\'s decoy port is never A\'s or B\'s (the sandbox denies it to every run process)', async () => {
    const p = plan({ decoy: 31000 })
    const offered = [31000, 31001, 31000, 31002]
    expect(await pickServerPorts(p, new Set(), async () => offered.shift()!)).toEqual({ portA: 31001, portB: 31002 })
  })
  it('a plan without a fixed part (from before it) picks nothing', async () => {
    await expect(pickServerPorts(plan({ fixed: undefined }), new Set(), async () => 31000)).rejects.toThrow(/no fixed-port range/)
  })
  it('judgePlanPorts holds the fixed part and the decoy to the plan', () => {
    expect(judgePlanPorts(plan({ decoy: 31000 }))).toBeNull()
    expect(judgePlanPorts(plan({ fixed: [20000, 32767] }))).toMatch(/fixed ports/)
    expect(judgePlanPorts(plan({ decoy: 40000 }))).toMatch(/decoy port 40000/)
    expect(judgePlanPorts(plan({ decoy: 24680 }))).toMatch(/decoy port/)
  })
  it('a real pick (free-port.mjs) lands in the plan\'s fixed part, twice', async () => {
    const p = plan()
    const { portA, portB } = await pickServerPorts(p)
    expect(portA).not.toBe(portB)
    for (const n of [portA, portB]) { expect(portAllowed(p, n)).toBe(true); expect(n).toBeGreaterThanOrEqual(30000); expect(n).toBeLessThanOrEqual(32767) }
  })
  it('the probe\'s guard: a listener of the run outside the plan is named, the control port (the master\'s own -L) is not, the production\'s is', () => {
    const p = plan({ range: [32768, 65535] })
    expect(portsOutsidePlan(p, [24680, 40000, 65535])).toEqual([])
    expect(portsOutsidePlan(p, [4823, 40000, 3456, 70000])).toEqual([4823, 3456, 70000])
  })
  it('B\'s daemon also listens on its instance-lock port (product code: 17000 to 28999 from the uid and the daemon\'s folder): known before anything starts, never in the plan\'s range, and the one extra listener the probe lets through', () => {
    const p = plan({ range: [32768, 65535] })
    const lock = runLockPort(501, '/private/tmp/wrb-ab12cd')
    expect(lock).toBe(daemonLockPort(501, '/private/tmp/wrb-ab12cd/machine/daemon'))
    expect(lock).toBeGreaterThanOrEqual(DAEMON_LOCK_PORT_BASE)
    expect(lock).toBeLessThan(DAEMON_LOCK_PORT_BASE + DAEMON_LOCK_PORT_SPAN)
    expect(portAllowed(p, lock)).toBe(false)
    expect(portsOutsidePlan(p, [lock, 40000])).toEqual([lock])
    expect(portsOutsidePlan(p, [lock, 40000], [lock])).toEqual([])
    // Another run's folder has another lock port, which is not let through.
    const other = runLockPort(501, '/private/tmp/wrb-ef56ab')
    expect(other).not.toBe(lock)
    expect(portsOutsidePlan(p, [other], [lock])).toEqual([other])
  })
  it('gives up with a reason when the range has nothing it may use', async () => {
    await expect(pickServerPorts(plan(), new Set(), async () => 4822)).rejects.toThrow(/no free port for A in the plan's fixed ports \(that the Mac does not hold\) in 30000 to 32767/)
  })
})
