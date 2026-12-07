/**
 * Agents and the vault (core/vault/agent.ts, docs/reference/passwords.md "Agents"):
 *
 *   GET  /api/v1/vault/agent/items?q=&site=        → { items }   what an agent may ask for, no secrets (none under Off)
 *   POST /api/v1/vault/agent/use                   { item, fields?, purpose, scope?, use?: reveal | env, cwd?, command? }
 *                                                  → { status: 'released', values, ... } | { status: 'pending', requestId, waitToken, ... }
 *   POST /api/v1/vault/agent/use/:id/wait          { token, wait_ms? } → released | pending | expired | canceled (403 denied)
 *   POST /api/v1/vault/agent/use/:id/cancel        { token }
 *   POST /api/v1/vault/agent/bitwarden-while-locked { approval?: { id, token } } → on | pending (bitwarden-switch-ask.ts)
 *   POST /api/v1/vault/agent/save                  { purpose, item?, type?, title?, url?, username?, password?, generate?, totp?, envName?, notes?, approval? } → saved | pending (agent-save.ts)
 *   POST /api/v1/vault/agent/trash                 { item: <id>, purpose, approval?: { id, token }, restore? } → trashed | pending | restored (agent-trash.ts)
 *
 * and the person's own view of it (a vault session, vault-v1.ts's gate):
 *
 *   GET  /api/v1/vault/agent/log                   → { entries }
 *   GET  /api/v1/vault/agent/policy                → { agents, grantMs, grants }
 *   PUT  /api/v1/vault/agent/policy                { agents?: off | ask | allow, grantMs?: 0 | 3600000 | 43200000 | 172800000 | -1 }
 *   POST /api/v1/vault/agent/grants/end            → { grants, asks }
 *   POST /api/v1/vault/agent/grants/:id/revoke     → { revoked } (one grant, by its id in the policy's list)
 *
 * Bitwarden sync and the keychain unlock: vault-sync-v1.ts, mounted here.
 *
 * Any caller may ask (a session, a script, a person's shell); who asked is recorded and shown
 * on the approval. A test run is refused: the vault is the person's real one. The companion
 * never carries `/vault` (v1-forward/policy.ts) and a follower holds no vault.
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { opIdOf } from '../middleware/op-id.js'
import { isFollower } from '../../core/server-role.js'
import { ambientTestRun } from '../../core/test-run.js'
import { isPersonCaller } from './person-caller.js'
import type { ApprovalCreator, ApprovalWaiter } from '../../core/vault/agent.js'
import { vaultSyncV1Router } from './vault-sync-v1.js'
import { sendVaultRefusal } from './vault-answer.js'

export const vaultAgentV1Router = Router()
vaultAgentV1Router.use(vaultSyncV1Router)

function header(req: Request, name: string): string | undefined {
  const raw = req.headers[name]
  const v = Array.isArray(raw) ? raw[0] : raw
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function param(v: unknown): string {
  return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '')
}

function here(res: Response): boolean {
  res.setHeader('Cache-Control', 'no-store')
  if (isFollower()) {
    sendVaultRefusal(res, 503, { error: 'Passwords are kept on the Mac, which does not answer right now.', code: 'vault_not_here' })
    return false
  }
  if (ambientTestRun()) {
    res.status(403).json({ error: 'A test run cannot use the vault: it is the person\'s real one.', code: 'test_run' })
    return false
  }
  return true
}

/** The person's own routes: no session caller, no automation mark, this machine or a paired device, and a vault session. */
async function person(req: Request, res: Response): Promise<boolean> {
  // The one rule every person-only route shares (person-caller.ts).
  const ok = isPersonCaller(req)
  if (!ok) {
    res.status(403).json({ error: 'Only a person changes what agents may use.', code: 'human_only' })
    return false
  }
  const s = await import('../../core/vault/sessions.js')
  const { deviceOf } = await import('./vault-v1.js')
  await (await import('../../core/vault/session-store.js')).sessionsRestored()
  if (s.useSession(header(req, s.SESSION_HEADER), true, deviceOf(req))) return true
  sendVaultRefusal(res, 401, { error: 'The vault is locked in this window: unlock it with the master password.', code: 'vault_session_needed' })
  return false
}

async function run(res: Response, next: NextFunction, work: () => Promise<unknown>): Promise<void> {
  try {
    res.json(await work())
  } catch (err) {
    const { VaultError } = await import('../../core/vault/store.js')
    const { ApprovalError } = await import('../../core/approvals/store.js')
    if (err instanceof VaultError || err instanceof ApprovalError) { sendVaultRefusal(res, err.status, { error: err.message, code: err.code }); return }
    next(err)
  }
}

