/**
 * The service launcher (src/providers/service-launcher-script.ts), EXECUTED by dash and by bash in
 * POSIX mode against a stub service whose behaviour each test sets (ready or not, crashing, a
 * stalled heartbeat, busy): restarts, the stall check, trial, commit, probation, rollback, the
 * day's refusal, a switch cut off half way, a launcher killed and back, two launchers, and the
 * registry's stop script on a put-back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { renderLauncherScript } from '../../src/providers/service-launcher-script.js'
import { guardedPath } from '../setup/exec-guard.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'
import { adoptsText, listedWork, registryOf, type ListedWork } from '../helpers/listed-work.js'

const SHELLS = [['dash', '/bin/dash'], ['bash --posix', '/bin/bash']].filter(([, bin]) => fs.existsSync(bin!))
/**
 * The launcher's clocks in seconds, shortened for the test. The stall, trial and probation windows
 * stretch by the measured load (whole seconds: the launcher compares them with `date +%s`): with
 * 48 spinners on 48 CPUs a stub's 1 s beat came more than 2 s apart and a wake test read "no
 * heartbeat", and a version quitting 1 s after ready failed its second time past a 5 s probation, so
 * the put-back the test waits for never came (2026-12-03).
 */
const stretch = (seconds: number) => Math.ceil(loadScaled(seconds * 1000) / 1000)
const CLOCKS = { stall: stretch(2), trial: stretch(3), probation: stretch(5), tick: 0.2, stopWait: 3 }

let dir: string
let state: string
let home: string
let L: string
const children: ChildProcess[] = []
let work: ListedWork | null = null

/** A stub service: its mode file (good, noready, fail, crash:N, quit:N, leave:N, beat:S, hang, hangterm) is read on every loop. */
function stub(name: string, mode = 'good'): string {
  const exe = path.join(dir, name)
  fs.writeFileSync(path.join(dir, `${name}.mode`), `${mode}\n`)
  fs.writeFileSync(exe, [
    '#!/bin/sh',
    `d='${dir}'; n='${name}'`,
    // The clock shim counts the launcher's own reads of the clock, not the stub's.
    'WALNUT_TEST_STUB=1; export WALNUT_TEST_STUB',
    'echo "$n $$" >> "$d/pids"; echo "$n $$ $*" >> "$d/runs"',
    'm=$(cat "$d/$n.mode")',
    'case $m in fail) exit 1;; hangterm) trap "" TERM;; *) trap \'echo "$n $$ term" >> "$d/events"; exit 0\' TERM;; esac',
    'r=0; tr=0',
    'while :; do',
    // A stub whose test dir is gone ends: nothing it reports to exists any more.
    '  [ -d "$d" ] || exit 0',
    '  m=$(cat "$d/$n.mode"); now=$(date +%s); [ "$m" = hangterm ] && trap "" TERM',
    // mem: it beats in memory alone (a disk that takes no write); spin: no beat, its one thread works without a pause.
    '  case $m in mem) hm=$(cat "$WALNUT_LAUNCHER_DIR/beat-dir"); echo "$now 0 $$" > "$hm/hb.$$" && mv -f "$hm/hb.$$" "$hm/heartbeat";; spin) i=0; while [ $i -lt 300000 ]; do i=$((i + 1)); done; continue;; hang|hangterm) ;; *) b=$(cat "$d/$n.busy" 2>/dev/null || echo 0); echo "$now $b $$" > "$WALNUT_LAUNCHER_DIR/hb.$$" && mv -f "$WALNUT_LAUNCHER_DIR/hb.$$" "$WALNUT_LAUNCHER_DIR/heartbeat";; esac',
    // <name>.adopts: the version says what it takes over (detached/adopts) before it is ready.
    '  if [ $r = 0 ] && [ "$m" != noready ]; then [ -f "$d/$n.adopts" ] && cat "$d/$n.adopts" > "$WALNUT_LAUNCHER_DIR/../detached/adopts"; printf "pid=%s\\n" $$ > "$WALNUT_LAUNCHER_DIR/ready"; r=1; fi',
    // crash:N, quit:N and leave:N count from the launcher's commit (its state leaves trial), not from
    // ready: on a loaded host the launcher may see ready after more than N s, which made an exit meant
    // for the probation a trial's exit (2026-12-11, a land's guard run).
    '  if [ $r = 1 ] && [ $tr = 0 ] && ! grep -q "^phase=trial" "$WALNUT_LAUNCHER_DIR/state" 2>/dev/null; then tr=$now; fi',
    '  if [ $tr != 0 ]; then',
    '  case $m in crash:*) [ $((now - tr)) -ge ${m#crash:} ] && exit 3;; quit:*) [ $((now - tr)) -ge ${m#quit:} ] && exit 0;; esac',
    // leave:N: a planned exit N s after the commit (it prepared for an update an older Walnut runs), said first.
    '  case $m in leave:*) if [ $((now - tr)) -ge ${m#leave:} ]; then printf "pid=%s\\nreason=update\\n" $$ > "$WALNUT_LAUNCHER_DIR/leaving"; exit 1; fi;; esac',
    '  fi',
    '  case $m in beat:*) /bin/sleep ${m#beat:};; *) /bin/sleep 0.2;; esac',
    'done',
    '',
  ].join('\n'), { mode: 0o700 })
  return exe
}

