/**
 * A resume Walnut makes by itself (WALNUT_RESUME_SOURCES: a restart's recovery, a folder that moved,
 * a leader switch settling its sessions) of a session on the server's own machine, which is no Mac,
 * whose task needs a Mac's tools (hosts/mac-tools-place.ts macToolsNeed): Walnut does not
 * make it there. It is held as the task's start_queue entry (`held_session`), so the task reads
 * "Waiting for a machine with macos because ...: Walnut starts it automatically when one is back"
 * (user-status.ts queuedWaitingOn), task_get reads it queued, and its line on the task's page offers
 * Start now and Cancel. A Mac that can take it takes the task (a move, as task_move makes one): at
 * once when one can, else on the start queue's pass once one is back (start-queue.ts). The wait is
 * the start's (capable-host-wait.ts CAPABLE_HOST_WAIT_MS, 12 hours); then it ends, said in the
 * session, its messages still queued.
 *
 * While it is held, no send but a person's goes on here: an agent's task_send, a subtask's reply, a
 * trigger all wait in the session's queue and go with the move. A person's own message, their
 * Restart, or Start now goes on here, saying what it lacks there (macLackSentence); Cancel ends the
 * wait. Not behind `wait_for_capable_host`, which decides whether a START waits instead of being
 * refused: a resume has no refusal to fall back to, its messages already wait (2026-11-29 review:
 * the hold showed no status, never ended, and any other send flushed it). On a Mac leader nothing
 * here runs: the platform is asked before anything is read.
 *
 * The SESSION_SEND sources: WALNUT_RESUME_SOURCES start a hold; a person's (send-sent-by.ts
 * isPersonSource) and PERSON_RESTART_SOURCE end one and go on (endsHold); every other waits while
 * one is held and goes as before otherwise. tests/core/hosts/mac-tools-place-ratchet.test.ts holds
 * every SESSION_SEND source in src/ to one of the three.
 */
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import { thisMachine } from '../own-machine.js';
import type { StartQueueEntry, Task } from '../types.js';
import {
  defaultMacHostsDeps, macHostsFor, macLackSentence, macToolsHead, macToolsMustLeave, macToolsNeed, noMacSentence, outOfReachOf,
  type MacCandidate, type MacHostsDeps,
} from '../hosts/mac-tools-place.js';
import { isPersonSource } from './send-sent-by.js';
import { CAPABLE_HOST_WAIT_MS, MAC_WAIT_SELECTOR, waitReason } from './capable-host-wait.js';
import { clearStartQueue, START_QUEUE_SOURCE } from './start-queue.js';
import { CONVERSATION_LOSS_CODE } from './switch-flight.js';

/** The sends that resume a session by Walnut's own choice: held for Mac-tools work on a server that is no Mac. */
export const WALNUT_RESUME_SOURCES: ReadonlySet<string> = new Set(['auto-recover', 'recovery', 'folder-moved', 'leader-switch-restart', 'leader-delivery']);
/** A person's Restart, its button or its op (session-lifecycle.ts restartSession): it ends a hold and goes on here. */
export const PERSON_RESTART_SOURCE = 'restart';
/** The move Walnut makes of a held task to a Mac (engine-switch.ts `source`). */
export const MAC_MOVE_SOURCE = 'mac-hold-move';
/** A failed move is tried again after this, not on every pass of the queue. */
export const MOVE_RETRY_MS = 5 * 60_000;

/** Whether a send ends a hold and goes on here: a person's own, or their Restart. */
export function endsHold(source: string | undefined): boolean {
  return source === PERSON_RESTART_SOURCE || isPersonSource(source);
}

/** What a hold reads and does, so a test can give each. */
export interface HoldDeps {
  macs: MacHostsDeps;
  /** Move the task to `host` (requestEngineSwitch, its held messages riding with it): 'done' once it is
   *  there, else how it stands ('pending': a turn holds it); throws when it did not move. */
  move(taskId: string, host: string, reason: string): Promise<{ state: string }>;
  now(): number;
}

export function defaultHoldDeps(): HoldDeps {
  return {
    macs: defaultMacHostsDeps(),
    move: async (taskId, host, reason) => {
      const [{ requestEngineSwitch }, { taskConversation }, { resolveEngine }] = await Promise.all([
        import('./engine-switch.js'), import('./task-session-claim.js'), import('../agents/engine-registry.js'),
      ]);
      const conversation = await taskConversation(taskId);
      return requestEngineSwitch({ taskId, engine: resolveEngine(conversation?.engine), host, source: MAC_MOVE_SOURCE, carryRecords: true, queueRides: true, reason });
    },
    now: () => Date.now(),
  };
}

/** The task's hold of this session, or null. */
export function heldEntry(task: Pick<Task, 'start_queue'>, sessionId: string): StartQueueEntry | null {
  return task.start_queue?.held_session === sessionId && !task.start_queue.paced ? task.start_queue : null;
}