/** The switch, read from the sealed policy (the vault must be open). */
export async function agentsSwitch() {
  const { closeIfNobody } = await import('./vault-v1.js')
  await closeIfNobody()
  const { readPolicy } = await import('../../core/vault/policy.js')
  return (await readPolicy()).agents
}

/**
 * How a vault ask of this request is made: a Walnut approval, keyed by the request's op id, so a
 * copy of the write (its answer lost on the way, sent again with its call id) is the same ask
 * (core/approvals/ask-again.ts). Every route here passes its own; none asks unkeyed
 * (tests/core/approvals/ask-again-guard.test.ts).
 */
export function createApprovalFor(req: Request): ApprovalCreator {
  const askKey = opIdOf(req)
  return async (input) => {
    const { createApproval: create } = await import('../../core/approvals/store.js')
    // A tap on any device the person is signed in on approves it, like every approval.
    const { approval, waitToken, again } = await create({ what: input.what, detail: input.detail, detailRole: 'summary', timeoutMs: input.timeoutMs, untilBack: input.untilBack, requester: input.requester, testRun: input.testRun, ...(askKey ? { askKey } : {}) })
    const { cancelInternal } = await import('../../core/approvals/store.js')
    return {
      id: approval.id, waitToken, expiresAt: approval.expiresAt, ...(approval.untilBack ? { untilBack: true } : {}), ...(again ? { again: true } : {}),
      cancel: () => cancelInternal(approval.id, 'agent access changed while asking').then(() => undefined, () => undefined),
    }
  }
}

export const waitApproval: ApprovalWaiter = async (id, token, waitMs) => {
  const { waitApproval: wait } = await import('../../core/approvals/store.js')
  return waiterAnswer(await wait(id, token, waitMs))
}

/** waitApproval for a fill a restart carried over: its second argument is the wait token's hash (fill-login.ts). */
export const waitApprovalByHash: ApprovalWaiter = async (id, tokenHash, waitMs) => {
  const { waitApprovalByTokenHash } = await import('../../core/approvals/store.js')
  return waiterAnswer(await waitApprovalByTokenHash(id, tokenHash, waitMs))
}

function waiterAnswer(r: Awaited<ReturnType<typeof import('../../core/approvals/store.js').waitApproval>>): Awaited<ReturnType<ApprovalWaiter>> {
  const a = r.approval
  const by = a.answer?.device.name
  return { status: a.status, used: r.used, ...(by ? { answeredBy: by } : {}) }
}

vaultAgentV1Router.get('/vault/agent/items', async (req, res, next) => {
  if (!here(res)) return
  await run(res, next, async () => {
    const { agentItems } = await import('../../core/vault/agent.js')
    const q = typeof req.query.q === 'string' ? req.query.q : undefined
    const site = typeof req.query.site === 'string' ? req.query.site : undefined
    const agents = await agentsSwitch()
    const items = await agentItems({ query: q, site, agents })
    const { logAgentListing } = await import('../../core/vault/agent.js')
    const { requesterOf } = await import('./approvals-v1.js')
    await logAgentListing(await requesterOf(req, {}), items.length, [q, site].filter(Boolean).join(' ') || undefined).catch(() => undefined)
    return agents === 'off'
      ? { items, off: true, note: 'Agent access is Off: no list. Ask for one item by its exact name (password_use); the person approves it or not.' }
      : { items }
  })
})

vaultAgentV1Router.post('/vault/agent/use', async (req, res, next) => {
  if (!here(res)) return
  await run(res, next, async () => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const { agentUse } = await import('../../core/vault/agent.js')
    const { requesterOf } = await import('./approvals-v1.js')
    const fields = Array.isArray(body.fields) ? body.fields.map(String) : typeof body.field === 'string' ? [body.field] : undefined
    return agentUse({
      item: String(body.item ?? ''),
      fields,
      purpose: String(body.purpose ?? ''),
      // Absent: an approval gives the person's grant length; `once` asks for this use only.
      ...(body.scope === 'once' || body.scope === 'task' ? { scope: body.scope } : {}),
      // `reveal` (default): the plaintext comes back; `env`: walnut pass run gives it to a command.
      use: body.use === 'env' ? 'env' : 'reveal',
      requester: await requesterOf(req, body),
      agents: await agentsSwitch(),
    }, createApprovalFor(req))
  })
})

