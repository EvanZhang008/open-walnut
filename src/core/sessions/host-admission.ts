/**
 * Each host's slots for automatic starts. How much can run at once depends on the host, so the
 * limit is per host and automatic starts are assigned by each host's room. Only automatic starts
 * are limited, never one a person makes by hand. There is no cap on running subtasks per
 * lead, because that would hold starts in the queue while hosts sit idle. A start no host has
 * room for throws here; task-start.ts records an explicit capacity wait for an unpinned
 * agent start, while a named host or folder keeps the hosts_full refusal.
 *
 * A start is admitted on the host it will run on once placement chose it and before anything is
 * set up there (start-placement.ts), while that host has room: a free slot (hosts/placement.ts
 * hostSlots), memory left, and load under twice its cap (judgeHost `full`; the load caps alone
 * only steer placement to another host). An admitted start holds its slot until its session runs
 * or fails, so ten starts in one turn take ten slots, not one each of the same free slot.
 * Admissions on one host run one at a time.
 *
 * Who is limited: an automatic start only, that is a worker session's task_start or
 * task_create, the run of a start an older Walnut queued (start-queue.ts), the org's own start of a mail
 * router (org-autostart.ts), and a routine's run
 * (routines/run-start-deps.ts). Never the session of Main or of a lead (`org_role`), whoever starts it: the
 * user talks to it and its team waits on it, so a host its workers filled must not keep it out. A person's start (the
 * board, the phone, a chat), a Personal AI ask's, a start that quotes the user's words
 * (`user_request`), and Walnut's own moves (an engine switch, a transfer, a recovery, a mail
 * router's idle start of itself or of its receiver) start at once. Not limited either: a start that continues a task's conversation (a message, no new
 * session), and `walnut start` typed in a shell (no caller session: it reads as a person's).
 * The org's Retry and Start now on a queued start are a person's clicks: they never wait. A
 * worker's start fails with HostsFullError, which its caller reads (the agent's tool answer); a routine's run asks again here for up to a
 * minute, inside its trigger's delivery, and fails retryable after (routines/run-start-deps.ts).
 */

import type { HostLoadView } from '../hosts/host-loads.js';
import type { Task } from '../types.js';
import { isServerStopping } from '../server-stopping.js';
import { thisHostKey } from './session-row-owner.js';

export const LOCAL_HOST = '__local__';

/**
 * Why an automatic start is not admitted while this server stops: its links are closing, so it could
 * only fail, and a host whose load can no longer be read looks like one with room. It waits in the
 * queue and the next server starts it (2026-12-30: a restart failed four queued starts in a second).
 */
export const SERVER_STOPPING_REASON = 'asked while Walnut was restarting';

/**
 * Walnut's own moves of work that already runs: they need their session now. `router-runtime` is a
 * mail router's idle start of itself or of the task an item was routed to: no turn of its own, and
 * the delivery right after it fails when it is left waiting (a routed mail's new task that is
 * queued for a slot leaves its brief with no receiver, and the route fails for good).
 */
const OWN_MOVES: ReadonlySet<string> = new Set(['engine-switch', 'transfer', 'auto-recover', 'recovery', 'restart', 'folder-gone', 'router-runtime']);

/** Is `source` one of Walnut's own moves (OWN_MOVES)? A paced resume reads the same list (resume-pace.ts). */
export function isOwnMove(source: string): boolean {
  return OWN_MOVES.has(source);
}

/** Starts admitted per host and not settled yet (task ids). */
const admitted = new Map<string, Set<string>>();
/** Starts that settled and are still counted until then (ms): their record may not say running yet. */
const held = new Map<string, Map<string, number>>();
/** Slots kept for a task's own next start (its workspace is being made): that start takes its slot over. */
const keptForNext = new Map<string, Map<string, number>>();
let locks = new Map<string, Promise<void>>();

function hostKey(host: string | undefined | null): string {
  return !host || host === 'local' ? LOCAL_HOST : host;
}