function writeLauncher(seed: string, file = path.join(state, 'walnut-launcher.sh'), searchPath = '/usr/bin:/bin', clocks: Partial<typeof CLOCKS> = {}): string {
  const text = renderLauncherScript({
    platform: 'linux', home, executable: seed, args: ['--service'], runtimeDir: path.join(dir, 'runtime'), stateDir: state, path: searchPath,
  }, { backend: 'systemd', self: file, clocks: { ...CLOCKS, ...clocks }, memoryRoot: path.join(dir, 'mem') })
  fs.writeFileSync(`${file}.tmp`, text, { mode: 0o700 })
  fs.renameSync(`${file}.tmp`, file)
  return file
}

/**
 * A `date` on PATH whose epoch runs `offset` seconds ahead (a wake from sleep, a clock jump) for the
 * launcher and its service. `jumpAtRead(n, s)`: the jump lands on the launcher's n-th read of the
 * clock from now (the stub's reads are not counted), so it can fall inside a tick, not only in its
 * sleep: a machine that slept between two lines of the launcher.
 */
function clockShim(): { path: string; jump: (seconds: number) => void; jumpAtRead: (n: number, seconds: number) => void } {
  const shim = path.join(dir, 'shim')
  fs.mkdirSync(shim)
  const offset = path.join(dir, 'offset')
  const arm = path.join(dir, 'jump-arm')
  fs.writeFileSync(path.join(shim, 'date'), [
    '#!/bin/sh',
    `if [ "$1" = "+%s" ] && [ -z "$WALNUT_TEST_STUB" ] && [ -f '${arm}' ]; then`,
    `  read -r a_n a_s < '${arm}'`,
    `  if [ "$a_n" -le 1 ]; then echo "$a_s" > '${offset}'; rm -f '${arm}'; else echo "$((a_n - 1)) $a_s" > '${arm}'; fi`,
    'fi',
    `off=$(cat '${offset}' 2>/dev/null || echo 0)`,
    'if [ "$1" = "+%s" ]; then echo $(( $(/bin/date +%s) + off )); else exec /bin/date "$@"; fi', '',
  ].join('\n'), { mode: 0o700 })
  return {
    path: `${shim}:/usr/bin:/bin`,
    jump: (seconds) => fs.writeFileSync(offset, `${seconds}\n`),
    jumpAtRead: (n, seconds) => fs.writeFileSync(arm, `${n} ${seconds}\n`),
  }
}

let shell = '/bin/dash'
let shellArgs: string[] = []
function launch(script: string, env: Record<string, string> = {}): ChildProcess {
  const child = spawn(shell, [...shellArgs, script], { stdio: 'ignore', detached: true, env: { HOME: home, PATH: guardedPath([], '/usr/bin:/bin'), ...env } })
  children.push(child)
  return child
}

const read = (file: string): string => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
function kv(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of read(file).split('\n')) { const at = line.indexOf('='); if (at > 0) out[line.slice(0, at)] = line.slice(at + 1) }
  return out
}
const launcherState = () => kv(path.join(L, 'state'))
const result = () => kv(path.join(L, 'result'))
function runs(name?: string): Array<{ name: string; pid: number }> {
  return read(path.join(dir, 'runs')).trim().split('\n').filter(Boolean).map((l) => l.split(' '))
    .map(([n, pid]) => ({ name: n!, pid: Number(pid) })).filter((r) => name === undefined || r.name === name)
}
const alive = (pid: number): boolean => {
  if (!(pid > 1)) return false
  const st = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
  return st !== '' && !st.startsWith('Z')
}
/** The stub processes running now, by name. */
const live = (name?: string) => runs(name).filter((r) => alive(r.pid))
/** The launcher recorded `pid` as its service (service.pid, written a moment after the start). */
const recorded = (pid: number) => read(path.join(L, 'service.pid')).split('\n')[0] === String(pid)
/** A live process's environment (Linux /proc; these tests run on Linux). */
const envOf = (pid: number): Record<string, string> => Object.fromEntries(fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]))

/**
 * What a test waits for now. A wait has no deadline of its own: on a loaded machine the launcher's
 * shells run slower, and a fixed deadline shorter than the test's timeout failed a test whose
 * launcher was only late (2026-12-02, under load). A wait that never ends fails on the test's own
 * timeout, and afterEach then says what it waited for, with the launcher's log.
 */
