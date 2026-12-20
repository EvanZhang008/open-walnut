/**
 * scripts/dev-prod.sh runs the production server under Walnut.app's session host.
 *
 * 2026-11-04, the user: "why it keep asking me". launchd started the compiled file
 * straight from each deploy's new stage directory, and macOS Local Network privacy
 * keys an unbundled program's choice on its path (and Mach-O UUID), so every deploy
 * asked "Allow walnut-darwin-arm64 to find devices on local networks?" again. Under
 * the host the responsible program is Walnut.app, whose one choice holds for every
 * build.
 *
 * The functions are extracted from the script and run for real under every bash
 * here, with a stub walnut file and a stub host, never the deploy itself.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SCRIPT = path.join(import.meta.dirname, '..', '..', 'scripts', 'dev-prod.sh')
const script = fs.readFileSync(SCRIPT, 'utf-8')

function fn(name: string): string {
  const m = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}\\n`, 'm').exec(script)
  expect(m, `function ${name} in dev-prod.sh`).not.toBeNull()
  return m![0]
}

function bashes(): string[] {
  const found = new Map<string, string>()
  for (const c of ['/bin/bash', '/opt/homebrew/bin/bash', '/usr/local/bin/bash', ...(process.env.WALNUT_TEST_BASH ?? '').split(':').filter(Boolean)]) {
    if (c && fs.existsSync(c) && !found.has(fs.realpathSync(c))) found.set(fs.realpathSync(c), c)
  }
  return [...found.values()]
}

/** A stage with a stub walnut file whose `__session-host-approve` answers `status` and logs its argv. */
function fixture(status: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devprod-host-'))
  const host = path.join(dir, 'Applications', 'Walnut.app', 'Contents', 'MacOS', 'Walnut')
  fs.mkdirSync(path.dirname(host), { recursive: true })
  fs.writeFileSync(host, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const file = path.join(dir, 'stage', 'dist-bin', 'walnut-darwin-arm64')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const log = path.join(dir, 'approve.log')
  fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nprintf 'RT=%s\\n' "$WALNUT_RUNTIME_DIR" >> '${log}'\n[ ${status} -eq 0 ] && echo '${host}'\nexit ${status}\n`, { mode: 0o755 })
  return { dir, host, file, log }
}

function run(bash: string, f: ReturnType<typeof fixture>, extra = ''): { prefix: string[]; argv: string[]; stdout: string } {
  const body = [
    'set -euo pipefail',
    'uname() { echo Darwin; }',
    `PORT=3456; LAUNCH_LABEL=com.example.prod; SERVE_ROOT='${f.dir}'; SERVER_LOG='${f.dir}/server.log'; REHEARSAL=0`,
    extra,
    fn('host_prefix_for'), fn('set_server_argv'), fn('launchd_job_argv'), fn('session_host_prefix'),
    `set_server_argv '${f.file}'`,
    `session_host_prefix '${f.file}'`,
    'launchd_job_argv',
    'printf "PREFIX:%s\\n" ${host_prefix[@]+"${host_prefix[@]}"}',
    'printf "ARGV:%s\\n" "${launchd_argv[@]}"',
  ].join('\n')
  const r = spawnSync(bash, ['-c', body], { encoding: 'utf8', env: { ...process.env, TMPDIR: f.dir } })
  expect(r.status, r.stderr).toBe(0)
  const lines = r.stdout.split('\n')
  return {
    prefix: lines.filter((l) => l.startsWith('PREFIX:')).map((l) => l.slice(7)).filter(Boolean),
    argv: lines.filter((l) => l.startsWith('ARGV:')).map((l) => l.slice(5)),
    stdout: r.stdout,
  }
}

describe('dev-prod.sh: the server runs under the session host', () => {
  for (const bash of bashes()) {
    it(`puts the host between the env and the file, for exactly the argv it approved (${bash})`, () => {
      const f = fixture(0)
      const { prefix, argv } = run(bash, f)
      expect(prefix).toEqual([f.host, '--session-host', '--'])
      const at = argv.indexOf(f.host)
      expect(at).toBeGreaterThan(argv.indexOf('/usr/bin/env'))
      expect(argv.slice(at)).toEqual([f.host, '--session-host', '--', f.file, 'web', '--port', '3456'])
      // The env assignments (the runtime dir) stay in front of the host, which passes them on.
      expect(argv.slice(0, at).some((a) => a.startsWith('WALNUT_RUNTIME_DIR='))).toBe(true)
      const approved = fs.readFileSync(f.log, 'utf8').split('\n')
      expect(approved.slice(0, 6)).toEqual(['__session-host-approve', '--', f.file, 'web', '--port', '3456'])
      expect(approved).toContain(`RT=${path.join(f.dir, 'stage', 'runtime')}`)
      fs.rmSync(f.dir, { recursive: true, force: true })
    })

    it(`runs the file directly when it cannot approve itself (no app, an old build) (${bash})`, () => {
      const f = fixture(3)
      const { prefix, argv, stdout } = run(bash, f)
      expect(prefix).toEqual([])
      expect(argv.slice(argv.indexOf(f.file))).toEqual([f.file, 'web', '--port', '3456'])
      expect(stdout).toMatch(/runs as its own program/)
      fs.rmSync(f.dir, { recursive: true, force: true })
    })

    it(`a relaunch after the host refused, and WALNUT_SESSION_HOST=0, never ask the file (${bash})`, () => {
      for (const extra of ['host_plain=1', 'export WALNUT_SESSION_HOST=0']) {
        const f = fixture(0)
        const { prefix } = run(bash, f, extra)
        expect(prefix).toEqual([])
        expect(fs.existsSync(f.log)).toBe(false)
        fs.rmSync(f.dir, { recursive: true, force: true })
      }
    })
  }

  for (const bash of bashes()) {
    it(`reads a host refusal (exit 125) from launchd, and nothing else as one (${bash})`, () => {
      // `after`: lines launchctl prints past the exit code, as the real one does (its whole job record).
      const probe = (lastExit: string, after = 0) => spawnSync(bash, ['-c', [
        'set -euo pipefail', 'LAUNCHD_DOMAIN=gui/501; LAUNCH_LABEL=com.example.prod',
        `launchctl() { printf 'gui/501/x = {\n\tstate = running\n\tlast exit code = ${lastExit}\n'; for i in $(seq 1 ${after}); do printf '\tline %s = a field of the job record\n' "$i"; done; printf '}\n'; }`,
        fn('session_host_refused'), 'if session_host_refused; then echo REFUSED; else echo FINE; fi',
      ].join('\n')], { encoding: 'utf8' }).stdout.trim()
      expect(probe('125')).toBe('REFUSED')
      // 2026-12-20: piped into `grep -q`, a refusal with more output after it read FINE every time
      // (grep quit at the match, launchctl died of SIGPIPE, pipefail failed the pipe).
      expect(probe('125', 1_000)).toBe('REFUSED')
      expect(probe('0', 1_000)).toBe('FINE')
      expect(probe('0')).toBe('FINE')
      expect(probe('1')).toBe('FINE')
      expect(probe('(never exited)')).toBe('FINE')
    })
  }

  it('a host refusal during readiness relaunches the same build directly, once', () => {
    const loop = script.slice(script.indexOf('host_retry_done=0'), script.indexOf('Server failed its bounded readiness check.'))
    expect(loop).toMatch(/session_host_refused; then\n\s+host_retry_done=1/)
    expect(loop).toMatch(/remove_launchd_job \|\| true\n\s+host_plain=1\n\s+server_log_baseline=[^\n]+\n\s+launch_server "\$SERVER_FILE"\n\s+host_plain=0/)
    // Before the first-output fast fail, so the refusal's own log line is not taken for the server's.
    expect(loop.indexOf('session_host_refused')).toBeLessThan(loop.indexOf('FIRSTLOG_SECS * 2'))
    // The approve's words never land in the server log the fast fail reads.
    expect(fn('session_host_prefix')).not.toMatch(/SERVER_LOG/)
  })

  it('the launchd path asks for the host', () => {
    expect(fn('launch_server')).toMatch(/if \(\( use_launchd \)\); then\n\s*session_host_prefix "\$1"/)
  })

  // 2026-11-11: a rollback launched straight from its stage asked for local network access again.
  // Now it runs under the host, and anything the host does wrong leaves it for the file itself.
  for (const bash of bashes()) {
    it(`a rollback runs under the host, and a host that fails it in any way relaunches the last good file directly (${bash})`, () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devprod-rb-'))
      const go = (o: { endedBadly?: boolean; serves?: boolean; writes?: boolean; refusedBefore?: boolean }) => spawnSync(bash, ['-c', [
        'set -euo pipefail',
        `PORT=3456; LKG_DIR='${dir}/lkg'; REPO_ROOT='${dir}'; BUN_BIN=true; HOME='${dir}'; use_launchd=1; FIRSTLOG_SECS=1`,
        `SERVER_LOG='${dir}/server.log'; : > "$SERVER_LOG"; host_retry_done=${o.refusedBefore ? 1 : 0}`,
        `lkg_file() { echo '${dir}/lkg/dist-bin/walnut-darwin-arm64'; }`,
        `stage_lkg_for_rollback() { echo '${dir}/rb'; }`,
        'launch_server() { echo "LAUNCH:plain=${host_plain:-0}"; if [ "${host_plain:-0}" = 1 ]; then host_prefix=(); else host_prefix=(/A/Walnut.app/Contents/MacOS/Walnut --session-host --); fi; ' +
          (o.writes ? 'echo booting >> "$SERVER_LOG"; ' : '') + '}',
        `launchd_job_ended_badly() { ${o.endedBadly ? 'return 0' : 'return 1'}; }`,
        `curl() { ${o.serves ? 'return 0' : 'return 1'}; }`,
        'sleep() { :; }', 'seq() { echo 1 2 3 4 5 6; }',
        'remove_launchd_job() { echo REMOVED; }',
        'wait_for_config_ready() { echo WAITED; return 0; }',
        fn('restore_serving_dist'), fn('rollback_to_lkg'), 'rollback_to_lkg',
      ].join('\n')], { encoding: 'utf8' })
      const lines = (r: ReturnType<typeof go>) => { expect(r.status, r.stderr).toBe(0); return r.stdout.trim().split('\n') }
      const toPlain = ['LAUNCH:plain=0', 'REMOVED', 'LAUNCH:plain=1', 'WAITED']
      expect(lines(go({ endedBadly: true, writes: true }))).toEqual(toPlain)
      expect(lines(go({ writes: false }))).toEqual(toPlain) // a host that never wrote a byte
      expect(lines(go({ serves: true }))).toEqual(['LAUNCH:plain=0'])
      const slow = go({ writes: true })
      expect(lines(slow)).toEqual(['LAUNCH:plain=0'])
      expect(slow.stderr).toMatch(/not ready after 90s; left running/)
      expect(lines(go({ refusedBefore: true }))).toEqual(['LAUNCH:plain=1', 'WAITED'])
      fs.rmSync(dir, { recursive: true, force: true })
    })

    it(`reads a job that ended badly from launchd: a non-zero exit or a signal, never a first run or a clean exit (${bash})`, () => {
      const probe = (state: string) => spawnSync(bash, ['-c', [
        'set -euo pipefail', 'LAUNCHD_DOMAIN=gui/501; LAUNCH_LABEL=com.example.prod',
        `launchctl() { printf 'gui/501/x = {\n\tstate = waiting\n${state}}\n'; }`,
        fn('launchd_job_ended_badly'), 'if launchd_job_ended_badly; then echo BAD; else echo FINE; fi',
      ].join('\n')], { encoding: 'utf8' }).stdout.trim()
      expect(probe('\tlast exit code = 125\n')).toBe('BAD')
      expect(probe('\tlast exit code = 1\n')).toBe('BAD')
      // The rest of the job record after the line (the real output's shape) leaves the verdict alone.
      expect(probe(`\tlast exit code = 1\n${'\tfield = a value of the job record\n'.repeat(1_000)}`)).toBe('BAD')
      expect(probe('\tlast terminating signal = Killed: 9\n')).toBe('BAD')
      expect(probe('\tlast exit code = 0\n')).toBe('FINE')
      expect(probe('\tlast exit code = (never exited)\n')).toBe('FINE')
      expect(probe('')).toBe('FINE')
    })
  }

  it('the server is approved before the old one is stopped, and its launch reuses that approval', () => {
    const preapprove = script.indexOf('host_prefix_for "$SERVER_FILE" web --port "$PORT"')
    expect(preapprove).toBeGreaterThan(0)
    expect(preapprove).toBeLessThan(script.indexOf('existing_pids="$(listener_pids)"'))
    expect(preapprove).toBeLessThan(script.indexOf('\nuse_launchd=0\n'))
    expect(fn('session_host_prefix')).toMatch(/"\$1" == "\$preapproved_file"/)
  })

  for (const bash of bashes()) {
    it(`approves exactly the argv each run gives the host, with its runtime dir (${bash})`, () => {
      const f = fixture(0)
      const r = spawnSync(bash, ['-c', [
        'set -euo pipefail', 'uname() { echo Darwin; }', fn('host_prefix_for'),
        `host_env=(WALNUT_RUNTIME_DIR='${f.dir}/plugincheck/runtime')`,
        `host_prefix_for --once '${f.file}' __plugin-check --dir '${f.dir}/plugins' --deadline-ms 120000`,
        'printf "PREFIX:%s\\n" ${host_prefix[@]+"${host_prefix[@]}"}',
      ].join('\n')], { encoding: 'utf8', env: { ...process.env, TMPDIR: f.dir } })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stdout.split('\n').filter((l) => l.startsWith('PREFIX:')).map((l) => l.slice(7))).toEqual([f.host, '--session-host', '--'])
      expect(fs.readFileSync(f.log, 'utf8').split('\n')).toEqual([
        '__session-host-approve', '--once', '--', f.file, '__plugin-check', '--dir', `${f.dir}/plugins`, '--deadline-ms', '120000',
        `RT=${f.dir}/plugincheck/runtime`, '',
      ])
      fs.rmSync(f.dir, { recursive: true, force: true })
    })

    it(`kill_with_children ends the host and both generations under it, and never pid 1 (${bash})`, () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devprod-kill-'))
      // A stand-in for host gen1 -> gen2 -> the file: three sleeping shells, each the parent of the next.
      const r = spawnSync(bash, ['-c', [
        fn('kill_with_children'),
        `/bin/sh -c '/bin/sh -c "/bin/sleep 60 & echo \$! > ${dir}/g3; wait" & echo $! > ${dir}/g2; wait' &`,
        'root=$!', `while [ ! -s ${dir}/g3 ]; do /bin/sleep 0.1; done`,
        `g2=$(cat ${dir}/g2); g3=$(cat ${dir}/g3)`,
        'kill_with_children 9 "$root"', '/bin/sleep 0.3',
        'for p in "$root" "$g2" "$g3"; do if kill -0 "$p" 2>/dev/null; then echo "ALIVE:$p"; kill -9 "$p" 2>/dev/null; fi; done',
        'echo DONE',
      ].join('\n')], { encoding: 'utf8', timeout: 20_000 })
      expect(r.stdout, r.stderr).toMatch(/DONE/)
      expect(r.stdout).not.toMatch(/ALIVE/)
      // The input floor, with kill and ps stubbed so nothing real is ever signalled.
      const floor = spawnSync(bash, ['-c', [
        'kill() { echo "KILL $*"; }', 'ps() { printf "  5 1\\n  6 0\\n"; }', fn('kill_with_children'),
        'kill_with_children 9 1', 'kill_with_children 9 0', 'kill_with_children 9 not-a-pid', 'kill_with_children 9 ""',
        'echo END',
      ].join('\n')], { encoding: 'utf8' })
      expect(floor.stdout.trim()).toBe('END')
      fs.rmSync(dir, { recursive: true, force: true })
    })
  }
})
