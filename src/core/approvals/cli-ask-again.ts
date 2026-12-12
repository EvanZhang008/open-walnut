/**
 * `walnut approve`: the ask a run holds, how the ask Walnut answered with is checked and saved, and
 * the same step asked again while the leader that keeps the run's ask is away (cli-core.ts runs the
 * loop; this file is its asking half). Node builtins and src/core/approvals only: the daemon
 * bundles it.
 *
 * Asked again (2026-12-11: the ask was on the Mac, the Mac went away mid-wait, and the wait ended
 * "not approved"): the box that leads the host meanwhile says it cannot answer the run's ask X and
 * takes the step asked again (OpCallResult.askAgain). The run asks it there, as one call however
 * often its answer is lost, naming X with a proof that it held X's wait token
 * (core/approvals/supersedes.ts), and then waits on exactly one of the two:
 *   - the new ask Y, when its answer came and passed this run's checks. Y's store marks it waited
 *     on at this run's first wait, and the leader withdraws X on that mark when it is back;
 *   - X, in every other case: nobody took the step, the answer was lost, the leader was back and
 *     said X is kept there (409), or Y failed its checks (and is withdrawn by this run). The leader
 *     never withdraws X for a Y this run did not wait on.
 * A Y this run holds may be withdrawn on the leader's word because X stands (the leader saw this
 * run's ask reach it too): the record says so (`earlierStands`), and the run goes back to X and
 * reads its answer (backToEarlier), never "withdrawn". Withdrawn because the person denied X, Y
 * also says his no itself (`deniedElsewhere`): the run ends "denied" on Y's record (cli-core.ts),
 * and so does the same command run again, which holds Y's saved request and no X to go back to.
 */
import { askOnce } from '../../lib/wait-through-restart.js'
import { isApprovalId, removeToken, saveToken, sha256Hex, supersedesProofOf, type SavedApproval } from './cli-token.js'
import type { ApprovalLite, ApproveArgs, ApproveIo, OpCallResult } from './cli-core.js'

export interface Envelope { version: string; sessionId?: string; taskId?: string; host?: string; nonce: string; context: string }

/** What a run waits on: the ask it made now, or one an earlier run saved (cli-token.ts). */
export interface Ask {
  id: string
  token: string
  first: ApprovalLite
  nonce?: string
  /** The ask's own end (epoch ms) when it stays open until the person answers (store.ts untilBack). */
  openUntil?: number
  /** The saved request this run holds, if any: removed once the ask has reached its end. */
  kept?: SavedApproval
  /** Asked by an earlier run: stopping this one always leaves it open. */
  resumed: boolean
}

export function approvalOf(r: OpCallResult): ApprovalLite | undefined {
  const body = (r.result ?? {}) as { approval?: ApprovalLite }
  return body.approval && typeof body.approval.id === 'string' ? body.approval : undefined
}

export function envelopeOf(detail: string | undefined): Envelope | undefined {
  if (typeof detail !== 'string') return undefined
  try {
    const v = JSON.parse(detail) as Envelope
    if (!v || typeof v !== 'object' || v.version !== 'walnut-single-use-v1') return undefined
    if (typeof v.nonce !== 'string' || !/^[0-9a-f]{64}$/.test(v.nonce) || typeof v.context !== 'string') return undefined
    return v
  } catch {
    return undefined
  }
}

export interface AskingDeps {
  io: ApproveIo
  args: ApproveArgs
  /** Where saved asks live (cli-token.ts). */
  dir: string
  sleep: (ms: number) => Promise<void>
  now: () => number
  /** Whose saved asks this run may take up (cli-core.ts): undefined saves none. */
  session: string | undefined
  /** What an ask is made with: the first one, and the same step asked again. */
  askArgs: Record<string, unknown>
}

