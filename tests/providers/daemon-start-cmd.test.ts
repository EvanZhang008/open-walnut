import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { buildDaemonStartCmd, buildDaemonStopCmd } from '../../src/providers/daemon-start-cmd.js'
import { guardedPath } from '../setup/exec-guard.js'

const execFileAsync = promisify(execFile)

// Behavior tests for the daemon start command: we EXECUTE the generated shell
// against a fake runtime (a script standing in for the daemon binary)
// and assert the daemon actually boots and receives its env. This is what the
// 2026-08-12 clouddev outage taught us — a string-level review missed that
// `nohup VAR=1 cmd` makes nohup exec 'VAR=1' as the program; running the real
// command catches that class of bug (quoting, env passing, nohup semantics)
// without needing SSH or a real daemon.
describe('buildDaemonStartCmd', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-startcmd-'))
  })
  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true })
  })

  /**
   * Fake runtime: writes daemon.pid/daemon.port like the real daemon, dumps
   * its env to env.txt so tests can assert delivery, then sleeps so `kill -0`
   * sees a live pid while confirmRunning runs.
   */
  async function writeFakeRuntime(name: string): Promise<string> {
    const p = path.join(dir, name)
    await fsp.writeFile(p, [
      '#!/bin/sh',
      'if [ "$1" = "--status" ]; then echo "{\\"running\\":true,\\"port\\":41673}"; exit 0; fi',
      `printenv > "${dir}/env.txt"`,
      `echo $$ > "${dir}/daemon.pid"`,
      `echo 41673 > "${dir}/daemon.port"`,
      'sleep 5',
    ].join('\n'), { mode: 0o755 })
    return p
  }

  async function run(cmd: string) {
    return execFileAsync('sh', ['-c', cmd], { encoding: 'utf-8', timeout: 30_000 })
  }

  /**
   * The start fails on its own, not by spinning: the whole poll (22 rounds of 2 s) outlasts
   * run's 30 s limit, which kills the shell, so only a start that broke its poll early exits by itself.
   */
  async function failsFast(cmd: string): Promise<void> {
    const error = await run(cmd).then(() => null, (reason: { killed?: boolean; code?: unknown }) => reason)
    expect(error, 'confirmRunning fails: no port file').not.toBeNull()
    expect(error!.killed, 'the start ended by itself, not by the 30 s limit').toBe(false)
    expect(error!.code).toEqual(expect.any(Number))
  }

  it('the daemon boots and reports running (no env vars)', async () => {
    const fake = await writeFakeRuntime('fake-daemon')
    const { stdout } = await run(buildDaemonStartCmd({ execPath: fake, dir }))
    expect(stdout).toContain('41673')
    expect(stdout).toContain('"running":true')
  })

  it('env vars reach the daemon through nohup (the outage shape)', async () => {
    const fake = await writeFakeRuntime('fake-daemon')
    const cmd = buildDaemonStartCmd({
      execPath: fake,
      dir,
      env: { WALNUT_ENFORCE_SESSION_CRON: '1' },
    })
    const { stdout } = await run(cmd)
    expect(stdout).toContain('"running":true')
    const envDump = await fsp.readFile(path.join(dir, 'env.txt'), 'utf-8')
    expect(envDump).toContain('WALNUT_ENFORCE_SESSION_CRON=1')
    // The start log must NOT contain the nohup exec failure that took
    // clouddev down (nohup tried to run 'VAR=1' as the program).
    const startLog = await fsp.readFile(path.join(dir, 'daemon-start.log'), 'utf-8')
    expect(startLog).not.toContain('failed to run command')
  })

  it('the daemon is started with --start under nohup with env', async () => {
    // Binary fake also answers --status (the binary-deploy confirm path).
    const p = path.join(dir, 'fake-binary')
    await fsp.writeFile(p, [
      '#!/bin/sh',
      'if [ "$1" = "--status" ]; then echo "{\\"running\\":true,\\"port\\":41673}"; exit 0; fi',
      `printenv > "${dir}/env.txt"`,
      `echo $$ > "${dir}/daemon.pid"`,
      `echo 41673 > "${dir}/daemon.port"`,
      'sleep 5',
    ].join('\n'), { mode: 0o755 })
    const cmd = buildDaemonStartCmd({
      execPath: p,
      dir,
      env: { WALNUT_ENFORCE_SESSION_CRON: '1' },
    })
    const { stdout } = await run(cmd)
    expect(stdout).toContain('41673')
    expect(stdout).toContain('"running":true')
    const envDump = await fsp.readFile(path.join(dir, 'env.txt'), 'utf-8')
    expect(envDump).toContain('WALNUT_ENFORCE_SESSION_CRON=1')
  })

  it('a daemon dir and path with spaces (HOME="/home/John Smith") still boot', async () => {
    // The ~/.cache fallback puts the daemon under HOME, and a HOME with a space
    // used to split every path in the start command.
    const spaced = path.join(dir, 'John Smith', '.cache', 'open-walnut')
    await fsp.mkdir(spaced, { recursive: true })
    const exec = path.join(spaced, 'fake daemon')
    await fsp.writeFile(exec, [
      '#!/bin/sh',
      'if [ "$1" = "--status" ]; then echo "{\\"running\\":true,\\"port\\":41673}"; exit 0; fi',
      'printf "%s\\n" "$@" > "$(dirname "$0")/args.txt"',
      'echo $$ > "$(dirname "$0")/daemon.pid"',
      'echo 41673 > "$(dirname "$0")/daemon.port"',
      'sleep 5',
    ].join('\n'), { mode: 0o755 })
    const cmd = buildDaemonStartCmd({ execPath: exec, dir: spaced, env: { WALNUT_DAEMON_DIR: spaced } })
    const { stdout } = await run(cmd)
    expect(stdout).toContain('41673')
    expect(stdout).toContain('"running":true')
    const args = (await fsp.readFile(path.join(spaced, 'args.txt'), 'utf-8')).trim().split('\n')
    expect(args).toEqual(['--start'])
    expect(await fsp.readFile(path.join(spaced, 'daemon-start.log'), 'utf-8')).not.toMatch(/No such file|not found/)
  })

  it('env values with spaces/quotes survive shell quoting', async () => {
    const fake = await writeFakeRuntime('fake-daemon')
    const cmd = buildDaemonStartCmd({
      execPath: fake,
      dir,
      env: { WALNUT_TEST_VALUE: `a b'c$d;e` },
    })
    const { stdout } = await run(cmd)
    expect(stdout).toContain('"running":true')
    const envDump = await fsp.readFile(path.join(dir, 'env.txt'), 'utf-8')
    expect(envDump).toContain(`WALNUT_TEST_VALUE=a b'c$d;e`)
  })

  it('fail-fast: a wrapper exec failure breaks the poll early instead of spinning ~45s', async () => {
    // Point execPath at a file that doesn't exist — the wrapper chain writes
    // its exec-failure line to the start log ("env: ...: No such file" here,
    // since the env prefix hits it first; "nohup: ..." without one), and the
    // poll must bail on iteration 2 (~2s), not run all 22 iterations (~44s).
    const cmd = buildDaemonStartCmd({
      execPath: path.join(dir, 'nonexistent-runtime'),
      dir,
      env: { WALNUT_ENFORCE_SESSION_CRON: '1' },
    })
    await failsFast(cmd)
  })

  it('a daemon killed by SIGILL before it writes a pid is reaped once and logged as walnut-daemon-exit=132', async () => {
    // A build the CPU cannot run dies silently: no shell is left to say so,
    // and without this the poll spun its whole ~45s and the log said nothing.
    const p = path.join(dir, 'fake-daemon-sigill')
    await fsp.writeFile(p, '#!/bin/sh\nkill -ILL $$\n', { mode: 0o755 })
    const cmd = buildDaemonStartCmd({ execPath: p, dir, env: { WALNUT_ENFORCE_SESSION_CRON: '1' } })
    await failsFast(cmd)
    const log = await fsp.readFile(path.join(dir, 'daemon-start.log'), 'utf-8')
    expect(log).toMatch(/walnut-daemon-exit=132\b/)
  })

  it('a daemon that exits non-zero with a loader error keeps that error AND the exit line', async () => {
    const p = path.join(dir, 'fake-daemon-glibc')
    await fsp.writeFile(p, "#!/bin/sh\necho \"daemon: /lib64/libc.so.6: version \\\`GLIBC_2.28' not found\" >&2\nexit 1\n", { mode: 0o755 })
    await failsFast(buildDaemonStartCmd({ execPath: p, dir }))
    const log = await fsp.readFile(path.join(dir, 'daemon-start.log'), 'utf-8')
    expect(log).toContain('GLIBC_2.28')
    expect(log).toContain('walnut-daemon-exit=1')
  })

  it('fail-fast also triggers without an env prefix (bare nohup failure)', async () => {
    const cmd = buildDaemonStartCmd({
      execPath: path.join(dir, 'nonexistent-runtime'),
      dir,
    })
    await failsFast(cmd)
  })

  // 2026-10-24: a dead daemon's files stay, and after a restart (a container's
  // above all) its pid can name another live process. The poll took that `kill -0`
  // for the daemon, so the start reported the dead daemon's port as the new one's.
  describe("readiness never trusts a dead daemon's files", () => {
    let other: ChildProcess | null = null
    beforeEach(async () => {
      other = spawn('sleep', ['60'], { stdio: 'ignore' })
      await fsp.writeFile(path.join(dir, 'daemon.pid'), String(other.pid))
      await fsp.writeFile(path.join(dir, 'daemon.port'), '41673')
    })
    afterEach(() => { other?.kill('SIGKILL'); other = null })

    async function fake(name: string, body: string[]): Promise<string> {
      const p = path.join(dir, name)
      await fsp.writeFile(p, ['#!/bin/sh', 'if [ "$1" = "--status" ]; then echo "{\\"running\\":true}"; exit 0; fi', ...body].join('\n'), { mode: 0o755 })
      return p
    }
    const startOf = (exec: string) => buildDaemonStartCmd({ execPath: exec, dir })

    it('the old pid file names a live process: the start waits for the new daemon and reports its port', async () => {
      // The new daemon takes a moment, so the first polls see only the old files.
      const exec = await fake('fake-daemon', ['sleep 3', `echo 41999 > "${dir}/daemon.port"`, `echo $$ > "${dir}/daemon.pid"`, 'sleep 5'])
      const { stdout } = await run(startOf(exec))
      expect(stdout.split('\n')[0]).toBe('41999')
      expect(stdout).toContain('"running":true')
      expect(stdout).not.toContain('41673')
      expect(other!.exitCode).toBeNull()
    }, 30_000)

    it('the old pid file names a live process and the new daemon dies before it writes: no running line', async () => {
      const exec = await fake('fake-daemon', ['sleep 1', 'exit 1'])
      const failed = await run(startOf(exec)).then(() => null, (err: { stdout?: string }) => err)
      expect(failed).not.toBeNull()
      expect(failed!.stdout ?? '').not.toContain('"running":true')
      expect(await fsp.readFile(path.join(dir, 'daemon-start.log'), 'utf8')).toContain('walnut-daemon-exit=1')
    }, 30_000)

    it('a start that yields to the daemon already running (exit 0, its files untouched) reports that daemon', async () => {
      const exec = await fake('fake-daemon', ['echo 41673', 'exit 0'])
      const { stdout } = await run(startOf(exec))
      expect(stdout.split('\n')[0]).toBe('41673')
      expect(stdout).toContain('"running":true')
    }, 30_000)
  })

  it('rejects invalid env var names and multi-line values', () => {
    expect(() => buildDaemonStartCmd({ execPath: '/x/daemon', dir, env: { 'BAD NAME': '1' } })).toThrow()
    expect(() => buildDaemonStartCmd({ execPath: '/x/daemon', dir, env: { OK: 'a\nb' } })).toThrow()
  })

  it('requires execPath', () => {
    expect(() => buildDaemonStartCmd({ dir } as never)).toThrow()
  })

  it.each(['drain', 'timeout', 'reused', 'unknown', 'warning', 'denied', 'invalid', 'foreign', 'exited-before-signal'])('stop waits for identity exit without deleting markers: %s', async (scenario) => {
    await fsp.writeFile(path.join(dir, 'daemon.pid'), scenario === 'invalid' ? '-1' : '4242')
    const stub = [
      'count=0',
      'kill() { printf \'%s\\n\' "$*" >> "$LAB_DIR/signals"; if [ "$SCENARIO" = exited-before-signal ]; then count=7; return 1; fi; [ "$SCENARIO" != denied ]; }',
      'sleep() { count=$((count+1)); }',
      'ps() {',
      '  if [ "$4" = command= ]; then if [ "$SCENARIO" = foreign ]; then printf \'%s\\n\' unrelated-process; else printf \'%s\\n\' "$LAB_DIR/daemon-linux-x64 --start"; fi; return 0; fi',
      '  if [ "$count" -ge 7 ] && [ "$SCENARIO" = exited-before-signal ]; then return 1; fi',
      '  if [ "$SCENARIO" = unknown ]; then printf \'%s\\n\' \'permission denied\' >&2; return 1; fi',
      '  if [ "$SCENARIO" = warning ]; then printf \'%s\\n\' warning >&2; fi',
      '  if [ "$count" -ge 7 ] && [ "$SCENARIO" = drain ]; then return 1; fi',
      '  if [ "$count" -ge 7 ] && [ "$SCENARIO" = reused ]; then printf \'%s\\n\' new-identity; return 0; fi',
      '  printf \'%s\\n\' old-identity',
      '}',
    ].join('\n')
    // The ps branch, on Linux too: a proc root that is not there.
    const output = await execFileAsync('/bin/sh', ['-c', `${stub}\n${buildDaemonStopCmd(dir, path.join(dir, 'no-proc'))}`], {
      env: { PATH: '/usr/bin:/bin', LAB_DIR: dir, SCENARIO: scenario }, timeout: 5000,
    }).then((result) => ({ ok: true, stdout: result.stdout }), () => ({ ok: false, stdout: '' }))
    expect(output.ok).toBe(['drain', 'reused', 'exited-before-signal'].includes(scenario))
    if (output.ok) expect(output.stdout.trim()).toBe('walnut-daemon-stop-confirmed')
    const signals = await fsp.readFile(path.join(dir, 'signals'), 'utf8').catch(() => '')
    expect(signals).toBe(['unknown', 'warning', 'invalid', 'foreign'].includes(scenario) ? '' : '-TERM 4242\n')
    expect(await fsp.readFile(path.join(dir, 'daemon.pid'), 'utf8')).toBe(scenario === 'invalid' ? '-1' : '4242')
  })

  // 2026-10-23: a slim image has no ps, and asking it failed every stop there, so a
  // host without procps could never take a new daemon. Linux reads /proc instead
  // (a fake one here, so this runs on macOS too).
  it.each(['drain', 'reused', 'foreign', 'gone', 'exited-before-signal', 'empty-stat', 'empty-after-signal'])('on a host with /proc and no ps, stop reads the identity from /proc: %s', async (scenario) => {
    const proc = path.join(dir, 'proc')
    await fsp.mkdir(path.join(proc, 'self'), { recursive: true })
    await fsp.writeFile(path.join(proc, 'self', 'stat'), '1 (sh) S 0')
    await fsp.writeFile(path.join(dir, 'daemon.pid'), '4242')
    const stat = (start: string) => `4242 (daemon) linux) S 1 4242 4242 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 ${start} 1 1`
    if (scenario !== 'gone') {
      await fsp.mkdir(path.join(proc, '4242'), { recursive: true })
      // A stat file that is there but reads empty is no answer, never "gone".
      await fsp.writeFile(path.join(proc, '4242', 'stat'), scenario === 'empty-stat' ? '' : stat('777001'))
      await fsp.writeFile(path.join(proc, '4242', 'cmdline'), scenario === 'foreign' ? 'unrelated-process\0' : `${dir}/daemon-linux-arm64\0--start\0`)
    }
    const stub = [
      'count=0',
      'ps() { printf \'%s\\n\' "ps: not found" >&2; return 127; }',
      'kill() { printf \'%s\\n\' "$*" >> "$LAB_DIR/signals"; if [ "$SCENARIO" = exited-before-signal ]; then rm -f "$LAB_DIR/proc/4242/stat"; return 1; fi; return 0; }',
      'sleep() { count=$((count+1)); if [ "$count" -ge 3 ]; then case "$SCENARIO" in drain) rm -f "$LAB_DIR/proc/4242/stat";; reused) printf \'%s\' "$NEW_STAT" > "$LAB_DIR/proc/4242/stat";; empty-after-signal) : > "$LAB_DIR/proc/4242/stat";; esac; fi; }',
    ].join('\n')
    const output = await execFileAsync('/bin/sh', ['-c', `${stub}\n${buildDaemonStopCmd(dir, proc)}`], {
      env: { PATH: guardedPath([], '/usr/bin:/bin'), LAB_DIR: dir, SCENARIO: scenario, NEW_STAT: stat('888002') }, timeout: 5000,
    }).then((result) => ({ ok: true, stdout: result.stdout }), () => ({ ok: false, stdout: '' }))
    expect(output.ok).toBe(!['foreign', 'empty-stat', 'empty-after-signal'].includes(scenario))
    if (output.ok) expect(output.stdout.trim()).toBe('walnut-daemon-stop-confirmed')
    const signals = await fsp.readFile(path.join(dir, 'signals'), 'utf8').catch(() => '')
    expect(signals).toBe(['foreign', 'gone', 'empty-stat'].includes(scenario) ? '' : '-TERM 4242\n')
  })

  it('never renders a bare VAR= directly after nohup (regression shape)', () => {
    const cmd = buildDaemonStartCmd({ execPath: '/x/daemon', dir, env: { WALNUT_ENFORCE_SESSION_CRON: '1', OTHER: '2' } })
    expect(cmd).not.toMatch(/nohup +[A-Za-z_]+=/)
    expect(cmd).toMatch(/nohup env /)
  })
})
