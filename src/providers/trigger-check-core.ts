/**
 * walnut-trigger check contract, shared by both daemon twins (bundled into the
 * standalone binary, shipped as the `trigger-check-core.cjs` sidecar for the
 * source-deployed daemon) and by the server's tests.
 *
 * A trigger is a routine whose `check` is a shell command the daemon runs on a
 * cadence. The command reads `{state, lastFireAt, now}` on stdin and prints ONE
 * JSON object as the last line of stdout: `{"fire": bool, "items"?: [{id,...}],
 * "input"?: string, "state"?: any, "idle"?: true}`. `state` is the script talking to its next
 * run; `input` is the script talking to the AI this run. They are never merged.
 * `idle` says nothing of what it watches is in flight now (checkIdleOf).
 *
 * Everything here is pure except `runCheckProcess`, and nothing here knows about
 * WebSockets, files, or the server: the daemon wires persistence and events
 * around it, the tests drive it directly. Design: docs/plan/walnut-trigger.md.
 */

import { UNSENT_CHECKS_MAX } from './trigger-unsent-checks.js';
import { spawn } from 'node:child_process';
import { offLoopStart, type ChildProcessUse, type OffLoopChild, type OffLoopSpawnOptions } from './daemon-child-spawn.js';
import { createHash, randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import {
  clockSpecKey, clockStartKey, validateClockSpec, validateClockStartSpec, type ClockHostState, type ClockStartSpec, type TriggerClockSpec,
} from './trigger-clock-core.js';
import type { GatewayErrorCode } from './gateway-core.js';
import { CHECK_CALL_REFUSED_OP } from './check-call-report.js';
import { unreadableErrorText, unreadableField } from './trigger-unreadable-core.js';
import { dueField, type CheckDue } from './trigger-due-core.js';
import { signInsKey, validateSignIns, type TriggerSignIn } from './trigger-sign-in-core.js';
import { pathWithShim } from './own-walnut-first.js';
import { isCardRecordCall } from './away-host-answers-core.js';

// ── Limits (every number is a cron-storm lesson; keep them in one place) ──

export const CHECK_TIMEOUT_DEFAULT_S = 30;
export const CHECK_TIMEOUT_MAX_S = 300;
export const CHECK_STDOUT_CAP = 64 * 1024;
export const CHECK_STDERR_TAIL = 8 * 1024;
export const CHECK_INPUT_CAP = 8 * 1024;
export const CHECK_STATE_CAP = 16 * 1024;
/** Most NEW items one fire carries; the rest come on the next check (the cursor is kept). */
export const CHECK_ITEMS_CAP = 200;
/**
 * Most items one run may print at all. Items are deduped BEFORE the per-fire cap,
 * so a backlog longer than one fire can still be walked: the delivered ones are
 * seen, and the next run's first new ones are the ones that did not fit.
 */
export const CHECK_ITEMS_PARSE_MAX = 2000;
/**
 * Longest item id the daemon keeps (seen set, wire, state file). A longer one is
 * shortened (shortItemId), never an error: on 2026-10-09 one 490-char id failed
 * five runs in a row and turned a 15-minute watch off for 20 hours.
 */
export const CHECK_ITEM_ID_MAX = 200;
/** Most warnings one run reports; the rest are counted in the last one. */
export const CHECK_WARNINGS_MAX = 5;
/**
 * The fire budget: a trigger may fire this many times in a burst, and the budget
 * refills at the same number per 24 hours (one fire back every 24h / cap). It is
 * not a calendar-day counter, because that would hold a busy trigger for the rest
 * of the host's day once spent, and the host's day may not match the user's.
 */
export const MAX_FIRES_PER_DAY_DEFAULT = 24;
export const FIRE_BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * What a stored 0 ("no limit") is sent as. Every daemon refuses a cap below 1,
 * and no trigger fires a million times a day, so this never holds a fire.
 */
export const FIRE_BUDGET_UNLIMITED = 1_000_000;
export const SEEN_MAX = 2000;
export const SEEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const PENDING_FIRES_MAX = 50;
export const MAX_CONSECUTIVE_CHECK_ERRORS = 5;
export const MIN_EVERY_MS = 10_000;
/**
 * Cadence floor once a trigger has hit MAX_CONSECUTIVE_CHECK_ERRORS. The server
 * disables such a routine, but the daemon must survive the window before that
 * push arrives: a script that errors in 20ms on a 10s cadence would otherwise
 * spin at full rate for as long as the server is unreachable.
 */
export const CHECK_ERROR_BACKOFF_MS = 5 * 60 * 1000;
/**
 * Grace after the deadline before a check that would not die is given up on.
 * SIGKILL to the group normally ends it within milliseconds; a process stuck in
 * the kernel (a hung network mount) or a grandchild that left the group while
 * holding our stdout would otherwise keep the promise open forever, and with it
 * the trigger's `running` flag, so the trigger would never tick again.
 */
export const CHECK_SETTLE_GRACE_MS = 5_000;
/**
 * The least a check waits for its start (a start off the loop waits its turn on the pool's thread):
 * its own timeout no longer counts that wait, so a check of 1 s does not give its start up at 6 s.
 */
export const CHECK_START_WAIT_MIN_MS = 30_000;
/** The check deadline ticks this often and counts what it saw awake. */
export const AWAKE_TICK_MS = 1_000;
/** A tick later than this was asleep (or the process was stopped): it counts as one tick. */
export const AWAKE_MAX_GAP_MS = 5_000;

/**
 * A deadline that counts the time the machine was awake, not the time it slept.
 * A Mac that closes its lid in a dark wake freezes a check minutes long; a plain
 * setTimeout then fires the moment it wakes and reports a timeout the script never
 * ran into (2026-10-12..14, the release watch: "timed out after 434s", 7 minutes
 * of sleep and 8 s awake). Returns the stop function.
 */
export function startAwakeDeadline(ms: number, onExpire: () => void, now: () => number = Date.now): () => void {
  let counted = 0;
  let last = now();
  const timer = setInterval(() => {
    const t = now();
    const gap = Math.max(0, t - last);
    last = t;
    counted += gap > AWAKE_MAX_GAP_MS ? AWAKE_TICK_MS : gap;
    if (counted >= ms) {
      clearInterval(timer);
      onExpire();
    }
  }, AWAKE_TICK_MS);
  return () => clearInterval(timer);
}
/** Unacked fires are re-sent this often until the server acks them. */
export const PENDING_FIRE_REPLAY_MS = 60_000;
/**
 * A fire no server claimed (`triggers.claim`) this long after it was made, or
 * after this daemon armed its trigger, is delivered by the host itself when the
 * target task has a live session here. A connected server claims within a second;
 * one that is asleep, gone, or behind a dead socket never does.
 */
export const HOST_DELIVERY_GRACE_MS = 30_000;
/** A host delivery that failed (or found no live session) is tried again this often. */
export const HOST_DELIVERY_RETRY_MS = 60_000;
/** Longest routine prompt a def carries for host delivery; a longer one stays server-only. */
export const DELIVER_PROMPT_MAX = 32 * 1024;
/** A state file untouched this long belongs to a trigger nobody re-armed; prune it. */
export const TRIGGER_STATE_TTL_MS = SEEN_TTL_MS;

// ── Types ──

export interface TriggerCheckSpec {
  run: string;
  cwd?: string;
  timeoutSeconds?: number;
}

export interface TriggerLimits {
  maxFiresPerDay?: number;
}

/**
 * Where a fire goes when no server claims it: a live session of the task on this
 * host, which the daemon finds in that Walnut's host copy (offline-host-core.ts).
 * Only a server that claims its fires sends this, so a def without it is never
 * delivered by the host (a daemon cannot tell an older server's delivery apart).
 */
export interface TriggerDeliverSpec {
  /** The owning Walnut's data dir: the tenant key of its host copy. */
  home: string;
  taskId: string;
  /** The routine's instruction text, the first part of the envelope. */
  prompt: string;
}

/**
 * One armed trigger as the server pushes it (`triggers.configure`). Exactly one of
 * `check` (a script decides) and `clock` (a clock routine, clock-routine-v1: the
 * schedule decides; trigger-clock-core.ts) is set.
 */
export interface TriggerDef {
  id: string;
  name: string;
  everyMs: number;
  check?: TriggerCheckSpec;
  clock?: TriggerClockSpec;
  limits?: TriggerLimits;
  deliver?: TriggerDeliverSpec;
  /**
   * The server reads an unreadable report (trigger-unreadable-core.ts): a check run that could not
   * read goes to it as an error that never counts toward the stop. Without it (an older server)
   * such a run is the quiet run it always was.
   */
  takesUnreadable?: true;
  /**
   * The sign-ins of this host the user named (config `trigger_sign_ins`, trigger-sign-in-core.ts):
   * a run of this check that names one of a sign-in's words and does not fire while that sign-in is
   * out reads as unreadable. Sent only with takesUnreadable.
   */
  signIns?: TriggerSignIn[];
  /**
   * A clock routine whose run starts a NEW session on this host (a claude-code
   * routine, clock-host-start-v1): what that run is, so the host starts it itself
   * when no server took it in time (clock-host-start-core.ts).
   */
  start?: ClockStartSpec;
}

/** The host delivered a fire itself; the server records it and never delivers it again. */
export interface HostDelivery {
  atMs: number;
  sessionId: string;
  messageId: string;
  /** Every seq that rode the same message (a backlog is one envelope). */
  seqs: number[];
  /** The session was stopped and the host started it again with this message (trigger-host-resume-v1). */
  resumed?: true;
  /** The run started a NEW session here, on a task the host made for it (clock-host-start-v1). */
  started?: true;
  /** That task (journaled for the server as a `task-create`). */
  taskId?: string;
}

export interface TriggerItem {
  id: string;
  [key: string]: unknown;
}

export interface TriggerCheckOutput {
  fire: boolean;
  items?: TriggerItem[];
  input?: string;
  /** Present only when the script printed a `state` key (null counts). */
  state?: unknown;
  hasState: boolean;
  /**
   * The script printed `"idle": true`: nothing of what it watches is in flight now (no build,
   * run or request of the task's own still going). Only a quiet run reports it (checkIdleOf).
   */
  idle?: true;
  /**
   * The script printed `"unreadable": "<why>"` (or `true`): it could not read what it watches this
   * run (a sign-in expired, a source refused it). Only a quiet run reports it (unreadableOfRun).
   */
  unreadable?: string;
  /** What the script must have told by a time (trigger-due-core.ts). Only a quiet run reports it. */
  due?: CheckDue[];
  /**
   * Contract slips the daemon repaired instead of failing the run: an over-long
   * id it shortened, an item it dropped. The run still counts as a good one.
   */
  warnings?: string[];
}

export type ParsedCheck =
  | { ok: true; output: TriggerCheckOutput; inputTruncated: boolean; itemsTruncated: boolean }
  | { ok: false; error: string };

export interface PendingFire {
  seq: number;
  atMs: number;
  items: TriggerItem[];
  input?: string;
  durationMs: number;
  /** There were more new items than CHECK_ITEMS_CAP; the rest come on a later check. */
  itemsTruncated?: boolean;
  /**
   * Made while the def carried `deliver`, so its server claims what it takes.
   * Only such a fire may be delivered by the host: an older fire may already
   * have reached a server that never claimed anything.
   */
  arbitrated?: true;
  /** A server claimed it: from then on only a server delivers it (replays go on until the ack). */
  claimedAt?: number;
  /** The host delivered it; replays carry this so the server only records it. */
  host?: HostDelivery;
  /** The last host delivery attempt that did not land (no live session, a failed write). */
  hostTriedAt?: number;
  /**
   * The message id of the host delivery that carried it, saved before the write (hostBatch): a daemon
   * that died after the write and before its mark sends exactly that batch again, by that id, so the
   * session's line record knows it (never a second copy under another id).
   */
  hostBatch?: string;
  /** What the daemon repaired in the run that made this fire (TriggerCheckOutput.warnings). */
  warnings?: string[];
  /**
   * A clock routine's run: the slot it stands for (the oldest, when slots waited
   * behind it) and the handover it was made under (TriggerClockSpec.fromMs).
   */
  clock?: { slotMs: number; fromMs: number };
}

/** Per-trigger state the daemon persists at `trigger-state/<id>.json`. */
export interface TriggerHostState {
  version: 1;
  /**
   * Random id minted with the state file. `seq` restarts at 0 whenever the file
   * is recreated (a pruned or deleted file, an isolated daemon dir thrown away), and the
   * server's high-water mark would then swallow the next `seq` fires as replays.
   * Every fire carries (epoch, seq); a new epoch tells the server to start over.
   */
  epoch: string;
  seen: Record<string, number>;
  state: unknown;
  /**
   * Fires spent from the budget as of `atMs`. It drains at cap per 24h, so the
   * value now is `used - elapsed * cap / 24h` (never below 0). Keeping the spend
   * rather than the tokens left means a raised cap takes effect at once.
   */
  budget: { used: number; atMs: number };
  pendingFires: PendingFire[];
  consecutiveErrors: number;
  seq: number;
  lastRunAtMs?: number;
  lastFireAtMs?: number;
  /** Latest non-firing check, replayed on reconnect so quiet hosts do not look stalled. */
  lastCheck?: TriggerCheckedEvent;
  /** Checks no server of the trigger's Walnut took when they ran, oldest first (trigger-unsent-checks.ts). */
  unsentChecks?: TriggerCheckedEvent[];
  /** A clock routine's place in its schedule (trigger-clock-core.ts). */
  clock?: ClockHostState;
  /**
   * A named Walnut took this trigger over from the set an older daemon left, so it
   * also keeps the shared copy an older daemon reads current (a downgrade then
   * goes on from here, not from the upgrade).
   */
  sharedCopy?: true;
}

export type CheckDecision =
  | { kind: 'quiet'; reason: 'fire-false' | 'all-seen' | 'rate-limited' }
  /**
   * `budgetCap` is the cap decideCheck judged by, so the fire is charged to the
   * same budget. `truncated`: more new items than one fire carries.
   */
  | { kind: 'fire'; items: TriggerItem[]; input?: string; budgetCap?: number; truncated?: boolean };

// ── Wire shapes between server and daemon (docs/plan/walnut-trigger.md) ──

/** `triggers.configure` payload: the authoritative armed set for ONE host. */
export interface TriggersConfigurePayload {
  version: 1;
  triggers: TriggerDef[];
}

/**
 * `triggers.test` payload: run once, read and write no state.
 *
 * The trigger id rides `triggerId`, never `id`: DaemonConnection.send spreads
 * the params into the frame `{id, cmd, ...params}`, so an `id` param would
 * overwrite the numeric RPC correlation id and the reply would be dropped as
 * unmatched (a silent timeout, no log). Same rule for triggers.run / .ack.
 */
export interface TriggersTestPayload {
  check: TriggerCheckSpec;
  /** When set, `newItemCount` is measured against that trigger's seen set. */
  triggerId?: string;
  /**
   * The server's id for this one test run (trigger-caller.ts), when a task's session asked it:
   * the check's `walnut` calls then act for that task (checkCallers below). An older daemon
   * ignores it and the check's calls stay `external`.
   */
  checkCaller?: string;
}

export interface TriggersTestResult {
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
  parsed: TriggerCheckOutput | null;
  error: string | null;
  wouldFire: boolean;
  newItemCount: number;
  /** Armed, this run would report it could not read (unreadableOfRun): the error it would show. */
  unreadable?: string;
  /** Items whose id is on no line of `input` (inputLinesWarning). */
  inputWarning?: string;
}

/** daemon → server after a run that did not fire. */
export interface TriggerCheckedEvent {
  type: 'trigger.checked';
  id: string;
  atMs: number;
  outcome: 'quiet' | 'error';
  reason?: 'fire-false' | 'all-seen' | 'rate-limited';
  error?: string;
  durationMs: number;
  nextRunAtMs: number;
  consecutiveErrors: number;
  /** A quiet run the daemon had to repair (TriggerCheckOutput.warnings). */
  warnings?: string[];
  /**
   * An error the machine caused, not the script (machineFaultOf): counted by no one, told to no
   * one. Sent on the event only, never kept in the host's state file (an older daemon's snapshot
   * check would call a field it does not know corrupt).
   */
  fault?: MachineFaultKind;
  /**
   * A quiet run whose script said nothing it watches is in flight now (checkIdleOf): a watch of
   * the task's own work then no longer reads as that work going on (user-status-sync.ts). Sent on
   * the event only, never kept in the host's state file, like `fault`: an older daemon's snapshot
   * check would call a field it does not know corrupt. An older daemon never sends it.
   */
  idle?: true;
  /**
   * An error that says the check could not read its source (trigger-unreadable-core.ts), not that
   * its script broke: never counted toward the stop. Event only, like `fault`. Sent only for a def
   * with `takesUnreadable`, so an older server never reads it.
   */
  unreadable?: true;
  /**
   * A quiet run's `due` list (trigger-due-core.ts): what the watch must have told by a time. Absent:
   * it has none. Event only, like `fault`; an older daemon never sends it.
   */
  due?: CheckDue[];
  /** Latest host status sent again at configure, not a new check. */
  replay?: true;
  /**
   * fault host_woke: when the machine that ran the check woke (checkStrainOf), and how long it had
   * slept (0 for a dark wake that turned full). Event only, like `fault`.
   */
  woke?: { atMs: number; sleptMs: number };
  /** fault host_starved: the span the host starved the daemon in (host-starved.ts), whole. Event only, like `fault`. */
  starved?: { start: number; end: number };
  /**
   * Errors only: a call of the run to its Walnut server (through this daemon's gateway) was still open
   * when the run ended, or its last answer failed (CheckCallers.serverCallFailed). Only then does the
   * server put the failure down to its own machine for a check on another host (trigger-apply.ts):
   * the run waited on it. Event only, like `fault`.
   */
  serverCallFailed?: true;
  /**
   * Errors only: the host's 1- and 15-minute load averages and its CPU count when the run ended, read
   * from the OS (os.loadavg), so a notice can say how busy the machine was next to how busy it usually
   * is. Event only, like `fault`.
   */
  load?: { one: number; fifteen?: number; cpus: number };
}

/**
 * daemon → server for a fire. At-least-once: the daemon keeps it in
 * `pendingFires` and re-sends it until `triggers.ack`; the server dedups on
 * (id, epoch, seq). `epoch` is absent only from a daemon older than this field.
 */
export interface TriggerFiredEvent {
  type: 'trigger.fired';
  id: string;
  epoch?: string;
  seq: number;
  atMs: number;
  items: TriggerItem[];
  input?: string;
  itemsTruncated?: boolean;
  durationMs: number;
  /** The daemon's next check, or a clock's next slot while it holds the clock (absent for a released one). */
  nextRunAtMs?: number;
  /** Set when the host already delivered this fire: record it, deliver nothing. */
  host?: HostDelivery;
  /** What the daemon repaired in the run that made this fire. */
  warnings?: string[];
  /** A clock routine's run (clock-routine-v1): the slot it stands for and its handover. */
  clock?: { slotMs: number; fromMs: number };
}

export type TriggerEvent = TriggerCheckedEvent | TriggerFiredEvent;

/**
 * `triggers.claim` reply. A claimed (or unknown) seq is the server's to deliver;
 * a `host` seq was delivered here already; a `busy` one is being delivered here
 * right now, so the server neither delivers nor acks it and waits for the replay.
 * `foreign`: the claiming socket belongs to another Walnut than the trigger's.
 */
export interface TriggerClaimReply {
  claimed: number[];
  unknown: number[];
  host: Array<{ seq: number; host: HostDelivery }>;
  busy: number[];
  foreign?: boolean;
}

export interface CheckProcessResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderrTail: string;
  timedOut: boolean;
  stdoutOverflow: boolean;
  durationMs: number;
  spawnError?: string;
  /**
   * The script did not get to run, or was ended, because of this host's process manager: its start
   * was called off while it waited its turn, or the spawn pool's thread closed or ended under it. No
   * strike against the script: the trigger stays due and runs again (daemon-trigger-runs.ts).
   */
  notRun?: true;
  /** Not run because its start never came in time: the spawn pool's thread may be stalled (daemon-trigger-runs.ts counts these). */
  startOverdue?: true;
}

