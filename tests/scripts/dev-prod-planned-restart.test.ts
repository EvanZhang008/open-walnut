/**
 * scripts/dev-prod.sh writes the planned-restart marker (src/core/planned-restart.ts) so
 * the outgoing server's feature-node journal says "deploy", not a bare SIGTERM. Written
 * only after every guard passed (the drain is the last one), before the first stop, and
 * never by a dry run. The writer runs here on its own against a temp HOME.
 *
 * The stopping server takes the marker once, so a second stop in one deploy (a rollback after the
 * checks failed, a listener the deploy did not start) found none and told its hosts the stop was no
 * restart. Every stop of a serving server in dev-prod.sh and devprod-launcher.sh now goes through
 * planned_stop, which writes a fresh one first; the ratchet below lists every stop in both scripts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { parsePlannedRestart } from '../../src/core/planned-restart.js'

const REPO = path.join(import.meta.dirname, '..', '..')
const script = fs.readFileSync(path.join(REPO, 'scripts', 'dev-prod.sh'), 'utf-8')
const launcherLib = fs.readFileSync(path.join(REPO, 'scripts', 'lib', 'devprod-launcher.sh'), 'utf-8')

/** The marker's writer and planned_stop, as dev-prod.sh defines them. */
function writer(): string {
  const start = script.indexOf('PLANNED_RESTART_FILE=')
  const fnStart = script.indexOf('write_planned_restart() {', start)
  const fnEnd = script.indexOf('\n}\n', fnStart)
  const stop = script.indexOf('\nplanned_stop() {', fnEnd)
  const stopEnd = script.indexOf('\n', stop + 1)
  expect(start).toBeGreaterThan(-1)
  expect(fnEnd).toBeGreaterThan(fnStart)
  expect(stop).toBeGreaterThan(fnEnd)
  return script.slice(start, stopEnd + 1)
}

let home = ''
afterEach(() => { if (home) fs.rmSync(home, { recursive: true, force: true }) })

function run(env: Record<string, string>, body = 'write_planned_restart\necho WROTE'): string {
  return execFileSync('bash', ['-c', `set -euo pipefail\n${writer()}\n${body}`], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env }, encoding: 'utf-8',
  })
}

describe('dev-prod.sh planned-restart marker', () => {
  it('writes { at, reason: deploy, build } into the data home\'s local/, readable by the server', () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-devprod-plan-'))
    fs.mkdirSync(path.join(home, '.open-walnut'))
    expect(run({ HOME: home, REPO_ROOT: REPO })).toContain('WROTE')
    const raw = fs.readFileSync(path.join(home, '.open-walnut', 'local', 'planned-restart.json'), 'utf8')
    const parsed = parsePlannedRestart(raw, Date.now())
    expect(parsed?.reason).toBe('deploy')
    const head = execFileSync('git', ['-C', REPO, 'rev-parse', '--short=9', 'HEAD'], { encoding: 'utf-8' }).trim()
    expect(parsed?.build).toBe(head)
    expect(fs.readdirSync(path.join(home, '.open-walnut', 'local'))).toEqual(['planned-restart.json'])
  })

  it('writes a rehearsal\'s marker into the rehearsal\'s home, and nothing at all without a data home', () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-devprod-plan-'))
    fs.mkdirSync(path.join(home, 'rehearsal'))
    run({ HOME: home, REPO_ROOT: REPO, REHEARSAL_HOME: path.join(home, 'rehearsal') })
    expect(fs.existsSync(path.join(home, 'rehearsal', 'local', 'planned-restart.json'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.open-walnut'))).toBe(false)
    // No data home, no git: still exit 0 and write nothing (a deploy never fails on it).
    const bare = path.join(home, 'bare')
    fs.mkdirSync(bare)
    expect(run({ HOME: bare, REPO_ROOT: path.join(home, 'nowhere') })).toContain('WROTE')
    expect(fs.readdirSync(bare)).toEqual([])
  })

  it('is written after the last guard (the drain) and before the first stop, never on the dry-run path', () => {
    const call = script.indexOf('\nwrite_planned_restart\n')
    const drain = script.indexOf('\ndrain_active_turns\n')
    const dryRunExit = script.indexOf('[dry-run] stopping before build, server kill and launch')
    const launchdRemove = script.indexOf('  if ! planned_stop remove_launchd_job; then\n', script.indexOf('  use_launchd=1\n'))
    const killExisting = script.indexOf('kill -15 $existing_pids')
    for (const at of [call, drain, dryRunExit, launchdRemove, killExisting]) expect(at).toBeGreaterThan(-1)
    expect(script.indexOf('\nwrite_planned_restart\n', call + 1)).toBe(-1)
    expect(call).toBeGreaterThan(drain)
    expect(call).toBeGreaterThan(dryRunExit)
    expect(call).toBeLessThan(launchdRemove)
    expect(call).toBeLessThan(killExisting)
  })

  it('planned_stop writes a fresh marker before each stop it runs, and passes the stop\'s own status on', () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-devprod-plan-'))
    fs.mkdirSync(path.join(home, '.open-walnut'))
    const file = path.join(home, '.open-walnut', 'local', 'planned-restart.json')
    // Each stop takes the marker (as the stopping server does); the next stop still finds one.
    const out = run({ HOME: home, REPO_ROOT: REPO }, [
      `take() { if [ -f '${file}' ]; then echo "took:$1"; rm -f '${file}'; else echo "none:$1"; fi; }`,
      'planned_stop take first', 'planned_stop take second',
      'if planned_stop false; then echo "status:0"; else echo "status:$?"; fi',
    ].join('\n'))
    expect(out.trim().split('\n')).toEqual(['took:first', 'took:second', 'status:1'])
    expect(parsePlannedRestart(fs.readFileSync(file, 'utf8'), Date.now())?.reason).toBe('deploy')
  })
})

