/**
 * The rows of the new leader's config that name the old machine of a switch (old-machine-rows.ts), read alike by the
 * preflight (old-machine-service.ts), the host service the handover leaves there (its label and the row its record
 * goes under) and the new leader's manager. One machine may have several rows (an SSH row and the host network's, a
 * found twin); the manager acts through the one its daemon goes by, and any of them turned off refuses the switch.
 * Review of 2026-12-01: the preflight read one row while the manager acted through another.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-rows'))
const net = vi.hoisted(() => ({ state: { enabled: false, macId: null as string | null } }))
vi.mock('../../../../src/core/net/net-mac.js', () => ({ netState: () => net.state }))
const MID = 'ab'.repeat(16)
vi.mock('../../../../src/core/machine-id.js', async (orig) => ({ ...(await orig<object>()), readMachineId: async () => MID }))

import { CONFIG_FILE } from '../../../../src/constants.js'
import { oldMachineKeeperNow, oldMachineRowsOf } from '../../../../src/core/leader/switch/old-machine-rows.js'
import { beforeHandoverRefusal, setHandoverHostSteps, type HandoverHostSteps, type HostStepsContext } from '../../../../src/core/leader/switch/handover-host-steps.js'
import { updateHostProfile } from '../../../../src/core/hosts/host-profile.js'
import { linkIdentityOf } from '../../../../src/core/hosts/same-daemon-record.js'

const machine = (id: string, home: string) => ({ id, home, standbyDir: `${home}-standby`, port: 1, doors: ['wss://x.example/host-door'], hostKey: id })
const ctx = (): HostStepsContext => ({
  home: '/a/home', walnutId: 'w1', machineId: 'machine-a', self: machine('machine-a', '/a/home'), target: machine('machine-b', '/b/home'), commitWindowMs: 300_000, log: () => {},
})
const ok = async () => ({ ok: true as const })
const steps: HandoverHostSteps = {
  prepareOldMachineAsHost: ok, pushNewLeaderDoors: ok, configureOldMachineHostService: ok, retellNetMembers: ok, dropOwnDaemonDuties: ok, undoHandoverHostSteps: ok,
  announceSwitchStop: async () => null, oldMachineDaemonRefusal: async () => null,
}
/** A host-network row of this machine, which its hello named by this machine's id (its profile). */
const NET_ROW = { hostname: 'a-net.walnut-net.invalid', transport: 'net', endpoint: 'net-a' }

/** Its config, the host network on (a network row can carry the machine then, daemon-twins.ts usable). */
function writeConfig(hosts: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, YAML.stringify({ hosts, net: { enabled: true } }))
}
async function namedByItsHello(alias: string, row: Record<string, unknown>): Promise<void> {
  const link = await linkIdentityOf(alias, row as never)
  await updateHostProfile(alias, (p) => { p.machine = { id: MID, link: link!, at: new Date().toISOString() } })
}

afterEach(() => setHandoverHostSteps(null))

