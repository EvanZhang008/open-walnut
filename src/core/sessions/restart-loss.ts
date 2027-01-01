/**
 * Restart loss: pure rules for a session whose process a restart killed.
 *
 * "Was this session interrupted?" is answered from what was RECORDED at its
 * death, never from a time threshold:
 *   - the daemon's fold over the session's stream file (Walnut's own format,
 *     kept on disk across a reboot): a turn still open, background commands
 *     still running (or ended with the host, before the model heard of it: a host
 *     going down stops the commands first), an armed ScheduleWakeup, an armed /loop cron, an open
 *     permission prompt, or a last turn that ended on an error its machine's
 *     outage caused (unheard-failed-turn.ts): over in the fold, cut in fact;
 *   - when the daemon cannot fold it (host offline, file gone, old daemon), the
 *     record's last projected status, which the same fold wrote while it lived;
 *   - the task's phase: NEED_ACTION / TODO / COMPLETE means the work was already
 *     handed back, WAITING means the task parked itself on something.
 *
 * Every piece of in-flight work above dies with the process: a background
 * command is in its process group, a wakeup or cron timer is in its memory. So
 * a WAITING task whose wait rode on one of them is waiting for something that
 * will never come, while a WAITING task with none of them waits on a clock, a
 * trigger or a peer, all of which outlive the process.
 */

import type { SessionSnapshot } from '../../providers/daemon-fold.js'
import { sameStreamEpoch } from '../../providers/stream-epoch-core.js'
import { taskDirLine } from '../work-place.js'
import type {
  RestartLossVerdict,
  RestartLostWork,
  SessionRecord,
  SessionRestartLoss,
  TaskPhase,
} from '../types.js'

export interface LossFacts {
  /** Where the facts came from: the stream fold, or the record's last status. */
  source: 'fold' | 'record'
  turnActive: boolean
  /** The last turn is over, on an error that cut it off (unheard-failed-turn.ts cutTurnError). */
  turnError?: string
  pendingPermission: boolean
  backgroundCount: number
  wakeupArmed: boolean
  cronActive: boolean
  teamActive: boolean
}

/**
 * Facts from a dead session's snapshot. A wakeup counts as lost when it was set
 * to fire after the session's last activity: it never fired, whether its time
 * came during the downtime or is still ahead.
 */
export function factsFromSnapshot(snap: SessionSnapshot, lastActiveMs: number): LossFacts {
  const wakeupAt = typeof snap.wakeupAt === 'number' ? snap.wakeupAt : 0
  return {
    source: 'fold',
    turnActive: !!snap.turnActive,
    pendingPermission: !!snap.pendingPermission,
    backgroundCount: (snap.gatingBgCount ?? 0) + (snap.detachedBgCount ?? 0) + (snap.untoldBgCount ?? 0),
    wakeupArmed: wakeupAt > 0 && Number.isFinite(lastActiveMs) && wakeupAt > lastActiveMs,
    cronActive: !!snap.cronActive,
    teamActive: !!snap.teamActive,
  }
}

/**
 * The host's stream ends before what was already read of it: the machine is back at an earlier state (a
 * snapshot, a copy), and the last turn it folds is an older one. Not so when that stream is a shorter copy
 * Walnut made of the very file that was read (`readEpoch`). A file nothing links to it counts as earlier: a
 * finished turn told to check and carry on costs little, a cut one taken for finished stands still.
 */
export function foldsEarlierState(snap: Pick<SessionSnapshot, 'v' | 'rewrittenFrom' | 'rewrittenEarlier'>, readTo: number | undefined, readEpoch: string | undefined): boolean {
  if (readTo === undefined || snap.v >= readTo) return false
  return !readEpoch || ![snap.rewrittenFrom, ...(snap.rewrittenEarlier ?? [])].some((e) => !!e && sameStreamEpoch(e, readEpoch))
}

/**
 * Facts from the record as it stood before the loss. The projection maps a
 * running turn, a live background command and an armed wakeup all to
 * 'running', so 'running' is "work in flight" without saying which. An 'error'
 * here comes from a runtime discovery site that already proved the cause is
 * infrastructure (a lost connection), which cut the work short the same way.
 */
export function factsFromRecord(before: Pick<SessionRecord, 'process_status' | 'pendingPermission'>): LossFacts {
  return {
    source: 'record',
    turnActive: before.process_status === 'running' || before.process_status === 'error',
    pendingPermission: !!before.pendingPermission,
    backgroundCount: 0,
    wakeupArmed: false,
    cronActive: false,
    teamActive: false,
  }
}

