/**
 * Switch a task's engine inside the task, there and back, with as little visible
 * disruption as possible. A task holds one ACTIVE session at a time; a switch
 * ends it and starts a NEW session on the other engine, in the same task, the
 * same directory and the same task directory. Switching back to an engine the
 * task used before resumes that earlier session with only the turns it missed,
 * while its history is still a prefix of the task's conversation (keeping its
 * prompt cache, engine-switch-resume.ts); otherwise it also starts a new session.
 *
 *   1. ask:     a person's pick runs at once, as soon as the model picker closes, because
 *               the choice is already explicit: a running
 *               turn is stopped first and the switch goes on. An agent's pick, a move, and
 *               the replaced session asking for itself wait for the turn to end
 *               (`engine_switch.state = 'pending'`, engine-switch-watch.ts), then run
 *   2. read:    the old session's active context, the harness's way (engine-switch-context.ts)
 *   3. write:   the task's full transcript (every session, oldest first) on the target host
 *   4. stay:    the new session runs on the old one's host, in its directory: a switch
 *               never moves the work (an engine that host cannot run is refused;
 *               moving to another host is a move: task_move)
 *   5. retire:  the old session is archived `engine_switched:<engine>` BEFORE its process
 *               stops, so no stop path treats it as the task's session (no hand-back, no
 *               settled request, no notice to the leader); its queued rows are held
 *   6. start:   the new session gets the carried context as an `engine-switch` hint block
 *               (display shows the user's words) and the user's message; with no message
 *               (the picker closed on another engine) it answers one ready line
 *   7. follow:  open requests and the held queue rows move to the new session
 * A failed start puts everything back: the old session is the task's session again.
 *
 * A MOVE (task_move, so work can leave a host that is overloaded or unsuitable)
 * is the same switch with another host: `state.move`, `to.host` the target, the engine
 * kept unless one is named. The old session is retired FIRST, so nothing changes the
 * work while it is copied; then the task's own work (transfer/task-work.ts) is packed
 * on the old host and set up under the task directory on the new one, and the new
 * session starts there with the carried context. A failed copy or start restores the
 * old session as above; the old host's copies are never touched.
 *
 * A failure this server's own stop caused (a deploy) is no failure: fail() pauses the switch
 * instead and restore() puts nothing back, so it runs again after the next boot
 * (engine-switch-restart.ts). Every catch below throws what fail() answers.
 */
import { turnHold, type TurnHold } from './turn-end-wait.js';
import { thisMachine } from '../own-machine.js';
import { isPersonSource } from './send-sent-by.js';
import { asSentOf } from './as-sent.js';
import { splitAttachmentHeaders } from '../../lib/attachment-headers.js';
import type { RowCaller } from './person-row-guard.js';
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import type { EngineSwitchState, WaitingEnginePick, SessionEffort, SessionEngine, SessionMode, SessionRecord, Task } from '../types.js';
import { engineCaps, isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { engineHostBlocker, LOCAL_HOST, normalizeHost, unknownHostWords } from '../transfer/planner.js';
import { heldForNextSession } from '../relay-fates.js';
import { engineSwitchedReason, isSupersededSession } from './engine-switch-marker.js';
import { contextFingerprint, ownTurns, planResume, resumeEarlier, sendResumeMessage, sinceLeft } from './engine-switch-resume.js';
import { claimForSession, dropPicks, joinAsked, keepPick, newestLeftPick, picksUpTo, picksWaiting, stillWanted, unsentWords, withoutTaken, type AskedWords } from './engine-switch-picks.js';
import { folderRunIn, owedFrom, takeoverPlace } from './engine-switch-place.js';
import { carriedPermission } from './carried-permission.js';
import { acpModelChanged, carriedRow, keptSettings } from './takeover-settings.js';
import { hostGone } from './host-lost.js';
import { revokedWhy } from '../session-channel/revoked-hosts.js';
import { describeRunning, liveNow, tellCutShort, watchesOn } from './left-running.js';
import { keepRunning, keptWork } from '../../lib/kept-work.js';
import { writeMarksWhenHere } from './held-session-marks.js';
import { rowsInCli, takeUnreadLines } from './unread-lines.js';
import { pushHostSliceForSession, takeSessionFromHostCopy } from '../host-slice-sync.js';
import { carryPersonStop, heldByPersonStop } from './person-stop.js';
import { idsOfRow, withoutWentOnRows } from '../../lib/went-on-rows.js';
import { briefOf, forgetWentOn, hostPath, keepSwitchContext, lineIdsOf, noteWentOn, landHeldRows, lastConversationBefore, putBackStopped, deliverableThere, releaseToOldSession, stashSwitchContext, takeBackHeldRows, takeQueuedRows, unreadContextOf, untilRowHere, withoutGivenContext, writeTaskTranscript, type HeldRow } from './engine-switch-io.js';
import { newSwitchProgress, pauseForRestart, type SwitchProgress } from './engine-switch-restart.js';
import { interruptedByShutdown, isServerStopping } from '../server-stopping.js';
import { engineSignInOf, SIGN_IN_REQUIRED } from '../../providers/delivery-failure.js';
import { clearSwitchRunning, markSwitchRunning } from './running-switches.js';
import { handBackIdleAfterSwitch } from './engine-switch-phase.js';
import { endOfSwitch, isRecordedFailure, noteRecordedFailure, tellSwitchAsker, tellSwitchFailed, type SwitchEnd } from './switch-asker.js';
import { cutMoveDecided, inFlight, inLine, isSwitching, movingFrom, switchingFrom } from './switch-flight.js';
export { isSwitching, movingFrom, switchingFrom };
import { engineMissingNext, engineMissingWords, engineOffSentence, startFailureWords } from './engine-start-words.js';
import { hostDisplayNameFor, inHostNames } from '../hosts/host-display-name.js';
import { QuickStartError } from './quick-start.js';
import { ENGINE_CONFIG_CODE } from '../../providers/codex-engine-config.js';
import { settingPreflight, settingRefusal } from './engine-switch-setting.js';
import { carryShortfall, defaultCarry, fellThrough, guardsConversation, lossRefusal, moveShortfall, sameCarry, summaryFirst, switchNeedsNoSummary, writesSummary, type Shortfall } from './engine-switch-loss.js';
import { writeHandoffSummary, type HandoffSummary } from './handoff-summary.js';
import { carriesRecords, carryForMove, carryRecordsWanted, notContinuedText, continuesOn, continuesTranscript, hostTookStart, stopInDoubtStart } from './engine-switch-records.js';
import { jobWaitsForHost } from './host-history-reads.js';
import { FIRST_STEP_LINK_WAIT_MS, MOVE_LINK_WAIT_MS, noLinkWait, SWITCH_READ_WAIT_MS, withLinkWait, withReadWait } from '../transfer/link-wait.js';
import { errClause, clause } from '../../utils/format.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import {
  carriedTurnsIn, carryBudget, ENGINE_SWITCH_HINT, holdsConversation, turnCount, readActiveContext, readCachedContext, renderCarriedContext, toolWords, renderResumedMoveContext, targetWindowTokens,
  owedLine, owedNote, owedWords, unansweredPersonWords,
} from './engine-switch-context.js';
import { estimateTokens } from './token-estimate.js';
import { transcriptPointer } from './transcript-pointer.js';
import { releaseMoveLater } from '../transfer/release-later.js';
import { INTERRUPT_MARKER } from './turn-end-transcript.js';

/** How long a switch waits to read what a failed start's session still owes the user. */
const OWED_READ_MS = 5_000;

export class EngineSwitchError extends Error {
  /** Set by fail() when the run had stopped the old session before it failed, then put it back (old_stopped). */
  oldStopped?: boolean;
  /** `detail`: more fields of the answer (a sign-in refusal's engine and host). */
  constructor(message: string, readonly status: number, readonly code: string, readonly detail?: Record<string, unknown>) {
    super(message);
    this.name = 'EngineSwitchError';
  }
}
const switchError = (message: string, status: number, code: string, detail?: Record<string, unknown>): EngineSwitchError => new EngineSwitchError(message, status, code, detail);

/**
 * A start refused because the engine's CLI is not signed in on the host: said as that sign-in, in
 * the one sentence every surface reads back (engine-sign-in-words.ts), with its facts; never as a
 * failed start, which the web retries and which named task_start to a person. 409: nothing changes
 * until someone signs it in. Any other error: null.
 */
function signInRefusal(err: unknown, after?: string): { words: Error; as: EngineSwitchError } | null {
  const signIn = engineSignInOf(err);
  if (!signIn) return null;
  // `after`: what a move adds (where its copied work stays), after the sentence, which reads back with it.
  const words = after ? `${signIn.message} ${after}` : signIn.message;
  return { words: new Error(words), as: new EngineSwitchError(words, 409, SIGN_IN_REQUIRED, { signIn: signIn.signIn }) };
}

/** Why a move off a host that is away is refused; the check before a move says the same (transfer/move-check.ts). */
export const notYetOffWords = (oldHost: string, why: string): string => `The task cannot move off ${oldHost} yet: ${clause(why)}.`;
export const acpLostWords = (oldHost: string, engine: SessionRecord['engine']): string =>
  `${oldHost} cannot be reached, and its ${engineCaps(engine).displayName} session there could not be stopped once it is back, so the task stays on it. Wait for ${oldHost}, or end that session there.`;

export interface EngineSwitchRequest {
  taskId: string;
  engine: SessionEngine;
  /** Another host than the session's: a move (task_move). Unset = the session's host. */
  host?: string;
  /** The user's words asking for it, quoted by the agent that passes them on. */
  userWords?: string;
  /** Why it is asked for, in a few words ("to run browser tests"): the session's line says it. */
  reason?: string;
  model?: string;
  effort?: SessionEffort;
  permissionMode?: SessionMode;
  /** An absolute folder on the target host for the new session (a transfer to another directory). On the same
   *  host and engine it is what makes the switch a new session in that folder; on a move the work is still set
   *  up under the task directory, and the session runs in this folder. Unset: the old folder, or the move's. */
  cwd?: string;
  /** Folders of the task directory (relative to it) that stay on the old host, named to the new session. */
  leave?: string[];
  /** Move although the target reads signed out or out of disk (transfer/move-check.ts `overridable`). */
  overrideReadiness?: boolean;
  /** Start the new session from a handoff brief instead of the carried conversation (a transfer's brief mode). */
  brief?: boolean;
  /** `whole`: all of the conversation or no move; `summary`: the default of an asker who picked nothing (defaultCarry);
   *  unset: a summary when it does not fit (a summary asked for is `brief`). */
  carry?: 'whole' | 'summary';
  /** The text the new session receives after the carried context (image refs and reference cards included).
   *  Empty: the new session starts with the carried context alone and answers one ready line. */
  message?: string;
  /** What the user typed, when it differs from `message`. */
  displayText?: string;
  /** The recordings dictated into it (stt/dictation-ids.ts): kept with the message, named on its delivery. */
  dictation?: { ids: string[]; text?: string };
  /** The session asking (an agent), or undefined for a person. */
  callerSid?: string;
  /** Its host's daemon could not prove `callerSid` (lib/caller-unproven.ts): the ceiling reads an outside caller. */
  callerUnproven?: boolean;
  source: string;
  /** Answer once the switch is checked and under way, not when the new session is up. */
  detach?: boolean;
  /** `displayText` is the person's own message: filed on the task's Threads with the new session's id
   *  once the switch names it (engine-switch-words.ts). */
  fileWords?: boolean;
  /** A move also carries Claude Code's own records of the session's folder (engine-switch-records.ts);
   *  unset: the `move_carries_engine_data` experiment decides. */
  carryRecords?: boolean;
  /** A move that must continue the same conversation: its new session forks the old transcript (with the records),
   *  and a move that cannot is refused, never sent on as text (engine-switch-records.ts resumeTranscriptOn). */
  sameConversation?: boolean;
  /** The session's queued messages go with the switch instead of holding it for the turn they would
   *  start: they were held on purpose (a resume held for a Mac, sessions/mac-resume-hold.ts). */
  queueRides?: boolean;
  /** `now`: a running turn is stopped and the switch runs at once. `turn_end`: it waits for
   *  the turn. Default: now for a person, turn_end for an agent and for every move. The replaced
   *  session asking for itself always waits (it cannot cut its own turn). */
  when?: 'now' | 'turn_end';
  /** Recorded as waiting and not run yet: a team's members move one after another (runLine), and one
   *  recorded survives a restart that ends the line. */
  inLine?: boolean;
  /** The picks this one runs for, whose words it brings (engine-switch-picks.ts); set by requestEngineSwitch only. */
  picks?: string[];
}

export interface EngineSwitchResult {
  state: 'pending' | 'switching' | 'done';
  /** Pending: what it waits for. A move runs by `latestAt` at the latest, over the turn when it still runs then. */
  waitsFor?: SwitchHold;
  latestAt?: string;
  taskId: string;
  switchId: string;
  fromSessionId?: string;
  sessionId?: string;
  engine: SessionEngine;
  host: string;
  carriedTurns?: number;
  trimmedTurns?: number;
  transcriptPath?: string;
  /** The task's earlier session on that engine was resumed with the turns it missed. */
  resumed?: boolean;
  /** The new session started from a summary, picked or by default. */
  summary?: true;
  /** A move: the host it left, and what of the work came along (one line per piece). */
  fromHost?: string;
  moved?: string[];
}

const LIVE = new Set(['running', 'idle']);
const SWITCH_BUSY = 'This task is switching engines right now; send your message once the new session is up';
/** A move copies and sets up repositories (a clone can take minutes). A message for the
 *  session a move or a switch replaces never waits for it: it is held on the old session's queue
 *  (switchHeldReason) and goes with the task (or back to the old session when that fails). */
const MOVE_WAIT_MS = 15 * 60_000;
/** Read by the new session when the old one's background work was stopped (engine-switch-watch.ts). */
export const BACKGROUND_CUT_NOTE = 'The previous session still had background work running (a detached command or an armed wakeup) '
  + 'when this switch ran, past the time a switch waits for it after the turn ends; that work was stopped. '
  + 'Check whether it finished, and run it again here if it is still needed.';
/** What waits for a switch in place (awaitSwitch: another pick, a person's words typed in the new session), when it writes no summary; for one that does, as for a move. */
const SWITCH_WAIT_MS = 120_000;
/** How many times more a switch reads the conversation when its host's server went and came back under the read. */
const HOST_BACK_READS = 2;
/** A switch that stops a running turn waits this long for the turn to end cleanly; then its process is stopped. */
export const SWITCH_TURN_STOP_MS = 10_000;
let switchTurnStopMs = SWITCH_TURN_STOP_MS;
/** Tests: how long a switch waits for a stopped turn to end, and then for its stopped process. */
export function _setSwitchTurnStopMsForTesting(ms?: number): void { switchTurnStopMs = ms ?? SWITCH_TURN_STOP_MS; }
/** Read by the new session when the switch stopped the old one's running turn. */
export const MOVE_TURN_CUT_NOTE = 'The earlier session was in the middle of a turn when this task moved; that turn was stopped, '
  + 'so its last step may not have finished. The move stopped it, not the user, whatever that step\'s result says about an interruption. Check it, then go on with what it was doing.';
/** Read by the new session when the old one had stopped on a question or a permission prompt: that prompt is gone with it. */
export const ASKED_PERSON_NOTE = 'The earlier session was waiting for the user to answer a question or a permission prompt when it was stopped, '
  + 'and that prompt went with it. If the work still needs the answer, ask it again here.';
export const TURN_CUT_NOTE = 'The previous session was in the middle of a turn when the user switched engines; that turn was stopped, '
  + 'so its last step may not have finished. Check before relying on it.';
/**
 * A move off a host that does not answer (from_host_lost) while its session still worked on the user's last message:
 * that turn may have finished there, or may still run there (a cut is not a death), so the new session is told its
 * outcome is unknown instead of answering it again (the leader switch's org nodes follow an automatic takeover this way).
 */
export const LOST_TURN_NOTE = 'The machine the previous session ran on could not be reached when this task moved, and that session was '
  + 'still working on the last message above: whether that turn finished there, and whether any step of it (a command, a commit, '
  + 'a message sent) already ran, is not known. Check before doing any of it again, and do not redo it unasked.';

/**
 * Whether a lost host's session was still in a turn as Walnut last saw it: its record running, a queue row of it being
 * delivered, or its conversation ending on a message to it (the person's or another session's) with no answer after it.
 */
async function lostInTurn(old: Pick<SessionRecord, 'claudeSessionId' | 'process_status'>, messages: readonly { role: string; text: string }[]): Promise<boolean> {
  if (old.process_status === 'running') return true;
  const { getStore } = await import('../session-queue-store.js');
  if ((await getStore().catch(() => null))?.queues?.[old.claudeSessionId]?.some((r) => r.status === 'processing')) return true;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'system' || !m.text.trim()) continue;
    return m.role === 'user';
  }
  return false;
}

function by(callerSid: string | undefined, callerTaskId: string | undefined, source: string): string {
  return callerSid ? (callerTaskId ? `task:${callerTaskId}` : `caller:${callerSid}`)
    : isPersonSource(source) ? 'human' : source.startsWith('automation:') ? source : `automation:${source}`;
}

/**
 * The session is in a turn, or a message for it is queued and not yet delivered (a
 * stopped session a switch back just resumed has its message waiting while the CLI
 * starts): a switch waits for that turn.
 */
export async function sessionBusy(rec: Pick<SessionRecord, 'claudeSessionId' | 'process_status'> & Partial<Pick<SessionRecord, 'host' | 'engine'>>, opts: { queue?: boolean } = {}): Promise<boolean> {
  return (await switchHold(rec, opts)) !== 'free';
}

/**
 * What holds a switch back: a message queued for the session (`queue`), a turn the model
 * runs (`turn`), or only work its finished turn left running, a detached background
 * command or an armed wakeup (`background`, 2026-11-03: a task's move waited 1 h 50 min for
 * the test run its turn had started). `free` runs it now.
 */
export type SwitchHold = TurnHold;

export async function switchHold(rec: Pick<SessionRecord, 'claudeSessionId' | 'process_status'> & Partial<Pick<SessionRecord, 'host' | 'engine'>>, opts: { queue?: boolean; detail?: boolean } = {}): Promise<SwitchHold> {
  // The old CLI's daemon decides, never the record alone (replaced-session.ts). `queue: false`: its
  // queued messages go with the switch instead of holding it for a turn (EngineSwitchRequest queueRides).
  return turnHold(rec, { queue: opts.queue ?? true, owner: true, ...(opts.detail ? { detail: true } : {}) });
}

/** A hold that keeps nothing waiting: an armed wakeup alone goes with a move (left-running.ts). */
const holdsNothing = (hold: SwitchHold): boolean => hold === 'free' || hold === 'wakeup';

/**
 * Where the new session runs: always the old session's host, because a switch changes
 * the engine and never moves the work. An engine that host cannot run is refused;
 * moving the work to another host is a separate step (task_move).
 */
