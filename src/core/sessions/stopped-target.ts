/**
 * A message sent to a task whose session stands on an error (2026-12-22: Claude Code on one machine
 * was too old for its model from 07:34Z to 16:28Z; every turn there failed, yet each task_send to
 * those sessions read "queued", so senders thought someone was on it: one decision waited about
 * three hours, and one sender put 15 questions in a stopped session's queue).
 *
 *   send ──► target stands on an error? ── no ──► as before
 *                 │ yes: the answer says since when and why (always)
 *                 ▼
 *            a session's message that starts a turn, addressed to the task, that waits with no end in sight (an open fault of its
 *            machine, or TURN_RETRY_TRAITS requestGoesUp or a machine's cause past its grace)? ── no ──► queued as before
 *                 │ yes
 *                 ▼
 *            chainAbove: the first task that works (not stopped, no Walnut wait, its machine and model
 *            not at fault, and the send's own gates admit it)
 *                 ├─ found, switch on ─────► the request goes there; the target never gets it
 *                 ├─ the sender, or found with the switch off ─► queued as before
 *                 └─ none, one or more passed ─► queued; machine-stop.ts reportChainStopped tells the user
 *
 * A plain turn error is not a stop that lasts: the message starts a new turn, and if that one fails
 * the asker hears it (session-request-notify.ts). Nor is a wait with a known end (a usage limit's
 * reset, an auto retry, a restart, a model switch, a compaction).
 */
import type { SessionRecord, Task, TurnRetryReason } from '../types.js';
import { engineKey, failedAtOf, graceOf, modelKey, nextModelOf, ranModelOf, sessionErrorStop, switchedModel, type StopCause } from './machine-stop-model.js';
import { isContextFullText } from './context-full.js';
import { STOP_REASON_WORDS } from './stopped-target-words.js';

export { STOP_CAUSE_WORDS, STOP_REASON_WORDS, TURN_GAVE_UP_WORDS, TURN_WAIT_WORDS, stoppedLine, stoppedTargetAnswerLine } from './stopped-target-words.js';

/** Turns the hand-up on (the sender's notice and the user's letter are always on). */
export const STOPPED_TARGET_SWITCH = 'stopped_target_goes_up';

/** A cause that is the machine's, not the session's: every session there fails the same way. */
const MACHINE_CAUSES: ReadonlySet<StopCause> = new Set(['cli_outdated', 'endpoint']);

/** How long a reason may run in the sender's answer. */
const REASON_MAX = 300;

export interface StoppedSession {
  taskId?: string;
  /** Its task's title, when the plan read it. */
  title?: string;
  sessionId: string;
  /** The first of its failures with no clean end between them, so a message it failed on moves nothing. */
  since: string;
  /** The failures reach past what its record keeps: it stopped at `since` or earlier. */
  sinceAtLeast?: true;
  /** In the engine's words, else what its status change says. */
  reason: string;
  cause: StopCause;
  host: string;
  /** Walnut continues it by itself, and why. */
  waitReason?: TurnRetryReason;
  /** Walnut stopped continuing it (it gave up, or the user turned the retry off). */
  gaveUp?: TurnRetryReason;
  /** An open fault of its machine is what stopped it: every session there fails the same way. */
  machineFault?: true;
  /** It stands on no error yet, but its next turn meets that fault: this very message would fail there. */
  expected?: true;
  /** What stopped it is past (its model ran there since, or it was given another): its next turn works. */
  over?: true;
  /** A message is being written to it now: what its next turn meets is about to show. */
  starting?: true;
  /** On a passed task: why it could not take the request. */
  passedAs?: 'stopped' | 'same_machine' | 'waiting';
}

export type StoppedPlan =
  /** The target works: nothing changes. */
  | { kind: 'none' }
  /** Stopped; nothing moves (a note, a stop that heals, a send by session id, a task_start, an answer for the user, the switch off): queued as before, the sender told. */
  | { kind: 'told'; stopped: StoppedSession }
  /** Stopped; the request goes to `to`, the nearest working task above, past every one in `passed`. */
  | { kind: 'hand_up'; stopped: StoppedSession; to: { taskId: string; title: string; sessionId: string }; passed: StoppedSession[] }
  /** Stopped; the sender (or `asker`, of the request it hands on) is the nearest working task above: queued as before. */
  | { kind: 'sender_is_next'; stopped: StoppedSession; passed: StoppedSession[]; asker?: { taskId: string; title: string } }
  /** Stopped, and so is every task above it: queued as before; the machine-stop watch tells the user. */
  | { kind: 'all_stopped'; stopped: StoppedSession; passed: StoppedSession[] };