let waitingFor: string | null = null
let waitEpoch = 0
async function until(test: () => boolean, what = 'condition'): Promise<void> {
  const mine = ++waitEpoch
  waitingFor = what
  while (!test()) {
    // The test ended (its timeout) while this waited: stop polling another test's files.
    if (waitEpoch !== mine) throw new Error(`stopped waiting for ${what}: the test ended`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  waitingFor = null
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function request(exe: string, extra: Record<string, string> = {}): string {
  const id = `r${Math.random().toString(16).slice(2, 10)}`
  const body = { id, op: 'switch', exe, prepared: '1', at: String(Math.floor(Date.now() / 1000)), build: `walnut-daemon-${path.basename(exe)}`, ...extra }
  fs.writeFileSync(path.join(L, 'request.tmp'), Object.entries(body).map(([k, v]) => `${k}=${v}\n`).join(''))
  fs.renameSync(path.join(L, 'request.tmp'), path.join(L, 'request'))
  return id
}

/** Kill only what this test started: its launchers, and the stubs whose command names this test's dir. */
function killAll(): void {
  fs.writeFileSync(path.join(state, 'daemon-boot.stop'), 'stop\n')
  // Each launcher is its own process group (spawned detached), and the stubs it runs stay in it:
  // ending the group ends a stub the runs file does not name yet (2026-11-22: ten stubs outlived
  // their test on a Mac, each forking every 0.2 s for a day).
  for (const child of children.splice(0)) {
    if (child.pid && child.pid > 1) { try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ } }
    try { child.kill('SIGKILL') } catch { /* gone */ }
  }
  for (const r of runs()) {
    let command = ''
    try { command = execFileSync('ps', ['-o', 'command=', '-p', String(r.pid)], { encoding: 'utf8' }).trim() } catch { continue }
    if (command.includes(dir)) { try { process.kill(r.pid, 'SIGKILL') } catch { /* gone */ } }
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-launcher-run-'))
  state = path.join(dir, 'state')
  home = path.join(dir, 'home')
  L = path.join(state, 'launcher')
  for (const d of [state, home]) fs.mkdirSync(d, { mode: 0o700 })
})

afterEach(() => {
  if (waitingFor !== null) console.error(`still waiting for ${waitingFor}; log:\n${read(path.join(L, 'launcher.log'))}\nruns: ${read(path.join(dir, 'runs'))}`)
  waitingFor = null
  waitEpoch++
  killAll()
  work?.end()
  work = null
  fs.rmSync(dir, { recursive: true, force: true })
})

describe.each(SHELLS)('the service launcher under %s', (_label, bin) => {
  beforeEach(() => {
    shell = bin!
    shellArgs = bin!.endsWith('bash') ? ['--posix'] : []
  })

  it('starts the seed version, with the launcher dir in its environment, and brings it back after a kill', async () => {
    const v1 = stub('v1')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    expect(launcherState()).toMatchObject({ current: v1, good: v1, phase: 'committed', pin: v1 })
    const first = live('v1')[0]!
    process.kill(first.pid, 'SIGKILL')
    await until(() => { const l = live('v1'); return l.length === 1 && l[0]!.pid !== first.pid }, 'restart')
    expect(live().length).toBe(1)
    // Brought back because it exited (seen on its exit, then the first, 1 s backoff), not ended later
    // as a stalled heartbeat.
    const log = read(path.join(L, 'launcher.log'))
    expect(log).toMatch(/v1 exited with \d+ after \d+ s/)
    expect(log).not.toMatch(/no heartbeat/)
  })

  it('ends a service whose heartbeat stalls and starts it again, but not one that said it is busy', async () => {
    const v1 = stub('v1')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    // Busy for 6 s ahead, then the heartbeat stops: no stall while the busy time lasts. The busy time and
    // the look stretch with the stall clock, so the look still comes after a stall a launcher that
    // ignored the busy time would have ended it at.
    fs.writeFileSync(path.join(dir, 'v1.busy'), `${Math.floor(Date.now() / 1000) + stretch(6)}\n`)
    await sleep(700)
    fs.writeFileSync(path.join(dir, 'v1.mode'), 'hang\n')
    const busyPid = live('v1')[0]!.pid
    await sleep(stretch(4) * 1000)
    expect(alive(busyPid)).toBe(true)
    // Past the busy time: ended (TERM) and started again.
    await until(() => !alive(busyPid), 'stalled service ended')
    fs.writeFileSync(path.join(dir, 'v1.mode'), 'good\n')
    await until(() => live('v1').length === 1, 'restart after the stall')
    expect(read(path.join(L, 'launcher.log'))).toMatch(/no heartbeat from pid \d+ for \d+ s: ending it/)
  })

  it('leaves a service alone that beats in memory while the disk takes no write', async () => {
    fs.mkdirSync(path.join(dir, 'mem'))
    const v1 = stub('v1')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const pid = live('v1')[0]!.pid
    fs.writeFileSync(path.join(dir, 'v1.mode'), 'mem\n')
    await sleep((CLOCKS.stall * 3 + 1) * 1000)
    expect(alive(pid)).toBe(true)
    expect(read(path.join(L, 'launcher.log'))).not.toMatch(/no heartbeat/)
    // The beat in memory stops too: a stall.
    fs.writeFileSync(path.join(dir, 'v1.mode'), 'hang\n')
    await until(() => !alive(pid), 'stalled service ended')
  }, 60_000)

  it('gives a quiet service whose thread works longer, and ends it in the end', async () => {
    const v1 = stub('v1')
    launch(writeLauncher(v1, undefined, undefined, { stall: stretch(6) }))
    await until(() => live('v1').length === 1, 'first start')
    const pid = live('v1')[0]!.pid
    fs.writeFileSync(path.join(dir, 'v1.mode'), 'spin\n')
    await until(() => /for \d+ s, but it works/.test(read(path.join(L, 'launcher.log'))), 'the longer time')
    expect(alive(pid)).toBe(true)
    await until(() => !alive(pid), 'ended past the longer time')
    expect(Number(/no heartbeat from pid \d+ for (\d+) s: ending it/.exec(read(path.join(L, 'launcher.log')))![1])).toBeGreaterThan(stretch(6) + 2)
  }, 180_000)

  it('kills a stalled service that ignores SIGTERM', async () => {
    const v1 = stub('v1')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const pid = live('v1')[0]!.pid
    fs.writeFileSync(path.join(dir, 'v1.mode'), 'hangterm\n')
    await until(() => !alive(pid), 'stalled service killed')
    expect(read(path.join(L, 'launcher.log'))).toMatch(/did not stop in 10 s: KILL/)
  }, 30_000)

  it('a stalled service that leads its own process group and ignores SIGTERM is KILLed with everything in that group', async () => {
    // The Mac's run script shape: it makes itself a group leader, and the real server runs below it.
    const exe = path.join(dir, 'grouped')
    fs.writeFileSync(exe, [
      '#!/bin/sh',
      `d='${dir}'`,
      '[ "$G" = 1 ] || { G=1; export G; exec perl -e \'setpgrp(0,0); exec @ARGV or exit 127\' /bin/sh "$0" "$@"; }',
      'trap "" TERM',
      '( trap "" TERM; while [ -d "$d" ]; do /bin/sleep 0.2; done ) &',
      'echo "grouped $$ $!" >> "$d/runs"',
      'printf "pid=%s\\n" $$ > "$WALNUT_LAUNCHER_DIR/ready"',
      // One beat, then none: a stall.
      'echo "$(date +%s) 0 $$" > "$WALNUT_LAUNCHER_DIR/hb.$$" && mv -f "$WALNUT_LAUNCHER_DIR/hb.$$" "$WALNUT_LAUNCHER_DIR/heartbeat"',
      'while [ -d "$d" ]; do /bin/sleep 0.2; done',
      '',
    ].join('\n'), { mode: 0o700 })
    launch(writeLauncher(exe))
    await until(() => read(path.join(dir, 'runs')).includes('grouped '), 'grouped start')
    const [, pid, below] = read(path.join(dir, 'runs')).trim().split('\n')[0]!.split(' ').map(Number)
    expect(spawnSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()).toBe(String(pid))
    await until(() => !alive(pid!) && !alive(below!), 'the whole group ended')
    expect(read(path.join(L, 'launcher.log'))).toMatch(/did not stop in 10 s: KILL \(its process group\)/)
    // The launcher itself (another group) lives on and starts it again.
    await until(() => read(path.join(dir, 'runs')).trim().split('\n').length >= 2, 'restart')
  }, 40_000)

  it('switches to a new version as a trial, commits it once ready, and makes it the good one after probation', async () => {
    const v1 = stub('v1'); const v2 = stub('v2')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    expect(live('v1').length).toBe(0)
    expect(live('v2').length).toBe(1)
    expect(launcherState()).toMatchObject({ current: v2, good: v1, phase: 'probation' })
    await until(() => launcherState().phase === 'committed', 'probation end')
    expect(launcherState()).toMatchObject({ current: v2, good: v2, build: 'walnut-daemon-v2', good_build: 'walnut-daemon-v2' })
  })

  it('puts the old version back when the new one is never ready, refuses it for a day, and leaves the reason', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'noready')
    fs.mkdirSync(path.join(state, 'detached'))
    // The registry's stop script (detached-registry.ts) is run with its dir before the old version starts.
    fs.writeFileSync(path.join(state, 'detached', 'stop-detached.sh'), `#!/bin/sh\necho "stop $1" >> '${dir}/stops'\n`)
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'rolledback', 'rollback')
    expect(result().reason).toContain(`not ready within ${CLOCKS.trial} s`)
    await until(() => live('v1').length === 1 && live('v2').length === 0, 'v1 back')
    expect(launcherState()).toMatchObject({ current: v1, good: v1, phase: 'committed' })
    expect(kv(path.join(L, 'rollback'))).toMatchObject({ from: v2, to: v1, build: 'walnut-daemon-v2' })
    expect(read(path.join(state, 'update-probation.failed')).split('\n')[0]).toBe('walnut-daemon-v2')
    // At the put-back, and again when v1 is ready without saying what it adopts (it may land before this read).
    const stops = read(path.join(dir, 'stops')).trim().split('\n')
    expect(stops.length).toBeGreaterThanOrEqual(1)
    expect(new Set(stops)).toEqual(new Set([`stop ${path.join(state, 'detached')}`]))
    // Asked again the same day: refused, nothing stopped.
    const v1pid = live('v1')[0]!.pid
    const again = request(v2)
    await until(() => result().id === again, 'refusal')
    expect(result()).toMatchObject({ outcome: 'refused', reason: 'this version failed here in the last day' })
    expect(alive(v1pid)).toBe(true)
  })

  it('ends its service and itself once its script and its state are both gone (a removed test dir)', async () => {
    const v1 = stub('v1')
    const launcher = launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const service = live('v1')[0]!.pid
    fs.rmSync(dir, { recursive: true, force: true })
    await until(() => !alive(launcher.pid!) && !alive(service), 'the launcher and its service to end')
    // The cleanup after each test writes its stop mark here.
    fs.mkdirSync(state, { recursive: true })
  })

  it('a failed switch during a probation puts back the last proven version, and tells that start it is a put-back', async () => {
    // A version still in its probation is not proven: a second update inside it falls back to the one before.
    const v1 = stub('v1'); const v2 = stub('v2'); const v3 = stub('v3', 'fail')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id2 = request(v2)
    await until(() => result().id === id2 && result().outcome === 'committed', 'v2 commit')
    expect(launcherState()).toMatchObject({ current: v2, good: v1, phase: 'probation' })
    const id3 = request(v3)
    await until(() => result().id === id3 && result().outcome === 'rolledback', 'v3 rollback')
    expect(kv(path.join(L, 'rollback'))).toMatchObject({ from: v3, to: v1 })
    await until(() => live('v1').length === 1 && live('v2').length === 0, 'v1 back')
    expect(launcherState()).toMatchObject({ current: v1, good: v1, phase: 'committed' })
    // The put-back start, and only it, carries WALNUT_LAUNCHER_PUTBACK: once it is ready the mark is gone,
    // so a later start of the same version (a crash, a kill) is a plain one and checks nothing again.
    const pid = live('v1')[0]!.pid
    expect(envOf(pid).WALNUT_LAUNCHER_PUTBACK).toBe('1')
    // The launcher removes the mark, then logs it: the wait is for both.
    await until(() => !fs.existsSync(path.join(L, 'putback')) && /the put-back version .*v1 is ready/.test(read(path.join(L, 'launcher.log'))), 'the put-back mark cleared at ready')
    process.kill(pid, 'SIGKILL')
    await until(() => { const l = live('v1'); return l.length === 1 && l[0]!.pid !== pid }, 'v1 started again')
    expect(envOf(live('v1')[0]!.pid).WALNUT_LAUNCHER_PUTBACK).toBeUndefined()
    const v4 = stub('v4')
    const id4 = request(v4)
    await until(() => result().id === id4 && result().outcome === 'committed', 'v4 commit')
    expect(envOf(live('v4')[0]!.pid).WALNUT_LAUNCHER_PUTBACK).toBeUndefined()
  })

  it('puts the old version back when the new one exits before it is ready', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'fail')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'rolledback', 'rollback')
    expect(result().reason).toMatch(/exited with 1 .*before it was ready/)
    await until(() => live('v1').length === 1, 'v1 back')
  })

  it('puts the old version back when the new one fails twice in its probation, not after one failure', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'crash:1')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    await until(() => runs('v2').length >= 2, 'second start of v2')
    expect(launcherState().current).toBe(v2)
    await until(() => kv(path.join(L, 'rollback')).from === v2, 'rollback in probation')
    expect(kv(path.join(L, 'rollback')).reason).toMatch(/failed 2 times in its first/)
    await until(() => live('v1').length === 1 && live('v2').length === 0, 'v1 back')
  })

  it('a planned exit the service said first (an update an older Walnut runs) is no crash in the probation', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'leave:1')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    await until(() => runs('v2').length >= 3, 'v2 left twice and started again')
    await until(() => launcherState().phase === 'committed', 'probation end')
    expect(launcherState()).toMatchObject({ current: v2, good: v2, crashes: '0' })
    expect(read(path.join(L, 'rollback'))).toBe('')
    expect(read(path.join(L, 'launcher.log'))).toMatch(/left on purpose \(update\)/)
  })

  it('any exit in the probation it did not announce counts, a clean one included', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'quit:1')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    request(v2)
    await until(() => kv(path.join(L, 'rollback')).from === v2, 'rollback in probation')
    expect(kv(path.join(L, 'rollback')).reason).toMatch(/failed 2 times .*exited with 0/)
  })

  it('a switch cut off by SIGTERM (the unit restarted right after the update asked) is tried again by the next launcher', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'noready')
    const script = writeLauncher(v1)
    const first = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => live('v2').length === 1 && launcherState().phase === 'trial', 'trial running')
    process.kill(first.pid!, 'SIGTERM')
    await until(() => !alive(first.pid!) && live().length === 0, 'stopped')
    // Back to the old version, the switch left for the next launcher: no put-back, no refusal.
    expect(launcherState()).toMatchObject({ current: v1, phase: 'committed' })
    expect(kv(path.join(L, 'request'))).toMatchObject({ id, exe: v2, prepared: '1' })
    expect(result().id).not.toBe(id)
    fs.writeFileSync(path.join(dir, 'v2.mode'), 'good\n')
    launch(script)
    await until(() => result().id === id, 'the switch answered')
    expect(result().outcome).toBe('committed')
    expect(launcherState().current).toBe(v2)
    expect(read(path.join(L, 'bad'))).toBe('')
  })

  it('a switch cut off by a stop three times is the version\'s failure: put back and refused', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'noready')
    // Only the stops may end these trials: with the 3 s trial a loaded machine (the deep test's
    // parallel shards) let a trial run out between the test seeing it and its stop, so the launcher
    // put v2 back on its own after one or two stops and the next trial never came (flaky 2026-12-01).
    const script = writeLauncher(v1, undefined, undefined, { trial: 120 })
    let launcher = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    for (let i = 1; i <= 3; i++) {
      await until(() => live('v2').length === 1 && launcherState().phase === 'trial', `trial ${i} running`)
      process.kill(launcher.pid!, 'SIGTERM')
      await until(() => !alive(launcher.pid!), `launcher ${i} stopped`)
      if (i < 3) { expect(kv(path.join(L, 'request')).tries).toBe(String(i)); launcher = launch(script) }
    }
    expect(result()).toMatchObject({ id, outcome: 'rolledback' })
    expect(read(path.join(L, 'bad'))).toContain(v2)
    expect(fs.existsSync(path.join(L, 'request'))).toBe(false)
  }, 90_000)

  it('drops a prepared switch asked over an hour ago', async () => {
    const v1 = stub('v1'); const v2 = stub('v2')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2, { at: String(Math.floor(Date.now() / 1000) - 4000) })
    await until(() => result().id === id, 'answered')
    expect(result().outcome).toBe('failed')
    expect(live('v1')).toHaveLength(1)
  })

  it('a wake from sleep or a clock jump kills nothing and moves the probation clock', async () => {
    const clock = clockShim()
    const v1 = stub('v1', 'beat:1'); const v2 = stub('v2', 'beat:1')
    launch(writeLauncher(v1, undefined, clock.path))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    const pid = live('v2')[0]!.pid
    const since = Number(launcherState().since)
    clock.jump(120)
    await sleep(3_000)
    expect(live('v2').map((r) => r.pid)).toEqual([pid])
    expect(read(path.join(L, 'launcher.log'))).toMatch(/the clock moved 1[12]\d s in one tick/)
    expect(read(path.join(L, 'launcher.log'))).not.toMatch(/no heartbeat/)
    // The 120 s asleep are no probation time: still watched, its clock moved by the gap.
    expect(launcherState().phase).toBe('probation')
    expect(Number(launcherState().since)).toBeGreaterThanOrEqual(since + 110)
  })

  // 2026-11-25: the Mac slept after the launcher's top-of-tick check and woke inside the tick; the
  // heartbeat check read "no heartbeat for 187 s" and ended the server. Each read of the clock in a
  // tick is a place the machine can wake: none may judge the service on time it was asleep.
  it.each([1, 2, 3, 4])('a wake that lands on the launcher\'s read %i of the clock in a tick kills nothing', async (n) => {
    const clock = clockShim()
    const v1 = stub('v1', 'beat:1')
    launch(writeLauncher(v1, undefined, clock.path))
    await until(() => live('v1').length === 1, 'first start')
    await sleep((CLOCKS.stall + 1) * 1000) // past the grace a launcher just up gives
    const pid = live('v1')[0]!.pid
    clock.jumpAtRead(n, 120)
    await until(() => !fs.existsSync(path.join(dir, 'jump-arm')), 'the jump')
    await sleep(2_000)
    expect(live('v1').map((r) => r.pid)).toEqual([pid])
    expect(read(path.join(L, 'launcher.log'))).toMatch(/the clock moved 1[12]\d s in one tick/)
    expect(read(path.join(L, 'launcher.log'))).not.toMatch(/no heartbeat/)
  })

  it('a switch still waiting for its update to prepare is not dropped for time the machine slept', async () => {
    const clock = clockShim()
    const v1 = stub('v1', 'beat:1'); const v2 = stub('v2', 'beat:1')
    launch(writeLauncher(v1, undefined, clock.path))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2, { prepared: '0' })
    await sleep(1_000)
    clock.jump(300) // asleep for longer than the 120 s a switch may wait to be prepared
    await until(() => /the clock moved/.test(read(path.join(L, 'launcher.log'))), 'the jump')
    await sleep(1_000)
    expect(read(path.join(L, 'launcher.log'))).not.toMatch(/never got ready/)
    expect(fs.existsSync(path.join(L, 'request'))).toBe(true)
    const body = read(path.join(L, 'request')).replace('prepared=0', 'prepared=1')
    fs.writeFileSync(path.join(L, 'request.tmp'), body); fs.renameSync(path.join(L, 'request.tmp'), path.join(L, 'request'))
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
  })

  it('a trial that beats and says it is busy (a long adoption) gets longer than the trial time', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'noready')
    fs.writeFileSync(path.join(dir, 'v2.busy'), `${Math.floor(Date.now() / 1000) + 100}\n`)
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await sleep((CLOCKS.trial + 2) * 1000)
    expect(launcherState()).toMatchObject({ current: v2, phase: 'trial' })
    fs.writeFileSync(path.join(dir, 'v2.mode'), 'good\n')
    await until(() => result().id === id, 'commit')
    expect(result().outcome).toBe('committed')
  })

  it('a current version that is gone: the launcher runs the good one, else its seed', async () => {
    const v1 = stub('v1'); const v2 = stub('v2')
    const script = writeLauncher(v1)
    const first = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    process.kill(first.pid!, 'SIGKILL')
    for (const r of live('v2')) process.kill(r.pid, 'SIGKILL')
    fs.rmSync(v2)
    await sleep(300)
    launch(script)
    await until(() => live('v1').length === 1, 'v1 again')
    expect(launcherState()).toMatchObject({ current: v1, phase: 'committed' })
    expect(read(path.join(L, 'launcher.log'))).toMatch(/is not there any more: running/)
  })

  it('a put-back asked by the update keeps the reason it gave', async () => {
    const v1 = stub('v1'); const v2 = stub('v2')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    const back = request(v2, { op: 'rollback', reason: 'the new daemon did not answer as walnut-daemon-v2' })
    await until(() => result().id === back, 'rollback answered')
    expect(kv(path.join(L, 'rollback')).reason).toBe('the new daemon did not answer as walnut-daemon-v2')
    await until(() => live('v1').length === 1, 'v1 back')
  })

  it('a put-back ends only the listed work of a kind the version going back does not take over', async () => {
    // 2026-12-27: a version that died in its trial had started nothing, and the put-back stopped three
    // host_exec runs the version going back had started itself and follows.
    work = await listedWork(registryOf(state))
    const v1 = stub('v1'); const v2 = stub('v2')
    fs.writeFileSync(path.join(dir, 'v1.adopts'), adoptsText(['host-exec', 'host-script']))
    fs.writeFileSync(path.join(dir, 'v2.adopts'), adoptsText(['host-exec', 'host-script', 'acp']))
    launch(writeLauncher(v1))
    await until(() => read(path.join(L, 'adopts')).endsWith(`|${v1}\n`), 'what v1 takes over is kept')
    const mine = await work.start('host-exec', 'hx-of-v1')
    // v2 commits, then dies twice in its probation: what it said it takes over is not v1's word.
    fs.writeFileSync(path.join(dir, 'v2.mode'), 'crash:1\n')
    request(v2)
    await until(() => live('v2').length === 1 && read(path.join(L, 'adopts')).includes(`|${v2}\n`), 'v2 ready')
    const newer = await work.start('host-exec', 'hx-of-v2')
    const acp = await work.start('acp', 'worker-of-v2')
    await until(() => fs.existsSync(path.join(L, 'rollback')) && live('v1').length === 1, 'v1 put back')
    await until(() => kv(path.join(L, 'ready')).pid === String(live('v1')[0]?.pid), 'v1 ready again')
    await until(() => !work!.runs(acp), 'the kind v1 does not take over ended')
    // The launcher's last look at the listed work of a start: what v1 takes over is written again, v2 gone from it.
    await until(() => !read(path.join(L, 'adopts')).includes(`|${v2}\n`), 'the launcher saw v1 ready')
    expect(work.runs(mine)).toBe(true)
    expect(work.runs(newer)).toBe(true)
    expect(fs.readdirSync(registryOf(state)).filter((f) => f.endsWith('.run')).sort()).toEqual(['host-exec-hx-of-v1.run', 'host-exec-hx-of-v2.run'])
  }, 60_000)

  it('a put-back to a version that never said what it takes over ends all the listed work', async () => {
    work = await listedWork(registryOf(state))
    const v1 = stub('v1'); const v2 = stub('v2', 'noready')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1 && fs.existsSync(path.join(L, 'ready')), 'v1 ready')
    request(v2)
    await until(() => live('v2').length === 1, 'v2 on trial')
    const run = await work.start('host-exec', 'hx-of-v2')
    await until(() => !work!.runs(run), 'the run ended')
    expect(read(path.join(L, 'launcher.log'))).toMatch(/cannot follow: all of it/)
  }, 60_000)

  it('a version that says nothing of what it takes over (no detached/adopts) gets the registry\'s work ended once it is ready', async () => {
    const reg = path.join(state, 'detached')
    fs.mkdirSync(reg)
    fs.writeFileSync(path.join(reg, 'stop-detached.sh'), `#!/bin/sh\necho "stop $1" >> '${dir}/stops'\n`, { mode: 0o700 })
    const v1 = stub('v1'); const v2 = stub('v2')
    fs.writeFileSync(path.join(dir, 'v1.adopts'), adoptsText(['host-exec']))
    fs.writeFileSync(path.join(reg, 'adopts'), 'stale from an earlier version\n')
    launch(writeLauncher(v1))
    await until(() => live('v1').length === 1 && fs.existsSync(path.join(L, 'ready')), 'v1 ready')
    // v1 wrote its own adopts (the stale one was removed before it started): nothing is ended.
    expect(read(path.join(reg, 'adopts'))).toBe('host-exec\n')
    await sleep(600)
    expect(read(path.join(dir, 'stops'))).toBe('')
    // v2 predates the registry: once ready, the work it cannot follow is ended, once.
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    await until(() => read(path.join(dir, 'stops')) !== '', 'registry work ended')
    expect(read(path.join(dir, 'stops'))).toBe(`stop ${reg}\n`)
    expect(fs.existsSync(path.join(reg, 'adopts'))).toBe(false)
    expect(read(path.join(L, 'launcher.log'))).toMatch(/takes over no detached work/)
  })

  it('a launcher and its trial killed mid-switch (a power loss): the next launcher runs the old version', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'noready')
    const script = writeLauncher(v1)
    const first = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    request(v2)
    await until(() => live('v2').length === 1 && launcherState().phase === 'trial', 'trial running')
    process.kill(first.pid!, 'SIGKILL')
    for (const r of live('v2')) process.kill(r.pid, 'SIGKILL')
    // As systemd (RestartSec=1), launchd or cron would, a moment later.
    await sleep(300)
    launch(script)
    await until(() => live('v1').length === 1, 'v1 again')
    expect(launcherState()).toMatchObject({ current: v1, phase: 'committed' })
    expect(kv(path.join(L, 'rollback')).reason).toMatch(/not confirmed before the launcher or the machine stopped/)
    // Not the version's fault: it is not refused, and a new request for it is a switch again.
    expect(read(path.join(L, 'bad'))).toBe('')
  })

  it('a killed launcher leaves its service running, and the next one watches it on without starting a second', async () => {
    const v1 = stub('v1')
    const script = writeLauncher(v1)
    const first = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    const pid = live('v1')[0]!.pid
    // Killed before it wrote service.pid, it would leave a service no launcher knows (a ps shim slows that write).
    await until(() => recorded(pid), 'service.pid names it')
    process.kill(first.pid!, 'SIGKILL')
    await sleep(1_000)
    expect(alive(pid)).toBe(true)
    launch(script)
    await until(() => read(path.join(L, 'launcher.log')).includes(`watching the service already running (pid ${pid}`), 'adoption')
    await sleep(1_500)
    expect(live('v1').map((r) => r.pid)).toEqual([pid])
    // It still keeps it: killed, it comes back under the new launcher.
    process.kill(pid, 'SIGKILL')
    await until(() => { const l = live('v1'); return l.length === 1 && l[0]!.pid !== pid }, 'restart by the new launcher')
  })

  it('watches its running service on where ps pads its columns (macOS), never starting a second one', async () => {
    // 2026-11-21, the Mac's launchd run: a padded lstart never matched the one written, so the next
    // launcher took its own service for another process and started a second one.
    const shims = path.join(dir, 'shims'); fs.mkdirSync(shims)
    fs.writeFileSync(path.join(shims, 'ps'), '#!/bin/sh\n/bin/ps "$@" | sed "s/^/  /; s/$/    /"\n', { mode: 0o700 })
    const v1 = stub('v1')
    const script = writeLauncher(v1, undefined, `${shims}:/usr/bin:/bin`)
    const first = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    const pid = live('v1')[0]!.pid
    // Killed before it wrote service.pid, it would leave a service no launcher knows (a ps shim slows that write).
    await until(() => recorded(pid), 'service.pid names it')
    process.kill(first.pid!, 'SIGKILL')
    await sleep(500)
    launch(script)
    await until(() => read(path.join(L, 'launcher.log')).includes(`watching the service already running (pid ${pid}`), 'adoption')
    await sleep(1_500)
    expect(live('v1').map((r) => r.pid)).toEqual([pid])
  })

  it('a descendant that inherited L_LOCKED still takes the lock: no second launcher', async () => {
    const v1 = stub('v1')
    const script = writeLauncher(v1)
    const first = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    const second = launch(script, { L_LOCKED: String(first.pid) })
    await until(() => second.exitCode !== null, 'second launcher gone')
    expect(second.exitCode).toBe(0)
    expect(live('v1')).toHaveLength(1)
    // The service never inherits the launcher's lock marker.
    const environ = `/proc/${live('v1')[0]!.pid}/environ`
    if (fs.existsSync(environ)) expect(fs.readFileSync(environ, 'utf8')).not.toMatch(/(^|\0)L_LOCKED=/)
  })

  it('two launchers on one state dir: only one runs the service', async () => {
    const v1 = stub('v1')
    const script = writeLauncher(v1)
    const a = launch(script); const b = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    await sleep(1_500)
    expect(live('v1').length).toBe(1)
    expect([a.exitCode, b.exitCode]).toContain(0)
  })

  it('SIGTERM stops the service, then the launcher; the stop file ends it and leaves the service', async () => {
    const v1 = stub('v1')
    const child = launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'first start')
    const pid = live('v1')[0]!.pid
    process.kill(child.pid!, 'SIGTERM')
    await until(() => child.exitCode !== null && !alive(pid), 'stop')
    const next = launch(writeLauncher(v1))
    await until(() => live('v1').length === 1, 'start again')
    fs.writeFileSync(path.join(state, 'daemon-boot.stop'), 'stop\n')
    await until(() => next.exitCode !== null, 'launcher end')
    expect(live('v1').length).toBe(1)
  })

  it('follows an EXEC an older Walnut wrote into the script, and runs a rewritten launcher in place', async () => {
    const v1 = stub('v1'); const v2 = stub('v2')
    const script = writeLauncher(v1)
    const child = launch(script)
    await until(() => live('v1').length === 1, 'first start')
    // An older update rewrites EXEC only; the launcher notices its script changed and follows it.
    writeLauncher(v2, script)
    await until(() => live('v2').length === 1 && live('v1').length === 0, 'EXEC followed')
    expect(launcherState()).toMatchObject({ current: v2, good: v2, pin: v2, phase: 'committed' })
    expect(alive(child.pid!)).toBe(true)
  }, 30_000)
})