/** The asking half of one run (see the header). */
export function asking(d: AskingDeps) {
  const { io, args, dir } = d
  const singleUse = args.singleUse === true

  const saveOf = (asked: ApprovalLite, token: string): SavedApproval => ({
    id: asked.id, waitToken: token, what: args.what, ...(args.detail !== undefined ? { detail: args.detail } : {}),
    detailSha256: sha256Hex(args.detail), singleUse,
    createdAt: asked.createdAt ?? new Date(d.now()).toISOString(),
    expiresAt: asked.expiresAt ?? new Date(d.now() + args.timeoutMs).toISOString(),
    ...(singleUse && asked.detail ? { envelope: asked.detail } : {}),
    ...(asked.untilBack ? { untilBack: true as const } : {}),
    ...(d.session ? { session: d.session } : {}),
  })

  /** The answer of an asking call Ctrl-C left running came back after all: the ask it made is withdrawn, as a stopped run's is. */
  const withdrawLate = (r: OpCallResult): void => {
    const a = approvalOf(r)
    const token = ((r.result ?? {}) as { waitToken?: string }).waitToken
    if (a && token) void io.call('approval_cancel', { id: a.id, token, reason: 'the script was stopped' }).catch(() => undefined)
  }

  /**
   * The ask Walnut answered with, checked before this run waits on it: a problem in words (the ask
   * is withdrawn), else its nonce when it is single-use.
   */
  const checkAsked = async (asked: ApprovalLite, tok: string): Promise<{ problem: string } | { nonce?: string }> => {
    if (!isApprovalId(asked.id)) {
      await io.call('approval_cancel', { id: asked.id, token: tok, reason: 'the asker could not read its id' }).catch(() => undefined)
      return { problem: 'Walnut answered with an id this CLI cannot use; not asked.' }
    }
    if (!singleUse) return {}
    const env = envelopeOf(asked.detail)
    // Which check failed, in the record and to the script: one reason for all three read as "not
    // single-use" while the record said single-use (2026-11-23, apr-kCUkpVWwmbBH: a cut answer).
    const problem = asked.singleUse !== true ? 'Walnut did not mark it single-use (an older Walnut?)'
      : !env ? `the answer did not carry its single-use record whole (${typeof asked.detail === 'string' ? asked.detail.length : 0} characters of detail)`
        : env.context !== args.detail ? 'the context Walnut kept differs from this run\'s'
          : null
    if (problem || !env) {
      await io.call('approval_cancel', { id: asked.id, token: tok, reason: `not checked as single-use: ${problem}` }).catch(() => undefined)
      return { problem: `${problem}; withdrawn, not approved.` }
    }
    return { nonce: env.nonce }
  }

  /** An ask open until the person answers is saved, so this same command run again picks it up after this run stops waiting. */
  const keep = (asked: ApprovalLite, tok: string, openUntil: number | undefined): SavedApproval | undefined => {
    if (openUntil === undefined || !d.session) return undefined
    try {
      const kept = saveOf(asked, tok)
      saveToken(kept, dir)
      return kept
    } catch (err) {
      io.say(`walnut approve: could not save the request (${err instanceof Error ? err.message : String(err)}); it is withdrawn if this command stops waiting.`)
      return undefined
    }
  }

  const openUntilOf = (asked: ApprovalLite): number | undefined => {
    const expires = Date.parse(asked.expiresAt ?? '')
    return asked.untilBack && Number.isFinite(expires) ? expires : undefined
  }

  /**
   * The leader that keeps `ask` is away, and the box that leads this host meanwhile said it cannot
   * answer it and takes the step asked again (see the header). The new ask, which this run then
   * waits on in place of `ask`; or null when this run goes on waiting on the ask it has: nothing
   * took the step now (the lead moved on, no server took the call: back to the wait at once, never
   * minutes of sending the ask again while nobody waits on `ask`), the leader is back and holds
   * `ask` itself, or the new ask failed its checks.
   */
  const askAgainFor = async (ask: Ask, deadline: number, stop: { interrupted: boolean; wake: Promise<unknown> }): Promise<Ask | null> => {
    const made = await askOnce({
      call: io.call, name: 'approval_request', who: 'walnut approve', say: io.say, sleep: d.sleep, now: d.now, deadline, stop, late: withdrawLate,
      // "Nobody takes it now" and "no server took the call" end the try at once: only an answer lost on the way is sent again.
      settled: (r) => r.noAnswerNow !== undefined || r.unreachable === true,
      args: { ...d.askArgs, supersedes: ask.id, supersedes_proof: supersedesProofOf(ask.token) },
    })
    const asked = made ? approvalOf(made) : undefined
    const tok = made ? ((made.result ?? {}) as { waitToken?: string }).waitToken : undefined
    // (`held`: this host kept a note of the step instead, cli-core.ts keptOnHost; never for an ask made again.)
    if (!made || !made.ok || !asked || !tok || ((made.result ?? {}) as { held?: unknown }).held === true) return null
    const checked = await checkAsked(asked, tok)
    if ('problem' in checked) {
      io.say(`walnut approve: this step was asked again while your Mac does not answer, but ${checked.problem} Still waiting on ${ask.id}.`)
      return null
    }
    const openUntil = openUntilOf(asked)
    const kept = keep(asked, tok, openUntil)
    // The old ask's saved request is no use while this run holds the new one (backToEarlier saves it again).
    if (ask.kept) removeToken(ask.kept.id, dir)
    io.say(`walnut approve: your Mac does not answer, so this step was asked again on the cloud companion (id ${asked.id}, in place of ${ask.id}). Answer it on your phone.`)
    return { id: asked.id, token: tok, first: asked, ...(checked.nonce ? { nonce: checked.nonce } : {}), ...(openUntil !== undefined ? { openUntil } : {}), ...(kept ? { kept } : {}), resumed: false }
  }

  /**
   * The ask this run asked again (`ask`) was withdrawn because the earlier one stands (types.ts
   * earlierStands): the run holds `earlier` again, in place, with its saved request back.
   */
  const backToEarlier = (ask: Ask, earlier: Ask): void => {
    if (ask.kept) removeToken(ask.kept.id, dir)
    if (earlier.kept) { try { saveToken(earlier.kept, dir) } catch { delete earlier.kept } }
    io.say(`walnut approve: the ask made again (${ask.id}) was withdrawn: the one on your Mac (${earlier.id}) decides this step. Waiting on it.`)
    delete ask.nonce; delete ask.openUntil; delete ask.kept
    Object.assign(ask, earlier)
  }

  return { saveOf, withdrawLate, checkAsked, keep, openUntilOf, askAgainFor, backToEarlier }
}
