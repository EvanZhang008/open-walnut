/**
 * Walnut's health monitor: metrics with alarms, the way CloudWatch has them.
 *
 * Every minute the server writes ONE row of numbers (a gauge's value, a counter's
 * sum for that minute). An alarm reads the rows of its metric, folds them into
 * periods, and is in ALARM when M of its last N periods cross its threshold.
 * On the move into ALARM it runs its auto-fix (a safe, reversible step) and,
 * when that is not enough, opens one "fix Walnut" task for the alarm.
 */

import type { MinuteCollector } from './collect.js'
import type { HealthStore } from './store.js'

export type AlarmState = 'OK' | 'ALARM' | 'INSUFFICIENT_DATA'

/** One minute of numbers: `t` is the minute's start (epoch ms), `v` maps a series key to its value. */
export interface MinuteRow {
  t: number
  v: Record<string, number>
}

export type Comparison = '>' | '>=' | '<' | '<='

/** How a period folds its minutes. */
export type Statistic = 'sum' | 'max' | 'avg' | 'last' | 'min'

/**
 * `counter`: a minute row without the key counts 0 (nothing happened that minute).
 * `gauge`: a minute row without the key is no data.
 */
export type SeriesKind = 'counter' | 'gauge'

/** What a period with no data counts as. `missing` keeps it out; all missing reads INSUFFICIENT_DATA. */
export type MissingData = 'missing' | 'notBreaching' | 'breaching'

/** What happens when the alarm goes into ALARM. */
export interface AlarmAction {
  /** An id in auto-fix.ts: tried first, once per episode. */
  autoFix?: string
  /**
   * After the auto-fix (or at once with none):
   *  - `fix-task`: one "fix Walnut" task for this alarm (fix-task.ts);
   *  - `notify`: a card in the notification center (only the user can act on it);
   *  - `none`: shown on the Health page only (another part of Walnut already tells the user);
   *  - `route`: a real-use alarm, told to the task that owns its target (EngineDeps.route).
   */
  then: 'fix-task' | 'notify' | 'none' | 'route'
  /**
   * Also a card in the notification center, once per episode, before `then` runs. For an alarm
   * the user should see that an agent can still fix: a card alone is acted on by nobody when
   * the user is away (2026-11-16: the disk alarm rang for 30 hours with only its card out).
   */
  card?: boolean
  /** Minutes, of this machine awake, the alarm must stay in ALARM after its auto-fix before `then` runs (default 30). */
  graceMin?: number
}

export interface AlarmDef {
  /** Stable id, also the id of the alarm's instances without labels. */
  id: string
  title: string
  /** One line: what it watches and why it matters. */
  description: string
  /**
   * Series key. A `*` label value (`host.link.lost{host=*}`) makes one alarm
   * instance per value seen.
   */
  metric: string
  kind: SeriesKind
  stat: Statistic
  periodMin: number
  comparison: Comparison
  threshold: number
  /** N: how many of the latest periods are read. */
  evaluationPeriods: number
  /** M: how many of them must cross. */
  datapointsToAlarm: number
  missing: MissingData
  /** A second condition on the same minutes, both must hold (disk: little free AND a high used %). */
  also?: { metric: string; stat: Statistic; comparison: Comparison; threshold: number }
  unit: string
  action: AlarmAction
  /** A task that owns this problem from the start (a custom alarm's config); an override wins. */
  ownerTask?: string
  /**
   * The kinds of warn/error line (signature.ts keys) that record one event of
   * what this alarm measures. The log alarms (log-alarms.ts) leave these kinds
   * to it: counting them again by volume alone would ring on what this alarm
   * already judged harmless (a short hold, the machine's share).
   */
  logLines?: readonly string[]
}

export interface AlarmHistoryEntry {
  at: number
  from: AlarmState
  to: AlarmState
  /** The value that decided it (the latest period's). */
  value: number | null
  reason: string
}

/** What was done for an alarm in its current episode. */
export interface AlarmActionRecord {
  at: number
  kind: 'auto-fix' | 'fix-task' | 'notify'
  ok: boolean
  detail: string
  taskId?: string
  /** A fix task a session works on (started, or told in its running session). */
  started?: boolean
  /** The alarm's reading when this step went to its task (an owner's reopen quotes it). */
  value?: number | null
  /** A failed read of the task's state: the next good read acts at once, never waits the retry. */
  unread?: boolean
  /** The person closed this owner task (at this time, 0 unknown) and its lead was asked: once per close. */
  askedLead?: number
}

export interface AlarmInstanceState {
  /** `<def id>` or `<def id>{label=value}`; for log alarms `log.spike:<signature>`. */
  id: string
  defId: string
  labels?: Record<string, string>
  state: AlarmState
  /** When the current state began. */
  since: number
  value: number | null
  evaluatedAt: number
  history: AlarmHistoryEntry[]
  /** Actions of the current ALARM episode (cleared on the next episode). */
  actions: AlarmActionRecord[]
  /** The fix task opened for it (or the owner task told), kept across episodes. */
  fixTaskId?: string
  /** `fixTaskId` is the owner task (told, or reopened as the owner), never taken for its fix task (fix-tasks.ts lastFixOf). */
  fixTaskIsOwner?: boolean
  /** The signature a log alarm watches, for display. */
  signature?: string
  /** When it last went from ALARM back to OK (a quick return must cross one more period). */
  clearedAt?: number
  /** A crossing held back because it cleared less than an hour ago: when it began. */
  heldSince?: number
}

