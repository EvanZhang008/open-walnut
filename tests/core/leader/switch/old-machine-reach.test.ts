/**
 * The preflight's word on the old machine's reach (old-machine-reach.ts): a door row with no door its
 * host service will dial is a host nothing reaches, said before the handover; a network id, a row of the
 * person's own, or a door the service dials says nothing. The begin route's answer is tested in
 * handover-route.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { oldMachineReachLine } from '../../../../src/core/leader/switch/old-machine-reach.js'
import { sourceStatusOf } from '../../../../src/core/leader/switch/switch-command.js'
import type { SwitchState } from '../../../../src/core/leader/switch/flow.js'

const base = { hostKey: 'old-box', to: 'new-box', netId: null, row: undefined, dialsDoor: false, doors: false }

describe('oldMachineReachLine', () => {
  it('a door row and no door to dial: the old machine becomes a host Walnut cannot reach, with why', () => {
    expect(oldMachineReachLine(base)).toMatch(/^the old machine becomes a host Walnut cannot reach: new-box would reach old-box only through its door .*names no doors for new-box\. /)
    // What to do, since nothing connects it later (old-machine-door.test.ts proves that).
    expect(oldMachineReachLine(base)).toMatch(/It does not connect later by itself, .*: open the door before the switch, or afterwards replace old-box's door row on Remote Hosts with one new-box can dial/)
    expect(oldMachineReachLine({ ...base, doors: true })).toMatch(/cannot reach: .*new-box keeps its door closed while no host runs sessions/)
    // A door row an earlier switch wrote, by its transport or only by the door's hostname.
    expect(oldMachineReachLine({ ...base, row: { transport: 'door' } })).toMatch(/cannot reach/)
    expect(oldMachineReachLine({ ...base, row: { hostname: 'old-box.walnut-door.invalid' } })).toMatch(/cannot reach/)
  })

  it('says nothing when it stays reachable: its service dials an open door, it is on the host network, or the row is the person\'s own', () => {
    expect(oldMachineReachLine({ ...base, dialsDoor: true, doors: true })).toBeNull()
    expect(oldMachineReachLine({ ...base, netId: 'net-123' })).toBeNull()
    expect(oldMachineReachLine({ ...base, row: { hostname: 'old.example', user: 'me' } })).toBeNull()
    expect(oldMachineReachLine({ ...base, row: { transport: 'net', hostname: 'old-box.net' } })).toBeNull()
  })

  it('--status keeps it for the switch\'s life (the source part, read on the old leader\'s machine)', () => {
    const line = oldMachineReachLine(base)!
    const st = { id: 'sw-1', from: 'old-box', to: 'new-box', step: 'stop-source', log: [{ step: 'stop-source', at: 'x', note: 'later' }] } as unknown as SwitchState
    expect(sourceStatusOf(st)).not.toHaveProperty('oldMachine')
    expect(sourceStatusOf({ ...st, oldMachineReach: line })).toMatchObject({ step: 'stop-source', oldMachine: line })
  })
})
