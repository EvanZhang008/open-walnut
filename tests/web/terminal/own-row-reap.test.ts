/**
 * A session recorded on the leading machine's own host row (hosts/own-host-row.ts) has its terminal on this machine:
 * the reap on task completion (session-tracker.ts conditionalReap), its terminal keys, its slots and its stop are
 * run here, never over ssh to the row. Another machine's row, and the row with the experiment off, keep their ssh.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({ reached: [] as Array<string | undefined>, config: {} as Record<string, unknown> }))

vi.mock('../../../src/web/terminal/host-shell.js', () => ({
  hostLinkRunsScripts: async () => false,
  runOnTerminalHost: async (host: string | undefined) => {
    state.reached.push(host)
    return { code: 0, stdout: 'OWNER:\n', stderr: '' }
  },
}))
vi.mock('../../../src/core/session-tracker.js', () => ({ listSessions: async () => [], sessionStoreView: async () => [] }))
vi.mock('../../../src/core/config-manager.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/config-manager.js')>()), getConfig: async () => state.config }))
vi.mock('../../../src/web/terminal/terminal-manager.js', () => ({ terminalManager: { isViewing: () => false, liveSlots: () => [], end: () => {} } }))

import { conditionalReap, sessionTerminalKeys, listSessionDtachSlots, stopDtachSession, hasForegroundProcess } from '../../../src/web/terminal/dtach-lifecycle.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

const record = (host: string) => ({ claudeSessionId: 'sess-own-row', host })
const HOSTS = { 'cloud-box': { hostname: 'cloud-box.invalid' }, devbox: { hostname: 'dev.invalid' } }

beforeEach(() => { state.reached = []; state.config = { hosts: HOSTS, ...OWN_ROW_ON } })

describe('the terminal of a session on the own row is reaped, listed and stopped here', () => {
  const calls: Array<[string, (host: string) => Promise<unknown>]> = [
    ['conditionalReap', (h) => conditionalReap(record(h))],
    ['sessionTerminalKeys', (h) => sessionTerminalKeys(record(h))],
    ['listSessionDtachSlots', (h) => listSessionDtachSlots(record(h)).catch(() => [])],
    ['stopDtachSession', (h) => stopDtachSession(record(h))],
    ['hasForegroundProcess', (h) => hasForegroundProcess(record(h))],
  ]
  for (const [name, run] of calls) {
    it(`${name}: no ssh to the row on this machine; the row on the other machine, another row and the experiment off keep theirs`, async () => {
      await asMachine('machine-b', () => run('cloud-box'))
      expect(state.reached.length, 'it reached the machine').toBeGreaterThan(0)
      expect(state.reached.every((h) => h === undefined), `reached ${JSON.stringify(state.reached)}`).toBe(true)
      state.reached = []
      await asMachine('machine-b', () => run('devbox'))
      expect(state.reached.length > 0 && state.reached.every((h) => h === 'devbox')).toBe(true)
      state.reached = []
      await asMachine('machine-a', () => run('cloud-box'))
      expect(state.reached.length > 0 && state.reached.every((h) => h === 'cloud-box')).toBe(true)
      state.reached = []
      state.config = { hosts: HOSTS, ...OWN_ROW_ON, experimental: { switchable_leader: false } }
      await asMachine('machine-b', () => run('cloud-box'))
      expect(state.reached.length > 0 && state.reached.every((h) => h === 'cloud-box')).toBe(true)
    })
  }
})