export async function switchHostBlocker(host: string, engine: SessionEngine): Promise<string | null> {
  return (await switchHostRefusal(host, engine))?.words ?? null;
}

/** A host's name in a sentence a person reads. */
const shownHost = async (host: string): Promise<string> => (host === LOCAL_HOST ? thisMachine() : hostDisplayNameFor(host));

/** The same with what to do about it (`next`) and, for an agent, the technical line (`detail`). `words` has no full stop. */
export async function switchHostRefusal(host: string, engine: SessionEngine): Promise<{ words: string; next: string; detail?: string } | null> {
  // Off by its own switch: no host runs it (engine-switch-gate.ts); a start's placement reads this too.
  const off = await (await import('../agents/engine-switch-gate.js')).engineOffNow(engine);
  if (off) return { words: engineOffSentence(engine), next: 'Turn it on there, or pick another engine.' };
  const rule = engineHostBlocker(engine, host);
  if (rule) return { words: rule, next: 'Pick another engine.' };
  const { hostEngineAvailability, saysNotInstalled } = await import('../agents/host-engines.js');
  // This machine looks again: an engine removed a moment ago is refused now, not after the summary.
  const availability = await hostEngineAvailability(host, engine, { fresh: true }).catch(() => null);
  // A probe still running is no answer: the start itself says why it cannot run.
  if (!availability || !saysNotInstalled(availability)) return null;
  return { words: engineMissingWords(engine, await shownHost(host), availability), next: engineMissingNext(availability), ...(availability.reason ? { detail: availability.reason } : {}) };
}

/**
 * Ask for a switch. Runs it now when the task's session is not in a turn;
 * otherwise records it as pending, and the turn's end runs it (engine-switch-watch.ts).
 * A task with no conversation yet just starts on the engine.
 */
/**
 * A session cannot loosen a task's mode past its own through a switch (delegated-mode.ts), on
 * either branch (a new session, or one replacing the task's conversation). Keeping the mode the
 * task's session already runs in loosens nothing. Checked before anything else is refused.
 */
async function capSwitchMode(req: EngineSwitchRequest, task: Task): Promise<void> {
  if (!req.permissionMode || (!req.callerSid && !req.callerUnproven)) return;
  const { taskConversation } = await import('./task-session-claim.js');
  const current = await taskConversation(task.id).catch(() => null);
  if (current?.mode === req.permissionMode) return;
  const { capStartMode } = await import('./delegated-mode.js');
  try { await capStartMode(req.callerSid, req.permissionMode, { unproven: req.callerUnproven }); }
  catch (err) { throw new EngineSwitchError(err instanceof Error ? err.message : String(err), 403, 'mode_above_caller'); }
}

/** `left`: a pick a restart left on the task (runWaitingPicks), asked again. */
export async function requestEngineSwitch(req: EngineSwitchRequest, left?: string): Promise<EngineSwitchResult> {
  const tm = await import('../task-manager.js');
  const readTask = () => tm.getTask(req.taskId).catch((err: unknown) => {
    throw new EngineSwitchError(err instanceof Error ? err.message : String(err), 404, 'task_not_found');
  });
  const task = await readTask();
  // A caller its host could not prove too, before its pick is kept (it names no session).
  if (req.callerSid || req.callerUnproven) await capSwitchMode(req, task);
  if (req.callerSid) return switchFrom(req, task);
  // A person's picks for one task run one at a time, read to start, and only the newest of those
  // waiting runs (review round 6: two picks queued behind a third both passed the in-flight check,
  // and the newer one was answered with the older one's switch). Each follows the one before it,
  // from the session that one made. Its answer may come after the caller stopped waiting (the web
  // posts with `detach`), so a refusal is put on the task, where the panel on that session reads it.
  const chain = personPicks.get(task.id) ?? { tail: Promise.resolve(), latest: 0, open: 0, off: 0 };
  personPicks.set(task.id, chain);
  const generation = ++chain.latest;
  const behind = !!left || chain.open > 0 || isSwitching(task.id);
  chain.open++;
  // It waits: on the task first, with its message, so a restart loses neither (engine-switch-picks.ts). Not one to
  // another host or folder (a move, with Walnut's own handoff words), nor an automation's: its caller hears what comes of it.
  const keeps = behind && isPersonSource(req.source) && req.host === undefined && !req.cwd;
  const pickId = left ?? `ep-${randomUUID()}`;
  const kept = keeps && !left ? keepPick(task.id, {
    id: pickId, at: new Date().toISOString(), source: req.source,
    to: {
      engine: resolveEngine(req.engine), ...(req.model ? { model: req.model } : {}), ...(req.effort ? { effort: req.effort } : {}),
      ...(req.permissionMode ? { permission_mode: req.permissionMode } : {}),
    },
    ...(req.when ? { when: req.when } : {}), ...(req.brief ? { brief: true as const } : req.carry ? { carry: req.carry } : {}), ...wordsOf(req),
  }) : Promise.resolve();
  if (keeps && !left) {
    void kept.then(() => passOver(task.id, pickId)).catch((err: unknown) => {
      log.session.warn('engine switch: the switch a newer pick takes the place of runs on', { taskId: task.id, error: errClause(err) });
    });
  }
  let asked = req;
  const turn = chain.tail.then(async () => {
    await kept;
    if (isSwitching(task.id)) await awaitSwitch(task.id);
    // The next boot runs it, after the switch this stop cut short.
    if (behind && isServerStopping()) throw new EngineSwitchError('Walnut is restarting; this switch runs once it is back', 503, 'server_restarting');
    if (generation <= chain.off) {
      // Kept after the cancel's own look at the list: off it too.
      if (keeps) await dropPicks(task.id, [pickId]);
      throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
    }
    if (chain.latest !== generation) {
      throw new EngineSwitchError('A newer engine pick for this task took the place of this one; a message sent with it is kept and goes with the next one', 409, 'switch_superseded');
    }
    if (!behind) return switchFrom(req, task);
    const now = await readTask();
    if (!keeps) return switchFrom(req, now);
    const waited = picksUpTo(now, pickId);
    // Called off, or taken by a run that began meanwhile.
    if (!waited.length) throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
    asked = { ...req, ...requestWords(joinAsked(waited)), picks: waited.map((p) => p.id) };
    return switchFrom(asked, now);
  });
  chain.tail = turn.catch(() => {});
  const answer = settlePick(turn, () => asked, behind).finally(async () => {
    if (--chain.open > 0 || personPicks.get(task.id) !== chain) return;
    personPicks.delete(task.id);
    // A pick a move took the place of is next.
    if (behind && !left) await runWaitingPicks(task.id);
  });
  // Its words are on the task: the caller is answered now, and what comes of it shows there.
  if (keeps && req.detach && req.message?.trim()) {
    void answer.catch(() => { /* on the task (noteRefusedAfterWait) */ });
    await kept;
    return { state: 'pending', taskId: task.id, switchId: pickId, engine: resolveEngine(req.engine), host: normalizeHost(req.host) };
  }
  return answer;
}

/**
 * A newer pick takes the place of the person's switch that runs, as long as nothing was sent to its engine: the task goes
 * straight to the one wanted now. With a message waiting, sent to the first or since, each keeps its turn (callOff with
 * `only`, as the first one's own Cancel). A switch to another host or folder is no engine passed over.
 */
async function passOver(taskId: string, pickId: string): Promise<void> {
  const task = await (await import('../task-manager.js')).getTask(taskId);
  const sw = task.engine_switch;
  if (!sw?.step || sw.by !== 'human' || sw.move || sw.to.cwd || sw.message || !cancellable.has(sw.id)) return;
  if (picksWaiting(task).some((p) => p.message && p.id !== pickId)) return;
  const { getQueue } = await import('../session-message-queue.js');
  if ((await getQueue(sw.from_session_id)).some((r) => r.status === 'pending' || (r.status === 'parked' && heldForNextSession(r.parkedReason)))) return;
  const { cancelled } = await cancelPendingSwitch(taskId, { only: sw.id });
  if (cancelled) log.session.info('engine switch: a newer pick took the place of one nothing was sent to', { taskId, switchId: sw.id, passed: sw.to.engine, pick: pickId });
}

/** How a person's pick ended, for one that waited: its words are with a switch or a session, or on the task as not sent. */
async function settlePick(turn: Promise<EngineSwitchResult>, asked: () => EngineSwitchRequest, behind: boolean): Promise<EngineSwitchResult> {
  try {
    const out = await turn;
    // A task with no conversation started on them: no switch state took them off the list. A run under way takes them itself.
    if (behind && out.state === 'done') await dropPicks(out.taskId, asked().picks ?? []);
    return out;
  } catch (err) {
    const code = err instanceof EngineSwitchError ? err.code : undefined;
    if (!behind || code === 'switch_superseded' || code === 'switch_cancelled' || code === 'server_restarting') throw err;
    const req = asked();
    // The pick waited, and the task is now on the engine it asked for: that is what the person wanted.
    if (code === 'same_engine') {
      const { taskConversation } = await import('./task-session-claim.js');
      const now = await taskConversation(req.taskId).catch(() => null);
      // What came with this pick is still owed to the task: the session the first pick made takes it.
      if (req.message?.trim()) {
        if (!now) throw err;
        if (req.picks) {
          const claimed = await claimForSession(req.taskId, req.picks, now.claudeSessionId);
          if (!claimed) throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
          await deliverClaimed(req.taskId, claimed);
        } else await sendAskedWords(req.taskId, now.claudeSessionId, { by: by(req.callerSid, undefined, req.source), ...wordsOf(req) }, randomUUID());
      }
      await dropPicks(req.taskId, req.picks ?? []);
      // What a cancelled switch left held for this one: no switch takes it along now.
      if (now && !isSwitching(req.taskId)) await releaseToOldSession(req.taskId, now.claudeSessionId);
      return {
        state: 'done', taskId: req.taskId, switchId: `es-${randomUUID()}`, engine: resolveEngine(req.engine),
        host: normalizeHost(now?.host), ...(now ? { sessionId: now.claudeSessionId } : {}),
      };
    }
    await noteRefusedAfterWait(req, err);
    throw err;
  }
}

/** A request's words as a switch keeps them, and back. */
const wordsOf = (req: EngineSwitchRequest): AskedWords => (req.message?.trim() ? {
  message: req.message, display_text: req.displayText ?? req.message,
  ...(req.dictation ? { dictation: req.dictation } : {}), ...(req.fileWords ? { file_words: true as const } : {}),
} : {});
const requestWords = (w: AskedWords): Pick<EngineSwitchRequest, 'message' | 'displayText' | 'dictation' | 'fileWords'> => (
  { message: w.message ?? '', displayText: w.display_text, dictation: w.dictation, fileWords: w.file_words });

/** The picks a restart left on the task start once its own switch is over (the boot's look, a run's end); returns once looked. Never throws. */
export async function runWaitingPicks(taskId: string): Promise<void> {
  const busy = () => personPicks.has(taskId) || isSwitching(taskId) || delivering.has(taskId) || isServerStopping();
  if (busy()) return;
  await sendCutWords(taskId).catch(() => { /* the task is gone */ });
  const next = await newestLeftPick(taskId);
  if (!next || busy()) return;
  const { pick, engine } = next;
  log.session.info('engine switch: a pick that waited over a restart runs now', { taskId, pick: pick.id, to: engine, words: !!pick.message });
  void keepRunning(keptWork('engineSwitch'), requestEngineSwitch({
    taskId, engine, source: pick.source, detach: true, model: pick.to.model, effort: pick.to.effort, permissionMode: pick.to.permission_mode, when: pick.when,
    ...(pick.brief ? { brief: true } : pick.carry ? { carry: pick.carry } : {}),
  }, pick.id).catch((err: unknown) => log.session.warn('engine switch: that pick did not run', { taskId, pick: pick.id, error: err instanceof Error ? err.message : String(err) })));
}

/** A person's picks per task, run in order (requestEngineSwitch). */
const personPicks = new Map<string, { tail: Promise<unknown>; latest: number; open: number; /** The newest pick asked before a cancel: that one and those before it never run. */ off: number }>();

/** A refusal of a pick that waited for another switch, as a failed switch from the task's current session. */
async function noteRefusedAfterWait(req: EngineSwitchRequest, err: unknown): Promise<void> {
  // The pick's own run already recorded it, with its message: never over that a second time.
  if (isRecordedFailure(err)) return;
  try {
    const { taskConversation, taskSessionRows } = await import('./task-session-claim.js');
    // A task whose first start failed has only that start's row.
    const current = await taskConversation(req.taskId) ?? (await taskSessionRows(req.taskId)).empty[0];
    if (!current) return;
    const { getTask } = await import('../task-manager.js');
    // With what the switch before it left unsent: this record takes that one's place. A move's text is Walnut's own.
    const asker = by(req.callerSid, undefined, req.source);
    const words = joinAsked([asker === 'human' ? unsentWords((await getTask(req.taskId)).engine_switch, current.claudeSessionId) : {}, req.source === 'task-move' ? {} : wordsOf(req)]);
    const state: EngineSwitchState = {
      id: `es-${randomUUID()}`, state: 'failed', at: new Date().toISOString(), from_session_id: current.claudeSessionId,
      ...(current.engine ? { from_engine: current.engine } : {}), to: { engine: resolveEngine(req.engine), host: normalizeHost(current.host) }, by: asker,
      // What was sent with it reached nobody: the line on the task offers it (Send here).
      ...words, ...(words.message ? { typed: true as const } : {}), ...(req.picks ? { picks: req.picks } : {}),
    };
    await fail(req.taskId, state, err);
  } catch { /* the refusal still reaches the caller */ }
}

/** The task's recorded folder when it is (or may be) on this machine: the local menu read takes no other host's path. */
async function cwdHere(task: Pick<Task, 'cwd' | 'cwd_place'>): Promise<string | undefined> {
  if (!task.cwd) return undefined;
  const { folderHostNow } = await import('./folder-host.js');
  const known = await folderHostNow(task);
  return !known || known === LOCAL_HOST ? task.cwd : undefined;
}

/** A model the target engine's menu does not offer is refused at the switch, not at the first message. */
async function refuseUnofferedModel(engine: SessionEngine, model: string | undefined, host: string, cwd: string | undefined): Promise<void> {
  // Only a local ACP engine's menu is read here; nothing else waits on the check.
  if (!model || host !== LOCAL_HOST || !isAcpEngine(engine)) return;
  const { checkSwitchModelOffered, ModelNotOfferedError } = await import('./engine-switch-model.js');
  try {
    await checkSwitchModelOffered(engine, model, { cwd, local: host === LOCAL_HOST });
  } catch (err) {
    if (err instanceof ModelNotOfferedError) throw new EngineSwitchError(err.message, 409, 'model_not_offered');
    throw err;
  }
}