/**
 * The line a trigger check waits its turn in on the spawn pool's thread: its own, so a host_exec
 * run's start takes turns with a burst of checks instead of waiting behind every one of them.
 */
export const CHECK_START_LINE = 'trigger-check';

/** An error the spawn pool answered with (spawn-pool.ts poolError: POOL_CLOSED, POOL_WORKER_DIED, ...). */
const isPoolError = (code: unknown): boolean => typeof code === 'string' && code.startsWith('POOL_');

// ── State ──

/**
 * The message id of a delivery of fires (`seqs` of one trigger's `epoch`): the same every time the
 * same fires are delivered, by the host or the server, before a restart or after it. Each receiver
 * keeps a message once by its id (the session queue, the daemon's line record with `dedupe`, an
 * ACP worker's command id), so a fire delivered just before a restart that lost its mark (after the
 * delivery, before the ack) is not delivered a second time.
 */
export function fireMessageId(triggerId: string, epoch: string | undefined, seqs: readonly number[]): string {
  const key = `${triggerId}\u0000${epoch ?? ''}\u0000${[...seqs].sort((a, b) => a - b).join(',')}`;
  return `qm-trigger-f${createHash('sha256').update(key).digest('hex').slice(0, 20)}`;
}

export function newEpoch(): string {
  return randomBytes(6).toString('hex');
}

export function emptyHostState(nowMs: number): TriggerHostState {
  return {
    version: 1,
    epoch: newEpoch(),
    seen: {},
    state: null,
    budget: { used: 0, atMs: nowMs },
    pendingFires: [],
    consecutiveErrors: 0,
    seq: 0,
  };
}

/** Local calendar day on the host: the key of the old per-day counter, read only to migrate it. */
export function dayKey(nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The kept reports as read from disk: each one valid, at most UNSENT_CHECKS_MAX, oldest first. */
export function coerceUnsentChecks(raw: unknown): TriggerCheckedEvent[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const list = raw.slice(-UNSENT_CHECKS_MAX * 2).map(coerceCheckedEvent).filter((c): c is TriggerCheckedEvent => !!c)
  list.sort((a, b) => a.atMs - b.atMs)
  return list.length ? list.slice(-UNSENT_CHECKS_MAX) : undefined
}

/** Accept whatever is on disk and fill in the shape; a corrupt file becomes an empty state. */
export function coerceHostState(raw: unknown, nowMs: number): TriggerHostState {
  const empty = emptyHostState(nowMs);
  if (!raw || typeof raw !== 'object') return empty;
  const r = raw as Record<string, unknown>;
  const seen: Record<string, number> = {};
  if (r.seen && typeof r.seen === 'object') {
    for (const [k, v] of Object.entries(r.seen as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) seen[k] = v;
    }
  }
  const pending = Array.isArray(r.pendingFires)
    ? (r.pendingFires as unknown[]).filter((p): p is PendingFire =>
        !!p && typeof p === 'object' && typeof (p as PendingFire).seq === 'number' && Array.isArray((p as PendingFire).items))
    : [];
  const lastCheck = coerceCheckedEvent(r.lastCheck);
  const unsentChecks = coerceUnsentChecks(r.unsentChecks);
  return {
    version: 1,
    // A file from before epochs gets one now: the server has no mark for it yet.
    epoch: typeof r.epoch === 'string' && r.epoch ? r.epoch : empty.epoch,
    seen,
    state: 'state' in r ? r.state : null,
    budget: coerceBudget(r, nowMs),
    pendingFires: pending.slice(-PENDING_FIRES_MAX),
    consecutiveErrors: typeof r.consecutiveErrors === 'number' ? r.consecutiveErrors : 0,
    seq: typeof r.seq === 'number' ? r.seq : 0,
    ...(typeof r.lastRunAtMs === 'number' ? { lastRunAtMs: r.lastRunAtMs } : {}),
    ...(typeof r.lastFireAtMs === 'number' ? { lastFireAtMs: r.lastFireAtMs } : {}),
    ...(coerceClock(r.clock) ? { clock: coerceClock(r.clock) } : {}),
    ...(r.sharedCopy === true ? { sharedCopy: true as const } : {}),
    ...(lastCheck ? { lastCheck } : {}),
    ...(unsentChecks ? { unsentChecks } : {}),
  };
}

/** A bounded check report read from disk. Older daemons simply ignore this optional field. */
export function coerceCheckedEvent(raw: unknown): TriggerCheckedEvent | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (r.type !== 'trigger.checked' || typeof r.id !== 'string' || !r.id || r.id.length > 200
    || (r.outcome !== 'quiet' && r.outcome !== 'error')
    || !['atMs', 'durationMs', 'nextRunAtMs', 'consecutiveErrors'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]))) return undefined;
  if ((r.durationMs as number) < 0 || !Number.isInteger(r.consecutiveErrors) || (r.consecutiveErrors as number) < 0) return undefined;
  if (r.reason !== undefined && !['fire-false', 'all-seen', 'rate-limited'].includes(String(r.reason))) return undefined;
  if (r.error !== undefined && (typeof r.error !== 'string' || r.error.length > 1024)) return undefined;
  if (r.warnings !== undefined && (!Array.isArray(r.warnings) || r.warnings.length > CHECK_WARNINGS_MAX
    || r.warnings.some((w) => typeof w !== 'string' || w.length > 1024))) return undefined;
  return {
    type: 'trigger.checked', id: r.id, outcome: r.outcome,
    atMs: r.atMs as number, durationMs: r.durationMs as number,
    nextRunAtMs: r.nextRunAtMs as number, consecutiveErrors: r.consecutiveErrors as number,
    ...(r.reason ? { reason: r.reason as TriggerCheckedEvent['reason'] } : {}),
    ...(typeof r.error === 'string' ? { error: r.error } : {}),
    ...(r.warnings ? { warnings: r.warnings as string[] } : {}),
  };
}

function coerceClock(raw: unknown): ClockHostState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const c = raw as Record<string, unknown>;
  if (typeof c.fromMs !== 'number' || !Number.isFinite(c.fromMs)) return undefined;
  return { fromMs: c.fromMs, ...(typeof c.nextRunAtMs === 'number' && Number.isFinite(c.nextRunAtMs) ? { nextRunAtMs: c.nextRunAtMs } : {}) };
}

/**
 * The budget from disk. A file written before the budget carries the old
 * `day: {key, fires}` counter: today's fires carry over as spent from now, so an
 * upgrade neither hands a spent trigger a fresh burst nor holds it longer than
 * the new rule would; another day's count is simply gone.
 */
