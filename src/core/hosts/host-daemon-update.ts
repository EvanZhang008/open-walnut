/**
 * Update a host's Walnut daemon to this server's build now, on request
 * (`host_daemon_update`, POST /api/v1/hosts/:host/daemon-update): the one way, on every
 * path that replaces a remote daemon from here (an SSH host: daemon-update-request.ts; a
 * host network machine: daemon-net-update.ts), to have it before the update gap ends
 * (a host's daemon is replaced by itself at most once every 2 hours, daemon-update-gap.ts),
 * e.g. right after a task fixed host-side code. For a machine on the host network whose
 * config says `autofix: false`, this is the only way it is updated: someone guards that
 * machine and picks the moment. A task's session asks under the same grant rules as host_exec
 * (the user's grant for the task and host, asked once by letter; a host the user
 * closed refuses), for the session's own host too (2026-12-23: a session on a dev host had to ask
 * another task to run it, twice in a night); the person at this machine needs none.
 *
 * The answer comes as soon as the update is decided or started (the upload and the
 * handover take minutes); asking again tells how it went. `over_busy` (UpdateAsk.overBusy): the
 * asked build goes over the work in progress there, by the forced path an overdue update takes
 * (daemon-over-busy.ts); without it the update waits for that work.
 */
import { HostExecError, hostAwayError, callerOf, hostName, targetHost } from './host-exec.js'
import { assertStillGranted, grantFor, grantRefusal } from './host-exec-grant.js'
import type { UpdateAsk } from '../../providers/daemon-update-gap.js'

const LOCAL = '__local__'
/** A session on another host reaches this through its gateway, which gives up at 20 s: dial plus decision stay under it. */
const DIAL_MS = 8_000


export async function requestHostDaemonUpdate(raw: string, callerSid: string | undefined, said: UpdateAsk = {}): Promise<Record<string, unknown>> {
  let host: string
  let granted: { taskId: string; grantId: string } | null = null
  if (callerSid) {
    const caller = await callerOf(callerSid)
    // Its own host too: the sessions there run on through it, and a service's handover waits for this call's
    // answer (on an SSH host with no service the link may close first: asking again tells how it went).
    host = await targetHost(raw, caller, null)
    granted = { taskId: caller.taskId, grantId: await grantFor(caller, host, `Walnut update (to this server's build${said.overBusy ? ', over the work in progress there' : ''}) on ${host}`) }
  } else {
    host = raw.trim() === 'local' ? LOCAL : raw.trim()
    if (host !== LOCAL) {
      const { getConfig } = await import('../config-manager.js')
      if (!Object.hasOwn((await getConfig({ view: true })).hosts ?? {}, host)) throw new HostExecError(`Unknown host: ${host} (host_list names them)`, 404, 'unknown_host')
    }
  }
  const name = await hostName(host)
  const { linkWithin } = await import('./link-within.js')
  const conn = await linkWithin(host, DIAL_MS).catch(async (err) => {
    throw hostAwayError(`Walnut cannot reach ${name} right now (${err instanceof Error ? err.message : String(err)}).`)
  })
  // The dial took time: a revoke or the host's stop since the grant starts no update.
  let gate: (() => void) | undefined
  if (granted) {
    await assertStillGranted(granted.taskId, host, granted.grantId)
    // The update itself waits too (an automatic check in flight, the host's status, the upload):
    // the updater reads this again before it starts, uploads and hands over.
    const grants = await import('./exec-grants.js')
    const { taskId, grantId } = granted
    gate = () => { const no = grantRefusal(grants, taskId, host, grantId, false, name); if (no) throw no }
  }
  const run = conn.requestDaemonUpdate(gate, said)
  if (!run) {
    // Why a host of this kind is not updated this way: the one wording of its update path.
    const { daemonUpdateHowSentence } = await import('../../providers/daemon-update-paths.js')
    throw new HostExecError(`Nothing to ask for ${name}. ${daemonUpdateHowSentence(conn.linkKind, name)}.`, 409, 'updates_itself', { kind: conn.linkKind })
  }
  return { ...(await run), host, kind: conn.linkKind }
}
