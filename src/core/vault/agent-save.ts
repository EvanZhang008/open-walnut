/**
 * An agent saves a new login or key into Walnut Passwords, or a new password for one it already
 * holds (password_save, POST /api/v1/vault/agent/save, `walnut pass save`).
 *
 * Walnut Passwords is the store agents use by default (Evan, 2026-11-30: "it should use walnut
 * password by default unless separately asked"). Before this an agent could read and fill from it
 * but never write to it, so every new or changed login went to Bitwarden by hand (`bw create`).
 *
 *   - A new item is saved without asking: it takes nothing away, the trash undoes it, and the
 *     agent log lists it. A login for a site and username already saved is refused (`exists`,
 *     naming the item), so a second call never makes a duplicate: name that item to change it.
 *   - A new password for an item (`item`) follows the rules of an agent's use of it (agent.ts):
 *     Never or sensitive stays the person's, the approvals switch decides whether the person is
 *     asked first, and the old password goes to the item's history, where Passwords shows it.
 *   - `generate`: Walnut makes the password itself and the answer never carries it, so the agent
 *     never sees it; `walnut pass run --env NAME=<id>` hands it to a command.
 *
 * Agent access Off refuses; a locked vault answers vault_locked (the passwords:open trigger goes on
 * after the unlock). Brake: SAVE_MAX saves per asker in ten minutes. Asks are kept across a restart
 * (keptMap) and Lock all withdraws them (endAllSaveAsks, agent.ts endAllGrants).
 */
import { appendAgentLog } from './agent-log.js'
// Types only: agent.ts imports this module (endAllSaveAsks), so its values are read in the call.
import type { AgentRequester, AgentsSwitch, ApprovalCreator, ApprovalWaiter } from './agent.js'
import { DEFAULT_PASSWORD, MAX_LENGTH, MIN_LENGTH, generate, randomInt } from './generator.js'
import { allItems, createItems, getItem, updateItem } from './items.js'
import { VaultError } from './state.js'
import type { VaultItem, VaultItemInput } from './types.js'
import { matchItem, normalizeUrl } from './url-match.js'
import { keptMap } from '../kept-asks.js'

export const SAVE_MAX = 20
export const SAVE_WINDOW_MS = 10 * 60_000
const APPROVAL_MS = 30 * 60_000

export interface SaveInput {
  purpose: string
  requester: AgentRequester
  agents: AgentsSwitch
  /** The item to give a new password; absent: a new item. */
  item?: string
  type?: 'login' | 'api_key'
  title?: string
  url?: string
  username?: string
  /** The secret the agent already holds (a key a site showed it); never with `generate`. */
  password?: string
  /** Walnut makes the password (digits: a PIN or passcode); the answer never carries it. */
  generate?: { length?: number; digits?: boolean }
  totp?: string
  envName?: string
  notes?: string
  approval?: { id: string; token: string }
}

export type SaveResult =
  | { status: 'saved'; item: { id: string; title: string }; created: boolean; generated: boolean; via: 'new' | 'approvals-off' | 'approval' }
  | { status: 'pending'; requestId: string; waitToken: string; expiresAt: string; item: { id: string; title: string } }

const recent = keptMap<number[]>('vault-agent-save-moves')
const asked = keptMap<{ itemId: string; asker: string; boot: string; epoch: number; expiresAt: number; fields?: string[] }>('vault-agent-save-asks')
const BOOT = `${process.pid}-${Date.now().toString(36)}`
/** New items are checked and written one at a time, so two calls at once cannot both pass the duplicate check. */
let newItemChain: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = newItemChain.then(fn, fn)
  newItemChain = run.catch(() => undefined)
  return run
}
/** Which fields a change writes: what the person approves, and all an approved call may change. */
function changedFields(input: SaveInput): string[] {
  return [...(input.password || input.generate ? ['password'] : []), ...(input.username ? ['username'] : []), ...(input.totp ? ['one-time code'] : [])]
}
const askerOf = (r: AgentRequester) => (r.taskId ? `task:${r.taskId}` : `host:${r.host}`)

export function resetAgentSaveForTest(): void { recent.clear(); asked.clear() }

/** Lock all, a new master password or agent access ended: every change still asked for is withdrawn; its approval ids, to cancel. */
export function endAllSaveAsks(): string[] {
  const ids = [...asked.keys()]
  asked.clear()
  return ids
}

function logBase(item: { id: string; title: string }, purpose: string, r: AgentRequester) {
  return {
    itemId: item.id, itemTitle: item.title, purpose,
    ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.taskTitle ? { taskTitle: r.taskTitle } : {}),
    ...(r.sessionId ? { sessionId: r.sessionId } : {}), host: r.host,
  }
}

function newSecret(input: SaveInput): { value?: string; generated: boolean } {
  if (input.generate && input.password) throw new VaultError('Give either password or generate, not both.', 400, 'bad_request')
  if (input.generate?.digits) {
    const n = Math.min(32, Math.max(4, Math.floor(input.generate.length ?? 6)))
    return { value: Array.from({ length: n }, () => String(randomInt(10))).join(''), generated: true }
  }
  if (input.generate) {
    const length = Math.min(MAX_LENGTH, Math.max(MIN_LENGTH, Math.floor(input.generate.length ?? DEFAULT_PASSWORD.length)))
    return { value: generate({ ...DEFAULT_PASSWORD, length }), generated: true }
  }
  return { value: input.password || undefined, generated: false }
}

