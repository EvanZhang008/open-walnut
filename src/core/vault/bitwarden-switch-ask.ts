/**
 * An agent asks the person to turn on "Sign in with Bitwarden while locked" with one tap
 * (password_bitwarden_ask, POST /api/v1/vault/agent/bitwarden-while-locked).
 *
 * The switch is the person's: it lets agents sign in from their Bitwarden while Walnut Passwords is
 * locked, so only their own Passwords window could set it (PUT /vault/agent/policy is person-only).
 * Until 2026-11-29, even when they had already agreed to it, the card still sent them to Settings to
 * find it. Now an agent puts the question on an approval card: the person's tap on it is their own
 * act (an approval is answered only on a device they paired), and the agent's call made again with
 * that approval turns the switch on, while the vault is open. It turns the switch on only, never
 * off and nothing else, and it always asks, approvals on or off: a permission stays the person's.
 * Lock all, or the person moving the switch by hand, withdraws an ask still open, approved or not
 * (endAllBitwardenSwitchAsks: agent.ts endAllGrants, and the policy route). A no pauses that task's asks a day.
 */
import type { AgentRequester, ApprovalCreator, ApprovalWaiter } from './agent.js'
import { VaultError } from './state.js'
import { keptMap } from '../kept-asks.js'

const APPROVAL_MS = 24 * 3_600_000
/** An ask is kept as long as its approval record (store.ts APPROVAL_KEEP_MS): a yes given late, while locked, still turns it on after the unlock. */
const KEEP_MS = 30 * 24 * 3_600_000
/** After a no, the same task asks again no sooner than this. */
const DENY_PAUSE_MS = 24 * 3_600_000

export type BitwardenSwitchResult =
  | { status: 'on' }
  | { status: 'pending'; requestId: string; waitToken: string; expiresAt: string }

const asked = keptMap<{ asker: string; boot: string; epoch: number; at: number; expiresAt?: string }>('vault-bitwarden-switch-asks')
const denied = keptMap<number>('vault-bitwarden-switch-denials')
const BOOT = `${process.pid}-${Date.now().toString(36)}`
const askerOf = (r: AgentRequester) => (r.taskId ? `task:${r.taskId}` : `host:${r.host}`)

export function resetBitwardenSwitchAsksForTest(): void { asked.clear(); denied.clear() }

/**
 * Lock all, a new master password, agent access ended, or the person moving the switch by hand
 * (PUT /vault/agent/policy): every ask still open is withdrawn, an approved one not yet used too;
 * its approval ids, to cancel. The caller writes them to disk before the vault closes (endAgentAccess, flushKept).
 */
export function endAllBitwardenSwitchAsks(): string[] {
  const ids = [...asked.keys()]
  asked.clear()
  return ids
}