function cut(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > REASON_MAX ? `${one.slice(0, REASON_MAX - 1)}…` : one;
}

/**
 * When this run of failures began: back through the status moves while each is an error or the turn
 * that led to it. Each message a stopped session is sent starts a turn that fails again and moves the
 * record's own stamp, so a session down since morning would read as stopped minutes ago.
 */
export function failingSince(rec: Pick<SessionRecord, 'status_history'>, since: string): { since: string; sinceAtLeast?: true } {
  const moves = rec.status_history ?? [];
  let first = since;
  let i = 0;
  for (; i < moves.length; i++) {
    const m = moves[i]!;
    if (m.process_status !== 'error' && m.process_status !== 'running') break;
    if (m.process_status === 'error' && m.timestamp < first) first = m.timestamp;
  }
  // The record keeps its last ten moves: all of them failing, the first failure may be older.
  return { since: first, ...(i === moves.length && moves.length >= 10 ? { sinceAtLeast: true as const } : {}) };
}

/** The session's stop as its sender reads it, or null when it stands on no error. */
export function stoppedSession(rec: SessionRecord | null | undefined, taskId?: string): StoppedSession | null {
  const stop = sessionErrorStop(rec);
  if (!rec || !stop) return null;
  const reason = cut(stop.reason) || (rec.status_reason ? STOP_REASON_WORDS[rec.status_reason] : '') || 'no error text was kept';
  return { ...(taskId ? { taskId } : {}), sessionId: rec.claudeSessionId, ...failingSince(rec, stop.since), reason, cause: stop.cause, host: stop.host, ...(stop.starting ? { starting: true as const } : {}) };
}

/** What the plan reads of an open fault of a machine (machine-stop.ts MachineStop). */
export interface OpenFault { since: number; reason: string; cause: StopCause; host: string }

/**
 * A session between turns on a machine whose open fault its next turn meets: stopped as of the fault,
 * though its own record says nothing yet (2026-12-22: a request reached an idle session at 07:49:11,
 * three sessions of its machine had failed by then, and it failed on that very request at 07:49:23).
 * One in a turn now is answering, so its machine still serves it.
 */
function expectedStop(rec: SessionRecord, fault: OpenFault | null, taskId?: string): StoppedSession | null {
  if (!fault || rec.archived || (rec.process_status !== 'idle' && rec.process_status !== 'stopped')) return null;
  return {
    ...(taskId ? { taskId } : {}), sessionId: rec.claudeSessionId, since: new Date(fault.since).toISOString(),
    reason: cut(fault.reason), cause: fault.cause, host: fault.host, expected: true,
  };
}

type TurnHolds = { waits: readonly { reason: TurnRetryReason }[]; stops: readonly { reason: TurnRetryReason }[] };

export interface PlanDeps {
  tasks: () => Promise<readonly Task[]>;
  /** The record of the session a send to this task reaches now, or null for none. */
  sessionOf: (task: Task) => Promise<SessionRecord | null>;
  /** Walnut's waits and stops on this session's turn (sessions/turn-run.ts turnRunOf). */
  turnOf: (rec: SessionRecord) => Promise<TurnHolds>;
  /** The open fault of its machine this session's turns meet, or null (machine-stop.ts faultFor). */
  faultOf: (rec: SessionRecord) => Promise<OpenFault | null>;
  /** The model this session's next turn runs ended a turn cleanly on its machine after `at` (machine-stop.ts ranThereSince). */
  ranSince: (rec: SessionRecord, at: number) => Promise<boolean>;
  /** Its error is the session's own: its conversation, its usage limit. */
  ownStop: (rec: SessionRecord, stop: StoppedSession) => Promise<boolean>;
  /** The send's own gates take this task as its target (org off, a handed-over lead, a router area). */
  admits: (task: Task) => Promise<boolean>;
  /** The hand-up switch. */
  switchOn: () => Promise<boolean>;
}

const NO_HOLDS: TurnHolds = { waits: [], stops: [] };

/** What the plan knows of the stop besides its record. */
export interface StopFacts {
  run: TurnHolds;
  /** An open fault of its machine is what stopped it. */
  fault: boolean;
  /** What stopped it is past: its model ran there since, or it was given another model. */
  over: boolean;
  now: number;
}

