/**
 * `walnut leader switch` with its home named twice (src/commands/leader.ts): --home and OPEN_WALNUT_HOME must name one
 * home, or the command refuses before it reads anything (the standby page's command names both, standby-switch.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { runLeaderSwitchCommand } from '../../../../src/commands/leader.js'

const envHome = process.env.OPEN_WALNUT_HOME
afterEach(() => {
  if (envHome === undefined) delete process.env.OPEN_WALNUT_HOME
  else process.env.OPEN_WALNUT_HOME = envHome
  process.exitCode = 0
  vi.restoreAllMocks()
})

describe('the switch command with its home named twice', () => {
  it('two homes: refused, naming both, exit 1', async () => {
    const said: string[] = []
    vi.spyOn(console, 'error').mockImplementation((l: string) => { said.push(l) })
    process.env.OPEN_WALNUT_HOME = path.join(os.tmpdir(), 'home-b')
    for (const flag of ['resume', 'cancel', 'status']) {
      said.length = 0
      process.exitCode = 0
      await runLeaderSwitchCommand({ home: path.join(os.tmpdir(), 'home-a'), [flag]: true })
      expect(process.exitCode).toBe(1)
      expect(said.join('\n')).toMatch(/--home .*home-a and OPEN_WALNUT_HOME .*home-b name two homes: give one/)
    }
  })

  it('the same home, written two ways, is one home: not refused for it', async () => {
    const said: string[] = []
    vi.spyOn(console, 'error').mockImplementation((l: string) => { said.push(l) })
    const home = path.join(os.tmpdir(), `switch-home-${process.pid}`)
    process.env.OPEN_WALNUT_HOME = `${home}/`
    await runLeaderSwitchCommand({ home: path.join(home, '.', ''), resume: true })
    expect(said.join('\n')).not.toMatch(/name two homes/)
  })
})