/**
 * The tasks whose starts hold a slot on `host` (admitted, or settled and still held). Placement
 * counts them with the host's sessions in a turn, once per task (hosts/placement.ts hostLoads).
 */
export function slotHoldersOn(host: string | undefined | null): string[] {
  const key = hostKey(host);
  const now = Date.now();
  const out = new Set(admitted.get(key) ?? []);
  for (const h of [held.get(key), keptForNext.get(key)]) {
    for (const [id, until] of h ?? []) {
      if (until > now) out.add(id);
      else h!.delete(id);
    }
  }
  return [...out];
}

/**
 * Count a started session's slot on `host` for `ms` under its task: a start admitted before its
 * task existed (a routine's new run) hands its slot on to the task it made.
 */
export function holdSlotFor(host: string | undefined | null, taskId: string, ms: number): void {
  const key = hostKey(host);
  const h = held.get(key) ?? new Map<string, number>();
  h.set(taskId, Math.max(h.get(taskId) ?? 0, Date.now() + ms));
  held.set(key, h);
}

/** How many slots on `host` starts hold (tests read it). */
export function startsAdmittedOn(host: string | undefined | null): number {
  return slotHoldersOn(host).length;
}

export interface HostsFullDetail {
  taskId: string;
  /** Where it will run once there is room. */
  host: string;
  /** That host's name as the user reads it ("this Mac", a host's label). */
  label?: string;
  /** Why its host has no room, in words that stay the same while it waits ("all 24 slots taken"). */
  reason: string;
  /** The tasks whose sessions are in a turn there, and its slots (the answer's `queued.running` / `cap`). */
  running?: string[];
  cap?: number;
  /** When its live session limit is what is full: its live processes, the ones that must stay, and the limit (sessions/live-sessions.ts). */
  live?: { live: number; pinned: number; limit: number };
  /** Why it stays on that host: placement's own words, or that the start keeps its host (task-start.ts). */
  placement?: string;
}

/** Admission refused; the start layer either records a capacity wait or returns this refusal. */
export class HostsFullError extends Error {
  readonly statusCode = 409;
  readonly code = 'hosts_full';
  constructor(message: string, readonly detail: HostsFullDetail) {
    super(message);
    this.name = 'HostsFullError';
  }
}

/** Whether a start waits for a free slot: see the header. `started`: the task it starts, where that is known. */
export async function isAutomaticStart(
  p: { callerSid?: string; source?: string; userRequest?: string; ownMove?: boolean; byPerson?: boolean }, started?: Pick<Task, 'org_role'>,
): Promise<boolean> {
  if (started?.org_role === 'main' || started?.org_role === 'lead') return false;
  // `byPerson`: a person's click that runs through an automatic path (the Org page's Retry, Start now on a queued start).
  if (p.userRequest?.trim() || p.ownMove || p.byPerson) return false;
  if (p.source && OWN_MOVES.has(p.source)) return false;
  const { START_QUEUE_SOURCE } = await import('./start-queue.js');
  if (p.source === START_QUEUE_SOURCE) return true;
  const { ORG_START_SOURCE } = await import('../org/org-autostart.js');
  if (p.source === ORG_START_SOURCE) return true;
  if (!p.callerSid?.trim()) return false;
  const { resolveCallerPlacement } = await import('./caller-placement.js');
  const caller = await resolveCallerPlacement(p.callerSid).catch(() => ({ kind: 'unknown' as const }));
  return caller.kind === 'worker';
}

/** Test seam: the view of one host (placement's hostLoads by default). */
type HostView = (host: string) => Promise<HostLoadView | undefined>;
let viewOf: HostView | null = null;
export function __setHostViewForTesting(v: HostView | null): void { viewOf = v; }
export function __resetHostAdmissionForTesting(): void { admitted.clear(); held.clear(); keptForNext.clear(); locks = new Map(); }

/** One host's room as admission judges it (tests set it), for a caller that only asks. */
export function roomView(host: string): Promise<HostLoadView | undefined> { return view(hostKey(host)); }

