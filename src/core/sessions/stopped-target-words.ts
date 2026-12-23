/**
 * The words of the stopped-target rule (stopped-target.ts), apart from its reads so the task_send
 * answer (ops/work.ts) loads no session code.
 */
import { clause } from '../../utils/format.js';
import type { StatusReason, TurnRetryReason } from '../types.js';
import type { StopCause } from './machine-stop-model.js';

/** What a stop with no Walnut wait on it means, by its cause. */
export const STOP_CAUSE_WORDS: Readonly<Record<StopCause, string>> = {
  cli_outdated: 'its Claude Code is too old for its model, so its turns fail until Claude Code on that machine is updated',
  endpoint: 'it cannot reach its model endpoint, so its turns fail until the endpoint answers again',
  error: 'its last turn failed; the next message it reads starts a new turn',
};

/** What Walnut stopped doing about a stopped session, by the retry it gave up (or the user turned off). */
export const TURN_GAVE_UP_WORDS: Readonly<Record<TurnRetryReason, string>> = {
  usage_limit: 'Walnut no longer continues it after its usage limit: someone must start it again',
  endpoint_wait: 'Walnut gave up waiting for its model endpoint: someone must start it again',
  restart_recovery: 'Walnut could not restart it: someone must start it again',
  auto_continue: 'Walnut no longer retries its turn: someone must start it again',
  safeguard_switch: 'Walnut found no other model for it: someone must start it again',
  context_recovery: 'Walnut could not compact its conversation: someone must start it again',
};

/** What Walnut is doing about a stopped session it continues by itself (sessions/turn-run.ts), by its wait. */
export const TURN_WAIT_WORDS: Readonly<Record<TurnRetryReason, string>> = {
  usage_limit: 'Walnut continues its turn when its usage limit resets',
  endpoint_wait: 'Walnut continues its turn once its model endpoint answers again (or its Claude Code is updated)',
  restart_recovery: 'Walnut is restarting it after a restart ended it',
  auto_continue: 'Walnut retries its turn within minutes',
  safeguard_switch: 'Walnut is moving it to another model and sending its turn again',
  context_recovery: 'Walnut is compacting its conversation and sending its turn again',
};

/**
 * Why a session moved to error, for a stop that kept no error text (a failed start, a host's
 * report, a snapshot). Every reason a status change can carry, so a new one must say how it reads.
 */
export const STOP_REASON_WORDS: Readonly<Record<StatusReason, string>> = {
  awaiting_spawn: 'its process had not started yet',
  session_started: 'it failed as it started',
  turn_completed: 'its turn ended with an error',
  message_sent: 'it failed on a message sent to it',
  normal_completion: 'its process ended with an error',
  idle_timeout: 'it failed when it was stopped for being idle',
  idle_eviction: 'it failed when it was stopped to make room',
  server_restart: 'a Walnut restart ended it with an error',
  process_exited_no_result: 'its process exited without finishing its turn',
  remote_unreachable: 'its host could not be reached',
  api_error: 'its turn or its start failed with an API error',
  liveness_check_failed: 'its process stopped answering',
  orphan_no_pid: 'its process was gone',
  daemon_reported_exit: 'its host reported that its process exited with an error',
  daemon_reconnected: 'it was found failed when its host reconnected',
  retry_reconnect: 'a retry after its host reconnected failed',
  spawn_outcome_unknown: 'its start did not come back from its host',
  reconciled_authoritative: 'its host reported it failed',
  streaming_evidence_self_heal: 'it was found failed from its own output',
  turn_interrupted: 'its turn was cut off with an error',
  message_not_delivered: 'its host refused to run it',
  user_stopped: 'it ended with an error after a person stopped it',
  user_terminated: 'it ended with an error after a person ended it',
  expected_teardown: 'it ended with an error while Walnut shut it down',
  restart_reinitialize: 'it failed while it restarted',
  auto_recovered: 'it failed after Walnut recovered it',
  auto_recovered_dead: 'Walnut could not recover it',
  snapshot_projection: 'its host reported it failed',
};

