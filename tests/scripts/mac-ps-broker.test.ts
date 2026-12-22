/**
 * The rehearsal's ps without a copy of a system program (scripts/leader-switch/mac-ps-broker.ts): on the Mac a plain copy of the
 * setuid /bin/ps was killed at its first start (run 31b55c, exit 137), and re-signing that copy would get around the system's
 * launch constraints. So <root>/psbin/ps is a script that asks a broker outside the sandbox, which runs the real /bin/ps after
 * checking the argv. Held here: neither prepare.sh copies a program out of a system folder, both write the same client script,
 * the broker passes every argv shape our callers send and refuses the rest without running it, and a round trip on Linux with
 * a stand-in ps. Whether the sandboxed side reaches the socket on macOS only the Mac's self test shows (prepare.sh).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import net from 'node:net'
import { answerPsRequest, BROKER_IDLE_MS, BROKER_MAX_QUEUED, BROKER_MAX_RUNNING, installPsClient, judgePsArgv, psClientErrorLine, psBrokerCommand, psBrokerPidFile, psClientScript, psEnvOf, psSocketOf, runPsClient, startPsBroker } from '../../scripts/leader-switch/mac-ps-broker.js'
import { fakeMacPsBroker } from '../../scripts/leader-switch/fake-mac-sandbox.js'
import { renderSheet, buildPlan, type StageInput } from '../../scripts/leader-switch/real/mac/stage.js'
import { EventEmitter } from 'node:events'
import type { Transport } from '../../scripts/leader-switch/transport.js'
import { renderSandboxProfile } from '../../scripts/leader-switch/mac-sandbox.js'
import { guardedPath } from '../setup/exec-guard.js'

/** A caller's PATH as data handed to the client (never a child's): the broker must not pass it on to ps. */
const CALLER_PATH = '/caller/bin'

const REPO = path.resolve(import.meta.dirname, '../..')
const PREPARES = ['scripts/leader-switch/real/mac/prepare.sh', 'scripts/leader-switch/real/fake-mac/prepare.sh']
const code = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')

const dirs: string[] = []
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const s of stops.splice(0)) await s()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'psb-'))); dirs.push(d); return d }
/** Waits until `f()` holds, looking every 20 ms, with no bound of its own (the test's timeout is the only one). */
const until = async (f: () => boolean) => { while (!f()) await new Promise((r) => setTimeout(r, 20)) }
const linesOf = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [])
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

