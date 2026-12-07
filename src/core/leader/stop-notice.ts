/**
 * A leader's server that stops for a restart tells each host's daemon first ('leader-stop-notice-v1',
 * src/providers/leader-restart-hold.ts): the daemon then holds its sessions' calls that need this
 * server for the next run, instead of answering them "this needs your Mac".
 *
 * Only for a planned restart, after which this server runs again: the stop's own reason
 * (`self-update`) or the planned-restart marker a deploy or an update wrote before it signalled this
 * server (planned-restart.ts). A quit, a shutdown, a crash or a bare signal sends nothing, so on such
 * a stop no host waits out the 90 s hold for a server that is not coming back: its calls made within
 * the short grace of the link's drop wait that grace only (leader-restart-hold.ts linkDropHoldMs),
 * later ones are answered at once. Never sent by a follower (it leads nothing).
 *
 * It is the stop's FIRST awaited step, and it waits for each daemon's answer (at most
 * STOP_NOTICE_ACK_MS): 2026-12-06, sent unawaited at the stop's entry, it lost a race inside the stop
 * itself. The stop of the daemon run in the server's process, started in the same tick, ends the host
 * network program (providers/net-core.ts) whose loopback ports carry every `transport: net` host
 * link, so those links closed 1 to 10 ms after the signal and a host heard the notice only by luck
 * (one host: none for 21 hours of deploys). Nothing of the stop that may close a link, that daemon's
 * stop first of all, runs before the answers are in (tests/web/stop-notice-first-guard.test.ts,
 * tests/e2e/leader-stop-notice-e2e.test.ts).
 */
import { isRestartReason } from '../server-stopping.js'

export type StopNoticeResult = 'sent' | 'follower' | 'not_a_restart'

/** How long the stop waits for the daemons' answers to its notice (ms): out of the steps' shared budget, so short. */
export const STOP_NOTICE_ACK_MS = 1_000

/** stopServer's reason for a leader switch's stop (commands/web.ts): the lead moves to another machine. */
export const SWITCH_STOP_REASON = 'leader-switch'

export interface StopNotice {
  /** 'sent', or why nothing was sent: a follower leads nothing; the stop is no planned restart. */
  outcome: StopNoticeResult
  /** The hosts whose daemon said it holds its calls for the next run. */
  held: string[]
  /** The hosts told that did not say so in time: their calls wait only the link drop's grace. */
  unanswered: string[]
  /** How long the notice took, the wait for the answers included. */
  ms: number
}

export async function noticeHostsOfRestart(o: {
  follower: boolean
  /** The stop's own reason (stopServer's `opts.reason`): a signal name says nothing. */
  reason: string | undefined
  /** The planned-restart marker's reason, when one is fresh. */
  plannedReason: () => Promise<string | undefined>
  /** Sends `leader.stopping` on every daemon link that takes it and waits for the answers (daemon-connection.ts noticeLeaderStoppingToAllHosts). */
  notice: () => Promise<{ held: string[]; unanswered: string[] }>
  now?: () => number
}): Promise<StopNotice> {
  const now = o.now ?? Date.now
  const started = now()
  const none = (outcome: StopNoticeResult): StopNotice => ({ outcome, held: [], unanswered: [], ms: now() - started })
  if (o.follower) return none('follower')
  // A switch's stop hands the lead to another machine: its hosts follow the switch, not a restart of
  // this server, whatever marker a deploy left around.
  if (o.reason === SWITCH_STOP_REASON) return none('not_a_restart')
  const restart = isRestartReason(o.reason) || isRestartReason(await o.plannedReason().catch(() => undefined))
  if (!restart) return none('not_a_restart')
  const told = await o.notice().catch(() => ({ held: [], unanswered: [] }))
  return { outcome: 'sent', ...told, ms: now() - started }
}