/** A live item this new one would repeat: a login for the same host and username (with no site: the same title), or a key of the same title or env var name. */
function sameAs(items: VaultItem[], it: VaultItemInput): VaultItem | undefined {
  const user = (it.username ?? '').trim().toLowerCase()
  return items.find((o) => {
    if (o.trashedAt || o.type !== it.type) return false
    const sameTitle = o.title.trim().toLowerCase() === it.title.trim().toLowerCase()
    if (it.type !== 'login') return sameTitle || (!!it.envName && o.envName === it.envName)
    if ((o.username ?? '').trim().toLowerCase() !== user) return false
    if (!it.urls?.length) return sameTitle && !o.urls?.length
    return (it.urls ?? []).some((u) => matchItem(o.urls, u) === 'exact_host')
  })
}

function takeSlot(asker: string, now: number): () => void {
  const mine = (recent.get(asker) ?? []).filter((t) => now - t < SAVE_WINDOW_MS)
  if (mine.length >= SAVE_MAX) throw new VaultError(`This task saved ${SAVE_MAX} items in ${SAVE_WINDOW_MS / 60_000} minutes; wait, or ask the person.`, 429, 'agent_rate')
  recent.set(asker, [...mine, now])
  return () => {
    const back = [...(recent.get(asker) ?? [])]
    back.splice(back.lastIndexOf(now), 1)
    recent.set(asker, back)
  }
}

