/**
 * The switch of phase 2 (docs/plan/one-service-every-host.md): a session on a host whose own
 * service can run it is assembled, run and judged there, and its leader keeps a copy.
 *
 * Two levels, read in ONE place (this file):
 *
 *   the experiment `host_runs_sessions` (core/experimental.ts). It keeps its own switch: "every
 *     experiment on" never turns it on.
 *   `hosts.<name>.runs_sessions` in the leader's config: true turns that one host on even with the
 *     experiment off, false keeps it off even with the experiment on, absent follows the experiment.
 *
 * Two questions, and every caller asks exactly one of them (tests/core/session-channel/switch-readers.test.ts):
 *
 *   hostRunsSessionsFor(config, host)  the leader's start decision for one host (judge-of.ts's
 *                                       start probe, through leader-side.ts hostJudges)
 *   hostRunsSessionsAny(config)         everything else, on any server: the host answering session
 *                                       routes and dialing the door, the door being open, the
 *                                       credential issuer, the companion's listener, the heartbeat.
 *                                       On while the experiment is on or some host is turned on.
 *
 * A host replica reads the leader's config through the config copy, which never carries
 * `hosts.*.runs_sessions` (an older replica would refuse the whole hosts row): the leader's copy
 * says the hosts turned on as the copy-only row `hosts_run_sessions` (replication/config-allowlist.ts).
 * A host replica that keeps no copy follows the leader's word in its own service settings instead
 * (`dialLeaderDoor`, below): the one a leader switch leaves on the old leader's machine.
 *
 * `WALNUT_HOST_RUNS_SESSIONS=1|0` overrides both questions for one process (tests, an isolated service).
 */
import type { Config } from '../types.js'
import { experimentalEnabled } from '../experimental.js'

/** Capability a host's service names when it runs and judges sessions itself. */
export const SESSION_JUDGE_CAP = 'session-judge-v1'
/**
 * Capability a host's service names when its start route also resumes a session the leader ran
 * until now (host-api.ts StartBody `resumeSessionId`): a host from before it would read such a
 * start as a new session, so a leader hands a resume only to a host that names this.
 */
export const SESSION_RESUME_CAP = 'session-resume-v1'
/**
 * Capability a host's service names when its resume also takes an ACP engine's session (Codex and
 * the rest): it asks its runtime for the ACP worker by the row's runtime id and attaches the session
 * to its own daemon. A host naming only SESSION_RESUME_CAP keeps ACP sessions legacy.
 */
export const SESSION_RESUME_ACP_CAP = 'session-resume-acp-v1'
/**
 * Capability a host's service names when it answers the leader's checks of its own sessions as
 * `lifecycle` calls (host-calls.ts: readSessionSupervision, lineAlreadyRan, cancelPendingStart;
 * sessions/host-lifecycle.ts). A host from before it is not asked them (sessions/host-judged-controls.ts).
 */
export const SESSION_HOST_CHECKS_CAP = 'session-host-checks-v1'

/**
 * Capability a host's service names when it answers the transcript reads of the sessions it runs
 * (host-calls.ts `history`, sessions/host-history-reads.ts): a leader reads such a session's
 * history there, parsed, instead of parsing the host's lines itself. Without it, read as before.
 */
export const SESSION_HISTORY_CAP = 'session-history-v1'

/**
 * Capability a host's service names when it takes the stop of a completed task's session itself
 * (host-calls.ts `lifecycle` takeCompletionStop, sessions/host-judged-complete.ts): a session that
 * completed its own task mid-turn is stopped by its host when that turn ends, the wait kept on the
 * host's own row, so neither a leader restart nor the host's own restart cuts the turn. Without
 * it, the leader waits for the turn's end itself and then hands the host the stop, as before.
 */
export const SESSION_COMPLETE_STOP_CAP = 'session-complete-stop-v1'

/**
 * Capability a host's service names when its start route takes the leader's rows of the start's
 * task (host-api.ts StartBody `taskRows`, session-channel/start-task-rows.ts) before it judges the
 * start. A host from before it would pass them on to its runner, so a leader sends none to it.
 */