export function lostWork(f: LossFacts): RestartLostWork[] {
  const out: RestartLostWork[] = []
  if (f.turnActive || f.turnError) out.push('turn')
  if (f.backgroundCount > 0) out.push('background')
  if (f.wakeupArmed) out.push('wakeup')
  if (f.cronActive) out.push('cron')
  if (f.teamActive) out.push('team')
  return out
}

export function classifyRestartLoss(input: {
  facts: LossFacts
  /** null = no task, or the task is gone. */
  phase: TaskPhase | null
  /** The task is open, but this host's copy does not hold it, so `phase` is a stand-in (task-standing.ts). */
  phaseUnknown?: boolean
  cwdMissing: boolean
}): { verdict: RestartLossVerdict; reason: string } {
  const { facts, phase } = input
  if (!phase) return { verdict: 'handed_back', reason: 'no task' }
  if (phase !== 'IN_PROGRESS' && phase !== 'WAITING') {
    return { verdict: 'handed_back', reason: `task was ${phase}` }
  }
  if (facts.pendingPermission) return { verdict: 'waiting_user', reason: 'a permission prompt was open' }
  const lost = lostWork(facts)
  if (lost.length === 0) {
    return phase === 'WAITING'
      ? { verdict: 'wait_held', reason: 'waiting on something that outlives the process' }
      : { verdict: 'settled', reason: 'the last turn had finished' }
  }
  // A cut turn shows the task was at work. Helpers alone do not: it may wait on the user already.
  if (input.phaseUnknown && !lost.includes('turn')) return { verdict: 'handed_back', reason: 'no turn was cut, and this host does not hold the task' }
  if (input.cwdMissing) return { verdict: 'cwd_missing', reason: 'the working directory no longer exists' }
  return { verdict: 'resume', reason: `lost: ${lost.join(', ')}` }
}

/** How far apart the death's error write and its loss record may be and still be one death. */
const SAME_DEATH_MS = 10 * 60_000

/**
 * Whether a session in `error` failed in its work, the turn its task, its lead or its askers must
 * hear about. A restart that killed a process whose last turn had already finished (restart recovery
 * found nothing in flight: settled, or a wait that outlives the process) is not: the turn ended as it
 * ended, and only the process is gone. 2026-11-14, 22:27Z: clouddev's daemon restarted, four idle
 * sessions whose last turn was an agent-ack were written `error`, and their lead read four "ended its
 * turn with an ERROR" notices for work that was fine. A loss of an older death (a later real error
 * leaves the old loss on the record) does not count.
 */
export function endedInError(record: Pick<SessionRecord, 'process_status' | 'restartLoss' | 'last_status_change'> | null | undefined): boolean {
  if (record?.process_status !== 'error') return false
  const loss = record.restartLoss
  if (!loss || loss.lost.length > 0 || (loss.verdict !== 'settled' && loss.verdict !== 'wait_held')) return true
  const died = Date.parse(record.last_status_change ?? '')
  const noted = Date.parse(loss.at)
  return !(Number.isFinite(died) && Number.isFinite(noted) && Math.abs(noted - died) <= SAME_DEATH_MS)
}

/** How long a pod's recovery may take before its session's task is its owner's again. */
const POD_BACK_MAX_MS = 24 * 3_600_000
/** How long a session its pod's recovery started may take to be back. */
const POD_START_MS = 4 * 60_000

/** The loss of a session whose machine went: its pod's own recovery brings it back, and restart recovery leaves it alone. */
export function podLoss(s: Pick<SessionRecord, 'process_status' | 'lastActiveAt' | 'pendingPermission'>, at = new Date().toISOString()): SessionRestartLoss {
  return {
    at, by: 'pod', cause: 'host_restart', lost: ['turn'], verdict: 'resume', state: 'queued', reason: 'its pod is brought back',
    // It was at work: restart recovery, if it takes this on (resumeUnfinished), resumes nothing its owner moved since.
    phaseAtLoss: 'IN_PROGRESS',
    // Its pod's own word says what is gone (sessions-back.ts): no second notice beside it.
    told: true, before: { status: s.process_status, lastActiveAt: s.lastActiveAt, permission: !!s.pendingPermission },
  }
}