async function view(host: string): Promise<HostLoadView | undefined> {
  if (viewOf) return viewOf(host);
  const { hostLoads } = await import('../hosts/host-loads.js');
  return (await hostLoads({ hosts: [host] }).catch(() => []))[0];
}

/** Why a host has no room, with no live numbers, so a waiting entry keeps the same words. */
export function fullReason(v: Pick<HostLoadView, 'fullReasons'>): string {
  return v.fullReasons.join(', ');
}

/** Room for an automatic start: not full (a host whose load is unknown is full only by its slots). */
export function hasRoom(v: Pick<HostLoadView, 'full'>): boolean {
  return !v.full;
}

async function runningOn(key: string): Promise<string[]> {
  const { getActiveSessionsByHost } = await import('../session-tracker.js');
  const active = await getActiveSessionsByHost().catch(() => ({} as Record<string, { taskId?: string; claudeSessionId: string }[]>));
  // In a turn only, as the slots count them (hosts/placement.ts hostLoads).
  const runner = await import('../../providers/claude-code-session.js').then((m) => m.sessionRunner).catch(() => null);
  return (active[key === LOCAL_HOST ? 'local' : key] ?? []).filter((s) => runner?.isInTurn(s.claudeSessionId) !== false)
    .map((s) => s.taskId ?? '').filter(Boolean);
}

/** How often, and how long, a start with no queue to wait in asks again for room. */
export const WAIT_STEP_MS = 15_000;
export const WAIT_MAX_MS = 30 * 60_000;

/**
 * Admit one start on `host`, or throw HostsFullError when it is automatic and the host has
 * no room. Returns the release to call once the start has settled (spawned or failed).
 * `replay`: the start queue's own start (it is the one that waited). `waitMs`: ask again
 * every WAIT_STEP_MS until room or that long has passed.
 */
export async function admitHostStart(
  taskId: string, host: string | undefined | null, opts: AdmitOpts & { waitMs?: number },
): Promise<ReleaseSlot> {
  const waitMs = opts.waitMs ?? 0;
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await admitOnce(taskId, host, opts);
    } catch (err) {
      if (!(err instanceof HostsFullError)) throw err;
      if (Date.now() + waitStepMs > until) {
        if (waitMs <= 0) throw err;
        // It waited and gave up: say so, not that it waits.
        throw new HostsFullError(`Not started: ${err.detail.label ?? err.detail.host} had no room for ${waitWords(waitMs)} (${err.detail.reason}).`, err.detail);
      }
      await new Promise((r) => setTimeout(r, waitStepMs));
    }
  }
}

