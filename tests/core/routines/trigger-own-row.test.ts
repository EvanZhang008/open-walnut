/**
 * A check on the leading machine's own host row (leader/switch/own-host-row.ts) belongs to this machine's own daemon:
 * the daemon lookup for the row answers with it (the pool holds it as `__local__` only), and a check call that
 * daemon relays is vouched for as the row's. Another machine's row, and the row with the experiment off, stay as they were.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
const state = vi.hoisted(() => ({ job: null as Record<string, unknown> | null }))
vi.mock('../../../src/core/routines/routines-core.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/routines/routines-core.js')>()),
  getRoutine: async () => ({ job: state.job }),
}))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/task-manager.js')>()),
  getTask: async (id: string) => ({ id, title: 'Watcher task' }),
}))

import { updateConfig } from '../../../src/core/config-manager.js'
import { findTriggerDaemon } from '../../../src/core/routines/trigger-daemon.js'
import { setPooledConnectionForTest } from '../../../src/providers/daemon-connection.js'
import { vouchedCheckCaller, _resetTriggerCallersForTesting } from '../../../src/core/hosts/trigger-caller.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

const HOSTS = { 'cloud-box': { hostname: 'cloud-box.invalid' }, devbox: { hostname: 'dev.invalid' } }
const conn = { connected: true, host: '__local__' } as never

beforeEach(async () => {
  await updateConfig({ hosts: HOSTS, ...OWN_ROW_ON } as never)
  setPooledConnectionForTest('__local__', conn)
  _resetTriggerCallersForTesting()
  state.job = { id: 'trig-1', enabled: true, name: 'Own row watch', checkActsFor: 'task-1', check: { run: './w.sh', host: 'cloud-box' } }
})
afterEach(() => { setPooledConnectionForTest('__local__', null) })

describe('the daemon of a check on the own row', () => {
  it('is this machine\'s own daemon, and the row on the other machine or with the experiment off finds none', async () => {
    expect(await asMachine('machine-b', () => findTriggerDaemon('cloud-box'))).toBe(conn)
    expect(await asMachine('machine-b', () => findTriggerDaemon('devbox'))).toBeNull()
    expect(await asMachine('machine-a', () => findTriggerDaemon('cloud-box'))).toBeNull()
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect(await asMachine('machine-b', () => findTriggerDaemon('cloud-box'))).toBeNull()
  })
})

describe('a check call relayed for a trigger whose check is on the own row', () => {
  const vouch = () => vouchedCheckCaller({ kind: 'armed', id: 'trig-1' }, '__local__')

  it('is vouched for when this machine\'s own daemon relays it, as a caller on this machine', async () => {
    const who = await asMachine('machine-b', vouch)
    expect(who).toMatchObject({ kind: 'armed', id: 'trig-1', taskId: 'task-1' })
  })

  it('is refused on the machine whose row it is not, and with the experiment off', async () => {
    expect(await asMachine('machine-a', vouch)).toBeNull()
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect(await asMachine('machine-b', vouch)).toBeNull()
  })
})