export interface StoppedWords {
  taskId?: string; sessionId: string; since: string; sinceAtLeast?: boolean; reason: string; cause: StopCause;
  /** Walnut continues it by itself, and why (sessions/turn-run.ts). */
  waitReason?: TurnRetryReason;
  /** Walnut stopped continuing it. */
  gaveUp?: TurnRetryReason;
  /** An open fault of its machine is what stopped it. */
  machineFault?: boolean;
  /** Not on an error yet: its next turn meets that fault. */
  expected?: boolean;
  /** What stopped it is past: its model ran there since, or it was given another. */
  over?: boolean;
  /** A message is being written to it now. */
  starting?: boolean;
  /** The send asked for a reply: the asker hears if the next turn fails too. */
  asked?: boolean;
}

/** How long ago, in a person's words. */
function ago(since: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(since)) / 60_000));
  if (!Number.isFinite(min)) return '';
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ${min % 60} min ago`;
}

/** One stop, for the sender's answer. */
export function stoppedLine(s: StoppedWords, now = Date.now()): string {
  const when = ago(s.since, now);
  const ownWords = s.waitReason || s.gaveUp || s.cause !== 'error';
  if (s.expected) {
    return `Sessions on the machine and model of ${s.taskId ?? s.sessionId} have failed every turn since ${s.since}${when ? ` (${when})` : ''}: ${clause(s.reason)}. `
      + `It has not failed yet, but its next turn meets the same error${s.cause === 'error' ? '' : `: ${STOP_CAUSE_WORDS[s.cause]}`}.`;
  }
  const what = s.over ? 'what stopped it is past: its model works there again, or it was given another one, so your message starts a turn that should run'
    : s.starting && !s.machineFault ? 'another message is starting a turn there now, so whether it still fails is about to show'
    : s.machineFault && !ownWords ? 'several sessions on its machine stopped on the same error, so its next turn likely fails too'
    : s.waitReason ? TURN_WAIT_WORDS[s.waitReason] : s.gaveUp ? TURN_GAVE_UP_WORDS[s.gaveUp] : STOP_CAUSE_WORDS[s.cause];
  const failsToo = !s.waitReason && !s.gaveUp && s.cause === 'error' && !s.machineFault && s.asked ? ' If that turn fails too, you are told.' : '';
  return `${s.taskId ?? s.sessionId} has stood on an error since ${s.sinceAtLeast ? 'at least ' : ''}${s.since}${when ? ` (${when})` : ''}: ${clause(s.reason)}. ${what.charAt(0).toUpperCase()}${what.slice(1)}.${failsToo}`;
}

/** The sender's answer about a target standing on an error (ops/work.ts task_send). */
export function stoppedTargetAnswerLine(st: (StoppedWords & {
  outcome: string; handedTo?: { taskId: string; title: string }; asker?: { taskId: string; title: string }; userTold?: boolean | 'unknown';
}) | undefined, now = Date.now()): string {
  if (!st) return '';
  const who = st.taskId ?? st.sessionId;
  const head = stoppedLine(st, now);
  switch (st.outcome) {
    case 'hand_up':
      return `${head} So your message went instead to "${st.handedTo?.title}" (${st.handedTo?.taskId}), the nearest working task above it, and ${who} never gets it.${st.asked ? ' The answer comes to you.' : ''}`;
    case 'all_stopped':
      return `${head} No task above it can take it now (each is stopped too, or on a machine that cannot run its model now), so your message went to ${who} all the same: it reads it once its turns work again. `
        + (st.userTold === true ? 'Walnut told the user that this machine is stopped.'
          : st.userTold === false ? 'The user got no letter about it: the stop has just cleared, or the letter could not go out.'
            : 'Walnut is telling the user that this machine is stopped.');
    case 'sender_is_next':
      if (st.asker) {
        return `${head} The nearest working task above it is the one that asked for this, "${st.asker.title}" (${st.asker.taskId}): your message went to ${who} all the same, and it reads it once its turns work again. If it cannot wait: tell that task, do it yourself, or if you lead, pass it to a running or a new task.`;
      }
      return `${head} You are the nearest working task above it: your message went to it all the same, and it reads it once its turns work again. If it cannot wait: do it yourself, or if you lead, pass it to a running or a new task.`;
    default:
      return `${head}`;
  }
}