/** Why the task needs a Mac's tools, or null (a `host:local` tag too: it goes on here). */
function whyMac(task: Task, cwd: string | null | undefined): string | null {
  const need = macToolsNeed(cwd ?? task.cwd ?? undefined, task.tags ?? []);
  return need && !need.stays ? need.why : null;
}

/** Which Macs a hold waits for, in words that stay the same while it waits. */
function holdReason(candidates: MacCandidate[]): string {
  const away = outOfReachOf(candidates);
  if (away.length) return waitReason(away);
  return candidates.length
    ? `no Mac can take it now: ${candidates.map((c) => `${c.label}: ${c.why ?? 'it can take it'}`).join('; ')}`
    : 'no host Walnut knows is a Mac';
}

function say(sessionId: string, taskId: string, message: string): void {
  bus.emit(EventNames.SESSION_SYSTEM_EVENT, { sessionId, taskId, variant: 'info' as const, message },
    ['main-ai'], { source: 'mac-tools-hold', urgency: 'urgent' });
}

/**
 * The session runner asks this before it delivers anything (claude-code-session.ts SESSION_SEND and
 * its leader delivery): true when the send waits. A held session's send waits unless a person's ends
 * the hold; a resume Walnut makes by itself of Mac-tools work starts one.
 */
export async function macToolsResumeHeld(sessionId: string, source: string | undefined, deps?: HoldDeps): Promise<boolean> {
  // A Mac never pays for this: its own platform first, before any read.
  if (!macToolsMustLeave(undefined)) return false;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId).catch(() => null);
  if (!record?.taskId || !macToolsMustLeave(record.host)) return false;
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(record.taskId).catch(() => null);
  if (!task) return false;
  const held = heldEntry(task, sessionId);
  if (held) {
    if (endsHold(source)) {
      await endHold(task.id, held, 'here');
      return false;
    }
    log.session.info('mac tools: a send waits with its session, held for a Mac', { sessionId, taskId: task.id, source });
    return true;
  }
  if (!source || !WALNUT_RESUME_SOURCES.has(source)) return false;
  const why = whyMac(task, record.cwd);
  return why ? holdResume(task, sessionId, why, source, deps ?? defaultHoldDeps()) : false;
}

/** Hold the resume as the task's entry, say why once, and let a Mac that can take it now take it. */
async function holdResume(task: Task, sessionId: string, why: string, source: string, deps: HoldDeps): Promise<boolean> {
  const { candidates } = await macHostsFor({}, deps.macs).catch(() => ({ candidates: [] as MacCandidate[] }));
  const entry: StartQueueEntry = {
    at: new Date(deps.now()).toISOString(), parent_id: task.id, caller_sid: '', source,
    host: MAC_WAIT_SELECTOR, reason: holdReason(candidates), wait_for_host: true, mac_why: why, held_session: sessionId, params: {},
  };
  const { updateTaskRaw } = await import('../task-manager.js');
  // A completed task, or one whose start already waits, goes on as before.
  const res = await updateTaskRaw(task.id, (cur) => cur.phase === 'COMPLETE' || (cur.start_queue && !cur.start_queue.paced) ? null : { start_queue: entry },
    { emitEvent: true, push: false, source: START_QUEUE_SOURCE }).catch(() => ({ changed: false }));
  if (!res.changed) return false;
  log.session.info('mac tools: a resume by Walnut is held for a Mac on a server that is no Mac', { sessionId, taskId: task.id, source, reason: entry.reason });
  say(sessionId, task.id, `Walnut did not resume this on ${thisMachine()} by itself: ${macToolsHead(why)} It waits for a Mac (${entry.reason}) `
    + 'and goes there when one can take it, for up to 12 hours; a message of yours goes on with it here.');
  void serveMacHold({ ...task, start_queue: entry }, entry, deps).catch((err: unknown) =>
    log.session.warn('mac tools: a held resume was not served', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }));
  return true;
}

/** Tasks whose move to a Mac is under way, and when each last tried one. */
const moving = new Set<string>();
const tried = new Map<string, number>();

export type HoldStep = 'moving' | 'held' | 'dropped' | 'ended';

/**
 * One pass of the start queue over a held resume (start-queue.ts drainNow): dropped when its session
 * is no longer the task's or may go on where it is (a Mac leads again), ended after the wait, moving
 * when a Mac can take it (the move runs on; the entry goes once the task is there), else held.
 */