/**
 * Whether a request to this stop waits with no end Walnut can see: an open fault of its machine (any
 * error several sessions there stopped on), a wait or stop whose trait says so (turn-run.ts
 * TURN_RETRY_TRAITS requestGoesUp, total over every retry reason), or, with no wait at all, a cause of
 * the machine. A connection that dropped a moment ago is none yet: it has its grace (machine-stop-model.ts graceOf).
 * None once its model ran there again, whatever its own wait gave up on, nor while a message is waking it.
 */
export async function stopLasts(stop: Pick<StoppedSession, 'cause' | 'reason' | 'since' | 'starting'>, facts: StopFacts): Promise<boolean> {
  if (facts.fault) return true;
  if (facts.over || stop.starting) return false;
  const { TURN_RETRY_TRAITS } = await import('./turn-run.js');
  const { waits, stops } = facts.run;
  if (stops.some((w) => TURN_RETRY_TRAITS[w.reason].requestGoesUp)) return true;
  const passing = facts.now - (Date.parse(stop.since) || 0) < graceOf(stop);
  return !passing && (waits.some((w) => TURN_RETRY_TRAITS[w.reason].requestGoesUp) || (!waits.length && MACHINE_CAUSES.has(stop.cause)));
}

const hostOf = (rec: SessionRecord): string => rec.host || '__local__';

/** Whether what stopped this session is past, from what its machine ran since (never for a session on no error). */
async function isOver(rec: SessionRecord, stop: StoppedSession, deps: PlanDeps): Promise<boolean> {
  if (isContextFullText(stop.reason)) return false;
  if (stop.cause !== 'endpoint' && switchedModel(rec)) return true;
  if (await deps.ownStop(rec, stop).catch(() => true)) return false;
  return deps.ranSince(rec, failedAtOf(rec, stop)).catch(() => false);
}

/**
 * What a send does about a target that stands on an error. `moves`: a session's message that starts a
 * turn, reply asked or not, addressed to the task (`targetTaskId`); not a held note, a restart, an
 * answer for the user or a forced send.
 * `sender`: the sender's task; `asker`: the asker's of a request it hands on: neither is handed it.
 */
export async function planStoppedTarget(input: {
  target: SessionRecord;
  targetTaskId?: string;
  sender?: string;
  asker?: string;
  moves: boolean;
}, deps: PlanDeps, now = Date.now()): Promise<StoppedPlan> {
  const fault = await deps.faultOf(input.target).catch(() => null);
  const first = stoppedSession(input.target, input.targetTaskId) ?? expectedStop(input.target, fault, input.targetTaskId);
  if (!first) return { kind: 'none' };
  const run = await deps.turnOf(input.target).catch(() => NO_HOLDS);
  const stopped: StoppedSession = {
    ...first,
    ...(run.waits[0] ? { waitReason: run.waits[0].reason } : {}),
    ...(!run.waits.length && run.stops[0] ? { gaveUp: run.stops[0].reason } : {}),
  };
  if (fault) stopped.machineFault = true;
  const over = !fault && !first.expected && await isOver(input.target, first, deps);
  if (over) stopped.over = true;
  if (!input.moves || !input.targetTaskId || !await stopLasts(first, { run, fault: !!fault, over, now })) return { kind: 'told', stopped };
  const tasks = await deps.tasks();
  const own = tasks.find((t) => t.id === input.targetTaskId);
  if (own?.title) stopped.title = own.title;
  const { chainAbove } = await import('./reply-direction.js');
  const targetModel = modelKey(ranModelOf(input.target));
  const passed: StoppedSession[] = [];
  for (const task of await chainAbove(tasks, input.targetTaskId, { openOnly: true })) {
    if (task.id === input.sender) return { kind: 'sender_is_next', stopped, passed };
    if (task.id === input.asker) return { kind: 'sender_is_next', stopped, passed, asker: { taskId: task.id, title: task.title } };
    if (task.org_role === 'router') continue;
    const rec = await deps.sessionOf(task).catch(() => null);
    // A task with no session to reach takes nothing: the next one up does.
    if (!rec || rec.archived) continue;
    const host = hostOf(rec);
    // In a turn now, it is answering: its machine serves it (as the target's own reading, expectedStop).
    const answering = rec.process_status === 'running';
    const down = !answering && !!await deps.faultOf(rec).catch(() => null);
    const holds = await deps.turnOf(rec).catch(() => NO_HOLDS);
    const stop = stoppedSession(rec, task.id);
    // Stopped for good, like the target: passed. A plain failed turn is not: the request starts a new one.
    if (stop && await stopLasts(stop, { run: holds, fault: down, over: await isOver(rec, stop, deps), now })) { passed.push({ ...stop, passedAs: 'stopped' }); continue; }
    // Not stopped yet, but its next turn fails the same way: its machine is at fault for its model, or
    // it runs the very model this machine's Claude Code is too old for. Or Walnut is continuing its
    // own turn: it cannot take more now.
    const sameMachine = down || (!answering && stopped.cause === 'cli_outdated' && host === stopped.host && engineKey(rec) === engineKey(input.target)
      && !!targetModel && modelKey(nextModelOf(rec)) === targetModel && !await deps.ranSince(rec, failedAtOf(input.target, first)).catch(() => false));
    if (sameMachine || holds.waits.length) {
      passed.push({
        taskId: task.id, sessionId: rec.claudeSessionId, since: stop?.since ?? '', cause: stop?.cause ?? stopped.cause, host,
        reason: sameMachine ? 'its machine cannot run its model now' : 'Walnut is continuing its own turn',
        passedAs: sameMachine ? 'same_machine' : 'waiting',
        ...(sameMachine && !stop ? { expected: true as const } : {}),
      });
      continue;
    }
    if (!await deps.admits(task).catch(() => false)) continue;
    if (!await deps.switchOn().catch(() => false)) return { kind: 'told', stopped };
    return { kind: 'hand_up', stopped, to: { taskId: task.id, title: task.title, sessionId: rec.claudeSessionId }, passed };
  }
  // A stopped chain is one whose tasks above are down like it; nobody above, or only ones Walnut is
  // still continuing, is no stopped chain: the target's own status already shows its stop.
  return passed.some((p) => p.passedAs !== 'waiting') ? { kind: 'all_stopped', stopped, passed } : { kind: 'told', stopped };
}