vaultAgentV1Router.post('/vault/agent/trash', async (req, res, next) => {
  if (!here(res)) return
  await run(res, next, async () => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const a = body.approval as { id?: unknown; token?: unknown } | undefined
    const { agentTrash } = await import('../../core/vault/agent-trash.js')
    const { requesterOf } = await import('./approvals-v1.js')
    const { asksPerson } = await import('../../core/approvals/ask-me.js')
    return agentTrash({
      item: String(body.item ?? ''),
      purpose: String(body.purpose ?? ''),
      requester: await requesterOf(req, body),
      agents: await agentsSwitch(),
      ...(body.restore === true ? { restore: true } : {}),
      ...(a && typeof a.id === 'string' && typeof a.token === 'string' ? { approval: { id: a.id, token: a.token } } : {}),
    }, { createApproval: createApprovalFor(req), waitApproval, asksPerson: () => asksPerson() })
  })
})

vaultAgentV1Router.post('/vault/agent/save', async (req, res, next) => {
  if (!here(res)) return
  await run(res, next, async () => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const a = body.approval as { id?: unknown; token?: unknown } | undefined
    const g = body.generate as { length?: unknown; digits?: unknown } | undefined
    const str = (k: string) => (typeof body[k] === 'string' && body[k] ? { [k]: body[k] as string } : {})
    const { agentSave } = await import('../../core/vault/agent-save.js')
    const { requesterOf } = await import('./approvals-v1.js')
    const { asksPerson } = await import('../../core/approvals/ask-me.js')
    return agentSave({
      purpose: String(body.purpose ?? ''),
      requester: await requesterOf(req, body),
      agents: await agentsSwitch(),
      ...str('item'), ...str('title'), ...str('url'), ...str('username'), ...str('password'), ...str('totp'), ...str('envName'), ...str('notes'),
      ...(body.type === 'login' || body.type === 'api_key' ? { type: body.type } : {}),
      ...(g && typeof g === 'object' ? { generate: { ...(typeof g.length === 'number' ? { length: g.length } : {}), ...(g.digits === true ? { digits: true } : {}) } } : {}),
      ...(a && typeof a.id === 'string' && typeof a.token === 'string' ? { approval: { id: a.id, token: a.token } } : {}),
    }, { createApproval: createApprovalFor(req), waitApproval, asksPerson: () => asksPerson() })
  })
})

vaultAgentV1Router.post('/vault/agent/bitwarden-while-locked', async (req, res, next) => {
  if (!here(res)) return
  await run(res, next, async () => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const a = body.approval as { id?: unknown; token?: unknown } | undefined
    const { closeIfNobody } = await import('./vault-v1.js')
    await closeIfNobody()
    const { askBitwardenWhileLocked } = await import('../../core/vault/bitwarden-switch-ask.js')
    const { requesterOf } = await import('./approvals-v1.js')
    return askBitwardenWhileLocked({
      requester: await requesterOf(req, body),
      ...(a && typeof a.id === 'string' && typeof a.token === 'string' ? { approval: { id: a.id, token: a.token } } : {}),
    }, {
      createApproval: createApprovalFor(req), waitApproval,
      approvalState: async (id) => {
        const { getApproval } = await import('../../core/approvals/store.js')
        const rec = await getApproval(id)
        return rec ? { status: rec.status, used: !!rec.consumedAt } : null
      },
    })
  })
})

vaultAgentV1Router.post('/vault/agent/use/:id/wait', async (req, res, next) => {
  if (!here(res)) return
  await run(res, next, async () => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const { agentWait } = await import('../../core/vault/agent.js')
    const { APPROVAL_WAIT_MAX_MS } = await import('../../core/approvals/types.js')
    const waitMs = typeof body.wait_ms === 'number' && body.wait_ms >= 0 ? Math.min(APPROVAL_WAIT_MAX_MS, body.wait_ms) : APPROVAL_WAIT_MAX_MS
    return agentWait(param(req.params.id), typeof body.token === 'string' ? body.token : '', waitMs, await agentsSwitch(), waitApproval)
  })
})

vaultAgentV1Router.post('/vault/agent/use/:id/cancel', async (req, res, next) => {
  if (!here(res)) return
  await run(res, next, async () => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const { cancelApproval } = await import('../../core/approvals/store.js')
    const { agentForget } = await import('../../core/vault/agent.js')
    const id = param(req.params.id)
    await cancelApproval(id, typeof body.token === 'string' ? body.token : undefined, 'the agent stopped waiting')
    agentForget(id)
    return { ok: true }
  })
})