describe('ratchet: prepare.sh never copies a system program into the root', () => {
  const SYSTEM = /(?:^|[\s;&|(])(?:\/[\w/]*\/)?(?:cp|ditto|install|ln)\b[^\n;&|]*?(?:^|[\s'"=])(\/bin|\/sbin|\/usr\/bin|\/usr\/sbin|\/usr\/libexec|\/System)\//m
  it.each(PREPARES)('%s: no cp, ditto, install or ln of a path in /bin, /sbin, /usr/bin, /usr/sbin, /usr/libexec or /System', (f) => {
    expect(SYSTEM.exec(code(f))?.[0] ?? null).toBeNull()
  })
  it('the check itself sees the forms a copy takes', () => {
    for (const bad of ['/bin/cp /bin/ps "$PS"', 'cp /bin/ps "$R/psbin/ps"', 'ditto /usr/bin/top x', 'install -m 755 /usr/sbin/lsof x', 'ln -s /usr/libexec/x y', 'mkdir a && cp -p /System/x y']) expect(SYSTEM.test(bad), bad).toBe(true)
    for (const ok of ['ln -sf ../psbin/ps "$R/bin/ps"', 'cp bun /x/bin/bun', '/bin/chmod 755 "$PS"']) expect(SYSTEM.test(ok), ok).toBe(false)
  })
  it.each(PREPARES)('red: %s writes <root>/psbin/ps from the one source of its text (ps-client.ts --install, which runs installPsClient), never its own copy of the text', (f) => {
    const t = code(f)
    const v = f.includes('fake-mac') ? '$R' : '$ROOT'
    expect(t).toContain(`/code/scripts/leader-switch/real/mac/ps-client.ts" --install "${v}"`)
    expect(t).not.toMatch(/PSCLIENT|ps-client\.ts' '|> "\$(?:ROOT|R)\/psbin\/ps"/)
  })
})

/** Every argv shape the callers of ps send (src and scripts: psProgram/psProgramOr, a bare `ps` on the run's PATH, the scripts' own). */
const CALLERS: Array<[string, string[]]> = [
  ['src/commands/demo-process.ts', ['-o', 'lstart=', '-p', '4242']],
  ['src/providers/daemon-usage-budget.ts', ['-axo', 'pid=', '-o', 'pgid=', '-o', 'lstart=']],
  ['src/providers/host-exec-group.ts', ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'lstart=', '-o', 'command=']],
  ['src/providers/host-facts-core.ts tree', ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm=']],
  ['src/providers/host-facts-core.ts threads (macOS -M: threads, no value)', ['-axM']],
  ['src/providers/daemon-service-artifact.ts', ['-axww', '-o', 'uid=', '-o', 'comm=']],
  ['src/providers/daemon-cron-host.ts', ['-p', '4242', '-o', 'lstart=']],
  ['src/providers/detached-registry.ts', ['-ww', '-o', 'lstart=', '-p', '4242']],
  ['src/providers/host-exec-watch.ts', ['-A', '-o', 'pid=', '-o', 'pgid=', '-o', 'etime=', '-o', 'time=', '-o', 'comm=']],
  ['src/commands/demo-residual-processes.ts', ['-E', '-ww', '-p', '1,2,3', '-o', 'pid=', '-o', 'ppid=', '-o', 'stat=', '-o', 'lstart=', '-o', 'args=']],
  ['src/commands/demo-residual-processes.ts all', ['-ww', '-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'stat=', '-o', 'lstart=', '-o', 'args=']],
  ['src/lib/home-processes.ts', ['-ww', '-o', 'pid=', '-o', 'args=', '-p', '11,12']],
  ['src/utils/process.ts', ['-p', '4242', '-o', 'command=']],
  ['src/providers/cli-owner-core.ts', ['-Eww', '-o', 'args=', '-p', '4242']],
  ['src/providers/caller-proof-core.ts', ['-Ao', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'comm=']],
  ['src/providers/service-launcher-script.ts', ['-o', 'stat=', '-p', '4242']],
  ['src/providers/service-launcher-script.ts start', ['-ww', '-o', 'lstart=', '-p', '4242']],
  ['src/web/terminal/dtach-lifecycle.ts', ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm=']],
  ['scripts/leader-switch/mac-proc.ts list', ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'uid=', '-o', 'tty=', '-o', 'command=']],
  ['scripts/leader-switch/real/mac/run-pids.sh', ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'command=']],
  ['scripts/real/snapshot-host.sh', ['-u', '501', '-o', 'pid=', '-o', 'lstart=', '-o', 'args=']],
  ['scripts/pw-cleanup.sh', ['-eo', 'pid=', '-o', 'ppid=', '-o', 'rss=', '-o', 'etime=', '-o', 'command=']],
  ['scripts/pw-cleanup.sh count', ['-e']],
  ['scripts/real/ssh_real.py', ['-eo', 'pid,ppid,args']],
  ['a monitor', ['-axo', 'pid=', '-o', 'ppid=', '-o', '%cpu=', '-o', '%mem=', '-o', 'rss=', '-o', 'comm=']],
  ['a shell helper', ['-o', 'pid=', '-o', 'rss=', '-o', 'pcpu=', '-o', 'etime=', '-o', 'nice=', '-p', '4242']],
  ['prepare.sh self test', ['-p', '4242', '-o', 'pid=']],
  ['an attached value', ['-opid=', '-p4242']],
  ['no argument', []],
]

describe('judgePsArgv: the argv the broker runs ps with', () => {
  it.each(CALLERS)('passes %s', (_, argv) => { expect(judgePsArgv(argv)).toBeNull() })
  it.each<[string, unknown[], RegExp]>([
    ['-N (BSD: a system file to read)', ['-N', 'kernel'], /-N is refused/],
    ['-N inside a cluster', ['-axN'], /-N is refused/],
    ['a value after -M (it takes none)', ['-M', 'core'], /is not a flag/],
    ['a path as a value', ['-o', 'pid=', '-p', '/etc/passwd'], /holds a '\/'/],
    ['a path attached to a flag', ['-o/x'], /holds a '\/'/],
    ['a bare path', ['/bin/ps'], /holds a '\/'/],
    ['an unknown flag', ['-k'], /not one of ps's listing flags/],
    ['-g (its meaning differs between systems)', ['-g', '1'], /not one of ps's listing flags/],
    ['a long option', ['--ppid', '1'], /long option/],
    ['a positional word', ['ax'], /is not a flag/],
    ['a lone dash', ['-'], /is not a flag/],
    ['a value-taking flag with no value', ['-o'], /-o has no value/],
    ['a value with a shell letter', ['-o', 'pid=;rm'], /outside/],
    ['a value with a newline', ['-o', 'pid=\nx'], /outside/],
    ['a non-string', [1], /not a string/],
    ['-E (environments) without -p', ['-E', '-ww', '-o', 'pid=', '-o', 'command='], /-E .* only with -p/],
    ['-E with -u and no -p (demo-residual\'s first table)', ['-E', '-ww', '-u', '501', '-o', 'args='], /-E .* only with -p/],
    ['-E with -A', ['-E', '-A', '-p', '1', '-o', 'args='], /never passed with -A/],
    ['-E inside a cluster with -ax', ['-Eax', '-p', '1'], /never passed with -a/],
    ['-E with -e', ['-Eww', '-e', '-p', '1'], /never passed with -e/],
    ['-E with -d', ['-E', '-d', '-p', '1'], /never passed with -d/],
    ['-E with -x', ['-E', '-x', '-p', '1'], /never passed with -x/],
    ['-E with -u and -p', ['-E', '-u', '501', '-p', '1'], /never passed with -u/],
    ['-E with -U and -p', ['-E', '-U', '501', '-p', '1'], /never passed with -U/],
    ['-E with -G and -p', ['-E', '-G', '20', '-p', '1'], /never passed with -G/],
    ['-E with -t and -p', ['-E', '-t', 'ttys001', '-p', '1'], /never passed with -t/],
    ['-E with -T and -p', ['-E', '-T', '-p', '1'], /never passed with -T/],
    ['-E with -X and -p', ['-EX', '-p', '1'], /never passed with -X/],
    ['-E with -g and -p (-g is not passed at all)', ['-E', '-g', '1', '-p', '1'], /not one of ps's listing flags/],
    ['-E with an attached -u value', ['-Eu501', '-p', '1'], /never passed with -u/],
    ['-p with a letter', ['-p', '1,a'], /of -p is not pids and commas/],
    ['-p with a space', ['-p', '1 2'], /of -p is not pids and commas/],
    ['-p longer than 64 KiB', ['-p', '1,'.repeat(32 * 1024 + 1)], /of -p is longer than 65536/],
    ['a value of another flag longer than 512', ['-o', 'p'.repeat(513)], /longer than 512/],
  ])('refuses %s', (_, argv, why) => { expect(judgePsArgv(argv)).toMatch(why) })
  it('red: passes a long pid list (digits and commas, up to 64 KiB), attached or not: port-scan-core, daemon-core and home-processes join many', () => {
    const list = Array.from({ length: 9000 }, (_, i) => String(10000 + i)).join(',')
    expect(list.length).toBeGreaterThan(512)
    expect(list.length).toBeLessThanOrEqual(64 * 1024)
    expect(judgePsArgv(['-ww', '-o', 'pid=', '-p', list])).toBeNull()
    expect(judgePsArgv(['-o', 'pid=', `-p${list}`])).toBeNull()
    expect(judgePsArgv(['-E', '-o', 'args=', '-p', list])).toBeNull()
    expect(judgePsArgv(['-p', '1'.repeat(64 * 1024)])).toBeNull()
  })
  it('red: the -p rule holds wherever its value sits (-Ep<pids>, -wwp<pids>, -p <pids>), and 512 holds for every other value', () => {
    const list = Array.from({ length: 9000 }, (_, i) => String(10000 + i)).join(',')
    for (const argv of [['-o', 'args=', `-Ep${list}`], [`-wwp${list}`], ['-ww', '-p', list], [`-p${list}`]]) expect(judgePsArgv(argv), argv[argv.length - 1]!.slice(0, 6)).toBeNull()
    expect(judgePsArgv([`-Ep${list}x`])).toMatch(/of -p is not pids and commas/)
    expect(judgePsArgv([`-wwp${'1,'.repeat(32 * 1024 + 1)}`])).toMatch(/of -p is longer than 65536/)
    expect(judgePsArgv([`-wwo${'p'.repeat(513)}`])).toMatch(/of -o is longer than 512/)
    expect(judgePsArgv([`-u${'a'.repeat(513)}`])).toMatch(/of -u is longer than 512/)
    expect(judgePsArgv([`-${'w'.repeat(600)}`])).toMatch(/more than 512 flag letters/)
  })
  it('passes -E with -p, as src/providers/cli-owner-core.ts and port-scan-core.ts send it', () => {
    expect(judgePsArgv(['-Eww', '-o', 'args=', '-p', '4242'])).toBeNull()
    expect(judgePsArgv(['-E', '-ww', '-o', 'pid=', '-o', 'command=', '-p', '1,2'])).toBeNull()
  })
})

describe('psEnvOf: only LC_ALL, LANG, TZ and COLUMNS, plain values', () => {
  it('keeps the four, drops everything else and a TZ that names a file', () => {
    expect(psEnvOf({ LC_ALL: 'C', LANG: 'en_US.UTF-8', TZ: 'UTC', COLUMNS: '200', HOME: '/x', PATH: CALLER_PATH, DYLD_INSERT_LIBRARIES: '/x.dylib' })).toEqual({ LC_ALL: 'C', LANG: 'en_US.UTF-8', TZ: 'UTC', COLUMNS: '200' })
    expect(psEnvOf({ TZ: 'America/Los_Angeles' })).toEqual({ TZ: 'America/Los_Angeles' })
    for (const tz of ['/etc/x', ':/etc/x', '../x', 'a b', ':UTC']) expect(psEnvOf({ TZ: tz })).toEqual({})
    expect(psEnvOf({ LANG: 'a/b' })).toEqual({})
    expect(psEnvOf({ LANG: 'a,b' })).toEqual({})
    // A POSIX TZ rule keeps its commas.
    expect(psEnvOf({ TZ: 'EST5EDT,M3.2.0,M11.1.0' })).toEqual({ TZ: 'EST5EDT,M3.2.0,M11.1.0' })
  })
})

/** A stand-in ps: prints its argv one a line, then the variables it got, exits with $FAKE_EXIT_CODE's stand-in (an argv "-p 7" exits 1). */
function fakePs(dir: string): { ps: string; ran: string } {
  const ran = path.join(dir, 'ran')
  const ps = path.join(dir, 'fake-ps')
  fs.writeFileSync(ps, `#!/bin/sh\necho run >> '${ran}'\nfor a; do echo "arg $a"; done\necho "env LC_ALL=\${LC_ALL-unset} TZ=\${TZ-unset} HOME=\${HOME-unset} PATH=$PATH"\necho to-stderr >&2\n[ "$*" = "-p 7" ] && exit 1\nexit 0\n`, { mode: 0o755 })
  return { ps, ran }
}
async function broker(o: { idleMs?: number; ps?: string; maxRunning?: number; maxQueued?: number; log?: (s: string) => void } = {}) {
  const root = path.join(tmp(), 'b2b-real')
  fs.mkdirSync(path.join(root, 'run'), { recursive: true })
  const f = fakePs(path.dirname(root))
  const { ps: _ps, ...rest } = o
  const b = await startPsBroker({ root, socket: psSocketOf(root), ps: o.ps ?? f.ps, everyMs: 50, ...rest })
  stops.push(b.close)
  return { root, ...f, b }
}
const collect = () => { const s = new PassThrough(); const chunks: Buffer[] = []; s.on('data', (c: Buffer) => chunks.push(c)); return { s, text: () => Buffer.concat(chunks).toString('utf8') } }

describe('the broker and its client (Linux, a stand-in ps)', () => {
  it('a listing goes through: argv as given, only the four variables, stdout and stderr apart, ps\'s exit code', async () => {
    const { root } = await broker()
    expect(fs.statSync(psSocketOf(root)).mode & 0o777).toBe(0o600)
    const out = collect(); const err = collect()
    const code = await runPsClient(psSocketOf(root), ['-ax', '-o', 'pid=', '-o', 'command='], { LC_ALL: 'C', TZ: 'UTC', HOME: '/home/someone', PATH: CALLER_PATH }, out.s, err.s)
    expect(code).toBe(0)
    expect(out.text()).toBe('arg -ax\narg -o\narg pid=\narg -o\narg command=\nenv LC_ALL=C TZ=UTC HOME=unset PATH=/usr/bin:/bin\n')
    expect(err.text()).toBe('to-stderr\n')
    const out2 = collect()
    expect(await runPsClient(psSocketOf(root), ['-p', '7'], {}, out2.s, collect().s)).toBe(1)
  })
  it('a refused argv is not run: exit 2 and the reason on stderr', async () => {
    const { root, ran } = await broker()
    const out = collect(); const err = collect()
    expect(await runPsClient(psSocketOf(root), ['-o', 'pid=', '-p', '/etc/passwd'], {}, out.s, err.s)).toBe(2)
    expect(out.text()).toBe('')
    expect(err.text()).toMatch(/^ps-broker: refused, not run: .*holds a '\/'/)
    expect(await answerPsRequest('not json', '/nonexistent')).toMatchObject({ code: 2 })
    expect(fs.existsSync(ran)).toBe(false)
  })
  it('no broker: exit 1 with a clear line, and /bin/ps is never run in its place', async () => {
    const d = tmp()
    const out = collect(); const err = collect()
    expect(await runPsClient(path.join(d, 'run', 'ps.sock'), ['-ax'], {}, out.s, err.s)).toBe(1)
    expect(out.text()).toBe('')
    expect(err.text()).toMatch(/no ps broker answers at .*ps\.sock \(ENOENT\).*\/bin\/ps is never run here: start the broker step first/)
  })
  it('red: an error other than no socket (ENOENT) or nobody listening (ECONNREFUSED) says no answer, never to start the broker step', async () => {
    // Bun reports a path through a file as ENOENT or ECONNREFUSED, so the wording is held on the errors themselves.
    const e = (code?: string, message = 'x') => Object.assign(new Error(message), code ? { code } : {}) as NodeJS.ErrnoException
    for (const code of ['ECONNRESET', 'EPIPE', 'EACCES', 'ENOTDIR']) expect(psClientErrorLine('/r/run/ps.sock', e(code))).toBe(`ps (the rehearsal's ps client): no answer from the ps broker at /r/run/ps.sock (${code}); /bin/ps is never run here\n`)
    expect(psClientErrorLine('/r/run/ps.sock', e(undefined, 'socket hang up'))).toContain('no answer from the ps broker at /r/run/ps.sock (socket hang up)')
    for (const code of ['ENOENT', 'ECONNREFUSED']) expect(psClientErrorLine('/r/run/ps.sock', e(code))).toMatch(/no ps broker answers at .*start the broker step first\n$/)
  })
  it('ends once its root is gone, and removes its socket', async () => {
    const { root, b } = await broker()
    fs.rmSync(root, { recursive: true, force: true })
    await b.closed
    expect(fs.existsSync(psSocketOf(root))).toBe(false)
  })
  it('refuses to start over a socket a live broker answers on, with a clear reason', async () => {
    const { root, ps } = await broker()
    await expect(startPsBroker({ root, socket: psSocketOf(root), ps })).rejects.toThrow(/a ps broker already answers at .*ps\.sock/)
  })
  it('red: a socket left by a broker that was killed (nothing answers on it) is removed, and the broker starts', async () => {
    const root = path.join(tmp(), 'b2b-real')
    fs.mkdirSync(path.join(root, 'run'), { recursive: true })
    const sock = psSocketOf(root)
    // A listener in its own process, killed: its socket file stays behind.
    const k = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(sock)}, () => console.log('up')); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'ignore'] })
    await new Promise<void>((r) => k.stdout.once('data', () => r()))
    k.kill('SIGKILL')
    await new Promise((r) => k.once('exit', r))
    expect(fs.existsSync(sock)).toBe(true)
    const f = fakePs(path.dirname(root))
    const b = await startPsBroker({ root, socket: sock, ps: f.ps })
    stops.push(b.close)
    expect(await runPsClient(sock, ['-p', '1'], {}, collect().s, collect().s)).toBe(0)
  })
  it('red: a client that half-closes after its request (no newline) still gets its answer', async () => {
    const { root } = await broker()
    const answer = await new Promise<string>((resolve) => {
      let buf = ''
      const c = net.createConnection(psSocketOf(root), () => { c.end(JSON.stringify({ argv: ['-p', '4242'], env: {} })) })
      c.setEncoding('utf8')
      c.on('data', (d: string) => { buf += d })
      c.on('close', () => resolve(buf))
    })
    const a = JSON.parse(answer) as { code: number; stdout: string }
    expect(a.code).toBe(0)
    expect(Buffer.from(a.stdout, 'base64').toString('utf8')).toContain('arg 4242')
  })
  it('red: a connection that says nothing is destroyed after the idle time (a bit over ps\'s own 60 s on the Mac)', async () => {
    expect(BROKER_IDLE_MS).toBeGreaterThan(60_000)
    const { root } = await broker({ idleMs: 50 })
    const c = net.createConnection(psSocketOf(root))
    c.on('error', () => {})
    await new Promise((r) => c.once('close', r))
  })
  it('red: an error of the listening server after its start is logged and ends the broker (its socket removed), never an uncaught throw', async () => {
    const logs: string[] = []
    const { root, b } = await broker({ log: (l) => logs.push(l) })
    b.server.emit('error', new Error('EMFILE: too many open files'))
    await b.closed
    expect(logs).toContain('ps-broker: the server failed: EMFILE: too many open files: ending')
    expect(fs.existsSync(psSocketOf(root))).toBe(false)
  })
  it('red: close destroys every open connection (server.close alone waits on them) and removes the socket', async () => {
    const { root, b } = await broker()
    const c = net.createConnection(psSocketOf(root))
    c.on('error', () => {})
    await new Promise((r) => c.once('connect', r))
    const gone = new Promise((r) => c.once('close', r))
    await b.close()
    await gone
    expect(fs.existsSync(psSocketOf(root))).toBe(false)
  })
  /**
   * A stand-in ps that waits: `-p 1` records its pid in `started` and waits for `release` (all of them) or `release.<its pid>`
   * (that one); any other argv prints `fast` at once.
   */
  const slowPs = () => {
    const d = tmp()
    const f = { release: path.join(d, 'release'), started: path.join(d, 'started'), ps: path.join(d, 'slow-ps') }
    fs.writeFileSync(f.ps, `#!/bin/sh\nif [ "$2" = 1 ]; then echo $$ >> '${f.started}'; while [ ! -e '${f.release}' ] && [ ! -e '${f.release}.'$$ ]; do sleep 0.05; done; echo done; exit 0; fi\necho fast\n`, { mode: 0o755 })
    return f
  }
  it('red: at most four requests run at once; a fifth waits in the queue (not refused) and runs once one of the four ends', async () => {
    expect(BROKER_MAX_RUNNING).toBe(4)
    const slow = slowPs()
    const { root } = await broker({ ps: slow.ps })
    const four = [1, 2, 3, 4].map(() => runPsClient(psSocketOf(root), ['-p', '1'], {}, collect().s, collect().s))
    await until(() => linesOf(slow.started).length === 4)
    const fifthErr = collect()
    let fifthDone = false
    const fifth = runPsClient(psSocketOf(root), ['-p', '1'], {}, collect().s, fifthErr.s).finally(() => { fifthDone = true })
    // One of the four ends: the fifth, waiting until then, starts in its slot (the other three still run).
    fs.writeFileSync(`${slow.release}.${linesOf(slow.started)[0]}`, '')
    await until(() => linesOf(slow.started).length === 5)
    expect(fifthDone).toBe(false)
    fs.writeFileSync(slow.release, '')
    expect(await Promise.all([...four, fifth])).toEqual([0, 0, 0, 0, 0])
    expect(fifthErr.text()).toBe('')
  })
  it('red: the queue is bounded: past the requests that wait (64 by default) another one is refused with exit 2 and a reason, the rest still answer', async () => {
    expect(BROKER_MAX_QUEUED).toBe(64)
    const slow = slowPs()
    const { root } = await broker({ ps: slow.ps, maxRunning: 1, maxQueued: 1 })
    const first = runPsClient(psSocketOf(root), ['-p', '1'], {}, collect().s, collect().s)
    await until(() => linesOf(slow.started).length === 1)
    const errs = [collect(), collect()]
    const more = errs.map((e) => runPsClient(psSocketOf(root), ['-p', '1'], {}, collect().s, e.s))
    // One of the two waits and one is refused (which one is the order they reach the broker): the refused one answers at once.
    await Promise.race(more)
    fs.writeFileSync(slow.release, '')
    const codes = await Promise.all([first, ...more])
    expect([...codes].sort()).toEqual([0, 0, 2])
    const refused = errs[codes.indexOf(2) - 1]!.text()
    expect(refused).toMatch(/^ps-broker: refused, not run: 1 requests run and 1 wait \(at most 1 wait\)/)
  })
  it('red: a client that goes away before its answer has its ps killed at once and frees its slot (the next request runs)', async () => {
    const slow = slowPs()
    const { root } = await broker({ ps: slow.ps, maxRunning: 1 })
    const c = net.createConnection(psSocketOf(root), () => { c.write(`${JSON.stringify({ argv: ['-p', '1'], env: {} })}\n`) })
    c.on('error', () => {})
    await until(() => linesOf(slow.started).length === 1)
    const pid = Number(linesOf(slow.started)[0])
    expect(alive(pid)).toBe(true)
    c.destroy()
    await until(() => !alive(pid))
    // The slot is free: with at most one running, this one runs now (the release file is never written).
    const out = collect()
    expect(await runPsClient(psSocketOf(root), ['-p', '2'], {}, out.s, collect().s)).toBe(0)
    expect(out.text()).toBe('fast\n')
    expect(fs.existsSync(slow.release)).toBe(false)
  })
  it('red: a client that goes away while its request waits leaves the queue: it never runs', async () => {
    const slow = slowPs()
    const logs: string[] = []
    const { root } = await broker({ ps: slow.ps, maxRunning: 1, log: (l) => logs.push(l) })
    const first = runPsClient(psSocketOf(root), ['-p', '1'], {}, collect().s, collect().s)
    await until(() => linesOf(slow.started).length === 1)
    const c = net.createConnection(psSocketOf(root), () => { c.write(`${JSON.stringify({ argv: ['-p', '1'], env: {} })}\n`) })
    c.on('error', () => {})
    // The broker has it in its queue (its log says so) before the client goes.
    await until(() => logs.includes('ps-broker: a request waits (1 waiting, 1 running, at most 1)'))
    c.destroy()
    await until(() => logs.includes('ps-broker: a waiting request\'s client went away: it left the queue (0 waiting)'))
    const third = runPsClient(psSocketOf(root), ['-p', '2'], {}, collect().s, collect().s)
    fs.writeFileSync(slow.release, '')
    expect(await first).toBe(0)
    expect(await third).toBe(0)
    expect(linesOf(slow.started)).toHaveLength(1)
  })
  it('red: a request waiting in the queue longer than the idle time is not cut: the idle timer ends once the request is read', async () => {
    const slow = slowPs()
    const { root } = await broker({ ps: slow.ps, maxRunning: 1, idleMs: 50 })
    const first = runPsClient(psSocketOf(root), ['-p', '1'], {}, collect().s, collect().s)
    await until(() => linesOf(slow.started).length === 1)
    const waitingOut = collect()
    const waiting = runPsClient(psSocketOf(root), ['-p', '2'], {}, waitingOut.s, collect().s)
    // A connection made after it that says nothing is cut at the idle time: by then the waiting one has waited longer than that.
    const silent = net.createConnection(psSocketOf(root))
    silent.on('error', () => {})
    await new Promise((r) => silent.once('close', r))
    fs.writeFileSync(slow.release, '')
    expect(await first).toBe(0)
    expect(await waiting).toBe(0)
    expect(waitingOut.text()).toBe('fast\n')
  })
  it('a long pid list (64 KiB) goes through the client and the broker', async () => {
    const { root } = await broker()
    const list = Array.from({ length: 9000 }, (_, i) => String(10000 + i)).join(',')
    const out = collect()
    expect(await runPsClient(psSocketOf(root), ['-o', 'pid=', '-p', list], {}, out.s, collect().s)).toBe(0)
    expect(out.text()).toContain(`arg ${list}\n`)
  })
  it('red: the broker program ends at SIGTERM with a client still connected, and a second signal ends it at once; its socket is gone', async () => {
    const root = path.join(tmp(), 'b2b-real')
    fs.mkdirSync(path.join(root, 'run'), { recursive: true })
    const run = async (signals: NodeJS.Signals[]) => {
      const p = spawn(process.execPath, [path.join(REPO, 'scripts/leader-switch/real/mac/ps-broker.ts'), root], { cwd: path.join(root, 'run'), stdio: ['ignore', 'pipe', 'pipe'] })
      await new Promise<void>((r) => p.stdout.on('data', (x: Buffer) => { if (/listening on/.test(x.toString())) r() }))
      // Its pid, for run-pids.sh to leave it out of the run's processes (it is not sandboxed).
      expect(fs.readFileSync(psBrokerPidFile(root), 'utf8')).toBe(`${p.pid}\n`)
      expect(fs.statSync(psBrokerPidFile(root)).mode & 0o777).toBe(0o600)
      const c = net.createConnection(psSocketOf(root))
      c.on('error', () => {})
      await new Promise((r) => c.once('connect', r))
      const exited = new Promise<number | null>((r) => p.once('exit', (code) => r(code)))
      for (const sig of signals) p.kill(sig)
      const code = await exited
      expect(fs.existsSync(psSocketOf(root))).toBe(false)
      expect(fs.existsSync(psBrokerPidFile(root))).toBe(false)
      c.destroy()
      return code
    }
    expect(await run(['SIGTERM'])).toBe(0)
    expect([0, 1]).toContain(await run(['SIGTERM', 'SIGTERM']))
  })
  it('ratchet: the broker arms its signal and exit handlers before it prints the line its starter waits for', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real/mac/ps-broker.ts'), 'utf8')
    const listening = src.indexOf('ps-broker: listening on')
    expect(listening).toBeGreaterThan(0)
    expect(src.indexOf("process.on('exit'")).toBeLessThan(listening)
    expect(src.indexOf("for (const sig of ['SIGTERM'")).toBeLessThan(listening)
  })
  it('installPsClient (ps-client.ts --install) writes psClientScript to <root>/psbin/ps (0755) and links <root>/bin/ps to it, again over an old one', () => {
    const root = path.join(tmp(), 'b2b-real')
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(root, 'bin', 'ps'), 'old')
    for (let i = 0; i < 2; i++) {
      expect(installPsClient(root)).toBe(`${root}/psbin/ps`)
      expect(fs.readFileSync(path.join(root, 'psbin', 'ps'), 'utf8')).toBe(psClientScript(root))
      expect(fs.statSync(path.join(root, 'psbin', 'ps')).mode & 0o777).toBe(0o755)
      expect(fs.readlinkSync(path.join(root, 'bin', 'ps'))).toBe('../psbin/ps')
    }
    expect(psClientScript('/r')).toBe(`#!/bin/sh\nexec /usr/bin/env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 '/r/bin/bun' '/r/code/scripts/leader-switch/real/mac/ps-client.ts' '/r/run/ps.sock' "$@"\n`)
    for (const bad of ['rel', "/tmp/a'b", '/tmp/../x']) expect(() => installPsClient(bad)).toThrow(/plain absolute path/)
  })
  it('the client script prepare.sh writes (ps-client.ts --install) runs the real client with bun, end to end', async () => {
    const { root } = await broker()
    fs.mkdirSync(path.join(root, 'bin'))
    fs.symlinkSync(process.execPath, path.join(root, 'bin', 'bun'))
    fs.symlinkSync(REPO, path.join(root, 'code'))
    const inst = spawnSync(process.execPath, [path.join(REPO, 'scripts/leader-switch/real/mac/ps-client.ts'), '--install', root], { encoding: 'utf8' })
    expect(inst.stdout).toBe(`ps-client: wrote ${root}/psbin/ps\n`)
    expect(inst.status).toBe(0)
    const r = await new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const c = spawn(path.join(root, 'psbin', 'ps'), ['-o', 'lstart=', '-p', '4242'], { env: { PATH: guardedPath([], '/bin:/usr/bin'), LC_ALL: 'C' } })
      let out = ''; let err = ''
      c.stdout.on('data', (d) => { out += d }); c.stderr.on('data', (d) => { err += d })
      c.on('close', (code) => resolve({ code, out, err }))
    })
    expect(r).toEqual({ code: 0, out: 'arg -o\narg lstart=\narg -p\narg 4242\nenv LC_ALL=C TZ=unset HOME=unset PATH=/usr/bin:/bin\n', err: 'to-stderr\n' })
  })
})

