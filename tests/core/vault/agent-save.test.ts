/**
 * An agent saves a new login or key into Walnut Passwords, or a new password into an item
 * (core/vault/agent-save.ts): a new item without asking and never twice, Walnut's own generated
 * password never in the answer, a change under the rules of an agent's use (Off, Never, sensitive,
 * the approvals switch) with the old password kept in the history. A real vault in a temp dir; the
 * approvals faked. Fake data only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { derivePasswordKey, randomBytes, toB64 } from '../../../src/core/vault/crypto.js'
import { closeVault, createItems, getItem, isOpen, resetVaultForTest, setupVault, unlockVault } from '../../../src/core/vault/store.js'
import { readAgentLog } from '../../../src/core/vault/agent-log.js'
import { endAllGrants } from '../../../src/core/vault/agent.js'
import { agentSave, resetAgentSaveForTest, SAVE_MAX } from '../../../src/core/vault/agent-save.js'
import { parsePassArgv, runPass, type OpResult } from '../../../src/core/vault/pass-cli.js'

const fake = vi.hoisted(() => ({ unasked: vi.fn(async () => undefined) }))
vi.mock('../../../src/core/approvals/ask-me.js', async (orig) => ({ ...(await orig<object>()), recordUnasked: fake.unasked }))

let dir = ''
let pwKey = ''
let askMe = false
let answer: 'pending' | 'approved' | 'denied' | 'expired' = 'pending'
let made = 0
const deps = {
  createApproval: async () => { made++; const id = `apr-${made}`; return { id, waitToken: `tok-${id}`, expiresAt: new Date(Date.now() + 60_000).toISOString() } },
  waitApproval: async (id: string, token: string) => { if (token !== `tok-${id}`) throw new Error('wrong token'); return { status: answer, used: false } },
  asksPerson: async () => askMe,
}
const requester = { host: 'devbox', taskId: 't-save', taskTitle: 'Set a passcode' }
const base = { purpose: 'the new passcode for the example site', requester, agents: 'ask' as const }
let n = 0
const site = () => `https://site${++n}.example.test/login`

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-agent-save-'))
  resetVaultForTest(dir)
  const kdf = { name: 'PBKDF2-SHA256' as const, iterations: 600_000, salt: toB64(randomBytes(16)) }
  pwKey = toB64(await derivePasswordKey('a fake save master', kdf))
  await setupVault({ passwordKey: pwKey, kdf, agentsWhileAway: false })
}, 60_000)

afterAll(() => { resetVaultForTest(null); fs.rmSync(dir, { recursive: true, force: true }) })

beforeEach(async () => {
  if (!isOpen()) await unlockVault({ passwordKey: pwKey })
  resetAgentSaveForTest()
  askMe = false
  answer = 'pending'
  made = 0
  fake.unasked.mockClear()
})

describe('password_save', () => {
  it('a new login with a generated password: saved without asking, the answer holds no password, logged', async () => {
    const url = site()
    const out = await agentSave({ ...base, url, username: 'pat@example.test', generate: {} }, deps)
    expect(out).toMatchObject({ status: 'saved', created: true, generated: true, via: 'new' })
    expect(JSON.stringify(out)).not.toMatch(/password"/)
    const it = await getItem(out.status === 'saved' ? out.item.id : '')
    expect(it).toMatchObject({ type: 'login', username: 'pat@example.test', urls: [url] })
    expect(it.password?.length).toBe(20)
    expect(it.title).toMatch(/site\d+\.example\.test/)
    expect((await readAgentLog(3))[0]).toMatchObject({ kind: 'saved', itemId: it.id, taskId: 't-save' })
    expect(made).toBe(0)
  })

  it('digits: a PIN of the length asked; a key the agent holds is saved as given', async () => {
    const pin = await agentSave({ ...base, url: site(), generate: { digits: true, length: 6 } }, deps)
    expect((await getItem(pin.status === 'saved' ? pin.item.id : '')).password).toMatch(/^\d{6}$/)
    const key = await agentSave({ ...base, type: 'api_key', title: 'Example API', envName: 'EXAMPLE_KEY', password: 'fake-key-123' }, deps)
    expect(await getItem(key.status === 'saved' ? key.item.id : '')).toMatchObject({ type: 'api_key', envName: 'EXAMPLE_KEY', password: 'fake-key-123' })
  })

  it('never a duplicate: the same site and username is refused, naming the item to change', async () => {
    const url = site()
    const first = await agentSave({ ...base, url, username: 'Pat@Example.test', generate: {} }, deps)
    const id = first.status === 'saved' ? first.item.id : ''
    await expect(agentSave({ ...base, url: url.replace('/login', '/'), username: 'pat@example.test', generate: {} }, deps)).rejects.toMatchObject({ code: 'exists', message: expect.stringContaining(id) })
    // Another username on the same site is another login.
    expect(await agentSave({ ...base, url, username: 'sam@example.test', generate: {} }, deps)).toMatchObject({ status: 'saved', created: true })
  })

  it('bad input: no secret, both, no site, no purpose; Off refuses', async () => {
    await expect(agentSave({ ...base, url: site() }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    await expect(agentSave({ ...base, url: site(), password: 'x', generate: {} }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    await expect(agentSave({ ...base, generate: {} }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    // No site, but a title (a device passcode): saved, and only once.
    expect(await agentSave({ ...base, title: 'Example device passcode', generate: { digits: true } }, deps)).toMatchObject({ status: 'saved' })
    await expect(agentSave({ ...base, title: 'Example device passcode', generate: { digits: true } }, deps)).rejects.toMatchObject({ code: 'exists' })
    await expect(agentSave({ ...base, purpose: 'x', url: site(), generate: {} }, deps)).rejects.toMatchObject({ code: 'purpose_required' })
    await expect(agentSave({ ...base, agents: 'off', url: site(), generate: {} }, deps)).rejects.toMatchObject({ code: 'agents_off' })
  })

  it('a change, approvals off: new password, the old one in the history, listed as unasked', async () => {
    const [it] = await createItems([{ type: 'login', title: 'Example change', username: 'pat@example.test', password: 'old-fake', urls: [site()] }])
    const out = await agentSave({ ...base, item: it.id, generate: {} }, deps)
    expect(out).toMatchObject({ status: 'saved', created: false, via: 'approvals-off' })
    const now = await getItem(it.id)
    expect(now.password).not.toBe('old-fake')
    expect(now.passwordHistory?.[0]?.password).toBe('old-fake')
    expect(now.username).toBe('pat@example.test')
    expect((await readAgentLog(3))[0]).toMatchObject({ kind: 'changed', itemId: it.id, via: 'approvals-off' })
    expect(fake.unasked).toHaveBeenCalledWith('vaultUse', expect.objectContaining({ what: expect.stringContaining('new password') }))
  })

  it('a change, approvals on: asks, waits, then saves once approved; a no saves nothing; Lock all withdraws', async () => {
    askMe = true
    const [it] = await createItems([{ type: 'login', title: 'Example ask', password: 'old-fake', urls: [site()] }])
    const ask = await agentSave({ ...base, item: it.id, password: 'new-fake' }, deps)
    expect(ask).toMatchObject({ status: 'pending', requestId: 'apr-1' })
    expect((await getItem(it.id)).password).toBe('old-fake')
    const approval = { id: 'apr-1', token: 'tok-apr-1' }
    expect(await agentSave({ ...base, item: it.id, password: 'new-fake', approval }, deps)).toMatchObject({ status: 'pending' })
    answer = 'approved'
    expect(await agentSave({ ...base, item: it.id, password: 'new-fake', approval }, deps)).toMatchObject({ status: 'saved', via: 'approval' })
    expect((await getItem(it.id)).password).toBe('new-fake')
    // Another item's approval does not carry over.
    const [other] = await createItems([{ type: 'login', title: 'Example other', password: 'old-fake', urls: [site()] }])
    await expect(agentSave({ ...base, item: other.id, password: 'x-fake', approval }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    answer = 'pending'
    await agentSave({ ...base, item: other.id, password: 'x-fake' }, deps)
    expect(endAllGrants().asks).toContain('apr-2')
    answer = 'approved'
    await expect(agentSave({ ...base, item: other.id, password: 'x-fake', approval: { id: 'apr-2', token: 'tok-apr-2' } }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    answer = 'pending'
    await agentSave({ ...base, item: other.id, password: 'y-fake' }, deps)
    answer = 'denied'
    await expect(agentSave({ ...base, item: other.id, password: 'y-fake', approval: { id: 'apr-3', token: 'tok-apr-3' } }, deps)).rejects.toMatchObject({ code: 'denied' })
    expect((await getItem(other.id)).password).toBe('old-fake')
  })

  it('two saves of one login at once make one item, the other is refused as exists', async () => {
    const url = site()
    const both = await Promise.allSettled([1, 2].map(() => agentSave({ ...base, url, username: 'pat@example.test', generate: {} }, deps)))
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'exists' } })
  })

  it('an approval covers only the fields it named; a card that ran out is not a no', async () => {
    askMe = true
    const [it] = await createItems([{ type: 'login', title: 'Example fields', username: 'pat@example.test', password: 'old-fake', urls: [site()] }])
    expect(await agentSave({ ...base, item: it.id, password: 'new-fake' }, deps)).toMatchObject({ status: 'pending', requestId: 'apr-1' })
    answer = 'approved'
    const approval = { id: 'apr-1', token: 'tok-apr-1' }
    await expect(agentSave({ ...base, item: it.id, password: 'new-fake', username: 'mallory@example.test', approval }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    expect(await agentSave({ ...base, item: it.id, password: 'new-fake', approval }, deps)).toMatchObject({ status: 'saved' })
    expect(await getItem(it.id)).toMatchObject({ username: 'pat@example.test', password: 'new-fake' })
    answer = 'pending'
    await agentSave({ ...base, item: it.id, password: 'next-fake' }, deps)
    answer = 'expired'
    await expect(agentSave({ ...base, item: it.id, password: 'next-fake', approval: { id: 'apr-2', token: 'tok-apr-2' } }, deps)).rejects.toMatchObject({ code: 'withdrawn' })
    expect((await readAgentLog(2)).some((e) => e.kind === 'denied')).toBe(false)
  })

  it('Never and sensitive items stay the person\'s; a trashed one is not changed', async () => {
    const [never, sens, gone] = await createItems([
      { type: 'login', title: 'Example never', password: 'p-fake', agentAccess: 'never' },
      { type: 'login', title: 'Example sensitive', password: 'p-fake', sensitive: true },
      { type: 'login', title: 'Example gone', password: 'p-fake' },
    ])
    await expect(agentSave({ ...base, item: never.id, generate: {} }, deps)).rejects.toMatchObject({ code: 'agent_never' })
    await expect(agentSave({ ...base, item: sens.id, generate: {} }, deps)).rejects.toMatchObject({ code: 'agent_never' })
    const { trashItem } = await import('../../../src/core/vault/items.js')
    await trashItem(gone.id)
    await expect(agentSave({ ...base, item: gone.id, generate: {} }, deps)).rejects.toMatchObject({ code: 'in_trash' })
  })

  it('the brake: at most SAVE_MAX saves in ten minutes per task', async () => {
    for (let i = 0; i < SAVE_MAX; i++) await agentSave({ ...base, url: site(), generate: {} }, deps)
    await expect(agentSave({ ...base, url: site(), generate: {} }, deps)).rejects.toMatchObject({ code: 'agent_rate' })
  })

  it('a locked vault: vault_locked, nothing saved', async () => {
    closeVault()
    await expect(agentSave({ ...base, url: site(), generate: {} }, deps)).rejects.toMatchObject({ code: 'vault_locked' })
  })
})

describe('walnut pass save', () => {
  it('never takes a password on the command line; reads it from stdin; --generate sends no password', async () => {
    expect(parsePassArgv(['save', '--purpose', 'a new key', '--url', 'https://x.example.test', '--password', 'p'])).toMatchObject({ ok: false, error: expect.stringContaining('--password-stdin') })
    expect(parsePassArgv(['save', '--url', 'https://x.example.test', '--generate'])).toMatchObject({ ok: false })
    const calls: Array<Record<string, unknown>> = []
    const io = {
      call: async (_n: string, args: Record<string, unknown>): Promise<OpResult> => { calls.push(args); return { ok: true, result: { status: 'saved', item: { id: 'i-1', title: 'x' }, created: true, generated: !args.password } } },
      say: () => undefined, out: () => undefined, readStdin: async () => 'fake-secret\n',
    }
    const p1 = parsePassArgv(['save', '--purpose', 'a new key', '--type', 'api_key', '--title', 'X', '--env-name', 'X_KEY', '--password-stdin'])
    expect(p1.ok && await runPass(p1, io)).toBe(0)
    expect(calls[0]).toMatchObject({ type: 'api_key', envName: 'X_KEY', password: 'fake-secret' })
    const p2 = parsePassArgv(['save', '--purpose', 'a new pin', '--url', 'https://x.example.test', '--digits', '--length', '4'])
    expect(p2.ok && await runPass(p2, io)).toBe(0)
    expect(calls[1]).toMatchObject({ url: 'https://x.example.test', generate: { digits: true, length: 4 } })
    expect(calls[1].password).toBeUndefined()
    expect(parsePassArgv(['save', '--purpose', 'a new pin', '--item', 'i-1', '--url', 'https://x.example.test', '--generate'])).toMatchObject({ ok: false })
    expect(parsePassArgv(['save', '--purpose', 'a new key', '--url', 'https://x.example.test', '--password-stdin', '--length', '8'])).toMatchObject({ ok: false })
  })

  it('a change that waits for the person: pending exits 2 and names --approval; the same command with it saves', async () => {
    const said: string[] = []
    const calls: Array<Record<string, unknown>> = []
    const io = {
      call: async (_n: string, args: Record<string, unknown>): Promise<OpResult> => {
        calls.push(args)
        return { ok: true, result: args.approval ? { status: 'saved', item: { id: 'i-1', title: 'x' }, created: false, generated: true } : { status: 'pending', requestId: 'apr-9', waitToken: 'tok:9', item: { id: 'i-1', title: 'x' } } }
      },
      say: (l: string) => { said.push(l) }, out: () => undefined,
    }
    const argv = ['save', '--purpose', 'rotate the example password', '--item', 'i-1', '--generate']
    const first = parsePassArgv(argv)
    expect(first.ok && await runPass(first, io)).toBe(2)
    const hint = /--approval (\S+)\.$/.exec(said.join('\n'))?.[1]
    expect(hint).toBe('apr-9:tok:9')
    const again = parsePassArgv([...argv, '--approval', hint!])
    expect(again.ok && await runPass(again, io)).toBe(0)
    expect(calls[1]).toMatchObject({ item: 'i-1', approval: { id: 'apr-9', token: 'tok:9' }, generate: {} })
  })
})
