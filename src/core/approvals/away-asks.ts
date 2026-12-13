/**
 * An ask a session on a host made while this leader was away (2026-12-11: a push's ask on a host
 * ended "not approved" while the Mac slept, and when it was back nobody told the session). The host
 * kept a note of the step, never the ask (offline-host-core.ts holdAwayAsk: what it asks for, the
 * command and folder, whether it is single-use). When the handover drains it (offline-handover.ts),
 * it is held here as a held ask (held-asks.ts, reason `leader_away`), and the held sweep tells the
 * session to take the step again once a fresh ask would go through: at once for a plain ask, when the
 * person is back for a single-use one. Nothing of the note is run: the rerun is an ordinary ask, with
 * its own caller proof, context, envelope and nonce, so the note carries no authority (it can make
 * one "ask again" note reach its own session, and nothing else).
 *
 * The session is the daemon's own resolved caller, and must run on the host the note came from; its
 * task is read from this leader's session record, never from the note.
 */
import { log } from '../../logging/index.js'
import { sameAsker } from './same-asker.js'
import type { ApprovalRequester } from './types.js'
import type { HeldAsk } from './held-asks.js'

/** A held `approval_request` record of a host's journal, as the handover reads it. */
export interface AwayAskNote {
  callerSid: string
  args: Record<string, unknown>
  /** When the host was asked, on this leader's clock (the record's time plus the drain's offset). */
  madeAt: number
  /** The record's op id on the host (`held-ask-...`), named in a note made without a held ask. */
  opId?: string
}

export type AwayAskOutcome =
  /** Held here: the sweep tells the session when to ask again. */
  | { kept: true; heldId: string }
  /** Not held, the session told now (`ask_again`: take the step again; `lapsed`: void). */
  | { kept: false; told: 'ask_again' | 'lapsed' | 'nobody' }
  /** Nothing to do: not this host's session, no step, or the step was asked since. */
  | { kept: false; skipped: 'not_this_hosts_session' | 'no_step' | 'asked_since' }

/** As approvals-v1.ts requesterOf reads what the CLI says of itself. */
const line = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

export async function keepAwayAsk(note: AwayAskNote, host: string): Promise<AwayAskOutcome> {
  const { resolveCaller } = await import('../sessions/session-send-core.js')
  const { fromHost } = await import('../hosts/session-host-origin.js')
  const { hostOrigin } = await import('../../lib/caller-origin.js')
  const caller = await resolveCaller(note.callerSid)
  // A host names only its own sessions: one that runs elsewhere (or none) is no asker of its.
  if (caller.kind !== 'session' || !(await fromHost(caller.record.host, hostOrigin(host)))) {
    log.web.warn('approvals: an ask a host kept while the leader was away names no session of that host; dropped', { host, callerSid: note.callerSid })
    return { kept: false, skipped: 'not_this_hosts_session' }
  }
  const { cleanWhat, listApprovals } = await import('./store.js')
  let what: string
  try { what = cleanWhat(note.args.what) } catch { return { kept: false, skipped: 'no_step' } }
  const taskId = caller.record.taskId
  let taskTitle: string | undefined
  try { taskTitle = (await (await import('../task-manager.js')).getTask(taskId)).title } catch { /* a task gone since: the id is enough */ }
  const command = line(note.args.command, 200)
  const cwd = line(note.args.cwd, 400)
  const requester: HeldAsk['requester'] = {
    host, taskId, sessionId: note.callerSid, ...(taskTitle ? { taskTitle } : {}), ...(command ? { command } : {}), ...(cwd ? { cwd } : {}),
  } as Pick<ApprovalRequester, 'host' | 'taskId' | 'taskTitle' | 'sessionId' | 'command' | 'cwd'>
  const { holdAsk, kick, markAsked, stepKey } = await import('./held-asks.js')
  const step = stepKey(what, requester)
  const singleUse = note.args.single_use === true
  // Asked since, the same way (this leader came back inside the CLI's own ask-again window, and a copy got through): moot.
  const askedSince = async () => (await listApprovals({ status: 'all', limit: 200 }))
    .find((a) => sameAsker(a.requester, requester) && stepKey(a.what, a.requester) === step && (a.singleUse === true) === singleUse && Date.parse(a.createdAt) >= note.madeAt)
  if (await askedSince()) {
    log.web.info('approvals: an ask a host kept while the leader was away was asked since; dropped', { host, taskId })
    return { kept: false, skipped: 'asked_since' }
  }
  const madeAt = new Date(note.madeAt).toISOString()
  const held = await holdAsk({ what, requester, singleUse, madeAt, ...(note.opId ? { note: note.opId } : {}) }, 'leader_away')
  if ('id' in held) {
    // Asked between the read above and the hold (a rerun at that very moment, whose markAsked found
    // no held ask yet): that ask ends this one, so the session is not told to ask a second time.
    const since = await askedSince()
    if (since) {
      await markAsked({ taskId, step, singleUse }, since.id)
      log.web.info('approvals: an ask a host kept while the leader was away was asked as it was held; ended', { host, taskId, heldId: held.id })
      return { kept: false, skipped: 'asked_since' }
    }
    kick()
    return { kept: true, heldId: held.id }
  }
  // Not held: void (this step was held to its deadline lately), or no room. Told now, once.
  const { tellHeldAsker } = await import('./tell-asker.js')
  const now = new Date().toISOString()
  const t = 'void' in held
    ? { held: { ...held.void, lapsedWhy: 'deadline' as const }, kind: 'lapse' as const }
    : {
        held: {
          id: note.opId ?? 'held-ask', what, requester, reason: 'leader_away' as const, state: 'released' as const,
          heldAt: now, until: now, releases: 0, singleUse, madeAt,
        },
        kind: 'release' as const,
      }
  const reached = await tellHeldAsker(t)
  log.web.info('approvals: an ask a host kept while the leader was away could not be held; its session told', { host, taskId, kind: t.kind, reached })
  return { kept: false, told: reached ? (t.kind === 'release' ? 'ask_again' : 'lapsed') : 'nobody' }
}