describe('prepare.sh\'s check of the root\'s ps', () => {
  it.each(PREPARES)('red: %s compares the stdout of the root\'s ps alone with its pid, and shows stderr apart when the check fails', (f) => {
    const t = code(f)
    const line = t.split('\n').find((l) => /PSOUT=\$\("\$(?:PS|R\/psbin\/ps)" -p \$\$ -o pid=/.test(l))
    expect(line, 'the ps check line').toBeDefined()
    expect(line).toMatch(/ 2>"\$(?:ROOT|R)\/run\/ps-check\.err"\); PSRC=\$\?/)
    expect(line).not.toMatch(/2>&1|2>\/dev\/null/)
    expect(t).toMatch(/stderr '\$PSERR'/)
  })
})

describe('the root\'s bun is checked before the broker first runs it, and never re-signed under it', () => {
  it('red: prepare.sh (S5, with the broker already running on bun) re-signs no bun: only the daemon, when its signature is invalid', () => {
    const t = code('scripts/leader-switch/real/mac/prepare.sh')
    const resign = t.split('\n').filter((l) => /codesign\s+--force/.test(l))
    expect(resign.length).toBeGreaterThan(0)
    for (const l of resign) expect(l).not.toMatch(/\$BUN|bin\/bun|\$f\b/)
    expect(t).not.toMatch(/for f in "\$BUN"/)
    expect(t).toMatch(/codesign -v "\$BUN"/)
  })
  it('red: check-bun.sh (S4a) re-signs only <root>/bin/bun, refuses any root but /private/tmp/wrb-*, and says ready only last', () => {
    const t = code('scripts/leader-switch/real/mac/check-bun.sh')
    for (const l of t.split('\n').filter((x) => /codesign\s+--force/.test(x))) expect(l).toMatch(/codesign --force -s - "\$BUN"/)
    expect(t).toContain('BUN="$ROOT/bin/bun"')
    const run = (root: string) => spawnSync('sh', [path.join(REPO, 'scripts/leader-switch/real/mac/check-bun.sh'), root], { encoding: 'utf8' })
    for (const bad of ['/tmp/wrb-ab', '', '/private/tmp/x']) {
      const r = run(bad)
      expect(r.status).toBe(2)
      expect(r.stdout).toMatch(/^check-bun: refusing root/)
    }
    // On this host there is no such root: no bun, exit 2, never "ready".
    const r = run('/private/tmp/wrb-0000ab')
    expect(r.status).toBe(2)
    expect(r.stdout).not.toContain('check-bun: ready')
  })
})