vaultAgentV1Router.get('/vault/agent/log', async (req, res, next) => {
  if (!here(res) || !(await person(req, res))) return
  await run(res, next, async () => {
    const { readAgentLog } = await import('../../core/vault/agent-log.js')
    return { entries: await readAgentLog(Math.min(500, Number(req.query.limit) || 200)) }
  })
})

vaultAgentV1Router.get('/vault/agent/policy', async (req, res, next) => {
  if (!here(res) || !(await person(req, res))) return
  await run(res, next, async () => {
    const { readPolicy } = await import('../../core/vault/policy.js')
    const { listGrants } = await import('../../core/vault/agent.js')
    return { ...(await readPolicy()), grants: listGrants() }
  })
})

vaultAgentV1Router.put('/vault/agent/policy', async (req, res, next) => {
  if (!here(res) || !(await person(req, res))) return
  await run(res, next, async () => {
    const { writePolicy } = await import('../../core/vault/policy.js')
    const { listGrants, endAllGrants, bumpAgentEpoch } = await import('../../core/vault/agent.js')
    const { readPolicy } = await import('../../core/vault/policy.js')
    const body = (req.body ?? {}) as { agents?: string; grantMs?: unknown; bitwardenWhileLocked?: unknown }
    const prior = await readPolicy()
    const { cleanGrantMs } = await import('../../core/vault/policy.js')
    const patch: { agents?: 'off' | 'ask' | 'allow'; grantMs?: number; bitwardenWhileLocked?: boolean } = {}
    if (typeof body.agents === 'string') patch.agents = body.agents === 'off' || body.agents === 'allow' ? body.agents : 'ask'
    if (body.grantMs !== undefined) patch.grantMs = cleanGrantMs(body.grantMs)
    if (body.bitwardenWhileLocked !== undefined) patch.bitwardenWhileLocked = body.bitwardenWhileLocked === true
    const out = await writePolicy(patch)
    // Any move of a switch stops releases still running under the old one.
    if (out.agents !== prior.agents || out.bitwardenWhileLocked !== prior.bitwardenWhileLocked) bumpAgentEpoch()
    // The person set it by hand: an agent's ask to turn it on, approved or not, says nothing more (bitwarden-switch-ask.ts).
    if (body.bitwardenWhileLocked !== undefined) {
      const { endAllBitwardenSwitchAsks } = await import('../../core/vault/bitwarden-switch-ask.js')
      const { cancelInternal } = await import('../../core/approvals/store.js')
      for (const id of endAllBitwardenSwitchAsks()) await cancelInternal(id, 'the person set the switch themselves').catch(() => undefined)
    }
    // The copy a locked Bitwarden fill reads (agent-holds.ts) follows at once.
    // In line with the debounced writes; one that fails leaves the copy stale, which refuses.
    await (await import('../../core/vault/sources/bitwarden/agent-holds.js')).refreshAgentHolds()
    if (out.agents === 'off') await endAgentAccess(endAllGrants())
    return { ...out, grants: listGrants() }
  })
})

/** End grants, and withdraw the asks still waiting so they leave the person's devices. */
export async function endAgentAccess(ended: { grants: number; asks: string[] }): Promise<{ grants: number; asks: number }> {
  const { cancelInternal } = await import('../../core/approvals/store.js')
  for (const id of ended.asks) await cancelInternal(id, 'the person ended agent access to Passwords').catch(() => undefined)
  // On disk before the caller may close the vault (Lock all): an ended grant never comes back after a restart.
  const { flushGrants } = await import('../../core/vault/agent-grants.js')
  await flushGrants()
  // The asks it withdrew (password_trash, password_bitwarden_ask) are on disk too before the vault closes.
  await (await import('../../core/kept-asks.js')).flushKept()
  return { grants: ended.grants, asks: ended.asks.length }
}

vaultAgentV1Router.post('/vault/agent/grants/:id/revoke', async (req, res, next) => {
  if (!here(res) || !(await person(req, res))) return
  await run(res, next, async () => {
    const { revokeGrant } = await import('../../core/vault/agent.js')
    const g = await revokeGrant(param(req.params.id))
    if (!g) {
      const { VaultError } = await import('../../core/vault/store.js')
      throw new VaultError('No such grant (it ended already).', 404, 'not_found')
    }
    const { flushGrants } = await import('../../core/vault/agent-grants.js')
    await flushGrants()
    return { revoked: g }
  })
})

vaultAgentV1Router.post('/vault/agent/grants/end', async (req, res, next) => {
  if (!here(res) || !(await person(req, res))) return
  await run(res, next, async () => {
    const { endAllGrants } = await import('../../core/vault/agent.js')
    return endAgentAccess(endAllGrants())
  })
})
