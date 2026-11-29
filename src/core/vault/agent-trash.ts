/**
 * An agent moves one vault item to the trash (password_trash, POST /api/v1/vault/agent/trash).
 *
 * Before it only the person's own Passwords window could trash an item, so a clean-up the person
 * had already said yes to ("move one of each duplicate pair to the trash", 2026-11-29) came back to
 * them as clicks. The trash is the undo: an item stays there 30 days (TRASH_DAYS), where Restore puts
 * it back, and is removed after; an agent never deletes one itself.
 *
 * The same rules as an agent's use of a password (agent.ts): agent access Off refuses, an item set
 * to Never or marked sensitive stays the person's to move, and the approvals switch decides whether
 * the person is asked first. Approvals off: it goes ahead, listed under what went ahead unasked;
 * approvals on: an approval names the item, and the call made again with that approval moves it once
 * approved. Lock all ends every move still asked for (endAllTrashAsks, with agent.ts endAllGrants,
whose caller cancels the cards), and a move of the switch since the ask, in this process, withdraws it (the epoch). The item is
 * named by its exact id only, never by a name or a site, so one call moves one item the agent chose
 * on purpose. `restore` takes an item back out of the trash (the undo of a wrong pick of which
 * duplicate to keep, 2026-11-29), under the same Off, Never and sensitive rules. Brakes: a few asks waiting at once, and a cap on moves in ten minutes. Asks and the
 * brake are kept across a restart (keptMap).
 */
import { appendAgentLog } from './agent-log.js'
// Types only: agent.ts imports this module (endAllTrashAsks), so its values are read in the call.
import type { AgentRequester, AgentsSwitch, ApprovalCreator, ApprovalWaiter } from './agent.js'
import { getItem, restoreItem, trashItem } from './items.js'
import { VaultError } from './state.js'
import { TRASH_DAYS } from './types.js'
import { keptMap } from '../kept-asks.js'

export const TRASH_MAX = 20
export const TRASH_WINDOW_MS = 10 * 60_000
const APPROVAL_MS = 30 * 60_000
const KEPT = `It stays in the trash ${TRASH_DAYS} days, where Restore puts it back, and is removed after.`

export interface TrashInput {
  item: string
  purpose: string
  requester: AgentRequester
  agents: AgentsSwitch
  /** The approval a pending answer named, once the person answered it. */
  approval?: { id: string; token: string }
  /** Take the item back out of the trash instead (the undo of a move, no approval: nothing is lost by it). */
  restore?: boolean
}

export type TrashResult =
  | { status: 'trashed'; item: { id: string; title: string }; via: 'approvals-off' | 'approval' }
  | { status: 'restored'; item: { id: string; title: string } }
  | { status: 'pending'; requestId: string; waitToken: string; expiresAt: string; item: { id: string; title: string } }

/** Each asker's recent moves (the brake), and the approvals asked for: which item, asker and epoch each is for. */
const recent = keptMap<number[]>('vault-agent-trash-moves')
const asked = keptMap<{ itemId: string; asker: string; boot: string; epoch: number; expiresAt: number }>('vault-agent-trash-asks')
/** This process: the epoch counts from 0 again after a restart, so it is compared within one boot only. */
const BOOT = `${process.pid}-${Date.now().toString(36)}`

export function resetAgentTrashForTest(): void { recent.clear(); asked.clear() }

/** Lock all, a new master password or agent access ended (agent.ts endAllGrants): every move still asked for is withdrawn; its approval ids, to cancel. */
export function endAllTrashAsks(): string[] {
  const ids = [...asked.keys()]
  asked.clear()
  return ids
}

const askerOf = (r: AgentRequester) => (r.taskId ? `task:${r.taskId}` : `host:${r.host}`)

function logBase(item: { id: string; title: string }, purpose: string, r: AgentRequester) {
  return {
    itemId: item.id, itemTitle: item.title, purpose,
    ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.taskTitle ? { taskTitle: r.taskTitle } : {}),
    ...(r.sessionId ? { sessionId: r.sessionId } : {}), host: r.host,
  }
}

function sweep(now: number): void {
  // Kept as long as an approval record (store.ts APPROVAL_KEEP_MS): a yes given late still moves it.
  for (const [id, a] of asked) if (now > a.expiresAt + 30 * 24 * 3_600_000) asked.delete(id)
  for (const [k, ts] of [...recent]) if (!ts.some((t) => now - t < TRASH_WINDOW_MS)) recent.delete(k)
}

