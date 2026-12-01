/**
 * A leader's server that stops for a restart tells each host's daemon first ('leader-stop-notice-v1',
 * src/providers/leader-restart-hold.ts): the daemon then holds its sessions' calls that need this
 * server for the next run, instead of answering them "this needs your Mac".
 *
 * Only for a planned restart, after which this server runs again: the stop's own reason
 * (`self-update`) or the planned-restart marker a deploy or an update wrote before it signalled this
 * server (planned-restart.ts). A quit, a shutdown, a crash or a bare signal sends nothing, so on such
 * a stop every host answers its calls at once, as before, and never waits out the hold for a server
 * that is not coming back. Never sent by a follower (it leads nothing). stopServer starts it at its
 * entry, before its first await, so it goes before any daemon link closes; it is never awaited.
 */
import { isRestartReason } from '../server-stopping.js'

export type StopNoticeResult = 'sent' | 'follower' | 'not_a_restart'

export async function noticeHostsOfRestart(o: {
  follower: boolean
  /** The stop's own reason (stopServer's `opts.reason`): a signal name says nothing. */
  reason: string | undefined
  /** The planned-restart marker's reason, when one is fresh. */
  plannedReason: () => Promise<string | undefined>
  /** Sends `leader.stopping` on every daemon link that takes it (daemon-connection.ts noticeLeaderStoppingToAllHosts). */
  notice: () => void | Promise<void>
}): Promise<StopNoticeResult> {
  if (o.follower) return 'follower'
  const restart = isRestartReason(o.reason) || isRestartReason(await o.plannedReason().catch(() => undefined))
  if (!restart) return 'not_a_restart'
  await o.notice()
  return 'sent'
}