/** Its pod's recovery has this session, and is not done with it. Read from the record alone, so it holds from the first moment after a restart. */
export function podCarriesOn(loss: SessionRestartLoss | undefined, now = Date.now()): boolean {
  if (loss?.by !== 'pod') return false
  if (loss.state === 'queued') return now - Date.parse(loss.at) <= POD_BACK_MAX_MS
  return loss.state === 'sent' && now - Date.parse(loss.sentAt ?? loss.at) <= POD_START_MS
}

/** Verdicts that keep the task's phase where it was until the resume resolves. */
export function holdsPhase(loss: SessionRestartLoss | undefined): boolean {
  if (!loss) return false
  if (loss.state === 'pending') return true
  return loss.verdict === 'resume' && (loss.state === 'queued' || loss.state === 'sent')
}

/** Order of the resume queue: open turns first, then the most recent work. */
export function resumePriority(loss: SessionRestartLoss, lastActiveMs: number): number {
  const turn = loss.lost.includes('turn') ? 0 : 1
  return turn * 1e15 - (Number.isFinite(lastActiveMs) ? lastActiveMs : 0)
}

function describeCause(loss: SessionRestartLoss, host: string | undefined): string {
  const at = (loss.bootAt ?? loss.at).replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC')
  if (loss.cause === 'machine_reboot') return `This computer rebooted (${at})`
  if (loss.cause === 'host_restart') return `The host ${host ?? ''} or its Walnut server restarted (seen ${at})`.replace('  ', ' ')
  // A switch of Walnut's leader to another machine (or one rolled back) stopped the session (core/leader/switch/home-sessions.ts).
  if (loss.cause === 'leader_switch') return `A switch of Walnut's leader to another machine stopped your session process (${at})`
  return `The Walnut server or its process manager restarted (${at})`
}

function describeLost(loss: SessionRestartLoss): string {
  const parts: string[] = []
  if (loss.lost.includes('turn')) parts.push(loss.turnError ? 'in a turn whose last request to the model had failed' : 'in the middle of a turn')
  if (loss.lost.includes('background')) {
    const n = loss.backgroundCount ?? 0
    parts.push(n > 0 ? `while ${n} background command${n === 1 ? '' : 's'} you started ${n === 1 ? 'was' : 'were'} still running` : 'while background commands you started were still running')
  }
  if (loss.lost.includes('wakeup')) parts.push('while your ScheduleWakeup timer was armed')
  if (loss.lost.includes('cron')) parts.push('while your /loop cron job was armed')
  if (loss.lost.includes('team')) parts.push('while your agent team was working')
  return parts.join(', ')
}

/**
 * The note a session reads on the first message after the loss (whoever sends
 * it). Honest about the cause so the agent does not spend a turn diagnosing its
 * own "failure", and explicit that it must check real state first.
 */
export function buildRestartNotice(loss: SessionRestartLoss, opts: { host?: string } = {}): string {
  const lostText = describeLost(loss)
  const lines: string[] = []
  lines.push(lostText
    ? `[Walnut restart recovery] ${describeCause(loss, opts.host)} and killed your session process ${lostText}. Nothing you did caused it.`
    : `[Walnut restart notice] ${describeCause(loss, opts.host)} while this session was idle, so its process was restarted for this message.`)
  if (lostText) {
    lines.push('Output after the last saved line was lost. Background commands, timers and cron jobs from before the restart are gone and will not report back.')
  }
  if (loss.cause === 'machine_reboot') {
    lines.push('The reboot cleared /tmp: anything kept there (clones, worktrees, builds, logs, evidence) is gone.')
  } else if (loss.cause === 'host_restart') {
    lines.push('If that host rebooted, its /tmp was cleared: anything kept there (clones, worktrees, builds, logs, evidence) may be gone.')
  }
  if (loss.cwd) {
    lines.push(loss.cwdMissing
      ? `Your working directory ${loss.cwd} no longer exists.`
      : `Your working directory is ${loss.cwd}.`)
  }
  // Where work that must outlive a reboot belongs (src/core/work-place.ts).
  lines.push(taskDirLine(loss.taskDir ?? null).trim())
  if (lostText) {
    lines.push('Before continuing, check the real state (files you were editing, whether builds or commands actually finished, git status) instead of assuming your last action completed: how far it got is not certain. Above all, look before you repeat what must not be done twice (a push, a message, a deploy). Start again or re-arm anything you were waiting on, then carry on with the task.')
  }
  return lines.join('\n')
}

/** The body of the resume message itself; the notice above rides in front of it. */
export const RESUME_MESSAGE = 'Continue the task from where the restart stopped you.'

