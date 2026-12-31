/**
 * A trigger check that failed because its machine was asleep, had just woken, or was starved is the
 * machine's, by the record the machine keeps of itself (trigger-check-core.ts checkStrainOf), never by
 * a load number: no strike, no notice, and it runs again in a few minutes (nextRunAfterError).
 *
 * 2026-12-21 04:16:03Z the Mac woke from a low-battery sleep of 835 s; two checks on it were killed at
 * their 30 s limit at 04:16:36 and each woke its task's session to fix a script that was fine. Covered:
 * - the wake window's edges, a run the machine slept through, a dark wake, the latest of two wakes,
 *   a starved span inside and outside the run, a failure with nothing in the record (the script's);
 * - the re-run time, and the host load as the OS reports it;
 * - the sleep ledger read as a whole sleep, not the part inside the window (machine-record.ts);
 * - the daemon's trigger runs (daemon-trigger-runs.ts) over a real /bin/sh check: a failure after a
 *   wake is reported with fault host_woke, the wake and the load, no strike, a re-run 3 minutes out,
 *   and nothing new in the state file; a failure while the host starved the daemon is host_starved with
 *   its span; the same failure with neither counts as before.
 * - a host that can run no command (2026-12-22, a shell theme's warning in the daemon's PATH: every
 *   `#!/usr/bin/env bash` script exited 126 and a trigger was switched off): host_shell, no strike however
 *   long it lasts, a re-run in 3 minutes; on a host that runs commands the same exit code is the script's.
 *
 * MACHINE SAFETY: temp dirs only; the checks are /bin/sh builtins and small scripts of this test's own.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import * as cp from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as triggerCheck from '../../src/providers/trigger-check-core.js'
import * as triggerEnvelope from '../../src/providers/trigger-envelope-core.js'
import * as triggerClock from '../../src/providers/trigger-clock-core.js'
import * as clockSchedule from '../../src/providers/clock-schedule-core.js'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import { createDaemonTriggerStore, type TriggerSocket } from '../../src/providers/daemon-trigger-store.js'
import { createDaemonTriggerRuns } from '../../src/providers/daemon-trigger-runs.js'
import type { HostTriggerJudge } from '../../src/providers/daemon-module-deps.js'
import { ownMachineRecord } from '../../src/providers/machine-record.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../src/lib/sleep-ledger.js'
import { guardedPath } from '../setup/exec-guard.js'

const {
  HOST_WAKE_SETTLE_MS, STRAIN_RECHECK_MARGIN_MS, STRAIN_RECHECK_MS, checkStrainOf, hostLoadOf, nextRunAfterError, strainRecheckMs, triggerStateFileName,
} = triggerCheck
type MachineRecord = triggerCheck.MachineRecord

const WAKE = Date.UTC(2026, 11, 21, 4, 16, 3)
const SLEPT = 835_000
const mac: MachineRecord = { sleeps: [{ start: WAKE - SLEPT, end: WAKE }] }

describe('checkStrainOf: the machine\'s part in a failed run, from its own record', () => {
  it('the incident: a check begun at the wake and killed at 30 s is the wake\'s, with the whole sleep', () => {
    expect(checkStrainOf(WAKE + 3_000, WAKE + 33_000, mac)).toEqual({ kind: 'host_woke', woke: { atMs: WAKE, sleptMs: SLEPT } })
  })

  it('the window: a failure up to HOST_WAKE_SETTLE_MS after the wake is the wake\'s, one after it is the script\'s', () => {
    const end = WAKE + HOST_WAKE_SETTLE_MS
    expect(checkStrainOf(end - 30_000, end, mac)?.kind).toBe('host_woke')
    expect(checkStrainOf(end - 30_000 + 1, end + 1, mac)).toBeNull()
    // 2026-12-21's latest: clouddev's check that read the Mac failed 3 min 5 s after the wake.
    expect(checkStrainOf(WAKE + 185_000 - 116_000, WAKE + 185_000, mac)?.kind).toBe('host_woke')
  })

  it('a run the machine slept through: it began before the lid closed and its kill came at the wake', () => {
    const slept = { sleeps: [{ start: WAKE - 600_000, end: WAKE }] }
    expect(checkStrainOf(WAKE - 610_000, WAKE + 500, slept)).toEqual({ kind: 'host_woke', woke: { atMs: WAKE, sleptMs: 600_000 } })
  })

  it('a dark wake that turned full with no sleep the clocks saw counts, with no sleep length', () => {
    expect(checkStrainOf(WAKE + 1_000, WAKE + 31_000, { sleeps: [], wakes: [WAKE] })).toEqual({ kind: 'host_woke', woke: { atMs: WAKE, sleptMs: 0 } })
  })

  it('of two wakes, the latest is named', () => {
    const twice = { sleeps: [{ start: WAKE - 900_000, end: WAKE - 120_000 }, { start: WAKE - 60_000, end: WAKE }] }
    expect(checkStrainOf(WAKE + 1_000, WAKE + 31_000, twice)).toEqual({ kind: 'host_woke', woke: { atMs: WAKE, sleptMs: 60_000 } })
  })

  it('a starved span inside the run is host_starved; one before or after it is not', () => {
    const starved = (start: number, end: number): MachineRecord => ({ sleeps: [], starved: [{ start, end }] })
    expect(checkStrainOf(WAKE, WAKE + 30_000, starved(WAKE + 4_000, WAKE + 6_000))).toEqual({ kind: 'host_starved', starved: { start: WAKE + 4_000, end: WAKE + 6_000 } })
    expect(checkStrainOf(WAKE, WAKE + 30_000, starved(WAKE - 9_000, WAKE - 1))).toBeNull()
    expect(checkStrainOf(WAKE, WAKE + 30_000, starved(WAKE + 30_001, WAKE + 40_000))).toBeNull()
  })

  it('a wake is named before a starved span (the wake is what starved it)', () => {
    expect(checkStrainOf(WAKE + 3_000, WAKE + 33_000, { ...mac, starved: [{ start: WAKE + 4_000, end: WAKE + 6_000 }] })?.kind).toBe('host_woke')
  })

  it('nothing in the record, or a record from long before: the script\'s', () => {
    expect(checkStrainOf(WAKE, WAKE + 30_000, { sleeps: [] })).toBeNull()
    expect(checkStrainOf(WAKE + 3_600_000, WAKE + 3_630_000, mac)).toBeNull()
    expect(checkStrainOf(Number.NaN, WAKE, mac)).toBeNull()
    expect(checkStrainOf(WAKE + 10, WAKE, mac)).toBeNull()
  })
})

describe('the re-run, and the load a failed run reports', () => {
  it('a run the machine failed runs again once the wake\'s window is over, so the re-run counts; sooner at its own cadence', () => {
    const woke = (atMs: number) => ({ kind: 'host_woke' as const, woke: { atMs, sleptMs: SLEPT } })
    // Failed 33 s after the wake: the re-run comes after the window, not at 3 min 33 s to be excused again.
    expect(nextRunAfterError(WAKE + 33_000, 3_600_000, woke(WAKE))).toBe(WAKE + HOST_WAKE_SETTLE_MS + STRAIN_RECHECK_MARGIN_MS)
    // Failed 4 min 50 s after it: at least STRAIN_RECHECK_MS on.
    expect(nextRunAfterError(WAKE + 290_000, 3_600_000, woke(WAKE))).toBe(WAKE + 290_000 + STRAIN_RECHECK_MS)
    expect(strainRecheckMs(WAKE, { kind: 'host_starved', starved: { start: WAKE - 2_000, end: WAKE - 1_000 } })).toBe(STRAIN_RECHECK_MS)
    expect(nextRunAfterError(WAKE + 33_000, 60_000, woke(WAKE))).toBe(WAKE + 93_000)
    // Any other failure keeps its cadence: a full disk is not over in three minutes.
    expect(nextRunAfterError(WAKE, 3_600_000, null)).toBe(WAKE + 3_600_000)
  })

  it('the load is what the OS reports, or nothing', () => {
    expect(hostLoadOf({ loadavg: () => [486.04, 300, 250.04], cpus: () => new Array(14) })).toEqual({ one: 486, fifteen: 250, cpus: 14 })
    expect(hostLoadOf({ loadavg: () => [0, 0, 0], cpus: () => [1], platform: () => 'win32' })).toBeUndefined()
    expect(hostLoadOf({ loadavg: () => [Number.NaN], cpus: () => [1] })).toBeUndefined()
    expect(hostLoadOf({ loadavg: () => [1], cpus: () => [] })).toBeUndefined()
    expect(hostLoadOf({ loadavg: () => { throw new Error('no') }, cpus: () => [1] })).toBeUndefined()
  })
})

describe('the sleep ledger read around a run (machine-record.ts)', () => {
  afterEach(() => __resetSleepLedgerForTest(null))

  it('a sleep that began before the window is told with its whole length, and the latest wake', () => {
    const c = { wall: WAKE - SLEPT - 60_000, mono: 1_000 }
    __resetSleepLedgerForTest({ now: () => c.wall, monoNow: () => c.mono })
    c.wall += 60_000; c.mono += 60_000
    noteSleepSinceLastLook()
    // The lid closes for 835 s: the wall clock moves, the monotonic one does not.
    c.wall += SLEPT
    noteSleepSinceLastLook()
    c.wall += 33_000; c.mono += 33_000
    const record = ownMachineRecord(WAKE + 3_000 - HOST_WAKE_SETTLE_MS, c.wall)
    expect(record.sleeps).toEqual([{ start: WAKE - SLEPT, end: WAKE }])
    expect(checkStrainOf(WAKE + 3_000, c.wall, record)).toEqual({ kind: 'host_woke', woke: { atMs: WAKE, sleptMs: SLEPT } })
  })
})

// ── The daemon's runs over a real check ──

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-strain-')))
afterAll(() => { if (root.includes('walnut-host-strain-')) fs.rmSync(root, { recursive: true, force: true }) })
const judge = { ...triggerCheck, ...triggerEnvelope, ...triggerClock, ...clockSchedule } as unknown as HostTriggerJudge
const HOME = '/fixture/walnut-home'
let n = 0
let looks = 0

function rig(record: (from: number, to: number) => MachineRecord, opts: { PATH?: () => string; spawn?: typeof cp.spawn } = {}) {
  const env = { get PATH() { return opts.PATH?.() ?? guardedPath([], '/usr/bin:/bin') } }
  const dir = path.join(root, `case-${++n}`)
  fs.mkdirSync(dir)
  const stateDir = path.join(dir, 'state')
  const ws: TriggerSocket = { data: { triggerScope: HOME } }
  const sent: Array<Record<string, any>> = []
  const store = createDaemonTriggerStore<TriggerSocket>({
    judge,
    daemonEnv: { WALNUT_TRIGGER_STATE_DIR: stateDir } as never,
    DAEMON_DIR: dir, HOME_DIR: dir, SERVICE_MODE: false, DAEMON_STATE_DIR: undefined, IS_PROD_DAEMON_DIR: false,
    walnutScope: createWalnutScope({ path, keyOf: (h) => Buffer.from(h).toString('hex').slice(0, 16) }),
    gatewayClientHomes: new WeakMap(), wsClients: new Set([ws]), isServerClient: () => true,
    sendEvent: (_ws, ev, fields) => { sent.push({ ev, ...fields }) },
    logMsg: () => {},
  })
  const runs = createDaemonTriggerRuns({
    judge, daemonEnv: {} as never, triggerStore: store, demoQuiesce: { fenced: false },
    childUse: { spawn: opts.spawn ?? cp.spawn, env: Object.defineProperty({ HOME: dir }, 'PATH', { enumerable: true, get: () => env.PATH }) } as never,
    checkCallers: triggerCheck.createCheckCallers(), GATEWAY_SOCK_PATH: '/fixture/sock', GATEWAY_SHIM_DIR: '/fixture/shim',
    followerTriggers: { deliver: async () => ({ ok: false, reason: 'no session' }) } as never,
    clockHostStart: { start: async () => ({ ok: false }) } as never,
    setInterval: (() => 1) as never, clearInterval: (() => {}) as never,
    machineRecord: record, noteMachineClocks: () => { looks++ }, hostLoad: () => ({ one: 486, fifteen: 300, cpus: 14 }),
    logMsg: () => {},
  })
  const arm = (id: string, run: string, timeoutSeconds = 10) => {
    const now = Date.now()
    const def = { id, name: `Check ${id}`, everyMs: 3_600_000, check: { run, timeoutSeconds } } as triggerCheck.TriggerDef
    const entry = runs.newArmedTrigger(HOME, def, judge.emptyHostState(now), now, 0, { keepSlot: false })
    store.armedTriggers.set(store.triggerKey(HOME, id), entry)
    return entry
  }
  const stateFile = (id: string) => {
    const file = fs.readdirSync(stateDir, { recursive: true }).map(String).find((f) => f.endsWith(triggerStateFileName(id)))
    return file ? fs.readFileSync(path.join(stateDir, file), 'utf8') : ''
  }
  return { runs, arm, sent, stateFile, dir }
}

describe('the daemon\'s runs (daemon-trigger-runs.ts)', () => {
  it('a failure just after this host woke: fault host_woke with the wake and the load, no strike, a re-run in 3 minutes', async () => {
    const r = rig((_from, to) => ({ sleeps: [{ start: to - 40_000 - SLEPT, end: to - 40_000 }] }))
    const entry = r.arm('trg-woke', 'exit 1')
    const before = Date.now()
    expect(await r.runs.runTrigger(entry)).toMatchObject({ outcome: 'error' })
    const ev = r.sent.find((e) => e.ev === 'trigger.checked')
    expect(ev, JSON.stringify(r.sent)).toMatchObject({ outcome: 'error', fault: 'host_woke', consecutiveErrors: 0, load: { one: 486, fifteen: 300, cpus: 14 } })
    expect(ev!.woke.sleptMs).toBe(SLEPT)
    expect(entry.state.consecutiveErrors).toBe(0)
    // Woke 40 s before the run ended: it runs again once the 5 minute window is over.
    expect(entry.nextRunAtMs).toBeGreaterThanOrEqual(before + HOST_WAKE_SETTLE_MS - 40_000 + STRAIN_RECHECK_MARGIN_MS)
    expect(entry.nextRunAtMs).toBeLessThan(before + HOST_WAKE_SETTLE_MS + STRAIN_RECHECK_MARGIN_MS + 60_000)
    // The clocks were looked at before the run began, so a sleep before it is placed where it ended.
    expect(looks).toBeGreaterThan(0)
    // The state file keeps none of the event's own fields (an older daemon's snapshot check reads it).
    const file = r.stateFile('trg-woke')
    expect(file).not.toBe('')
    for (const field of ['"fault"', '"woke"', '"load"']) expect(file).not.toContain(field)
  })

  it('one excuse per run of failures, as the server: the next failure after a wake is a strike, still told with its wake; a good run gives it back', async () => {
    const r = rig((_from, to) => ({ sleeps: [{ start: to - 40_000 - SLEPT, end: to - 40_000 }] }))
    const entry = r.arm('trg-twice', 'exit 1')
    await r.runs.runTrigger(entry)
    expect(entry.state.consecutiveErrors).toBe(0)
    const before = Date.now()
    await r.runs.runTrigger(entry)
    // The latest report (a kept earlier one may go again before it, as a replay).
    const second = r.sent.filter((e) => e.ev === 'trigger.checked' && !e.replay).at(-1)
    expect(second).toMatchObject({ fault: 'host_woke', consecutiveErrors: 1 })
    expect(second!.woke.sleptMs).toBe(SLEPT)
    // Counted: one cadence on, no early re-run.
    expect(entry.nextRunAtMs).toBeGreaterThanOrEqual(before + 3_600_000)
    entry.def = { ...entry.def, check: { ...entry.def.check!, run: 'echo \'{"fire": false}\'' } }
    await r.runs.runTrigger(entry)
    entry.def = { ...entry.def, check: { ...entry.def.check!, run: 'exit 1' } }
    await r.runs.runTrigger(entry)
    expect(r.sent.filter((e) => e.ev === 'trigger.checked' && !e.replay).at(-1)).toMatchObject({ fault: 'host_woke', consecutiveErrors: 0 })
  })

  it('a failure while this host starved the daemon (host-starved.ts): fault host_starved with its span, no strike', async () => {
    let span: { start: number; end: number } | undefined
    // The span holds the whole run: `exit 1` can start and end in one millisecond, and a span placed inside it then lies after it.
    const r = rig((from, to) => { span = { start: from - 2_000, end: to + 1 }; return { sleeps: [], starved: [span] } })
    const entry = r.arm('trg-starved', 'exit 1')
    await r.runs.runTrigger(entry)
    const ev = r.sent.filter((e) => e.ev === 'trigger.checked' && !e.replay).at(-1)
    expect(ev, JSON.stringify(r.sent)).toMatchObject({ outcome: 'error', fault: 'host_starved', consecutiveErrors: 0, starved: span })
    expect(ev!.woke).toBeUndefined()
    expect(entry.state.consecutiveErrors).toBe(0)
    expect(r.stateFile('trg-starved')).not.toContain('"starved"')
  })

  it('the same failure with nothing in the record is the script\'s: a strike, one cadence on, the load still said', async () => {
    const r = rig(() => ({ sleeps: [] }))
    const entry = r.arm('trg-own', 'echo "jq: parse error" >&2; exit 1')
    const before = Date.now()
    await r.runs.runTrigger(entry)
    const ev = r.sent.find((e) => e.ev === 'trigger.checked')
    expect(ev).toMatchObject({ outcome: 'error', consecutiveErrors: 1, load: { one: 486, fifteen: 300, cpus: 14 } })
    expect(ev!.fault).toBeUndefined()
    expect(ev!.woke).toBeUndefined()
    expect(entry.nextRunAtMs).toBeGreaterThanOrEqual(before + 3_600_000)
  })

  it('a good run after a wake is just a good run: the record is read only for a failure', async () => {
    let asked = 0
    const r = rig(() => { asked++; return mac })
    const entry = r.arm('trg-good', 'echo \'{"fire": false}\'')
    await r.runs.runTrigger(entry)
    expect(r.sent.find((e) => e.ev === 'trigger.checked')).toMatchObject({ outcome: 'quiet' })
    expect(asked).toBe(0)
  })
})

describe('a host that can run no command (host_shell)', () => {
  const HEALTHY = () => guardedPath([], '/usr/bin:/bin')
  // What the incident's PATH was: the theme's warning, glued to the first dir. `env` stops there on Linux
  // (ENAMETOOLONG); macOS skips such an entry, so there the PATH names no dir with a program at all.
  const BROKEN = () => (process.platform === 'linux' ? `${'warning '.repeat(45)}/usr/local/bin:/usr/bin:/bin` : '/fixture/no-such-dir')
  /** An executable script with the incident's first line. */
  function script(dir: string, body: string, mode = 0o755): string {
    const file = path.join(dir, `check-${++n}.sh`)
    fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode })
    return file
  }
  // Each run's own report: one no server acked goes out again with the next (replay), its fault not kept.
  const checkedOf = (r: ReturnType<typeof rig>) => r.sent.filter((e) => e.ev === 'trigger.checked' && !e.replay)

  it('every failure there is the machine\'s, past five in a row: no strike, and it runs again in 3 minutes', async () => {
    const r = rig(() => ({ sleeps: [] }), { PATH: BROKEN })
    const entry = r.arm('trg-shell', script(r.dir, 'echo \'{"fire": false}\''))
    for (let i = 0; i < 7; i++) {
      const before = Date.now()
      expect(await r.runs.runTrigger(entry)).toMatchObject({ outcome: 'error' })
      expect(checkedOf(r).at(-1)).toMatchObject({ outcome: 'error', fault: 'host_shell', consecutiveErrors: 0 })
      expect(checkedOf(r).at(-1)!.error).toMatch(/^exit 12[67]/)
      expect(entry.nextRunAtMs).toBeGreaterThanOrEqual(before + STRAIN_RECHECK_MS)
      expect(entry.nextRunAtMs).toBeLessThan(before + STRAIN_RECHECK_MS + 60_000)
    }
    expect(entry.state.consecutiveErrors).toBe(0)
    expect(r.stateFile('trg-shell')).not.toContain('host_shell')
  })

  it('it outranks a wake, whose one excuse would be spent on it', async () => {
    const r = rig((_from, to) => ({ sleeps: [{ start: to - 100_000, end: to - 40_000 }] }), { PATH: BROKEN })
    const entry = r.arm('trg-shell-woke', script(r.dir, 'exit 0'))
    for (let i = 0; i < 2; i++) await r.runs.runTrigger(entry)
    expect(checkedOf(r).map((e) => e.fault)).toEqual(['host_shell', 'host_shell'])
    expect(entry.state.consecutiveErrors).toBe(0)
  })

  it('exit 126 on a host that runs commands is the script\'s (no execute bit): it counts', async () => {
    const r = rig(() => ({ sleeps: [] }), { PATH: HEALTHY })
    const entry = r.arm('trg-noexec', script(r.dir, 'exit 0', 0o644))
    const before = Date.now()
    await r.runs.runTrigger(entry)
    const ev = checkedOf(r)[0]
    expect(ev).toMatchObject({ outcome: 'error', consecutiveErrors: 1 })
    expect(ev.error).toMatch(/^exit 126/)
    expect(ev.fault).toBeUndefined()
    expect(entry.nextRunAtMs).toBeGreaterThanOrEqual(before + 3_600_000)
  })

  it('once the host runs commands again, the next failure is the script\'s', async () => {
    let broken = true
    const r = rig(() => ({ sleeps: [] }), { PATH: () => (broken ? BROKEN() : HEALTHY()) })
    const entry = r.arm('trg-healed', script(r.dir, 'exit 3'))
    await r.runs.runTrigger(entry)
    broken = false
    await r.runs.runTrigger(entry)
    expect(checkedOf(r).map((e) => [e.fault, e.consecutiveErrors])).toEqual([['host_shell', 0], [undefined, 1]])
  })

  it('checks that fail together ask one control, and a good run asks none', async () => {
    const lines: string[] = []
    let failing = 0
    // The control stays open until both checks have ended, so the second failure finds the first's still running.
    const open = path.join(root, `open-${n}`)
    const spawn = ((file: string, args: string[], o: cp.SpawnOptions) => {
      const line = args[1]
      lines.push(line)
      if (line === triggerCheck.HOST_SHELL_CONTROL) return cp.spawn(file, ['-c', `while [ ! -e ${open} ]; do /bin/sleep 0.02; done; ${line}`], o)
      const child = cp.spawn(file, args, o)
      if (line.startsWith('exit 1')) child.on('close', () => { if (++failing === 2) setImmediate(() => fs.writeFileSync(open, '')) })
      return child
    }) as unknown as typeof cp.spawn
    const r = rig(() => ({ sleeps: [] }), { PATH: BROKEN, spawn })
    await r.runs.runTrigger(r.arm('trg-ok', 'echo \'{"fire": false}\''))
    expect(lines).not.toContain(triggerCheck.HOST_SHELL_CONTROL)
    await Promise.all(['trg-a', 'trg-b'].map((id) => r.runs.runTrigger(r.arm(id, 'exit 1'))))
    expect(checkedOf(r).filter((e) => e.outcome === 'error').map((e) => e.fault)).toEqual(['host_shell', 'host_shell'])
    expect(lines.filter((l) => l === triggerCheck.HOST_SHELL_CONTROL)).toHaveLength(1)
  })
})