function coerceBudget(r: Record<string, unknown>, nowMs: number): TriggerHostState['budget'] {
  const b = r.budget && typeof r.budget === 'object' ? (r.budget as Record<string, unknown>) : null;
  if (b && typeof b.used === 'number' && Number.isFinite(b.used) && typeof b.atMs === 'number' && Number.isFinite(b.atMs)) {
    return { used: Math.max(0, b.used), atMs: b.atMs };
  }
  const day = r.day && typeof r.day === 'object' ? (r.day as Record<string, unknown>) : null;
  const fires = day && day.key === dayKey(nowMs) && typeof day.fires === 'number' && Number.isFinite(day.fires)
    ? Math.max(0, day.fires)
    : 0;
  return { used: fires, atMs: nowMs };
}

/** The cap a def runs under; 0 (never pushed, but harmless) means no budget at all. */
export function fireBudgetCap(def: TriggerDef): number {
  return def.limits?.maxFiresPerDay ?? MAX_FIRES_PER_DAY_DEFAULT;
}

/**
 * Fires spent as of `nowMs`, after the drain since the last fire. Never above
 * the cap: a cap lowered after a busy spell holds the trigger for one refill
 * (24h / cap), not for the days the old spend would take to drain at the new rate.
 */
export function fireBudgetUsed(cap: number, budget: TriggerHostState['budget'], nowMs: number): number {
  if (cap <= 0) return 0;
  const elapsed = Math.max(0, nowMs - budget.atMs);
  // Clamp BEFORE draining: clamping after would report a full budget for as long
  // as the old spend takes to drain at the new, slower rate.
  return Math.max(0, Math.min(cap, budget.used) - (elapsed * cap) / FIRE_BUDGET_WINDOW_MS);
}

/** Float slack, so a budget that drained to exactly one free fire is not held by rounding. */
const BUDGET_EPSILON = 1e-9;

/**
 * When the next fire is allowed: `nowMs` when one is allowed now. The daemon
 * checks on its own cadence, so the fire lands on the first check at or after it.
 */
export function fireBudgetNextAtMs(def: TriggerDef, state: TriggerHostState, nowMs: number): number {
  const cap = fireBudgetCap(def);
  if (cap <= 0) return nowMs;
  const over = fireBudgetUsed(cap, state.budget, nowMs) - (cap - 1);
  if (over <= BUDGET_EPSILON) return nowMs;
  return nowMs + Math.ceil((over * FIRE_BUDGET_WINDOW_MS) / cap);
}

/**
 * An id the script still reports stays remembered. A seen id was stamped only when it was first
 * delivered, so an item a script reports on every run (a standing alert, an open issue it lists
 * each time) aged out after SEEN_TTL_MS, or fell out of the SEEN_MAX newest, while the script
 * still printed it, and was delivered again as if new. A watch with more than SEEN_MAX seen ids, or
 * one that lists the same item for weeks, would hit this. Every run that reads the script's
 * items stamps the ones already seen with its own time, whatever it decides; only an id the
 * script stopped reporting ages out.
 */
export function refreshSeen(state: TriggerHostState, items: readonly TriggerItem[] | undefined, nowMs: number): void {
  if (!items) return;
  // Always this run's time, a stamp from a clock that ran ahead included: left in the future it
  // would never age out, and would head the SEEN_MAX newest for as long as the clock was ahead.
  for (const it of items) if (it.id in state.seen) state.seen[it.id] = nowMs;
}

export function pruneSeen(state: TriggerHostState, nowMs: number): void {
  const entries = Object.entries(state.seen).filter(([, at]) => nowMs - at <= SEEN_TTL_MS);
  entries.sort((a, b) => b[1] - a[1]);
  state.seen = Object.fromEntries(entries.slice(0, SEEN_MAX));
}

/**
 * What the script reads on stdin: one JSON line, newline-terminated. The newline
 * is part of the contract: `read -r STDIN` under `set -e` returns 1 at EOF on an
 * unterminated line and aborts the script before it prints anything, which is
 * exactly what the skill's bash template used to do on every run.
 */
export function buildCheckStdin(state: TriggerHostState, nowMs: number): string {
  return `${JSON.stringify({
    state: state.state ?? null,
    lastFireAt: typeof state.lastFireAtMs === 'number' ? new Date(state.lastFireAtMs).toISOString() : null,
    now: new Date(nowMs).toISOString(),
  })}\n`;
}

// ── Parsing ──

/**
 * The contract is "the LAST line of stdout is the JSON", so a script may log
 * freely above it. Nothing is guessed from a broken line: an overflowed or
 * unparseable stdout is an error, because a trigger that fires on a guess is
 * worse than one that reports it could not read its own script.
 */
export function parseCheckStdout(stdout: string): ParsedCheck {
  if (stdout.length > CHECK_STDOUT_CAP) {
    return { ok: false, error: `stdout exceeded ${CHECK_STDOUT_CAP} bytes; print one JSON line, not the data` };
  }
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return { ok: false, error: 'stdout was empty; the last line must be {"fire": true|false, ...}' };
  let raw: unknown;
  try {
    raw = JSON.parse(last);
  } catch {
    return { ok: false, error: `last stdout line is not JSON: ${last.slice(0, 120)}` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'last stdout line must be a JSON object' };
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.fire !== 'boolean') {
    return { ok: false, error: '"fire" must be true or false' };
  }

  let items: TriggerItem[] | undefined;
  let itemsTruncated = false;
  // One bad item never fails the run: the daemon repairs what it can (an
  // over-long id) and drops what it cannot (an item with no usable id), and the
  // rest of the run, its state included, goes through. Only a list with nothing
  // usable left in it is an error, because then the script is broken, not one item.
  const warnings: string[] = [];
  const warn = (text: string) => { warnings.push(text); };
  if (r.items !== undefined) {
    if (!Array.isArray(r.items)) return { ok: false, error: '"items" must be an array' };
    const byId = new Map<string, TriggerItem>();
    let dropped = 0;
    let firstDrop = '';
    for (let i = 0; i < r.items.length; i++) {
      const it = r.items[i];
      const bad = !it || typeof it !== 'object' || Array.isArray(it)
        ? `items[${i}] must be an object with a string "id"`
        : typeof (it as Record<string, unknown>).id !== 'string' || !((it as Record<string, unknown>).id as string).trim()
          ? `items[${i}].id must be a non-empty string`
          : null;
      if (bad) {
        dropped += 1;
        if (!firstDrop) firstDrop = bad;
        continue;
      }
      const raw = (it as Record<string, unknown>).id as string;
      const id = shortItemId(raw);
      if (id !== raw) {
        warn(`items[${i}].id was ${raw.length} chars (over ${CHECK_ITEM_ID_MAX}); Walnut shortened it to a stable id and kept the original in "fullId"`);
      }
      if (!byId.has(id)) byId.set(id, { ...(it as Record<string, unknown>), id, ...(id !== raw ? { fullId: raw } : {}) });
    }
    if (dropped > 0 && byId.size === 0) return { ok: false, error: `no usable item: ${firstDrop}` };
    if (dropped > 0) warn(`${dropped} item${dropped === 1 ? '' : 's'} dropped, the first because ${firstDrop}`);
    items = [...byId.values()];
    if (items.length > CHECK_ITEMS_PARSE_MAX) {
      items = items.slice(0, CHECK_ITEMS_PARSE_MAX);
      itemsTruncated = true;
    }
  }

  let input: string | undefined;
  let inputTruncated = false;
  if (r.input !== undefined && r.input !== null) {
    if (typeof r.input !== 'string') return { ok: false, error: '"input" must be a string' };
    input = r.input;
    if (input.length > CHECK_INPUT_CAP) {
      input = `${headChars(input, CHECK_INPUT_CAP)}\n[input truncated at ${CHECK_INPUT_CAP} chars]`;
      inputTruncated = true;
    }
  }

  // Advisory, so a wrong value never fails the run: it is dropped with a warning.
  if (r.idle !== undefined && typeof r.idle !== 'boolean') warn('"idle" must be true or false; it was ignored');
  const idle = r.idle === true;
  const unreadable = unreadableField(r.unreadable);
  if (r.unreadable !== undefined && r.unreadable !== false && !unreadable) warn('"unreadable" must be a reason (a string) or true; it was ignored');
  const due = dueField(r.due, warn);
  if (unreadable && r.fire) warn('"unreadable" was ignored: a run that fires has read something');

  const hasState = Object.prototype.hasOwnProperty.call(r, 'state');
  if (hasState) {
    let size = 0;
    try {
      size = JSON.stringify(r.state ?? null).length;
    } catch {
      return { ok: false, error: '"state" must be JSON-serializable' };
    }
    if (size > CHECK_STATE_CAP) {
      return { ok: false, error: `"state" exceeded ${CHECK_STATE_CAP} bytes; keep a cursor, not the data` };
    }
  }

  return {
    ok: true,
    output: {
      fire: r.fire,
      ...(items ? { items } : {}),
      ...(input !== undefined ? { input } : {}),
      ...(hasState ? { state: r.state ?? null } : {}),
      hasState,
      ...(idle ? { idle: true as const } : {}),
      ...(unreadable && !r.fire ? { unreadable } : {}),
      ...(due ? { due } : {}),
      ...(warnings.length ? { warnings: boundedWarnings(warnings) } : {}),
    },
    inputTruncated,
    itemsTruncated,
  };
}

/** The tail an over-long id keeps: a hash of the WHOLE id, so ids sharing a long prefix stay apart. */
const ITEM_ID_HASH_CHARS = 16;

/**
 * An item id the daemon can keep: unchanged up to CHECK_ITEM_ID_MAX, else its head
 * plus `~` plus a hash of the whole id. Stable across runs (same id in, same id
 * out), so the seen set still dedups it, and never cut inside a surrogate pair.
 */
export function shortItemId(id: string): string {
  if (id.length <= CHECK_ITEM_ID_MAX) return id;
  const hash = createHash('sha256').update(id).digest('hex').slice(0, ITEM_ID_HASH_CHARS);
  return `${headChars(id, CHECK_ITEM_ID_MAX - ITEM_ID_HASH_CHARS - 1)}~${hash}`;
}

/** At most CHECK_WARNINGS_MAX lines, each one line and bounded: they travel to the session and the History row. */
export function boundedWarnings(warnings: readonly string[]): string[] {
  const flat = warnings.map((w) => headChars(w.replace(/\s+/g, ' ').trim(), 300)).filter(Boolean);
  if (flat.length <= CHECK_WARNINGS_MAX) return flat;
  const kept = flat.slice(0, CHECK_WARNINGS_MAX - 1);
  kept.push(`and ${flat.length - kept.length} more warnings like these`);
  return kept;
}

// ── Deciding ──

/** The shortest seen item id that marks an input line as already told (inputForNewItems). */
export const SEEN_ID_MATCH_MIN = 6;
/** Does `line` name `id` as a whole token (not inside a longer id)? */
function namesId(line: string, id: string): boolean {
  if (!id) return false;
  let at = line.indexOf(id);
  while (at !== -1) {
    const before = at === 0 ? '' : line[at - 1];
    const after = line[at + id.length] ?? '';
    if (!/[A-Za-z0-9_-]/.test(before) && !/[A-Za-z0-9_-]/.test(after)) return true;
    at = line.indexOf(id, at + 1);
  }
  return false;
}

/** Does `line` name the item, by its id or by the longer one Walnut shortened (shortItemId)? */
function namesItem(line: string, it: TriggerItem): boolean {
  return namesId(line, it.id) || (typeof it.fullId === 'string' && namesId(line, it.fullId) && shortItemId(it.fullId) === it.id);
}

/**
 * The lines of a run's `input` read by the ids on them. `told` are the items an earlier fire delivered,
 * `fresh` the others. `kept` leaves out each line that names a told item and no fresh one, with the
 * indented lines under it. `unclear`: told items the lines kept may still be about, as nothing says
 * otherwise: no line of theirs was left out, and a line kept names no item (a title alone, an id too
 * short to go by) or names one of them beside a fresh one.
 */
function readInputLines(input: string, fresh: readonly TriggerItem[], told: readonly TriggerItem[]): { kept: string[]; unclear: TriggerItem[] } {
  // A fresh item claims its line by any id; a told one only by a longer one ("12" is too likely to be
  // some other number in the text).
  const sure = told.filter((it) => it.id.length >= SEEN_ID_MATCH_MIN);
  const out = new Set<TriggerItem>();
  const kept: string[] = [];
  let free = false, under: 'out' | 'fresh' | undefined;
  for (const line of input.split('\n')) {
    const isFresh = fresh.some((it) => namesItem(line, it));
    const named = sure.filter((it) => namesItem(line, it));
    if (!isFresh && named.length > 0) { under = 'out'; for (const it of named) out.add(it); continue; }
    // An indented line belongs to the one over it ("  read it: ..."), unless it names a fresh item.
    const below = !isFresh && !!under && /^\s+\S/.test(line);
    if (below && under === 'out') continue;
    if (isFresh) under = 'fresh'; else if (!below) under = undefined;
    kept.push(line);
    if (named.length > 0 || (!isFresh && !below && !!line.trim())) free = true;
  }
  return { kept, unclear: free ? told.filter((it) => !out.has(it)) : [] };
}

