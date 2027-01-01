/**
 * walnut-trigger, the runs: the 5 s clock, a trigger's check run, a clock routine's slot
 * (clock-routine-v1), the replay of unacked fires, and the host's own delivery of a fire no
 * server claimed (into a session here, or a routine's run started here). startTriggers and
 * stopTriggers are the clock's start (Main) and the stop of every run (cleanup).
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts) over the trigger store
 * (daemon-trigger-store.ts). Checks start with the runtime's childUse. The code is the runtime's
 * as it was; deps carry the runtime's own names.
 */
import type { CheckCallers, CheckProcessResult, MachineRecord, PendingFire, TriggerDef, TriggerHostState } from './trigger-check-core.js'
import { firstCheckAtMs, keptSlotMs } from './trigger-kept-slot.js'
import { keepUnsentCheck } from './trigger-unsent-checks.js'
import { otherWalnutDataRefusal } from './own-walnut-first.js'
import { createSignInWatch, signedOutReason, SIGN_IN_PROBE_TIMEOUT_S } from './trigger-sign-in-core.js'
import { unreadableErrorText } from './trigger-unreadable-core.js'
import fsp from 'node:fs/promises'
import os from 'node:os'
import type { ClockHostStart } from './clock-host-start-core.js'
import type { createFollowerTriggerDelivery } from './follower-trigger-delivery-core.js'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import type { LineRefused } from './host-guards-core.js'
import type { RuntimeTimers } from './daemon-runtime-timers.js'
import type { ArmedTrigger, createDaemonTriggerStore } from './daemon-trigger-store.js'
import type { DaemonEnv, DaemonLog, HostTriggerJudge } from './daemon-module-deps.js'

export interface DaemonTriggerRunsDeps {
  /** The trigger logic this area runs on (daemon-module-deps.ts HostTriggerJudge), passed in by the runtime. */
  judge: HostTriggerJudge
  daemonEnv: DaemonEnv
  /** The trigger store (daemon-trigger-store.ts). */
  triggerStore: ReturnType<typeof createDaemonTriggerStore>
  /** A stopping Demo starts no check, delivery or routine run. */
  demoQuiesce: { readonly fenced: boolean }
  /** The runtime's child-process use: a check starts with the runtime's spawn and env. */
  childUse: ChildProcessUse
  /** Why this machine's own guards stop a check, or null (host-guards-core.ts). */
  lineRefused?: LineRefused
  /** A check's `walnut` calls act for its trigger's task (trigger-caller-v1). */
  checkCallers: CheckCallers
  GATEWAY_SOCK_PATH: string
  GATEWAY_SHIM_DIR: string
  /** A service set's daemon (own-walnut-first.ts): every check finds this daemon's `walnut` first. Default false. */
  walnutFirst?: boolean
  /** Writes a fire into a session of this host while its leader is away. */
  followerTriggers: Pick<ReturnType<typeof createFollowerTriggerDelivery>, 'deliver'>
  /** Starts a routine's run on this host (clock-host-start-v1). */
  clockHostStart: Pick<ClockHostStart, 'start'>
  /** The runtime's own interval timers (the clock). */
  setInterval: RuntimeTimers['setInterval']
  clearInterval: RuntimeTimers['clearInterval']
  logMsg: DaemonLog
  /** What this host recorded of its own sleeps and wakes around a run (machine-record.ts), for checkStrainOf. */
  machineRecord: (fromMs: number, toMs: number) => MachineRecord
  /** Look at this host's clocks, so a sleep is placed where it ended (machine-record.ts noteMachineClocks): every tick and run start. */
  noteMachineClocks: () => void
  /** This host's load now (os.loadavg, os.cpus), for a failed run's report. */
  hostLoad: () => { one: number; fifteen: number; cpus: number } | undefined
}

/**
 * How long one tick of the trigger clock may spend starting checks. Each start is a child spawn the
 * event loop waits on (25 to 60 ms each on a busy dev host, 2026-12-03), and every armed trigger is
 * due at once after a restart: 117 of them held the loop 4.6 to 8.1 s in one tick, and every session
 * read of that host waited behind it. The rest stay due and start on the next ticks (5 s apart).
 */
export const TRIGGER_TICK_START_BUDGET_MS = 200

/**
 * How many checks may wait for their start on the spawn pool's thread at once (their spawn call
 * returns at once there, so the time budget above no longer limits them; trigger-check-core.ts
 * startsWaiting). The thread starts one child at a time (35 to 400 ms each on a loaded host,
 * 2026-12-15), so 4 keep it busy across a message's round trip, and a host_exec run's start waits
 * behind at most one of them (its own line on the thread, CHECK_START_LINE). Each start that is
 * over lets the next due check go at once (refill), so a burst drains at the thread's own pace.
 */
export const TRIGGER_CHECK_STARTS_WAITING_MAX = 4

/**
 * Checks in a row whose start never came in time (CheckProcessResult.startOverdue): the spawn pool's
 * thread is alive but does not answer. Told once as a machine fault (warn, with how many and for how
 * long); the pool trips itself on the same count (spawn-pool.ts POOL_OVERDUE_TO_TRIP), so the next
 * checks start on the server's loop, as before the pool.
 */
export const TRIGGER_CHECK_OVERDUE_TO_REPORT = 3

/**
 * How long this machine's guards have for an armed check, which nobody waits for. One that reads a check's
 * scripts took over 8 s of its own on a loaded host and is asked twice (2027-01-01: 15 s was too short).
 */
export const ARMED_GUARDS_MS = 45_000
/** The same for a test and a sign-in's probe: the answer is out before the caller of a test gives up (its limit plus 20 s). */
export const TEST_GUARDS_MS = 15_000

/**
 * Start the due checks of one tick, the longest overdue first, until the tick has spent its budget.
 * A trigger left over stays due (nothing about it changes) and is more overdue on the next tick, so
 * it goes ahead of the ones that just ran: none waits for good.
 */
