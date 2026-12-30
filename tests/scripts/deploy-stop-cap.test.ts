/**
 * One cap over every wait between a ready build and production's stop (scripts/lib/deploy-queue.sh
 * dq_stop_clock, dq_stop_left). Without it, the waits for a pause in the input, for the Mac's load and for a
 * dictation each run to a bound of their own, one after another, and add up.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** Who holds the stop: a dictation (its marker's name says so) or a task move, stamped ahead so it never ages out. */
const DICTATION = ['stt-take-1', 'a dictation'] as const
const MOVE = ['zz-task', 'move to cloud'] as const

function run(body: string, holds: ReadonlyArray<readonly [string, string]> = [DICTATION], extra: Record<string, string> = {}): { out: string; secs: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-cap-'))
  try {
    fs.mkdirSync(path.join(dir, 'moves'))
    for (const [id, what] of holds) fs.writeFileSync(path.join(dir, 'moves', id), `${process.pid} ${Math.floor(Date.now() / 1000) + 600} ${id} tok ${what}\n`)
    const t0 = Date.now()
    const out = execFileSync('bash', ['-c', `SERVE_ROOT=${ROOT} JS_RUN=true DQ_SCRIPT=x; . scripts/lib/deploy-queue.sh; set -euo pipefail; exec 2>&1; ${body}`], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000,
      env: {
        PATH: process.env.PATH, HOME: dir, TMPDIR: dir, WALNUT_DEPLOY_QUEUE_DIR: path.join(dir, 'q'), WALNUT_DEPLOY_MOVES_DIR_TEST: path.join(dir, 'moves'),
        WALNUT_DEPLOY_STOP_MAX_SECS: '4', WALNUT_DEPLOY_STOP_BUSY_SECS: '900', WALNUT_DEPLOY_IN_USE_TEST: '0 web', WALNUT_DEPLOY_LOAD_TEST: '9999',
        WALNUT_DEPLOY_QUIET_POLL_SECS: '1', WALNUT_DEPLOY_STOP_BUSY_POLL_SECS: '1', WALNUT_DEPLOY_MOVE_POLL_SECS: '1',
        // 0: a dictation holds as typing does; its own longer hold has its own test below.
        WALNUT_DEPLOY_TAKE_GAP_SECS: '0',
        ...extra,
      },
    })
    return { out, secs: (Date.now() - t0) / 1000 }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

describe('one cap over every wait before the stop', () => {
  it('someone typing, a busy Mac and a dictation that never end: all of them together wait no longer than the cap', () => {
    const { out, secs } = run('dq_stop_clock; dq_wait_quiet; dq_hold_busy; dq_hold_moves; dq_quiet_recheck; dq_hold_moves; echo STOPS')
    expect(out).toContain('STOPS')
    expect(secs).toBeLessThan(12)   // 4 s of cap; each wait alone may last 180, 900 and 1800 s
    expect(out).toContain('it goes now')
    expect(out).toContain('a dictation still runs')
  })

  it('a task move is not cut at the cap: it keeps its own bound, beside a dictation too, and its time uses up none of the cap', () => {
    const { out, secs } = run('dq_stop_clock; dq_hold_moves; echo "LEFT=$(dq_stop_left 999)"', [DICTATION, MOVE], { WALNUT_DEPLOY_STOP_MAX_SECS: '3', WALNUT_DEPLOY_MOVE_HOLD_SECS: '7' })
    expect(secs).toBeGreaterThanOrEqual(6)   // date +%s counts whole seconds
    expect(out).toContain('the move (task zz-task (move to cloud)) still runs at the end of its 7s hold')
    expect(Number(/LEFT=(\d+)/.exec(out)![1])).toBeGreaterThan(0)
    // The cap used up by other waits: a dictation is cut at once, a move still is not.
    const after = run('DQ_STOP_BY=1; dq_hold_moves; echo STOPS', [MOVE], { WALNUT_DEPLOY_MOVE_HOLD_SECS: '2' })
    expect(after.out).toContain('at the end of its 2s hold')
    expect(run('DQ_STOP_BY=1; dq_hold_moves; echo STOPS').out).toContain('for it are used up')
  })

  it('a dictation that goes on after a move ends waits what is left of the cap, and says its own bound', () => {
    const { out } = run('dq_stop_clock; { sleep 2; rm "$WALNUT_DEPLOY_MOVES_DIR_TEST/zz-task"; } & dq_hold_moves; echo STOPS', [DICTATION, MOVE], { WALNUT_DEPLOY_MOVE_HOLD_SECS: '600' })
    expect(out).toMatch(/runs a move \(task zz-task .*\n(.*\n)*.*runs a move \(task stt-take-1 .*\n(.*\n)*.*a dictation still runs \(task stt-take-1 /)
  })

  // The gap before the restart banks the quiet it reads (dq_quiet_watch); a dictation just after it is input all the same.
  it('a dictation that ends just after the gap: the pause is timed from its end, never from before it', () => {
    const { out } = run('dq_quiet_watch; DQ_QUIET_SINCE=$(( SECONDS - 60 )); { sleep 2; rm "$WALNUT_DEPLOY_MOVES_DIR_TEST/stt-take-1"; } & dq_stop_clock; dq_hold_moves; s=$SECONDS; dq_wait_quiet; echo "PAUSE=$(( SECONDS - s ))"',
      [DICTATION], { WALNUT_DEPLOY_IN_USE_TEST: 'idle', WALNUT_DEPLOY_STOP_MAX_SECS: '60', WALNUT_DEPLOY_QUIET_SETTLE_SECS: '5' })
    expect(Number(/PAUSE=(\d+)/.exec(out)?.[1])).toBeGreaterThanOrEqual(4)
  })

  // A dictation is input too: the cap alone must not cut it while typing would still hold the restart.
  it('a dictation still running at the cap holds the restart as typing does: until it ends, or the gap since the last restart is over', () => {
    const restarted = 'mkdir -p "$(dq_dir)"; date +%s > "$(dq_dir)/last-restart"'
    const env = { WALNUT_DEPLOY_IN_USE_TEST: 'idle', WALNUT_DEPLOY_STOP_MAX_SECS: '1', WALNUT_DEPLOY_QUIET_SETTLE_SECS: '1' }
    const waits = 'dq_stop_clock; dq_hold_moves; dq_wait_quiet; [[ "$DQ_QUIET_HELD" == 0 ]] || dq_hold_moves; [[ -e "$WALNUT_DEPLOY_MOVES_DIR_TEST/stt-take-1" ]] && echo CUT; echo STOPS'
    const ends = run(`${restarted}; { sleep 5; rm "$WALNUT_DEPLOY_MOVES_DIR_TEST/stt-take-1"; } & ${waits}`, [DICTATION], { ...env, WALNUT_DEPLOY_QUIET_GAP_SECS: '600' })
    expect(ends.out).toContain('Someone is using Walnut (a dictation')
    expect(ends.out).toContain('STOPS')
    expect(ends.out).not.toContain('CUT')
    const over = run(`${restarted}; ${waits}`, [DICTATION], { ...env, WALNUT_DEPLOY_QUIET_GAP_SECS: '4' })
    expect(over.out).toMatch(/CUT\nSTOPS/)
    expect(over.secs).toBeLessThan(12)
    // Never a second cap for the same dictation, with no restart lately to count from (dev-prod.sh's order of holds).
    const once = run(waits, [DICTATION], { ...env, WALNUT_DEPLOY_STOP_MAX_SECS: '4' })
    expect(once.out).toMatch(/CUT\nSTOPS/)
    expect(once.secs).toBeLessThan(7.5)
    // Seen beside a task move, which dq_moving names first.
    expect(run('dq_input_age', [DICTATION, MOVE], env).out).toContain('0 dictation')
    expect(run('dq_input_age', [MOVE], env).out).toBe('')
    // One that began after the wait, right before the switch, is seen there too; an urgent fix waits for none.
    expect(run(`${restarted}; dq_quiet_back && echo HELD`, [DICTATION], { ...env, WALNUT_DEPLOY_QUIET_GAP_SECS: '600' }).out).toContain('HELD')
    expect(run(`${restarted}; dq_stop_clock; WALNUT_DEPLOY_URGENT=leak; dq_wait_quiet; echo STOPS`, [DICTATION], { ...env, WALNUT_DEPLOY_QUIET_GAP_SECS: '600' }).secs).toBeLessThan(5)
  })

  // A dictation can run longer than the gap typing gets, and a cut loses it, so it has a longer bound of its own.
  it('a dictation holds the restart past what typing may: until it ends, or half an hour after the last restart', () => {
    const ago = (s: number) => `mkdir -p "$(dq_dir)"; echo $(( $(date +%s) - ${s} )) > "$(dq_dir)/last-restart"`
    const end = (s: number) => `{ sleep ${s}; rm "$WALNUT_DEPLOY_MOVES_DIR_TEST/stt-take-1"; } & `
    const waits = 'dq_stop_clock; dq_hold_moves; dq_wait_quiet; [[ "$DQ_QUIET_HELD" == 0 ]] || dq_hold_moves; dq_quiet_recheck; [[ -e "$WALNUT_DEPLOY_MOVES_DIR_TEST/stt-take-1" ]] && echo CUT; echo STOPS'
    const env = { WALNUT_DEPLOY_IN_USE_TEST: 'idle', WALNUT_DEPLOY_STOP_MAX_SECS: '1', WALNUT_DEPLOY_QUIET_SECS: '3', WALNUT_DEPLOY_QUIET_SETTLE_SECS: '5', WALNUT_DEPLOY_QUIET_GAP_SECS: '1', WALNUT_DEPLOY_TAKE_GAP_SECS: '1800' }
    const ends = run(`${ago(1000)}; ${end(6)}${waits}`, [DICTATION], env)
    expect(ends.out).toContain('A dictation is running: the restart waits for it to end')
    expect(ends.out).toMatch(/The dictation ended: the restart goes on, after \d+ s\.\n(.*\n)*STOPS/)
    expect(ends.out).not.toContain('CUT')
    expect(ends.secs).toBeGreaterThanOrEqual(7)   // its last words get WALNUT_DEPLOY_QUIET_SECS more, up to 2 s less of it: whole seconds, a look each
    // Its own end: counted from the last restart, or from the first wait for it when that restart is long ago.
    const over = run(`${ago(10)}; ${waits}`, [DICTATION], { ...env, WALNUT_DEPLOY_TAKE_GAP_SECS: '14' })
    expect(over.out).toMatch(/The dictation still runs after \d+ s, as long as one may hold a restart: it goes now\.\n(.*\n)*CUT\nSTOPS/)
    expect(over.secs).toBeGreaterThanOrEqual(3)
    expect(over.secs).toBeLessThan(13)   // one bound over every look, never a second one right before the switch
    expect(run(`${ago(5000)}; dq_take_holds; echo "LEFT=$(( DQ_TAKE_UNTIL - $(date +%s) ))"`, [DICTATION], env).out).toMatch(/LEFT=(900|899)/)
    expect(run(`${ago(1200)}; dq_take_holds; echo "LEFT=$(( DQ_TAKE_UNTIL - $(date +%s) ))"`, [DICTATION], env).out).toMatch(/LEFT=(600|599)/)
    expect(run(`${ago(600)}; dq_take_holds; echo "LEFT=$(( DQ_TAKE_UNTIL - $(date +%s) ))"`, [DICTATION], env).out).toMatch(/LEFT=(1200|1199)/)
    // Typing gets no more than before, and a dictation begun right before the switch holds it with that cap used up.
    expect(run(`${ago(1000)}; ${waits}`, [], { ...env, WALNUT_DEPLOY_IN_USE_TEST: '0 web' }).secs).toBeLessThan(7)
    const late = run(`${ago(1000)}; DQ_STOP_BY=1; DQ_QUIET_WAITED=500; dq_quiet_back && echo HELD; ${end(3)}dq_quiet_recheck; echo "AGAIN=$DQ_QUIET_HELD"`, [DICTATION], env)
    expect(late.out).toMatch(/HELD\n(.*\n)*The dictation ended(.*\n)*AGAIN=1/)
    // An urgent fix waits for none, in any of the looks.
    expect(run(`${ago(1000)}; WALNUT_DEPLOY_URGENT=leak; dq_stop_clock; ${waits.replace('dq_stop_clock; ', '')}`, [DICTATION], { ...env, WALNUT_DEPLOY_STOP_MAX_SECS: '30' }).secs).toBeLessThan(4)
    // The Mac slept, or a freeze held the stop, in the middle: a dictation after it has its time again.
    expect(run(`${ago(5000)}; DQ_TAKE_FIRST=$(( $(date +%s) - 4000 )); dq_take_holds || echo OVER; dq_stop_clock; dq_take_holds && echo AGAIN`, [DICTATION], env).out).toMatch(/OVER\nAGAIN/)
  }, 90_000)

  it('a sleeping Mac or a freeze that held the stop starts the cap again, the wait for a pause included; one that did not hold does not', () => {
    const dev = fs.readFileSync(path.join(ROOT, 'scripts/dev-prod.sh'), 'utf8')
    const wake = /^wait_for_full_wake\(\) \{\n[\s\S]*?^\}$/m.exec(dev)![0]
    const used = 'DQ_STOP_MAX=500; DQ_STOP_BY=1; DQ_QUIET_WAITED=180; n=0'
    const left = 'echo "LEFT=$(dq_stop_left 999) WAITED=$DQ_QUIET_WAITED"'
    const env = { WALNUT_DEVPROD_WAKE_POLL_SECS: '0' }
    expect(run(`${used}; full_wake() { n=$(( n + 1 )); (( n > 2 )); }; ${wake}\nwait_for_full_wake; ${left}`, [], env).out).toMatch(/LEFT=[45]\d\d WAITED=0/)
    expect(run(`${used}; full_wake() { :; }; ${wake}\nwait_for_full_wake; ${left}`, [], env).out).toContain('LEFT=0 WAITED=180')
    const freeze = 'mkdir -p "$(dq_dir)"; echo "$(( $(date +%s) + 2 )) a drill" > "$(dq_dir)/freeze"'
    expect(run(`${used}; ${freeze}; dq_hold_freeze; ${left}`, []).out).toMatch(/the freeze ended[\s\S]*LEFT=[45]\d\d WAITED=0/)
    expect(run(`${used}; dq_hold_freeze; ${left}`, []).out).toContain('LEFT=0 WAITED=180')
  })

  it('a Mac that slept inside a wait has the whole cap from its wake; a wake before the clock started adds nothing', () => {
    const left = (wake: string) => Number(/LEFT=(\d+)/.exec(run(`dq_stop_clock; DQ_STOP_BY=$(( DQ_STOP_BY - 3600 )); WALNUT_DEPLOY_WAKE_TEST=$(( $(date +%s) - ${wake} )); echo "LEFT=$(dq_stop_left 999)"`, [], { WALNUT_DEPLOY_STOP_MAX_SECS: '180' }).out)![1])
    expect(left('10')).toBeGreaterThan(160)
    expect(left('10')).toBeLessThanOrEqual(170)
    expect(left('7200')).toBe(0)
  })

  it('a wait keeps its own bound when that is shorter, or when no clock runs (the runner, an older caller)', () => {
    expect(run('DQ_STOP_BY=$(( $(date +%s) + 100 )); dq_stop_left 7').out).toBe('7')
    expect(run('dq_stop_left 1800').out).toBe('1800')
    expect(run('DQ_STOP_BY=1; dq_stop_left 1800').out).toBe('0')
  })

  it('dev-prod.sh starts the clock after the gap and before the first wait, and every wait of the library reads it', () => {
    const dev = fs.readFileSync(path.join(ROOT, 'scripts/dev-prod.sh'), 'utf8')
    const at = (s: string) => { const i = dev.indexOf(s); expect(i, s).toBeGreaterThan(0); return i }
    expect(at('then dq_hold_gap; fi')).toBeLessThan(at('then dq_stop_clock; fi'))
    expect(at('then dq_stop_clock; fi')).toBeLessThan(at('then dq_hold_moves; fi'))
    const lib = ['deploy-queue.sh', 'deploy-in-use.sh'].map((f) => fs.readFileSync(path.join(ROOT, 'scripts/lib', f), 'utf8')).join('\n')
    // Not under the cap, each for its reason: the gap (it ends before the clock starts), a freeze (a person
    // set it), the in-use defer (it never waits, it exits) and a waiting call's look (production is not its to stop). A new hold before the stop joins one side.
    const free = new Set(['dq_hold_gap', 'dq_hold_freeze', 'dq_hold_in_use', 'dq_hold_set', 'dq_hold_clear', 'dq_hold_note', 'dq_wait_change'])
    const holds = [...lib.matchAll(/^(dq_hold_\w+|dq_wait_\w+)\(\) \{([\s\S]*?)^\}/gm)].filter((m) => !free.has(m[1]) && m[1] !== 'dq_wait_quiet_for')
    expect(holds.map((m) => m[1]).sort()).toEqual(expect.arrayContaining(['dq_hold_busy', 'dq_hold_moves', 'dq_wait_quiet']))
    for (const [, name, body] of holds) expect(body, name).toContain(name === 'dq_wait_quiet' ? 'dq_quiet_left' : 'dq_stop_left')
    // The wait for a pause in the input alone may outlast the cap, within a bound of its own (deploy-in-use.test.ts).
    expect(lib).toMatch(/dq_quiet_left\(\) \{[^}]*dq_stop_left "\$1"/)
  })
})