export async function agentSave(input: SaveInput, deps: { createApproval: ApprovalCreator; waitApproval: ApprovalWaiter; asksPerson: () => Promise<boolean> }): Promise<SaveResult> {
  const { agentEpoch, ASK_MAX } = await import('./agent.js')
  const since = agentEpoch()
  const now = Date.now()
  for (const [id, a] of asked) if (now > a.expiresAt + 30 * 24 * 3_600_000) asked.delete(id)
  for (const [k, ts] of [...recent]) if (!ts.some((t) => now - t < SAVE_WINDOW_MS)) recent.delete(k)
  const r = input.requester
  const asker = askerOf(r)
  const purpose = String(input.purpose ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  if (purpose.length < 4) throw new VaultError('Say why (purpose), in a few words the person reads: "the new Screen Time passcode".', 400, 'purpose_required')
  if (input.agents === 'off') throw new VaultError('Agent access is Off (Settings, Passwords, Agents): ask the person to save it in Passwords.', 403, 'agents_off')

  if (!input.item) {
    const type = input.type ?? 'login'
    if (type !== 'login' && type !== 'api_key') throw new VaultError('type is login or api_key.', 400, 'bad_request')
    const url = input.url ? normalizeUrl(input.url) : ''
    if (type === 'login' && !url && !input.title?.trim()) throw new VaultError('A login needs the site it is for (url), or a title when it has none (a device passcode).', 400, 'bad_request')
    const secret = newSecret(input)
    if (!secret.value) throw new VaultError('Give the password, or generate: {} to let Walnut make one.', 400, 'bad_request')
    const title = (input.title ?? '').trim() || (url ? new URL(url).hostname.replace(/^www\./, '') : '')
    if (!title) throw new VaultError('Give a title.', 400, 'bad_request')
    const draft: VaultItemInput = {
      type, title, password: secret.value,
      ...(input.username ? { username: input.username } : {}), ...(url ? { urls: [url] } : {}),
      ...(input.totp ? { totp: input.totp } : {}), ...(input.envName ? { envName: input.envName } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
    }
    const made = await oneAtATime(async () => {
      const dup = sameAs(await allItems(), draft)
      if (dup) throw new VaultError(`"${dup.title}" [${dup.id}] is already saved for this ${type === 'login' ? 'site and username' : 'title or env var name'}: call again with item "${dup.id}" to give it a new password.`, 409, 'exists')
      if (since !== agentEpoch()) throw new VaultError('Agent access changed (Lock all, or the switch moved) while this ran: ask again.', 409, 'withdrawn')
      const giveBack = takeSlot(asker, now)
      try { return (await createItems([draft]))[0] } catch (err) { giveBack(); throw err }
    })
    const view = { id: made.id, title: made.title }
    await appendAgentLog({ kind: 'saved', ...logBase(view, purpose, r) })
    return { status: 'saved', item: view, created: true, generated: secret.generated, via: 'new' }
  }

  const id = String(input.item).trim()
  const item = await getItem(id).catch((err: unknown) => {
    if (err instanceof VaultError && err.code !== 'not_found') throw err
    throw new VaultError(`No item has the id "${id}". password_list shows the ids.`, 404, 'not_found')
  })
  const view = { id: item.id, title: item.title }
  if (item.trashedAt) throw new VaultError(`"${item.title}" is in the trash: save a new item instead, or restore it first (password_trash restore).`, 409, 'in_trash')
  if (item.agentAccess === 'never' || item.sensitive) {
    await appendAgentLog({ kind: 'refused', reason: 'agent_never', ...logBase(view, purpose, r) })
    throw new VaultError(`"${item.title}" is kept from agents (Never or sensitive): ask the person to change it in Passwords.`, 403, 'agent_never')
  }
  const fields = changedFields(input)
  if (!fields.length) throw new VaultError('Give the new password (or generate: {}), username or totp.', 400, 'bad_request')
  let via: 'approvals-off' | 'approval' = 'approvals-off'
  if (input.approval) {
    const mine = asked.get(input.approval.id)
    if (!mine || mine.itemId !== item.id || mine.asker !== asker) throw new VaultError('That approval is not for changing this item: call again without it.', 400, 'bad_request')
    if (mine.fields && fields.some((f) => !mine.fields!.includes(f))) throw new VaultError(`The person approved changing only ${mine.fields.join(', ')}: call again with just that.`, 400, 'bad_request')
    if (mine.boot === BOOT && mine.epoch !== since) {
      asked.delete(input.approval.id)
      throw new VaultError('Agent access changed (Lock all, or the switch moved) since this was asked: ask again.', 409, 'withdrawn')
    }
    const ans = await deps.waitApproval(input.approval.id, input.approval.token, 0)
    if (ans.status === 'pending') return { status: 'pending', requestId: input.approval.id, waitToken: input.approval.token, expiresAt: new Date(mine.expiresAt).toISOString(), item: view }
    if (ans.status === 'expired' || ans.status === 'canceled') {
      // Not a no: the card ran out or was withdrawn.
      asked.delete(input.approval.id)
      throw new VaultError(`The ask ${ans.status === 'expired' ? 'ran out unanswered' : 'was withdrawn'}: ask again only if the step still needs it.`, 409, 'withdrawn')
    }
    if (ans.status !== 'approved') {
      asked.delete(input.approval.id)
      await appendAgentLog({ kind: 'denied', ...logBase(view, purpose, r) })
      throw new VaultError(`The person did not approve changing "${item.title}": do not ask again unless they say so.`, 403, 'denied')
    }
    via = 'approval'
  } else if (await deps.asksPerson()) {
    const waiting = [...asked.values()].filter((a) => a.asker === asker && now < a.expiresAt).length
    if (waiting >= ASK_MAX) throw new VaultError(`${waiting} changes of this task already wait for the person; wait for those first.`, 429, 'too_many_asks')
    const text = {
      what: `Save a new ${fields.join(', ')} for “${item.title}”: ${purpose}`.slice(0, 300),
      detail: [`Item: ${item.title}`, `Changes: ${fields.join(', ')}`, `Why: ${purpose}`, 'The old password stays in the item\'s password history.', ...(r.taskTitle ? [`Task: ${r.taskTitle}`] : []), `Host: ${r.host}`].join('\n'),
    }
    const a = await deps.createApproval({ ...text, timeoutMs: APPROVAL_MS, untilBack: true, requester: r })
    if (since !== agentEpoch()) {
      await a.cancel?.()
      throw new VaultError('Agent access changed (Lock all, or the switch moved) while this ran: ask again.', 409, 'withdrawn')
    }
    const until = Date.parse(a.expiresAt)
    asked.set(a.id, { itemId: item.id, asker, boot: BOOT, epoch: since, expiresAt: Number.isFinite(until) ? until : now + APPROVAL_MS, fields })
    await appendAgentLog({ kind: 'asked', approvalId: a.id, ...logBase(view, purpose, r) })
    return { status: 'pending', requestId: a.id, waitToken: a.waitToken, expiresAt: a.expiresAt, item: view }
  }

  const secret = newSecret(input)
  if (since !== agentEpoch()) throw new VaultError('Agent access changed (Lock all, or the switch moved) while this ran: ask again.', 409, 'withdrawn')
  if (input.approval) asked.delete(input.approval.id)
  const giveBack = takeSlot(asker, now)
  const { id: _i, createdAt: _c, updatedAt: _u, passwordHistory: _h, trashedAt: _t, usedAt: _d, ...kept } = item
  try {
    await updateItem(item.id, {
      ...kept,
      ...(secret.value ? { password: secret.value } : {}),
      ...(input.username ? { username: input.username } : {}),
      ...(input.totp ? { totp: input.totp } : {}),
    }, item.updatedAt)
  } catch (err) { giveBack(); throw err }
  await appendAgentLog({ kind: 'changed', via, ...logBase(view, purpose, r) })
  if (via === 'approvals-off') {
    const { recordUnasked } = await import('../approvals/ask-me.js')
    await recordUnasked('vaultUse', {
      what: `Saved a new password for “${item.title}” for ${r.taskTitle ? `“${r.taskTitle}”` : 'an agent'}: ${purpose}`,
      requester: { host: r.host, ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.taskTitle ? { taskTitle: r.taskTitle } : {}) },
    })
  }
  return { status: 'saved', item: view, created: false, generated: secret.generated, via }
}
