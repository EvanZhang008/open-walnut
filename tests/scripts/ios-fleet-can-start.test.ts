/**
 * remote-run.sh --can-start and mac-free-check.sh: a trigger that waits for a Mac fires only
 * when a run would start there now.
 *
 * 2026-12-17, the Walnut VP's overnight reflection: a task's trigger said "A Mac can take the iOS
 * tests now" 23 times in 12 hours while the Mac stayed busy. Its check read the load and memory
 * only; the run it woke the session for was refused busy each time by something the check never
 * asked (a deploy building, the lent lane's queue, memory by the run's own reading), and each fire
 * woke a session that could do nothing. The refusals now live in one place (mac-share.sh
 * fleet_held_why and fleet_busy_why) that the run and --can-start both ask, and the guard below
 * fails when a run gains a busy refusal --can-start does not meet.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'

const FLEET = path.resolve(__dirname, '../../ios-native/tests/fleet')
const REMOTE = path.join(FLEET, 'remote-run.sh')
const SHARE = path.join(FLEET, 'mac-share.sh')
const CHECK = path.join(FLEET, 'mac-free-check.sh')
const SIMLIB = path.resolve(__dirname, '../../scripts/lib/sim-device.sh')
let dir = ''

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-can-start-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const env = (more: Record<string, string> = {}) => ({ PATH: guardedPath([], '/usr/bin:/bin'), HOME: dir, TMPDIR: dir, ...more })
const sh = (script: string, more: Record<string, string> = {}) =>
  spawnSync('bash', ['-c', `set -uo pipefail; . "${SIMLIB}"; . "${SHARE}"; ${script}`], { encoding: 'utf8', env: env(more) })
const code = (f: string) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#'))

describe('the reasons a Mac sends a run away busy, asked in one place', () => {
  it('a hold, and the quiet night of a Mac that keeps one', () => {
    const held = (more: Record<string, string> = {}, hold = '') => sh(`fleet_held_why ${hold}`, more).stdout.trim()
    expect(held()).toBe('')
    fs.mkdirSync(path.join(dir, '.config/walnut'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.config/walnut/night-quiet'), '')
    expect(held({ FLEET_TEST_PACIFIC_HOUR: '23' })).toBe('this Mac runs nothing from 22:00 to 08:00 Pacific; try another Mac or later')
    expect(held({ FLEET_TEST_PACIFIC_HOUR: '10' })).toBe('')
    // A hold beside the lent queue (its first line says why), or the owner's own.
    const q = path.join(dir, 'queue'); fs.mkdirSync(q)
    fs.writeFileSync(path.join(q, 'HOLD'), 'quiet until 18:00\nmore\n')
    expect(held({ FLEET_TEST_PACIFIC_HOUR: '10' }, `"${q}"`)).toBe('this Mac is on hold (quiet until 18:00); try another Mac')
    fs.writeFileSync(path.join(dir, '.config/walnut/hold'), 'a call\n')
    expect(held({ FLEET_TEST_PACIFIC_HOUR: '10' })).toBe('this Mac is on hold (a call); try another Mac')
  })

  it('the load line, a deploy building, a call, and another live run holding the simulator', () => {
    const busy = (args: string, more: Record<string, string> = {}) => sh(`fleet_busy_why ${args}`, more).stdout.trim()
    expect(busy('25 2 4 14 ""')).toBe('')
    expect(busy('25 2 48 14 "our share"')).toBe('load 48 on 14 CPUs is over 2 per CPU (our share); try another Mac or later')
    // A deploy: the queue's record and its live runner (fleet_deploy_now).
    const dq = path.join(dir, 'dq'); fs.mkdirSync(path.join(dq, 'runner.lock'), { recursive: true })
    const runner = spawn('bash', ['-c', 'sleep 60; : deploy-committed.sh'], { stdio: 'ignore' })
    try {
      fs.writeFileSync(path.join(dq, 'runner.lock', 'pid'), String(runner.pid))
      fs.writeFileSync(path.join(dq, 'current'), '5f32e967f31b0aa4c8055f045970710ada256f3b 1794257932 /x/a.log\n')
      expect(busy('25 2 4 14 ""', { WALNUT_DEPLOY_QUEUE_DIR: dq })).toBe('a Walnut production deploy of 5f32e967f31b is building on this Mac; try another Mac or later')
    } finally { runner.kill() }
    // A call (pmset's assertions, fleet_call_now).
    const pmset = path.join(dir, 'pmset')
    fs.writeFileSync(pmset, '#!/bin/bash\nprintf \'Listed by owning process:\\n   pid 4242(zoom.us): [0x00012a5500018cfb] 00:12:09 PreventUserIdleDisplaySleep named: "Zoom meeting"  \\n\'\n')
    fs.chmodSync(pmset, 0o755)
    expect(busy('25 2 4 14 ""', { FLEET_PMSET: pmset })).toBe('a call is on this Mac (zoom.us); try another Mac or later')
    // The simulator lock a run takes (fleet_lock_why): only a live owner holds it.
    const lock = path.join(dir, 'sim.lock')
    const lockWhy = () => sh(`fleet_lock_why "${lock}"`).stdout.trim()
    expect(lockWhy()).toBe('')
    fs.mkdirSync(lock)
    const owner = spawn('sleep', ['30'], { stdio: 'ignore' })
    try {
      fs.writeFileSync(path.join(lock, 'pid'), `${owner.pid}\n`)
      expect(lockWhy()).toBe(`another fleet iOS run (pid ${owner.pid}) is using this Mac's test simulator`)
    } finally { owner.kill() }
    const dead = spawnSync('/bin/sh', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim()
    for (const p of [dead, '1', '0', 'x']) {
      fs.writeFileSync(path.join(lock, 'pid'), p)
      expect(lockWhy(), `pid ${p}`).toBe('')
    }
  })

  it("the lent lane's machine gate: a spent daily budget sends any run away, a wait only --can-start", () => {
    const gate = path.join(dir, 'machine-gate.sh')
    fs.writeFileSync(gate, [
      '#!/bin/bash',
      `echo "$SIM_LANE $*" >> "${path.join(dir, 'gate.calls')}"`,
      'case ${FAKE_GATE:-} in',
      '  calm) echo "CALM load 4 on 14 CPUs, no call" ;;',
      '  wait) echo "WAIT the Mac load is 39.67"; exit 1 ;;',
      '  spent) echo "WAIT lane b ran tests 4h 01m today, its whole 4 h a day on this Mac; it opens again at 00:00 Pacific"; exit 5 ;;',
      'esac',
    ].join('\n') + '\n')
    fs.mkdirSync(path.join(dir, '.config/walnut'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.config/walnut/machine-gate.env'), `WALNUT_MACHINE_GATE=${gate}\nWALNUT_MACHINE_GATE_UDID=A4DD19A8-0000\n`)
    const why = (mode: string, fake: string, lane = 'b') => sh(`FLEET_LENT_LANE=${lane}; FLEET_LENT_QUEUE=/nowhere/sim-queue.sh; fleet_gate_why ${mode}`, { FAKE_GATE: fake }).stdout.trim()
    expect(why('budget', 'calm')).toBe('')
    expect(why('all', 'calm')).toBe('')
    expect(why('budget', 'wait')).toBe('')
    expect(why('all', 'wait')).toBe("this Mac's machine gate for lane b says wait (the Mac load is 39.67); try another Mac or later")
    for (const mode of ['budget', 'all']) {
      expect(why(mode, 'spent'), mode).toBe("lane b's daily test budget on this Mac is spent (lane b ran tests 4h 01m today, its whole 4 h a day on this Mac; it opens again at 00:00 Pacific); try another Mac or later")
    }
    // Asked as a run asks it: on the lane, with the lane's simulator (only then does it count the budget).
    expect(fs.readFileSync(path.join(dir, 'gate.calls'), 'utf8').trim().split('\n')[0]).toBe('b --exclude A4DD19A8-0000')
    // No lent lane: no gate to ask.
    expect(why('all', 'spent', '')).toBe('')
  })

  it("the lent lane's queue is asked with its read-only peek, and only MAY lets a run start", () => {
    const q = path.join(dir, 'queue.sh')
    fs.writeFileSync(q, [
      '#!/bin/bash',
      `echo "$SIM_LANE $*" >> "${path.join(dir, 'queue.calls')}"`,
      'case "$1/${FAKE_MAY:-}" in',
      '  peek/may) echo "MAY $2" ;;',
      '  peek/wait) echo "WAIT the Mac\'s 1-minute load is 39.67"; exit 1 ;;',
      '  peek/liar) echo "QUEUED: fleet-other is next" ;;',
      '  peek/old*) echo "usage: sim-queue.sh queue|set|reserve|may|acquire <name>|show"; exit 2 ;;',
      '  show/oldfree) printf "lane b\\nlease: free\\nqueue: empty\\n" ;;',
      '  show/oldheld) printf "lane b\\nlease: pid 7\\nqueue: fleet-a\\n" ;;',
      '  *) exit 1 ;;',
      'esac',
    ].join('\n') + '\n')
    const may = (v: string) => sh(`FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b; fleet_lane_may can-start; echo "rc=$?"`, { FAKE_MAY: v }).stdout.trim().split('\n')
    expect(may('may')).toEqual(['MAY fleet-can-start', 'rc=0'])
    expect(may('wait')).toEqual(["WAIT the Mac's 1-minute load is 39.67", 'rc=1'])
    expect(may('liar')).toEqual(['QUEUED: fleet-other is next', 'rc=1'])
    expect(may('')).toEqual(['the queue said nothing (exit 1)', 'rc=1'])
    // A queue with no peek: read with show, never asked with may.
    expect(may('oldfree')).toEqual(['MAY (the queue has no peek: its lease is free and nobody is queued)', 'rc=0'])
    expect(may('oldheld')).toEqual(['the queue has no peek, and its show says: lane b lease: pid 7 queue: fleet-a', 'rc=1'])
    // It only asked: never may (which notes the ask and moves a stale head), join or acquire.
    const asked = fs.readFileSync(path.join(dir, 'queue.calls'), 'utf8').trim().split('\n')
    const peek = 'b peek fleet-can-start'
    expect(asked).toEqual([peek, peek, peek, peek, peek, 'b show', peek, 'b show'])
  })

  it('a look run: its own line only once nobody is there, --look to the queue and the gate, and its end told', () => {
    const calls = path.join(dir, 'calls')
    const q = path.join(dir, 'queue.sh')
    fs.writeFileSync(q, [
      '#!/bin/bash',
      `echo "$*" >> "${calls}"`,
      'case "$1/$3/${FAKE_OLD:-}" in',
      '  join/--look/1) echo "BAD minutes --look"; exit 2 ;;',
      '  join/*) echo "WAIT load" ;;',
      '  peek/*) echo "MAY $2" ;;',
      'esac',
    ].join('\n') + '\n')
    const lane = `FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b;`
    const seen = () => { const t = fs.readFileSync(calls, 'utf8').trim().split('\n'); fs.rmSync(calls); return t }
    sh(`${lane} FLEET_LOOK=1; fleet_keep_place r1 "${dir}"; fleet_lane_may r1`)
    expect(seen()).toEqual(['join fleet-r1 --look', 'peek fleet-r1 --look'])
    sh(`${lane} fleet_keep_place r1 "${dir}"; fleet_lane_may r1`)
    expect(seen()).toEqual(['join fleet-r1', 'peek fleet-r1'])
    // A queue that does not know --look yet still keeps the run's place.
    expect(sh(`${lane} FLEET_LOOK=1; fleet_keep_place r1 "${dir}"; echo "$FLEET_PLACE"`, { FAKE_OLD: '1' }).stdout.trim()).toBe('WAIT load')
    expect(seen()).toEqual(['join fleet-r1 --look', 'join fleet-r1'])
    // The gate hears it is a look run; for any other the lease says so, not the caller.
    fs.writeFileSync(path.join(dir, 'machine-gate.sh'), `#!/bin/bash\necho "\${GATE_LOOK:-unset}" >> "${calls}"\n`)
    sh(`${lane} FLEET_LOOK=1; fleet_gate_why all; FLEET_LOOK=0; fleet_gate_why all`)
    expect(seen()).toEqual(['1', 'unset'])
    // Away = no input for 10 minutes; one that cannot be read is a person who is there.
    const ioreg = path.join(dir, 'ioreg')
    const away = (out: string) => {
      fs.writeFileSync(ioreg, `#!/bin/bash\necho '${out}'\n`); fs.chmodSync(ioreg, 0o755)
      return sh('fleet_away && echo away || echo here', { FLEET_IOREG: ioreg }).stdout.trim()
    }
    expect([away('  | "HIDIdleTime" = 600000000000'), away('  | "HIDIdleTime" = 599000000000'), away('nothing')]).toEqual(['away', 'here', 'here'])
    // The governor's marker: a look run's end is named, a disk stop is not one.
    const why = (marker: string) => {
      fs.writeFileSync(path.join(dir, 'disk-stop.7'), marker)
      return sh('fleet_stopped_why 7', { FLEET_GOVERNOR_DIR: dir }).stdout.trim()
    }
    expect(why('1798000000 look 0 fleet-r1\nthe user is back at this Mac\n')).toBe('the user is back at this Mac')
    expect(why('1798000000 27.1 28 fleet-r1\n')).toBe('')
    expect(sh('fleet_stopped_why 8', { FLEET_GOVERNOR_DIR: dir }).stdout.trim()).toBe('')
  })

  it('once the governor ended a look run its command stops whole, and its next step never starts', () => {
    const wait = (look: string, marker: string) => sh(
      `FLEET_LOOK=${look}; (sleep 1; echo step; sleep 2; echo next > "${dir}/next") & p=$!; ${marker} fleet_look_wait $p 7; echo "rc=$?"`,
      { FLEET_GOVERNOR_DIR: dir, FLEET_LOOK_POLL: '0.2' }).stdout.trim().split('\n')
    const next = path.join(dir, 'next')
    const stop = `(sleep 1.5; printf '1 look 0 a\\nthe user is back at this Mac\\n' > "${dir}/disk-stop.7") &`
    expect(wait('1', stop)).toEqual(['step', 'rc=143'])
    expect(fs.existsSync(next)).toBe(false)
    // A run that is no look run is not ended by it, and its own code comes back.
    expect(wait('0', '')).toEqual(['step', 'rc=0'])
    expect(fs.existsSync(next)).toBe(true)
  })
})

describe('remote-run.sh --can-start', () => {
  // The class guard: a run's every busy refusal before it takes the simulator is one --can-start meets.
  it('every busy refusal of a run is asked through mac-share.sh, or has its --can-start twin', () => {
    const src = code(REMOTE)
    const busy = src.filter((l) => /refuse 75 /.test(l)).map((l) => l.trim())
    const known = [
      '[ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy', // fleet_held_why, fleet_gate_why, then fleet_busy_why
      '[ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy',
      '[ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy',
      '[ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy', // --can-start: fleet_lock_why, the lock a run takes below
      // The lent lane's queue, asked with may (fleet_lane_may) where --can-start ends.
      'MAY=$(fleet_lane_may "$QUEUE_NAME") || refuse 75 "BUSY: this Mac\'s simulator queue lends nothing on lane $FLEET_LENT_LANE now ($MAY); try another Mac or later" busy',
      // The lock a run takes: --can-start asks fleet_lock_why instead (above).
      'refuse 75 "BUSY: another fleet iOS run (pid $OWNER) is using this Mac\'s test simulator" busy',
      'rm -rf "$LOCK_DIR"; mkdir "$LOCK_DIR" || refuse 75 "BUSY: could not take the simulator lock" busy',
      // A look run that had started and was ended because the person is back: nothing --can-start could meet.
      'refuse 75 "BUSY: the run was stopped: $why; it starts again once this Mac is free" busy',
      // The lease a run takes: --can-start asks the queue's may (above) instead.
      '[ "$LENT_RC" != 1 ] || refuse 75 "BUSY: this Mac\'s simulator queue lends nothing on lane $FLEET_LENT_LANE now; try another Mac or later" busy',
    ]
    expect(busy, 'a new reason to send a run away busy goes in mac-share.sh fleet_held_why or fleet_busy_why, so remote-run.sh --can-start (and every trigger that waits for a Mac) meets it too').toEqual(known)
    const all = src.join('\n')
    expect(all).toContain('WHY=$(fleet_held_why "$HOLD_DIR")')
    expect(all).toContain('WHY=$(fleet_gate_why "$([ "$CAN_START" = 1 ] && echo all || echo budget)")')
    // The gate is asked before the queue place: a spent budget is no turn to wait in line for.
    expect(all.indexOf('fleet_gate_why "$(')).toBeLessThan(all.indexOf('fleet_keep_place "$(basename'))
    expect(all).toContain('WHY=$(fleet_busy_why "$MIN_IDLE" "$MAX_LOAD" "$LOAD1" "$CPUS" "$OWN_LOAD_NOTE")')
    // In a run's order: the lock after disk room, the queue last.
    const at = (x: string) => all.indexOf(x)
    expect(at('refuse 70 "only')).toBeLessThan(at('WHY=$(fleet_lock_why "$LOCK_DIR")'))
    expect(at('WHY=$(fleet_lock_why "$LOCK_DIR")')).toBeLessThan(at('MAY=$(fleet_lane_may'))
    // --can-start ends before anything a run takes: the lock, the watchdog, the lease, a simulator.
    const end = all.indexOf('echo "CAN_START ready"')
    for (const s of ['mkdir "$LOCK_DIR"', 'watchdog.py', 'fleet_take_lent "', 'simctl create']) expect(all.indexOf(s), s).toBeGreaterThan(end)
    // It keeps no queue place, and its refusals give nothing back and write nothing.
    expect(all).toContain('if [ "$CAN_START" = 0 ] && [ -z "$ASKED_UDID" ] && [ -n "$FLEET_LENT_LANE" ]; then')
    expect(all).toMatch(/refuse\(\) \{\n {2}if \[ "\$CAN_START" = 1 \]; then printf 'CAN_START %s %s\\n' "\$3" "\$2"; exit "\$1"; fi\n/)
  })

  it.skipIf(process.platform === 'darwin')('off a Mac it says what a run would meet, and touches nothing', () => {
    const r = spawnSync('bash', [REMOTE, '--can-start'], { encoding: 'utf8', env: env() })
    expect(r.status).toBe(69)
    expect(r.stdout.trim().split('\n').pop()).toMatch(/^CAN_START missing no full Xcode on this Mac/)
    expect(r.stdout).not.toContain('FLEET_RESULT')
    expect(fs.readdirSync(dir)).toEqual([])
    const bad = spawnSync('bash', [REMOTE, '--can-start', '--bogus'], { encoding: 'utf8', env: env() })
    expect(bad.status).toBe(64)
  })
})

describe('mac-free-check.sh, the trigger check', () => {
  // A copy beside a stand-in remote-run.sh that answers as FAKE says.
  const setup = () => {
    const d = path.join(dir, 'fleet'); fs.mkdirSync(d)
    fs.copyFileSync(CHECK, path.join(d, 'mac-free-check.sh'))
    fs.writeFileSync(path.join(d, 'remote-run.sh'), [
      '#!/bin/bash',
      `echo "$*" >> "${path.join(dir, 'args')}"`,
      'case $FAKE in',
      '  ready) echo "CAN_START ready" ;;',
      '  busy) echo "remote-run: noise" >&2; echo "CAN_START busy BUSY: memory is tight (pressure level 1); try another Mac or later"; exit 75 ;;',
      '  missing) echo "CAN_START missing no full Xcode on this Mac (xcode-select -p: none)"; exit 69 ;;',
      '  noroom) echo "CAN_START no-room only 3 GB free on this Mac, the build needs 6"; exit 70 ;;',
      '  slow) sleep 5; echo "CAN_START ready" ;;',
      'esac',
    ].join('\n') + '\n')
    return path.join(d, 'mac-free-check.sh')
  }
  const check = (f: string, fake: string, state: unknown, more: Record<string, string> = {}) => {
    const r = spawnSync('bash', [f, '--queue-name', 'fleet-x'], { encoding: 'utf8', input: JSON.stringify({ state, lastFireAt: null, now: '2026-12-17T16:00:00Z' }), env: env({ FAKE: fake, ...more }) })
    const last = r.stdout.trim().split('\n').pop() ?? ''
    return { r, out: r.status === 0 ? JSON.parse(last) as { fire: boolean; items?: { id: string }[]; state?: { since?: string; seen?: string } } : null }
  }

  it('fires once per free spell, stays quiet while busy, and fires again after a run was sent away busy', () => {
    const f = setup()
    const busy = check(f, 'busy', null)
    expect(busy.out).toEqual({ fire: false, state: {} })
    expect(busy.r.stdout).toContain('busy: BUSY: memory is tight')
    expect(busy.r.stderr).toBe('')
    // One free check only notes it; free, busy, free never fires (a Mac swinging at its load line).
    const once = check(f, 'ready', {})
    expect(once.out?.fire).toBe(false)
    expect(once.out?.state?.seen).toMatch(/^\d+$/)
    expect(check(f, 'busy', once.out?.state).out?.state).toEqual({})
    // Two free checks in a row: it fires, for the spell that began at the first.
    const first = check(f, 'ready', once.out?.state)
    expect(first.out?.fire).toBe(true)
    const since = first.out?.state?.since ?? ''
    expect(since).toBe(once.out?.state?.seen)
    expect(first.out?.items?.[0].id).toBe(`mac-free-${since}-0`)
    // Still free: the same id (Walnut delivers it once), so the trigger is quiet.
    const again = check(f, 'ready', first.out?.state)
    expect(again.out?.items?.[0].id).toBe(`mac-free-${since}-0`)
    // A run sent away busy all the same: a new id, so the session is told the next time it is free.
    fs.mkdirSync(path.join(dir, 'Library/Caches/walnut-fleet'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Library/Caches/walnut-fleet/last-busy'), '1797524000\n')
    expect(check(f, 'ready', first.out?.state).out?.items?.[0].id).toBe(`mac-free-${since}-1797524000`)
    // A busy check ends the spell: the state goes, and the next free check starts a new one.
    expect(check(f, 'busy', first.out?.state).out?.state).toEqual({})
    // It passes its options on to --can-start.
    expect(fs.readFileSync(path.join(dir, 'args'), 'utf8').trim().split('\n')[0]).toBe('--can-start --queue-name fleet-x')
  })

  it('a fault waiting does not clear is a check error; no disk room and a Mac too slow to answer are waited out', () => {
    const f = setup()
    const { r } = check(f, 'missing', null)
    expect(r.status).toBe(69)
    expect(r.stderr).toContain('mac-free-check: a run could not start here (exit 69): CAN_START missing no full Xcode')
    const room = check(f, 'noroom', { since: '5' })
    expect(room.out).toEqual({ fire: false, state: {} })
    expect(room.r.stdout).toContain('busy: only 3 GB free')
    const slow = check(f, 'slow', { since: '5' }, { FREE_CHECK_SECS: '1' })
    expect(slow.out).toEqual({ fire: false, state: {} })
    expect(slow.r.stdout).toContain('busy: the Mac did not answer within 1 s')
  })
})