describe('a host too slow for its checks (host_slow)', () => {
  const checkedOf = (r: ReturnType<typeof rig>, id: string) => r.sent.filter((e) => e.ev === 'trigger.checked' && !e.replay && e.id === id)
  const SLOW = 'exec /bin/sleep 30'

  it('checks of three triggers stopped at their limits together: from the third on none is a strike, however many times', async () => {
    const r = rig(() => ({ sleeps: [] }))
    const entries = ['trg-s1', 'trg-s2', 'trg-s3', 'trg-s4'].map((id) => r.arm(id, SLOW, 1))
    for (const e of entries) await r.runs.runTrigger(e)
    expect(entries.map((e) => e.state.consecutiveErrors)).toEqual([1, 1, 0, 0])
    for (let i = 0; i < 6; i++) await r.runs.runTrigger(entries[0])
    // Not switched off: five strikes in a row do that, and these are the machine's.
    expect(entries[0].state.consecutiveErrors).toBe(1)
    expect(checkedOf(r, 'trg-s1').map((e) => e.fault)).toEqual([undefined, ...Array(6).fill('host_slow')])
    expect(r.stateFile('trg-s1')).not.toContain('host_slow')
  }, 40_000)

  it('one slow script, and one slow source two share, stay the scripts\' own', async () => {
    const r = rig(() => ({ sleeps: [] }))
    const [a, b] = ['trg-p1', 'trg-p2'].map((id) => r.arm(id, SLOW, 1))
    for (const e of [a, a, b, b]) await r.runs.runTrigger(e)
    expect([a.state.consecutiveErrors, b.state.consecutiveErrors]).toEqual([2, 2])
  }, 20_000)

  it('a script error beside them counts, and a check that ran to its end no longer speaks for the others', async () => {
    const r = rig(() => ({ sleeps: [] }))
    const [a, b, c] = ['trg-m1', 'trg-m2', 'trg-m3'].map((id) => r.arm(id, SLOW, 1))
    const bad = r.arm('trg-bad', 'exit 3')
    await r.runs.runTrigger(a)
    await r.runs.runTrigger(b)
    await r.runs.runTrigger(bad)
    expect(bad.state.consecutiveErrors).toBe(1)
    a.def.check!.run = 'echo \'{"fire": false}\''
    await r.runs.runTrigger(a)
    await r.runs.runTrigger(c)
    expect(c.state.consecutiveErrors).toBe(1)
    expect(checkedOf(r, 'trg-m3')[0].fault).toBeUndefined()
  }, 20_000)

  it('checks 15 minutes apart still meet, and a kill whose trigger should long have run again speaks for none', () => {
    const { limitKillOf, othersOutOfTime, LIMIT_KILL_SPEAKS_MS } = triggerCheck
    const at = (ms: number, every: number) => ({ limitKill: limitKillOf(ms, every, 30) })
    const self = at(WAKE, 900_000)
    expect(othersOutOfTime([self, at(WAKE - 899_000, 900_000), at(WAKE - 901_000, 900_000)], self, WAKE)).toBe(2)
    expect(othersOutOfTime([self, at(WAKE - LIMIT_KILL_SPEAKS_MS - 1, 60_000), {}], self, WAKE)).toBe(0)
  })

  /** Two others on the host, both stopped at their limits a moment ago. */
  function company(r: ReturnType<typeof rig>) {
    for (const id of ['trg-c1', 'trg-c2']) r.arm(id, SLOW, 1).limitKill = triggerCheck.limitKillOf(Date.now(), 3_600_000, 1)
  }

  it('it ends: past six hours of them the failures count again, and one run to its end gives the time back', async () => {
    const r = rig(() => ({ sleeps: [] }))
    company(r)
    const entry = r.arm('trg-long', SLOW, 1)
    await r.runs.runTrigger(entry)
    expect(entry.state.consecutiveErrors).toBe(0)
    entry.hostSlowSinceMs = Date.now() - triggerCheck.HOST_SLOW_MAX_MS
    await r.runs.runTrigger(entry)
    expect(entry.state.consecutiveErrors).toBe(1)
    entry.def.check!.run = 'exit 3'
    await r.runs.runTrigger(entry)
    expect([entry.limitKill, entry.hostSlowSinceMs]).toEqual([undefined, undefined])
  }, 20_000)

  it('it runs again no sooner than after errors, and spends no wake\'s excuse', async () => {
    const r = rig((_from, to) => ({ sleeps: [{ start: to - 100_000, end: to - 40_000 }] }))
    company(r)
    const entry = r.arm('trg-often', SLOW, 1)
    entry.def.everyMs = 10_000
    const before = Date.now()
    await r.runs.runTrigger(entry)
    expect(checkedOf(r, 'trg-often')[0]).toMatchObject({ fault: 'host_slow', consecutiveErrors: 0 })
    expect(entry.nextRunAtMs).toBeGreaterThanOrEqual(before + triggerCheck.CHECK_ERROR_BACKOFF_MS)
    expect(entry.strainExcused).toBeFalsy()
  }, 20_000)

  it('a host that runs no command is told as that, and its kill speaks for no other', async () => {
    const r = rig(() => ({ sleeps: [] }), { PATH: () => (process.platform === 'linux' ? `${'warning '.repeat(45)}/usr/bin:/bin` : '/fixture/no-such-dir') })
    company(r)
    const entry = r.arm('trg-noshell', SLOW, 1)
    await r.runs.runTrigger(entry)
    expect(checkedOf(r, 'trg-noshell')[0].fault).toBe('host_shell')
    expect(entry.limitKill).toBeUndefined()
  }, 20_000)
})