/** What trigger_test says of a run whose items stand on no line by id (readInputLines). Nothing when every line names one, or the text was cut (the ids may stand in the rest). */
export function inputLinesWarning(parsed: Extract<ParsedCheck, { ok: true }>): string | undefined {
  const { items = [], input } = parsed.output;
  if (!input || parsed.inputTruncated) return undefined;
  const n = readInputLines(input, [], items).unclear.length;
  return n > 0 ? `${n} of its ${items.length} item(s) have no line of \`input\` with their whole id (${SEEN_ID_MATCH_MIN} characters or more). `
    + 'If a line is about one of them, write the id on it: a later fire may bring that line back beside something new, as Walnut knows a told item\'s line by its id alone' : undefined;
}

const TOLD_SHOWN = 5;
/** The line under a fire's `input` that names the told items its lines may be about: which are old is a record, which line is about one is for the reader to see. */
function toldLine(unclear: readonly TriggerItem[]): string {
  const shown = unclear.slice(0, TOLD_SHOWN).map((it) => {
    const title = typeof it.title === 'string' ? it.title.replace(/\s+/g, ' ').trim() : '';
    return title ? `${headChars(it.id, 80)} (${headChars(title, 80)})` : headChars(it.id, 80);
  });
  const more = unclear.length - shown.length;
  return `[Walnut: already in an earlier fire, and reported again in this one: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}. `
    + 'A line above about one of them repeats that fire. With each item\'s whole id on its line, the check script lets Walnut leave such lines out.]';
}

/**
 * A fire's `input` without the lines an earlier fire already told (readInputLines). Every other line
 * stays where it is, a told item's title in it or not: a new item may be worded like an old one. Where
 * such a line may be about a told item, toldLine under the text names those items, so the reader does
 * not take it for news and hears how the script is put right. Nothing left: no input.
 */
export function inputForNewItems(input: string, newItems: readonly TriggerItem[], seenItems: readonly TriggerItem[]): string | undefined {
  const freshIds = new Set(newItems.map((it) => it.id));
  const told = seenItems.filter((it) => it.id && !freshIds.has(it.id));
  if (told.length === 0) return input;
  const { kept, unclear } = readInputLines(input, newItems, told);
  const text = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return undefined;
  return unclear.length > 0 ? `${text}\n\n${toldLine(unclear)}` : text;
}

export function newItemsOf(items: TriggerItem[] | undefined, state: TriggerHostState): TriggerItem[] {
  if (!items) return [];
  return items.filter((it) => !(it.id in state.seen));
}

/**
 * Whether a run reports its watch idle: the script printed `"idle": true`, the run is quiet because
 * nothing is new (fire:false, or every item already delivered), and no earlier fire still waits for
 * its ack (`pendingFires`: until the server took it, its wake is owed). A fire is news, and a fire
 * the budget held back (rate-limited) still owes the task a wake, so neither is idle. Pure.
 */
export function checkIdleOf(
  output: Pick<TriggerCheckOutput, 'idle'>, decision: CheckDecision, state: Pick<TriggerHostState, 'pendingFires'>,
): boolean {
  return output.idle === true && decision.kind === 'quiet' && decision.reason !== 'rate-limited'
    && (state.pendingFires?.length ?? 0) === 0;
}

/**
 * fire:false is quiet. fire:true with items fires only for ids not yet seen;
 * fire:true with NO items fires every time (the script did its own judging).
 * The fire budget is checked last so a held run still reports why
 * (`rate-limited` on the wire: a fire the budget holds back for a later check).
 */
