/**
 * An agent asks the person to turn on "Sign in with Bitwarden while locked" with one tap
 * (core/vault/bitwarden-switch-ask.ts): the person's approval turns it on, only on, and only that;
 * it always asks; a denial, Lock all or a locked vault turn nothing on. A real vault in a temp dir;
 * the approvals faked. Fake data only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { derivePasswordKey, randomBytes, toB64 } from '../../../src/core/vault/crypto.js'
import { closeVault, isOpen, resetVaultForTest, setupVault, unlockVault } from '../../../src/core/vault/store.js'
import { readPolicy, resetPolicyForTest, writePolicy } from '../../../src/core/vault/policy.js'
import { endAllGrants, resetAgentStateForTest } from '../../../src/core/vault/agent.js'
import { readAgentHolds, settleAgentHolds } from '../../../src/core/vault/sources/bitwarden/agent-holds.js'
import { readAgentLog } from '../../../src/core/vault/agent-log.js'
import { askBitwardenWhileLocked, endAllBitwardenSwitchAsks, resetBitwardenSwitchAsksForTest } from '../../../src/core/vault/bitwarden-switch-ask.js'

let dir = ''
let pwKey = ''
let answer: 'pending' | 'approved' | 'denied' | 'expired' | 'canceled' = 'pending'
let used = false
let made = 0
const deps = {
  createApproval: async () => { made++; const id = `apr-${made}`; return { id, waitToken: `tok-${id}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } },
  waitApproval: async (id: string, token: string) => {
    if (token !== `tok-${id}`) throw new Error('wrong token')
    if (used) throw Object.assign(new Error('used'), { code: 'approval_used' })
    return { status: answer, used: false, answeredBy: 'Alice phone' }
  },
  approvalState: async () => ({ status: answer, used }),
}
const requester = { host: 'box-one', taskId: 't-bw-ask', taskTitle: 'Water the beds' }
const approval = (n: number) => ({ id: `apr-${n}`, token: `tok-apr-${n}` })

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-bw-switch-ask-'))
  resetVaultForTest(dir)
  const kdf = { name: 'PBKDF2-SHA256' as const, iterations: 600_000, salt: toB64(randomBytes(16)) }
  pwKey = toB64(await derivePasswordKey('a fake switch master', kdf))
  await setupVault({ passwordKey: pwKey, kdf, agentsWhileAway: false })
}, 60_000)

afterAll(() => { resetVaultForTest(null); fs.rmSync(dir, { recursive: true, force: true }) })

beforeEach(async () => {
  if (!isOpen()) await unlockVault({ passwordKey: pwKey })
  resetAgentStateForTest()
  resetPolicyForTest()
  resetBitwardenSwitchAsksForTest()
  await writePolicy({ agents: 'ask', bitwardenWhileLocked: false })
  answer = 'pending'
  used = false
  made = 0
})

describe('password_bitwarden_ask', () => {
  it('asks once; the person\'s approval turns the switch on (the locked fill\'s copy too), logged', async () => {
    expect(await askBitwardenWhileLocked({ requester }, deps)).toMatchObject({ status: 'pending', requestId: 'apr-1' })
    await expect(askBitwardenWhileLocked({ requester }, deps)).rejects.toMatchObject({ code: 'too_many_asks' })
    expect(await askBitwardenWhileLocked({ requester, approval: approval(1) }, deps)).toMatchObject({ status: 'pending' })
    expect((await readPolicy()).bitwardenWhileLocked).toBe(false)
    answer = 'approved'
    expect(await askBitwardenWhileLocked({ requester, approval: approval(1) }, deps)).toEqual({ status: 'on' })
    expect(await readPolicy()).toMatchObject({ bitwardenWhileLocked: true, agents: 'ask' })
    await settleAgentHolds()
    closeVault()
    expect(await readAgentHolds()).toMatchObject({ ok: true, bitwarden: true })
    await unlockVault({ passwordKey: pwKey })
    expect((await readAgentLog(3))[0]).toMatchObject({ kind: 'switched', approvalId: 'apr-1', approvedBy: 'Alice phone' })
    // Already on: nothing asked.
    expect(await askBitwardenWhileLocked({ requester }, deps)).toEqual({ status: 'on' })
    expect(made).toBe(1)
  })

  it('a denial, another task\'s approval or Lock all turn nothing on', async () => {
    await askBitwardenWhileLocked({ requester }, deps)
    await expect(askBitwardenWhileLocked({ requester: { ...requester, taskId: 'other' }, approval: approval(1) }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    answer = 'denied'
    await expect(askBitwardenWhileLocked({ requester, approval: approval(1) }, deps)).rejects.toMatchObject({ code: 'denied' })
    const next = { ...requester, taskId: 't-next' }
    await askBitwardenWhileLocked({ requester: next }, deps)
    expect(endAllGrants().asks).toContain('apr-2')
    answer = 'approved'
    await expect(askBitwardenWhileLocked({ requester: next, approval: approval(2) }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    expect((await readPolicy()).bitwardenWhileLocked).toBe(false)
  })

  it('a no pauses that task\'s asks; the person moving the switch by hand withdraws an approved ask', async () => {
    await askBitwardenWhileLocked({ requester }, deps)
    answer = 'denied'
    await expect(askBitwardenWhileLocked({ requester, approval: approval(1) }, deps)).rejects.toMatchObject({ code: 'denied' })
    await expect(askBitwardenWhileLocked({ requester }, deps)).rejects.toMatchObject({ code: 'denied' })
    expect(made).toBe(1)
    const other = { ...requester, taskId: 't-other' }
    await askBitwardenWhileLocked({ requester: other }, deps)
    answer = 'approved'
    // As the policy route does when the person sets it themselves.
    expect(endAllBitwardenSwitchAsks()).toEqual(['apr-2'])
    await expect(askBitwardenWhileLocked({ requester: other, approval: approval(2) }, deps)).rejects.toMatchObject({ code: 'bad_request' })
    expect((await readPolicy()).bitwardenWhileLocked).toBe(false)
  })

  it('a card that ran out or was withdrawn is not a no, and a new ask may follow', async () => {
    await askBitwardenWhileLocked({ requester }, deps)
    answer = 'expired'
    // Without its token (lost in a compaction): the old ask gives way.
    expect(await askBitwardenWhileLocked({ requester }, deps)).toMatchObject({ status: 'pending', requestId: 'apr-2' })
    answer = 'canceled'
    await expect(askBitwardenWhileLocked({ requester, approval: approval(2) }, deps)).rejects.toMatchObject({ code: 'withdrawn' })
    answer = 'pending'
    expect(await askBitwardenWhileLocked({ requester }, deps)).toMatchObject({ status: 'pending', requestId: 'apr-3' })
  })

  it('a yes used by a turn-on that failed: that ask is over, a new one may follow', async () => {
    await askBitwardenWhileLocked({ requester }, deps)
    used = true
    await expect(askBitwardenWhileLocked({ requester, approval: approval(1) }, deps)).rejects.toMatchObject({ code: 'approval_used' })
    used = false
    expect(await askBitwardenWhileLocked({ requester }, deps)).toMatchObject({ status: 'pending', requestId: 'apr-2' })
  })

  it('agent access Off: refused, nothing asked', async () => {
    await writePolicy({ agents: 'off' })
    await expect(askBitwardenWhileLocked({ requester }, deps)).rejects.toMatchObject({ code: 'agents_off' })
    expect(made).toBe(0)
  })

  it('a locked vault: vault_locked, and the approval still turns it on after the next unlock', async () => {
    await askBitwardenWhileLocked({ requester }, deps)
    answer = 'approved'
    closeVault()
    await expect(askBitwardenWhileLocked({ requester, approval: approval(1) }, deps)).rejects.toMatchObject({ code: 'vault_locked' })
    await unlockVault({ passwordKey: pwKey })
    expect(await askBitwardenWhileLocked({ requester, approval: approval(1) }, deps)).toEqual({ status: 'on' })
  })
})
