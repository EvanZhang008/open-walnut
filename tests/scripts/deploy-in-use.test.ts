/**
 * While a person uses Walnut, production restarts at most once per in-use gap
 * (scripts/lib/deploy-in-use.sh). 2026-12-10: 34 restarts on 12-09, one about every 20 minutes,
 * each costing every open window a reconnect and a full reload while the new server warmed up.
 * The runner's waits are walked in tests/scripts/deploy-queue.test.ts; this file reads the
 * reading itself (time tracking on disk), the urgent trailer, the defaults and dev-prod.sh's order.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { gitChildEnv } from '../../src/lib/git-env.js'

const SCRIPTS = path.join(import.meta.dirname, '..', '..', 'scripts')
const LIB = path.join(SCRIPTS, 'lib', 'deploy-queue.sh')
const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }) })

function home(): string {
  const r = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dq-in-use-')))
  roots.push(r)
  fs.mkdirSync(path.join(r, 'time-tracking'))
  return r
}
/** The local date of `ms` in the zone both sides run in (TZ=UTC), as the server names its day files. */
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const line = (r: Record<string, unknown>) => `${JSON.stringify(r)}\n`
function inUse(dataDir: string, env: Record<string, string> = {}): string {
  const out = spawnSync('bash', ['-c', `source "${LIB}"; dq_in_use`], {
    encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dataDir, TZ: 'UTC', WALNUT_DEPLOY_DATA_DIR_TEST: dataDir, ...env },
  })
  expect(out.stderr).toBe('')
  return out.stdout.trim()
}

