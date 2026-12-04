/**
 * What a switch moves, keeps on its host and leaves to confirm (core/leader/switch/switch-plan.ts): each plugin by
 * where it really runs and where Automatic would put it once the target leads (placePlugin's own rule, the target as
 * the leader and this machine as the one that led before), the sessions that stay, and the result's records.
 */
import { describe, expect, it } from 'vitest'
import { placePlugin } from '../../../../src/core/plugins/plugin-placement.js'
import { agentsOf, copyBackOf, pluginAfter, pluginBefore, sessionsOfSwitch, sessionsStaying, type PluginNow } from '../../../../src/core/leader/switch/switch-plan.js'

const p = (o: Partial<PluginNow> = {}): PluginNow => ({ id: 'mail', name: 'Mail', requires: [], runsOn: '__local__', placedOn: null, automatic: false, placeable: true, ...o })
const AUTO = { on: true, target: { host: 'cloud-box', tags: ['linux'] }, here: { tags: ['macos', 'ios'] } }

describe('pluginBefore', () => {
  it('one the leader runs moves with it', () => {
    expect(pluginBefore(p(), AUTO, placePlugin)).toEqual({ id: 'mail', name: 'Mail', group: 'moves', host: null })
  })

  it('one a host runs stays there; one placed on a host that does not run it yet is to confirm', () => {
    expect(pluginBefore(p({ runsOn: 'home-pc', placedOn: 'home-pc' }), AUTO, placePlugin)).toMatchObject({ group: 'stays', host: 'home-pc' })
    expect(pluginBefore(p({ placedOn: 'home-pc' }), AUTO, placePlugin)).toMatchObject({ group: 'confirm', host: 'home-pc' })
    expect(pluginBefore(p({ placedOn: 'home-pc', automatic: true }), AUTO, placePlugin)).toMatchObject({ group: 'confirm', host: 'home-pc', automatic: true })
  })

  it('one placed on the target and not run there yet moves: once the target leads, the leader runs it', () => {
    expect(pluginBefore(p({ placedOn: 'cloud-box' }), AUTO, placePlugin)).toEqual({ id: 'mail', name: 'Mail', group: 'moves', host: null })
    // Automatic is not asked again for a plugin a pick already placed.
    expect(pluginBefore(p({ placedOn: 'cloud-box', requires: ['macos'] }), AUTO, placePlugin).group).toBe('moves')
  })

  it('one that needs what only this machine has: Automatic would place it here once the target leads', () => {
    const notes = p({ id: 'notes', name: 'Notes', requires: ['macos'] })
    expect(pluginBefore(notes, AUTO, placePlugin)).toEqual({ id: 'notes', name: 'Notes', group: 'confirm', host: null, automatic: true })
    // The target has it too: it stays with the leader.
    expect(pluginBefore(notes, { ...AUTO, target: { host: 'cloud-box', tags: ['macos'] } }, placePlugin).group).toBe('moves')
    // The experiment off, or a plugin that cannot run on the machine that led before: it moves.
    expect(pluginBefore(notes, { ...AUTO, on: false }, placePlugin).group).toBe('moves')
    expect(pluginBefore({ ...notes, placeable: false }, AUTO, placePlugin).group).toBe('moves')
  })
})

describe('a plugin that is on but not running here', () => {
  it('is Needs attention with why, before and after a switch, wherever it is placed', () => {
    const down = p({ down: 'it needs the Mail plugin, which is not running here', placedOn: 'home-pc' })
    expect(pluginBefore(down, AUTO, placePlugin)).toEqual({ id: 'mail', name: 'Mail', group: 'attention', host: null, why: 'it needs the Mail plugin, which is not running here' })
    expect(pluginAfter(down, 'cloud-box')).toEqual({ id: 'mail', name: 'Mail', group: 'attention', host: null, why: 'it needs the Mail plugin, which is not running here' })
  })
})

describe('pluginAfter on this machine\'s own host row', () => {
  it('a plugin placed on the row that is this machine runs here: moved, nothing to confirm', () => {
    expect(pluginAfter(p({ placedOn: 'cloud-box' }), 'cloud-box')).toEqual({ id: 'mail', name: 'Mail', group: 'moves', host: null })
    expect(pluginAfter(p({ placedOn: 'cloud-box', runsOn: 'cloud-box' }), 'cloud-box').group).toBe('moves')
    expect(pluginAfter(p({ placedOn: 'home-pc' }), 'cloud-box')).toMatchObject({ group: 'confirm', host: 'home-pc' })
  })
})