describe('the rows that name the old machine', () => {
  it('the row machine-facts keeps for it, and every row whose hello gave its id; the keeper is the one its daemon goes by', () => {
    const hosts = { 'machine-a': { hostname: 'a.example' }, 'a-net': NET_ROW, other: { hostname: 'c.example' } }
    expect(oldMachineRowsOf(hosts, 'machine-a', { byMachineId: ['a-net', 'gone'] })).toEqual({ keys: ['a-net', 'machine-a'], keeper: 'a-net', candidates: ['a-net', 'machine-a'] })
    // A row turned off cannot carry the machine: the other goes first (daemon-twins.ts preferredAlias).
    expect(oldMachineRowsOf({ ...hosts, 'a-net': { ...NET_ROW, enabled: false } }, 'machine-a', { byMachineId: ['a-net'] })?.keeper).toBe('machine-a')
    // Only the keeper and a row that could become it are acted through: not one turned off, nor a network row while the network is off.
    expect(oldMachineRowsOf({ ...hosts, 'a-net': { ...NET_ROW, enabled: false } }, 'machine-a', { byMachineId: ['a-net'] })?.candidates).toEqual(['machine-a'])
    expect(oldMachineRowsOf(hosts, 'machine-a', { byMachineId: ['a-net'], net: { enabled: false } })?.candidates).toEqual(['machine-a'])
    expect(oldMachineRowsOf(hosts, 'machine-a')).toEqual({ keys: ['machine-a'], keeper: 'machine-a', candidates: ['machine-a'] })
    expect(oldMachineRowsOf({ other: {} }, 'machine-a')).toBeNull()
  })

  it('the preflight refuses when any of them turns its Walnut off, naming that row by its label', async () => {
    setHandoverHostSteps(steps)
    // The keeper on, another row of the same machine off.
    const offTwin = { ...NET_ROW, label: 'Laptop A (network)', server: { enabled: false } }
    writeConfig({ 'machine-a': { hostname: 'a.example', label: 'Laptop A' }, 'a-net': offTwin })
    await namedByItsHello('a-net', offTwin)
    const r = await beforeHandoverRefusal(ctx())
    expect(r?.code).toBe('old_machine_service_off')
    expect(r?.why).toContain('Run Walnut on Laptop A (network) is off')
    expect(r?.why).toContain('turn on Run Walnut on Laptop A (network) in Settings > Remote Hosts')
    // The keeper off, the other on.
    writeConfig({ 'machine-a': { hostname: 'a.example', label: 'Laptop A', server: { enabled: false } }, 'a-net': { ...offTwin, server: { enabled: true } } })
    expect((await beforeHandoverRefusal(ctx()))?.why).toContain('Run Walnut on Laptop A is off')
    // Both on: no refusal.
    writeConfig({ 'machine-a': { hostname: 'a.example', label: 'Laptop A' }, 'a-net': { ...offTwin, server: { enabled: true } } })
    expect(await beforeHandoverRefusal(ctx())).toBeNull()
  })

  it('a row of it the person turned off as a host is never one the new leader acts through: it does not refuse; the keeper alone still does', async () => {
    setHandoverHostSteps(steps)
    // An older row kept off on purpose (the machine moved to another way in), its server switch off as well.
    const old = { hostname: 'a-old.walnut-net.invalid', transport: 'net', endpoint: 'net-a-old', label: 'Old A', enabled: false, server: { enabled: false } }
    writeConfig({ 'machine-a': { hostname: 'a.example', label: 'Laptop A' }, 'a-old': old })
    await namedByItsHello('a-old', old)
    expect(await beforeHandoverRefusal(ctx())).toBeNull()
    // Usable again, it could be the one the new leader acts through: it refuses.
    writeConfig({ 'machine-a': { hostname: 'a.example', label: 'Laptop A' }, 'a-old': { ...old, enabled: true } })
    expect((await beforeHandoverRefusal(ctx()))?.why).toContain('Run Walnut on Old A is off')
    // The machine's only row, turned off as a host: the keeper, so it refuses.
    writeConfig({ 'machine-a': { hostname: 'a.example', label: 'Laptop A', enabled: false } })
    expect((await beforeHandoverRefusal(ctx()))?.why).toContain('press Turn on for Laptop A')
  })

  it('the host service the handover leaves there carries the keeper\'s label and names that row (no row yet: its host key)', async () => {
    writeConfig({ 'machine-a': { hostname: 'a.example', label: 'Laptop A' } })
    expect(await oldMachineKeeperNow('machine-a')).toEqual({ rowKey: 'machine-a', label: 'Laptop A' })
    writeConfig({ other: { hostname: 'c.example' } })
    expect(await oldMachineKeeperNow('machine-a')).toEqual({ rowKey: 'machine-a', label: 'machine-a' })
  })
})
