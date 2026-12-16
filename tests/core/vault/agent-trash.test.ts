/**
 * An agent moves one vault item to the trash (core/vault/agent-trash.ts): by exact id only, with the
 * rules of an agent's use (Off, Never, sensitive, the approvals switch, a brake), and never for good.
 * A real vault in a temp dir; the approvals faked. Fake data only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { derivePasswordKey, randomBytes, toB64 } from '../../../src/core/vault/crypto.js'
import { closeVault, createItems, getItem, isOpen, resetVaultForTest, setupVault, unlockVault } from '../../../src/core/vault/store.js'
import { readAgentLog } from '../../../src/core/vault/agent-log.js'
import { ASK_MAX, bumpAgentEpoch, endAllGrants } from '../../../src/core/vault/agent.js'
import { agentTrash, resetAgentTrashForTest, TRASH_MAX } from '../../../src/core/vault/agent-trash.js'

const fake = vi.hoisted(() => ({ unasked: vi.fn(async () => undefined) }))
vi.mock('../../../src/core/approvals/ask-me.js', async (orig) => ({ ...(await orig<object>()), recordUnasked: fake.unasked }))

let dir = ''
let pwKey = ''
let askMe = false
let answer: 'pending' | 'approved' | 'denied' = 'pending'
const created: string[] = []
const deps = {
  createApproval: async () => { const id = `apr-${created.length + 1}`; created.push(id); return { id, waitToken: `tok-${id}`, expiresAt: new Date(Date.now() + 60_000).toISOString() } },
  waitApproval: async (id: string, token: string) => { if (token !== `tok-${id}`) throw new Error('wrong token'); return { status: answer, used: false } },
  asksPerson: async () => askMe,
}
const requester = { host: 'devbox', taskId: 't-trash', taskTitle: 'Tidy logins' }
const input = (item: string, extra: Record<string, unknown> = {}) => ({ item, purpose: 'remove the duplicate login', requester, agents: 'ask' as const, ...extra })

let n = 0
async function make(extra: Record<string, unknown> = {}): Promise<string> {
  return (await makeMany(1, extra))[0]
}
/** Many items in one vault write: a brake test needs TRASH_MAX of them, and one write each doubled its disk writes (each one synced to disk). */
async function makeMany(count: number, extra: Record<string, unknown> = {}): Promise<string[]> {
  const inputs = Array.from({ length: count }, () => ({ type: 'login' as const, title: `Example ${++n}`, username: 'pat@example.test', password: 'fake-pass', urls: ['https://example.test'], ...extra }))
  return (await createItems(inputs)).map((it) => it.id)
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-agent-trash-'))
  resetVaultForTest(dir)
  const kdf = { name: 'PBKDF2-SHA256' as const, iterations: 600_000, salt: toB64(randomBytes(16)) }
  pwKey = toB64(await derivePasswordKey('a fake trash master', kdf))
  await setupVault({ passwordKey: pwKey, kdf, agentsWhileAway: false })
}, 60_000)

afterAll(() => { resetVaultForTest(null); fs.rmSync(dir, { recursive: true, force: true }) })

beforeEach(async () => {
  if (!isOpen()) await unlockVault({ passwordKey: pwKey })
  resetAgentTrashForTest()
  askMe = false
  answer = 'pending'
  created.length = 0
  fake.unasked.mockClear()
})