/** A person's or an agent's change to a built-in alarm. */
export interface AlarmOverride {
  threshold?: number
  enabled?: boolean
  /** Epoch ms until which actions are held (the alarm still evaluates). */
  mutedUntil?: number
  /** A task that owns this problem: it is told instead of a new fix task being filed. */
  ownerTask?: string
  /** `human` or `task:<id>`. */
  by: string
  at: number
}

// ── what the engine needs from the rest of Walnut (engine.ts) ──

export type FixMode = 'record' | 'start' | 'off'

export interface FixTaskInput {
  alarmId: string
  title: string
  brief: string
  mode: 'record' | 'start'
}

export interface TellTaskInput { taskId: string; text: string; start: boolean }
export interface TellTaskResult { delivered: boolean; started: boolean; detail: string }

export interface EngineDeps {
  store: HealthStore
  collector: MinuteCollector
  pid: number
  /** The build this server runs (commit and build time, null from source): see bootOnSameBuild in exit-trace.ts. */
  build?: string | null
  now?: () => number
  /** How long one tick waits for its actions (tests; ACT_WAIT_MS otherwise). */
  actWaitMs?: number
  /** The server's exit trace (shutdown cut-offs are read from it at boot). */
  exitTraceFile?: string | null
  /** When the machine itself last started (ms): a boot after it with the boot before it earlier was a reboot of the machine, not of the server. Unset: never a reboot. */
  machineBootAt?: () => number | null
  /** The last planned stop a stopping server recorded (core/planned-restart.ts): why the server before this boot stopped. */
  lastPlannedStop?: () => Promise<{ reason: string; pid: number; takenAt: number; build?: string } | null>
  /**
   * How long the machine slept in `[from, to)` (lib/sleep-ledger.ts sleptBetween): a sampled gauge's
   * period mostly asleep is not read (evaluate.ts unseenPeriods). Unset: every period is read.
   */
  asleepMs?: (from: number, to: number) => number
  /** False on a server that takes no actions (an isolated one): alarms still evaluate, nothing acts or records an action. */
  actsOn?: () => boolean
  fixMode: () => Promise<FixMode>
  autoFix: (id: string, labels?: Record<string, string>) => Promise<{ ok: boolean; detail: string }>
  openFixTask: (input: FixTaskInput) => Promise<{ taskId: string; started: boolean }>
  /** The fault that stopped this machine's sessions, while one is open (sessions/machine-stop.ts), and the task that has it. */
  machineStop?: () => Promise<{ taskId?: string; since: number } | null>
  /** Of these hosts, the ones removed from the settings for good (gone-hosts.ts): their alarms end. Left out: none ever is. */
  goneHosts?: (names: readonly string[]) => Promise<ReadonlySet<string>>
  isTaskOpen: (taskId: string) => Promise<boolean>
  /** Open, closed (with when) or gone: how an owner task is read. Left out: read through isTaskOpen, never gone. */
  taskState?: (taskId: string) => Promise<TaskState>
  /** Tell an owner task's lead what only it decides (the person closed the owner); no lead: not delivered, no leadId. */
  tellLead?: (input: { taskId: string; text: string; start: boolean }) => Promise<TellTaskResult & { leadId?: string }>
  /**
   * Reopen a finished fix task for its alarm coming back, with the note (fix-task.ts): `start` runs
   * it again, else it goes back to the board. `gone`: no such task any more, so a new one is filed.
   */
  reopenFixTask: (input: TellTaskInput) => Promise<TellTaskResult & { gone?: boolean }>
  /** Tell a task about its alarm: into its session, or (`start`) a new one when it has none. */
  tellTask: (input: TellTaskInput) => Promise<TellTaskResult>
  notify?: (alarmId: string, title: string, body: string) => void
  recover?: (alarmId: string) => void
  /** Something a reader shows changed (a state, an action). */
  onChange?: () => void
  /**
   * A `route` alarm to the task that owns its target (core/usage-watch/route.ts). `handled`: it was
   * delivered or queued for its owner; else `fallback` sends it the fix-task way, or nothing.
   */
  route?: (input: RouteAlarmInput) => Promise<RouteAlarmResult>
}

export interface RouteAlarmInput { def: AlarmDef; inst: AlarmInstanceState; reason: string; now: number }
export type RouteAlarmResult =
  | { handled: true; delivered: boolean; taskId: string; detail: string }
  | { handled: false; fallback: boolean; detail: string }

/** A task as the health monitor reads it: open, closed (and since when, when known) or deleted. */
export type TaskState = { state: 'open' } | { state: 'closed'; closedAt?: number; byPerson?: boolean } | { state: 'gone' }