async function switchFrom(req: EngineSwitchRequest, task: Task): Promise<EngineSwitchResult> {
  const engine = resolveEngine(req.engine);
  // An engine behind its own switch that is off: refused before anything changes, on every branch below (engine-switch-gate.ts).
  const off = await (await import('../agents/engine-switch-gate.js')).engineOffNow(engine);
  if (off) throw new EngineSwitchError(`${engineOffSentence(engine)}. Turn it on there, or pick another engine.`, 409, 'engine_off');
  const tm = await import('../task-manager.js');
  const message = req.message ?? '';
  if (isSwitching(task.id)) {
    throw new EngineSwitchError(SWITCH_BUSY, 409, 'switch_in_progress');
  }
  const { taskConversation } = await import('./task-session-claim.js');
  const old = await taskConversation(task.id);
  const switchId = `es-${randomUUID()}`;
  if (!old) {
    await refuseUnofferedModel(engine, req.model, normalizeHost(req.host), await cwdHere(task));
    // The task's rows that never held a conversation (a start that failed) are replaced by this
    // switch, marked as any switch marks the session it leaves: they keep their task link, so a
    // panel still open on one follows the task to the new session. Detached instead, the panel
    // stayed on a session of no task, whose engine picker is locked (2026-11-24).
    const { taskSessionRows } = await import('./task-session-claim.js');
    const { updateSessionRecord } = await import('../session-tracker.js');
    // A row already archived as lost keeps that reason (the start's claim takes it off the task).
    const empty = (await taskSessionRows(task.id)).empty.filter((r) => !r.archive_reason)
      .sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''));
    const replaced = (rows: SessionRecord[], fields: Partial<SessionRecord>) =>
      Promise.all(rows.map((r) => updateSessionRecord(r.claudeSessionId, fields).catch(() => {})));
    await replaced(empty, { archived: true, archive_reason: engineSwitchedReason(engine) });
    const from = empty[0];
    // The folder the replaced session was given, with its host, so the path is never handed to
    // another host (a bare start fell back to the task's own directory, 2026-11-24).
    const fromHost = from ? normalizeHost(from.host) : undefined;
    const keepPlace = !!from?.cwd && (req.host === undefined || normalizeHost(req.host) === fromHost);
    // The user's message a failed start never answered is the new session's first turn.
    // Read under a deadline: an unreachable host never holds the switch.
    // So it is ahead of one a person sends with the pick; an agent's own message goes alone (as in prepare).
    const own = !!message.trim();
    const owed = (own && by(req.callerSid, undefined, req.source) !== 'human') || !from ? undefined : await Promise.race([
      readActiveContext(from).then((c) => unansweredPersonWords(c.messages)).catch(() => undefined),
      new Promise<undefined>((r) => { setTimeout(r, OWED_READ_MS) }),
    ]);
    // With nothing newer the user's words are the first message, as theirs.
    const first = [...(owed ? [own || req.callerSid ? await owedLine(owed, false, { next: own }) : owed] : []), ...(own || !owed ? [message] : [])].join('\n\n');
    const { startSessionForTask } = await import('./task-start.js');
    let started: Awaited<ReturnType<typeof startSessionForTask>>;
    try {
      started = await startSessionForTask({
        taskIdPrefix: task.id, message: first, engine, model: req.model, effort: req.effort, mode: req.permissionMode,
        callerSid: req.callerSid, callerUnproven: req.callerUnproven, expectReply: false, source: req.source, ownMove: true,
        ...(keepPlace ? { host: fromHost, cwd: from!.cwd } : req.host !== undefined ? { host: normalizeHost(req.host) } : {}),
        // Nothing to say: the task's description is not run as if it were (the same as a switch).
        ...(first.trim() ? {} : { idle: true }),
      });
    } catch (err) {
      // A start that failed after its row was made leaves that row as the task's session: the
      // replaced rows point at it (the one-session guard refuses them back beside it). With no row
      // made, they are the task's again, as they were.
      const now = await taskSessionRows(task.id).then((r) => r.rows[0]).catch(() => undefined);
      if (now) await replaced(empty, { supersededBy: now.claudeSessionId });
      else for (const r of empty) await updateSessionRecord(r.claudeSessionId, { archived: r.archived ?? false, archive_reason: undefined }).catch(() => {});
      // Said as any other switch says it (the panel shows this answer after its own "did not start:").
      const at = { engine, host: normalizeHost(req.host ?? fromHost ?? task.start_host?.host) };
      const signIn = signInRefusal(err);
      if (signIn) throw signIn.as;
      const setting = settingRefusal(err, at, { engine: from?.engine, move: false }, switchError);
      if (setting) throw new EngineSwitchError(`${clause(setting.words.message)}.`, 422, ENGINE_CONFIG_CODE);
      if (err instanceof QuickStartError && err.cause) throw new EngineSwitchError(`${startFailureWords(err, { ...at, hostName: await shownHost(at.host) })}.`, 502, 'start_failed');
      throw err;
    }
    if (started.sessionId) await replaced(empty, { supersededBy: started.sessionId });
    if (req.fileWords && started.sessionId) await (await import('./engine-switch-words.js')).fileSwitchWords(task.id, req.displayText ?? message, started.sessionId);
    if (from && started.sessionId) {
      await tm.updateTaskRaw(task.id, {
        engine_switch: {
          id: switchId, state: 'done', at: new Date().toISOString(), from_session_id: from.claudeSessionId,
          ...(from.engine ? { from_engine: from.engine } : {}),
          to: { engine, ...(req.model ? { model: req.model } : {}), ...(keepPlace ? { host: fromHost } : req.host !== undefined ? { host: normalizeHost(req.host) } : {}) },
          session_id: started.sessionId, by: by(req.callerSid, undefined, req.source),
        },
      }, { source: 'engine-switch', emitEvent: true }).catch(() => {});
    }
    return { state: 'done', taskId: task.id, switchId, sessionId: started.sessionId, engine, host: normalizeHost(req.host) };
  }
  const oldHost = normalizeHost(old.host);
  const host = req.host !== undefined ? normalizeHost(req.host) : oldHost;
  // Before the old session stops or its work is packed for the host (revoked-reach.ts op:task_move).
  const revoked = revokedWhy(host, 'The task was not moved');
  if (revoked) throw new EngineSwitchError(revoked, 403, 'host_revoked');
  const move = host !== oldHost;
  // Another folder, or a start from a brief: a new session of the same engine in the same task.
  const toCwd = req.cwd?.trim() ? req.cwd.trim().replace(/(.)\/+$/, '$1') : undefined;
  if (toCwd && !toCwd.startsWith('/') && !toCwd.startsWith('~/')) throw new EngineSwitchError('cwd must be an absolute path', 400, 'bad_cwd');
  const fresh = (!!toCwd && toCwd !== (old.cwd ?? '').replace(/(.)\/+$/, '$1')) || req.brief === true;
  if (!move && !fresh && req.host !== undefined && resolveEngine(old.engine) === engine) {
    throw new EngineSwitchError(`This task already runs on ${await shownHost(host)}`, 400, 'same_host');
  }
  if (!move && !fresh && resolveEngine(old.engine) === engine) {
    throw new EngineSwitchError(`This task already runs on ${engineCaps(engine).displayName}; change its model in the session instead`, 400, 'same_engine');
  }
  if (move) {
    const { getConfig } = await import('../config-manager.js');
    const entry = host === LOCAL_HOST ? null : (await getConfig()).hosts?.[host] as { enabled?: boolean } | undefined;
    if (host !== LOCAL_HOST && (!entry || entry.enabled === false)) throw new EngineSwitchError(unknownHostWords(host), 400, 'unknown_host');
    // A task in an isolated workspace moves too (2026-12-18): the workspace is the task's own, so it
    // rides whole (task-work.ts ownRoots), and the task leaves it behind on its host (prepare).
  }
  // A move from a host that is gone: the old session is stopped here and the work goes on from
  // Walnut's copy of the conversation (host-lost.ts), never a wait for a turn that cannot end.
  const lost = move ? await lostHostOf(old, host) : undefined;
  if (lost) log.session.warn('task move: the old host cannot be reached; the session is stopped here and the work goes on', { taskId: task.id, from: oldHost, to: host, error: lost.error });
  const blocker = await switchHostRefusal(host, engine);
  if (blocker) {
    throw new EngineSwitchError(`${blocker.words}. ${blocker.next}`, 409, 'engine_not_on_host', {
      ...(blocker.detail ? { detail: blocker.detail } : {}),
      ...(move ? {} : { hint: 'A switch keeps the task on its host; to move the work to a host that has the engine, use task_move.' }),
    });
  }
  // Asked before the old session is touched; the run asks again (the host's CLI may have changed by then).
  if (move && req.sameConversation) {
    if (req.brief) throw new EngineSwitchError('A move either continues the same conversation or starts from a summary of it: leave out same_conversation or carry', 400, 'bad_carry');
    const can = !continuesTranscript(old.engine, engine) ? { ok: false, why: 'only a Claude Code session continues in Claude Code' }
      : lost ? { ok: false, why: `${oldHost} cannot be reached, and its transcript is there` } : await continuesOn(host, old);
    if (!can.ok) throw new EngineSwitchError(notContinuedText(host, can.why), 409, 'conversation_not_continued');
  }
  await refuseUnofferedModel(engine, req.model, host, old.cwd ?? await cwdHere(task));
  const waiting = task.engine_switch?.state === 'pending' ? task.engine_switch : undefined;
  const hold: SwitchHold = lost ? 'free' : await switchHold(old, { queue: !req.queueRides, detail: move });
  const busy = !holdsNothing(hold);
  const now = req.callerSid !== old.claudeSessionId && (req.when ?? (req.callerSid || move ? 'turn_end' : 'now')) === 'now';
  // A host that cannot take the work is refused now, with nothing touched (transfer/move-check.ts).
  if (move) {
    const { moveRefusal } = await import('../transfer/move-check.js');
    const refused = await moveRefusal({ host, fromHost: oldHost, engine, later: (busy && !now) || !!req.inLine, ...(req.overrideReadiness ? { override: true } : {}) }, switchError);
    if (refused) throw refused;
  }
  // "Now" on a move that already waits: that one runs, with its own message, unless this one brings words of its own.
  if (move && now && waiting?.move && waiting.from_session_id === old.claudeSessionId && normalizeHost(waiting.to.host) === host
    && resolveEngine(waiting.to.engine) === engine && (!req.model || req.model === waiting.to.model) && sameCarry(req, waiting) && !(message && req.source !== 'task-move')) {
    const run = runEngineSwitch(task.id, { ...waiting, in_line: undefined }, { now });
    if (!req.detach) return run;
    void run.catch((err: unknown) => tellSwitchFailed(task.id, waiting, err));
    return { state: 'switching', taskId: task.id, switchId: waiting.id, fromSessionId: old.claudeSessionId, engine, host };
  }
  if (waiting && waiting.from_session_id === old.claudeSessionId && busy && (!now || (waiting.message && message && !req.picks))) {
    throw new EngineSwitchError(
      `A switch to ${engineCaps(waiting.to.engine).displayName} already waits for this turn to end; cancel it first`, 409, 'switch_pending');
  }
  let replaced = false;
  if (waiting) {
    // A pending pick whose turn is long over (or whose session is no longer the task's): this one replaces it.
    await tm.updateTaskRaw(task.id, (cur) => {
      replaced = cur.engine_switch?.id === waiting.id && cur.engine_switch.state === 'pending';
      return replaced ? { engine_switch: { ...cur.engine_switch!, state: 'failed', error: 'replaced by a newer switch' } } : null;
    }, { source: 'engine-switch', emitEvent: true });
  }
  const { resolveCaller } = await import('./session-send-core.js');
  const caller = await resolveCaller(req.callerSid);
  const { frameStartText, framingCallerOf } = await import('./send-frame.js');
  // Freeze the message's author before it waits or a restart replaces the caller's session.
  // The task's own session asking (an agent moving itself) is not "another task" by name.
  const framed = caller.kind === 'session' ? await framingCallerOf(caller.record) : undefined;
  const asker = by(req.callerSid, caller.kind === 'session' ? caller.record.taskId : undefined, req.source);
  // A waiting pick gives way to this one: another asker counts on it still, and the same asker's words
  // are not carried when this pick has its own.
  if (waiting && replaced && (waiting.by !== asker || (waiting.typed && message && waiting.display_text !== (req.displayText ?? message)))) {
    void tellSwitchAsker([endOfSwitch(task.id, waiting, `a newer ${move ? 'move' : 'switch'}${asker === 'human' ? ' the user asked for' : ''} took its place`)]);
  }
  // A newer pick with no message of its own replaces a waiting switch: that switch's message goes
  // with it, when the same asker made both (a person's pick never carries an agent's move message
  // in that agent's name, and an agent's never a person's).
  // The same for the words a failed one still shows as not sent, whatever this pick brings: it writes over them.
  const unsent = asker === 'human' && unsentWords(task.engine_switch, old.claudeSessionId).message ? task.engine_switch : undefined;
  const held = waiting?.message && (!message || req.picks) ? waiting : unsent;
  const carry = held?.message && held.from_session_id === old.claudeSessionId && held.by === asker ? held : undefined;
  const firstMessage = frameStartText(message, {
    source: req.source, callerSid: req.callerSid, ...(framed ? { caller: framed } : {}),
  });
  // The one before it was called off alone, after it had stopped the turn: this one's new session is told so.
  const before = task.engine_switch;
  const cutBefore = !!req.picks && before?.state === 'failed' && before.error === 'cancelled' && !!before.turn_cut && before.from_session_id === old.claudeSessionId;
  const state: EngineSwitchState = {
    id: switchId, state: 'pending', at: new Date().toISOString(),
    from_session_id: old.claudeSessionId, ...(old.engine ? { from_engine: old.engine } : {}),
    ...(cutBefore ? { turn_cut: true } : {}),
    to: {
      engine, ...(req.model ? { model: req.model } : {}), ...(req.effort ? { effort: req.effort } : {}),
      ...(req.permissionMode ? { permission_mode: req.permissionMode } : {}), host,
      ...(toCwd && (fresh || move) ? { cwd: toCwd } : {}),
    },
    ...(req.brief ? { brief: true as const } : req.carry ? { carry: req.carry } : {}),
    ...(move ? { move: true, from_host: oldHost, ...(old.cwd ? { from_cwd: old.cwd } : {}), ...(await carryRecordsWanted(req.carryRecords || req.sameConversation) ? { carry_records: true } : {}), ...(req.sameConversation ? { same_conversation: true as const } : fellThrough(task.engine_switch, old.claudeSessionId) && await writesSummary() ? { as_text: true as const } : {}) } : {}),
    ...(req.queueRides ? { queue_rides: true as const } : {}),
    ...(move && req.overrideReadiness ? { override_readiness: true as const } : {}),
    ...(move && req.leave?.length ? { leave: req.leave } : {}),
    ...(lost ? { from_host_lost: lost } : {}),
    ...(req.userWords?.trim() ? { user_words: req.userWords.trim().slice(0, 2000) } : {}),
    ...(req.reason?.trim() ? { reason: req.reason.trim().slice(0, 200) } : {}),
    ...(message ? { message: firstMessage, display_text: req.displayText ?? message, ...(req.dictation ? { dictation: req.dictation } : {}) } : {}),
    // Walnut's own handoff words come under this source (the move routes, transfer/in-task.ts).
    ...((message && req.source !== 'task-move') || carry?.typed ? { typed: true as const } : {}),
    ...((req.fileWords && message) || carry?.file_words ? { file_words: true as const } : {}),
    by: asker,
    // The asker by name, for the session's line ("Walnut VP is moving this task..."), so a switch an
    // agent asked for never reads as the result of the person's own click (2026-11-15).
    ...(framed?.title && caller.kind === 'session' && caller.record.taskId !== task.id ? { by_name: framed.title.slice(0, 120) } : {}),
    // The failed one's message sent again with this pick is that message, once.
    ...(carry ? joinAsked([carry, message && !(carry === unsent && carry.message === firstMessage) ? { message: firstMessage, display_text: req.displayText ?? message, dictation: req.dictation, ...(req.fileWords ? { file_words: true as const } : {}) } : {}]) : {}),
    ...(req.picks ? { picks: req.picks } : {}),
  };
  if ((busy && !now) || req.inLine) {
    // A switch a setting refuses is refused now, not parked until the turn ends (the run asks again).
    const setting = await settingPreflight({ engine, host }, { engine: old.engine, move }, switchError);
    if (setting) throw await fail(task.id, state, setting.words, setting.as);
    const { refusal } = await planCarry(old, state, engine, host);
    if (refusal) throw await fail(task.id, state, refusal.words, refusal.as);
    // That read a transcript: another switch may have begun meanwhile, and its record is not this one's to write over.
    if (isSwitching(task.id)) throw new EngineSwitchError(SWITCH_BUSY, 409, 'switch_in_progress');
    if (req.inLine) inLine.add(switchId);
    let wanted = false;
    await tm.updateTaskRaw(task.id, (cur) => {
      wanted = stillWanted(cur, state);
      return wanted ? { engine_switch: { ...state, ...(req.inLine ? { in_line: true as const } : {}) }, ...withoutTaken(cur, state) } : null;
    }, { source: 'engine-switch', emitEvent: true });
    // Its asker runs it when its place comes (runLine); after a restart the boot's resume does.
    if (req.inLine) return { state: 'pending', taskId: task.id, switchId, fromSessionId: old.claudeSessionId, engine, host };
    const { watchPendingSwitch, SWITCH_PENDING_MAX_MS } = await import('./engine-switch-watch.js');
    watchPendingSwitch(task.id, old.claudeSessionId);
    log.session.info('engine switch: pending until the turn ends', { taskId: task.id, switchId, from: old.claudeSessionId, to: engine, hold });
    return {
      state: 'pending', taskId: task.id, switchId, fromSessionId: old.claudeSessionId, engine, host, waitsFor: hold,
      ...(move ? { latestAt: new Date(Date.parse(state.at) + SWITCH_PENDING_MAX_MS).toISOString() } : {}),
    };
  }
  // Another began while this one was checked: refused as its answer, before it reads as under way.
  if (isSwitching(task.id)) throw new EngineSwitchError(SWITCH_BUSY, 409, 'switch_in_progress');
  if (busy) log.session.info('engine switch: runs now, stopping the running turn first', { taskId: task.id, switchId, from: old.claudeSessionId, to: engine });
  if (req.detach) {
    // Its caller has its answer already: a failure is on the task (engine_switch.error), and its asker is told.
    // A person's words are on the task before that answer: a restart before the run's first write would lose them.
    if (asker === 'human' && state.message) {
      let written = false;
      let wanted = true;
      await tm.updateTaskRaw(task.id, (cur) => {
        wanted = stillWanted(cur, state);
        written = wanted && mayRun(cur.engine_switch, state);
        // It waits for nothing: the run begins with this read.
        return written ? { engine_switch: { ...state, step: 'reading' as const }, ...withoutTaken(cur, state) } : null;
      }, { source: 'engine-switch', emitEvent: true });
      if (!wanted) throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
      if (!written) throw new EngineSwitchError(SWITCH_BUSY, 409, 'switch_in_progress');
    }
    void runEngineSwitch(task.id, state, { now }).catch((err: unknown) => tellSwitchFailed(task.id, state, err));
    return { state: 'switching', taskId: task.id, switchId, fromSessionId: old.claudeSessionId, engine, host };
  }
  return runEngineSwitch(task.id, state, { now });
}

/** A person's switch whose run broke before its first write still reads as waiting, and nothing would run it: it failed, and says so. */
async function failUnrun(taskId: string, state: EngineSwitchState, err: unknown): Promise<void> {
  if (state.by !== 'human' || isRecordedFailure(err) || (err instanceof EngineSwitchError && err.code === 'switch_cancelled')) return;
  const { getTask } = await import('../task-manager.js');
  const now = (await getTask(taskId).catch(() => null))?.engine_switch;
  if (now?.id === state.id && now.state === 'pending' && !isSwitching(taskId)) await fail(taskId, state, err);
}

/** A switch that holds no message any more. */
const NO_WORDS = { message: undefined, display_text: undefined, dictation: undefined, file_words: undefined } as const;

/**
 * Cancel a pending switch, or let go of the message a failed one still holds. With
 * `deliver`, that message goes to the task's current session instead. `callerSid`: the session
 * cancelling, unset for a person. An agent whose waiting switch someone else cancels is told.
 */
export interface CancelSwitchOpts {
  deliver?: boolean;
  callerSid?: string;
  /** The id of the one switch (EngineSwitchState.id) or waiting pick (WaitingEnginePick.id) to call off; the others go on. Unset: all. */
  only?: string;
  /** The caller is a page with the message box open: what waited for the switch is handed back to it (`back`) instead of
   *  going to the session that stays. Who asks, for the queue's own record of the rows it takes. */
  toBox?: RowCaller;
}
/** `back`: the messages handed to the box, each as the person sent it, in the shape a Stop hands them back (web hooks/handed-back.ts). */
export interface CancelSwitchResult { cancelled: boolean; delivered?: boolean; words?: string; back?: { messageIds: string[]; messages: string[]; asSent: Array<string | null> } }

export async function cancelPendingSwitch(taskId: string, opts: CancelSwitchOpts = {}): Promise<CancelSwitchResult> {
  // Its message is being sent already (a second press, another page): once is enough.
  if (delivering.has(taskId)) return { cancelled: false };
  if (!opts.deliver) return callOff(taskId, opts);
  delivering.add(taskId);
  try { return await callOff(taskId, { ...opts, toBox: undefined }); } finally { delivering.delete(taskId); }
}
/** Tasks whose cancel hands what waited back to the message box: the run that ends leaves those rows to it. */
const handingBack = new Set<string>();

/** Tasks whose cancelled switch hands its message to the current session now. */
const delivering = new Set<string>();