export const SESSION_TASK_ROWS_CAP = 'session-task-rows-v1'

/**
 * Capability a host's service names when its send route takes them too, before it queues the send's
 * lines (start-task-rows.ts withSwitchedRows). A host from before it would pass them on to its runner.
 */
export const SESSION_SEND_ROWS_CAP = 'session-send-rows-v1'

/**
 * Capability a host's service names when every line its CLI starts is said with the queue rows it
 * carries (`session:user-line` rowIds, the CLI's command lifecycle), and a row that leaves its queue
 * another way is said too (`session:queue-left`, `session:queued-cancelled`): the leader then knows
 * which of his lines that host still holds at each turn end (org/host-held-lines.ts). Without it the
 * leader reads every thread of such a session as not read at its turn end ('all', as before).
 */
export const SESSION_LINE_ROWS_CAP = 'session-line-rows-v1'

/**
 * Capability a host's service names when it resumes its own rows that a reboot or a service restart
 * killed (session-channel/host-resend.ts 'restart-recovery'). The leader then leaves those rows to it
 * (sessions/restart-recovery-side.ts); without it the leader recovers them itself, as before.
 */
export const SESSION_RESTART_RECOVERY_CAP = 'session-restart-recovery-v1'

/**
 * Capability a host's service names when it carries a quiet line of held notes in a quiet turn of its
 * own (host-api.ts QueuedLine `quiet`, sessions/host-quiet-notes.ts): the leader then sends the due
 * notes of a task held for the user (it waits on him, or is snoozed) to such a session on their own,
 * and follows that turn's edges as quiet. Without it they wait for the session's next message, as before.
 */
export const SESSION_QUIET_NOTES_CAP = 'session-quiet-notes-v1'

/**
 * Capability a host's service names when it changes what a session of its own is bound to (its
 * lane, its task and project) on its own row and live session when its leader asks (the
 * `bindSession` lifecycle member, sessions/session-binding.ts). Those fields are the host's, so a
 * leader's own write of them is left out. Without it a side question on that host's session forks
 * a copy of its own (no prewarmed one can be taken), and a side thread there cannot be made a task.
 */
export const SESSION_BIND_CAP = 'session-bind-v1'

type SwitchConfig = Pick<Config, 'experimental' | 'hosts' | 'hosts_run_sessions'>

function forced(): boolean | null {
  const v = process.env.WALNUT_HOST_RUNS_SESSIONS
  return v === '1' ? true : v === '0' ? false : null
}

/** The host keys whose own `runs_sessions` is true (the leader's config), sorted. */
export function hostsTurnedOn(hosts: SwitchConfig['hosts'] | null | undefined): string[] {
  if (!hosts || typeof hosts !== 'object') return []
  return Object.entries(hosts).filter(([, h]) => !!h && (h as { runs_sessions?: unknown }).runs_sessions === true).map(([k]) => k).sort()
}

/** Would a new start on `hostKey` go to its service (given it names SESSION_JUDGE_CAP)? The leader's start decision. */
export function hostRunsSessionsFor(config: Partial<SwitchConfig> | null | undefined, hostKey: string): boolean {
  const f = forced()
  if (f !== null) return f
  const own = (config?.hosts?.[hostKey] as { runs_sessions?: unknown } | undefined)?.runs_sessions
  if (typeof own === 'boolean') return own
  return experimentalEnabled(config?.experimental, 'host_runs_sessions')
}

/** Is the switch on for any host: the experiment, or a host turned on by itself (on a replica, the copy's row). */
export function hostRunsSessionsAny(config: Partial<SwitchConfig> | null | undefined): boolean {
  const f = forced()
  if (f !== null) return f
  if (experimentalEnabled(config?.experimental, 'host_runs_sessions')) return true
  if (hostsTurnedOn(config?.hosts).length > 0) return true
  const copied = config?.hosts_run_sessions
  return Array.isArray(copied) && copied.some((k) => typeof k === 'string' && k !== '')
}