describe('pluginAfter', () => {
  it('runs here now, stays on its host, or is to confirm while its host has not taken it', () => {
    expect(pluginAfter(p()).group).toBe('moves')
    expect(pluginAfter(p({ runsOn: 'home-pc', placedOn: 'home-pc' }))).toMatchObject({ group: 'stays', host: 'home-pc' })
    expect(pluginAfter(p({ placedOn: 'home-mac', automatic: true }))).toMatchObject({ group: 'confirm', host: 'home-mac', automatic: true })
  })
})

describe('sessions', () => {
  const rows = [
    { inHome: true, process_status: 'running' },
    { inHome: false, process_status: 'idle' },
    { inHome: false, process_status: 'stopped' },
    { inHome: false, process_status: 'idle', archived: true },
    { inHome: false, process_status: 'running', execHost: 'home-pc' },
    { inHome: false, process_status: 'idle', execHost: 'cloud-box' },
    { inHome: false, process_status: 'idle', execHost: 'home-pc' },
    { inHome: true, process_status: 'stopped', title: 'Main', leaderSwitch: { switchId: 's1', plan: 'move' as const } },
    { inHome: true, process_status: 'stopped', title: 'Scratch', leaderSwitch: { switchId: 's1', plan: 'end' as const, why: 'its folder is outside the data folder' } },
    { inHome: true, process_status: 'stopped', leaderSwitch: { switchId: 's0', plan: 'end' as const } },
  ]
  it('the live ones that stay: the hosts that run them, and this machine\'s own outside the data folder', () => {
    expect(sessionsStaying(rows)).toEqual({ hosts: ['cloud-box', 'home-pc'], here: 1 })
  })
  it('the ones a switch moved and ended, by their stamps', () => {
    expect(sessionsOfSwitch(rows, 's1')).toEqual({ moved: 1, ended: [{ title: 'Scratch', why: 'its folder is outside the data folder' }] })
    expect(sessionsOfSwitch(rows, 's0')).toEqual({ moved: 0, ended: [{ title: 'A session', why: 'it could not move' }] })
  })
})

describe('the result\'s records', () => {
  it('the leads and VPs of this switch: moved, still moving, stayed with why; another switch\'s record says nothing', () => {
    const r = { switchId: 's1', nodes: [{ title: 'A', state: 'moved' }, { title: 'B', state: 'waiting' }, { title: 'C', state: 'stayed', why: 'its folder is there only' }] }
    expect(agentsOf(r, 's1')).toEqual({ moved: 1, of: 3, waiting: 1, stayed: [{ title: 'C', why: 'its folder is there only' }] })
    expect(agentsOf(r, 's2')).toBeNull()
    expect(agentsOf(null, 's1')).toBeNull()
  })
  it('the copy back: none landed yet, one under way, landed since this machine led; an older batch is no copy back; none kept', () => {
    const led = '2026-12-04T10:00:00.000Z'
    expect(copyBackOf({ host: 'home-mac', unreachable: true }, led)).toEqual({ host: 'home-mac', state: 'waits', unreachable: true })
    expect(copyBackOf({ host: 'home-mac', underWay: { since: 1 } }, led)).toMatchObject({ state: 'sending' })
    expect(copyBackOf({ host: 'home-mac', held: { takenAt: '2026-12-04T10:00:30.000Z' } }, led)).toMatchObject({ state: 'landed' })
    expect(copyBackOf({ host: 'home-mac', held: { takenAt: '2026-12-04T09:59:00.000Z' } }, led)).toMatchObject({ state: 'waits' })
    expect(copyBackOf({ host: 'home-mac', held: { takenAt: '2026-12-04T09:59:00.000Z' }, underWay: { since: 1 } }, led)).toMatchObject({ state: 'sending' })
    expect(copyBackOf({ host: 'home-mac', held: {} }, led)).toMatchObject({ state: 'waits' })
    expect(copyBackOf(null, led)).toBeNull()
  })
})