async function callOff(taskId: string, opts: CancelSwitchOpts): Promise<CancelSwitchResult> {
  const tm = await import('../task-manager.js');
  const { taskConversation } = await import('./task-session-claim.js');
  const conversation = (await taskConversation(taskId))?.claudeSessionId;
  let held: EngineSwitchState | undefined;
  let waited = false;
  // Nothing of the task's switches or waits is left after this one.
  let last = false;
  const back: Array<Pick<HeldRow, 'id' | 'message' | 'asSent'>> = [];
  let mine: WaitingEnginePick | undefined;
  let taken: string | undefined;
  if (opts.toBox) handingBack.add(taskId);
  await tm.updateTaskRaw(taskId, (cur) => {
    const sw = cur.engine_switch;
    // Until its old session is retired nothing of the task has changed: a switch or move that began can still be called off.
    const runs = sw?.state === 'pending' || (sw?.state === 'switching' && !!sw.step && cancellable.has(sw.id));
    const meansRun = !opts.only || sw?.id === opts.only || !!sw?.picks?.includes(opts.only);
    held = meansRun && (runs || (sw?.state === 'failed' && sw.message)) ? sw : undefined;
    // The picks that wait behind it were asked before the cancel: called off with it, or alone when it is past being called off.
    const all = picksWaiting(cur);
    const waiting = !opts.only ? all : meansRun ? [] : picksUpTo(cur, opts.only);
    waited = waiting.length > 0;
    if (!held && !waited) return null;
    last = waiting.length === all.length && (!!held || !isSwitching(taskId));
    // A person's own words go to the session as one message, on the task as such from this same write on (claimForSession).
    const own = held?.by === 'human' && (!held.move || held.typed) ? held : undefined;
    const asked = joinAsked([own ?? {}, ...waiting]);
    // What the canceller gets back: all of it, a pick another window made meanwhile too.
    taken = opts.deliver || opts.toBox ? undefined : asked.display_text;
    if (opts.toBox) for (const w of [...(own ? [own] : []), ...waiting]) if (w.message) back.push({ id: w.id, message: w.message, asSent: asSentOf(w.display_text ?? w.message, w.message) });
    const words = opts.deliver ? asked : {};
    const to = held?.from_session_id ?? conversation;
    mine = words.message && to ? {
      // An id of its own: the pick called off drops its own from the list as it ends.
      id: `ep-${randomUUID()}`, at: new Date().toISOString(), source: 'ui', to: { engine: resolveEngine(waiting.at(-1)?.to.engine ?? held!.to.engine) }, ...words, send_to: to,
    } : undefined;
    if (words.message && !mine) { held = undefined; waited = false; return null; }
    const left = [...(cur.engine_picks ?? []).filter((p) => !waiting.includes(p)), ...(mine ? [mine] : [])];
    return {
      ...(waited || mine ? { engine_picks: left.length ? left : null } : {}),
      ...(held ? { engine_switch: { ...held, ...(runs ? { state: 'failed' as const, error: 'cancelled', step: undefined } : {}), ...(opts.deliver && !own ? {} : NO_WORDS) } } : {}),
    };
  }, { source: 'engine-switch', emitEvent: true });
  if (!held && !waited) { handingBack.delete(taskId); return { cancelled: false }; }
  // Those called off never run, whoever still waits with them (one named alone is off the task's list already).
  const picks = personPicks.get(taskId);
  if (picks && !opts.only) picks.off = picks.latest;
  const ran = held && held.state !== 'failed' ? held : undefined;
  if (ran) cancellable.get(ran.id)?.abort();
  const from = ran?.from_session_id ?? conversation;
  if (ran || last) {
    const work = ran ? inFlight.get(taskId)?.work.catch(() => {}) : undefined;
    try {
      // A pick that still waits takes what is held for the next session along.
      if (opts.toBox && last && from) back.push(...await takeBackHeldRows(from, opts.toBox));
    } finally {
      const release = async () => {
        await work;
        handingBack.delete(taskId);
        if (last && from) await releaseToOldSession(taskId, from, ran?.turn_cut ? { cut: true } : undefined);
      };
      // The box has its words at once: the run reads the conversation to its end before it sees the cancel.
      if (opts.toBox) void keepRunning(keptWork('engineSwitch'), release().catch((err: unknown) => log.session.warn('engine switch: what a cancel left held could not be released', { taskId, error: errClause(err) })));
      else await release();
    }
  } else handingBack.delete(taskId);
  let cancelled: SwitchEnd | undefined;
  if (held && held.state !== 'failed') {
    const { resolveCaller } = await import('./session-send-core.js');
    const caller = await resolveCaller(opts.callerSid);
    if (held.by !== by(opts.callerSid, caller.kind === 'session' ? caller.record.taskId : undefined, 'ui')) {
      cancelled = endOfSwitch(taskId, held, caller.kind === 'human' ? 'the user cancelled it before it ran' : 'it was cancelled before it ran');
    }
  }
  let delivered = false;
  try {
    if (mine) { await deliverClaimed(taskId, mine); delivered = true; }
    // An agent's own message, or a move's text: it stays on the switch until the session has it.
    const asked = held;
    if (opts.deliver && asked?.message && !(asked.by === 'human' && (!asked.move || asked.typed))) {
      const settle = (patch: Partial<EngineSwitchState>) => tm.updateTaskRaw(taskId, (cur) => (
        cur.engine_switch?.id === asked.id ? { engine_switch: { ...cur.engine_switch, ...patch } } : null), { source: 'engine-switch', emitEvent: true });
      try {
        await sendAskedWords(taskId, asked.from_session_id, asked, asked.id);
      } catch (err) {
        await settle({ error: errClause(err) }).catch(() => {});
        throw err;
      }
      delivered = true;
      await settle(NO_WORDS);
    }
  } finally {
    if (cancelled) void tellSwitchAsker([opts.deliver ? { ...cancelled, delivered } : cancelled]);
  }
  return {
    cancelled: true, ...(delivered ? { delivered: true } : {}), ...(taken ? { words: taken } : {}),
    ...(back.length ? { back: { messageIds: back.map((r) => r.id), messages: back.map((r) => r.message), asSent: back.map((r) => r.asSent ?? null) } } : {}),
  };
}

/** Words handed back to a box that is gone: they go to the task's session, each as it was to go. */
export async function sendInstead(taskId: string, back: NonNullable<CancelSwitchResult['back']>): Promise<void> {
  const { taskConversation } = await import('./task-session-claim.js');
  const to = (await taskConversation(taskId))?.claudeSessionId;
  if (!to) return;
  for (const [i, message] of back.messages.entries()) {
    await sendAskedWords(taskId, to, { by: 'human', message, display_text: splitAttachmentHeaders(back.asSent[i] ?? message).text }, randomUUID());
  }
}

/** A person's words on their way to a session (claimForSession): sent under their id, then off the task; not sent, they show as such. */
async function deliverClaimed(taskId: string, words: WaitingEnginePick): Promise<void> {
  sendingNow.add(words.id);
  try { await sendClaimed(taskId, words); } finally { sendingNow.delete(words.id); }
}
const sendingNow = new Set<string>();

async function sendClaimed(taskId: string, words: WaitingEnginePick): Promise<void> {
  const tm = await import('../task-manager.js');
  const SOURCE = { source: 'engine-switch', emitEvent: true } as const;
  try {
    await sendAskedWords(taskId, words.send_to!, { by: 'human', ...words }, words.id);
  } catch (err) {
    // This server stops: the next boot sends them.
    if (isServerStopping()) throw err;
    await tm.updateTaskRaw(taskId, (cur) => {
      const sw = cur.engine_switch;
      // Another switch runs: they stay as they are, and go again once it is over.
      if (sw?.state === 'pending' || sw?.state === 'switching') return null;
      const state: EngineSwitchState = {
        ...(sw?.state === 'failed' && sw.by === 'human' && sw.from_session_id === words.send_to ? sw : { id: `es-${randomUUID()}`, at: words.at, from_session_id: words.send_to!, to: words.to, by: 'human' }),
        ...joinAsked([unsentWords(sw, words.send_to!), words]), state: 'failed', error: errClause(err), typed: true, picks: [words.id],
      };
      return { engine_switch: state, ...withoutTaken(cur, state) };
    }, SOURCE).catch(() => {});
    throw err;
  }
  await dropPicks(taskId, [words.id]);
}

/** The words a restart, or a failed write beside another switch, caught on their way to a session go again, under the id its queue takes once. */
async function sendCutWords(taskId: string): Promise<void> {
  const { getTask } = await import('../task-manager.js');
  for (const words of (await getTask(taskId)).engine_picks ?? []) {
    // One that cannot go is on the task as not sent (or stays for the next look), and holds no other back.
    if (words.send_to && !sendingNow.has(words.id)) await deliverClaimed(taskId, words).catch(() => {});
  }
}

/** The words a switch was asked with, sent to `sessionId` of the task instead; a person's are filed there too (engine-switch-words.ts).
 *  `key`: what they waited under (a switch, a pick); the session's queue takes a message of that key once, so a send run again adds none. */
async function sendAskedWords(taskId: string, sessionId: string, asked: Pick<EngineSwitchState, 'by' | 'message' | 'display_text' | 'dictation' | 'file_words'>, key: string): Promise<void> {
  const message = asked.message!;
  if (asked.file_words) await (await import('./engine-switch-words.js')).fileSwitchWords(taskId, asked.display_text ?? message, sessionId);
  const { sendMessageToSession } = await import('../session-message-queue.js');
  await sendMessageToSession(sessionId, asked.display_text ?? message, {
    source: asked.by === 'human' ? 'ui' : 'engine-switch', taskId, enqueueMessage: message, messageId: `qm-${key}`, onceById: true,
    ...(asked.dictation ? { dictation: asked.dictation } : {}),
  });
}

/** Runs that have stopped nothing yet, by switch id: a cancel ends them, and the summary being written with them. */
const cancellable = new Map<string, AbortController>();

/** `now`: a person's pick, run over whatever holds the session (its turn is stopped first). */
type SwitchRunOpts = { overBackground?: boolean; now?: boolean };

/** Run a recorded (or fresh) switch now. One at a time per task. */
export function runEngineSwitch(taskId: string, state: EngineSwitchState, opts: SwitchRunOpts = {}): Promise<EngineSwitchResult> {
  const running = inFlight.get(taskId);
  if (running) {
    // Another switch of this task began since this one was checked: its result is not this one's.
    return running.switchId === state.id ? running.work
      : Promise.reject(new EngineSwitchError(SWITCH_BUSY, 409, 'switch_in_progress'));
  }
  // A deploy waits while this runs (running-switches.ts, scripts/lib/deploy-queue.sh).
  const marker = markSwitchRunning(taskId, state.move ? `move to ${normalizeHost(state.to.host)}` : `switch to ${resolveEngine(state.to.engine)}`);
  // A move's steps up to the new session's start wait out a dropped link to either host
  // (link-wait.ts): the work's copy, the transcript written there, the reads of the old session.
  // Its reads of the old session, a move's or a switch's in place, wait while that session's host is
  // expected back (its server's restart), and take no older copy of the conversation.
  // From the start on, and a step with its own deadline, leave the wait (noLinkWait).
  const run = async () => withReadWait(state.move ? MOVE_LINK_WAIT_MS : SWITCH_READ_WAIT_MS,
    (await (await import('../session-tracker.js')).getSessionByClaudeId(state.from_session_id))?.host ?? LOCAL_HOST, () => execute(taskId, state, opts));
  const work = (state.move ? withLinkWait(MOVE_LINK_WAIT_MS, run) : run()).then(async (r) => {
    cancellable.delete(state.id);
    inFlight.delete(taskId);
    if (r.state === 'done' && r.fromSessionId && r.sessionId) {
      await carryLateRows(taskId, r.fromSessionId, r.sessionId);
      await handBackIdleAfterSwitch(taskId, r.sessionId);
    }
    // It waits for the session's turn: that session takes messages meanwhile, one held at this look included.
    else if (r.state === 'pending') await releaseToOldSession(taskId, state.from_session_id);
    return r;
  }, async (err: unknown) => {
    cancellable.delete(state.id);
    inFlight.delete(taskId);
    // What came up to this very moment: a run cancelled at its start releases nothing itself, and one that
    // failed released before its last words. A run this server's stop paused keeps them for the next boot.
    if ((err as { code?: unknown } | null)?.code !== 'server_restarting' && !await heldForNext(taskId, err)) await releaseLeft(taskId, state.from_session_id);
    await failUnrun(taskId, state, err);
    throw err;
  }).finally(async () => {
    // A pick a restart left waiting behind this run is next.
    await runWaitingPicks(taskId);
    await clearSwitchRunning(taskId, marker);
  });
  // Often nobody awaits it (`detach`): its last steps are waited out by whoever takes the stores away.
  void keepRunning(keptWork('engineSwitch'), work.catch(() => { /* the caller's, or on the task */ }));
  cutMoveDecided(taskId);
  inFlight.set(taskId, { switchId: state.id, from: state.from_session_id, work, maxMs: state.move || state.brief || state.carry === 'summary' ? MOVE_WAIT_MS : SWITCH_WAIT_MS, move: !!state.move });
  return work;
}

/** A cancelled run leaves what was held for it where it is: the cancel hands it back to the box, or the pick that waits behind takes it along. */
async function heldForNext(taskId: string, err: unknown): Promise<boolean> {
  if ((err as { code?: unknown } | null)?.code !== 'switch_cancelled') return false;
  if (handingBack.has(taskId)) return true;
  const { getTask } = await import('../task-manager.js');
  return picksWaiting(await getTask(taskId).catch(() => ({}))).length > 0;
}

