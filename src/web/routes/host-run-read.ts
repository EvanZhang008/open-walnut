/**
 * One read of a session its host runs and judges, asked of the cloud companion, for a read the
 * host can answer as well as the Mac (the detail, the controls).
 *
 * The Mac is asked first only while it answers, and for HOST_RUN_MAC_READ_MS at most: a Mac that
 * is away, slow (companion-host-ops.ts macSlow) or late for this read is not waited for, and the
 * session's own host answers over its listener link, as it does while the Mac is away. The relay
 * itself says whether the Mac answered (v1-control-relay.ts, leader/primary-answers.ts), so the
 * read after a late one does not ask it again.
 *
 * Not for a read whose whole answer only the Mac holds (the queue: its rows on the way to the
 * host), nor for a send, an interrupt or a prompt's answer, which keep one road at a time
 * (companion-host-ops.ts hostRoute). The ratchet names each route's way:
 * tests/core/session-channel/host-run-reads-ratchet.test.ts.
 */
import type { SessionControlAction } from '../../core/sessions/session-controls.js'
import type { OperatedSession } from '../../core/session-channel/companion-host-ops.js'
import type { RelayFailure } from './v1-control-relay.js'

export type HostRunRead =
  /** The Mac answered in time: its own answer. */
  | { from: 'mac'; result: Record<string, unknown> }
  /** The Mac ran the read and refused it (a 404, a primary too old for the action): its word stands. */
  | { from: 'mac-refused'; failure: Exclude<RelayFailure, { kind: 'bridge_offline' }> }
  /** The host answers. `macHeard`: the Mac is up but was not waited for. */
  | { from: 'host'; t: OperatedSession; macHeard: boolean }

/**
 * Null: no linked host stands for `sessionId` (or sessions are off here), or the Mac is heard and
 * the host cannot answer this read for it (`hostAnswers`): the caller's own path, as before.
 */
export async function hostRunRead(
  sessionId: string, action: SessionControlAction,
  opts: { /** While the Mac is heard: can the host answer this read for the session? Default yes. */ hostAnswers?: (t: OperatedSession) => boolean | Promise<boolean> } = {},
): Promise<HostRunRead | null> {
  const ops = await import('../../core/session-channel/companion-host-ops.js')
  const r = await ops.hostReadable(sessionId)
  if (!r) return null
  if (r.mac === 'away') return { from: 'host', t: r.t, macHeard: false }
  if (opts.hostAnswers && !(await opts.hostAnswers(r.t))) return null
  if (r.mac !== 'answers') return { from: 'host', t: r.t, macHeard: true }
  const { callPrimaryControl } = await import('./v1-control-relay.js')
  const reply = await callPrimaryControl(action, sessionId, undefined, ops.hostRunMacReadMs())
  if (reply.ok) return { from: 'mac', result: reply.result }
  if (reply.failure.kind === 'bridge_offline') return { from: 'host', t: r.t, macHeard: true }
  return { from: 'mac-refused', failure: reply.failure }
}