export async function serveMacHold(task: Task, entry: StartQueueEntry, deps: HoldDeps = defaultHoldDeps()): Promise<HoldStep> {
  const sid = entry.held_session!;
  const { taskConversation } = await import('./task-session-claim.js');
  const conversation = await taskConversation(task.id).catch(() => undefined);
  if (!conversation || conversation.claudeSessionId !== sid) {
    if (!moving.has(task.id)) await clearStartQueue(task.id, 'its held session is no longer the task\'s', entry.at);
    return moving.has(task.id) ? 'held' : 'dropped';
  }
  if (!macToolsMustLeave(conversation.host)) { await endHold(task.id, entry, 'goes-on'); return 'dropped'; }
  if (deps.now() - Date.parse(entry.at) >= CAPABLE_HOST_WAIT_MS) { await endHold(task.id, entry, 'timeout', deps); return 'ended'; }
  if (moving.has(task.id) || deps.now() - (tried.get(task.id) ?? -Infinity) < MOVE_RETRY_MS) return 'held';
  const { pick } = await macHostsFor({}, deps.macs).catch(() => ({ pick: null }));
  if (!pick) return 'held';
  moving.add(task.id);
  tried.set(task.id, deps.now());
  const reason = `it needs a Mac's tools (${entry.mac_why ?? 'its work'}), and ${pick.label} is a Mac that can take it`;
  log.session.info('mac tools: a held resume goes to a Mac', { taskId: task.id, sessionId: sid, to: pick.host });
  void deps.move(task.id, pick.host, reason).then(async (result) => {
    tried.delete(task.id);
    // Not there yet (a turn holds the switch): the pass that finds the task's session moved drops the entry.
    if (result.state === 'done') await clearStartQueue(task.id, 'moved to a Mac', entry.at);
  }, async (err: unknown) => {
    // One no later try gets past: the wait ends now and says why, never 12 hours on "no Mac came".
    if ((err as { code?: unknown } | null)?.code === CONVERSATION_LOSS_CODE) { await endHold(task.id, entry, 'refused', deps, { why: (err as Error).message }); return; }
    // Its messages stay with the held session (a failed move puts them back): the next try waits MOVE_RETRY_MS.
    log.session.warn('mac tools: a held resume did not move to a Mac; it waits', { taskId: task.id, to: pick.host, error: err instanceof Error ? err.message : String(err) });
  }).finally(() => moving.delete(task.id));
  return 'moving';
}

/**
 * End a hold. 'here': a person's message, Restart or Start now goes on with it here, saying what it
 * lacks; 'cancel': a person's Cancel, its messages wait for theirs; 'goes-on': it may go on where it
 * is now (a Mac leads); 'timeout': the wait is over, its messages still wait;
 * 'refused': a Mac was free and the move was refused for good (`why`). Only 'here' from Start
 * now and 'goes-on' deliver here by themselves (`kick`); a person's send is already on its way.
 */
export async function endHold(taskId: string, entry: StartQueueEntry, how: 'here' | 'cancel' | 'goes-on' | 'timeout' | 'refused', deps?: HoldDeps, opts: { kick?: boolean; why?: string } = {}): Promise<boolean> {
  const sid = entry.held_session!;
  const words = { here: 'a person continues it here', cancel: 'the user cancelled the wait', 'goes-on': 'it may go on where it is', timeout: 'it waited 12 hours for a Mac', refused: 'its move to a Mac was refused' }[how];
  if (!await clearStartQueue(taskId, words, entry.at)) return false;
  log.session.info('mac tools: a held resume ends', { taskId, sessionId: sid, how });
  const why = entry.mac_why ?? 'its work needs one';
  if (how === 'here') say(sid, taskId, macLackSentence(why, thisMachine(), 'a person continues it here'));
  if (how === 'cancel') say(sid, taskId, `The wait for a Mac was cancelled: it stays on ${thisMachine()} with its messages queued; a message of yours goes on with it here, or task_move takes it to a Mac.`);
  if (how === 'refused') say(sid, taskId, `It did not resume on a Mac. ${opts.why ?? ''} Its messages still wait; a message of yours goes on with it here, without a Mac's tools.`);
  if (how === 'timeout') {
    const { candidates, unknown } = await macHostsFor({}, (deps ?? defaultHoldDeps()).macs).catch(() => ({ candidates: [] as MacCandidate[], unknown: [] as string[] }));
    say(sid, taskId, `It waited 12 hours for a Mac and did not resume: ${noMacSentence(why, candidates, unknown)} Its messages still wait; a message of yours goes on with it here, or task_move takes it to a Mac.`);
  }
  // A person's Start now waits for no room either (resume-pace.ts).
  if (how === 'here' && opts.kick) await (await import('./resume-pace.js')).personLetsGo(sid);
  if (how === 'goes-on' || opts.kick) bus.emit(EventNames.SESSION_SEND, { sessionId: sid, taskId, message: '' }, ['session-runner'], { source: 'mac-hold-continue' });
  return true;
}

/** A person's Start now (true) or Cancel (false) on a held resume's line (start-queue.ts). */
export async function personEndsHold(task: Pick<Task, 'id' | 'title' | 'start_queue'>, startNow: boolean): Promise<{ taskId: string; title: string; started: boolean; sessionId?: string } | null> {
  const entry = task.start_queue;
  if (!entry?.held_session) return null;
  const ended = await endHold(task.id, entry, startNow ? 'here' : 'cancel', undefined, { kick: startNow });
  return { taskId: task.id, title: task.title, started: startNow && ended, sessionId: entry.held_session };
}

/** For tests: forget the moves under way and their tries. */
export function resetMacHoldsForTest(): void {
  moving.clear();
  tried.clear();
}