/** "30 minutes", "45 seconds". */
export function waitWords(ms: number): string {
  const [n, unit] = ms >= 60_000 ? [Math.round(ms / 60_000), 'minute'] : [Math.max(1, Math.round(ms / 1000)), 'second'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** Give an admitted slot back, or keep it `holdMs` longer: for the session it started, or `forNext`, until this task's next start takes it. */
export type ReleaseSlot = (holdMs?: number, forNext?: boolean) => void;

/** `automatic`: held to the host's room. */
interface AdmitOpts { automatic: boolean; respectWaiting?: boolean; routine?: boolean }
let waitStepMs = WAIT_STEP_MS;
export function __setWaitStepForTesting(ms: number | null): void { waitStepMs = ms ?? WAIT_STEP_MS; }

/** Does `named` (a host as the leader's records name it) mean the machine this server calls `host`? */
export function meansHost(named: string | null | undefined, host: string): boolean {
  if (!named) return false;
  // On a host's own server that host is '__local__', and the leader's '__local__' is another machine.
  const own = thisHostKey();
  return own && host === LOCAL_HOST ? named === own : named === host;
}

export const EARLIER_STARTS_REASON = 'earlier automatic starts are waiting for a free slot';

/** Is a start that can run in the queue for a slot on `key`, one that `counts`? It goes before the one that asks. */
export async function queuedStartFirst(key: string, counts: (t: Task) => boolean): Promise<boolean> {
  const [{ taskStoreSnapshot }, { tasksByIdOf }, q, { isOrgEnabled }] = await Promise.all([
    import('../task-manager.js'), import('../tasks-by-id.js'), import('./start-queue.js'), import('../org/org-enabled.js')]);
  const { waitsForJournal } = await import('../offline-merge/companion-start-wait.js');
  const all = await taskStoreSnapshot();
  // One that had its turn and waits for the companion's journal takes no slot until that came.
  const waiting = all.filter((t) => t.phase !== 'COMPLETE' && t.start_queue?.wait_for_slot && !waitsForJournal(t.id) && meansHost(t.start_queue.host ?? LOCAL_HOST, key) && counts(t));
  if (waiting.length === 0) return false;
  const byId = tasksByIdOf(all);
  const [switches, orgOn] = await Promise.all([q.queuedRoutineSwitches(), isOrgEnabled()]);
  return waiting.some((t) => {
    const parent = byId.get(t.start_queue!.parent_id);
    return !!parent && parent.phase !== 'COMPLETE' && !q.heldByTeamStop(t, byId) && q.routineQueueEnabled(t, switches)
      && (orgOn || (t.org_role !== 'main' && t.org_role !== 'lead'));
  });
}

async function admitOnce(taskId: string, host: string | undefined | null, opts: AdmitOpts): Promise<ReleaseSlot> {
  const key = hostKey(host);
  let unlock!: () => void;
  const mine = new Promise<void>((resolve) => { unlock = resolve; });
  const previous = locks.get(key) ?? Promise.resolve();
  const tail = previous.then(() => mine);
  locks.set(key, tail);
  await previous;
  try {
    // The slot kept while its workspace was made is the one it takes now. A settled start's hold stays:
    // that session runs, whatever this start comes to.
    keptForNext.get(key)?.delete(taskId);
    if (opts.automatic) {
      if (isServerStopping()) {
        throw new HostsFullError(`Not started: ${SERVER_STOPPING_REASON}.`, { taskId, host: key, reason: SERVER_STOPPING_REASON });
      }
      // Routine priority is enforced at admission too: explicit hosts and ordinary
      // replays must not take the next slot before a ready routine's queue pass.
      if (opts.respectWaiting || !opts.routine) {
        const { isQueuedRoutine } = await import('./start-queue.js');
        // A due routine ignores ordinary waits but keeps earlier routine fires.
        const waiting = await queuedStartFirst(key, (t) => t.id !== taskId
          && (opts.routine ? isQueuedRoutine(t) : (opts.respectWaiting === true || isQueuedRoutine(t))));
        if (waiting) throw new HostsFullError(`Not started: earlier automatic starts are waiting on ${key}.`, {
          taskId, host: key, reason: EARLIER_STARTS_REASON,
        });
      }
      const v = await view(key);
      // Its slots count even when its load cannot be read.
      if (v?.full) {
        const reason = fullReason(v);
        throw new HostsFullError(`Not started: ${v.label} has no room (${reason}).`, {
          taskId, host: key, label: v.label, reason, running: await runningOn(key), cap: v.runningLimit,
          ...(v.live && v.live.pinned >= v.live.limit ? { live: v.live } : {}),
        });
      }
    }
    const set = admitted.get(key) ?? new Set<string>();
    set.add(taskId);
    admitted.set(key, set);
    let released = false;
    return (holdMs = 0, forNext = false) => {
      if (released) return;
      released = true;
      if (holdMs > 0) {
        const holds = forNext ? keptForNext : held;
        const h = holds.get(key) ?? new Map<string, number>();
        h.set(taskId, Math.max(h.get(taskId) ?? 0, Date.now() + holdMs));
        holds.set(key, h);
      }
      set.delete(taskId);
      if (set.size === 0 && admitted.get(key) === set) admitted.delete(key);
    };
  } finally {
    unlock();
    if (locks.get(key) === tail) locks.delete(key);
  }
}
