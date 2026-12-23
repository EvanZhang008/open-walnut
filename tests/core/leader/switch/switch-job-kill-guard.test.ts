/**
 * A switch job started from an agent's session (src/commands/leader.ts): it stops the servers its homes name, which no session
 * started, so it runs with the plain process.kill and without the guard's env, as a Walnut server does (web.ts). The command itself
 * keeps the guard.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLeaderSwitchCommand } from '../../../../src/commands/leader.js'

const plain = process.kill
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-job-guard-'))
const env = { ...process.env }
const guarded = () => {
  const kill = Object.assign(() => { throw Object.assign(new Error('kill EPERM: Walnut refused this kill'), { code: 'EPERM' }) }, { walnutGuard: plain })
  process.kill = kill as unknown as typeof process.kill
  process.env.BUN_OPTIONS = '--preload=/x/open-walnut/kill-guard/node.cjs'
  process.env.OPEN_WALNUT_HOME = home
  vi.spyOn(console, 'error').mockImplementation(() => {})
  return kill
}
afterEach(() => {
  process.kill = plain
  for (const k of ['BUN_OPTIONS', 'OPEN_WALNUT_HOME']) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]
  process.exitCode = 0
  vi.restoreAllMocks()
})

describe('a switch job and an agent\'s kill guard', () => {
  // Neither has a switch to run: the job ends with its refusal, after the guard is gone.
  it.each([['source', { resume: true }], ['target', {}]])('the %s job runs without it', async (job, more) => {
    guarded()
    await runLeaderSwitchCommand({ home, job, ...more })
    expect(process.kill).toBe(plain)
    expect(process.env.BUN_OPTIONS).toBeUndefined()
  })
  it('the command an agent types keeps it', async () => {
    const kill = guarded()
    await runLeaderSwitchCommand({ home, status: true })
    expect(process.kill).toBe(kill)
  })
})