export function startDueChecks<T extends { running?: boolean; nextRunAtMs: number }>(
  entries: Iterable<T>, now: number, start: (entry: T) => void,
  budgetMs = TRIGGER_TICK_START_BUDGET_MS, clock: () => number = () => performance.now(),
  /** Entries whose start spawns nothing (a clock routine's slot): started every tick, outside the budget. */
  free: (entry: T) => boolean = () => false,
  /** Checks whose start still waits on the spawn pool's thread: none more starts at TRIGGER_CHECK_STARTS_WAITING_MAX. */
  waiting: () => number = () => 0,
): number {
  const began = clock()
  const due = [...entries].filter((e) => !e.running && e.nextRunAtMs <= now).sort((a, b) => a.nextRunAtMs - b.nextRunAtMs)
  let started = 0
  let spawned = 0
  for (const entry of due) {
    if (free(entry)) { start(entry); started++; continue }
    if (waiting() >= TRIGGER_CHECK_STARTS_WAITING_MAX) continue
    if (spawned > 0 && clock() - began >= budgetMs) continue
    spawned++
    start(entry)
    started++
  }
  return started
}

/**
 * What one tick of the trigger clock spent, by step, for the warning a slow tick logs. 2026-12-08 on
 * clouddev one tick held the daemon's loop 10.1 s (02:14:35Z) and its clients' liveness probes went
 * unanswered, but "daemon callback held the loop" named only tickTriggers: this names the step (a
 * check's start, a delivery, a replay, the settle writes) and the trigger whose start took longest.
 */
export interface TickTimes { spawns: number; slowestId?: string; slowestMs: number; persists: number }

export const newTickTimes = (): TickTimes => ({ spawns: 0, slowestMs: 0, persists: 0 })

export function noteStart(t: TickTimes, id: string, ms: number): void {
  t.spawns++
  if (ms > t.slowestMs) { t.slowestMs = ms; t.slowestId = id }
}

/** A tick over this long is logged with its steps. */
export const SLOW_TICK_MS = 1_000

/** The warning's fields when the tick's steps add up to SLOW_TICK_MS or more, else null. Pure. */
export function slowTickReport(t: TickTimes, steps: Record<'start' | 'deliver' | 'replay' | 'settle', number>, thresholdMs = SLOW_TICK_MS): Record<string, unknown> | null {
  const total = steps.start + steps.deliver + steps.replay + steps.settle
  if (total < thresholdMs) return null
  const ms = (v: number) => Math.round(v)
  const slowest = (Object.keys(steps) as Array<keyof typeof steps>).reduce((a, b) => (steps[b] > steps[a] ? b : a))
  return {
    heldMs: ms(total), slowestStep: slowest,
    startMs: ms(steps.start), deliverMs: ms(steps.deliver), replayMs: ms(steps.replay), settleMs: ms(steps.settle),
    spawns: t.spawns, persists: t.persists,
    ...(t.slowestId ? { slowestStartId: t.slowestId, slowestStartMs: ms(t.slowestMs) } : {}),
  }
}

