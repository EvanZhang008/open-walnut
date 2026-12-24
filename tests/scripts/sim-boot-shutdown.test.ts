/**
 * A script that boots an iOS simulator shuts it down again however it ends, and only one it booted
 * itself (2026-12-23: a booted simulator nobody used held 375 of a Mac's 464 runnable threads).
 * One helper does it, walnut_sim_boot in scripts/lib/sim-device.sh:
 *   - every committed script boots a simulator only through it (a raw `simctl boot` or
 *     `bootstatus -b` elsewhere fails here, and so does an xcodebuild test, which boots a
 *     simulator that is down by itself, in a script that does not boot it through the helper first);
 *   - an EXIT trap a script sets after it calls walnut_sim_release;
 *   - run for real against a stand-in xcrun: an exit, a failure, a signal and a SIGKILL shut it
 *     down; one that was up before, or that the machine's queue lent, stays up.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ownGroups } from '../helpers/own-process-group.js'

const ROOT = path.resolve(__dirname, '../..')
const SIMDEV = path.join(ROOT, 'scripts/lib/sim-device.sh')
const U = '0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9'

/** Where a script may boot a simulator without the helper, and why. */
const OWN_BOOT: Record<string, string> = {
  'scripts/lib/sim-device.sh': 'the helper itself',
  'ios-native/tests/fleet/remote-run.sh': 'boots the fleet\'s own simulator under its lock; its trap and watchdog.py shut it down',
  'ios-native/tests/wait-sim-visible.sh': 'runs only on CI runners, throwaway machines, where it restarts the simulator service',
}
const BOOT = /simctl\b[[@\]}"']*\s*,?\s*["']?boot\b|\bbootstatus\b.*["'\s]-b\b/
const XCODEBUILD_TEST = /(xcodebuild|xcodebuild-bounded\.sh|XCBB)[^#]*\s(test|test-without-building)(\s|$)/

const tracked = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n')
  .filter((f) => /\.(sh|bash|zsh|py|mjs|cjs|js|ts|swift)$/.test(f) && !f.startsWith('tests/') && !f.includes('node_modules/') && fs.existsSync(path.join(ROOT, f)))
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')
  .map((text, i) => ({ text, line: i + 1 })).filter((l) => !/^\s*(#|\/\/|\*)/.test(l.text))

describe('every script boots a simulator through walnut_sim_boot', () => {
  it('no committed script boots one any other way', () => {
    expect(tracked.length).toBeGreaterThan(100)
    const raw = tracked.filter((f) => !OWN_BOOT[f]).flatMap((f) => code(f).filter((l) => BOOT.test(l.text)).map((l) => `${f}:${l.line} ${l.text.trim()}`))
    expect(raw, 'boot it with walnut_sim_boot (scripts/lib/sim-device.sh), which shuts down what it booted').toEqual([])
    for (const f of Object.keys(OWN_BOOT)) expect(code(f).some((l) => BOOT.test(l.text)), `${f} still boots one itself`).toBe(true)
  })

  it('a script whose xcodebuild test runs on a simulator boots it through the helper first', () => {
    const runs = tracked.filter((f) => f.endsWith('.sh') && f !== 'ios-native/tests/xcodebuild-bounded.sh' && code(f).some((l) => XCODEBUILD_TEST.test(l.text)))
    expect(runs).toEqual(expect.arrayContaining(['ios-native/tests/ui/run-ui-tests.sh', 'scripts/ios-perf-check.sh']))
    for (const f of runs.filter((x) => !OWN_BOOT[x])) {
      const lines = code(f)
      const boot = lines.find((l) => /\bwalnut_sim_boot\b/.test(l.text))
      const test = lines.find((l) => XCODEBUILD_TEST.test(l.text))!
      expect(boot, `${f}:${test.line} runs xcodebuild test, which boots a simulator that is down: walnut_sim_boot it first`).toBeTruthy()
    }
  })

  it('an EXIT trap set after walnut_sim_boot calls walnut_sim_release', () => {
    const users = tracked.filter((f) => f.endsWith('.sh') && f !== 'scripts/lib/sim-device.sh' && code(f).some((l) => /\bwalnut_sim_boot\b/.test(l.text)))
    expect(users.length).toBeGreaterThan(5)
    const bad: string[] = []
    for (const f of users) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      const lines = code(f)
      const first = lines.find((l) => /\bwalnut_sim_boot\b/.test(l.text))!.line
      for (const l of lines.filter((x) => x.line > first && /^\s*trap\s+(?!-)/.test(x.text) && /\bEXIT\b/.test(x.text))) {
        const handler = l.text.replace(/^\s*trap\s+/, '').replace(/\s+(EXIT|INT|TERM|HUP|\s)+$/, '')
        const fn = handler.match(/^['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?$/)?.[1]
        const body = fn ? src.slice(src.indexOf(`${fn}() {`), src.indexOf('\n}', src.indexOf(`${fn}() {`))) : ''
        if (!/walnut_sim_release/.test(handler) && !(fn && /walnut_sim_release/.test(body))) bad.push(`${f}:${l.line} ${l.text.trim()}`)
      }
    }
    expect(bad, 'the trap replaces the helper\'s: call walnut_sim_release from it').toEqual([])
  })
})

describe('walnut_sim_boot, run against a stand-in xcrun', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-boot-'))
    fs.mkdirSync(path.join(dir, 'bin')); fs.mkdirSync(path.join(dir, 'tmp'))
    fs.writeFileSync(path.join(dir, 'bin/xcrun'), [
      '#!/bin/bash',
      'echo "$*" >> "$FAKE_LOG"',
      'st=$(cat "$FAKE_STATE" 2>/dev/null || echo Shutdown)',
      'case "$1 $2" in',
      '  "simctl list") [ -n "${FAKE_MISSING:-}" ] || printf \'%s\\n\' "-- iOS 26.0 --" "    Walnut Fleet Test ($FAKE_UDID) ($st) " ;;',
      '  "simctl bootstatus") [ -z "${FAKE_SLOW:-}" ] || exec sleep 60; echo Booted > "$FAKE_STATE" ;;',
      '  "simctl shutdown") echo Shutdown > "$FAKE_STATE" ;;',
      'esac',
    ].join('\n'), { mode: 0o755 })
  })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  const env = (extra: Record<string, string> = {}) => ({
    ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, TMPDIR: path.join(dir, 'tmp'),
    FAKE_LOG: path.join(dir, 'log'), FAKE_STATE: path.join(dir, 'state'), FAKE_UDID: U,
    WALNUT_SIM_XCRUN: path.join(dir, 'bin/xcrun'), ...extra,
  })
  const script = (body: string) => {
    const f = path.join(dir, 'run.sh')
    fs.writeFileSync(f, `set -uo pipefail\n. '${SIMDEV}'\n${body}\n`)
    return f
  }
  const log = () => (fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n') : [])
  const shutdowns = () => log().filter((l) => l.startsWith('simctl shutdown'))
  const run = (body: string, extra: Record<string, string> = {}) => spawnSync('bash', [script(body)], { env: env(extra), encoding: 'utf8', timeout: 30_000 })
  const until = async (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return ok() }

  it('shuts down the simulator it booted at an exit, a failure and a set -e stop, once', async () => {
    for (const body of [`walnut_sim_boot "${U}"; exit 0`, `walnut_sim_boot "${U}"; exit 3`, `set -e; walnut_sim_boot "${U}"; false; echo never`, `walnut_sim_boot "${U}"; walnut_sim_boot "${U}"`]) {
      fs.rmSync(path.join(dir, 'log'), { force: true }); fs.rmSync(path.join(dir, 'state'), { force: true })
      const r = run(body)
      expect(r.stdout).not.toContain('never')
      expect(shutdowns(), body).toEqual([`simctl shutdown ${U}`])
      expect(fs.readFileSync(path.join(dir, 'state'), 'utf8').trim()).toBe('Shutdown')
      // The record went with it, so the watcher has nothing to shut down later.
      expect(await until(() => fs.readdirSync(path.join(dir, 'tmp')).length === 0), body).toBe(true)
    }
  })

  it('a TERM, INT or HUP to the run, and a SIGKILL its traps never see, shut it down too', async () => {
    const own = ownGroups(dir)
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL'] as const) {
      fs.rmSync(path.join(dir, 'log'), { force: true }); fs.rmSync(path.join(dir, 'state'), { force: true })
      // Its own process group, as host_exec stops a run: the whole group gets the signal.
      const p = own.spawn('bash', [script(`walnut_sim_boot "${U}"; echo READY; sleep 60`)], { env: env(), detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
      let out = ''; p.stdout!.on('data', (d) => { out += d })
      expect(await until(() => out.includes('READY')), sig).toBe(true)
      const ended = new Promise((r) => p.on('exit', r))
      expect(own.signal(p.pid!, sig), sig).toBe(true)
      await ended
      // A signal it traps is handled by the run itself, before it ends; only a SIGKILL is the watcher's.
      if (sig !== 'SIGKILL') expect(shutdowns(), `${sig}: the run's own trap`).toEqual([`simctl shutdown ${U}`])
      expect(await until(() => shutdowns().length > 0), sig).toBe(true)
      expect(shutdowns(), sig).toEqual([`simctl shutdown ${U}`])
      expect(await until(() => fs.readdirSync(path.join(dir, 'tmp')).length === 0), sig).toBe(true)
    }
  })

  it('runs the EXIT trap the script had, then shuts down; a later trap that calls walnut_sim_release keeps it', () => {
    run(`trap 'echo CALLER >> "$FAKE_LOG"' EXIT\nwalnut_sim_boot "${U}"`)
    expect(log().filter((l) => l === 'CALLER' || l.startsWith('simctl shutdown'))).toEqual(['CALLER', `simctl shutdown ${U}`])
    fs.rmSync(path.join(dir, 'log')); fs.rmSync(path.join(dir, 'state'))
    run(`walnut_sim_boot "${U}"\ntrap 'echo LATER >> "$FAKE_LOG"; walnut_sim_release' EXIT`)
    expect(log().filter((l) => l === 'LATER' || l.startsWith('simctl shutdown'))).toEqual(['LATER', `simctl shutdown ${U}`])
  })

  it('leaves up one that was up before, one the queue lent, and one the list does not show', () => {
    fs.writeFileSync(path.join(dir, 'state'), 'Booted\n')
    run(`walnut_sim_boot "${U}"`)
    expect(shutdowns()).toEqual([])
    fs.rmSync(path.join(dir, 'state'))
    run(`WALNUT_SIM_LEASED=1; walnut_sim_boot "${U}"`)
    expect(shutdowns()).toEqual([])
    fs.rmSync(path.join(dir, 'state'))
    const r = run(`set -euo pipefail; walnut_sim_boot "${U}"; echo AFTER`, { FAKE_MISSING: '1' })
    expect(r.stdout).toContain('AFTER')
    expect(shutdowns()).toEqual([])
    expect(fs.readdirSync(path.join(dir, 'tmp'))).toEqual([])
  })

  it('takes a lower-case UDID as the simulator it is', () => {
    run(`walnut_sim_boot "${U.toLowerCase()}"`)
    expect(shutdowns()).toEqual([`simctl shutdown ${U}`])
  })

  it('an earlier EXIT trap ending in & or a newline still runs, and the shutdown after it', () => {
    run(`trap 'echo BG >> "$FAKE_LOG" &' EXIT\nwalnut_sim_boot "${U}"`)
    expect(shutdowns()).toEqual([`simctl shutdown ${U}`])
    fs.rmSync(path.join(dir, 'log')); fs.rmSync(path.join(dir, 'state'))
    run(`trap 'echo NL >> "$FAKE_LOG"\n' EXIT\nwalnut_sim_boot "${U}"`)
    expect(log().filter((l) => l === 'NL' || l.startsWith('simctl shutdown'))).toEqual(['NL', `simctl shutdown ${U}`])
  })

  it('a boot given a limit ends after it, and the simulator is still shut down', () => {
    // This boot outlasts the run's own 30 s: with no limit the run is killed and never prints LIMIT.
    const r = run(`walnut_sim_boot "${U}" 1 || echo LIMIT`, { FAKE_SLOW: '1' })
    expect(r.stdout).toContain('LIMIT')
    expect(shutdowns()).toEqual([`simctl shutdown ${U}`])
  })

  it('waits while the watcher of a run that was killed still has to shut it down, then owns it', async () => {
    const dead = spawnSync('bash', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim()
    const rec = path.join(dir, 'tmp', 'walnut-sim-boot.killed')
    fs.mkdirSync(rec)
    fs.writeFileSync(path.join(rec, 'pid'), `${dead}\n`)
    fs.writeFileSync(path.join(rec, 'started'), `${dead} ${U}\n`)
    fs.writeFileSync(path.join(dir, 'state'), 'Booted\n')
    // Its wait is a sleep between looks at the record: three of them, and nothing asked of simctl yet.
    fs.writeFileSync(path.join(dir, 'bin/sleep'), '#!/bin/bash\necho "sleep $*" >> "$FAKE_LOG"\nexec /bin/sleep "$@"\n', { mode: 0o755 })
    const p = spawn('bash', [script(`walnut_sim_boot "${U}"`)], { env: env({ WALNUT_SIM_SETTLE_SECS: '120' }), stdio: 'ignore' })
    const ended = new Promise((r) => p.on('exit', r))
    expect(await until(() => log().filter((l) => l.startsWith('sleep')).length >= 3)).toBe(true)
    expect(log().filter((l) => l.startsWith('simctl'))).toEqual([])
    // What that watcher does: the shutdown, then the record goes.
    fs.writeFileSync(path.join(dir, 'state'), 'Shutdown\n')
    fs.rmSync(rec, { recursive: true })
    await ended
    expect(shutdowns()).toEqual([`simctl shutdown ${U}`])
  })

  it('a record whose watcher is gone holds a boot only so long, and then goes', () => {
    const dead = spawnSync('bash', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim()
    const rec = path.join(dir, 'tmp', 'walnut-sim-boot.stale')
    fs.mkdirSync(rec)
    fs.writeFileSync(path.join(rec, 'pid'), `${dead}\n`)
    fs.writeFileSync(path.join(rec, 'started'), `${dead} ${U}\n`)
    fs.writeFileSync(path.join(dir, 'state'), 'Booted\n')
    // Nobody takes the record away: a wait with no end would last until the run is killed (30 s).
    expect(run(`walnut_sim_boot "${U}"`, { WALNUT_SIM_SETTLE_SECS: '1' }).status).toBe(0)
    expect(fs.existsSync(rec)).toBe(false)
    // Up when it came, so not this run's to shut down.
    expect(shutdowns()).toEqual([])
  })
})