describe('password_trash', () => {
  it('approvals off: the item goes to the trash (restorable), logged, listed as unasked', async () => {
    const id = await make()
    const out = await agentTrash(input(id), deps)
    expect(out).toMatchObject({ status: 'trashed', item: { id }, via: 'approvals-off' })
    expect((await getItem(id)).trashedAt).toBeTruthy()
    expect((await readAgentLog(5))[0]).toMatchObject({ kind: 'trashed', itemId: id, taskId: 't-trash' })
    expect(fake.unasked).toHaveBeenCalledWith('vaultUse', expect.objectContaining({ what: expect.stringContaining('to the trash') }))
    // Again: already in the trash, nothing more happens.
    expect(await agentTrash(input(id), deps)).toMatchObject({ status: 'trashed' })
  })

  it('restore takes an item back out of the trash (a wrong pick of which copy to keep), logged; Never stays the person\'s', async () => {
    const id = await make()
    await agentTrash(input(id), deps)
    expect(await agentTrash(input(id, { restore: true }), deps)).toMatchObject({ status: 'restored', item: { id } })
    expect((await getItem(id)).trashedAt).toBeFalsy()
    expect((await readAgentLog(5))[0]).toMatchObject({ kind: 'restored', itemId: id })
    const never = await make({ agentAccess: 'never' })
    await expect(agentTrash(input(never, { restore: true }), deps)).rejects.toMatchObject({ code: 'agent_never' })
  })

  it('names the item by its exact id only, never a title or a site', async () => {
    await make()
    await expect(agentTrash(input(`Example ${n}`), deps)).rejects.toMatchObject({ code: 'not_found' })
    await expect(agentTrash(input('https://example.test'), deps)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('Off, Never and sensitive stay the person\'s: refused, nothing moved', async () => {
    const id = await make()
    await expect(agentTrash(input(id, { agents: 'off' }), deps)).rejects.toMatchObject({ code: 'agents_off' })
    const never = await make({ agentAccess: 'never' })
    const sensitive = await make({ sensitive: true })
    await expect(agentTrash(input(never), deps)).rejects.toMatchObject({ code: 'agent_never' })
    await expect(agentTrash(input(sensitive), deps)).rejects.toMatchObject({ code: 'agent_never' })
    for (const x of [id, never, sensitive]) expect((await getItem(x)).trashedAt).toBeFalsy()
  })

  it('approvals on: pending until approved; the approval moves only the item it was for; a denial refuses', async () => {
    askMe = true
    const id = await make()
    const other = await make()
    const p = await agentTrash(input(id), deps)
    expect(p).toMatchObject({ status: 'pending', requestId: 'apr-1' })
    expect((await getItem(id)).trashedAt).toBeFalsy()
    const approval = { id: 'apr-1', token: 'tok-apr-1' }
    expect(await agentTrash(input(id, { approval }), deps)).toMatchObject({ status: 'pending' })
    answer = 'approved'
    await expect(agentTrash(input(other, { approval }), deps)).rejects.toMatchObject({ code: 'bad_request' })
    expect(await agentTrash(input(id, { approval }), deps)).toMatchObject({ status: 'trashed', via: 'approval' })
    expect((await getItem(other)).trashedAt).toBeFalsy()
    expect(fake.unasked).not.toHaveBeenCalled()
    answer = 'denied'
    await agentTrash(input(other), deps)
    await expect(agentTrash(input(other, { approval: { id: 'apr-2', token: 'tok-apr-2' } }), deps)).rejects.toMatchObject({ code: 'denied' })
    expect((await getItem(other)).trashedAt).toBeFalsy()
  })

  it('Lock all or a switch move while an approval was waited on: nothing is moved', async () => {
    const id = await make()
    const slow = { ...deps, asksPerson: async () => { bumpAgentEpoch(); return false } }
    await expect(agentTrash(input(id), slow)).rejects.toMatchObject({ code: 'withdrawn' })
    expect((await getItem(id)).trashedAt).toBeFalsy()
  })

  it('Lock all after the ask: an approval given later moves nothing', async () => {
    askMe = true
    const id = await make()
    const p = await agentTrash(input(id), deps)
    expect(p.status).toBe('pending')
    bumpAgentEpoch()
    answer = 'approved'
    await expect(agentTrash(input(id, { approval: { id: 'apr-1', token: 'tok-apr-1' } }), deps)).rejects.toMatchObject({ code: 'withdrawn' })
    expect((await getItem(id)).trashedAt).toBeFalsy()
  })

  it('Lock all ends every move still asked for (its card to cancel), whatever restarted since', async () => {
    askMe = true
    const id = await make()
    await agentTrash(input(id), deps)
    const ended = endAllGrants()
    expect(ended.asks).toContain('apr-1')
    answer = 'approved'
    await expect(agentTrash(input(id, { approval: { id: 'apr-1', token: 'tok-apr-1' } }), deps)).rejects.toMatchObject({ code: 'bad_request' })
    expect((await getItem(id)).trashedAt).toBeFalsy()
  })

  it('calls at once cannot pass the brake together', async () => {
    const ids = await makeMany(TRASH_MAX + 5)
    const out = await Promise.allSettled(ids.map((id) => agentTrash(input(id), deps)))
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(TRASH_MAX)
  })

  it('approvals on: at most ASK_MAX moves of one task wait at once', async () => {
    askMe = true
    for (let i = 0; i < ASK_MAX; i++) expect((await agentTrash(input(await make()), deps)).status).toBe('pending')
    await expect(agentTrash(input(await make()), deps)).rejects.toMatchObject({ code: 'too_many_asks' })
  })

  it('a locked vault refuses with vault_locked', async () => {
    const id = await make()
    closeVault()
    await expect(agentTrash(input(id), deps)).rejects.toMatchObject({ code: 'vault_locked' })
  })

  it('a task moves at most TRASH_MAX items in ten minutes', async () => {
    const ids = await makeMany(TRASH_MAX + 1)
    // Each move under the brake must go through; a refusal shows its code and words in the failure,
    // so a run that fails names its cause (the gate keeps only the test's name).
    for (const [i, id] of ids.slice(0, TRASH_MAX).entries()) {
      const out = await agentTrash(input(id), deps).catch((e: { code?: string; message?: string }) => ({ status: 'refused', code: e.code, message: e.message }))
      expect(out, `move ${i + 1} of ${TRASH_MAX}`).toMatchObject({ status: 'trashed' })
    }
    await expect(agentTrash(input(ids[TRASH_MAX]), deps)).rejects.toMatchObject({ code: 'agent_rate' })
    expect((await getItem(ids[TRASH_MAX])).trashedAt).toBeFalsy()
  })
})