export async function askBitwardenWhileLocked(
  input: { requester: AgentRequester; approval?: { id: string; token: string } },
  deps: { createApproval: ApprovalCreator; waitApproval: ApprovalWaiter; approvalState: (id: string) => Promise<{ status: string; used: boolean } | null> },
): Promise<BitwardenSwitchResult> {
  const { agentEpoch, bumpAgentEpoch } = await import('./agent.js')
  const { readPolicy, writePolicy } = await import('./policy.js')
  const since = agentEpoch()
  const now = Date.now()
  for (const [id, a] of asked) if (now - a.at > KEEP_MS) asked.delete(id)
  for (const [k, t] of [...denied]) if (now - t > DENY_PAUSE_MS) denied.delete(k)
  const r = input.requester
  const asker = askerOf(r)
  // Sealed in the vault: a locked one answers vault_locked here.
  const policy = await readPolicy()
  if (policy.agents === 'off') throw new VaultError('Agent access is Off (Settings, Passwords, Agents): the person turned agents off, so do not ask for more.', 403, 'agents_off')

  if (!input.approval) {
    if (policy.bitwardenWhileLocked) return { status: 'on' }
    let mine = [...asked.entries()].find(([, a]) => a.asker === asker)
    // An ask that can no longer turn it on (its card ran out, was withdrawn, or its yes was used) gives way to a new one.
    if (mine) {
      const st = await deps.approvalState(mine[0])
      if (!st || st.used || (st.status !== 'pending' && st.status !== 'approved')) { asked.delete(mine[0]); mine = undefined }
    }
    if (mine) throw new VaultError(`This task already asked (${mine[0]}): wait for the person's answer, then call again with that approval.`, 429, 'too_many_asks')
    if (denied.has(asker)) throw new VaultError('The person said no to this within the last day: do not ask again unless they say so.', 403, 'denied')
    const text = {
      what: 'Turn on “Sign in with Bitwarden while locked”',
      detail: [
        'While Walnut Passwords is locked, every agent of yours (all tasks, not only this one) may sign in to sites with your Bitwarden logins, without seeing them.',
        'Logins you set to Never or marked sensitive are skipped. If Passwords is locked when you approve, it turns on at your next unlock.',
        'You can turn it off any time in Settings, Passwords, Agents.',
        ...(r.taskTitle ? [`Task: ${r.taskTitle}`] : []), `Host: ${r.host}`,
      ].join('\n'),
    }
    const a = await deps.createApproval({ ...text, timeoutMs: APPROVAL_MS, untilBack: true, requester: r })
    if (since !== agentEpoch()) {
      await a.cancel?.()
      throw new VaultError('Agent access changed (Lock all, or the switch moved) while this ran: ask again.', 409, 'withdrawn')
    }
    asked.set(a.id, { asker, boot: BOOT, epoch: since, at: now, expiresAt: a.expiresAt })
    const { appendAgentLog } = await import('./agent-log.js')
    await appendAgentLog({ kind: 'asked', summary: 'Sign in with Bitwarden while locked', approvalId: a.id, ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.taskTitle ? { taskTitle: r.taskTitle } : {}), host: r.host })
    return { status: 'pending', requestId: a.id, waitToken: a.waitToken, expiresAt: a.expiresAt }
  }

  const mine = asked.get(input.approval.id)
  if (!mine || mine.asker !== asker) throw new VaultError('That approval is not this task\'s ask to turn on Bitwarden while locked: call again without it.', 400, 'bad_request')
  if (mine.boot === BOOT && mine.epoch !== since) {
    asked.delete(input.approval.id)
    throw new VaultError('Agent access changed (Lock all, or the switch moved) since this was asked: ask again.', 409, 'withdrawn')
  }
  const ans = await deps.waitApproval(input.approval.id, input.approval.token, 0).catch((err: unknown) => {
    // Its yes was used already (a turn-on that failed after it): this ask is over, a new one may be made.
    if ((err as { code?: string }).code === 'approval_used') asked.delete(input.approval!.id)
    throw err
  })
  if (ans.status === 'pending') return { status: 'pending', requestId: input.approval.id, waitToken: input.approval.token, expiresAt: mine.expiresAt ?? new Date(mine.at + APPROVAL_MS).toISOString() }
  if (ans.status === 'expired' || ans.status === 'canceled') {
    // Not a no: the card ran out or was withdrawn. Ask again if the step still needs it.
    asked.delete(input.approval.id)
    throw new VaultError(`The ask ${ans.status === 'expired' ? 'ran out unanswered' : 'was withdrawn'}: ask again only if the step still needs it.`, 409, 'withdrawn')
  }
  if (ans.status !== 'approved') {
    asked.delete(input.approval.id)
    denied.set(asker, now)
    const { appendAgentLog } = await import('./agent-log.js')
    await appendAgentLog({ kind: 'denied', summary: 'Sign in with Bitwarden while locked', approvalId: input.approval.id, ...(r.taskId ? { taskId: r.taskId } : {}), host: r.host })
    throw new VaultError('The person did not turn on Bitwarden sign-in while locked: do not ask again unless they say so.', 403, 'denied')
  }
  if (since !== agentEpoch()) throw new VaultError('Agent access changed (Lock all, or the switch moved) while this ran: ask again.', 409, 'withdrawn')
  if (!policy.bitwardenWhileLocked) {
    await writePolicy({ bitwardenWhileLocked: true })
    // As the person's own route: releases running under the old switch stop, and the copy a locked fill reads follows.
    bumpAgentEpoch()
    await (await import('./sources/bitwarden/agent-holds.js')).refreshAgentHolds()
    asked.delete(input.approval.id)
    const { appendAgentLog } = await import('./agent-log.js')
    await appendAgentLog({ kind: 'switched', summary: 'Sign in with Bitwarden while locked: turned on by your approval', approvalId: input.approval.id, ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.taskTitle ? { taskTitle: r.taskTitle } : {}), host: r.host, ...(ans.answeredBy ? { approvedBy: ans.answeredBy } : {}) })
  }
  asked.delete(input.approval.id)
  return { status: 'on' }
}