/**
 * Every stop in the two deploy scripts: a launcher request, a launchd job's removal, a signal. Each
 * one that can end a server that serves this deploy's port goes through planned_stop; the rest are
 * named here with why they cannot. A new stop fails here until someone decides which it is.
 */
describe('every stop of a serving server writes the marker first', () => {
  const STOP = /\bsvc_request (?:switch|rollback)\b|(?<![\w-])remove_launchd_job\b(?!\(\))|\blaunchctl (?:bootout|remove)\b|(?<![\w-])kill (?!-0\b)\S+|\bkill_with_children \S+/g
  // A SIGKILL runs no stop at all: no notice to send, no marker to take (the TERM before it had one).
  const SIGKILL = /^(?:kill -9|kill -KILL|kill_with_children 9)$/
  // Keyed by file, function and the line without planned_stop: one entry may stand for equal lines.
  const notServing: Record<string, string> = {
    'scripts/dev-prod.sh:kill_with_children: kill "-$sig" "$p" 2>/dev/null || true': 'the helper itself; its callers send SIGKILL to a smoke or check run',
    'scripts/dev-prod.sh:smoke_cleanup: kill -15 "$SMOKE_PID" 2>/dev/null || true': 'the smoke server runs on a temp home and port',
    'scripts/dev-prod.sh:smoke_cleanup: kill -15 "$dpid" 2>/dev/null || true': 'the smoke server\'s own daemon, on its temp home',
    'scripts/dev-prod.sh:remove_launchd_job: launchctl bootout "$d/$LAUNCH_LABEL" >/dev/null 2>&1 || true': 'the helper itself; its callers are listed here',
    'scripts/dev-prod.sh:main: kill -15 "$spid" 2>/dev/null || true': 'a stray server that never bound the port: it serves nothing',
    'scripts/dev-prod.sh:launch_server: launchctl remove "$LAUNCH_LABEL" >/dev/null 2>&1 || true': 'the new server\'s own start, before it served: a submit that landed in another domain',
    'scripts/dev-prod.sh:launch_server: remove_launchd_job || break': 'the new server\'s own start: a job launchd registered but never spawned',
    'scripts/dev-prod.sh:launch_server: remove_launchd_job || true': 'the new server\'s own start: a job launchd registered but never spawned',
    'scripts/dev-prod.sh:rollback_to_lkg: remove_launchd_job || true': 'a rollback server the session host never let answer',
    'scripts/dev-prod.sh:main: remove_launchd_job || true': 'a new server the session host refused (exit 125): it never served',
    'scripts/dev-prod.sh:main: remove_launchd_job || echo "Until it goes, KeepAlive can relaunch a duplicate: launchctl bootout $LAUNCHD_DOMAIN/$LAUNCH_LABEL" >&2': 'a job whose server does not hold the port: another server serves it',
    'scripts/lib/devprod-launcher.sh:svc_first_start: svc_request switch "$svc_run" "${build:0:12}"': 'the first install: nothing serves yet (the launcher starts its seed after this request)',
    'scripts/lib/devprod-launcher.sh:svc_first_start: remove_launchd_job || true': 'a launcher that would not load or start: nothing it started serves',
    'scripts/lib/devprod-launcher.sh:svc_write_run: printf \'%s\\n\' \'trap \'"\'"\'term=1; [ -n "$c" ] && kill -TERM "$c" 2>/dev/null\'"\'"\' TERM INT HUP\'': 'text of the run script it writes: its own TERM passed to its child',
  }
  type Site = { key: string; line: number; routed: boolean }
  function sites(): Site[] {
    const out: Site[] = []
    for (const [file, text] of [['scripts/dev-prod.sh', script], ['scripts/lib/devprod-launcher.sh', launcherLib]] as const) {
      let fn = 'main'
      text.split('\n').forEach((line, i) => {
        const def = line.match(/^([a-z_][a-z0-9_]*)\(\) \{(.*)$/)
        if (def) { if (!def[2]!.trim().endsWith('}')) fn = def[1]!; return }
        if (/^\}/.test(line)) { fn = 'main'; return }
        if (/^\s*#/.test(line)) return
        // Words a deploy prints (a command to run by hand) are not a stop.
        const code = line.replace(/\becho ".*$/, '')
        for (const m of code.matchAll(STOP)) {
          if (SIGKILL.test(m[0])) continue
          const routed = code.slice(0, m.index).endsWith('planned_stop ')
          out.push({ key: `${file}:${fn}: ${line.trim().replace(/planned_stop /g, '')}`, line: i + 1, routed })
        }
      })
    }
    return out
  }

  it('each one goes through planned_stop or is named as one that ends no serving server', () => {
    const all = sites()
    expect(all.filter((s) => !s.routed && !(s.key in notServing)).map((s) => `${s.key} (line ${s.line})`)).toEqual([])
    // Nothing listed here goes through planned_stop, and every entry still names a stop.
    expect(all.filter((s) => s.routed && s.key in notServing).map((s) => s.key)).toEqual([])
    expect(Object.keys(notServing).filter((k) => !all.some((s) => s.key === k))).toEqual([])
  })

  it('covers the stops the bug named, and planned_stop is defined before the launcher lib is sourced', () => {
    const routed = sites().filter((s) => s.routed).map((s) => s.key)
    const has = (fn: string, what: string) => routed.filter((k) => k.startsWith(fn) && k.includes(what)).length
    expect(has('scripts/lib/devprod-launcher.sh:svc_switch:', 'svc_request rollback')).toBe(2)
    expect(has('scripts/lib/devprod-launcher.sh:svc_switch:', 'svc_request switch')).toBe(1)
    expect(has('scripts/lib/devprod-launcher.sh:svc_stop_foreign_listener:', 'kill -15')).toBe(1)
    expect(has('scripts/lib/devprod-launcher.sh:svc_uninstall:', 'remove_launchd_job')).toBe(1)
    expect(has('scripts/dev-prod.sh:main:', 'remove_launchd_job; then')).toBe(1)
    expect(has('scripts/dev-prod.sh:main:', 'kill -15 $existing_pids')).toBe(1)
    expect(has('scripts/dev-prod.sh:stop_new_server:', '')).toBe(2)
    expect(has('scripts/dev-prod.sh:restore_serving_dist:', 'kill -15')).toBe(1)
    expect(script.indexOf('\nplanned_stop() {')).toBeGreaterThan(-1)
    expect(script.indexOf('\nplanned_stop() {')).toBeLessThan(script.indexOf('source "$REPO_ROOT/scripts/lib/devprod-launcher.sh"'))
  })

  it('a handover handed back (nothing stopped) takes its marker away, by the words the launcher writes', () => {
    const launcher = fs.readFileSync(path.join(REPO, 'src', 'providers', 'service-launcher-script.ts'), 'utf-8')
    expect(launcher).toContain('before the old one let go; the old version kept serving')
    const fn = launcherLib.slice(launcherLib.indexOf('\nsvc_switch() {'), launcherLib.indexOf('\n}\n', launcherLib.indexOf('\nsvc_switch() {')))
    expect(fn).toContain('case "$svc_reason" in *"the old version kept serving"*) rm -f "$PLANNED_RESTART_FILE"')
  })

  it('every rollback_to_lkg comes after the stop of what served (through planned_stop) or after it died', () => {
    for (const [name, text] of [['dev-prod.sh', script], ['devprod-launcher.sh', launcherLib]] as const) {
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        if (line.trim() !== 'rollback_to_lkg') return
        const before = lines.slice(Math.max(0, i - 4), i).join('\n')
        expect(/\bstop_new_server\b|\bsvc_uninstall\b|exited before becoming ready/.test(before), `${name}:${i + 1}\n${before}`).toBe(true)
      })
    }
  })
})