export function createDaemonTriggerRuns(deps: DaemonTriggerRunsDeps) {
  const { daemonEnv, triggerStore, demoQuiesce, childUse, lineRefused, checkCallers, GATEWAY_SOCK_PATH, GATEWAY_SHIM_DIR, walnutFirst = false, followerTriggers, clockHostStart, setInterval, clearInterval, logMsg, machineRecord, noteMachineClocks, hostLoad } = deps
  const { hostBatch, markHostBatch, applyCheckError, applyCheckOutcome, applyClockFire, buildCheckStdin, checkErrorOf, decideCheck, checkIdleOf, unreadableOfRun, fireDueOnHost, markHostDelivered, parseCheckStdout, runCheckProcess, CHECK_ERROR_BACKOFF_MS, HOST_DELIVERY_GRACE_MS, HOST_DELIVERY_RETRY_MS, MAX_CONSECUTIVE_CHECK_ERRORS, PENDING_FIRE_REPLAY_MS, applyMachineFault, checkStrainOf, nextRunAfterError, HOST_SHELL_CONTROL, HOST_SHELL_CONTROL_TIMEOUT_S, hostShellFailure, limitKillOf, othersOutOfTime, LIMIT_KILLS_OTHERS, HOST_SLOW_MAX_MS, checkCallerEnv, buildScheduledMessage, buildTriggerMessage, clockDueMs, clockFireOwed, clockStateOnArm, dropStaleClockFires, createClockSchedule } = deps.judge
  const { TRIGGER_TICK_MS, armedTriggers, hostDeliveriesInFlight, fireBeingSaved, markFireSaving, triggerChecksRunning, triggerKey, heldTrigger, fireHolders, readTriggerState, persistTriggerState, sendTriggerEvent, sendTriggerFire, sendCheck, settleChecks, checksToSendAgain } = triggerStore

  // The clock: startTriggers (Main) sets it, stopTriggers (cleanup) clears it.
  let triggerTickTimer: ReturnType<typeof setInterval> | null = null

  // Check pids not closed yet (runs in flight: triggerChecksRunning): demo.quiesce alone aborts them and waits for 0.
  const demoTriggerChecks = new AbortController()
  const demoTriggerCheckPids = new Set<number>()
  // Set by cleanup(): a run its abort ended writes no state and sends no event (the successor runs it next).
  let triggerChecksEnded = false
  /** A test of a check that names the other Walnut's data on a service set's host: its refusal (own-walnut-first.ts), else null. */
  function otherWalnutDataOf(check: { run: string; cwd?: string }): string | null {
    return walnutFirst ? otherWalnutDataRefusal(check, daemonEnv.HOME) : null
  }

  /**
   * runCheckProcess options every check of this daemon runs with: its fence, the runtime's own
   * spawn and env, and which `walnut` it finds first (this daemon's shim for a template's command,
   * and for every check of a service set's daemon: own-walnut-first.ts).
   */
  function checkRunFence(): { maySpawn: () => boolean; signal: AbortSignal; children: Set<number>; childProcess: ChildProcessUse; templateShimDir: string; walnutFirst: boolean } {
    return { maySpawn: () => !demoQuiesce.fenced, signal: demoTriggerChecks.signal, children: demoTriggerCheckPids, childProcess: childUse, templateShimDir: GATEWAY_SHIM_DIR, walnutFirst }
  }

  /** A check this machine's own guards stop, as a run that never started, or null (host-guards-core.ts). `guardSilent`: one gave no answer, the machine's fault. */
  async function guardStop(check: { run: string; cwd?: string }, home: string, taskId?: string, answerMs = TEST_GUARDS_MS): Promise<CheckProcessResult & { guardSilent?: true } | null> {
    const no = lineRefused ? await lineRefused(check.run, check.cwd || daemonEnv.HOME || os.homedir(), home, taskId, answerMs) : null
    return no === null ? null : { exitCode: null, signal: null, stdout: '', stderrTail: '', timedOut: false, stdoutOverflow: false, durationMs: 0, spawnError: no.why, ...(no.silent ? { guardSilent: true as const } : {}) }
  }

  /**
   * The sign-ins the server named for this host's checks (trigger-sign-in-core.ts): a quiet or failed
   * run of a check that reads through one while it is signed out is reported as could not read.
   */
  const signIns = createSignInWatch({
    probe: runSignInProbe,
    stat: async (p) => { const st = await fsp.stat(p); return st.isFile() ? { mtimeMs: st.mtimeMs, size: st.size } : null },
    read: async (p, max) => {
      const fh = await fsp.open(p, 'r')
      try {
        const buf = Buffer.alloc(max)
        const { bytesRead } = await fh.read(buf, 0, max, 0)
        return buf.subarray(0, bytesRead).toString('utf8')
      } finally { await fh.close() }
    },
    nowMs: () => Date.now(),
    home: daemonEnv.HOME || os.homedir(),
  })
  /** A sign-in's probe: a short check of its own, behind the same fence; a stopping Demo starts none (unknown). */
  async function runSignInProbe(check: string, home: string): Promise<{ exitCode: number | null; timedOut?: boolean }> {
    // A command from the config, so this machine's guards read it too; one they stop says nothing of the sign-in.
    const stopped = demoQuiesce.fenced ? null : await guardStop({ run: check }, home)
    if (stopped) return stopped
    if (demoQuiesce.fenced) return { exitCode: null }
    return await runCheckProcess({ run: check, timeoutSeconds: SIGN_IN_PROBE_TIMEOUT_S }, '{}', { ...checkRunFence() })
  }

  /** The signed-out sign-in a run of this def read through, when the server reads unreadable reports. */
  async function signedOutOf(def: TriggerDef, home: string): Promise<string | undefined> {
    if (def.takesUnreadable !== true || !def.signIns?.length) return undefined
    const s = await signIns.signedOut(def, home).catch(() => undefined)
    return s?.name
  }

  /** The control in flight: the checks that fail together ask one. */
  let shellControl: Promise<string | null> | null = null
  /** Why this host can run no command right now, asked of a control beside a failed check (hostShellFailure), or null. */
  function hostShellBroken(): Promise<string | null> {
    // A stopping Demo starts nothing: no answer, and the run it was asked for is discarded.
    if (demoQuiesce.fenced || triggerChecksEnded) return Promise.resolve(null)
    shellControl ??= (async () => {
      const proc = await runCheckProcess({ run: HOST_SHELL_CONTROL, timeoutSeconds: HOST_SHELL_CONTROL_TIMEOUT_S }, '{}', { ...checkRunFence() })
      // A stop refuses or ends the control: that says nothing about the host.
      return demoQuiesce.fenced || triggerChecksEnded ? null : hostShellFailure(proc)
    })().catch(() => null).finally(() => { shellControl = null })
    return shellControl
  }

  // The armed checks whose start still waits on the spawn pool's thread (startDueChecks' limit), and
  // the next due ones started as soon as one of those starts is over (one refill at a time).
  const checkStarts = { n: 0 }
  // What this tick's checks held the loop for at their own starts (no pool's thread to start them):
  // those come after the guards' answer, outside startDueChecks' own clock, under the same budget.
  let onLoopStartMs = 0
  /** Checks in a row whose start never came (TRIGGER_CHECK_OVERDUE_TO_REPORT), and since when; reset by one that started. */
  let overdueChecks = { n: 0, since: 0 }
  let refillQueued = false
  function refillChecks(): void {
    if (refillQueued) return
    refillQueued = true
    queueMicrotask(() => {
      refillQueued = false
      // An aborted check stays due: started again at once, it would end the same way, for ever.
      if (!triggerTickTimer || triggerChecksEnded || demoTriggerChecks.signal.aborted || demoQuiesce.fenced) return
      if (onLoopStartMs >= TRIGGER_TICK_START_BUDGET_MS) return // the next tick's
      startDue(Date.now(), newTickTimes())
    })
  }

  /** Replay cadence for unacked fires; the env override exists for tests. */
  function triggerReplayMs(): number {
    const raw = Math.floor(Number(daemonEnv.WALNUT_TRIGGER_REPLAY_MS))
    return Number.isFinite(raw) && raw > 0 ? Math.max(1_000, raw) : PENDING_FIRE_REPLAY_MS
  }

  /** How long a fire waits for a server's claim before this host delivers it; tests shorten it. */
  function hostDeliveryGraceMs(): number {
    const raw = Math.floor(Number(daemonEnv.WALNUT_TRIGGER_HOST_GRACE_MS))
    return Number.isFinite(raw) && raw > 0 ? Math.max(500, raw) : HOST_DELIVERY_GRACE_MS
  }

  /**
   * Arm `def` over `state`, its first run `delayMs` out at the soonest. `keepSlot`: the same trigger
   * coming back (a restart of this server, a reboot that lost its set), so a check keeps the slot its
   * last run set (firstCheckAtMs); without it (new, resumed, handed back) it runs after `delayMs`.
   * A clock keeps its own slot either way (armClock). `keepFires`: as armClock's.
   */
  function newArmedTrigger(home: string, def: TriggerDef, state: TriggerHostState, now: number, delayMs: number, opts: { keepSlot: boolean; keepFires?: boolean }): ArmedTrigger {
    const entry: ArmedTrigger = { home, def, state, nextRunAtMs: now + delayMs, running: false, fireSentAt: new Map(), armedAtMs: now }
    if (def.clock) armClock(entry, now, delayMs, opts.keepFires === true)
    else if (def.check && opts.keepSlot) {
      const cadence = triggerCadenceMs(entry)
      entry.nextRunAtMs = firstCheckAtMs(keptSlotMs(state, cadence), cadence, now, delayMs)
    }
    // Armed as it is (a trigger that runs keeps running), but said: its script sits in the other Walnut's data.
    if (def.check && otherWalnutDataOf(def.check)) logMsg('warn', 'trigger check names ~/.open-walnut, another Walnut\'s data on this host', { id: def.id })
    return entry
  }

  // ── Clock routines (clock-routine-v1): the schedule is the fire condition ──
  // A routine whose work runs on this host keeps its clock here (trigger-clock-core.ts):
  // no script runs; a due slot queues a fire with no items, which goes the way a
  // trigger's does (claims, host delivery into the task's session, acks). The server
  // stopped ticking it before it pushed the def, and takes it back only from this
  // daemon's report that it disarmed it (configure's `released`).
  const clockSchedule = createClockSchedule()

  /**
   * Arm a clock def on `entry`: its place under the same handover, else a fresh start
   * at the def's slot, and never at a slot the routine already ran (notBeforeMs).
   * `keepFires`: the fires are a released clock's, which the server still records.
   */
  function armClock(entry: ArmedTrigger, now: number, delayMs: number, keepFires = false): void {
    const spec = entry.def.clock!
    const prev = entry.state.clock
    const clock = clockStateOnArm(spec, prev)
    if (clock !== prev) {
      entry.state.clock = clock
      // A new handover: runs nobody took under an older one are not this clock's.
      if (!keepFires) dropStaleClockFires(entry.state, spec.fromMs)
      void persistTriggerState(entry.home, entry.def.id, entry.state)
      logMsg('info', 'clock routine armed', {
        id: entry.def.id, fromMs: spec.fromMs, nextRunAtMs: clock.nextRunAtMs,
        handover: !prev ? 'first' : prev.fromMs === spec.fromMs ? 'past-last-run' : 'new',
        ...(spec.notBeforeMs !== undefined ? { notBeforeMs: spec.notBeforeMs } : {}),
      })
    }
    entry.nextRunAtMs = clockDueMs(clock, now, Math.max(0, delayMs))
  }

  /**
   * A clock's slot came, or someone asked for a run now (`manual`, which leaves the
   * schedule where it is). While a run nobody took yet is owed, a slot only moves the
   * clock on: the owed one stands for it.
   */
  function runClock(entry: ArmedTrigger, manual: boolean): 'fired' | 'held' {
    const now = Date.now()
    const spec = entry.def.clock!
    const clock = entry.state.clock ?? clockStateOnArm(spec, undefined)
    const slotMs = manual ? now : (clock.nextRunAtMs ?? now)
    if (!manual) {
      const next = clockSchedule.afterRun(spec.schedule, Math.max(now, slotMs))
      entry.state.clock = { fromMs: clock.fromMs, ...(next !== undefined ? { nextRunAtMs: next } : {}) }
      entry.nextRunAtMs = next ?? Number.POSITIVE_INFINITY
    }
    const owed = !manual && clockFireOwed(entry.state.pendingFires)
    // Arbitrated (a server claims it, else the host takes it) when the host can deliver
    // the run itself: into a session here, or by starting the routine's session here.
    const fire = owed ? null : applyClockFire(entry.state, now, slotMs, !!entry.def.deliver || !!entry.def.start, clock.fromMs)
    const saved = persistTriggerState(entry.home, entry.def.id, entry.state)
    logMsg('info', 'clock routine run', {
      id: entry.def.id, outcome: fire ? 'fired' : 'held', slotMs, manual,
      ...(fire ? { seq: fire.seq } : {}), nextRunAtMs: entry.state.clock?.nextRunAtMs ?? null,
    })
    if (fire) {
      const home = entry.home
      markFireSaving(home, entry.def.id, fire.seq, true)
      void saved.then(() => sendFireOnceSaved(entry, fire, home))
    }
    return fire ? 'fired' : 'held'
  }

  /**
   * A new fire goes on the wire only once the state that holds it is on disk (written off the
   * thread, daemon-trigger-store.ts): a restart before that write would number its next fire with
   * the same (epoch, seq), which the server takes as a replay of this one. Until then no replay sends
   * it (fireBeingSaved). Sent from whatever holds the trigger then (a configure may have re-armed it
   * from that state); a trigger nobody holds any more leaves it in its file, as a run a disarm
   * discards. A stop meanwhile (a Demo's, or the daemon's own) sends nothing: the fire is kept, and
   * the next daemon replays it.
   */
  function sendFireOnceSaved(entry: ArmedTrigger, fire: PendingFire, markedHome: string): void {
    // Unmarked under the key it was marked with (a takeover moves the mark with the entry: rekeyFiresBeingSaved).
    markFireSaving(markedHome, entry.def.id, fire.seq, false)
    markFireSaving(entry.home, entry.def.id, fire.seq, false)
    if (demoQuiesce.fenced || triggerChecksEnded) return
    const holder = heldTrigger(entry.home, entry.def.id)
    if (!holder || holder.state.epoch !== entry.state.epoch) return
    const held = holder.state.pendingFires.find((f) => f.seq === fire.seq)
    if (held) sendTriggerFire(holder, held, false)
  }

  /** Errors keep the trigger armed (the server disables it) but slow it down. */
  function triggerCadenceMs(entry: ArmedTrigger): number {
    if (entry.state.consecutiveErrors >= MAX_CONSECUTIVE_CHECK_ERRORS) {
      return Math.max(entry.def.everyMs, CHECK_ERROR_BACKOFF_MS)
    }
    return entry.def.everyMs
  }

  /**
   * Report the latest check (entry.state.lastCheck, kept by the caller before it persisted) to the
   * servers of its trigger's Walnut. A report stays kept until a server is known to have read it
   * (trigger-unsent-checks.ts: a socket it went on answered a later ping); the kept ones on no open
   * socket go first, oldest first, so the record, which takes only what is newer than it holds, keeps each.
   */
  function reportCheck(entry: ArmedTrigger, fields: Record<string, unknown>): void {
    const latest = entry.state.lastCheck
    if (!latest) return
    const now = Date.now()
    settleChecks(entry)
    for (const c of checksToSendAgain(entry, latest.atMs)) if (!sendCheck(entry, { ...c, replay: true }, now).length) break
    sendCheck(entry, { ...fields, atMs: latest.atMs }, now)
  }

  async function runTrigger(entry: ArmedTrigger): Promise<{ outcome: 'fired' | 'quiet' | 'error'; reason?: string; error?: string }> {
    if (demoQuiesce.fenced) return { outcome: 'quiet', reason: 'demo_stopping' }
    if (entry.def.clock) return runClock(entry, false) === 'fired' ? { outcome: 'fired' } : { outcome: 'quiet' }
    if (!entry.def.check) return { outcome: 'error', error: 'trigger has no check' }
    entry.running = true
    triggerChecksRunning.add(entry)
    // A sleep before this run is placed where it ended, not at this run's end (machine-record.ts).
    noteMachineClocks()
    let startedAt = Date.now()
    // While this machine's guards read the check it counts as a start still waiting (checkStarts), the
    // tick's limit on them (startDueChecks); its own start counts there again until it is over.
    // A configure that lands mid-run may have disarmed this trigger. The run is
    // discarded then: the server no longer knows this id, so the fire would name a
    // stranger, and the persisted state would be a stale write racing whatever a
    // re-arm has already read from that file.
    // The one check this run is about: a push can swap the def while the guards read it, and what they read is what runs.
    const check = entry.def.check
    const stillArmed = () => armedTriggers.get(triggerKey(entry.home, entry.def.id)) === entry
    try {
      checkStarts.n++
      const stopped = await guardStop(check, entry.home, entry.def.deliver?.taskId, ARMED_GUARDS_MS).finally(() => { checkStarts.n-- })
      // Its place is free: the next due check is asked about now, not a tick later.
      refillChecks()
      if (demoQuiesce.fenced || triggerChecksEnded || demoTriggerChecks.signal.aborted) return { outcome: 'quiet', reason: 'demo_stopping' }
      if (!stillArmed()) return { outcome: 'quiet' }
      if (!stopped) startedAt = Date.now()
      // Its `walnut` calls act for this trigger's task (trigger-caller-v1), only while it runs.
      const caller = checkCallers.mint({ kind: 'armed', id: entry.def.id, ...(entry.home ? { home: entry.home } : {}) })
      const starting = performance.now()
      const waitingBefore = checkStarts.n
      const running = stopped ?? runCheckProcess(check, buildCheckStdin(entry.state, startedAt), {
        env: { WALNUT_TRIGGER_ID: entry.def.id, WALNUT_TRIGGER_NAME: entry.def.name, ...checkCallerEnv(caller.sid, GATEWAY_SOCK_PATH) },
        ...checkRunFence(), startsWaiting: checkStarts, onStarted: refillChecks,
      })
      if (checkStarts.n === waitingBefore && !stopped) onLoopStartMs += performance.now() - starting
      const proc = await Promise.resolve(running).finally(() => caller.release())
      // It never ran, or the process manager ended it (the pool's thread): no strike, nothing changes,
      // and it stays due for the next tick.
      if (proc.notRun) {
        logMsg('info', 'trigger run not started: it runs again', { id: entry.def.id, error: proc.spawnError })
        if (proc.startOverdue) {
          const at = Date.now()
          if (overdueChecks.n === 0) overdueChecks.since = at
          if (++overdueChecks.n === TRIGGER_CHECK_OVERDUE_TO_REPORT) {
            logMsg('warn', 'trigger checks not started: the spawn pool\'s thread does not answer (a machine fault, no strike); checks start on the server\'s loop for a while', {
              id: entry.def.id, checks: overdueChecks.n, forMs: at - overdueChecks.since, startWaitMs: proc.durationMs,
            })
          }
        }
        return { outcome: 'quiet', reason: 'not_started' }
      }
      overdueChecks = { n: 0, since: 0 }
      const parsed = parseCheckStdout(proc.stdout)
      const error = checkErrorOf(proc, parsed)
      // A failure the machine caused is no strike against the script: one of the run's calls said so, or
      // this host slept through the run or had just woken (its own record, checkStrainOf, below).
      const callFault = error ? caller.fault() : undefined
      const endedAt = Date.now()
      // Can this host run any command at all? Asked first: on a broken one a sign-in's probe fails too, and
      // its answer outranks the one excuse a sleep gives.
      const guardSilent = stopped?.guardSilent === true
      const shellBroken = error && !callFault && !stopped ? await hostShellBroken() : null
      // A run that did not fire, of a check that reads through a sign-in the host says is out
      // (trigger-sign-in-core.ts): it could not read, whatever it printed. Asked before `now` is read,
      // as the probe may take a while; a script error with no sign-in out stays a script error.
      const ranQuiet = !error && parsed.ok && !parsed.output.fire && !unreadableOfRun(entry.def, parsed.output)
      const signedOut = (error && !callFault && !shellBroken && !stopped) || ranQuiet ? await signedOutOf(entry.def, entry.home) : undefined
      const now = Date.now()
      // A signed-out sign-in is told as could not read (below), never as the machine's.
      const strain = error && !callFault && !signedOut && !shellBroken && !stopped ? checkStrainOf(startedAt, endedAt, machineRecord(startedAt, endedAt)) : null
      // Stopped at its limit for no cause known above: this host's, when others were too (othersOutOfTime).
      const outOfTime = proc.timedOut && !callFault && !signedOut && !shellBroken
      if (outOfTime) entry.limitKill = limitKillOf(endedAt, triggerCadenceMs(entry), entry.def.check?.timeoutSeconds ?? 0)
      // It got to its end, whatever it said (a signal is no end): the host had time for it.
      else if (proc.exitCode !== null) entry.limitKill = entry.hostSlowSinceMs = undefined
      const others = outOfTime ? othersOutOfTime(armedTriggers.values(), entry, endedAt) : 0
      if (others >= LIMIT_KILLS_OTHERS) entry.hostSlowSinceMs ??= endedAt
      const hostSlow = others >= LIMIT_KILLS_OTHERS && endedAt - entry.hostSlowSinceMs! < HOST_SLOW_MAX_MS
      const fault = callFault ?? (guardSilent ? 'host_guard' as const : shellBroken ? 'host_shell' as const : hostSlow ? 'host_slow' as const : strain?.kind)
      // A stopping Demo writes no state and sends no event for a run its stop ended.
      if (demoQuiesce.fenced || triggerChecksEnded) {
        logMsg('info', triggerChecksEnded ? 'trigger run discarded: the daemon is stopping' : 'trigger run discarded: Demo is stopping', { id: entry.def.id })
        return { outcome: 'quiet', reason: 'demo_stopping' }
      }
      if (!stillArmed()) {
        logMsg('info', 'trigger run discarded: disarmed mid-run', { id: entry.def.id })
        return { outcome: error ? 'error' : 'quiet', ...(error ? { error } : {}) }
      }
      if (error && signedOut) {
        // Not the script's strike: the sign-in it reads through is out. Counted by no one, as a machine
        // fault is: the count of the script's own failures before it stands.
        const blind = unreadableErrorText(signedOutReason(signedOut, error.slice(0, 200)))
        applyMachineFault(entry.state, now)
        entry.nextRunAtMs = now + triggerCadenceMs(entry)
        entry.state.lastCheck = {
          type: 'trigger.checked', id: entry.def.id, atMs: now, outcome: 'error', error: blind, durationMs: proc.durationMs,
          nextRunAtMs: entry.nextRunAtMs, consecutiveErrors: entry.state.consecutiveErrors,
        }
        keepUnsentCheck(entry.state, entry.state.lastCheck)
        settleChecks(entry)
        const saved = persistTriggerState(entry.home, entry.def.id, entry.state)
        logMsg('warn', 'trigger run', { id: entry.def.id, outcome: 'unreadable', error: blind, durationMs: proc.durationMs, nextRunAtMs: entry.nextRunAtMs })
        await saved
        if (!demoQuiesce.fenced && !triggerChecksEnded) reportCheck(entry, { ...entry.state.lastCheck, unreadable: true as const })
        return { outcome: 'error', error: blind }
      }
      if (error) {
        // One excuse for a sleep or a wake per run of failures, as on the server: the next one is a strike
        // here too (the backoff after five), still reported with its wake for the notice.
        const excused = strain !== null && !entry.strainExcused && !hostSlow
        // The state holds the time the check is reported at: a restart finds this next run only by that match (keptSlotMs).
        if (callFault || guardSilent || shellBroken || hostSlow || excused) applyMachineFault(entry.state, endedAt)
        else applyCheckError(entry.state, endedAt)
        if (excused) entry.strainExcused = true
        // A run the machine failed by sleeping runs again once the wake's window is over (strainRecheckMs).
        // Counted from the run's end, the time the check is reported at: the probes above are no part of its interval.
        entry.nextRunAtMs = nextRunAfterError(endedAt, hostSlow ? Math.max(triggerCadenceMs(entry), CHECK_ERROR_BACKOFF_MS) : triggerCadenceMs(entry), excused ? strain : null, shellBroken !== null)
        entry.state.lastCheck = {
          type: 'trigger.checked', id: entry.def.id, atMs: endedAt, outcome: 'error', error, durationMs: proc.durationMs,
          nextRunAtMs: entry.nextRunAtMs, consecutiveErrors: entry.state.consecutiveErrors,
        }
        // Kept until a server is known to have read it (reportCheck), written with the run.
        keepUnsentCheck(entry.state, entry.state.lastCheck)
        settleChecks(entry)
        const saved = persistTriggerState(entry.home, entry.def.id, entry.state)
        logMsg('warn', 'trigger run', {
          id: entry.def.id, outcome: 'error', error, durationMs: proc.durationMs,
          consecutiveErrors: entry.state.consecutiveErrors, nextRunAtMs: entry.nextRunAtMs,
          ...(fault ? { fault } : {}), ...(strain?.kind === 'host_woke' ? { wokeAtMs: strain.woke.atMs, sleptMs: strain.woke.sleptMs } : {}),
          ...(strain?.kind === 'host_starved' ? { starvedFrom: strain.starved.start, starvedTo: strain.starved.end } : {}),
          ...(hostSlow ? { othersOutOfTime: others } : {}),
          ...(shellBroken ? { control: HOST_SHELL_CONTROL, controlError: shellBroken } : {}),
        })
        // `fault`, `woke`, `starved` and `load` ride the event only, never the state file (TriggerCheckedEvent.fault).
        const load = hostLoad()
        const report = {
          ...entry.state.lastCheck, ...(fault ? { fault } : {}),
          ...(strain?.kind === 'host_woke' ? { woke: strain.woke } : {}), ...(strain?.kind === 'host_starved' ? { starved: strain.starved } : {}),
          ...(load ? { load } : {}),
          ...(caller.serverCallFailed() ? { serverCallFailed: true as const } : {}),
        }
        // Reported once its state is on disk, as a fire is (the entry stays `running` meanwhile).
        await saved
        if (!demoQuiesce.fenced && !triggerChecksEnded) reportCheck(entry, report)
        return { outcome: 'error', error }
      }
      // checkErrorOf already reported every failed parse above; this is the narrow.
      if (!parsed.ok) return { outcome: 'error', error: parsed.error }
      const output = parsed.output
      entry.strainExcused = false
      const decision = decideCheck(entry.def, output, entry.state, now)
      const fire = applyCheckOutcome(entry.state, output, decision, now, proc.durationMs, {
        itemsTruncated: parsed.itemsTruncated,
        arbitrated: !!entry.def.deliver,
      })
      entry.nextRunAtMs = now + triggerCadenceMs(entry)
      // It ran and said it could not read (trigger-unreadable-core.ts): an error no one counts. Its cursor
      // is kept as on any quiet run (applyCheckOutcome above); only a server that reads it hears it so.
      const unreadable = fire ? undefined
        : unreadableOfRun(entry.def, output) ?? (signedOut ? unreadableErrorText(signedOutReason(signedOut)) : undefined)
      if (!fire) entry.state.lastCheck = unreadable
        ? {
          type: 'trigger.checked', id: entry.def.id, atMs: now, outcome: 'error', error: unreadable,
          durationMs: proc.durationMs, nextRunAtMs: entry.nextRunAtMs, consecutiveErrors: entry.state.consecutiveErrors,
          ...(output.warnings?.length ? { warnings: output.warnings } : {}),
        }
        : {
          type: 'trigger.checked', id: entry.def.id, atMs: now, outcome: 'quiet',
          ...(decision.kind === 'quiet' ? { reason: decision.reason } : {}),
          durationMs: proc.durationMs, nextRunAtMs: entry.nextRunAtMs, consecutiveErrors: entry.state.consecutiveErrors,
          ...(output.warnings?.length ? { warnings: output.warnings } : {}),
        }
      // Kept until a server is known to have read it (reportCheck), written with the run.
      if (!fire && entry.state.lastCheck) keepUnsentCheck(entry.state, entry.state.lastCheck)
      settleChecks(entry)
      const saved = persistTriggerState(entry.home, entry.def.id, entry.state)
      const markedHome = entry.home
      if (fire) markFireSaving(markedHome, entry.def.id, fire.seq, true)
      logMsg(unreadable ? 'warn' : 'info', 'trigger run', {
        id: entry.def.id, outcome: fire ? 'fired' : unreadable ? 'unreadable' : 'quiet',
        ...(fire ? { seq: fire.seq, items: fire.items.length } : unreadable ? { error: unreadable } : { reason: decision.kind === 'quiet' ? decision.reason : undefined }),
        ...(output.warnings?.length ? { warnings: output.warnings } : {}),
        durationMs: proc.durationMs, nextRunAtMs: entry.nextRunAtMs,
      })
      // `idle` and `due` ride the event only, never the state file (trigger-check-core.ts TriggerCheckedEvent.idle).
      const report = fire ? null : unreadable
        ? { ...entry.state.lastCheck!, unreadable: true as const }
        : { ...entry.state.lastCheck!, ...(checkIdleOf(output, decision, entry.state) ? { idle: true } : {}), ...(output.due ? { due: output.due } : {}) }
      // The fire or the report goes once its state is on disk (the entry stays `running` meanwhile).
      await saved
      if (fire) {
        sendFireOnceSaved(entry, fire, markedHome)
        return { outcome: 'fired' }
      }
      const reason = decision.kind === 'quiet' ? decision.reason : undefined
      if (!demoQuiesce.fenced && !triggerChecksEnded) reportCheck(entry, report!)
      if (unreadable) return { outcome: 'error', error: unreadable }
      return { outcome: 'quiet', ...(reason ? { reason } : {}) }
    } finally {
      entry.running = false
      triggerChecksRunning.delete(entry)
    }
  }

  /**
   * Re-send fires the server never acked. The configure replay only covers a
   * reconnect; this covers the server that stayed connected but lost the event
   * (a restart mid-frame, a dropped job write), which otherwise waited for the
   * next configure that may never come. A Walnut's first undelivered send ends
   * its replay this tick: with no client of it there is nowhere to replay to. The
   * other Walnuts' fires go on.
   */
  function replayPendingFires(now: number): void {
    const interval = triggerReplayMs()
    const unreached = new Set<string>()
    for (const entry of fireHolders()) {
      if (unreached.has(entry.home)) continue
      // Marks for acked (or trimmed) fires would otherwise pile up for the
      // daemon's life; pendingFires is the authority on what is still owed.
      if (entry.fireSentAt.size > entry.state.pendingFires.length) {
        const live = new Set(entry.state.pendingFires.map((f) => f.seq))
        for (const seq of [...entry.fireSentAt.keys()]) if (!live.has(seq)) entry.fireSentAt.delete(seq)
      }
      for (const fire of entry.state.pendingFires) {
        // A new fire whose state is still being written goes once it is on disk (sendFireOnceSaved).
        if (fireBeingSaved(entry.home, entry.def.id, fire.seq)) continue
        const sentAt = entry.fireSentAt.get(fire.seq)
        if (sentAt !== undefined && now - sentAt < interval) continue
        if (!sendTriggerFire(entry, fire, true)) { unreached.add(entry.home); break }
      }
    }
  }

  /**
   * Deliver, on this host, the fires no server claimed in time (trigger-claim-v1).
   * The fires of one trigger that are due go as ONE envelope, the same one the
   * server builds for a backlog, into the target task's live session (the offline
   * host's copy says which). No live session, a complete task, or a failed write:
   * the fire stays for the server and is tried here again after a minute.
   */
  function deliverUnclaimedFires(now: number): void {
    if (demoQuiesce.fenced) return
    const grace = hostDeliveryGraceMs()
    for (const entry of fireHolders()) {
      const spec = entry.def.deliver
      const id = entry.def.id
      const home = entry.home
      const key = triggerKey(home, id)
      if ((!spec && !entry.def.start) || hostDeliveriesInFlight.has(key)) continue
      // A fire whose state is still being written is not let out here either (sendFireOnceSaved).
      const due = entry.state.pendingFires.filter((f) => !fireBeingSaved(home, id, f.seq) && fireDueOnHost(f, now, entry.armedAtMs, grace, HOST_DELIVERY_RETRY_MS))
      if (due.length === 0) continue
      if (!spec) { startUnclaimedRun(entry, due[0], now); continue }
      const epoch = entry.state.epoch
      // The same batch goes by the same id on every try, saved before the write (trigger-check-core.ts
      // hostBatch): a delivery a restart cut before its mark is written again under that id, and the
      // session's line record keeps one.
      const batch = hostBatch(due, id, epoch)
      const { seqs, messageId } = batch
      markHostBatch(entry.state, seqs, messageId)
      const saved = persistTriggerState(home, id, entry.state)
      const text = entry.def.clock
        ? buildScheduledMessage(entry.def.name, spec.prompt, {
          dueAtMs: Math.min(...batch.fires.map((f) => f.clock?.slotMs ?? f.atMs)), slotMs: Math.max(...batch.fires.map((f) => f.clock?.slotMs ?? f.atMs)), deliveredAtMs: now,
          ...(entry.def.clock.schedule.kind === 'cron' && entry.def.clock.schedule.tz ? { tz: entry.def.clock.schedule.tz } : {}),
        })
        : buildTriggerMessage({ name: entry.def.name }, batch.fires, spec.prompt, { deliveredAtMs: now })
      hostDeliveriesInFlight.set(key, new Set(seqs))
      // The batch id is on disk before the write (a restart then writes the same batch again); a save
      // that failed is logged and the delivery goes on, as it always did. A stop meanwhile leaves it to
      // the next daemon. The host's own Walnut server picks the session while its leader is away; else
      // this daemon's copy does.
      void saved.then(() => {
        if (demoQuiesce.fenced || triggerChecksEnded) return null
        // A configure during the save may have disarmed it, or handed its clock back: not delivered here then.
        // Its target or prompt changed meanwhile: the next tick builds it again from the new def.
        const holder = heldTrigger(home, id)
        const target = holder?.def.deliver
        if (!holder || holder.state.epoch !== epoch || !target || target.home !== spec.home || target.taskId !== spec.taskId || target.prompt !== spec.prompt) return null
        return followerTriggers.deliver({ home: spec.home, triggerId: id, taskId: spec.taskId, text, messageId })
      }).then(async (r) => {
        if (!r) return
        // Recorded on whatever holds this trigger's state NOW: a configure may have
        // re-armed it, released it into the draining set, or disarmed it.
        const current = heldTrigger(home, id)
        const state = current ? current.state : readTriggerState(home, id, Date.now())
        if (state.epoch !== epoch) {
          logMsg('warn', 'trigger host delivery outcome dropped: state file started over', { id, seqs, delivered: r.ok })
          return
        }
        if (r.ok) {
          markHostDelivered(state, { atMs: now, sessionId: r.sid, messageId, seqs, ...(r.resumed ? { resumed: true as const } : {}) })
          logMsg('info', 'trigger delivered on host', { id, seqs, sessionId: r.sid, messageId, taskId: spec.taskId, resumed: r.resumed === true })
        } else {
          for (const fire of state.pendingFires) if (seqs.includes(fire.seq)) fire.hostTriedAt = now
          logMsg('info', 'trigger host delivery skipped', { id, seqs, taskId: spec.taskId, reason: r.reason })
        }
        await persistTriggerState(home, id, state)
        // A server that is connected but slow records it now instead of a minute later.
        if (r.ok && current && heldTrigger(home, id) === current) {
          for (const fire of current.state.pendingFires) if (seqs.includes(fire.seq)) sendTriggerFire(current, fire, true)
        }
      }).catch((err) => {
        logMsg('error', 'trigger host delivery threw', { id, seqs, error: (err as Error).message })
      }).finally(() => {
        hostDeliveriesInFlight.delete(key)
      })
    }
  }

  /**
   * Start, on this host, the run of a claude-code routine no server claimed in time
   * (clock-host-start-v1, clock-host-start-core.ts): one fire at a time per routine, its
   * outcome recorded on whatever holds the trigger's state when the start ends, as a host
   * delivery is. A start that could not be made leaves the fire for the server and is
   * tried again after a minute; one held back because a server answers is not held back.
   */
  function startUnclaimedRun(entry: ArmedTrigger, fire: PendingFire, now: number): void {
    const id = entry.def.id
    const home = entry.home
    const key = triggerKey(home, id)
    const def = entry.def
    const start = def.start
    if (!start || demoQuiesce.fenced) return
    const epoch = entry.state.epoch
    const seqs = [fire.seq]
    hostDeliveriesInFlight.set(key, new Set(seqs))
    const tz = def.clock?.schedule.kind === 'cron' ? def.clock.schedule.tz : undefined
    void clockHostStart.start({ id, name: def.name, start, ...(tz ? { tz } : {}) }, fire).then(async (r) => {
      const current = heldTrigger(home, id)
      const state = current ? current.state : readTriggerState(home, id, Date.now())
      if (state.epoch !== epoch) {
        logMsg('warn', 'routine run outcome dropped: state file started over', { id, seqs, started: r.ok })
        return
      }
      if (r.ok) {
        markHostDelivered(state, { atMs: Date.now(), sessionId: r.sid, messageId: r.messageId, seqs, started: true, taskId: r.taskId })
      } else if (!r.wait) {
        for (const f of state.pendingFires) if (seqs.includes(f.seq)) f.hostTriedAt = now
      } else {
        return
      }
      await persistTriggerState(home, id, state)
      // A server that is connected but slow records it now instead of a minute later.
      if (r.ok && current && heldTrigger(home, id) === current) {
        for (const f of current.state.pendingFires) if (seqs.includes(f.seq)) sendTriggerFire(current, f, true)
      }
    }).catch((err) => {
      logMsg('error', 'routine run start threw', { id, seqs, error: (err as Error).message })
    }).finally(() => {
      hostDeliveriesInFlight.delete(key)
    })
  }

  /** Starts the due checks the tick's budget and the starts still waiting allow (startDueChecks). */
  function startDue(now: number, tick: TickTimes): void {
    startDueChecks(armedTriggers.values(), now, (entry) => {
      const s = performance.now()
      void runTrigger(entry).catch((err) => {
        logMsg('error', 'trigger run threw', { id: entry.def.id, error: (err as Error).message })
      })
      noteStart(tick, entry.def.id, performance.now() - s)
    }, TRIGGER_TICK_START_BUDGET_MS, undefined, (entry) => !!entry.def.clock, () => checkStarts.n)
  }

  /** Overlap is SKIPPED, never queued: a slow check must not build a backlog. */
  function tickTriggers(): void {
    // A stopping Demo starts no check, delivery or routine run, and replays nothing.
    if (demoQuiesce.fenced) return
    // Every 5 s: a sleep is placed within a tick of when it ended (machine-record.ts), whatever runs next.
    noteMachineClocks()
    const now = Date.now()
    const tick = newTickTimes()
    const t0 = performance.now()
    onLoopStartMs = 0
    startDue(now, tick)
    const t1 = performance.now()
    deliverUnclaimedFires(now)
    const t2 = performance.now()
    replayPendingFires(now)
    const t3 = performance.now()
    // The kept check reports a server has read since go from the trigger's file (one small write a
    // report, when its read is proven; a report the file still held after a restart is sent once more,
    // which the server takes as nothing).
    // Written off the thread (daemon-trigger-store.ts): the tick only queues them.
    for (const entry of armedTriggers.values()) if (settleChecks(entry)) { void persistTriggerState(entry.home, entry.def.id, entry.state); tick.persists++ }
    const slow = slowTickReport(tick, { start: t1 - t0, deliver: t2 - t1, replay: t3 - t2, settle: performance.now() - t3 })
    if (slow) logMsg('warn', 'trigger tick slow', slow)
  }

  /** walnut-trigger clock (Main): a tick that starts a check while the daemon exits would outlive it, so stopTriggers ends it. */
  function startTriggers(): void {
    triggerTickTimer = setInterval(tickTriggers, TRIGGER_TICK_MS)
  }

  /** cleanup(): the clock, then the check runs still going. */
  function stopTriggers(): void {
    // Stop the trigger clock first: no new check may start while we are dying.
    if (triggerTickTimer) {
      try { clearInterval(triggerTickTimer) } catch {}
      triggerTickTimer = null
    }
    // Then end the check runs still going: a run outlives the daemon that started it otherwise, with a
    // token (WALNUT_CHECK_TOKEN) only this daemon knows, no deadline anyone enforces and an answer
    // nobody reads. 2026-11-23: after each restart the land link's relay check ran on for about three
    // minutes, and every host_exec_read it relayed reached the server as an unknown caller and got 403
    // session_only (about 500 a week). The successor starts each trigger's next run on its own clock.
    triggerChecksEnded = true
    try { demoTriggerChecks.abort() } catch {}
  }

  return {
    demoTriggerChecks, demoTriggerCheckPids, checkRunFence, guardStop, otherWalnutDataOf,
    newArmedTrigger, armClock, runClock, runTrigger,
    startTriggers, stopTriggers,
  }
}