/**
 * The setting a leader switch gives the old leader's host service (core/leader/switch/host-follow.ts
 * oldMachineHostServiceSpec): run the session side and dial the new leader's door. That service gets
 * no config copy (the new leader may not reach its daemon to send one), so without this word it would
 * never start the side that dials, and nothing else would reach it behind a router.
 */
export const DIAL_LEADER_DOOR_SETTING = 'dialLeaderDoor'

let serviceSaysDial = false
const serviceWordListeners = new Set<() => void>()

/**
 * This host service's settings as its daemon hands them in the follower link's view (replica/
 * leader-switch-settings.ts, at every view): keeps the switch's word, and tells the listeners when it changed.
 * Only a settings object decides: one without the word turns it off; a view with no settings at all
 * (a link that dropped, a view before the daemon read its spec) keeps the last word, so the dialer
 * that runs on it goes on dialing.
 */
export function noteServiceSettings(settings: unknown): void {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return
  const next = (settings as Record<string, unknown>)[DIAL_LEADER_DOOR_SETTING] === true
  if (next === serviceSaysDial) return
  serviceSaysDial = next
  for (const fn of [...serviceWordListeners]) { try { fn() } catch { /* a listener's failure is its own */ } }
}

/** Does this host service's own settings say it dials its leader's door (the leader switch's word)? */
export function serviceSaysDialLeaderDoor(): boolean {
  return serviceSaysDial
}

/** Called whenever that word changes; returns the undo. */
export function onServiceWordChanged(fn: () => void): () => void {
  serviceWordListeners.add(fn)
  return () => { serviceWordListeners.delete(fn) }
}

/** Tests: no word heard, no listener. */
export function _resetServiceWordForTesting(): void {
  serviceSaysDial = false
  serviceWordListeners.clear()
}

/** A host replica program that keeps no config copy (configNow): the leader's word decides, not a config. */
const NO_COPY = Symbol('no config copy')

/**
 * This server's config now, or null when it cannot be read. A host replica's config is the leader's
 * copy: before the first copy round it reads the defaults, where the experiment's registry default
 * (on) would start a session side the leader may have turned off, so a host with no copy yet reads
 * no config (NO_COPY), and so off, until the leader's word comes: its first copy (host-switch-follow.ts
 * followHostSwitch starts the side then), or the switch's word in this service's settings.
 */
async function configNow(): Promise<Config | typeof NO_COPY | null> {
  try {
    const [{ getConfig }, { isHostReplicaProgram }] = await Promise.all([import('../config-manager.js'), import('../server-role.js')])
    if (isHostReplicaProgram() && !(await (await import('../replication/kinds/config.js')).readConfigCopy())) return NO_COPY
    return await getConfig({ view: true })
  } catch {
    return null
  }
}

/**
 * hostRunsSessionsAny on this server's config now: false when it cannot be read; on a host that keeps
 * no config copy, the leader switch's word in its own settings (serviceSaysDialLeaderDoor).
 */
export async function hostRunsSessionsAnyNow(): Promise<boolean> {
  const f = forced()
  if (f !== null) return f
  const config = await configNow()
  if (config === NO_COPY) return serviceSaysDial
  return config ? hostRunsSessionsAny(config) : false
}

/**
 * Does the leader switch's word alone decide here (a host replica that keeps no config copy, and no
 * WALNUT_HOST_RUNS_SESSIONS)? Then nothing else keeps the session side on: a word the switch withdrew
 * (the new leader's door is closed) leaves the side off at the next start, whatever ran before
 * (host-switch-follow.ts followHostSwitch, whose fact-log latch is for hosts with a copy).
 */
export async function serviceWordDecides(): Promise<boolean> {
  if (forced() !== null) return false
  return (await configNow()) === NO_COPY
}

/** The leader's start decision per host, on its config now: one read, asked per host (off for every host when unreadable). */
export async function hostSwitchNow(): Promise<(hostKey: string) => boolean> {
  const f = forced()
  if (f !== null) return () => f
  const config = await configNow()
  return config && config !== NO_COPY ? (hostKey) => hostRunsSessionsFor(config, hostKey) : () => false
}