/** The rows a run that did not happen left held on `from`: its own again, or, for a session another switch replaced meanwhile, its task's. Never throws. */
async function releaseLeft(taskId: string, from: string): Promise<void> {
  try {
    if (!await carryIfReplaced(from)) await releaseToOldSession(taskId, from);
  } catch (err) {
    log.session.warn('engine switch: what was held for it could not be released', { taskId, sessionId: from, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The rows of a session a switch or a move already replaced go to its task's session now: nobody delivers
 * them where they are. False when the session is not one, or its switch still runs (that run takes them).
 */
export async function carryIfReplaced(sessionId: string): Promise<boolean> {
  if (switchingFrom(sessionId) !== undefined) return false;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = await getSessionByClaudeId(sessionId);
  if (!rec?.taskId || !isSupersededSession(rec)) return false;
  const to = await activeSessionFor(sessionId);
  if (to === sessionId) return false;
  await carryLateRows(rec.taskId, sessionId, to);
  return true;
}

/**
 * Switches recorded `inLine`, run one after another: a team move's members, or after a restart those its line had
 * left. One that waits for its turn's end does not hold the rest. A failure is told to its asker. Never throws.
 */
export async function runLine(line: ReadonlyArray<{ taskId: string; switchId: string }>, opts: { now?: boolean } = {}): Promise<void> {
  for (const m of line) inLine.add(m.switchId);
  for (const { taskId, switchId } of line) {
    // This server stops: the boot runs the rest.
    if (isServerStopping()) return;
    const { getTask } = await import('../task-manager.js');
    const sw = (await getTask(taskId).catch(() => null))?.engine_switch;
    // Cancelled or replaced while it waited: told by whoever did.
    if (sw?.id === switchId && sw.state === 'pending') {
      // The wait for its turn's end is counted from now, not from when it joined the line.
      const state = { ...sw, in_line: undefined, at: new Date().toISOString() };
      // A member that asked for the team's move cannot cut its own turn (switchFrom).
      await runEngineSwitch(taskId, state, { now: opts.now && state.by !== `task:${taskId}` }).catch((err: unknown) => {
        if ((err as { code?: unknown }).code !== 'switch_cancelled') return tellSwitchFailed(taskId, state, err);
      });
    }
    inLine.delete(switchId);
  }
}

/**
 * A message whose send resolved to the old session while the switch or the move ran lands there
 * after its rows were taken: it goes to the new session too, never stays on an archived one.
 */
export async function carryLateRows(taskId: string, from: string, to: string, attempt = 0): Promise<void> {
  try {
    // Through a transit of its own: a crash or a failed put in between leaves them in the queue
    // file, and the sweep puts them on the task's active session (session-queue-transit.ts).
    const id = `late-${randomUUID()}`;
    const late = await takeQueuedRows(from, id, to);
    if (late.length === 0) return;
    if (!await landHeldRows(to, late, id, { release: true })) return;
    log.session.info('task move: messages that reached the old session late went to the new one', { taskId, from, to, rows: late.length });
  } catch (err) {
    // The take failed: the rows are still on the old session, and the carry is tried again.
    log.session.warn('task move: carrying late messages failed; trying again', { taskId, from, to, attempt, error: err instanceof Error ? err.message : String(err) });
    // No limit: a row on the archived session is delivered by nobody else.
    setTimeout(() => { if (homeWritesStopped()) return; void carryLateRows(taskId, from, to, attempt + 1); }, Math.min(LATE_CARRY_RETRY_MS * 2 ** attempt, LATE_CARRY_MAX_MS)).unref?.();
  }
}
const LATE_CARRY_RETRY_MS = 30_000;
const LATE_CARRY_MAX_MS = 5 * 60_000;

/**
 * A cut move whose new session's start is in doubt, found by the boot (engine-switch-watch.ts): held as a move in
 * flight while `wait` runs, as handOver holds it (engine-switch-records.ts), so a message for the task is held on its
 * old session (MOVE_HELD), no start of the task goes ahead, and the sweep leaves the move's transit to it. Resolves
 * when the wait ended (the boot's resume then runs the move again); this server's stop rejects it, for the next boot.
 */
export async function holdInDoubtMove(taskId: string, state: EngineSwitchState, wait: () => Promise<unknown>): Promise<void> {
  if (inFlight.has(taskId)) return;
  const { keepTransit } = await import('../session-queue-transit.js');
  keepTransit(state.id);
  const done = wait();
  const work = done.then((): EngineSwitchResult => ({
    state: 'switching', taskId, switchId: state.id, fromSessionId: state.from_session_id, engine: resolveEngine(state.to.engine), host: normalizeHost(state.to.host),
  }));
  work.catch(() => { /* this server stops: its waiters read it */ });
  inFlight.set(taskId, { switchId: state.id, from: state.from_session_id, work, maxMs: MOVE_WAIT_MS, move: true });
  void done.then(() => {}, () => {}).finally(() => { if (inFlight.get(taskId)?.work === work) inFlight.delete(taskId); });
  // Held from here on: the caller does not wait for the end.
}

/**
 * The session a message for `sessionId` belongs in: itself, or, for a session an
 * engine switch replaced, its task's active session. Never throws: an unknown answer keeps `sessionId`.
 * While the task's switch or move runs, that is the session it replaces, whose queue holds the message for
 * the new one (movingFrom). `wait`: for the new session itself instead, once it is up.
 */
export async function activeSessionFor(sessionId: string, opts: { messageId?: string; wait?: boolean } = {}): Promise<string> {
  try {
    if (movingFrom({ sessionId })) return sessionId;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sessionId);
    // The session a running switch is starting, or one the task had before: nothing goes into it until the switch
    // stored what the new session carries (review round 5), but the switch's own first message (`qm-<switch id>`).
    const from = rec?.taskId ? movingFrom({ taskId: rec.taskId }) : undefined;
    if (from && !opts.messageId?.startsWith('qm-es-')) {
      if (!opts.wait) return from;
      await awaitSwitch(rec!.taskId!);
    }
    if (!rec || !isSupersededSession(rec) || !rec.taskId) return sessionId;
    const { taskConversation } = await import('./task-session-claim.js');
    const active = await taskConversation(rec.taskId);
    if (active && active.claudeSessionId !== sessionId) {
      log.session.info('engine switch: a message for the replaced session goes to the active one', { from: sessionId, to: active.claudeSessionId, taskId: rec.taskId });
      return active.claudeSessionId;
    }
  } catch { /* keep the address */ }
  return sessionId;
}

/** Wait (bounded) for a switch of `taskId` in flight. True when one was running. */
export async function awaitSwitch(taskId: string, maxMs?: number): Promise<boolean> {
  const running = inFlight.get(taskId);
  if (!running) return false;
  const ms = maxMs ?? running.maxMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([running.work.catch(() => {}), new Promise<void>((r) => { timer = setTimeout(r, ms); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
  return true;
}

async function execute(taskId: string, state: EngineSwitchState, opts: SwitchRunOpts): Promise<EngineSwitchResult> {
  const tm = await import('../task-manager.js');
  const tracker = await import('../session-tracker.js');
  const task = await tm.getTask(taskId);
  const old = await tracker.getSessionByClaudeId(state.from_session_id);
  if (!old || isSupersededSession(old)) {
    throw await fail(taskId, state, new EngineSwitchError('The session this switch started from is gone or already replaced', 409, 'switch_stale'));
  }
  // Where a run a restart cut had got to: this one starts over.
  if (state.step) state = { ...state, step: undefined };
  const engine = resolveEngine(state.to.engine);
  // A lost host that answers again by now (the probe's own connect, a restart picking the move
  // up later): the move goes the usual way, its work packed there and its turn waited for.
  if (state.from_host_lost && (await import('../../providers/daemon-connection.js')).getConnectedDaemonConnection(normalizeHost(old.host))) {
    log.session.info('task move: the old host answers again; the move goes the usual way', { taskId, switchId: state.id, from: old.host });
    state = { ...state, from_host_lost: undefined };
  }
  // The old session's host, except for a move (task_move); a pending switch an older
  // Walnut recorded with `confirm_move` stays put.
  const host = state.move ? normalizeHost(state.to.host) : normalizeHost(old.host);
  const parkedAgain = async (waitsFor: SwitchHold): Promise<EngineSwitchResult> => {
    const { watchPendingSwitch } = await import('./engine-switch-watch.js');
    watchPendingSwitch(taskId, old.claudeSessionId);
    return { state: 'pending', taskId, switchId: state.id, fromSessionId: old.claudeSessionId, engine, host, waitsFor };
  };
  // A lost host's session runs no turn this server can wait for (host-lost.ts).
  const hold = state.from_host_lost ? 'free' : await switchHold(old, { queue: !state.queue_rides, detail: !!state.move });
  if (!holdsNothing(hold) && !opts.now && !(hold === 'background' && opts.overBackground)) {
    // A turn started after the check (a trigger, a peer): the switch waits for it.
    let parked = false;
    await tm.updateTaskRaw(taskId, (cur) => {
      if (!mayRun(cur.engine_switch, state) || !stillWanted(cur, state)) return null;
      parked = true;
      return { engine_switch: { ...state, state: 'pending' }, ...withoutTaken(cur, state) };
    }, { source: 'engine-switch', emitEvent: true });
    if (!parked) throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
    return parkedAgain(hold);
  }
  if (hold === 'background') state = { ...state, background_cut: true };
  // Read before anything is stopped, and kept on the switch: a run after a restart finds the old CLI gone.
  const running = await liveNow(old, { hostLost: !!state.from_host_lost });
  if (running?.tasks.length || (running && !state.left_running)) state = { ...state, left_running: running };
  let claimed = false;
  // From here until the old session is retired a cancel ends it: nothing of the task has changed yet.
  const cancelled = new AbortController();
  cancellable.set(state.id, cancelled);
  await tm.updateTaskRaw(taskId, (cur) => {
    if (!mayRun(cur.engine_switch, state) || !stillWanted(cur, state)) return null;
    claimed = true;
    return { engine_switch: { ...state, state: 'switching', step: 'reading' }, ...withoutTaken(cur, state) };
  }, { source: 'engine-switch', emitEvent: true });
  // Cancelled while it waited (or a newer pick took over): nothing changes.
  if (!claimed) throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
  // A start a setting refuses (a Codex provider that reaches nothing on the host): refused before
  // the old session's turn, process or rows are touched, so the task stays exactly as it was.
  // A check that breaks judges nothing: the start below still refuses what the setting refuses.
  const setting = await settingPreflight({ engine, host }, { engine: old.engine, move: !!state.move }, switchError).catch(() => null);
  if (setting) throw await fail(taskId, state, setting.words, setting.as);
  // Asked again after a wait for the turn or a restart: a summary is never written for an engine that is not there.
  const missing = state.move ? null : await switchHostBlocker(host, engine).catch(() => null);
  if (missing) throw await fail(taskId, state, new EngineSwitchError(`${clause(missing)}.`, 409, 'engine_not_on_host'));
  // The target looked at once more: hours can pass between the ask and the turn's end. A link that dropped
  // is waited for here, while the old session is still whole, not after its stop.
  if (state.move) {
    try {
      const { moveRefusal } = await import('../transfer/move-check.js');
      const refused = await withLinkWait(FIRST_STEP_LINK_WAIT_MS, () => moveRefusal(
        { host, fromHost: normalizeHost(old.host), engine, ...(state.override_readiness ? { override: true } : {}) }, switchError));
      if (refused) throw refused;
    } catch (err) {
      throw await fail(taskId, state, err);
    }
  }
  // Asked again after a wait for the turn or a restart, still before the old session is touched.
  if (state.same_conversation && !state.from_host_lost) {
    const can = await continuesOn(host, old);
    if (!can.ok) throw await fail(taskId, state, new EngineSwitchError(notContinuedText(host, can.why), 409, 'conversation_not_continued'));
  }
  const plan = await planCarry(old, state, engine, host);
  if (plan.refusal) throw await fail(taskId, state, plan.refusal.words, plan.refusal.as);
  log.session.info('engine switch: starting', { taskId, switchId: state.id, from: old.claudeSessionId, fromEngine: resolveEngine(old.engine), to: engine, host });
  // Walnut's status question to the old session: none starts now, one in flight finishes first.
  const { settleStatusQuestion } = await import('./status-question.js');
  const settleAt = Date.now();
  if (!state.from_host_lost) await settleStatusQuestion(old.claudeSessionId).catch(() => {});
  if (Date.now() - settleAt > 500) log.session.info('engine switch: waited for the status question in flight', { taskId, sessionId: old.claudeSessionId, ms: Date.now() - settleAt });
  const inCli = await rowsInCli(old.claudeSessionId);
  let retiredEarly = false;
  let rows: SessionRecord[];
  // The old session's host is waited for while its Walnut server is being replaced: before its turn is judged or
  // stopped, before the conversation is read, and before the session is stopped. True: a turn may have begun or
  // ended meanwhile, so what was judged or read before is judged or read again.
  const hostCameBack = async () => {
    const from = Date.now();
    if (state.from_host_lost || !await jobWaitsForHost(old.host)) return false;
    log.session.info('engine switch: waited for its host\'s server', { taskId, switchId: state.id, sessionId: old.claudeSessionId, host: old.host, waitedMs: Date.now() - from });
    return true;
  };
  // By its record as it is now: a turn that began since this run read it stands only there for an engine with no owner to ask.
  const inTurnNow = async () => (await turnHold(await tracker.getSessionByClaudeId(old.claudeSessionId).catch(() => null) ?? old, { queue: false, owner: true })) === 'turn';
  // A turn that started meanwhile (a trigger, a message its host wrote in, a background command's end) is never cut: the switch waits for it.
  const parkedByTurn = async (): Promise<EngineSwitchResult | null> => {
    if (retiredEarly || state.from_host_lost || !await inTurnNow()) return null;
    await tm.updateTaskRaw(taskId, (cur) => (cur.engine_switch?.id === state.id && cur.engine_switch.state === 'switching' ? { engine_switch: { ...state, state: 'pending', left_running: undefined, background_cut: undefined } } : null), { source: 'engine-switch', emitEvent: true });
    return await parkedAgain('turn');
  };
  try {
    if (await hostCameBack() && (!opts.now || holdsNothing(hold))) {
      const parked = await parkedByTurn();
      if (parked) return parked;
    }
    // A message on its way to an engine that is still starting goes with the task; one its engine has just taken is seen
    // as the turn it is, before that is judged.
    const sent = state.from_host_lost ? 'none' : await takeBackUnsent(old.claudeSessionId);
    if (sent === 'gone' && !opts.now) {
      const parked = await parkedByTurn();
      if (parked) return parked;
    }
    // A turn running now (its own message still reads `processing` in the queue, so the hold may say `queue`).
    if (opts.now && (!holdsNothing(hold) || sent === 'gone') && await inTurnNow()) {
      state = { ...state, turn_cut: true, ...(hold === 'person' ? { asked_person: true as const } : {}) };
      // On the task before the stop: a run after a restart still tells the new session its turn was cut.
      let mine = false;
      await tm.updateTaskRaw(taskId, (cur) => {
        mine = cur.engine_switch?.id === state.id && cur.engine_switch.state === 'switching';
        return mine ? { engine_switch: { ...state, state: 'switching', step: 'reading' } } : null;
      }, { source: 'engine-switch' });
      // Called off first: the turn goes on.
      if (!mine) throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
      retiredEarly = true;
      // Retired before its turn is stopped, so the stop is history, not the task's (no hand-back,
      // no notice to its leader); a failure from here un-retires it (restore).
      await tracker.updateSessionRecord(old.claudeSessionId, { archived: true, archive_reason: engineSwitchedReason(engine) }).catch(() => {});
      // The stop may end its process already, so its host is told now, not only before the stop below (replaced-session.ts).
      void takeSessionFromHostCopy(old.claudeSessionId);
      await stopTurnForSwitch(old.claudeSessionId);
      stoppedOld.add(state.id);
    }
    rows = await tracker.getSessionsForTask(taskId);
  } catch (err) {
    if (retiredEarly) await restore(taskId, old, undefined, new Date().toISOString(), state.id, err);
    if ((err as { code?: unknown } | null)?.code === 'switch_cancelled') throw err;
    throw await fail(taskId, state, err);
  }

  // The summary, while the old session can still write it: nothing of the task has changed yet.
  let summary: HandoffSummary | undefined;
  if (plan.summarise) {
    let refusal: ReturnType<typeof lossRefusal> | undefined;
    // A message for the task is held meanwhile (switch-flight.ts movingFrom): one the old session answered now would not
    // be in the summary. One its host writes in by itself (from a session on the same host) is not held; it goes along
    // with its answer among the newest messages, which are read after the stop.
    try {
      let mine = await noteStep(taskId, state, 'writing_summary');
      const label = (h: string) => (h === LOCAL_HOST ? thisMachine() : h);
      const unread = await unreadContextOf(old, state.id);
      if (mine) {
        summary = await writeHandoffSummary({
          task, old, away: !!state.from_host_lost, chosen: !!state.brief || summaryFirst(state), signal: cancelled.signal, ...(unread ? { unread } : {}),
          // Walnut reads what can be read: of a file whose start cannot, its summary would leave out what the move must not lose.
          sessionOnly: guardsConversation(state) && plan.short?.why === 'start_unreadable',
          messages: async () => {
            const held = state.from_host_lost ? await readCachedContext(old) : await readActiveContext(old);
            // By default only: a conversation Walnut reads in part goes along as it is, never as a summary of that part.
            if (held.missing && summaryFirst(state)) throw new Error('only part of the conversation could be read');
            return held.messages;
          },
          where: state.move ? `from ${label(normalizeHost(old.host))} to ${label(host)}` : 'to a new session',
        }) ?? undefined;
        mine = await noteStep(taskId, state, 'writing_summary');
      }
      if (!mine) throw new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
      if (!summary && plan.short && guardsConversation(state)) {
        refusal = lossRefusal(plan.short, host, switchError, { summary: 'failed' });
        throw refusal.as;
      }
      const parked = await parkedByTurn();
      if (parked) return parked;
    } catch (err) {
      if (retiredEarly) await restore(taskId, old, undefined, new Date().toISOString(), state.id, err);
      // A cancel is on the task already; anything else left the switch under way.
      if ((err as { code?: unknown } | null)?.code === 'switch_cancelled') throw err;
      throw await fail(taskId, state, refusal?.words ?? err, refusal?.as);
    }
  }
  /** The last moment a cancel counts: what follows stops the old session. */
  const pastCancel = async (): Promise<void> => {
    cancellable.delete(state.id);
    if (await noteStep(taskId, state, undefined)) return;
    const err = new EngineSwitchError('This switch was cancelled or replaced', 409, 'switch_cancelled');
    if (retiredEarly) await restore(taskId, old, undefined, new Date().toISOString(), state.id, err);
    throw err;
  };

  // Retire the old session: from here its stop is history, not the task's. Its CLI is stopped
  // through its owner whatever its record says, and nothing new starts until that stop is
  // confirmed (replaced-session.ts; 2026-11-08: a record that said `stopped` over a live CLI got
  // no stop, and the old CLI worked on beside the new session). A stop that does not take puts
  // the task back on the old session and fails the switch.
  const retire = async (left?: { fingerprint: string; messages: number }): Promise<HeldRow[]> => {
    await tracker.updateSessionRecord(old.claudeSessionId, {
      archived: true, archive_reason: engineSwitchedReason(engine), ...(left ? { leftContext: { ...left, at: new Date().toISOString() } } : {}),
    });
    // Its waiting rows go into the switch's transit in the queue file (session-queue-transit.ts):
    // a restart from here on finds them there, never only in this run's memory. A take that
    // cannot be written leaves them on the old session, which stays the task's.
    let taken: HeldRow[];
    try {
      taken = await takeQueuedRows(old.claudeSessionId, state.id);
    } catch (err) {
      await restore(taskId, old, undefined, new Date().toISOString(), state.id, err);
      throw await fail(taskId, state, err, new EngineSwitchError(
        `The session's waiting messages could not be stored for the ${state.move ? 'move' : 'switch'}: ${errClause(err)}. The task stays on its session; ask again.`,
        503, 'queue_not_stored'));
    }
    try {
      const { endReplacedSession } = await import('./replaced-session.js');
      await endReplacedSession(old, { taskId, ...(state.by ? { by: state.by } : {}) });
      stoppedOld.add(state.id);
    } catch (err) {
      await restore(taskId, old, undefined, new Date().toISOString(), state.id, err);
      throw await fail(taskId, state, err, err instanceof EngineSwitchError ? err
        : new EngineSwitchError(err instanceof Error ? err.message : String(err), 409, 'old_session_live'));
    }
    // What was written into its CLI and never read is on no queue once that CLI is gone (unread-lines.ts).
    if (state.from_host_lost) return taken;
    const { inSentOrder } = await import('../session-queue-transit.js');
    return inSentOrder([...await takeUnreadLines(old, state, inCli), ...taken]);
  };
  let prepared: Awaited<ReturnType<typeof prepare>>;
  let held: HeldRow[];
  // What this run reached (pieces of the work set up, or under way, a start): a run a server stop cuts short leaves it to the next.
  const progress = newSwitchProgress();
  if (!state.move) {
    // Read and render before anything changes: a failure here leaves the task as it was.
    try {
      for (let again = HOST_BACK_READS; ; again--) {
        prepared = await prepare(task, old, rows, state, engine, host, retiredEarly || !!state.turn_cut, undefined, summary);
        // The host went and came back under these reads: a turn since would be in neither them nor the queue.
        if (again <= 0 || !await hostCameBack()) break;
        const parked = await parkedByTurn();
        if (parked) return parked;
      }
    } catch (err) {
      // Retired early to stop its turn: it is the task's session again, unlocked and asked as before.
      if (retiredEarly) await restore(taskId, old, undefined, new Date().toISOString(), state.id, err);
      throw await fail(taskId, state, err);
    }
    await pastCancel();
    held = await retire(prepared.left);
  } else {
    // A move stops the old session before its work is copied, so nothing changes under the copy.
    if (await hostCameBack()) {
      const parked = await parkedByTurn();
      if (parked) return parked;
    }
    await pastCancel();
    held = await retire();
    try {
      prepared = await prepare(task, old, rows, state, engine, host, !!state.turn_cut, progress, summary);
    } catch (err) {
      await restore(taskId, old, undefined, new Date().toISOString(), state.id, err);
      throw await fail(taskId, state, err, err instanceof EngineSwitchError ? err : new EngineSwitchError(
        `The move to ${host === LOCAL_HOST ? thisMachine() : host} did not happen: ${errClause(err)}. The task stays where it was.`,
        typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : 502,
        typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'move_failed'), progress);
    }
  }

  // In place, the start goes to the host the old session was just stopped on: gone meanwhile, it is waited for
  // here, or the start would be refused and the switch asked for again by hand.
  if (!state.from_host_lost && normalizeHost(host) === normalizeHost(old.host)) await jobWaitsForHost(old.host);
  // From the start on, no step waits out a dropped link: the new session holds the task, and
  // a message for it, or a deploy, must never wait 10 minutes on a cleanup (link-wait.ts).
  // A message the old session never answered is shown where it goes on, and counts as no turn of the old one's.
  const gone = [...held.flatMap(lineIdsOf), ...prepared.askedAgain];
  const cut = turnCount(prepared.said) - turnCount(withoutWentOnRows(prepared.said, gone));
  if (cut > 0 && prepared.fromTurns) {
    prepared.fromTurns = Math.max(0, prepared.fromTurns - cut);
    if (prepared.resume) prepared.resume.fromTurns = prepared.fromTurns;
  }
  return noLinkWait(async () => {
    // On record first: the new session's chat reads the old one's part the moment it opens, and reads it once.
    await noteWentOn(old.claudeSessionId, prepared.askedAgain);
    const done = await handOver(taskId, state, old, prepared, held, host, engine, progress).catch(async (err: unknown) => {
      await forgetWentOn(old.claudeSessionId, new Set<string | undefined>(prepared.askedAgain));
      throw err;
    });
    // It went on without the message it came with, whose context the old session never read: kept there for a switch back.
    if (prepared.unread) await keepSwitchContext(old.claudeSessionId, prepared.unread);
    return done;
  }).finally(() => stoppedOld.delete(state.id));
}

/** The message `sessionId`'s engine has not been given yet, back in its queue (claude-code-session.ts withdrawUnsent). Never throws. */
async function takeBackUnsent(sessionId: string): Promise<'none' | 'back' | 'gone'> {
  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    return await sessionRunner.withdrawUnsent(sessionId);
  } catch (err) {
    log.session.warn('engine switch: whether a message was on its way to the session could not be read', { sessionId, error: errClause(err) });
    return 'none';
  }
}

/**
 * Runs that stopped their old session (its CLI through its owner, or its turn) on the way: a failure from then on puts
 * it back as the task's session, and fail() records that it had been stopped (old_stopped). Ended with the run.
 */
const stoppedOld = new Set<string>();

/** The new session started (or an earlier one resumed), the task handed to it, the switch recorded done. */
async function handOver(
  taskId: string, state: EngineSwitchState, old: SessionRecord, prepared: Awaited<ReturnType<typeof prepare>>,
  held: HeldRow[], host: string, engine: SessionEngine, progress: SwitchProgress,
): Promise<EngineSwitchResult> {
  const tm = await import('../task-manager.js');
  const tracker = await import('../session-tracker.js');
  // What was held for a move is deliverable where it lands, in a new session or an earlier one resumed: a
  // switch that took the place of a move waiting to run again carries such rows too.
  const landed = (r: HeldRow) => withoutGivenContext(deliverableThere(r), prepared.unread);
  held = held.map(landed);
  if (prepared.resume) {
    const resumed = await resumeEarlier(taskId, state, old, prepared.resume, prepared.transcriptPath, held).catch(async (err: unknown) => {
      log.session.warn('engine switch: resuming the earlier session failed, starting a new one', {
        taskId, sessionId: prepared.resume!.prev.claudeSessionId, error: err instanceof Error ? err.message : String(err),
      });
      await tracker.updateSessionRecord(prepared.resume!.prev.claudeSessionId, {
        archived: true, archive_reason: prepared.resume!.prev.archive_reason, supersededBy: prepared.resume!.prev.supersededBy,
        resumedBySwitch: prepared.resume!.prev.resumedBySwitch, switchContext: undefined,
      }).catch(() => {});
      return null;
    });
    if (resumed) return resumed;
  }

  let sessionId: string | undefined;
  /** Its host never said that it has the new session. */
  let noWord = false;
  const startedAt = new Date().toISOString();
  // A person's Stop, pressed before or while this worked: the new session runs nothing until they speak, and what it
  // was to start with waits there for that (person-stop.ts). Read now, not as the switch began.
  const stoppedByPerson = async () => (state.by === 'human' ? null : heldByPersonStop(await tracker.getSessionByClaudeId(old.claudeSessionId).catch(() => null) ?? old));
  const waits = prepared.message && await stoppedByPerson() ? prepared.message : undefined;
  if (waits) log.session.info('engine switch: a person stopped the task; the new session starts idle', { taskId, switchId: state.id, from: old.claudeSessionId });
  try {
    // On record before anything starts: a server that dies here (no stop to write `interrupted`) must not take a session
    // nobody confirmed for the one that took over. So is what waits for the person: a restart before it is queued there
    // queues it then (engine-switch-watch.ts).
    if (state.move || waits) {
      await tm.updateTaskRaw(taskId, (cur) => (cur.engine_switch?.id === state.id && cur.engine_switch.state === 'switching'
        ? { engine_switch: { ...cur.engine_switch, ...(state.move ? { starting_since: startedAt } : {}), ...(waits ? { start_message: waits } : {}) } } : null), { source: 'engine-switch', emitEvent: false });
    }
    const { startSessionForTask } = await import('./task-start.js');
    const start = () => startSessionForTask({
      taskIdPrefix: taskId, message: waits ? '' : prepared.message, cwd: prepared.cwd, host: host === LOCAL_HOST ? '__local__' : host,
      engine, ...(prepared.model ? { model: prepared.model } : {}), ...(prepared.effort ? { effort: prepared.effort } : {}),
      ...(prepared.subagentModel ? { subagentModel: prepared.subagentModel } : {}),
      ...(prepared.mode ? { mode: prepared.mode } : {}), ...(prepared.codexPreset ? { codexPreset: prepared.codexPreset } : {}), expectReply: false, source: 'engine-switch', ownMove: true, awaitStart: true,
      ...(prepared.message && !waits ? {} : { idle: true }),
      ...(prepared.fork ? { forkedFromSessionId: prepared.fork, ...(prepared.forkCut ? { forkCut: prepared.forkCut } : {}) } : {}),
    });
    for (let again = 1; ; again--) {
      const started = await start();
      sessionId = started.sessionId;
      // No id and no refusal: an engine that names its session itself may still bring one up.
      if (!sessionId) progress.mayRun = true;
      if (!sessionId || started.started === false) throw new Error('the new session did not confirm its start');
      // The old session is given up only for one the host says it has: the answer to a start is lost when its host's
      // server goes away under it, and the start may never have got there.
      const took = await hostTookStart(sessionId);
      if (took === 'took') break;
      noWord = true;
      const { endUnconfirmedStarts } = await import('./engine-switch-restart.js');
      // Back, and without it: asked once more, with the first one let go of.
      if (took === 'unknown' || again <= 0 || await endUnconfirmedStarts(taskId, {
        ...state, interrupted: { at: startedAt, by: '', cause: 'start not confirmed', unconfirmed_start: { session_id: sessionId, since: startedAt } },
      }) !== null) throw new Error('the host did not say that it has the new session');
      log.session.info('engine switch: its host never got the start; it is asked again', { taskId, switchId: state.id, sessionId, host });
      noWord = false;
      sessionId = undefined;
    }
  } catch (err) {
    let owed = false;
    // A start that did not confirm may still have spawned (a daemon timeout): stop it
    // before the old session is the task's again, so two CLIs never share the work.
    if (carriesRecords(state, old.engine, engine) || noWord) {
      // Not back to the old session while this one may run: stopped through its owner first, the move in flight
      // meanwhile, for a bounded time (engine-switch-records.ts stopInDoubtStart).
      try { owed = await stopInDoubtStart(taskId, state, sessionId, startedAt) === 'owed'; } catch (stopErr) { err = stopErr; }
    } else if (sessionId) {
      try {
        const { terminateSession } = await import('./session-lifecycle.js');
        const stopped = await terminateSession(sessionId, { force: true, by: 'walnut', why: 'start_failed' });
        // On a lost host it ends only once that host is back: `terminated` there is no confirmed stop.
        progress.mayRun = stopped?.status !== 'terminated' || !!stopped.hostLost;
      } catch { progress.mayRun = true; }
    } else {
      // It threw before it said which session it made: any this task got since then is stopped, or may still run.
      const { endUnconfirmedStarts } = await import('./engine-switch-restart.js');
      const mayRun = () => { progress.mayRun = true; };
      const why = await endUnconfirmedStarts(taskId, {
        ...state, interrupted: { at: startedAt, by: '', cause: 'start not confirmed', unconfirmed_start: { since: startedAt } },
      }, undefined, mayRun).catch(() => 'not known');
      if (why !== null) mayRun();
    }
    // A stop cut it: that stop may not have reached it (its link is down); the next boot stops it through its owner.
    progress.start = { ...(sessionId ? { session_id: sessionId } : {}), since: startedAt };
    await restore(taskId, old, sessionId, startedAt, state.id, err);
    const where = await shownHost(host);
    const stays = `The task stays on ${await shownHost(normalizeHost(old.host))}; the copied work is kept at ${prepared.cwd ?? 'its task directory'}.${owed ? ` ${where} never confirmed that the new session ended: no message reaches it, and it is stopped as soon as ${where} confirms.` : ''}`;
    const signIn = signInRefusal(err, state.move ? stays : undefined);
    if (signIn) throw await fail(taskId, state, signIn.words, signIn.as, progress);
    // A setting refused the start after the check above (it changed meanwhile): said as that setting.
    const setting = settingRefusal(err, { engine, host }, { engine: old.engine, move: !!state.move, stays }, switchError);
    if (setting) throw await fail(taskId, state, setting.words, setting.as, progress);
    if (err instanceof EngineSwitchError) throw await fail(taskId, state, err, err, progress);
    const why = startFailureWords(err, { engine, host, hostName: where });
    log.session.warn('engine switch: the new session did not start', { taskId, switchId: state.id, engine, host, error: err instanceof Error ? err.message : String(err) });
    throw await fail(taskId, state, new Error(why), new EngineSwitchError(state.move
      ? `The new session on ${where} did not start: ${clause(why)}. ${stays}`
      : `The switch to ${engineCaps(engine).displayName} did not start: ${clause(why)}. The task stays on ${engineCaps(old.engine).displayName}.`,
      502, 'start_failed'), progress);
  }

  // His words this switch carries are filed now that the session that got them is named (engine-switch-words.ts).
  if (state.file_words) await (await import('./engine-switch-words.js')).fileSwitchWords(taskId, state.display_text ?? state.message, sessionId);
  // Its marks below go on its row: a host's session may answer before its row is here.
  if (!await untilRowHere(sessionId)) {
    log.session.warn('engine switch: the new session\'s row did not reach this server in time; its switch marks are held until it arrives', { taskId, sessionId, host });
  }
  // The held rows show under the new session too until they land there (session-queue-transit.ts).
  if (held.length > 0) {
    const { noteTransitTarget } = await import('../session-queue-transit.js');
    await noteTransitTarget(state.id, sessionId);
  }
  const at = new Date().toISOString();
  // What a person left on the old row, as it is now: they may have pinned or noted something while the work moved.
  const left = await tracker.getSessionByClaudeId(old.claudeSessionId).catch(() => null) ?? old;
  // Held, persisted, when the row is still away: a later switch back reads it to resume.
  await writeMarksWhenHere(sessionId, {
    ...carriedRow(left, { sameTranscript: !!prepared.fork }),
    engineSwitch: {
      marks: true,
      fromSessionId: old.claudeSessionId, ...(old.engine ? { fromEngine: old.engine } : {}),
      ...((old.cliModel || old.model || old.acpModel) ? { fromModel: old.cliModel || old.model || old.acpModel } : {}),
      at, carriedTurns: prepared.carried.carriedTurns, trimmedTurns: prepared.carried.trimmedTurns, carriedAs: prepared.carriedAs, ...(prepared.newestOnly ? { newestOnly: true as const } : {}),
      ...(prepared.fromTurns !== undefined ? { fromTurns: prepared.fromTurns } : {}), ...(prepared.carried.partial ? { partial: true as const } : {}),
      compacted: prepared.compacted, ...(prepared.transcriptPath ? { transcriptPath: prepared.transcriptPath } : {}),
      ...(state.move ? { fromHost: normalizeHost(old.host), ...(old.cwd ? { fromCwd: old.cwd } : {}), ...(prepared.leftCopies?.length ? { leftCopies: prepared.leftCopies } : {}) } : {}),
    },
  }).catch((err: unknown) => {
    log.session.warn('engine switch: the new session\'s switch mark could not be written', { taskId, sessionId, error: errClause(err) });
  });
  // A task the person stopped stays stopped wherever something other than them moves it (person-stop.ts).
  const stop = await stoppedByPerson();
  let carriedOver = true;
  if (stop) {
    carriedOver = await carryPersonStop({ ...left, personStop: stop }, sessionId).then(() => true, (err: unknown) => {
      log.session.warn('engine switch: the person\'s stop was not carried over', { taskId, sessionId, error: errClause(err) });
      return false;
    });
    // Pressed while the new session started: its first turn is what they stopped.
    if (!waits && prepared.message) await interruptAs(sessionId, stop.by === 'unknown' ? 'agent' : stop.by);
  }
  // Held there under that mark, or run at once when the person spoke meanwhile, ahead of what they said. Kept for the
  // session's next message when it cannot be queued.
  if (waits) {
    const queued = carriedOver && await sendResumeMessage(taskId, state, sessionId, waits).then(() => true, (err: unknown) => {
      log.session.warn('engine switch: what the new session was to start with could not be queued there; its next message carries it', { taskId, sessionId, error: errClause(err) });
      return false;
    });
    if (!queued) await stashSwitchContext(sessionId, waits, state.id, []).catch(() => {});
  }
  await tracker.updateSessionRecord(old.claudeSessionId, { supersededBy: sessionId, ...(state.move && state.from_host_lost ? { workLeft: { at } } : {}) }).catch(() => {});
  // It may have answered again while the new session started: its connect found no mark then.
  if (state.move && state.from_host_lost) void import('../transfer/fetch-left-work.js').then((m) => m.fetchLeftWorkIfBack(normalizeHost(old.host))).catch(() => { /* said there */ });
  const { retargetRequestsToSession } = await import('../session-requests.js');
  const movedRequests = await retargetRequestsToSession(old.claudeSessionId, sessionId).catch(() => 0);
  // Messages that came since the retire's take (or before a restart cut an earlier try of it) are on the old session:
  // they go too. One that comes after this is held there still, and goes at the end (carryLateRows).
  // Into the same transit as that take: put below in the same write. One that fails
  // leaves them on the old session, for carryLateRows as well.
  const late = await takeQueuedRows(old.claudeSessionId, state.id).catch((err: unknown) => {
    log.session.warn('engine switch: taking the old session\'s late messages failed; they wait there', { taskId, error: err instanceof Error ? err.message : String(err) });
    return [] as HeldRow[];
  });
  // As the transit holds them: the first of these carries the conversation, and must land first.
  held = (await import('../session-queue-transit.js')).inSentOrder([...held, ...late]).map(landed);
  const carried = prepared.context
    ? await stashSwitchContext(sessionId, prepared.context, state.id, held).catch((err: unknown) => {
      log.session.warn('engine switch: the carried context could not be stored; the new session starts without it', { taskId, sessionId, error: errClause(err) });
      return held;
    })
    : held;
  // A put that fails leaves the rows in the transit for the sweep (without the carried context,
  // which then waits on the record for the session's next message).
  if (!await landHeldRows(sessionId, carried, state.id) && prepared.context && carried !== held) {
    await stashSwitchContext(sessionId, prepared.context, state.id, []).catch(() => {});
  }
  held = carried;
  // The move is done: what it carried away from a shared checkout leaves it (backed up first),
  // after the new session holds the task and its messages.
  if (state.move && prepared.clearable) {
    const { clearMovedCopies } = await import('../transfer/task-work.js');
    const cleared = await clearMovedCopies(prepared.clearable, { taskId, sourceHost: normalizeHost(old.host), targetHost: host }).catch(() => [] as string[]);
    if (cleared.length) prepared.moved = [...(prepared.moved ?? []), ...cleared];
  }
  if (prepared.records) {
    // The folder's crons run on one host only: the old host's file is set aside now the new session holds the task.
    const { finishEngineRecords } = await import('../transfer/engine-records.js');
    const done = await finishEngineRecords(prepared.records, normalizeHost(old.host), `xf-${state.id.replace(/^es-/, '')}`);
    if (done) prepared.moved = [...(prepared.moved ?? []), `Scheduled tasks: ${done}.`];
  }
  // The folder the new session runs in: its row's, else the one it was started in.
  const now = await tracker.getSessionByClaudeId(sessionId).catch(() => null);
  const ranIn = now?.cwd ?? prepared.cwd;
  // A move with no model of its own keeps the task's: one that could not be kept is said with what moved.
  const changed = state.move && !state.to.model && resolveEngine(old.engine) === engine && isAcpEngine(engine) ? await acpModelChanged(old, now).catch(() => undefined) : undefined;
  if (changed) prepared.moved = [...(prepared.moved ?? []), changed];
  await tm.updateTaskRaw(taskId, (cur) => ({
    // The task is on the engine its user picked now: a fallback start's note is done.
    engine_fallback: null,
    ...(state.move && state.from_host_lost ? { owed_files: owedFrom(normalizeHost(old.host), at) } : {}),
    // Its folder, and the isolated workspace it leaves (engine-switch-place.ts).
    ...takeoverPlace(cur, { ...state, ...(prepared.returnedInto ? { returned_into: prepared.returnedInto } : {}) }, old.host, host, ranIn),
    engine_switch: {
      ...state, state: 'done', message: undefined, display_text: undefined, dictation: undefined, held_rows: undefined, left_running: undefined, session_id: sessionId,
      error: undefined, interrupted: undefined, step: undefined, start_message: undefined, carried: prepared.carry, carried_turns: prepared.carried.carriedTurns, trimmed_turns: prepared.carried.trimmedTurns,
      ...(prepared.transcriptPath ? { transcript_path: prepared.transcriptPath } : {}),
      ...(prepared.moved ? { moved: prepared.moved } : {}),
      ...(state.move && prepared.running.length ? { running: prepared.running } : {}),
      ...(prepared.files ? { files: prepared.files } : {}), ...(prepared.returnedInto ? { returned_into: prepared.returnedInto } : {}),
      ...(prepared.records ? { records: prepared.records } : {}),
    },
  }), { source: 'engine-switch', emitEvent: true });
  log.session.info('engine switch: done', {
    taskId, switchId: state.id, from: old.claudeSessionId, sessionId, engine, host,
    carriedTurns: prepared.carried.carriedTurns, trimmedTurns: prepared.carried.trimmedTurns,
    tokens: prepared.carried.tokens, budget: prepared.carried.budgetTokens, source: prepared.source, movedRequests, heldRows: held.length,
  });
  // The work is set up there and backed up here: what carried it leaves both hosts, in its own time.
  if (state.move && prepared.clearable) {
    const { waiting } = prepared.clearable;
    releaseMoveLater({
      moveId: `xf-${state.id.replace(/^es-/, '')}`, sourceHost: normalizeHost(old.host), targetHost: host, waiting,
    });
  }
  return {
    state: 'done', taskId, switchId: state.id, fromSessionId: old.claudeSessionId, sessionId, engine, host,
    carriedTurns: prepared.carried.carriedTurns, trimmedTurns: prepared.carried.trimmedTurns,
    ...(prepared.carry.as === 'summary' ? { summary: true as const } : {}),
    ...(prepared.transcriptPath ? { transcriptPath: prepared.transcriptPath } : {}),
    ...(state.move ? { fromHost: normalizeHost(old.host), moved: prepared.moved ?? [] } : {}),
  };
}

/**
 * How this run takes the conversation along (engine-switch-loss.ts): `refusal` when part of it would be lost,
 * `summarise` when its session writes a summary first. A check that breaks judges nothing: prepare reads it again.
 */
async function planCarry(old: SessionRecord, state: EngineSwitchState, engine: SessionEngine, host: string): Promise<{ short: Shortfall | null; summarise: boolean; refusal?: { words: Error; as: Error } }> {
  // It goes on in the old transcript or not at all: never as a summary, whatever is found while it runs.
  if (state.same_conversation) return { short: null, summarise: false };
  const summaries = await writesSummary();
  if (state.brief) return { short: null, summarise: summaries };
  const model = async () => (await keptSettings(old, state, engine, host)).model;
  if (summaries && summaryFirst(state) && await switchNeedsNoSummary(old, state, { engine, host }, model).catch(() => false)) return { short: null, summarise: false };
  const short = await moveShortfall(old, state, { engine, host }, model).catch((err: unknown) => {
    log.session.warn('task move: whether the conversation fits could not be worked out yet', { switchId: state.id, error: err instanceof Error ? err.message : String(err) });
    return null;
  });
  if (summaries && summaryFirst(state) && short?.why !== 'no_copy') return { short, summarise: true };
  if (!short) return { short, summarise: false };
  if (summaries && state.carry !== 'whole' && short.why !== 'no_copy') return { short, summarise: true };
  return { short, summarise: false, ...(guardsConversation(state) ? { refusal: lossRefusal(short, host, switchError) } : {}) };
}

/**
 * The lost host a move of `old` to `host` leaves (host-lost.ts), or undefined when its host answers. Throws why the
 * task may not leave a host that does not. Asked by the move and by its plan (carryPlan), so the two judge alike.
 */
async function lostHostOf(old: SessionRecord, host: string): Promise<EngineSwitchState['from_host_lost']> {
  const oldHost = normalizeHost(old.host);
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  const fromGone = !getConnectedDaemonConnection(oldHost) ? await hostGone(oldHost, { target: host }) : null;
  if (fromGone && !fromGone.gone && fromGone.unreachable) {
    // Packing the work needs the old host; say why it may not go on without it (it was a 502).
    throw new EngineSwitchError(notYetOffWords(await shownHost(oldHost), fromGone.why), 409, 'host_unreachable');
  }
  const lost = fromGone?.gone ? { at: new Date().toISOString(), error: fromGone.error } : undefined;
  if (lost && isAcpEngine(old.engine)) {
    // Its host's ACP worker cannot be told to stop when the host comes back: two agents on one task.
    throw new EngineSwitchError(acpLostWords(await shownHost(oldHost), old.engine), 409, 'host_lost_acp');
  }
  return lost;
}

/** How a move of `old` to another host would take its conversation (GET /tasks/:id/carry-plan); `part`: off a lost host, only its newest part; `refused`: too long, and the summary is switched off. Changes nothing. */
export async function carryPlan(old: SessionRecord, to: { host: string; engine?: SessionEngine; model?: string }): Promise<{ carries: 'whole' | 'summary' | 'part' | 'refused'; why?: 'too_long' | 'start_unreadable' }> {
  const engine = to.engine ?? resolveEngine(old.engine);
  const host = normalizeHost(to.host);
  const carry_records = await carryRecordsWanted(undefined);
  // Off a lost host, Walnut's own copy of the conversation is what would go.
  const lost = await lostHostOf(old, host);
  const state = { move: true, ...(lost ? { from_host_lost: lost } : {}), to: { engine, host, ...(to.model ? { model: to.model } : {}) }, ...(carry_records ? { carry_records } : {}) };
  const short = await moveShortfall(old, state, { engine, host }, async () => (await keptSettings(old, state, engine, host)).model);
  if (!lost && (await defaultCarry()).carry) return { carries: 'summary', ...(short ? { why: short.why === 'start_unreadable' ? short.why : 'too_long' as const } : {}) };
  if (!short) return { carries: 'whole' };
  // Walnut holds no copy of a lost host's conversation: what it recorded of the task is all that goes.
  if (short.why === 'no_copy') return { carries: 'part' };
  return { carries: await writesSummary() ? 'summary' : lost ? 'part' : 'refused', why: short.why === 'start_unreadable' ? short.why : 'too_long' };
}

/** What the switch does now, for the page (EngineSwitchState.step); unset = nothing worth naming. False when it is no longer this run's (cancelled, replaced). */
async function noteStep(taskId: string, state: EngineSwitchState, step: EngineSwitchState['step'] | undefined): Promise<boolean> {
  const tm = await import('../task-manager.js');
  let mine = true;
  await tm.updateTaskRaw(taskId, (cur) => {
    mine = cur.engine_switch?.id === state.id && cur.engine_switch.state === 'switching';
    return mine && cur.engine_switch!.step !== step ? { engine_switch: { ...cur.engine_switch!, step } } : null;
  }, { source: 'engine-switch', emitEvent: true }).catch(() => {});
  return mine;
}

/** Everything the new session needs, computed while nothing has changed yet. */
async function prepare(task: Task, old: SessionRecord, rows: SessionRecord[], state: EngineSwitchState, engine: SessionEngine, host: string, turnCut = false, progress: SwitchProgress = newSwitchProgress(), summary?: HandoffSummary) {
  const oldHost = normalizeHost(old.host);
  let cwd = await folderRunIn(task, old);
  let moveMeta: NonNullable<Parameters<typeof renderCarriedContext>[1]['move']> | undefined;
  let moved: string[] | undefined;
  let files: import('../transfer/move-files.js').MoveFiles | undefined;
  let returnedInto: string[] | undefined;
  let clearable: Pick<import('../transfer/task-work.js').MovedWork, 'clearable' | 'waiting'> | undefined;
  let leftCopies: import('../transfer/task-work.js').LeftCopy[] | undefined;
  /** Why the old folder did not ride whole when it never does (transfer/held-folder.ts), as the move of the work found it. */
  let held: import('../transfer/task-work.js').MovedWork['held'] | undefined;
  let pieces: import('../transfer/carry-types.js').MovedPiece[] = [];
  const { isLaunchReady } = await import('../workspaces/decisions.js');
  const ws = state.move && task.workspace && isLaunchReady(task.workspace) && !task.workspace.left && normalizeHost(task.workspace.host) === oldHost ? task.workspace : undefined;
  const wsRoot = ws ? (ws.root ?? ws.cwd) : undefined;
  const label = (h: string) => (h === LOCAL_HOST ? thisMachine() : h);
  if (state.move && state.from_host_lost) {
    // Nothing can be packed on a host that does not answer: the session starts in its task
    // directory here, and its work there stays where it is (host-lost.ts).
    const { ensureTaskDirOnHost } = await import('./task-dir-place.js');
    const { firstStepOn } = await import('../transfer/task-work.js');
    const made = await firstStepOn(host, () => ensureTaskDirOnHost(task.id, host));
    if ('error' in made) throw new EngineSwitchError(`The task directory could not be made on ${label(host)}: ${made.error}`, made.status, 'target_task_dir');
    cwd = made.path;
    moved = [`Nothing was copied: ${label(oldHost)} could not be reached (${state.from_host_lost.error}). Its task directory, commits and uncommitted changes stay there until it answers again; then they are brought here, beside the work here.`];
    // Its isolated workspace stays there too: the task runs here now, so it no longer steers the task's starts.
    if (wsRoot) {
      moved.push(`${wsRoot}: the task's isolated workspace stayed on ${label(oldHost)} with its work; the task no longer runs in it.`);
    }
    moveMeta = {
      fromHost: label(oldHost), toHost: label(host), ...(old.cwd ? { fromCwd: old.cwd } : {}), cwd: made.path, work: [], steps: [],
      lost: { error: state.from_host_lost.error, ...(task.summary ? { recorded: task.summary.slice(0, 4000) } : {}) },
    };
    log.session.info('task move: from a lost host, nothing copied', { taskId: task.id, switchId: state.id, from: oldHost, to: host, cwd: made.path });
  } else if (state.move) {
    // The task's own work, packed on the old host and set up under its task directory here.
    const { moveTaskWork } = await import('../transfer/task-work.js');
    // A move back: what the move here left on that host returns into its copies while they are unchanged.
    const leftOnTarget = (await import('../transfer/left-copies.js')).leftCopiesOn(host, old, rows);
    // The task's isolated workspace on the old host is all the task's own: it rides whole, and the task leaves it there.
    const work = await moveTaskWork({
      task, session: old, sourceHost: oldHost, targetHost: host, moveId: `xf-${state.id.replace(/^es-/, '')}`, ...(leftOnTarget.length ? { leftOnTarget } : {}),
      ...(wsRoot ? { ownRoots: [wsRoot] } : {}), ...(state.leave ? { leave: state.leave } : {}),
      ...(state.override_readiness || state.interrupted ? { anyRoom: true } : {}),
      // What a run a server stop cut short set up, or was setting up: kept, or set up again in place, never made beside it.
      ...(state.interrupted?.applied?.length ? { done: state.interrupted.applied } : {}),
      ...(state.interrupted?.in_doubt?.length ? { inDoubt: state.interrupted.in_doubt } : {}),
      onApplying: (piece) => { progress.applying.set(piece.dest, piece); },
      onRefused: (dest) => { progress.applying.delete(dest); },
      onApplied: (piece) => { progress.applying.delete(piece.dest); progress.applied.push(piece); },
    });
    cwd = work.cwd;
    // The task runs on the new host now, so its workspace is left behind either way (handOver, engine-switch-place.ts).
    moved = work.summary;
    files = work.files;
    // By the place, not the piece's mark: one a cut run had set up carries none.
    const homes = new Set(leftOnTarget.map((l) => l.path.replace(/\/+$/, '')));
    const into = work.pieces.filter((p) => p.applied && homes.has(p.dest.replace(/\/+$/, ''))).map((p) => p.dest);
    if (into.length) returnedInto = into;
    clearable = work;
    leftCopies = work.leftCopies;
    pieces = work.pieces;
    // What the new host is not set up with, told to the new session and kept with the result.
    const { setupLine } = await import('../transfer/move-check.js');
    const lacks = await setupLine(oldHost, host, engine, old.cwd ?? undefined);
    if (lacks) moved = [...moved, lacks];
    held = work.held;
    moveMeta = {
      fromHost: label(oldHost), toHost: label(host), ...(old.cwd ? { fromCwd: old.cwd } : {}), cwd: work.cwd,
      work: moved, steps: work.pieces.filter((p) => p.steps).map((p) => `### ${p.dest}\n${p.steps}`),
    };
    log.session.info('task move: work moved', { taskId: task.id, switchId: state.id, from: oldHost, to: host, cwd: work.cwd, pieces: work.pieces.length, applied: work.pieces.filter((p) => p.applied).length });
  }
  // The folder rule its start goes by (org-own-folder.ts): Main or an ask back on the machine that holds Walnut's data
  // folder runs in that folder again, and a VP, lead, router or ask elsewhere in its own task directory, whatever
  // repository its old session ran in. Known before the records are carried: they are placed for the folder it starts in.
  if (state.move && moveMeta && moved && !state.to.cwd) {
    const { ownFolderStartCwd } = await import('./org-own-folder.js');
    const rule = await ownFolderStartCwd(task, host === LOCAL_HOST ? undefined : host, {});
    const home = rule && rule.kind !== 'person' ? rule.cwd : null;
    if (home && home !== cwd) {
      const line = `The session runs in ${home}, ${rule?.kind === 'data' ? 'Walnut\'s data folder, where it runs on this machine' : 'its own task directory'}; the work that came along is in ${cwd ?? 'the task directory'}.`;
      moved = [...moved, line];
      moveMeta = { ...moveMeta, cwd: home, work: [...moveMeta.work, line] };
      cwd = home;
    }
  }
  // A folder the asker named (a transfer to another directory): the new session runs there.
  if (state.to.cwd && state.to.cwd !== cwd) {
    const { ensureCwd } = await import('./ensure-cwd.js');
    try { await ensureCwd(state.to.cwd, host === LOCAL_HOST ? undefined : host); }
    catch (err) { throw new EngineSwitchError(`Cannot use the folder ${state.to.cwd} on ${label(host)}: ${errClause(err)}`, 400, 'bad_cwd'); }
    if (moveMeta && moved) {
      const line = `The session runs in ${state.to.cwd}, the folder asked for; the work that came along is in ${cwd ?? 'the task directory'}.`;
      moved = [...moved, line];
      moveMeta = { ...moveMeta, cwd: state.to.cwd, work: [...moveMeta.work, line] };
    }
    cwd = state.to.cwd;
  }

  // Each step's time, in the plan log line below (a switch is a thing the user waits on).
  const t0 = Date.now();
  // A lost host's transcript cannot be read: Walnut's own copy of the conversation stands in.
  const lostHost = state.from_host_lost ? oldHost : undefined;
  const read = lostHost ? await readCachedContext(old) : await readActiveContext(old);
  // A line the old session never read goes on as a message (unread-lines.ts), not as part of what was said.
  const ctx = lostHost ? read : { ...read, messages: read.messages.filter((m) => !m.queued) };
  if (lostHost && moveMeta?.lost) moveMeta.lost.cached = ctx.messages.length > 0;
  const left = await contextFingerprint(ctx.messages);
  const readMs = Date.now() - t0;
  let transcriptError: unknown;
  const transcript = await writeTaskTranscript(task, rows, host, state.id, lostHost ? { cachedFrom: lostHost } : undefined).catch((err: unknown) => {
    log.session.warn('engine switch: the full transcript could not be written', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    transcriptError = err;
    return undefined;
  });
  const transcriptPath = transcript?.path;
  const transcriptGaps = transcript?.gaps.length ? { transcriptGaps: transcript.gaps } : {};
  if (ctx.missing || transcript?.gaps.length) {
    log.session.warn('engine switch: the earlier conversation could not be read back to its start; the new session is told', {
      taskId: task.id, switchId: state.id, ...(ctx.missing ? { missing: ctx.missing } : {}), transcriptGaps: transcript?.gaps.length ?? 0,
    });
  }
  const transcriptMs = Date.now() - t0 - readMs;
  // A move that carries the engine's records never goes without the whole transcript: the new session is told
  // to read it for what the text leaves out (design, section 11: a transcript that failed must stop the move).
  let records: import('../transfer/engine-records.js').EngineRecordsCarry | undefined;
  // A lost old host: an org node's records come from this machine's standby copy of them, when it holds one.
  const lostCopy = state.move && state.from_host_lost && state.carry_records && resolveEngine(old.engine) === 'claude' && resolveEngine(engine) === 'claude'
    ? await (await import('../leader/switch/session-carry.js')).orgCarryCopy().catch(() => null) : null;
  if (lostCopy && moveMeta && cwd) {
    const carried = await carryForMove({ old, state, host, cwd, messages: ctx.messages, copy: { host: LOCAL_HOST, engineDir: lostCopy, ...(old.memoryFolder ? { memoryFolder: old.memoryFolder } : {}) } });
    records = carried.carry;
    moveMeta.records = carried.lines;
  } else if (state.from_host_lost && carriesRecords({ ...state, from_host_lost: undefined }, old.engine, engine) && moveMeta) {
    moveMeta.records = [`Not carried:\n- Claude Code's memory of the old folder: ${label(oldHost)} could not be reached. Walnut brings it, with the files left there, when that host answers again.`];
  } else if (carriesRecords(state, old.engine, engine) && moveMeta && !cwd) {
    // Said to the new session, never skipped in silence.
    moveMeta.records = ['Not carried:\n- Claude Code\'s own records of the old folder (its memory, task list, scheduled tasks): the new folder is not known.'];
  } else if (carriesRecords(state, old.engine, engine) && moveMeta && cwd) {
    if (transcriptError !== undefined) throw new EngineSwitchError(`The task's transcript could not be written on ${label(host)} (${errClause(transcriptError)}), so the move did not happen. The task stays where it was.`, 502, 'transcript_not_written');
    const { taskDirForHost } = await import('./task-dir-place.js');
    const sourceTaskDir = await taskDirForHost(task.id, oldHost).catch(() => null);
    // Its task directory, its isolated workspace, or a VP's or lead's own folder: nobody else's scheduled tasks are in it.
    const { runsInOwnFolder } = await import('./org-own-folder.js');
    const under = (dir: string | null | undefined) => !!dir && !!old.cwd && (old.cwd === dir || old.cwd.startsWith(`${dir.replace(/\/+$/, '')}/`));
    const ownCwd = runsInOwnFolder(task) || under(sourceTaskDir) || under(wsRoot);
    const carried = await carryForMove({ old, state, host, cwd, messages: ctx.messages, ...(sourceTaskDir ? { sourceTaskDir } : {}), ...(held !== undefined ? { held } : {}), ...(ownCwd ? {} : { sharedCwd: true }) });
    records = carried.carry;
    moveMeta.records = carried.lines;
  }
  if (state.same_conversation && !records?.resumed) {
    throw new EngineSwitchError(notContinuedText(label(host), records?.resumeRefused ?? 'its transcript did not come'), 409, 'conversation_not_continued');
  }
  const running = await describeRunning({
    live: state.left_running, messages: ctx.messages, from: label(oldHost), ...(oldHost === LOCAL_HOST && host !== oldHost ? { fromThere: 'the main machine' } : {}), hostLost: !!lostHost,
    commandsOf: (ids) => (lostHost ? Promise.resolve(new Map()) : toolWords(old, ids)),
    // The records carry names them itself (engine-records.ts).
    crons: moveMeta?.records?.length ? [] : (await import('../transfer/engine-records.js')).sessionCronLines(ctx.messages),
    ...(state.move ? { toHost: host === LOCAL_HOST ? 'local' : host, watches: await watchesOn(task.id, oldHost, pieces) } : {}),
  });
  if (state.move) moved = [...(moved ?? []), ...running.lines];
  // The row now, not the one read when the move began: a pick made meanwhile goes along.
  const kept = await keptSettings((await (await import('../session-tracker.js')).getSessionByClaudeId(old.claudeSessionId).catch(() => null)) ?? old, state, engine, host);
  if (kept.left && moved) moved = [...moved, kept.left];
  const window = await targetWindowTokens(engine, kept.model, host, rows);
  // Back to an engine the task used before: resume that session when its history is still a
  // prefix. Never on a move: the work was set up anew in another place.
  const planned = state.move ? { reason: 'a move starts a new session' } : state.brief || summary ? { reason: 'a summary starts a new session' } : await planResume({
    active: old, activeCtx: ctx, rows, engine, host, cwd, model: kept.model, windowTokens: window,
    ...(transcriptPath ? { transcriptPath } : {}), ...transcriptGaps,
  }).catch((err: unknown) => ({ reason: `the check failed: ${err instanceof Error ? err.message : String(err)}` }));
  log.session.info(`engine switch: ${'plan' in planned && planned.plan ? 'resumes the earlier session' : 'starts a new session'}`, {
    taskId: task.id, switchId: state.id, engine, reason: planned.reason, readMs, transcriptMs, planMs: Date.now() - t0 - readMs - transcriptMs,
    ...('plan' in planned && planned.plan ? { sessionId: planned.plan.prev.claudeSessionId, missedTurns: planned.plan.missedTurns, tokens: planned.plan.tokens } : {}),
  });
  const resume = 'plan' in planned ? planned.plan : undefined;
  // The second tier: the new session forks the old transcript placed under its folder, so the context says only
  // where it is now and what came along (engine-records.ts placeForResume); else the conversation goes as text.
  const fork = records?.resumed && moveMeta && !state.brief && !summary ? old.claudeSessionId : undefined;
  // An old session that went back in place and wrote no line since still ends, in its transcript, on the
  // turns it took back: the fork starts at the point it went back to, as every copy of it does (copy-source.ts).
  const forkCut = fork ? await (await import('./copy-source.js')).pendingCutOf(old).catch(() => undefined) : undefined;
  // A context an earlier switch left for this session's next message, never read (review round 3:
  // Claude -> Pi -> Codex with no message lost Claude's conversation): it goes along. A session
  // holding one ran no turn since, so its own history adds nothing but what it resumed with. A
  // summary was written from it too (handoff-summary.ts), so there only its newest messages go.
  const tracker = await import('../session-tracker.js');
  const waiting = await unreadContextOf(old, state.id, ctx.messages);
  // A session that holds nothing, in a task that has a conversation: what the session before it held goes along instead.
  const before = summary || fork || lostHost || waiting || holdsConversation(ctx.messages) ? null : await lastConversationBefore(old, rows);
  if (before) log.session.warn('engine switch: the old session holds nothing of the conversation; what an earlier session held goes along', { taskId: task.id, switchId: state.id, from: old.claudeSessionId, earlier: before.from.claudeSessionId });
  const given = before?.ctx ?? ctx;
  const giver = before?.from ?? old;
  const unread = summary ? undefined : waiting ?? before?.unread;
  const fromTurns = await ownTurns(old, ctx, !!waiting);
  const brief = summary ? { ...summary, asked: !!state.brief }
    : state.brief && given.messages.length ? { ...await briefOf(task, giver, given.messages, oldHost), by: 'walnut' as const, asked: true } : undefined;
  const carried = fork && moveMeta ? renderResumedMoveContext(ctx.messages, moveMeta, { ...(transcriptPath ? { transcriptPath } : {}), ...transcriptGaps, ...(records?.resumed?.asOf ? { copyAsOf: records.resumed.asOf } : {}) }) : await renderCarriedContext(given.messages, {
    fromEngine: resolveEngine(giver.engine), fromModel: giver.cliModel || giver.model || giver.acpModel || undefined,
    toEngine: engine, ...(transcriptPath ? { transcriptPath } : {}), ...transcriptGaps, ...(given.missing ? { missing: given.missing } : {}),
    ...(given.rawTranscriptPath ? { rawTranscriptPath: hostPath(given.rawTranscriptPath, oldHost, host) } : {}), compacted: given.compacted,
    ...(moveMeta ? { move: moveMeta } : {}),
    ...(!moveMeta && state.to.cwd && cwd ? { folder: { to: cwd, ...(old.cwd ? { from: old.cwd } : {}) } } : {}),
    ...(brief ? { brief } : {}), ...(summary && waiting ? { unread: waiting } : {}),
  }, carryBudget(engine, window));
  // The turns of a context that goes along as it waited are turns the new session gets too.
  if (unread) carried.carriedTurns += carriedTurnsIn(unread);
  const { composeHinted, renderHintBlock } = await import('../hints/hint-format.js');
  // No message: no turn now. The context waits for the session's next message (stashSwitchContext),
  // unless the user's last message there got no answer: the new session answers it at once.
  // A finished task moves as it is: nothing in it is asked again (task-move-v1.ts sends it no words either).
  // A message the person sent with the switch is answered beside it. An agent's own message is not: it may be the
  // very turn that asked for the switch, whose words would ask for it again.
  const own = !!state.message?.trim() && !await movesIdle(state, ctx.messages, turnCut || running.items.length > 0 || !!state.background_cut);
  const owed = (own && state.by !== 'human') || (state.move && task.phase === 'COMPLETE') ? undefined : await owedWords(await sinceLeft(ctx, old) ?? ctx.messages, { turnCut, cutHalf: own });
  // Off a lost host, a turn still under way there (as Walnut last saw it) has an unknown outcome: said once, in the
  // owed line when there is one (it answers at once), else in the context the next message reads.
  const lostMidTurn = !!state.from_host_lost && !turnCut && !owed && await lostInTurn(old, ctx.messages);
  const cut = (running.brief ? `\n\n${running.brief}` : state.background_cut ? `\n\n${BACKGROUND_CUT_NOTE}` : '')
    + (state.asked_person ? `\n\n${ASKED_PERSON_NOTE}` : turnCut ? `\n\n${state.move ? MOVE_TURN_CUT_NOTE : TURN_CUT_NOTE}` : '') + (lostMidTurn ? `\n\n${LOST_TURN_NOTE}` : '')
    + (owed && !own ? `\n\n${owedNote({ hostLost: !!state.from_host_lost, half: owed.half })}` : '');
  const budget = carryBudget(engine, window);
  // One budget for everything the next message carries (review round 5: two blocks each under it
  // could pass the window together): over it, the task's transcript (written above for this
  // switch) is named instead.
  let dropped = false;
  const fit = (parts: string[]): string[] => {
    if (!transcriptPath || estimateTokens(parts.join('\n')) <= budget) return parts;
    dropped = true;
    log.session.info('engine switch: the carried context does not fit the target window; it points at the transcript', { taskId: task.id, budget });
    return [renderHintBlock(ENGINE_SWITCH_HINT, `The conversation carried from the engines before is too long for this engine's context window, so it is not repeated here: read the parts you need before you go on. ${transcriptPointer(transcriptPath, transcript?.gaps)}${cut}`)];
  };
  const blocks = fit(unread
    ? [...(given.messages.some((m) => m.role === 'user' || m.role === 'assistant') ? [renderHintBlock(ENGINE_SWITCH_HINT, carried.text)] : []),
      unread, ...(cut ? [renderHintBlock(ENGINE_SWITCH_HINT, cut)] : [])]
    : [renderHintBlock(ENGINE_SWITCH_HINT, carried.text + cut)]);
  // Only pointed at the transcript: not all of it went along, and the record says so.
  if (dropped) carried.partial = true;
  // Checked again over what the new session would really be given (a turn since the ask, a transcript that could not be
  // continued after all, the move's own lines), so a move that is done has lost nothing.
  if (guardsConversation(state) && !fork) {
    const short = summary ? null : await carryShortfall(given, { from: giver.engine, to: engine, windowTokens: window, ...(unread ? { unread } : {}) });
    if (short || dropped || carried.partial) throw lossRefusal(short, host, switchError, { late: true, ...(!summary && state.carry !== 'whole' && await writesSummary() ? { summary: 'next' as const } : {}) }).as;
  }
  if (carried.trimmedTurns > 0) {
    // The user is told in the session (a system row) as well as the model in its context.
    log.session.info('engine switch: carried context trimmed to fit the target window', {
      taskId: task.id, trimmedTurns: carried.trimmedTurns, budgetTokens: carried.budgetTokens,
    });
  }
  if (owed) log.session.info('engine switch: the user\'s last message got no answer; the new session answers it', { taskId: task.id, switchId: state.id });
  // With nothing newer of theirs, the user's words are the message, as theirs (owedNote stands in the block above them).
  const words = own ? [...(owed ? [await owedLine(owed.words, true, { hostLost: !!state.from_host_lost, next: true, half: owed.half })] : []), await switchWords(state)].join('\n\n') : owed?.words ?? '';
  // The session resumed may itself hold a context it never read (resumed idle earlier): it stays,
  // ahead of the turns it missed since (review round 5), under the same one budget.
  const targetUnread = resume ? (await tracker.getSessionByClaudeId(resume.prev.claudeSessionId).catch(() => undefined))?.switchContext?.text : undefined;
  const resumeBlock = resume ? fit([...(targetUnread ? [targetUnread] : []), renderHintBlock(ENGINE_SWITCH_HINT, resume.text + cut)]).join('\n') : undefined;
  const message = words ? composeHinted(words, { before: blocks, after: [] }) : '';
  // The switch's own, else what the old session ran in, never wider (carried-permission.ts).
  const { mode, codexPreset } = state.to.permission_mode ? { mode: state.to.permission_mode, codexPreset: undefined } : await carriedPermission(old, engine, host);
  const { model, effort, subagentModel } = kept;
  const carriedAs = fork ? 'transcript' as const : brief ? 'brief' as const : 'text' as const;
  const newestOnly = !!brief && 'byModel' in brief && brief.byModel === false;
  return {
    unread: waiting, said: ctx.messages, askedAgain: owed && !own ? owed.rows.flatMap(idsOfRow) : [], carriedAs, newestOnly, fromTurns, carry: { as: carried.partial || newestOnly ? 'part' as const : brief ? 'summary' as const : 'whole' as const, ...(brief ? { by: brief.by } : {}) }, message, context: words ? undefined : blocks.join('\n'), cwd, carried, transcriptPath, compacted: ctx.compacted, source: ctx.source, mode, codexPreset, model, effort, subagentModel, left, moved, files, returnedInto, clearable, leftCopies, records, running: running.items,
    ...(fork ? { fork, ...(forkCut ? { forkCut } : {}) } : {}),
    ...(resume && resumeBlock ? { resume: { ...resume, fromTurns, message: words ? composeHinted(words, { before: [resumeBlock], after: [] }) : '', context: words ? undefined : resumeBlock } } : {}),
  };
}

/**
 * A move a person asked for with no instruction, of a task where nothing was going on: no turn was cut, nothing runs on, and
 * the last word was the session's, or a stop. Walnut's own "go on" would only be answered with an acknowledgement, so the new session
 * waits for the person. An agent's move goes on as it was asked.
 */
async function movesIdle(state: EngineSwitchState, messages: readonly { role: string; text: string }[], goingOn: boolean): Promise<boolean> {
  if (!state.move || state.typed || state.by !== 'automation:task-move' || goingOn || state.queue_rides) return false;
  const last = messages.filter((m) => m.role !== 'system' && !!m.text.trim()).at(-1);
  // A turn stopped on purpose, before this move: nobody asked for it to go on either.
  return last?.role === 'assistant' || (last?.role === 'user' && INTERRUPT_MARKER.test(last.text));
}

/**
 * The words the new session starts with (the start takes this line as it is, task-start.ts, so the
 * carried context stays a hint block outside): the person's as they typed them, an agent's in that
 * agent's peer note, and none without a message.
 */
async function switchWords(state: EngineSwitchState): Promise<string> {
  const { frameAsWalnut, frameStartText, framingCallerOf, readsAsPerson } = await import('./send-frame.js');
  if (!state.message?.trim()) return '';
  if (state.by === 'human' || !readsAsPerson(state.message)) return state.message;
  const callerTaskId = state.by?.startsWith('task:') ? state.by.slice('task:'.length) : undefined;
  try {
    if (callerTaskId && callerTaskId !== 'unknown') {
      const tm = await import('../task-manager.js');
      const tracker = await import('../session-tracker.js');
      const sid = (await tm.getTask(callerTaskId)).session_id;
      const rec = sid ? await tracker.getSessionByClaudeId(sid) : undefined;
      if (rec) {
        const caller = await framingCallerOf({ claudeSessionId: rec.claudeSessionId, ...(rec.taskId ? { taskId: rec.taskId } : {}), ...(rec.host ? { host: rec.host } : {}) });
        return frameStartText(state.message, { source: 'engine-switch', caller });
      }
    }
  } catch { /* framed as Walnut's below */ }
  return frameAsWalnut(state.message, state.by ?? 'engine-switch');
}

/** Stop the running turn of `sessionId` as `stoppedBy` does. */
async function interruptAs(sessionId: string, stoppedBy: 'person' | 'stand-in' | 'agent' | 'walnut'): Promise<void> {
  const { bus, EventNames } = await import('../event-bus.js');
  bus.emit(EventNames.SESSION_INTERRUPT, { sessionId, stoppedBy }, ['session-runner'], { source: 'engine-switch' });
}

/**
 * Stop the session's running turn the way the Stop button does, and wait (bounded) for it to
 * end, so the context read next holds the whole turn. A turn still running after
 * SWITCH_TURN_STOP_MS ends with its process, stopped here before the read.
 */
async function stopTurnForSwitch(sessionId: string): Promise<void> {
  const tracker = await import('../session-tracker.js');
  await interruptAs(sessionId, 'walnut');
  const until = Date.now() + switchTurnStopMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 250));
    const rec = await tracker.getSessionByClaudeId(sessionId).catch(() => null);
    if (!rec || (await turnHold(rec, { queue: false, owner: true })) !== 'turn') {
      log.session.info('engine switch: the running turn stopped', { sessionId, waitedMs: switchTurnStopMs - (until - Date.now()) });
      return;
    }
  }
  // Stopped before the context is read (review round 3): a turn that ran on during the read could
  // finish a step the read misses, and the new engine would do it again.
  log.session.warn('engine switch: the running turn did not stop in time; its process is stopped', { sessionId, waitedMs: switchTurnStopMs });
  // Read before that stop: it sets aside all that waits, and only what no CLI was handed goes back in line after it.
  const { getQueue } = await import('../session-message-queue.js');
  const waiting = new Set((await getQueue(sessionId).catch(() => [])).filter((r) => r.status === 'pending').map((r) => r.id));
  let stopId: string | undefined;
  try {
    const { terminateSession } = await import('./session-lifecycle.js');
    const res = await terminateSession(sessionId, { force: true, by: 'walnut', why: 'session_replaced' });
    stopId = res?.stopRequest?.state === 'pending' ? res.stopRequest.id : undefined;
  } catch (err) {
    log.session.warn('engine switch: stopping the old process failed', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
  const settled = Date.now() + switchTurnStopMs;
  while (Date.now() < settled) {
    const rec = await tracker.getSessionByClaudeId(sessionId).catch(() => null);
    if (!rec || !LIVE.has(rec.process_status)) return putBackStopped(sessionId, waiting);
    await new Promise((r) => setTimeout(r, 250));
  }
  // The task stays on it: the stop would end it later, and hold its messages until then (replaced-session.ts).
  const { onlySwitchStop, sessionStops } = await import('./session-stop.js');
  if (stopId) await sessionStops.withdraw(sessionId, stopId, 'the turn the switch or move stopped did not end', onlySwitchStop).catch(() => false);
  await putBackStopped(sessionId, waiting);
  // Never read and start over a turn that may still be changing files: the switch fails and the
  // task stays on this session (the caller restores it).
  throw new EngineSwitchError('The running turn could not be stopped, so the task stays on this session. Stop it, then pick the engine again', 409, 'turn_not_stopped');
}

/** A row the failed start made for the task would block the old one from being its session again. */
async function detachFailedStart(taskId: string, old: SessionRecord, newSid: string | undefined, since: string): Promise<void> {
  const tracker = await import('../session-tracker.js');
  const { detachTaskSession } = await import('./task-session-claim.js');
  for (const r of await tracker.getSessionsForTask(taskId).catch(() => [] as SessionRecord[])) {
    if (r.claudeSessionId !== old.claudeSessionId && !isSupersededSession(r) && (r.claudeSessionId === newSid || (r.startedAt ?? '') >= since)) {
      await detachTaskSession(taskId, r.claudeSessionId, 'engine switch did not start').catch(() => {});
      // The host it was to run on answers for this server while it is away: it is told whose the task is again.
      pushHostSliceForSession(r.claudeSessionId);
    }
  }
}

/**
 * A switch that did not start: the old session is the task's session again, with its rows. While
 * this server stops (`err` came from that stop), only a start that did not confirm is let go of:
 * the switch is paused (fail), and the next boot puts the old session back.
 */
async function restore(taskId: string, old: SessionRecord, newSid: string | undefined, since: string, switchId: string, err: unknown): Promise<void> {
  await detachFailedStart(taskId, old, newSid, since);
  if (interruptedByShutdown(err)) return;
  const tracker = await import('../session-tracker.js');
  await tracker.updateSessionRecord(old.claudeSessionId, { archived: false, archive_reason: undefined }).catch((err: unknown) => log.session.warn('engine switch: restoring the old session failed', {
    taskId, sessionId: old.claudeSessionId, error: err instanceof Error ? err.message : String(err),
  }));
  const tm = await import('../task-manager.js');
  await tm.linkSession(taskId, old.claudeSessionId).catch((err: unknown) => log.session.warn('engine switch: relinking the old session failed', {
    taskId, sessionId: old.claudeSessionId, error: err instanceof Error ? err.message : String(err),
  }));
  // Its host was told it is replaced (endReplacedSession): it is the task's again.
  pushHostSliceForSession(old.claudeSessionId);
  // The old session's delivery outlives this run: it never carries the run's link wait.
  await noLinkWait(async () => {
    // The switch's transit goes back (a put that fails leaves it to the sweep, which puts it here).
    await landHeldRows(old.claudeSessionId, [], switchId);
    // Messages held during a failed move are the old session's again.
    // So are those cut with the turn this switch stopped, in their place, not minutes later (delivery-retry.ts).
    if (!await heldForNext(taskId, err)) await releaseToOldSession(taskId, old.claudeSessionId, { cut: true });
  });
}

/**
 * Whether `state` may take the task's switch slot: it is the recorded pending pick,
 * or a fresh one while no other switch waits or runs. A cancelled or replaced pick never runs.
 */
function mayRun(cur: EngineSwitchState | undefined, state: EngineSwitchState): boolean {
  if (!cur) return true;
  if (cur.id === state.id) return cur.state === 'pending';
  return cur.state !== 'pending' && cur.state !== 'switching';
}

/**
 * Record a failure of THIS switch (never over a newer one), and answer the error to throw: `as`,
 * else `err`. Its message stays, so the user can still send it. A failure this server's own stop
 * caused is a pause instead (engine-switch-restart.ts): the switch stays `switching` for the
 * next boot, with what the run reached (`progress`), and the answer says so.
 */
async function fail(taskId: string, state: EngineSwitchState, err: unknown, as?: unknown, progress?: SwitchProgress): Promise<unknown> {
  const oldStopped = stoppedOld.delete(state.id);
  const paused = await pauseForRestart(taskId, state, err, progress, oldStopped);
  if (paused) {
    // Paused for the next boot: whether its old session was stopped on the way still goes with the answer.
    const answer = new EngineSwitchError(paused, 503, 'server_restarting');
    if (oldStopped) answer.oldStopped = true;
    return noteRecordedFailure(answer, state, null);
  }
  // Lower layers name a host by its alias; the person reads its name, on the task and in the answer.
  const shown = (text: string) => inHostNames(text, [state.to.host, state.from_host]);
  const message = await shown(err instanceof Error ? err.message : String(err));
  for (const e of [err, as]) {
    const said = e instanceof Error ? await shown(e.message) : undefined;
    if (said !== undefined && said !== (e as Error).message) (e as Error).message = said;
  }
  log.session.warn('engine switch failed; the task stays on its session', { taskId, switchId: state.id, error: message });
  const tm = await import('../task-manager.js');
  await tm.updateTaskRaw(taskId, (cur) => {
    const sw = cur.engine_switch;
    if (sw && sw.id !== state.id && (sw.state === 'pending' || sw.state === 'switching')) return null;
    // Called off meanwhile: its words are back with the person.
    if (!stillWanted(cur, state)) return null;
    // A cut run's note is over: this run ended on its own.
    // A move carrying the engine's records keeps the refusal's code too (org/agents-follow.ts tries only what may pass).
    const code = state.carry_records ? (as ?? err as { code?: unknown } | undefined) as { code?: unknown } | undefined : undefined;
    return { engine_switch: { ...state, state: 'failed', error: message, ...(typeof code?.code === 'string' ? { error_code: code.code } : {}), ...(oldStopped ? { old_stopped: true } : {}), held_rows: undefined, left_running: undefined, interrupted: undefined }, ...withoutTaken(cur, state) };
  }, { source: 'engine-switch', emitEvent: true }).catch(() => {});
  // One that failed before it stopped the old session restored nothing: what was held for it since a restart goes back here.
  await noLinkWait(() => releaseToOldSession(taskId, state.from_session_id));
  // A move that had stopped it already: its session goes on with what was cut, told what that was.
  // Not while the start it made may still run: a turn here beside it would be two sessions on one task.
  if ((oldStopped || state.old_stopped) && state.move && !progress?.mayRun) void keepRunning(keptWork('moveCutNotice'), tellCutShort(taskId, state, message));
  const answer = as ?? err;
  if (oldStopped && answer instanceof EngineSwitchError) answer.oldStopped = true;
  // The switch's outcome is on the task already (noteRefusedAfterWait); whoever tells its asker reads the reason.
  return noteRecordedFailure(answer, state, message);
}