describe('Walnut in use holds restarts apart', () => {
  it('reads a person\'s input of the last 10 minutes from time tracking; an agent\'s turn, an old window or a folded day is nobody\'s', () => {
    const h = home()
    const now = Date.now()
    const file = path.join(h, 'time-tracking', `${day(now)}.jsonl`)
    expect(inUse(h)).toBe('')
    // A folded day alone: its lines sit at midnight with the whole day's total, and are no window.
    fs.writeFileSync(file, line({ date: day(now), ts: `${day(now)}T00:00:00.000Z`, durationMs: 86_400_000, kind: 'session', taskId: 't1' }))
    expect(inUse(h)).toBe('')
    // A window counts at most 5 minutes past its start, whatever its length says.
    fs.writeFileSync(file, line({ date: day(now), ts: new Date(now - 30 * 60_000).toISOString(), durationMs: 30 * 60_000, kind: 'session' }))
    expect(inUse(h)).toBe('')
    // A person 11 minutes ago, an agent's turn just now: nobody in use.
    fs.writeFileSync(file, line({ date: day(now), ts: new Date(now - 11 * 60_000).toISOString(), durationMs: 30_000, kind: 'session', taskId: 't1' })
      + line({ date: day(now), ts: new Date(now - 10_000).toISOString(), durationMs: 5000, kind: 'agent', taskId: 't1' })
      + line({ date: day(now), ts: `${day(now)}T00:00:00.000Z`, durationMs: 99_000_000, kind: 'session', taskId: 't1' }))
    expect(inUse(h)).toBe('')
    // A click 3 minutes ago in the console.
    fs.appendFileSync(file, line({ date: day(now), ts: new Date(now - 3 * 60_000 - 30_000).toISOString(), durationMs: 30_000, kind: 'session', view: 'chat' }))
    expect(inUse(h)).toMatch(/^input in the web console or the Mac app, [23] min ago$/)
    // The phone app, newer still; the newest window names where.
    fs.appendFileSync(file, line({ date: day(now), ts: new Date(now - 60_000).toISOString(), durationMs: 2000, kind: 'triage', source: 'ios' }))
    expect(inUse(h)).toMatch(/^input in the phone app, [01] min ago$/)
    // The idle time is a setting.
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_IDLE_SECS: '30' })).toBe('')
  })

  it('reads yesterday\'s file too: a window that began before local midnight', () => {
    const h = home()
    const now = Date.now()
    const yday = day(now - 24 * 3600_000)
    fs.writeFileSync(path.join(h, 'time-tracking', `${yday}.jsonl`), line({ date: yday, ts: new Date(now - 2 * 60_000).toISOString(), durationMs: 20_000, kind: 'session' }))
    expect(inUse(h)).toMatch(/^input in the web console or the Mac app, [12] min ago$/)
  })

  it('the test reading stands in for the files: idle, a text, or a file holding one', () => {
    const h = home()
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: 'idle' })).toBe('')
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: 'someone' })).toBe('someone')
    const f = path.join(h, 'reading')
    fs.writeFileSync(f, 'idle')
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: f })).toBe('')
    fs.writeFileSync(f, 'input in the phone app, 0 min ago')
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: f })).toBe('input in the phone app, 0 min ago')
  })

  it('an urgent commit is one with a Deploy-Urgent trailer between what production serves and the target', () => {
    const r = home()
    const git = (...a: string[]) => execFileSync('git', a, { cwd: r, env: gitChildEnv(), stdio: 'pipe' }).toString().trim()
    const commit = (...m: string[]) => git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', ...m.flatMap((x) => ['-m', x]))
    git('init', '-q', '-b', 'main')
    commit('base')
    const base = git('rev-parse', 'HEAD')
    commit('fix(threads): a card')
    const plain = git('rev-parse', 'HEAD')
    commit('fix(store): keep the rows', 'Deploy-Urgent: a data fix')
    const fix = git('rev-parse', 'HEAD')
    commit('fix(threads): another card', 'Refs: nothing urgent')
    const urgent = (from: string, to: string) => spawnSync('bash', ['-c', `source "${LIB}"; dq_urgent "$1" "$2"`, 'x', from, to], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: r, SERVE_ROOT: r },
    }).stdout.trim()
    expect(urgent(base, plain)).toBe('')
    expect(urgent(base, 'HEAD')).toBe(`${git('rev-parse', '--short', fix)} a data fix`)
    expect(urgent(fix, 'HEAD')).toBe('')
    expect(urgent('', 'HEAD')).toBe('')
  })

  it('defaults: one restart per 10 minutes, in use or not, 10 minutes without input is out of use; dev-prod.sh checks again right before its stop (2026-12-11)', () => {
    const src = fs.readFileSync(path.join(SCRIPTS, 'lib', 'deploy-in-use.sh'), 'utf8')
    expect(src).toMatch(/^DQ_USE_GAP="\$\{WALNUT_DEPLOY_IN_USE_GAP_SECS:-600\}"$/m)
    expect(src).toMatch(/\|\| DQ_USE_GAP=600$/m)
    expect(src).toMatch(/^DQ_USE_IDLE="\$\{WALNUT_DEPLOY_IN_USE_IDLE_SECS:-600\}"$/m)
    expect(src).toMatch(/\|\| DQ_USE_IDLE=600$/m)
    const out = spawnSync('bash', ['-c', `source "${LIB}"; echo "$DQ_USE_GAP $DQ_USE_IDLE $DQ_GAP $DQ_USE_FLOOR $DQ_USE_MAX"`], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.tmpdir() },
    })
    const [gap, idle, base, floor, max] = out.stdout.trim().split(' ').map(Number)
    expect([gap, idle, floor, max]).toEqual([600, 600, 0, 600])
    expect(gap).toBeGreaterThanOrEqual(base)
    // Right after the gap's hold and before the server is stopped, never on a forced deploy.
    const dp = fs.readFileSync(path.join(SCRIPTS, 'dev-prod.sh'), 'utf8')
    // The last wait before the stop: after the gap, the moves, the freeze and the wait for a full wake.
    const lastWait = Math.max(...['then dq_hold_gap; fi', 'then dq_hold_moves; fi', 'then dq_hold_freeze; fi', '\nwait_for_full_wake\n'].map((m) => dp.indexOf(m)))
    const useAt = dp.indexOf('declare -F dq_hold_in_use >/dev/null; then dq_hold_in_use; fi')
    const stopAt = dp.indexOf("# ── The checkout's dist is the new build BEFORE the stop")
    expect(dp.indexOf('then dq_hold_gap; fi')).toBeGreaterThan(0)
    expect(useAt).toBeGreaterThan(lastWait)
    expect(stopAt).toBeGreaterThan(useAt)
    expect(dp.match(/dq_hold_in_use; fi/g)).toHaveLength(1)
    expect(dp.slice(lastWait, useAt + 80)).toMatch(/if \[\[ "\$\{WALNUT_DEVPROD_FORCE:-0\}" != "1" \]\] && declare -F dq_hold_in_use/)
  })
  it('the age of the newest input reads in seconds, with where it came from (dq_input_age)', () => {
    const h = home()
    const now = Date.now()
    const age = (env: Record<string, string> = {}) => spawnSync('bash', ['-c', `source "${LIB}"; dq_input_age`], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: h, TZ: 'UTC', WALNUT_DEPLOY_DATA_DIR_TEST: h, ...env },
    }).stdout.trim()
    expect(age()).toBe('')
    const file = path.join(h, 'time-tracking', `${day(now)}.jsonl`)
    fs.writeFileSync(file, line({ date: day(now), ts: new Date(now - 200_000).toISOString(), durationMs: 50_000, kind: 'session' }))
    const [secs, src] = age().split(' ')
    expect(Number(secs)).toBeGreaterThanOrEqual(148)
    expect(Number(secs)).toBeLessThanOrEqual(153)
    expect(src).toBe('web')
    // A click's earned minute runs past now: it reads 0, never below.
    fs.appendFileSync(file, line({ date: day(now), ts: new Date(now - 5_000).toISOString(), durationMs: 60_000, kind: 'session', source: 'ios' }))
    expect(age()).toBe('0 ios')
    expect(age({ WALNUT_DEPLOY_IN_USE_TEST: '45 web' })).toBe('45 web')
    expect(age({ WALNUT_DEPLOY_IN_USE_TEST: 'idle' })).toBe('')
    expect(age({ WALNUT_DEPLOY_IN_USE_TEST: 'someone' })).toBe('0 test')
    // dq_in_use reads the same seconds: 45 s ago is in use, 700 s ago is not.
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: '45 web' })).toBe('input in the web console or the Mac app, 0 min ago')
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: '700 ios' })).toBe('')
  })

  describe('the restart waits for a pause in the input (dq_wait_quiet, 2026-12-17)', () => {
    /** Runs dq_wait_quiet with the reading in file `f`; `after` rewrites it once after `ms`. */
    function waitQuiet(env: Record<string, string>, f: string, after?: { ms: number, to: string }, run = 'dq_wait_quiet') {
      const h = home()
      if (after) setTimeout(() => fs.writeFileSync(f, after.to), after.ms)
      return new Promise<{ code: number | null, err: string, secs: number, queue: string }>((resolve) => {
        const t0 = Date.now()
        const queue = path.join(h, 'queue')
        const child = spawn('bash', ['-c', `source "${LIB}"; ${run}; echo "urgent left: [\${WALNUT_DEPLOY_URGENT-}] held: [\${DQ_QUIET_HELD-}]" >&2`], {
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: h, TZ: 'UTC', WALNUT_DEPLOY_QUEUE_DIR: queue, WALNUT_DEPLOY_IN_USE_TEST: f, WALNUT_DEPLOY_QUIET_SECS: '120', WALNUT_DEPLOY_QUIET_POLL_SECS: '1', ...env },
        })
        let err = ''
        child.stderr.on('data', (d: Buffer) => { err += d.toString() })
        child.on('close', (code: number | null) => resolve({ code, err, secs: (Date.now() - t0) / 1000, queue }))
      })
    }
    const reading = (text: string) => { const f = path.join(home(), 'reading'); fs.writeFileSync(f, text); return f }

    it('nobody at it: the restart goes at once, after one settle, and holds nothing', async () => {
      const r = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '0' }, reading('idle'))
      expect(r.code).toBe(0)
      expect(r.err).not.toMatch(/waits for a pause/)
      expect(r.secs).toBeLessThan(3)
      const old = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '0' }, reading('130 web'))
      expect(old.err).not.toMatch(/waits for a pause/)
    })

    it('typing now: it waits, says so in the deploy log and the queue\'s hold note, and goes once the input pauses', async () => {
      const f = reading('5 web')
      const r = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '1', WALNUT_DEPLOY_QUIET_MAX_SECS: '60' }, f, { ms: 2500, to: '125 web' })
      expect(r.code).toBe(0)
      expect(r.err).toMatch(/^Someone is using Walnut \(input in the web console or the Mac app, 5 s ago\): the restart waits for a pause of 2 min/m)
      expect(r.err).toMatch(/^Nobody has typed or clicked in Walnut for 2 min: the restart goes on/m)
      expect(r.secs).toBeGreaterThanOrEqual(2.5)
      expect(r.secs).toBeLessThan(15)
      expect(fs.readFileSync(path.join(r.queue, 'runner.log'), 'utf8')).toMatch(/it waits for a pause in the input/)
      expect(fs.existsSync(path.join(r.queue, 'holding'))).toBe(false)
    })

    it('a reading between two posts is no pause: idle must hold for the settle time', async () => {
      const f = reading('idle')
      // Idle for under the settle, then input again: no restart yet; the cap ends it.
      setTimeout(() => fs.writeFileSync(f, '3 web'), 1200)
      const r = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '30', WALNUT_DEPLOY_QUIET_MAX_SECS: '4' }, f)
      expect(r.err).toMatch(/^No pause of 2 min in the input came in 4 s of waiting: the restart goes now\.$/m)
      expect(r.secs).toBeGreaterThanOrEqual(3)
    })

    describe('a pause that holds as the gap before the restart ends is not timed again (2026-12-24)', () => {
      const gapThenWait = 'mkdir -p "$WALNUT_DEPLOY_QUEUE_DIR"; echo $(( $(date +%s) + 7 )) > "$WALNUT_DEPLOY_QUEUE_DIR/stop-at"; dq_hold_gap; echo "gap over at $SECONDS" >&2; dq_wait_quiet; echo "went at $SECONDS" >&2'
      const env = { WALNUT_DEPLOY_QUIET_SETTLE_SECS: '5', WALNUT_DEPLOY_GAP_POLL_SECS: '1', WALNUT_DEPLOY_QUIET_MAX_SECS: '60' }
      const waited = (err: string) => Number(/went at (\d+)/.exec(err)?.[1]) - Number(/gap over at (\d+)/.exec(err)?.[1])

      it('nobody there for the settle time before the end: the restart goes as the gap ends', async () => {
        const r = await waitQuiet(env, reading('idle'), undefined, gapThenWait)
        expect(r.secs).toBeGreaterThanOrEqual(5)
        expect(waited(r.err)).toBeLessThanOrEqual(2)
      })

      it('input just before the end: the whole settle runs from the pause after it', async () => {
        const f = reading('idle')
        setTimeout(() => fs.writeFileSync(f, '3 web'), 3000)
        const r = await waitQuiet(env, f, { ms: 9500, to: 'idle' }, gapThenWait)
        expect(r.err).toMatch(/Someone is using Walnut/)
        expect(waited(r.err)).toBeGreaterThanOrEqual(5)
      }, 60_000) // it waits about 16 s by design

      it('readings from before another wait count for nothing', async () => {
        const r = await waitQuiet(env, reading('idle'), undefined, 'dq_quiet_watch; DQ_QUIET_SINCE=0; DQ_QUIET_SEEN=5; SECONDS=60; dq_wait_quiet')
        expect(r.secs).toBeGreaterThanOrEqual(3.5)
      })
    })

    it('never longer than the cap: still typing, it restarts anyway and says so', async () => {
      const r = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '0', WALNUT_DEPLOY_QUIET_MAX_SECS: '3' }, reading('0 ios'))
      expect(r.code).toBe(0)
      expect(r.err).toMatch(/input in the phone app, 0 s ago/)
      expect(r.err).toMatch(/the restart goes now/)
      expect(r.secs).toBeGreaterThanOrEqual(2)
      expect(r.secs).toBeLessThan(10)
      expect(fs.existsSync(path.join(r.queue, 'holding'))).toBe(false)
    })

    describe('while he is at it, his pause holds a restart until 15 minutes after the last one (2026-12-23)', () => {
      // `ago`: seconds since the last restart, written where the runner writes it; the 3 minutes' cap is used up.
      const spent = (ago: number, then = 'dq_wait_quiet') => `mkdir -p "$WALNUT_DEPLOY_QUEUE_DIR"; echo $(( $(date +%s) - ${ago} )) > "$WALNUT_DEPLOY_QUEUE_DIR/last-restart"; DQ_STOP_BY=$(date +%s); ${then}`
      const env = { WALNUT_DEPLOY_QUIET_SETTLE_SECS: '0', WALNUT_DEPLOY_QUIET_MAX_SECS: '1' }

      it('typing 10 minutes after a restart: it waits past the cap, and goes at his pause', async () => {
        const r = await waitQuiet(env, reading('0 web'), undefined, spent(600, `( sleep 4; echo '125 web' > "$WALNUT_DEPLOY_IN_USE_TEST" ) & dq_wait_quiet`))
        expect(r.err).toMatch(/waits for a pause of 2 min in the input, 5 min at most|waits for a pause of 2 min in the input, 4 min at most/)
        expect(r.err).toMatch(/^Nobody has typed or clicked in Walnut for 2 min: the restart goes on/m)
        expect(r.secs).toBeGreaterThanOrEqual(3)
      })

      it('typing on until 15 minutes after the last restart: it goes then', async () => {
        const r = await waitQuiet(env, reading('0 web'), undefined, spent(896))
        expect(r.err).toMatch(/the restart goes now/)
        expect(r.secs).toBeGreaterThanOrEqual(2)
        expect(r.secs).toBeLessThan(12)
      })

      it('over 15 minutes after it, or no restart known: the cap alone; nobody at it: at once', async () => {
        const past = await waitQuiet(env, reading('0 web'), undefined, spent(1000))
        expect(past.err).toMatch(/the restart goes now/)
        expect(past.secs).toBeLessThan(4)
        const none = await waitQuiet(env, reading('0 web'), undefined, 'DQ_STOP_BY=$(date +%s); dq_wait_quiet')
        expect(none.secs).toBeLessThan(4)
        const idle = await waitQuiet(env, reading('idle'), undefined, spent(600))
        expect(idle.err).not.toMatch(/waits for a pause/)
        expect(idle.secs).toBeLessThan(4)
      })

      it('an urgent commit that lands meanwhile ends the wait: the queue builds again with it; right before the switch the restart goes', async () => {
        const r0 = home(); const g = (...a: string[]) => execFileSync('git', ['-C', r0, '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: gitChildEnv() }).trim()
        g('init', '-q', '-b', 'main'); g('commit', '-q', '--allow-empty', '-m', 'built'); const built = g('rev-parse', 'HEAD')
        g('commit', '-q', '--allow-empty', '-m', 'fix(store): keep the rows', '-m', 'Deploy-Urgent: a data fix')
        const with_ = { ...env, WALNUT_DEPLOY_TARGET: built }
        const first = await waitQuiet(with_, reading('0 web'), undefined, `SERVE_ROOT="${r0}"; ${spent(600)}`)
        expect(first.code).toBe(76)
        expect(first.err).toMatch(/^Deploy deferred: an urgent commit landed while the restart waited for a pause \(\w+ a data fix\)/m)
        expect(fs.existsSync(path.join(first.queue, 'holding'))).toBe(false)
        const again = await waitQuiet(with_, reading('0 web'), undefined, `SERVE_ROOT="${r0}"; ${spent(600, 'dq_wait_quiet 60')}`)
        expect(again.code).toBe(0)
        expect(again.err).toMatch(/^An urgent commit waits .*: the restart goes now\.$/m)
        const plain = await waitQuiet({ ...env, WALNUT_DEPLOY_TARGET: g('rev-parse', 'HEAD') }, reading('0 web'), undefined, `SERVE_ROOT="${r0}"; ${spent(897)}`)
        expect(plain.err).toMatch(/^No pause of/m)
        const q = fs.readFileSync(LIB, 'utf8')
        expect(q).toMatch(/code == 76 \)\) && grep -q '\^Deploy deferred: an urgent commit' "\$log"; then\n[^\n]*\n      continue/)
      })

      it('a pause that came late leaves a dictation its whole three minutes', async () => {
        const left = (r: { err: string }) => Number(/^left (\d+)$/m.exec(r.err)![1])
        const paused = await waitQuiet(env, reading('0 web'), undefined, `{ sleep 1; echo idle > "$WALNUT_DEPLOY_IN_USE_TEST"; } & ${spent(885)}; echo "left $(dq_stop_left 999)" >&2`)
        expect(paused.err).toMatch(/^Nobody has typed or clicked/m)
        expect(left(paused)).toBeGreaterThan(170)
        // None came: a dictation still running would hold the stop three minutes past the bound (2026-12-23).
        const never = await waitQuiet(env, reading('0 web'), undefined, `${spent(897)}; echo "left $(dq_stop_left 999)" >&2`)
        expect(never.err).toMatch(/^No pause of/m)
        expect(left(never)).toBe(0)
      })

      it('the last restart is the newest of a deploy, a planned stop and a server start, never one ahead of now', async () => {
        const r = await waitQuiet(env, reading('idle'), undefined, 'dq_num() { echo 100; }; dq_last_planned_stop() { echo 300; }; dq_server_started() { echo 900; }; echo "last $(dq_last_restart 500)" >&2')
        expect(r.err).toMatch(/^last 300$/m)
      })

      it('back right before the switch: it waits again inside the 15 minutes', async () => {
        const back = await waitQuiet(env, reading('0 web'), undefined, spent(600, 'DQ_QUIET_WAITED=500; dq_quiet_back && echo back >&2'))
        expect(back.err).toMatch(/^back$/m)
        const over = await waitQuiet(env, reading('0 web'), undefined, spent(1000, 'DQ_QUIET_WAITED=500; dq_quiet_back || echo go >&2'))
        expect(over.err).toMatch(/^go$/m)
      })
    })

    it('a Deploy-Urgent commit never waits, and the setting does not reach the server', async () => {
      const r = await waitQuiet({ WALNUT_DEPLOY_URGENT: 'abc1234 a data fix', WALNUT_DEPLOY_QUIET_MAX_SECS: '60' }, reading('0 web'))
      expect(r.err).toMatch(/^Deploy-Urgent \(abc1234 a data fix\): the restart does not wait/m)
      expect(r.err).toMatch(/urgent left: \[\]/)
      expect(r.secs).toBeLessThan(3)
    })

    describe('right before the switch the input is read once more (dq_quiet_recheck, 2026-12-17 20:28Z: he typed 6 s before a switch)', () => {
      it('nobody came back: it goes at once and says nothing', async () => {
        const r = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '30' }, reading('300 web'), undefined, 'dq_quiet_recheck')
        expect(r.code).toBe(0)
        expect(r.err).not.toMatch(/Someone/)
        expect(r.err).toMatch(/held: \[0\]/)
        expect(r.secs).toBeLessThan(3)
      })

      it('someone came back: it waits for a pause again, says so, and the holds are read again', async () => {
        const f = reading('5 web')
        const r = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '1', WALNUT_DEPLOY_QUIET_MAX_SECS: '60' }, f, { ms: 2500, to: '125 web' }, 'DQ_QUIET_WAITED=20; dq_quiet_recheck')
        expect(r.code).toBe(0)
        expect(r.err).toMatch(/^Someone came back to Walnut \(input in the web console or the Mac app, 5 s ago\) just before the restart: it waits for a pause again, 40 s at most\.$/m)
        expect(r.err).toMatch(/^Nobody has typed or clicked in Walnut for 2 min: the restart goes on/m)
        expect(r.err).toMatch(/held: \[1\]/)
        expect(r.secs).toBeGreaterThanOrEqual(2.5)
        expect(r.secs).toBeLessThan(15)
      })

      it('the cap counts both waits: what is left bounds the second, and none left goes now', async () => {
        const part = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '0', WALNUT_DEPLOY_QUIET_MAX_SECS: '10' }, reading('0 web'), undefined, 'DQ_QUIET_WAITED=7; dq_quiet_recheck')
        expect(part.err).toMatch(/it waits for a pause again, 3 s at most/)
        expect(part.err).toMatch(/the restart goes now/)
        expect(part.secs).toBeGreaterThanOrEqual(2)
        expect(part.secs).toBeLessThan(8)
        const none = await waitQuiet({ WALNUT_DEPLOY_QUIET_MAX_SECS: '10' }, reading('0 web'), undefined, 'DQ_QUIET_WAITED=10; dq_quiet_recheck')
        expect(none.err).toMatch(/^Someone is using Walnut again \(input in the web console or the Mac app, 0 s ago\), but the restart has waited as long as it may already: it goes now\.$/m)
        expect(none.secs).toBeLessThan(3)
      })

      it('the first wait adds up what it waited, and a Deploy-Urgent deploy is not held by the second either', async () => {
        const f = reading('idle')
        const sum = await waitQuiet({ WALNUT_DEPLOY_QUIET_SETTLE_SECS: '2' }, f, undefined, 'dq_wait_quiet; echo "waited: [$DQ_QUIET_WAITED]" >&2')
        expect(sum.err).toMatch(/waited: \[[2-4]\]/)
        const r = await waitQuiet({ WALNUT_DEPLOY_URGENT: 'abc1234 a data fix', WALNUT_DEPLOY_QUIET_MAX_SECS: '60' }, reading('0 web'), undefined, 'dq_wait_quiet; dq_quiet_recheck')
        expect(r.err).toMatch(/^Deploy-Urgent \(abc1234 a data fix\)/m)
        expect(r.err).not.toMatch(/Someone/)
        expect(r.secs).toBeLessThan(3)
      })

      it('dq_quiet_back says beforehand whether the recheck will wait: someone back, time left, not urgent', () => {
        const back = (text: string, pre = '') => spawnSync('bash', ['-c', `source "${LIB}"; ${pre} if dq_quiet_back; then echo yes; else echo no; fi`], {
          encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home(), TZ: 'UTC', WALNUT_DEPLOY_IN_USE_TEST: reading(text) },
        }).stdout.trim()
        expect(back('5 web')).toBe('yes')
        expect(back('300 web')).toBe('no')
        expect(back('idle')).toBe('no')
        expect(back('5 web', 'DQ_QUIET_WAITED=1200;')).toBe('no')
        expect(back('5 web', 'DQ_QUIET_URGENT="abc a fix";')).toBe('no')
      })

      it('a wait the recheck holds names only what is left of the cap, in the log and in the queue\'s hold note', async () => {
        const f = reading('5 web')
        const h = home()
        const r = await new Promise<string>((resolve) => {
          const child = spawn('bash', ['-c', `source "${LIB}"; DQ_QUIET_WAITED=57; dq_quiet_recheck & sleep 1.5; cat "$WALNUT_DEPLOY_QUEUE_DIR/holding" >&2; wait`], {
            env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: h, TZ: 'UTC', WALNUT_DEPLOY_QUEUE_DIR: path.join(h, 'queue'), WALNUT_DEPLOY_IN_USE_TEST: f, WALNUT_DEPLOY_QUIET_SECS: '120', WALNUT_DEPLOY_QUIET_POLL_SECS: '1', WALNUT_DEPLOY_QUIET_MAX_SECS: '60', WALNUT_DEPLOY_QUIET_SETTLE_SECS: '0' },
          })
          let err = ''
          child.stderr.on('data', (d: Buffer) => { err += d.toString() })
          child.on('close', () => resolve(err))
        })
        expect(r).toMatch(/the restart waits for a pause of 2 min in the input, 3 s at most/)
        expect(r).toMatch(/once nobody has for 2 min, 3 s at most/)
        expect(r).toMatch(/came in 3 s of waiting/)
        expect(r).not.toMatch(/1 min at most|1 min of waiting/)
      })

      it('dev-prod.sh reads it after the publish and the sweeps, as the last step before the drain, never on a forced deploy; an old library without it has a stub', () => {
        const dp = fs.readFileSync(path.join(SCRIPTS, 'dev-prod.sh'), 'utf8')
        const firstAt = dp.indexOf('then\n  dq_wait_quiet\n')
        const publishAt = dp.indexOf("# ── The checkout's dist is the new build BEFORE the stop")
        const recheckAt = dp.indexOf('if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]] && declare -F dq_quiet_recheck >/dev/null; then\n  republish=0')
        const drainAt = dp.search(/^drain_active_turns$/m)
        expect(firstAt).toBeGreaterThan(0)
        expect(recheckAt).toBeGreaterThan(publishAt)
        expect(recheckAt).toBeGreaterThan(firstAt)
        expect(drainAt).toBeGreaterThan(recheckAt)
        const block = dp.slice(recheckAt, drainAt)
        expect(block).toMatch(/\n  dq_quiet_recheck\n  if \[\[ "\$\{DQ_QUIET_HELD:-0\}" == "1" \]\]; then\n    dq_hold_moves\n    if declare -F dq_hold_freeze >\/dev\/null; then dq_hold_freeze; fi\n    wait_for_full_wake\n  fi\n/)
        // While it waits the CLI's dist is the running server's build again, and the new one goes back after.
        const backAt = block.indexOf('dq_quiet_back')
        const restoreAt = block.indexOf('publish-serve-root-dist.mjs" "$SERVE_DIST_PREV" "$publish_to"')
        const waitAt = block.indexOf('\n  dq_quiet_recheck\n')
        const againAt = block.indexOf('publish-serve-root-dist.mjs" "$publish_from" "$publish_to"')
        expect(backAt).toBeGreaterThan(0)
        expect(restoreAt).toBeGreaterThan(backAt)
        expect(waitAt).toBeGreaterThan(restoreAt)
        expect(againAt).toBeGreaterThan(waitAt)
        expect(block).toMatch(/if \(\( republish \)\) && ! "\$JS_BIN"/)
        expect(fs.readFileSync(LIB, 'utf8')).toMatch(/dq_wait_quiet\(\) \{ :; \}; dq_quiet_recheck\(\) \{ :; \}; dq_quiet_back\(\) \{ return 1; \}/)
      })
    })

    it('defaults: a 15 s pause, 3 minutes at most or until 15 minutes after the last restart, a 35 s settle; dev-prod.sh waits for it after the in-use hold and before the stop, never on a forced deploy; the runner passes the urgent trailer', () => {
      const out = spawnSync('bash', ['-c', `source "${LIB}"; echo "$DQ_QUIET $DQ_QUIET_MAX $DQ_QUIET_SETTLE $DQ_QUIET_GAP"`], {
        encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.tmpdir() },
      })
      expect(out.stdout.trim()).toBe('15 180 35 900')
      const dp = fs.readFileSync(path.join(SCRIPTS, 'dev-prod.sh'), 'utf8')
      const q = fs.readFileSync(LIB, 'utf8')
      const useAt = dp.indexOf('then dq_hold_in_use; fi')
      const quietAt = dp.indexOf('if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]] && declare -F dq_wait_quiet >/dev/null; then\n  dq_wait_quiet')
      const stopAt = dp.indexOf("# ── The checkout's dist is the new build BEFORE the stop")
      expect(useAt).toBeGreaterThan(0)
      expect(quietAt).toBeGreaterThan(useAt)
      expect(stopAt).toBeGreaterThan(quietAt)
      expect(dp.slice(quietAt, stopAt)).toMatch(/dq_wait_quiet\n  if \[\[ "\$\{DQ_QUIET_HELD:-0\}" == "1" \]\]; then\n    dq_hold_moves\n    if declare -F dq_hold_freeze >\/dev\/null; then dq_hold_freeze; fi\n    wait_for_full_wake\n  fi/)
      expect(dp.match(/^  dq_wait_quiet$/gm)).toHaveLength(1)
      // The caller's default wait covers the pause's cap.
      expect(q).toMatch(/DQ_BUSY_GAP\) \+ DQ_MOVE_HOLD \+ \(\$\{DQ_QUIET_GAP:-0\} > \$\{DQ_QUIET_MAX:-0\} \?/)
      expect(q).toMatch(/WALNUT_DEPLOY_TARGET="\$on_head" WALNUT_DEPLOY_URGENT="\$urgent_now" bash "\$DQ_SCRIPT"/)
      expect(q).toMatch(/dq_hold_in_use\(\) \{ :; \}; dq_wait_quiet\(\) \{ :; \}/)
    })
  })
})