export async function agentTrash(input: TrashInput, deps: { createApproval: ApprovalCreator; waitApproval: ApprovalWaiter; asksPerson: () => Promise<boolean> }): Promise<TrashResult> {
  const { agentEpoch, ASK_MAX } = await import('./agent.js')
  const since = agentEpoch()
  const now = Date.now()
  sweep(now)
  const r = input.requester
  const asker = askerOf(r)
  const purpose = String(input.purpose ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  if (purpose.length < 4) throw new VaultError('Say why (purpose), in a few words the person reads: "remove the duplicate Apple login".', 400, 'purpose_required')
  const id = String(input.item ?? '').trim()
  if (!id) throw new VaultError('Name the item by its id (password_list shows it).', 400, 'bad_request')
  if (input.agents === 'off') throw new VaultError('Agent access is Off (Settings, Passwords, Agents): ask the person to move it in Passwords.', 403, 'agents_off')
  const item = await getItem(id).catch((err: unknown) => {
    if (err instanceof VaultError && err.code !== 'not_found') throw err
    throw new VaultError(`No item has the id "${id}". password_list shows the ids.`, 404, 'not_found')
  })
  const view = { id: item.id, title: item.title }
  if (item.agentAccess === 'never' || item.sensitive) {
    await appendAgentLog({ kind: 'refused', reason: 'agent_never', ...logBase(view, purpose, r) })
    throw new VaultError(`"${item.title}" is kept from agents (Never or sensitive): ask the person to move it in Passwords.`, 403, 'agent_never')
  }

  if (input.restore) {
    if (!item.trashedAt) return { status: 'restored', item: view }
    const mine = (recent.get(asker) ?? []).filter((t) => now - t < TRASH_WINDOW_MS)
    if (mine.length >= TRASH_MAX) throw new VaultError(`This task moved ${TRASH_MAX} items in ${TRASH_WINDOW_MS / 60_000} minutes; wait, or ask the person.`, 429, 'agent_rate')
    recent.set(asker, [...mine, now])
    await restoreItem(item.id)
    await appendAgentLog({ kind: 'restored', ...logBase(view, purpose, r) })
    return { status: 'restored', item: view }
  }

  let via: 'approvals-off' | 'approval' = 'approvals-off'
  let approvalId: string | undefined
  if (input.approval) {
    const mine = asked.get(input.approval.id)
    if (!mine || mine.itemId !== item.id || mine.asker !== asker) throw new VaultError('That approval is not for moving this item: call again without it.', 400, 'bad_request')
    if (mine.boot === BOOT && mine.epoch !== since) {
      asked.delete(input.approval.id)
      throw new VaultError('Agent access changed (Lock all, or the switch moved) since this was asked: ask again.', 409, 'withdrawn')
    }
    const ans = await deps.waitApproval(input.approval.id, input.approval.token, 0)
    if (ans.status === 'pending') return { status: 'pending', requestId: input.approval.id, waitToken: input.approval.token, expiresAt: new Date(mine.expiresAt).toISOString(), item: view }
    if (ans.status !== 'approved') {
      asked.delete(input.approval.id)
      await appendAgentLog({ kind: 'denied', ...logBase(view, purpose, r) })
      throw new VaultError(`The person did not approve moving "${item.title}" to the trash: do not ask again unless they say so.`, 403, 'denied')
    }
    via = 'approval'
    approvalId = input.approval.id
  } else if (item.trashedAt) {
    return { status: 'trashed', item: view, via }
  } else if (await deps.asksPerson()) {
    const waiting = [...asked.values()].filter((a) => a.asker === asker && now < a.expiresAt).length
    if (waiting >= ASK_MAX) throw new VaultError(`${waiting} moves of this task already wait for the person; wait for those first.`, 429, 'too_many_asks')
    const text = {
      what: `Move “${item.title}” to the trash: ${purpose}`.slice(0, 300),
      detail: [`Item: ${item.title}`, `Why: ${purpose}`, KEPT, ...(r.taskTitle ? [`Task: ${r.taskTitle}`] : []), `Host: ${r.host}`].join('\n'),
    }
    // untilBack: the agent calls again once the person answered, so the ask waits for them.
    const a = await deps.createApproval({ ...text, timeoutMs: APPROVAL_MS, untilBack: true, requester: r })
    if (since !== agentEpoch()) {
      await a.cancel?.()
      throw new VaultError('Agent access changed (Lock all, or the switch moved) while this ran: ask again.', 409, 'withdrawn')
    }
    const until = Date.parse(a.expiresAt)
    asked.set(a.id, { itemId: item.id, asker, boot: BOOT, epoch: since, expiresAt: Number.isFinite(until) ? until : now + APPROVAL_MS })
    await appendAgentLog({ kind: 'asked', approvalId: a.id, ...logBase(view, purpose, r) })
    return { status: 'pending', requestId: a.id, waitToken: a.waitToken, expiresAt: a.expiresAt, item: view }
  }

  const mine = (recent.get(asker) ?? []).filter((t) => now - t < TRASH_WINDOW_MS)
  if (mine.length >= TRASH_MAX) {
    await appendAgentLog({ kind: 'refused', reason: 'agent_rate', ...logBase(view, purpose, r) })
    throw new VaultError(`This task moved ${TRASH_MAX} items to the trash in ${TRASH_WINDOW_MS / 60_000} minutes; wait, or ask the person.`, 429, 'agent_rate')
  }
  // Lock all or a move of the switch while this ran: nothing is moved.
  if (since !== agentEpoch()) throw new VaultError('Agent access changed (Lock all, or the switch moved) while this ran: ask again.', 409, 'withdrawn')
  if (approvalId) asked.delete(approvalId)
  if (!item.trashedAt) {
    // The place is taken before the write, so calls at once cannot all pass the brake; a failed write gives it back.
    recent.set(asker, [...mine, now])
    try { await trashItem(item.id) } catch (err) {
      const back = [...(recent.get(asker) ?? [])]
      back.splice(back.lastIndexOf(now), 1)
      recent.set(asker, back)
      throw err
    }
    await appendAgentLog({ kind: 'trashed', via, ...logBase(view, purpose, r) })
  }
  if (via === 'approvals-off') {
    const { recordUnasked } = await import('../approvals/ask-me.js')
    await recordUnasked('vaultUse', {
      what: `Moved “${item.title}” to the trash for ${r.taskTitle ? `“${r.taskTitle}”` : 'an agent'}: ${purpose}`,
      requester: { host: r.host, ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.taskTitle ? { taskTitle: r.taskTitle } : {}) },
    })
  }
  return { status: 'trashed', item: view, via }
}