export function decideCheck(def: TriggerDef, output: TriggerCheckOutput, state: TriggerHostState, nowMs: number): CheckDecision {
  if (!output.fire) return { kind: 'quiet', reason: 'fire-false' };
  let items: TriggerItem[] = [];
  let truncated = false;
  if (output.items) {
    items = newItemsOf(output.items, state);
    if (items.length === 0) return { kind: 'quiet', reason: 'all-seen' };
    if (items.length > CHECK_ITEMS_CAP) {
      items = items.slice(0, CHECK_ITEMS_CAP);
      truncated = true;
    }
  }
  if (fireBudgetNextAtMs(def, state, nowMs) > nowMs) return { kind: 'quiet', reason: 'rate-limited' };
  const seenItems = output.items ? output.items.filter((it) => it.id in state.seen) : [];
  const input = output.input !== undefined && seenItems.length > 0
    ? inputForNewItems(output.input, items, seenItems)
    : output.input;
  return {
    kind: 'fire', items,
    ...(input !== undefined ? { input } : {}),
    budgetCap: fireBudgetCap(def),
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Record a completed check. `state` from the script replaces the stored one
 * when printed (null included); a script that prints no `state` key keeps the
 * previous cursor. New ids join the seen set ONLY on a fire; an id already seen that
 * the script still reports is stamped again on every run (refreshSeen).
 *
 * A fire the budget held back keeps the previous cursor too: the script moved
 * its cursor past the items it just reported, and saving that would lose them
 * for good, since the next run reads on from the new cursor. Keeping the old one
 * makes the next allowed check report the same items again (plus anything newer),
 * so a held fire is late, never lost. A fire that could not carry every new item
 * keeps it as well, so the next check reports the rest (the delivered ones are
 * seen by then). Returns the queued fire, if any.
 */
export function applyCheckOutcome(
  state: TriggerHostState,
  output: TriggerCheckOutput,
  decision: CheckDecision,
  nowMs: number,
  durationMs: number,
  flags: { itemsTruncated?: boolean; arbitrated?: boolean } = {},
): PendingFire | null {
  state.lastRunAtMs = nowMs;
  state.consecutiveErrors = 0;
  const held = decision.kind === 'quiet' && decision.reason === 'rate-limited';
  const partial = decision.kind === 'fire' && (decision.truncated === true || flags.itemsTruncated === true);
  if (output.hasState && !held && !partial) state.state = output.state ?? null;
  // A clock that jumped ahead and came back would otherwise freeze the drain
  // (elapsed stays 0) until it catches up with the stamp.
  if (state.budget.atMs > nowMs) state.budget = { used: state.budget.used, atMs: nowMs };
  // Before the fire's new ids: refreshSeen only moves ids that were already seen.
  refreshSeen(state, output.items, nowMs);
  if (decision.kind !== 'fire') return null;

  for (const it of decision.items) state.seen[it.id] = nowMs;
  pruneSeen(state, nowMs);
  const cap = decision.budgetCap ?? MAX_FIRES_PER_DAY_DEFAULT;
  state.budget = cap > 0 ? { used: fireBudgetUsed(cap, state.budget, nowMs) + 1, atMs: nowMs } : { used: 0, atMs: nowMs };
  state.lastFireAtMs = nowMs;
  delete state.lastCheck;
  state.seq += 1;
  const fire: PendingFire = {
    seq: state.seq,
    atMs: nowMs,
    items: decision.items,
    ...(decision.input !== undefined ? { input: decision.input } : {}),
    ...(flags.itemsTruncated || decision.truncated ? { itemsTruncated: true } : {}),
    durationMs,
    ...(flags.arbitrated ? { arbitrated: true as const } : {}),
    ...(output.warnings?.length ? { warnings: output.warnings } : {}),
  };
  state.pendingFires.push(fire);
  trimPendingFires(state);
  return fire;
}

/**
 * A clock routine's slot came (clock-routine-v1): queue its run as a fire with no
 * items, the way applyCheckOutcome queues a check's. `slotMs` is the slot it
 * stands for, `fromMs` the handover it runs under; `arbitrated` as for a check
 * (the def carries `deliver`).
 */
export function applyClockFire(state: TriggerHostState, nowMs: number, slotMs: number, arbitrated: boolean, fromMs: number): PendingFire {
  state.lastRunAtMs = nowMs;
  state.lastFireAtMs = nowMs;
  state.consecutiveErrors = 0;
  state.seq += 1;
  const fire: PendingFire = {
    seq: state.seq, atMs: nowMs, items: [], durationMs: 0,
    ...(arbitrated ? { arbitrated: true as const } : {}),
    clock: { slotMs, fromMs },
  };
  state.pendingFires.push(fire);
  trimPendingFires(state);
  return fire;
}

/**
 * Keep at most PENDING_FIRES_MAX. A fire the host already delivered goes first:
 * only its history line is lost, while an undelivered one would lose its items.
 */
export function trimPendingFires(state: TriggerHostState): void {
  while (state.pendingFires.length > PENDING_FIRES_MAX) {
    const delivered = state.pendingFires.findIndex((f) => !!f.host);
    state.pendingFires.splice(delivered >= 0 ? delivered : 0, 1);
  }
}

// ── Who delivers a fire: the daemon arbitrates (docs/plan/walnut-trigger.md) ──

export function isHostDelivery(v: unknown): v is HostDelivery {
  if (!v || typeof v !== 'object') return false;
  const h = v as Record<string, unknown>;
  return typeof h.atMs === 'number' && Number.isFinite(h.atMs)
    && typeof h.sessionId === 'string' && h.sessionId.length > 0
    && typeof h.messageId === 'string' && h.messageId.length > 0
    && Array.isArray(h.seqs) && h.seqs.every((s) => typeof s === 'number');
}

/**
 * A server claims the fires it received. `inFlight`: seqs the host is writing
 * right now, which nobody may claim until that write ends. Returns the verdict
 * per seq and whether the state changed (a new claim must be persisted, or a
 * restart would let the host deliver a fire the server already owns).
 */
export function claimFires(
  state: TriggerHostState,
  seqs: readonly number[],
  nowMs: number,
  inFlight: ReadonlySet<number> = new Set(),
): { reply: TriggerClaimReply; changed: boolean } {
  const reply: TriggerClaimReply = { claimed: [], unknown: [], host: [], busy: [] };
  let changed = false;
  for (const seq of seqs) {
    const fire = state.pendingFires.find((f) => f.seq === seq);
    if (!fire) reply.unknown.push(seq);
    else if (fire.host) reply.host.push({ seq, host: fire.host });
    else if (inFlight.has(seq)) reply.busy.push(seq);
    else {
      if (fire.claimedAt === undefined) { fire.claimedAt = nowMs; changed = true; }
      reply.claimed.push(seq);
    }
  }
  return { reply, changed };
}

/**
 * Whether the host should deliver this fire now. `armedAtMs` is when this daemon
 * armed the trigger: a fire left over from before a restart gives the returning
 * server the same grace a new fire does.
 */
export function fireDueOnHost(
  fire: PendingFire,
  nowMs: number,
  armedAtMs: number,
  graceMs: number = HOST_DELIVERY_GRACE_MS,
  retryMs: number = HOST_DELIVERY_RETRY_MS,
): boolean {
  if (!fire.arbitrated || fire.claimedAt !== undefined || fire.host) return false;
  if (nowMs - Math.max(fire.atMs, armedAtMs) < graceMs) return false;
  if (fire.hostTriedAt !== undefined && nowMs - fire.hostTriedAt < retryMs) return false;
  return true;
}

/**
 * The batch of due fires a host delivery sends now, and its message id: a batch tried before (its
 * fires carry `hostBatch`) goes again as it was, by the same id; else every due fire, by a new
 * fireMessageId. Call markHostBatch and persist the state before the write.
 */
export function hostBatch(due: readonly PendingFire[], triggerId: string, epoch: string | undefined): { fires: PendingFire[]; seqs: number[]; messageId: string } {
  const tried = due.find((f) => typeof f.hostBatch === 'string')?.hostBatch;
  const fires = tried ? due.filter((f) => f.hostBatch === tried) : [...due];
  const seqs = fires.map((f) => f.seq);
  return { fires, seqs, messageId: tried ?? fireMessageId(triggerId, epoch, seqs) };
}

export function markHostBatch(state: TriggerHostState, seqs: readonly number[], messageId: string): void {
  for (const fire of state.pendingFires) if (seqs.includes(fire.seq)) fire.hostBatch = messageId;
}

/** Record a host delivery on every fire it carried. */
export function markHostDelivered(state: TriggerHostState, delivery: HostDelivery): void {
  for (const fire of state.pendingFires) {
    if (!delivery.seqs.includes(fire.seq)) continue;
    fire.host = delivery;
    delete fire.hostTriedAt;
  }
}

export function applyCheckError(state: TriggerHostState, nowMs: number): void {
  state.lastRunAtMs = nowMs;
  state.consecutiveErrors += 1;
}

export function ackFire(state: TriggerHostState, seq: number): boolean {
  const before = state.pendingFires.length;
  state.pendingFires = state.pendingFires.filter((f) => f.seq !== seq);
  return state.pendingFires.length !== before;
}

/**
 * Blot out the credential shapes a failing `curl -v` or a shell trace echoes on
 * stderr. The error string travels far (job state, every WS client, a
 * notification body, the structured log), so the tail is redacted before it
 * becomes one, at the cost of occasionally hiding a harmless word.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/((?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
    .replace(/((?:authorization|x-api-key|api[-_]?key|private[-_]?token)\s*[:=]\s*)[^\s"']+/gi, '$1[redacted]')
    .replace(/((?:token|api[-_]?key|secret|password|passwd|access[-_]?key)=)[^\s&"']+/gi, '$1[redacted]')
    .replace(/(sk-|ghp_|gho_|github_pat_|xox[abprs]-|AKIA)[A-Za-z0-9_-]{8,}/g, '$1[redacted]');
}

/** Fold a process result and its parse into one human-readable error, or null when clean. */
export function checkErrorOf(proc: CheckProcessResult, parsed: ParsedCheck | null): string | null {
  if (proc.spawnError) return proc.spawnError;
  if (proc.timedOut) return `check timed out after ${Math.round(proc.durationMs / 1000)}s`;
  if (proc.stdoutOverflow) return `stdout exceeded ${CHECK_STDOUT_CAP} bytes`;
  if (proc.exitCode !== 0) {
    const tail = redactSecrets(proc.stderrTail.trim().split('\n').slice(-3).join(' | '));
    return `exit ${proc.exitCode ?? proc.signal ?? '?'}${tail ? `: ${headChars(tail, 300)}` : ''}`;
  }
  if (parsed && !parsed.ok) return parsed.error;
  return null;
}

/**
 * The error a quiet run reports because its script said it could not read its source
 * (`unreadable`), or undefined. Only for a def whose server reads the report, only a run that
 * printed `fire: false`. Redacted: the text travels as far as any check error.
 */
export function unreadableOfRun(
  def: Pick<TriggerDef, 'takesUnreadable'>, output: Pick<TriggerCheckOutput, 'fire' | 'unreadable'>,
): string | undefined {
  if (def.takesUnreadable !== true || output.fire) return undefined;
  const reason = output.unreadable;
  return reason ? unreadableErrorText(redactSecrets(reason)) : undefined;
}

// ── Running ──

export function clampTimeoutSeconds(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : CHECK_TIMEOUT_DEFAULT_S;
  return Math.min(CHECK_TIMEOUT_MAX_S, Math.max(1, n));
}

/**
 * Which `walnut` a check finds first. A plugin template's command (`walnut trigger-check …`) runs
 * the daemon's own `walnut`, which ships with the daemon and so always knows `trigger-check`,
 * instead of whatever `walnut` the user's PATH finds first (none, or an older install). On a
 * service set's daemon (`walnutFirst`, own-walnut-first.ts) every check does: the `walnut` the
 * account's PATH finds is the other Walnut's, and it sent the check's calls to that Walnut's server
 * (2026-11-28). Every other check keeps the PATH it had.
 */
export function templateCheckEnv(run: string, env: NodeJS.ProcessEnv, shimDir: string | undefined, walnutFirst = false): NodeJS.ProcessEnv {
  if (!shimDir || (!walnutFirst && !/^\s*walnut trigger-check /.test(run))) return env;
  return { ...env, PATH: pathWithShim(env.PATH, shimDir, true) };
}

// ── Who a check's `walnut` calls act for (trigger-caller-v1) ──
//
// A check runs for no session, so its `walnut` calls reached the server as `external`, and the
// ops that run only for a task (host_exec, host_copy, host_http, host_mcp_*) refused every one
// with 403 session_only. The scripts swallowed the refusal as `fire: false`, so a trigger watching
// a job on another host never fired (2026-11-14: ~50 refusals an hour from 10+ triggers).
//
// Now the daemon gives each check run a token in WALNUT_CHECK_TOKEN and its gateway socket in
// WALNUT_CHECK_SOCKET, names nothing else reads: the CLI sends a task-only host op through that
// socket with the token as its caller id (wn-cli.ts, commands/tools.ts), and every other call of
// the check goes as it always did (a session id in the env would have changed how the installed
// CLI labels and routes all of them, and what git hooks and guards think it is). A call carrying a live
// token still goes up as `external`, so every other op answers it as before, and the daemon adds
// what it vouches for: `triggerCaller`, the trigger (or the server's test run) it started that
// process for. The server reads it only from a daemon that says trigger-caller-v1 and acts for
// that trigger's task, with that task's own grants (src/core/hosts/trigger-caller.ts).

export const TRIGGER_CALLER_CAPABILITY = 'trigger-caller-v1';
export const CHECK_CALLER_SID_PREFIX = 'trigger-check:';
/** The server's id of one test run (trigger-caller.ts mints them). */
export const CHECK_TEST_RUN_RE = /^tt-[A-Za-z0-9_-]{8,64}$/;

/**
 * What a daemon vouches a check's call came from: an armed trigger, or one test run. `home`: the
 * Walnut whose trigger it runs, set by the daemon when it starts the run (never from the wire), so
 * the run's `walnut` calls go to that Walnut's server on a host two Walnuts share (2026-11-25: with
 * a second Walnut's server connected, every check's call waited for "no server" and timed out).
 */
export interface CheckCaller { kind: 'armed' | 'test'; id: string; home?: string }

export function isCheckCaller(v: unknown): v is CheckCaller {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id || c.id.length > 200 || !/^[A-Za-z0-9_.:-]+$/.test(c.id)) return false;
  return c.kind === 'armed' || (c.kind === 'test' && CHECK_TEST_RUN_RE.test(c.id));
}

/** The checkCaller of a triggers.test command, or undefined when it names none or a malformed one. */
export function testCheckCaller(raw: unknown): CheckCaller | undefined {
  return typeof raw === 'string' && CHECK_TEST_RUN_RE.test(raw) ? { kind: 'test', id: raw } : undefined;
}

export interface CheckCallers {
  /**
   * A token for one run; `release` once the run's process closed. `fault` is the machine fault of
   * the run's last answer (noteAnswer, noteFault), still readable after the release.
   */
  mint(caller: CheckCaller): { sid: string; release(): void; fault(): MachineFaultKind | undefined; serverCallFailed(): boolean };
  /**
   * undefined: `sid` is no check's (handle it as before). null: a check's, but its run is over
   * (a child it left behind), so it vouches for nothing. Else what the daemon started it for.
   */
  resolve(sid: unknown): CheckCaller | null | undefined;
  /**
   * The gateway answered a call of a live run: the run's fault is its LAST answer's (machineFaultOf),
   * so a call that worked after a fault clears it (a script that went on and failed on its own is its own).
   */
  noteAnswer(sid: unknown, resp: unknown): void;
  /** The run's own `walnut` reached Walnut over HTTP: the fault it met there, or null for a real answer (CHECK_FAULT_OP). */
  noteFault(sid: unknown, fault: MachineFaultKind | null): void;
  /**
   * A live run sent a call to its Walnut server through this daemon's gateway. With noteAnswer it says
   * whether the run waited on the server and did not get a good answer (`serverCallFailed`): a call
   * still open when the run ended, or a last answer that failed.
   */
  noteCall(sid: unknown): void;
  /** Live runs, for tests. */
  size(): number;
}

/**
 * A gateway answer in which the server, not the op, failed the call: no answer in time, no server, a
 * machine fault (machineFaultOf), or the API's own 5xx. An op's own refusal (a bad request, a task not
 * found) was a prompt answer and says nothing of the server's machine.
 */
export function serverAnswerFailed(resp: unknown): boolean {
  if (!resp || typeof resp !== 'object') return true;
  if ((resp as { ok?: unknown }).ok === true) return false;
  if (machineFaultOf(resp) !== null) return true;
  const e = (resp as { error?: { code?: unknown; api?: { status?: unknown } } }).error;
  if (!e || typeof e !== 'object') return true;
  if (e.code === 'hub_timeout' || e.code === 'hub_unreachable') return true;
  return typeof e.api?.status === 'number' && e.api.status >= 500;
}

export function createCheckCallers(token: () => string = () => randomBytes(18).toString('hex')): CheckCallers {
  type Run = { caller: CheckCaller; fault?: MachineFaultKind; open: number; lastFailed: boolean };
  const live = new Map<string, Run>();
  return {
    mint(caller) {
      const sid = CHECK_CALLER_SID_PREFIX + token();
      const run: Run = {
        caller: { kind: caller.kind, id: caller.id, ...(caller.home ? { home: caller.home } : {}) }, open: 0, lastFailed: false,
      };
      live.set(sid, run);
      return { sid, release: () => { live.delete(sid); }, fault: () => run.fault, serverCallFailed: () => run.open > 0 || run.lastFailed };
    },
    resolve(sid) {
      if (typeof sid !== 'string' || !sid.startsWith(CHECK_CALLER_SID_PREFIX)) return undefined;
      return live.get(sid)?.caller ?? null;
    },
    noteAnswer(sid, resp) {
      const run = typeof sid === 'string' ? live.get(sid) : undefined;
      if (!run) return;
      if (run.open > 0) run.open--;
      run.lastFailed = serverAnswerFailed(resp);
      const fault = machineFaultOf(resp);
      if (fault) run.fault = fault;
      else delete run.fault;
    },
    noteFault(sid, fault) {
      const run = typeof sid === 'string' ? live.get(sid) : undefined;
      if (!run) return;
      if (fault === null) delete run.fault;
      else if (isMachineFaultKind(fault) && !isHostReadFault(fault)) run.fault = fault;
    },
    noteCall(sid) {
      const run = typeof sid === 'string' ? live.get(sid) : undefined;
      if (run) run.open++;
    },
    size: () => live.size,
  };
}

// ── Machine faults: a failed check that is the machine's doing, not its script's ──
//
// 2026-11-16 11:36Z: the Mac's data disk reached 99%, the Walnut API answered 507 to every write,
// and nine triggers' checks (mail watches through `walnut trigger-check`) failed at the same second.
// Each one woke its task's session with "Trigger check failed", every session answered with one
// line, and the failures counted toward the five that switch a trigger off. None of those scripts
// was wrong, and the disk already has its owner (the disk alarm files its own repair task).
//
// So the daemon remembers, per run, whether one of the run's `walnut` calls was answered with a
// fault of the machine: read from the answer's structured fields (the gateway's own error code,
// the HTTP status and error code Walnut's API answered with), never from the words of an error.
// A failed run with one is reported with `fault`, and neither the daemon nor the server counts it
// or tells anyone: the trigger stays armed at its cadence, keeps the items it has not reported
// (a failed run moves no cursor and marks nothing seen), and the next run after the machine is
// back reports them. A run that failed with no such answer (a non-zero exit, output that breaks
// the contract, its own time limit) is the script's, and goes to its owner as before.

/** Every fault of the machine a check's failure can be put down to. A new one needs its source: machineFaultOf (a call's answer), checkStrainOf (the machine's own record), hostShellFailure (a control command run beside it) or othersOutOfTime (what its other checks did). */
export const MACHINE_FAULT_KINDS = [
  /** Walnut's API answered 507: its data disk is critically full and writes are paused (disk-guard.ts). */
  'disk_full',
  /** No Walnut server took the call: none is connected to this daemon, the daemon is restarting, or the leader is away. */
  'server_away',
  /** The call needs another host, and that host's link is down (it is reconnecting, or did not answer). */
  'host_offline',
  /**
   * The machine that ran the check, or the one the Walnut server runs on, was asleep during the run or
   * woke less than HOST_WAKE_SETTLE_MS before it ended (checkStrainOf, from the sleep ledger).
   */
  'host_woke',
  /**
   * The machine that ran the check, or the one the Walnut server runs on, could not give its programs
   * time during the run: the daemon's event loop waited in the CPU run queue for most of a hold
   * (providers/host-starved.ts), or the server's holds read starved (machine-starved-ledger.ts), both
   * kept as episodes in the same ledger; measured, never guessed from a load number.
   */
  'host_starved',
  /**
   * The host cannot run a trivial command: the daemon ran HOST_SHELL_CONTROL right after the failed
   * check, with the same env and the same spawn, and it failed too (hostShellFailure).
   */
  'host_shell',
  /**
   * Checks of several triggers on the host ran out of their time limits together (othersOutOfTime): each
   * script is slow only because the host, or something they all wait on, is.
   */
  'host_slow',
  /**
   * A guard installed on the host gave no answer about the check (it crashed, or ran out of time), so
   * the check did not run (host-guards-core.ts). A guard that says no is not that: it is told as the check's.
   */
  'host_guard',
] as const;
export type MachineFaultKind = (typeof MACHINE_FAULT_KINDS)[number];

export function isMachineFaultKind(v: unknown): v is MachineFaultKind {
  return typeof v === 'string' && (MACHINE_FAULT_KINDS as readonly string[]).includes(v);
}

/**
 * The gateway's own error codes: which are the machine (typed, so a new code must be placed here).
 * hub_timeout is not: it also means one slow op (a plugin whose upstream hangs, a long host
 * command), which is the check's to hear about.
 */
export const GATEWAY_CODE_FAULT: Readonly<Record<GatewayErrorCode, MachineFaultKind | null>> = {
  hub_unreachable: 'server_away',
  hub_timeout: null,
  // A revoked host is a person's decision, not a fault of the machine: the check hears it.
  host_revoked: null,
  unknown_peer: null,
  ambiguous_peer: null,
  self_send: null,
  throttled: null,
  queue_full: null,
  target_awaiting_permission: null,
  target_archived: null,
  unknown_caller: null,
  bad_request: null,
  unsupported_version: null,
  unsupported_replica: null,
  needs_leader: 'server_away',
  internal: null,
};

/**
 * The error codes Walnut's API answers a 503 or 504 with that say a machine is away: the leader
 * (replication/needs-leader.ts, the primary-only routes) or another host's link
 * (link-failure-answer.ts, the host routes). Any other 503 is the route's own answer.
 */
export const API_CODE_FAULT: Readonly<Record<string, MachineFaultKind>> = {
  needs_leader: 'server_away',
  primary_unreachable: 'server_away',
  // The server's own stop (a deploy) cut a host call short (src/core/hosts/host-exec-target.ts).
  server_restarting: 'server_away',
  host_reconnecting: 'host_offline',
  // A host call's own words for a host away or lost under it (src/core/hosts/host-exec-target.ts).
  host_offline: 'host_offline',
  host_no_answer: 'host_offline',
  bridge_offline: 'host_offline',
  bridge_unconfirmed: 'host_offline',
  bridge_unavailable: 'host_offline',
};

/** A Walnut API answer (its HTTP status, its error code) that is a fault of the machine, or null. */
export function apiAnswerFault(status: unknown, code: unknown): MachineFaultKind | null {
  if (status === 507) return 'disk_full';
  if (status !== 503 && status !== 504) return null;
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(API_CODE_FAULT, code) ? API_CODE_FAULT[code]! : null;
}

/** The machine fault a gateway answer carries, or null (an ok answer, or the op's own refusal). */
export function machineFaultOf(resp: unknown): MachineFaultKind | null {
  if (!resp || typeof resp !== 'object' || (resp as { ok?: unknown }).ok !== false) return null;
  const error = (resp as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const e = error as { code?: unknown; api?: unknown };
  const byCode = typeof e.code === 'string' && Object.prototype.hasOwnProperty.call(GATEWAY_CODE_FAULT, e.code)
    ? GATEWAY_CODE_FAULT[e.code as GatewayErrorCode] : null;
  if (byCode) return byCode;
  const api = e.api && typeof e.api === 'object' ? e.api as { status?: unknown; code?: unknown } : null;
  return api ? apiAnswerFault(api.status, api.code) : null;
}

/**
 * A Walnut API answer as the executor reads it (ops/executor.ts OpOutcome): its machine fault, or
 * null. No answer at all (the server is not running) is the server away; an answer that was lost
 * (a timeout) is not, for the reason hub_timeout is not (GATEWAY_CODE_FAULT).
 */
export function opOutcomeFault(r: { ok: boolean; status?: number; code?: string; unreachable?: boolean }): MachineFaultKind | null {
  if (r.ok) return null;
  if (r.unreachable) return 'server_away';
  return apiAnswerFault(r.status, r.code);
}

/**
 * The op a check's own `walnut` sends its daemon after each call it made over HTTP (the Mac's CLI
 * calls the API directly, so the daemon never saw that answer): `kind` names the machine fault it
 * met, `kind: null` says the call got a real answer (which clears the run's fault, as an answer
 * through the gateway does). Answered by the daemon, never relayed; an older daemon relays it and
 * the server refuses an op it does not know.
 */
export const CHECK_FAULT_OP = 'trigger_check_fault';

// ── The machine itself: asleep, just awake, or starved ──
//
// 2026-12-21 04:16:03Z the Mac woke from a low-battery sleep of 835 s. Two checks on it were killed at
// their 30 s limit 33 s later, and four checks on clouddev, whose scripts reach the Mac, failed from
// 04:17:11 to 04:19:08 (three of them had run while it slept). Each woke its task's session to fix a
// script that was fine: one raised its limit from 30 s to 120 s for a script that takes 12 s. The Mac's
// server recorded its event loop starved at 04:16:07. 2026-12-12 06:13Z, the same after a wake from
// hibernation: five checks hit their 30 s limit together.
//
// So a failed run is the machine's, by the record the machines keep of themselves, never by a load
// number (the Mac's ordinary load is 20 per core, so a threshold would excuse every real timeout):
//  - host_woke: the machine that ran it slept during the run, or woke at most HOST_WAKE_SETTLE_MS
//    before it ended (lib/sleep-ledger.ts; the daemon reads its own host's, the server its own);
//  - host_starved: the machine starved its event loop during the run: the daemon's own holds on a Linux
//    host, from the kernel's run delay (host-starved.ts), the server's on its machine (stall verdicts,
//    machine-starved-ledger.ts); a host with no run delay to read (macOS) records none.
// The server reads its own machine's record only for a run that waited on it: one on its own machine, or
// one whose call to it was open at the end or failed (serverCallFailed); a check on another host that
// never reached it is its script's, however often this machine dark-wakes overnight.
// Neither counts or tells, as any machine fault; the check runs again STRAIN_RECHECK_MS later, never inside
// the wake's window (strainRecheckMs, sooner at its own cadence), and a failure after the window counts as
// the script's again. A host that is only loaded, with its daemon's loop running on time, is not the
// machine's: a load number is no evidence (clouddev reads about 30% CPU pressure on a normal day).

/** The machine faults read off a machine's own record (checkStrainOf): one excuse per run of failures (trigger-apply.ts). */
export const STRAIN_FAULT_KINDS: readonly MachineFaultKind[] = ['host_woke', 'host_starved'];
export const isStrainFault = (k: unknown): boolean => (STRAIN_FAULT_KINDS as readonly unknown[]).includes(k);
/** The faults the daemon reads off its own host: a check's `walnut` never reports one (noteFault, checkGatewayCall). */
export const isHostReadFault = (k: unknown): boolean => isStrainFault(k) || k === 'host_shell' || k === 'host_slow' || k === 'host_guard';

/** How long after a wake a failed check is still the wake's: the latest of 2026-12-21 came 3 min 5 s after it. */
export const HOST_WAKE_SETTLE_MS = 5 * 60_000;
/** When a check the machine failed this way runs again. */
export const STRAIN_RECHECK_MS = 3 * 60_000;

/** A span of a machine's record, epoch ms. */
export interface StrainSpan { start: number; end: number }

/** What a machine recorded of itself around a run (lib/sleep-ledger.ts, machine-starved-ledger.ts). */
export interface MachineRecord {
  /** Its sleeps that ended at or after the window's start. */
  sleeps: readonly StrainSpan[];
  /** Its wakes with no sleep before them (a dark wake that turned full), in the window. */
  wakes?: readonly number[];
  /** Spans its event loop starved: the server's (machine-starved-ledger.ts), or a Linux daemon's (host-starved.ts). */
  starved?: readonly StrainSpan[];
}

export type CheckStrain =
  | { kind: 'host_woke'; woke: { atMs: number; sleptMs: number } }
  | { kind: 'host_starved'; starved: StrainSpan };

/** Where the window a wake is looked for in begins, for a run from `fromMs` to `toMs`: the run's start, or HOST_WAKE_SETTLE_MS before its end. */
export function strainWindowStart(fromMs: number, toMs: number, settleMs = HOST_WAKE_SETTLE_MS): number {
  return Math.min(fromMs, toMs - settleMs);
}

/**
 * The machine's part in a run from `fromMs` to `toMs` that failed, from its own record, or null.
 * A wake counts when it came in [strainWindowStart, to]: the end of a sleep the run spanned or that came
 * before it, or a dark wake that turned full. The latest one is named, with its whole sleep.
 */
export function checkStrainOf(fromMs: number, toMs: number, record: MachineRecord, settleMs = HOST_WAKE_SETTLE_MS): CheckStrain | null {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return null;
  const since = strainWindowStart(fromMs, toMs, settleMs);
  const seen: Array<{ atMs: number; sleptMs: number }> = [
    // A sleep that overlaps the window: it woke at its end (after the run's end only by the clocks' skew).
    ...record.sleeps.filter((s) => s.end >= since && s.start <= toMs).map((s) => ({ atMs: s.end, sleptMs: s.end - s.start })),
    ...(record.wakes ?? []).filter((w) => w >= since && w <= toMs).map((atMs) => ({ atMs, sleptMs: 0 })),
  ];
  let woke: { atMs: number; sleptMs: number } | null = null;
  for (const w of seen) {
    if (!Number.isFinite(w.atMs)) continue;
    if (!woke || w.atMs > woke.atMs) woke = { atMs: w.atMs, sleptMs: Math.max(0, Math.round(w.sleptMs)) };
  }
  if (woke) return { kind: 'host_woke', woke };
  for (const s of record.starved ?? []) {
    if (s.end >= fromMs && s.start <= toMs) return { kind: 'host_starved', starved: { start: s.start, end: s.end } };
  }
  return null;
}

/**
 * How long after `nowMs` a run the machine failed this way runs again: STRAIN_RECHECK_MS, and never
 * inside the wake's window, so the re-run's result counts (a failure 1 min after a wake re-runs once the
 * 5 minutes are over, not at 4 min to be excused again).
 */
export function strainRecheckMs(nowMs: number, strain: CheckStrain): number {
  const windowEnd = strain.kind === 'host_woke' ? strain.woke.atMs + HOST_WAKE_SETTLE_MS + STRAIN_RECHECK_MARGIN_MS : 0;
  return Math.max(STRAIN_RECHECK_MS, windowEnd - nowMs);
}
/** A re-run comes this long after the wake's window ends. */
export const STRAIN_RECHECK_MARGIN_MS = 15_000;

/**
 * When a check runs next after a failed run: one cadence on, or sooner when the machine failed it by
 * sleeping or starving (strainRecheckMs) or by running no command at all (`hostShell`: STRAIN_RECHECK_MS).
 */
export function nextRunAfterError(nowMs: number, cadenceMs: number, strain: CheckStrain | null, hostShell = false): number {
  const soon = hostShell ? STRAIN_RECHECK_MS : strain ? strainRecheckMs(nowMs, strain) : cadenceMs;
  return nowMs + Math.min(cadenceMs, soon);
}

// ── A host that can run no command: every check on it fails, whatever its script ──
//
// 2026-12-22 22:38Z: a shell theme's 360-character warning got into the PATH of a dev host's daemon.
// `env` stops at a PATH entry it cannot stat (ENAMETOOLONG), so every script that starts with
// `#!/usr/bin/env bash` exited 126: 30 failures of 22 triggers in five minutes, each counted as its
// script's, and one trigger switched off. The exit code proves nothing by itself (a script with no
// execute bit exits 126 too), nor does the error's text. So after a failed run the daemon runs one
// trivial command itself, with the same env and the same spawn: when that fails too, the host is what
// is broken. `env` looks `sh` up in PATH the way a script's first line does; the shell's own lookup
// skips a bad entry and would have passed.

/** The control: it can fail only when the host cannot start a program by name. */
export const HOST_SHELL_CONTROL = 'env sh -c :';
/** Awake seconds the control gets. One that runs out of them proves nothing: a loaded host is slow, not broken (host_starved has its own record). */
export const HOST_SHELL_CONTROL_TIMEOUT_S = 10;

/** Why the control says the host runs no command, or null: it passed, or it never ran to its end (a stop, the spawn pool, its time limit), which proves nothing. */
export function hostShellFailure(control: CheckProcessResult): string | null {
  if (control.notRun || control.timedOut) return null;
  if (control.spawnError) return control.spawnError;
  // Ended by a signal: something stopped it.
  if (control.exitCode === null || control.exitCode === 0) return null;
  return [`exit ${control.exitCode}`, control.stderrTail.trim().slice(0, 200)].filter(Boolean).join(': ');
}

// ── A host too slow for its checks: many run out of their time limits together ──
//
// On an overloaded machine checks that take a second are killed at their 30 s limits, one after another.
// Counted as their scripts', each wakes a session to repair a script that is fine, which is more work for
// that machine, and five in a row switch the trigger off. No record of the machine says so on macOS
// (host_starved), and a load number is no evidence. What is: one slow script does not make another
// trigger's script slow, so when others are being stopped at their limits too, the cause is not in this
// one. The first two to fail have no company yet and count. It is an inference, so it ends: past
// HOST_SLOW_MAX_MS with no run that got to its end, a trigger's failures count again (three scripts broken
// for good would vouch for each other for ever), and meanwhile it runs no more often than after errors.

/** A check stopped at its own time limit, for no other known cause; it speaks for others until `untilMs`. */
export interface LimitKill { atMs: number; untilMs: number }
/** The least time one speaks for others: checks of different cadences, one overload. */
export const LIMIT_KILL_SPEAKS_MS = 10 * 60_000;
/** How many other triggers it takes: two, as one pair can share one slow source. */
export const LIMIT_KILLS_OTHERS = 2;
/** How long a trigger's failures in a row can be put down to a slow host. */
export const HOST_SLOW_MAX_MS = 6 * 60 * 60_000;

/** A kill at `atMs` speaks until its own next run should have ended, so checks 15 minutes apart still meet. */
export function limitKillOf(atMs: number, cadenceMs: number, timeoutSeconds: number): LimitKill {
  return { atMs, untilMs: atMs + Math.max(LIMIT_KILL_SPEAKS_MS, cadenceMs + 2 * timeoutSeconds * 1000) };
}

/** How many other armed triggers on this host were stopped at their limits and have not got through since. */
export function othersOutOfTime<T extends { limitKill?: LimitKill }>(armed: Iterable<T>, self: T, nowMs: number): number {
  let n = 0;
  for (const e of armed) if (e !== self && e.limitKill && e.limitKill.untilMs >= nowMs) n++;
  return n;
}

/** The host's 1-minute load and CPU count (TriggerCheckedEvent.load), or undefined if the OS says nothing usable. */
export function hostLoadOf(os: { loadavg: () => number[]; cpus: () => unknown[]; availableParallelism?: () => number; platform?: () => string }): { one: number; fifteen: number; cpus: number } | undefined {
  try {
    // Windows has no load average: os.loadavg() is always zeros there.
    if (typeof os.platform === 'function' && os.platform() === 'win32') return undefined;
    const [one, , fifteen] = os.loadavg();
    const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    return ok(one) && ok(fifteen) && cpus > 0 ? { one: Math.round(one * 10) / 10, fifteen: Math.round(fifteen * 10) / 10, cpus } : undefined;
  } catch {
    return undefined;
  }
}

/** A failed run whose fault was the machine's: it ran, and it is no strike against the script. */
export function applyMachineFault(state: TriggerHostState, nowMs: number): void {
  state.lastRunAtMs = nowMs;
}

export const CHECK_TOKEN_ENV = 'WALNUT_CHECK_TOKEN';
export const CHECK_SOCKET_ENV = 'WALNUT_CHECK_SOCKET';

/** The env a check run gets so its `walnut` calls carry its token to this daemon. */
export function checkCallerEnv(sid: string, gatewaySocket: string | undefined): Record<string, string> {
  return { [CHECK_TOKEN_ENV]: sid, ...(gatewaySocket ? { [CHECK_SOCKET_ENV]: gatewaySocket } : {}) };
}

/**
 * A check's gateway call as the daemon relays it: `external`, with `triggerCaller` on a
 * tools.call when the run is live. Anything the caller itself wrote there is dropped.
 * `local`: answered here, never relayed (op_card_record: a chat card for a session, and a
 * check is none; the server refuses it, which only made noise).
 * `report`: the check's own `walnut` telling of a call Walnut refused as written
 * (check-call-report.ts CHECK_CALL_REFUSED_OP): relayed as the check's, but its answer is no answer
 * of the run's calls, so it never clears a machine fault the run met (noteAnswer).
 */
export function checkGatewayCall(
  op: string, args: Record<string, unknown>, caller: CheckCaller | null,
): { local: true; fault?: MachineFaultKind | null } | { local: false; args: Record<string, unknown>; report?: true } {
  const { triggerCaller: _forged, ...rest } = args;
  if (isCardRecordCall(op, rest)) return { local: true };
  if (op === 'tools.call' && rest.name === CHECK_FAULT_OP) {
    const kind = rest.args && typeof rest.args === 'object' ? (rest.args as { kind?: unknown }).kind : undefined;
    // A fault the daemon reads off its own host (host_woke, host_starved, host_shell) is never a script's to claim.
    return { local: true, ...(isMachineFaultKind(kind) && !isHostReadFault(kind) ? { fault: kind } : kind === null ? { fault: null } : {}) };
  }
  const report = op === 'tools.call' && rest.name === CHECK_CALL_REFUSED_OP ? { report: true as const } : {};
  if (op !== 'tools.call' || !caller) return { local: false, args: rest, ...report };
  return { local: false, args: { ...rest, triggerCaller: { kind: caller.kind, id: caller.id } }, ...report };
}

/** Every gateway call: the caller may never write `triggerCaller` itself. */
export function withoutTriggerCaller(args: Record<string, unknown>): Record<string, unknown> {
  if (!('triggerCaller' in args)) return args;
  const { triggerCaller: _forged, ...rest } = args;
  return rest;
}

/**
 * Run `sh -c <run>` in its own process group with the stdin payload, a hard
 * deadline, and a stdout cap. The group kill is what makes the deadline real:
 * `sh -c "curl ... | jq"` is three processes, and killing only the shell would
 * leave the pipeline running until it noticed the closed pipe.
 */
export function runCheckProcess(
  spec: TriggerCheckSpec,
  stdinJson: string,
  opts: {
    env?: NodeJS.ProcessEnv;
    nowMs?: () => number;
    /** The daemon's own `walnut` dir, put first on PATH for a plugin template's command (templateCheckPath). */
    templateShimDir?: string;
    /** Put that dir first for every check, not only a template's: a service set's daemon (templateCheckEnv). */
    walnutFirst?: boolean;
    /** Final spawn gate, read synchronously right before the spawn: false = nothing starts. */
    maySpawn?: () => boolean;
    /** Aborting it ends this check's own process group the way its deadline does (killGroup). */
    signal?: AbortSignal;
    /** The live check pids: each joins at its spawn and leaves only at its real 'close', never at the settle timer. */
    children?: Set<number>;
    /** How the check starts and the env `env` is laid over: the daemon runtime's own; default node's spawn and process.env. */
    childProcess?: ChildProcessUse<'spawn'>;
    /** Off the loop: counts this check while its start waits on the pool's thread (startDueChecks reads it). */
    startsWaiting?: { n: number };
    /** Off the loop: told once its start is over (it runs, or it never will). */
    onStarted?: () => void;
    /** Off the loop: the line its start waits in (default CHECK_START_LINE). A machine's guards take one of their own (host-guards-core.ts). */
    startLine?: string;
    /** Settle this long after its shell exited though a child it left still holds the output; default: only at the real end. */
    exitGraceMs?: number;
  } = {},
): Promise<CheckProcessResult> {
  // A monotonic clock: a machine asleep mid-check does not count as check time (2026-12-14: a Mac
  // that slept read 558 to 1046 s on a check with a 180 s limit; the kill timer, also monotonic,
  // never fired). Date.now() jumps over the sleep; performance.now() does not, on macOS or Linux.
  const now = opts.nowMs ?? (() => performance.now());
  // Off the loop, from the child's real start (its 'spawn'): a wait for its turn on the pool's thread
  // is never the script's time, as node's spawn returned before the deadline was armed.
  let startedAt = now();
  const timeoutMs = clampTimeoutSeconds(spec.timeoutSeconds) * 1000;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let stdoutOverflow = false;
    let timedOut = false;
    let settled = false;
    let stopTimer: () => void = () => {};
    let stopSettleTimer: () => void = () => {};
    // Pipe reads split at arbitrary byte offsets, so a multi-byte character can
    // straddle two chunks; decoding per chunk would turn it into U+FFFD and fail
    // the JSON parse of an otherwise valid line.
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    const finish = (partial: Partial<CheckProcessResult>) => {
      if (settled) return;
      settled = true;
      stopTimer();
      stopSettleTimer();
      resolve({
        exitCode: null,
        signal: null,
        stdout,
        stderrTail: tailChars(stderr, CHECK_STDERR_TAIL),
        timedOut,
        stdoutOverflow,
        durationMs: Math.max(0, Math.round(now() - startedAt)),
        ...partial,
      });
    };

    // Nothing between this gate and the spawn awaits.
    if ((opts.maySpawn && !opts.maySpawn()) || opts.signal?.aborted) {
      resolve({
        exitCode: null, signal: null, stdout: '', stderrTail: '', timedOut: false, stdoutOverflow: false,
        durationMs: 0, spawnError: 'check not started: this host\'s Walnut server is stopping',
      });
      return;
    }
    let child: OffLoopChild;
    try {
      // Started off the event loop where the runtime can (daemon-child-spawn.ts offLoop): its pid comes at 'spawn'.
      const options: OffLoopSpawnOptions = {
        cwd: spec.cwd || undefined,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: templateCheckEnv(spec.run, { ...(opts.childProcess?.env ?? process.env), ...(opts.env ?? {}) }, opts.templateShimDir, opts.walnutFirst === true),
        ...(opts.childProcess?.spawn ? { offLoop: true as const, offLoopLine: opts.startLine ?? CHECK_START_LINE } : {}),
      };
      child = (opts.childProcess?.spawn ?? spawn)('/bin/sh', ['-c', spec.run], options) as OffLoopChild;
    } catch (err) {
      resolve({
        exitCode: null, signal: null, stdout: '', stderrTail: '', timedOut: false, stdoutOverflow: false,
        durationMs: 0, spawnError: `could not start check: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    // Only ever the child's own group: a pid of 0/-1/1 would broadcast. One started off the loop is
    // signalled by the pool's thread, which knows its pid first (and calls off a start still queued).
    const started = offLoopStart(child);
    const killGroup = () => {
      if (started && child.killGroup) { try { child.killGroup('SIGKILL'); } catch { /* gone */ } return; }
      const pid = child.pid;
      if (typeof pid !== 'number' || pid <= 1) return;
      try { process.kill(-pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
    };
    let childPid: number | null = null;
    const onAbort = () => { killGroup(); };
    // Off the loop the abort reaches it from the call on, its start still queued too.
    if (opts.signal && started) opts.signal.addEventListener('abort', onAbort, { once: true });
    const gone = () => {
      if (childPid !== null) opts.children?.delete(childPid);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    /** The child runs (pid): it joins the live pids, and its deadline runs from now. */
    const running = (pid: number | undefined) => {
      if (settled) return;
      if (typeof pid === 'number' && pid > 1) {
        childPid = pid;
        opts.children?.add(pid);
        if (opts.signal && !started) opts.signal.addEventListener('abort', onAbort, { once: true });
      }
      startedAt = now();
      stopSettleTimer();
      // Awake time, not wall time: a sleep mid-check is not the script's slowness.
      stopTimer = startAwakeDeadline(timeoutMs, () => {
        timedOut = true;
        killGroup();
      });
      // The kill normally produces 'close' within milliseconds; when it does not,
      // this settles the run anyway so the trigger can tick again.
      stopSettleTimer = startAwakeDeadline(timeoutMs + CHECK_SETTLE_GRACE_MS, () => {
        timedOut = true;
        finish({ exitCode: null, signal: 'SIGKILL' });
      });
    };
    if (!started) running(child.pid);
    else {
      // Counted as waiting for its start until it is over, once, whichever way it ends.
      let waitOver = false;
      const startOver = () => {
        if (waitOver) return;
        waitOver = true;
        if (opts.startsWaiting) opts.startsWaiting.n--;
        try { opts.onStarted?.(); } catch { /* the caller's own */ }
      };
      if (opts.startsWaiting) opts.startsWaiting.n++;
      // A start that never comes (a stalled pool thread) is called off and ends as not run, as late as
      // a run of the full timeout would have settled (CHECK_START_WAIT_MIN_MS at least), so the
      // trigger ticks again.
      stopSettleTimer = startAwakeDeadline(Math.max(timeoutMs + CHECK_SETTLE_GRACE_MS, CHECK_START_WAIT_MIN_MS), () => {
        // Told to the pool first: a few of these in a row with no progress of its thread and it is
        // not trusted (spawn-pool.ts POOL_OVERDUE_TO_TRIP), so the next checks start on this thread.
        try { child.startOverdue?.(); } catch { /* the pool's own */ }
        killGroup();
        if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        finish({ spawnError: 'check not started: its start did not come in time', notRun: true, startOverdue: true });
        startOver();
      });
      void started.then((outcome) => {
        if ('pid' in outcome) running(outcome.pid);
        else if (!settled) {
          // It never ran: called off while it waited its turn, or the pool could not start it.
          if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
          finish({ spawnError: `check not started: ${outcome.error.message}`, notRun: true });
        }
        startOver();
      });
    }

    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      const msg = code === 'ENOENT' && spec.cwd
        ? `cwd does not exist: ${spec.cwd}`
        : `could not start check: ${err.message}`;
      // A spawn that failed has no process; one that started leaves at its 'close'.
      if (childPid === null) gone();
      // The pool's thread ended or closed under it: this host's process manager, not the script.
      finish({ spawnError: msg, ...(isPoolError(code) ? { notRun: true as const } : {}) });
    });
    child.stdout?.on('data', (buf: Buffer) => {
      if (stdoutOverflow) return;
      stdout += outDecoder.write(buf);
      if (stdout.length > CHECK_STDOUT_CAP) {
        stdoutOverflow = true;
        stdout = stdout.slice(0, CHECK_STDOUT_CAP);
        killGroup();
      }
    });
    child.stderr?.on('data', (buf: Buffer) => {
      stderr = (stderr + errDecoder.write(buf)).slice(-CHECK_STDERR_TAIL * 2);
    });
    if (opts.exitGraceMs !== undefined) {
      child.on('exit', (code, signal) => {
        setTimeout(() => {
          finish({ exitCode: code, signal });
          // A child it left behind may hold the pipes for hours: this process lets go of them.
          gone();
          child.stdout?.destroy();
          child.stderr?.destroy();
        }, opts.exitGraceMs).unref?.();
      });
    }
    child.on('close', (code, signal) => {
      gone();
      if (!stdoutOverflow) stdout += outDecoder.end();
      stderr = (stderr + errDecoder.end()).slice(-CHECK_STDERR_TAIL * 2);
      // Closed with no start (off the loop, called off while it waited its turn): it never ran.
      finish({ exitCode: code, signal, ...(started && childPid === null ? { notRun: true as const } : {}) });
    });

    if (child.stdin) {
      child.stdin.on('error', () => { /* script closed stdin early; harmless */ });
      child.stdin.end(stdinJson);
    }
  });
}

// ── Validation of a pushed set (the daemon trusts nothing it did not check) ──

/**
 * Fingerprint of an armed set, sorted by id so a reordered push is not a change.
 * The daemon persists `triggers.json` only when this moves (the `hooks.configure`
 * hash-skip precedent), except the server sends no hash for triggers, so the
 * daemon computes its own over the VALIDATED defs (what it would actually write).
 */
export function triggersSetHash(defs: TriggerDef[]): string {
  const sorted = [...defs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const canonical = sorted.map((d) => [
    d.id, d.name, d.everyMs,
    ...(d.check ? [d.check.run, d.check.cwd ?? '', d.check.timeoutSeconds ?? 0] : ['clock', d.clock ? clockSpecKey(d.clock) : '', 0]),
    d.limits?.maxFiresPerDay ?? -1,
    // Appended only when present, so a set without host delivery keeps the hash
    // it always had and an upgrade does not rewrite every triggers.json.
    ...(d.deliver ? [d.deliver.home, d.deliver.taskId, d.deliver.prompt] : []),
    ...(d.start ? ['start', clockStartKey(d.start)] : []),
    ...(d.takesUnreadable ? ['unreadable'] : []),
    ...signInsKey(d.signIns),
  ]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 12);
}

/**
 * The name a server gives the set it pushes (`pushHash`, triggers-probe-v1): the defs as they
 * go on the wire, sorted by id (trigger-push.ts compileTriggerDefs). A daemon computes it over a
 * set a delta made to prove it is the set the server named.
 */
export function triggerPushHash(defs: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(defs)).digest('hex').slice(0, 16);
}

/** At most this many defs in one delta's `put` or `drop`; a larger change goes as the whole set. */
export const TRIGGERS_DELTA_MAX = 2000;

/**
 * triggers-delta-v1: `triggers.configure {delta: {base, put, drop}, pushHash}` names the set the
 * daemon holds (`base`), the defs that are new or changed (`put`, whole defs) and the ids gone
 * (`drop`). The set it makes, sorted by id, or null when the delta is malformed or does not make
 * the set named `pushHash` (the daemon then answers `held: false` and the whole set comes).
 * 2026-11-20: a change of one of 109 triggers sent all of them (about 118 KB) up a link that an
 * SSH relay ends every few MB carried up.
 */
export function applyTriggersDelta(held: readonly unknown[], delta: unknown, pushHash: string): unknown[] | null {
  if (!delta || typeof delta !== 'object') return null;
  const { put, drop } = delta as { put?: unknown; drop?: unknown };
  if (!Array.isArray(put) || !Array.isArray(drop) || put.length > TRIGGERS_DELTA_MAX || drop.length > TRIGGERS_DELTA_MAX) return null;
  const idOf = (def: unknown): string | null =>
    def && typeof def === 'object' && typeof (def as { id?: unknown }).id === 'string' ? (def as { id: string }).id : null;
  const byId = new Map<string, unknown>();
  for (const def of held) {
    const id = idOf(def);
    if (id === null) return null;
    byId.set(id, def);
  }
  for (const id of drop) {
    if (typeof id !== 'string') return null;
    byId.delete(id);
  }
  for (const def of put) {
    const id = idOf(def);
    if (id === null) return null;
    byId.set(id, def);
  }
  const set = [...byId.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, def]) => def);
  return triggerPushHash(set) === pushHash ? set : null;
}

/**
 * The state file name for a trigger id. Ids are server-generated, so a `/` or a
 * `..` in one must never reach the filesystem: unsafe characters collapse to `_`
 * and a hash tail keeps two different ids from colliding on one file.
 */
export function triggerStateFileName(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 100);
  if (safe === id) return `${id}.json`;
  return `${safe}-${createHash('sha256').update(id).digest('hex').slice(0, 8)}.json`;
}

/**
 * Head/tail slices that never keep half an astral character.
 *
 * All three call sites below persist their result: the truncated `input` rides a
 * PendingFire into the daemon's trigger-state JSON and across the wire, and the
 * stderr tail lands in the job state, a notification body and the logs. A lone
 * surrogate in a JSON file is what makes a strict reader reject the WHOLE file,
 * which has cost this repo an incident before.
 */
export function headChars(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** The tail, which can instead START on the low half of a pair. */
export function tailChars(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const first = cut.charCodeAt(0);
  return first >= 0xdc00 && first <= 0xdfff ? cut.slice(1) : cut;
}

export function validateTriggerDef(raw: unknown): { ok: true; def: TriggerDef } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'trigger must be an object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return { ok: false, error: 'trigger.id is required' };
  if (r.clock !== undefined) return validateClockDef(r as Record<string, unknown> & { id: string });
  if (typeof r.everyMs !== 'number' || !Number.isFinite(r.everyMs) || r.everyMs < MIN_EVERY_MS) {
    return { ok: false, error: `trigger ${r.id}: everyMs must be a number >= ${MIN_EVERY_MS}` };
  }
  const check = r.check && typeof r.check === 'object' ? (r.check as Record<string, unknown>) : null;
  if (!check || typeof check.run !== 'string' || !check.run.trim()) {
    return { ok: false, error: `trigger ${r.id}: check.run is required` };
  }
  const limits = r.limits && typeof r.limits === 'object' ? (r.limits as Record<string, unknown>) : {};
  // A cap of 0 never crosses the wire: it reads as either "no fires" or "no
  // limit", and daemons before the budget refuse it. The server sends a stored 0
  // ("no limit") as FIRE_BUDGET_UNLIMITED (trigger-push.ts) and omits the field
  // for the default. Refused here so a bad push fails loudly instead of guessing.
  if (typeof limits.maxFiresPerDay === 'number' && Math.floor(limits.maxFiresPerDay) < 1) {
    return { ok: false, error: `trigger ${r.id}: limits.maxFiresPerDay must be at least 1 (omit it for the default of ${MAX_FIRES_PER_DAY_DEFAULT})` };
  }
  // A malformed `deliver` only costs host delivery for this trigger, never the
  // whole push: polling and server delivery work without it.
  const deliver = deliverSpecOf(r.deliver);
  // Malformed sign-ins cost only the sign-in reading, never the def (trigger-sign-in-core.ts).
  const signIns = r.takesUnreadable === true ? validateSignIns(r.signIns) : undefined;
  return {
    ok: true,
    def: {
      id: r.id,
      name: typeof r.name === 'string' && r.name.trim() ? r.name : r.id,
      everyMs: Math.floor(r.everyMs),
      check: {
        run: check.run,
        ...(typeof check.cwd === 'string' && check.cwd ? { cwd: check.cwd } : {}),
        timeoutSeconds: clampTimeoutSeconds(check.timeoutSeconds),
      },
      ...(typeof limits.maxFiresPerDay === 'number'
        ? { limits: { maxFiresPerDay: Math.floor(limits.maxFiresPerDay) } }
        : {}),
      ...(deliver ? { deliver } : {}),
      ...(r.takesUnreadable === true ? { takesUnreadable: true as const } : {}),
      ...(signIns ? { signIns } : {}),
    },
  };
}

/** A def of a pushed set the daemon could not take: the rest of the set is armed without it. */
export interface RefusedTriggerDef {
  id?: string;
  error: string;
}

/**
 * Every def of a pushed set, one by one: a def this daemon cannot take is refused
 * alone (named in the configure reply), so one bad routine never keeps the rest
 * of a host's triggers and clocks from landing. A repeated id keeps its first def.
 */
export function validateTriggerSet(raw: readonly unknown[]): { defs: TriggerDef[]; refused: RefusedTriggerDef[] } {
  const defs: TriggerDef[] = [];
  const refused: RefusedTriggerDef[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const id = entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string'
      ? (entry as { id: string }).id : undefined;
    const parsed = validateTriggerDef(entry);
    if (!parsed.ok) { refused.push({ ...(id ? { id } : {}), error: parsed.error }); continue; }
    if (seen.has(parsed.def.id)) { refused.push({ id: parsed.def.id, error: `duplicate trigger id ${parsed.def.id}` }); continue; }
    seen.add(parsed.def.id);
    defs.push(parsed.def);
  }
  return { defs, refused };
}

/** A clock routine's def: no check, and no fire budget (its schedule is its limit). */
function validateClockDef(r: Record<string, unknown> & { id: string }): { ok: true; def: TriggerDef } | { ok: false; error: string } {
  if (r.check !== undefined) return { ok: false, error: `trigger ${r.id}: a def carries a check or a clock, not both` };
  const clock = validateClockSpec(r.clock);
  if (!clock.ok) return { ok: false, error: `trigger ${r.id}: ${clock.error}` };
  const deliver = deliverSpecOf(r.deliver);
  // A malformed start only costs the host start (the run waits for the server, as
  // before), never the clock. A routine that delivers into a session starts none.
  const start = !deliver && r.start !== undefined ? validateClockStartSpec(r.start) : null;
  return {
    ok: true,
    def: {
      id: r.id,
      name: typeof r.name === 'string' && r.name.trim() ? r.name : r.id,
      everyMs: typeof r.everyMs === 'number' && Number.isFinite(r.everyMs) ? Math.floor(r.everyMs) : 0,
      clock: clock.spec,
      ...(deliver ? { deliver } : {}),
      ...(start && start.ok ? { start: start.spec } : {}),
    },
  };
}

function deliverSpecOf(raw: unknown): TriggerDeliverSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  if (typeof d.home !== 'string' || !d.home || typeof d.taskId !== 'string' || !d.taskId.trim()) return undefined;
  if (typeof d.prompt !== 'string' || !d.prompt.trim() || d.prompt.length > DELIVER_PROMPT_MAX) return undefined;
  return { home: d.home, taskId: d.taskId.trim(), prompt: d.prompt };
}

// ── `walnut trigger-check`: the stored command of a plugin trigger template ──
//
// Both CLIs run it: the hub CLI (gateway first, HTTP when there is no daemon
// socket) and the daemon's own `walnut` (a host with no installed CLI). They
// share the input, the reading of a failure and the answer to it, so the same
// failure means the same thing whichever ran.

/** The key that marks a cursor kept while Walnut could not run the check. */
const PENDING_KEY = '__walnutPending';

/**
 * How long a check may go unanswered before it counts as an error. Walnut being
 * down (a deploy, a restart) or a companion leading is long; a template that is
 * not registered (its plugin still loading, or reloading after an account
 * change) is shorter, since a removed plugin should reach the user soon.
 */
export const TEMPLATE_WAIT_GRACE_MS = { unreachable: 2 * 3_600_000, missing: 30 * 60_000 } as const;

export type TemplateCheckFailure = 'unreachable' | 'missing' | 'error';

interface PendingMark { since: string; reason: string }

export interface TemplateCheckInput {
  state: unknown;
  lastFireAt: string | null;
  now: string;
  /** Set while earlier runs could not reach the check: since when, and why. */
  pending?: PendingMark;
}

/** The trigger input the daemon wrote on stdin (an empty one when it is not JSON), the plugin's own cursor unwrapped. */
export function templateCheckInput(text: string, nowIso: string): TemplateCheckInput {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text || '{}') as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch { /* an empty input below */ }
  let state: unknown = raw.state ?? null;
  let pending: PendingMark | undefined;
  if (state && typeof state === 'object' && PENDING_KEY in (state as Record<string, unknown>)) {
    const mark = (state as Record<string, unknown>)[PENDING_KEY] as Partial<PendingMark> | null;
    if (mark && typeof mark.since === 'string') pending = { since: mark.since, reason: String(mark.reason ?? '') };
    state = (state as Record<string, unknown>).state ?? null;
  }
  return {
    state,
    lastFireAt: typeof raw.lastFireAt === 'string' ? raw.lastFireAt : null,
    now: typeof raw.now === 'string' ? raw.now : nowIso,
    ...(pending ? { pending } : {}),
  };
}

/** The input as the plugin's check sees it: no Walnut bookkeeping. */
export function templateCheckRequestInput(input: TemplateCheckInput): { state: unknown; lastFireAt: string | null; now: string } {
  return { state: input.state, lastFireAt: input.lastFireAt, now: input.now };
}

/** What a failed HTTP answer from the check route means. */
export function classifyTemplateHttp(status: number, code: string): TemplateCheckFailure {
  if (status === 503 || (status === 502 && code !== 'plugin_error')) return 'unreachable';
  if (status === 404 && code === 'not_found') return 'missing';
  return 'error';
}

/** What a failed gateway answer means (the op executor writes "Walnut API error (<code>): …"). */
export function classifyTemplateGateway(code: string, message: string): TemplateCheckFailure {
  if (code === 'hub_unreachable' || code === 'hub_timeout') return 'unreachable';
  if (/Walnut server not running/.test(message)) return 'unreachable';
  const api = /Walnut API error \(([a-z_0-9]+)\)/.exec(message)?.[1];
  if (api === 'unavailable' || api === 'bridge_offline' || api === '503' || api === '502') return 'unreachable';
  if (api === 'not_found') return 'missing';
  return 'error';
}

/**
 * The run's answer when Walnut could not run the check: a quiet line that keeps
 * the plugin's cursor and remembers since when, so the next check picks up where
 * this one would have. Five errors in a row stop a trigger, and a deploy restarts
 * Walnut for a minute, so a short gap must not count. A gap past its grace is an
 * error from then on, so a trigger that cannot work does not look healthy forever.
 */
export function templateCheckGap(
  input: TemplateCheckInput,
  failure: 'unreachable' | 'missing',
  reason: string,
  nowMs = Date.now(),
): { line: string } | { error: string } {
  const since = input.pending?.since ?? new Date(nowMs).toISOString();
  const waited = nowMs - (Date.parse(since) || nowMs);
  if (waited > TEMPLATE_WAIT_GRACE_MS[failure]) {
    const minutes = Math.round(waited / 60_000);
    return { error: `this check has not run for ${minutes} minutes: ${reason}` };
  }
  // Said as a read that did not happen (trigger-unreadable-core.ts), never as nothing new; an older daemon reads it as quiet.
  return { line: JSON.stringify({
    fire: false, unreadable: `Walnut could not run this check: ${reason.slice(0, 200)}`,
    state: { [PENDING_KEY]: { since, reason: reason.slice(0, 300) }, state: input.state },
  }) };
}

/**
 * How long the CLI waits for the check's answer: the daemon kills the whole
 * command at 30s, and starting this process already took part of that.
 */
export function templateCheckReplyMs(sinceStartMs: number): number {
  // An integer: AbortSignal.timeout and setTimeout refuse a fraction (performance.now() is one).
  return Math.max(5_000, 27_000 - Math.ceil(Math.max(0, sinceStartMs)));
}
