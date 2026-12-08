/**
 * The vault's helper runner (src/core/vault/child-run.ts runVaultHelper) never runs the keychain program in a leader-switch
 * rehearsal's B (WALNUT_REHEARSAL_OFFLINE=1; src/utils/rehearsal-offline.ts): Mac run c7a0ba's sandbox denied B /usr/bin/security.
 * Every other user, and every other helper, runs as before.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { runVaultHelper, setVaultRunnerForTest } from '../../../src/core/vault/child-run.js'

const saved = process.env.WALNUT_REHEARSAL_OFFLINE
afterEach(() => {
  setVaultRunnerForTest(null)
  if (saved === undefined) delete process.env.WALNUT_REHEARSAL_OFFLINE
  else process.env.WALNUT_REHEARSAL_OFFLINE = saved
})

describe('the vault runner in a rehearsal\'s B', () => {
  it('red: with the flag, `security` (by name or path) is a failed run and is never started; another helper still runs', async () => {
    const ran: string[] = []
    setVaultRunnerForTest(async (cmd) => { ran.push(cmd); return { code: 0, stdout: '', stderr: '', timedOut: false } })
    process.env.WALNUT_REHEARSAL_OFFLINE = '1'
    for (const cmd of ['security', '/usr/bin/security']) {
      const r = await runVaultHelper(cmd, ['find-generic-password', '-s', 'x'], { timeoutMs: 1000 })
      expect(r.code).toBeNull()
      expect(r.error).toMatch(/rehearsal asks no keychain/)
    }
    await runVaultHelper('bw', ['status'], { timeoutMs: 1000 })
    expect(ran).toEqual(['bw'])
  })
  it('without the flag (every real user) the keychain program runs', async () => {
    const ran: string[] = []
    setVaultRunnerForTest(async (cmd) => { ran.push(cmd); return { code: 0, stdout: '', stderr: '', timedOut: false } })
    delete process.env.WALNUT_REHEARSAL_OFFLINE
    expect((await runVaultHelper('security', ['find-generic-password'], { timeoutMs: 1000 })).code).toBe(0)
    expect(ran).toEqual(['security'])
  })
})