describe('the sandbox profile names the broker\'s socket, exactly', () => {
  it('allows connecting to <root>/run/ps.sock by its literal path (inside the root\'s unix-socket rule, nothing wider)', () => {
    const p = renderSandboxProfile({ root: '/private/tmp/wrb-ab12cd', home: '/Users/sam' })
    expect(p).toContain('(allow network-outbound (remote unix-socket (path-literal "/private/tmp/wrb-ab12cd/run/ps.sock")))')
    const outbound = p.split('\n').filter((l) => l.startsWith('(allow network-outbound'))
    expect(outbound.join('\n')).not.toMatch(/subpath "\/private\/tmp"\)|subpath "\/"\)|remote unix-socket\)/)
  })
})

describe('the broker\'s command: one function for the sheet\'s S4b and the fake Mac\'s', () => {
  it('runs in the root\'s run folder with nothing of the account\'s environment', () => {
    expect(psBrokerCommand('/private/tmp/wrb-ab12cd')).toBe('cd /private/tmp/wrb-ab12cd/run && exec /usr/bin/env -i HOME=/private/tmp/wrb-ab12cd/machine TMPDIR=/private/tmp/wrb-ab12cd/tmp PATH=/usr/bin:/bin:/usr/sbin LC_ALL=C BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 /private/tmp/wrb-ab12cd/bin/bun /private/tmp/wrb-ab12cd/code/scripts/leader-switch/real/mac/ps-broker.ts /private/tmp/wrb-ab12cd')
    for (const bad of ['rel/x', "/tmp/a'b", '/tmp/a b', '/tmp/../x']) expect(() => psBrokerCommand(bad)).toThrow(/plain absolute path/)
  })
  it('red: the sheet\'s S4b line and the fake Mac\'s broker job are the same command', async () => {
    const input = { run: 'ab12cd', root: '/private/tmp/wrb-ab12cd', sd: '/home/u/s', cd: 'clouddev', home: '/Users/sam', commit: 'c'.repeat(40), control: 21000, range: [30000, 65535], fixed: [30000, 32767], decoyPort: 31234, bunVersion: '1.0.0', evidence: '/home/u/ev', freezeRepo: '/Users/sam/src/walnut', task: '0a1b2c3d-1111-2222-3333-444455556666' } as StageInput
    const sheet = renderSheet(input, buildPlan(input), ['code.tgz'])
    // Its output goes to a file on the Mac first; the command itself is the same.
    expect(sheet).toContain(` 2>&1 ; ${psBrokerCommand(input.root)}\n`)
    // The fake: what its transport is asked to spawn (a stand-in child that says it listens).
    const spawned: string[] = []
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: () => true })
    const t = { spawn: (script: string) => { spawned.push(script); setImmediate(() => child.stdout.write('ps-broker: listening on x\n')); return child } } as unknown as Transport
    const R = '/tmp/f/b2b-real'
    const b = await fakeMacPsBroker(t, R, () => {})
    b.stop()
    expect(spawned).toEqual([psBrokerCommand(R)])
  })
})