/**
 * The sessions of a stopped chain the machine-stop watch is told of: those down with the fault, or whose
 * next turn meets it. A lead on an error of its own (its usage limit) that also sits on that machine is
 * left out: named, it would open a fault and a letter for that error.
 */
export function chainSessionIds(plan: Extract<StoppedPlan, { kind: 'all_stopped' }>): string[] {
  return [plan.stopped, ...plan.passed.filter((p) => p.passedAs === 'stopped' || p.expected)].map((p) => p.sessionId);
}

/** The live reads the send uses; `admits` is the send's own. */
export function livePlanDeps(admits: PlanDeps['admits']): PlanDeps {
  return {
    tasks: async () => (await import('../task-manager.js')).listTasks(),
    sessionOf: async (task) => {
      const [{ currentSessionOfTask }, { getSessionByClaudeId }] = await Promise.all([
        import('./session-send-core.js'), import('../session-tracker.js'),
      ]);
      const sid = await currentSessionOfTask(task);
      return sid ? getSessionByClaudeId(sid) : null;
    },
    turnOf: async (rec) => (await import('./turn-run.js')).turnRunOf(rec),
    faultOf: async (rec) => await (await import('./machine-stop.js')).runningMachineStops()?.faultFor(rec) ?? null,
    ranSince: async (rec, at) => await (await import('./machine-stop.js')).runningMachineStops()?.ranThereSince(rec, at) ?? false,
    ownStop: async (rec, stop) => await (await import('./machine-stop.js')).runningMachineStops()?.ownStop(rec, stop) ?? true,
    admits,
    switchOn: async () => {
      const [{ experimentalConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')]);
      return experimentalEnabled((await experimentalConfig()).experimental, STOPPED_TARGET_SWITCH);
    },
  };
}

/** The line the task above reads before the request it takes over. */
export function handedUpNote(plan: Extract<StoppedPlan, { kind: 'hand_up' }>, asked: boolean): string {
  const s = plan.stopped;
  const past = plan.passed.length
    ? ` The ${plan.passed.length === 1 ? 'task' : `${plan.passed.length} tasks`} between it and you cannot take it either (${plan.passed.map((p) => p.taskId ?? p.sessionId).join(', ')}).`
    : '';
  const stood = s.expected ? 'whose machine has failed every turn on its model since' : 'whose session has stood on an error since';
  return `This message was sent to ${s.title ? `"${s.title}" ` : ''}(${s.taskId}), ${stood} ${s.since}: ${s.reason.replace(/[.\s]+$/, '')}. `
    + `You are the nearest working task above it, so it came to you instead; that task never gets it.${past} `
    + (asked ? 'Take it on yourself, pass it to a running task (task_send with hands_on set to its request id), or reply to the sender.'
      : 'It asks for no reply. If it needs something done or decided, do it or pass it to a running task; nobody else has it.');
}
