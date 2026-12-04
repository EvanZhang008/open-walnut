/**
 * What the phone is told of a session recorded on the leading machine's own host row (leader/switch/own-host-row.ts), a
 * session a switch left or another writer put there: it is on this machine, so its host reads as this machine's (empty, as
 * for any local session), never the row's raw name. Another row keeps its name and its label. The projection reads the own rows
 * from the config, as the routes that project one session do.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-projection-own-row'))
const rows = vi.hoisted(() => () => ['cloud-box', 'devbox', ''].map((host, i) => ({
  claudeSessionId: `0000000${i}-2222-4222-8222-222222222222`, host, process_status: 'idle',
  startedAt: '2026-10-07T10:00:00Z', lastActiveAt: `2026-10-07T11:0${i}:00Z`,
})))
vi.mock('../../src/core/session-tracker.js', () => ({ listSessions: async () => rows(), sessionStoreView: async () => rows(), isListableSession: () => true }))
vi.mock('../../src/core/task-manager.js', () => ({ listTasks: async () => [], taskStoreSnapshot: async () => [], listFolderLabels: async () => new Map() }))

import { buildSessionProjection, projectSession } from '../../src/core/session-projection.js'
import type { SessionRecord } from '../../src/core/types.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { OWN_ROW_ON, asMachine } from '../helpers/own-row-machine.js'

const HOSTS = { 'cloud-box': { hostname: 'cloud-box.invalid', label: 'Cloud box' }, devbox: { hostname: 'dev.invalid', label: 'Dev box' } }
beforeEach(async () => { await updateConfig({ hosts: HOSTS, ...OWN_ROW_ON } as never) })

const hostsOf = (projection: { sessions: Array<{ host: string; host_label?: string }> }) => Object.fromEntries(projection.sessions.map((s) => [s.host || '(local)', s.host_label ?? null]))

describe('the phone\'s session rows', () => {
  it('a session on the own row reads as this machine\'s, with no host name or label; another host keeps both', async () => {
    const projection = await asMachine('machine-b', () => buildSessionProjection())
    expect(hostsOf(projection as never)).toEqual({ '(local)': null, devbox: 'Dev box' })
  })

  it('on the machine whose row it is not, and with the experiment off, the row is a host as before', async () => {
    expect(hostsOf(await asMachine('machine-a', () => buildSessionProjection()) as never)).toEqual({ 'cloud-box': 'Cloud box', devbox: 'Dev box', '(local)': null })
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect(hostsOf(await asMachine('machine-b', () => buildSessionProjection()) as never)).toEqual({ 'cloud-box': 'Cloud box', devbox: 'Dev box', '(local)': null })
  })

  it('one session projected by itself reads the own row the same way', () => {
    const row = { claudeSessionId: 's1', host: 'cloud-box', process_status: 'idle', startedAt: '2026-10-07T10:00:00Z' } as unknown as SessionRecord
    const labels = new Map([['cloud-box', 'Cloud box']])
    expect(projectSession(row, undefined, undefined, labels, new Set(['cloud-box']))).toMatchObject({ host: '' })
    expect(projectSession(row, undefined, undefined, labels, new Set(['cloud-box']))).not.toHaveProperty('host_label')
    expect(projectSession(row, undefined, undefined, labels)).toMatchObject({ host: 'cloud-box', host_label: 'Cloud box' })
  })
})
