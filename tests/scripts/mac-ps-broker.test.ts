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
import { spawn } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { answerPsRequest, judgePsArgv, psClientScript, psEnvOf, psSocketOf, runPsClient, startPsBroker } from '../../scripts/leader-switch/mac-ps-broker.js'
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

describe('ratchet: prepare.sh never copies a system program into the root', () => {
  const SYSTEM = /(?:^|[\s;&|(])(?:\/[\w/]*\/)?(?:cp|ditto|install|ln)\b[^\n;&|]*?(?:^|[\s'"=])(\/bin|\/sbin|\/usr\/bin|\/usr\/sbin|\/usr\/libexec|\/System)\//m
  it.each(PREPARES)('%s: no cp, ditto, install or ln of a path in /bin, /sbin, /usr/bin, /usr/sbin, /usr/libexec or /System', (f) => {
    expect(SYSTEM.exec(code(f))?.[0] ?? null).toBeNull()
  })
  it('the check itself sees the forms a copy takes', () => {
    for (const bad of ['/bin/cp /bin/ps "$PS"', 'cp /bin/ps "$R/psbin/ps"', 'ditto /usr/bin/top x', 'install -m 755 /usr/sbin/lsof x', 'ln -s /usr/libexec/x y', 'mkdir a && cp -p /System/x y']) expect(SYSTEM.test(bad), bad).toBe(true)
    for (const ok of ['ln -sf ../psbin/ps "$R/bin/ps"', 'cp bun /x/bin/bun', '/bin/chmod 755 "$PS"']) expect(SYSTEM.test(ok), ok).toBe(false)
  })
  it.each(PREPARES)('%s: <root>/psbin/ps is the client script (the same text as psClientScript), linked as <root>/bin/ps', (f) => {
    const t = fs.readFileSync(path.join(REPO, f), 'utf8')
    const v = f.includes('fake-mac') ? '$R' : '$ROOT'
    const m = /cat > "\$(?:ROOT|R)\/psbin\/ps" <<PSCLIENT[^\n]*\n([\s\S]*?)\nPSCLIENT\n/.exec(t)
    expect(m, 'a heredoc PSCLIENT writing psbin/ps').not.toBeNull()
    // The heredoc expands the root and keeps "$@" (written \$@): as sh writes it for the root /r.
    expect(`${m![1]!.split(v).join('/r').replace('\\$@', '$@')}\n`).toBe(psClientScript('/r'))
    expect(t).toContain(`ln -sf ../psbin/ps "${v}/bin/ps"`)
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
  ['scripts/leader-switch/real/mac/run-pids.sh', ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=']],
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
  ])('refuses %s', (_, argv, why) => { expect(judgePsArgv(argv)).toMatch(why) })
})

describe('psEnvOf: only LC_ALL, LANG, TZ and COLUMNS, plain values', () => {
  it('keeps the four, drops everything else and a TZ that names a file', () => {
    expect(psEnvOf({ LC_ALL: 'C', LANG: 'en_US.UTF-8', TZ: 'UTC', COLUMNS: '200', HOME: '/x', PATH: CALLER_PATH, DYLD_INSERT_LIBRARIES: '/x.dylib' })).toEqual({ LC_ALL: 'C', LANG: 'en_US.UTF-8', TZ: 'UTC', COLUMNS: '200' })
    expect(psEnvOf({ TZ: 'America/Los_Angeles' })).toEqual({ TZ: 'America/Los_Angeles' })
    for (const tz of ['/etc/x', ':/etc/x', '../x', 'a b']) expect(psEnvOf({ TZ: tz })).toEqual({})
    expect(psEnvOf({ LANG: 'a/b' })).toEqual({})
  })
})

/** A stand-in ps: prints its argv one a line, then the variables it got, exits with $FAKE_EXIT_CODE's stand-in (an argv "-p 7" exits 1). */
function fakePs(dir: string): { ps: string; ran: string } {
  const ran = path.join(dir, 'ran')
  const ps = path.join(dir, 'fake-ps')
  fs.writeFileSync(ps, `#!/bin/sh\necho run >> '${ran}'\nfor a; do echo "arg $a"; done\necho "env LC_ALL=\${LC_ALL-unset} TZ=\${TZ-unset} HOME=\${HOME-unset} PATH=$PATH"\necho to-stderr >&2\n[ "$*" = "-p 7" ] && exit 1\nexit 0\n`, { mode: 0o755 })
  return { ps, ran }
}
async function broker() {
  const root = path.join(tmp(), 'b2b-real')
  fs.mkdirSync(path.join(root, 'run'), { recursive: true })
  const f = fakePs(path.dirname(root))
  const b = await startPsBroker({ root, socket: psSocketOf(root), ps: f.ps, everyMs: 50 })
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
    expect(err.text()).toMatch(/no ps broker answers at .*ps\.sock.*\/bin\/ps is never run here/)
  })
  it('ends once its root is gone, and removes its socket', async () => {
    const { root, b } = await broker()
    fs.rmSync(root, { recursive: true, force: true })
    await b.closed
    expect(fs.existsSync(psSocketOf(root))).toBe(false)
  })
  it('refuses to start over an existing socket', async () => {
    const { root, ps } = await broker()
    await expect(startPsBroker({ root, socket: psSocketOf(root), ps })).rejects.toThrow(/already there/)
  })
  it('the client script prepare.sh writes runs the real client with bun, end to end', async () => {
    const { root } = await broker()
    fs.mkdirSync(path.join(root, 'bin'))
    fs.symlinkSync(process.execPath, path.join(root, 'bin', 'bun'))
    fs.symlinkSync(REPO, path.join(root, 'code'))
    fs.mkdirSync(path.join(root, 'psbin'))
    fs.writeFileSync(path.join(root, 'psbin', 'ps'), psClientScript(root), { mode: 0o755 })
    const r = await new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const c = spawn(path.join(root, 'psbin', 'ps'), ['-o', 'lstart=', '-p', '4242'], { env: { PATH: guardedPath([], '/bin:/usr/bin'), LC_ALL: 'C' } })
      let out = ''; let err = ''
      c.stdout.on('data', (d) => { out += d }); c.stderr.on('data', (d) => { err += d })
      c.on('close', (code) => resolve({ code, out, err }))
    })
    expect(r).toEqual({ code: 0, out: 'arg -o\narg lstart=\narg -p\narg 4242\nenv LC_ALL=C TZ=unset HOME=unset PATH=/usr/bin:/bin\n', err: 'to-stderr\n' })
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
