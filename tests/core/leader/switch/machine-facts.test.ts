/**
 * Each machine's description follows the machine after a switch between machines
 * (src/core/leader/switch/machine-facts.ts, promote.ts step 5): the old leader's `__local__` profile
 * and declared capabilities go to the old machine's host key, the new machine's (as the old leader
 * knew it) become `__local__`, the old machine gets a row when it had none (a host-network row by its
 * network id, else a door row: the new leader reaches it only through the door it dials), a resumed
 * promotion changes nothing more, and the trial's self-check takes the rewritten profiles.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { machineFactsFile, machineFactsFiles, moveMachineFacts } from '../../../../src/core/leader/switch/machine-facts.js'
import { configuredHostKeys } from '../../../../src/core/session-channel/leader-issue.js'
import { dialRefusal, DOOR_TRANSPORT, doorHostname, linkTarget, reachedOnlyThroughDoor } from '../../../../src/core/hosts/link.js'
import { promoteCopy } from '../../../../src/core/leader/switch/promote.js'
import { offlineCheck } from '../../../../src/core/leader/switch/self-check.js'

let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-machine-facts-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

const MAC_PROFILE = {
  host: '__local__', kind: 'laptop', kindReasons: ['macOS without cloud metadata'], userNote: 'The person\'s own laptop.',
  learned: { summary: 'iOS builds and signed-in sites', sessionCount: 4, at: '2026-11-01T00:00:00Z' },
  probed: { os: { platform: 'darwin' }, home: '/Users/someone', ios: { xcode: '26', runtimes: ['iOS 26'] }, machineId: 'a'.repeat(32) },
  machine: { id: 'a'.repeat(32), link: 'local', at: 'x' },
  observed: { repoPaths: { r: { path: '/Users/someone/r', at: 'x' } }, reaches: {} }, updatedAt: 'x',
}
const BOX_PROFILE = {
  host: 'box', kind: 'private-cloud-vm', kindReasons: ['cloud'], userNote: 'Always on; tests go here.',
  probed: { os: { platform: 'linux' }, home: '/home/someone', machineId: 'b'.repeat(32) },
  machine: { id: 'b'.repeat(32), link: 'net:bbb', at: 'x' }, sameDaemon: { other: { self: 'a', other: 'b', at: 'x' } },
  observed: { repoPaths: {}, reaches: { mac: { ok: true, at: 'x' } } }, updatedAt: 'x',
}

function home(name: string, cfg: Record<string, unknown>, profiles: Record<string, unknown> = { __local__: MAC_PROFILE, box: BOX_PROFILE }): string {
  const h = path.join(root, name)
  fs.mkdirSync(path.join(h, 'hosts'), { recursive: true })
  fs.writeFileSync(path.join(h, 'config.yaml'), `# kept comment\n${YAML.stringify(cfg)}`)
  for (const [alias, p] of Object.entries(profiles)) fs.writeFileSync(path.join(h, 'hosts', `${alias}.json`), JSON.stringify(p))
  return h
}
const read = (h: string, alias: string) => JSON.parse(fs.readFileSync(path.join(h, 'hosts', `${alias}.json`), 'utf8'))
const config = (h: string) => YAML.parse(fs.readFileSync(path.join(h, 'config.yaml'), 'utf8'))

describe('moveMachineFacts', () => {
  it('the old leader is no new machine: with the rule that new machines keep no copy, its row is one of those from before', () => {
    const h = home('kept', { hosts_found: { kept_as_before: [{ hostname: 'x' }] }, hosts: { box: { hostname: 'box.walnut-net.invalid', transport: 'net', endpoint: 'bbb' } } })
    expect(moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'AAA' }).addedRow).toBe('mac')
    expect(config(h).hosts_found).toEqual({ kept_as_before: [{ hostname: 'x' }, { hostname: 'mac.walnut-net.invalid', endpoint: 'aaa' }] })
    // A door row an earlier switch wrote, moved to the network address: the machine is still one from before.
    const door = home('door', { hosts_found: { kept_as_before: [{ hostname: 'mac.walnut-door.invalid' }] }, hosts: { box: { hostname: 'box.walnut-net.invalid', transport: 'net', endpoint: 'bbb' }, mac: { hostname: doorHostname('mac'), label: 'mac', transport: DOOR_TRANSPORT, enabled: true } } })
    moveMachineFacts(door, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'AAA' })
    expect(config(door).hosts_found.kept_as_before).toContainEqual({ hostname: 'mac.walnut-net.invalid', endpoint: 'aaa' })
    const none = home('unkept', { hosts: { box: { hostname: 'box.walnut-net.invalid', transport: 'net', endpoint: 'bbb' } } })
    moveMachineFacts(none, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'AAA' })
    expect(config(none).hosts_found).toBeUndefined()
  })

  it('the old leader\'s own description goes to its host key, the new machine\'s becomes __local__', () => {
    const h = home('a', { local_capabilities: ['browser', 'calendar'], hosts: { box: { hostname: 'box.walnut-net.invalid', transport: 'net', endpoint: 'bbb', capabilities: ['gpu'] } } })
    const r = moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'AAA' })
    expect(r).toMatchObject({ alreadyDone: false, addedRow: 'mac' })
    expect(r.files.sort()).toEqual(['config.yaml', 'hosts/__local__.json', 'hosts/mac.json'])
    const mac = read(h, 'mac')
    expect(mac).toMatchObject({ host: 'mac', kind: 'laptop', userNote: 'The person\'s own laptop.', probed: { os: { platform: 'darwin' }, machineId: 'a'.repeat(32) } })
    expect(mac.learned.summary).toContain('iOS builds')
    // A link fact of the alias it came from is not this alias's (its first hello records it again).
    expect(mac.machine).toBeUndefined()
    const local = read(h, '__local__')
    expect(local).toMatchObject({ host: '__local__', kind: 'private-cloud-vm', userNote: 'Always on; tests go here.', probed: { os: { platform: 'linux' } } })
    expect(local.machine).toBeUndefined()
    expect(local.sameDaemon).toBeUndefined()
    const cfg = config(h)
    expect(cfg.hosts.mac).toEqual({ hostname: 'mac.walnut-net.invalid', label: 'mac', transport: 'net', endpoint: 'aaa', enabled: true, capabilities: ['browser', 'calendar'] })
    expect(cfg.local_capabilities).toEqual(['gpu'])
    // The rest of the file as it was (a comment, the new machine's own row).
    expect(fs.readFileSync(path.join(h, 'config.yaml'), 'utf8')).toContain('# kept comment')
    expect(cfg.hosts.box.endpoint).toBe('bbb')
    expect(machineFactsFiles(h, 's1').sort()).toEqual(['hosts/__local__.json', 'hosts/mac.json'])
  })

  it('a row the config already has for the old machine is kept, its capabilities joined', () => {
    const h = home('b', { local_capabilities: ['browser'], hosts: { mac: { hostname: 'mac.local', user: 'someone', capabilities: ['ios', 'browser'] } } })
    const r = moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box' })
    expect(r.addedRow).toBeUndefined()
    const cfg = config(h)
    expect(cfg.hosts.mac).toEqual({ hostname: 'mac.local', user: 'someone', capabilities: ['ios', 'browser'] })
    // The new machine declared nothing as the old leader's host: this machine declares nothing.
    expect(cfg.local_capabilities).toBeUndefined()
  })

  it('with no row and no network id, the old machine gets a door row: the door lets it in through that row, and nothing dials it', () => {
    const h = home('door', { hosts: { box: { hostname: 'box' } } })
    expect(moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box' }).addedRow).toBe('mac')
    const hosts = config(h).hosts
    expect(hosts.mac).toEqual({ hostname: 'mac.walnut-door.invalid', label: 'mac', transport: 'door', enabled: true })
    // Admitted at the door as any host is (a row, on), and refused by no dial gate; reached only through its door.
    expect([...configuredHostKeys(hosts)].sort()).toEqual(['box', 'mac'])
    expect(dialRefusal(hosts.mac)).toBeNull()
    expect(reachedOnlyThroughDoor(hosts.mac)).toBe(true)
    // Its target names the door, which every dial refuses (door-row-never-dialed.test.ts); an older Walnut
    // reads the row as an SSH host whose name never resolves.
    expect(linkTarget('mac', { hosts })).toEqual({ hostname: 'mac.walnut-door.invalid', via: 'door' })
    // The same switch again: the same result, and the record names the row it added.
    expect(moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box' })).toMatchObject({ alreadyDone: true, addedRow: 'mac' })
    expect(config(h).hosts).toEqual(hosts)
  })

  it('a row the person wrote wins over the door row (turned off too), and a door row the person removed is not written again for that switch', () => {
    const own = home('own', { hosts: { mac: { hostname: 'mac.example.invalid', user: 'someone' } } })
    expect(moveMachineFacts(own, 's1', { oldMachine: 'mac' }).addedRow).toBeUndefined()
    expect(config(own).hosts.mac).toEqual({ hostname: 'mac.example.invalid', user: 'someone' })
    const off = home('off', { hosts: { mac: { hostname: 'mac.example.invalid', enabled: false } } })
    moveMachineFacts(off, 's1', { oldMachine: 'mac' })
    expect(config(off).hosts.mac).toEqual({ hostname: 'mac.example.invalid', enabled: false })
    expect([...configuredHostKeys(config(off).hosts)]).toEqual([])
    // The step's door row, then the person removes it on Remote Hosts: the switch never brings it back.
    const gone = home('gone', { hosts: { box: { hostname: 'box' } } })
    moveMachineFacts(gone, 's1', { oldMachine: 'mac', newMachine: 'box' })
    const cfg = config(gone); delete cfg.hosts.mac
    fs.writeFileSync(path.join(gone, 'config.yaml'), YAML.stringify(cfg))
    expect(moveMachineFacts(gone, 's1', { oldMachine: 'mac', newMachine: 'box' })).toMatchObject({ alreadyDone: true, addedRow: 'mac' })
    expect(config(gone).hosts.mac).toBeUndefined()
    expect([...configuredHostKeys(config(gone).hosts)]).toEqual(['box'])
  })

  it('a door row an earlier switch wrote becomes a network row once a switch knows the network id, the row\'s own words kept', () => {
    const h = home('upgrade', { hosts: { mac: { hostname: 'mac.walnut-door.invalid', label: 'My Mac', transport: 'door', enabled: false, capabilities: ['ios'] } } })
    expect(moveMachineFacts(h, 's2', { oldMachine: 'mac', oldEndpoint: 'AAA' }).addedRow).toBeUndefined()
    expect(config(h).hosts.mac).toEqual({ hostname: 'mac.walnut-net.invalid', label: 'My Mac', transport: 'net', enabled: false, capabilities: ['ios'], endpoint: 'aaa' })
    // A network row stays a network row when a later switch knows no network id.
    moveMachineFacts(h, 's3', { oldMachine: 'mac' })
    expect(config(h).hosts.mac.transport).toBe('net')
  })

  it('no profile of the new machine: __local__ starts empty for this machine\'s first probe', () => {
    const h = home('c', {}, { __local__: MAC_PROFILE })
    moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box' })
    const local = read(h, '__local__')
    expect(local).toMatchObject({ host: '__local__', kind: 'unknown', kindReasons: [] })
    expect(local.probed).toBeUndefined()
    expect(local.userNote).toBeUndefined()
    expect(read(h, 'mac').userNote).toBe('The person\'s own laptop.')
  })

  it('runs once per switch: a resume after a kill derives the same result, and a done step changes nothing', () => {
    const h = home('d', { local_capabilities: ['browser'], hosts: { box: { capabilities: ['gpu'] } } })
    // Killed after the record and the first profile were written.
    const first = moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'aaa' })
    const kept = JSON.parse(fs.readFileSync(machineFactsFile(h, 's1'), 'utf8'))
    fs.writeFileSync(machineFactsFile(h, 's1'), JSON.stringify({ ...kept, done: undefined }))
    const snapshot = { mac: read(h, 'mac'), local: read(h, '__local__'), cfg: config(h) }
    const resumed = moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'aaa' })
    expect(resumed.alreadyDone).toBe(false)
    expect({ ...read(h, 'mac'), updatedAt: 0 }).toEqual({ ...snapshot.mac, updatedAt: 0 })
    expect({ ...read(h, '__local__'), updatedAt: 0 }).toEqual({ ...snapshot.local, updatedAt: 0 })
    expect(config(h)).toEqual(snapshot.cfg)
    expect(first.files.length).toBeGreaterThan(0)
    expect(moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'aaa' })).toMatchObject({ alreadyDone: true, files: resumed.files })
    expect(read(h, '__local__').kind).toBe('private-cloud-vm')
  })

  it('with no row and no network id for the old machine, its declared capabilities go to its door row and come back when it leads again', () => {
    const h = home('nr', { local_capabilities: ['gpu', 'ios-sim'], hosts: { box: { hostname: 'box', capabilities: ['docker'] } } })
    moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box' })
    expect(config(h).local_capabilities).toEqual(['docker'])
    expect(config(h).hosts.mac).toMatchObject({ transport: 'door', capabilities: ['gpu', 'ios-sim'] })
    expect(read(h, 'mac').declaredCapabilities).toBeUndefined()
    // The switch back: the copy of this home goes to the Mac, which promotes it with the roles swapped.
    moveMachineFacts(h, 's2', { oldMachine: 'box', newMachine: 'mac' })
    expect(config(h).local_capabilities).toEqual(['gpu', 'ios-sim'])
    expect(read(h, '__local__').declaredCapabilities).toBeUndefined()
    expect(config(h).hosts.box.capabilities).toEqual(['docker'])
  })

  it('a capability the person removed while a machine led never comes back on a later switch', () => {
    const h = home('rm', { local_capabilities: ['ios'], hosts: { box: { hostname: 'box', capabilities: ['docker'] } } })
    moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box' })
    expect(config(h).hosts.mac.capabilities).toEqual(['ios'])
    moveMachineFacts(h, 's2', { oldMachine: 'box', newMachine: 'mac' })
    expect(config(h).local_capabilities).toEqual(['ios'])
    expect(read(h, 'mac').declaredCapabilities).toBeUndefined()
    // The person removes ios while the Mac leads, then the lead moves again, with a network id this time.
    const cfg = config(h); delete cfg.local_capabilities
    fs.writeFileSync(path.join(h, 'config.yaml'), YAML.stringify(cfg))
    moveMachineFacts(h, 's3', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'aaa' })
    expect(config(h).hosts.mac.capabilities).toBeUndefined()
    expect(read(h, 'mac').declaredCapabilities).toBeUndefined()
  })

  it('over a host-network row too, a capability the person removed while the machine led never comes back', () => {
    const h = home('rowrm', { local_capabilities: ['ios'], hosts: { box: { hostname: 'box.walnut-net.invalid', transport: 'net', endpoint: 'bbb', capabilities: ['docker'] } } })
    moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'aaa' })
    expect(config(h).hosts.mac.capabilities).toEqual(['ios'])
    expect(config(h).local_capabilities).toEqual(['docker'])
    expect(config(h).hosts.box.capabilities).toBeUndefined()
    moveMachineFacts(h, 's2', { oldMachine: 'box', newMachine: 'mac', oldEndpoint: 'bbb' })
    expect(config(h).local_capabilities).toEqual(['ios'])
    expect(config(h).hosts.mac.capabilities).toBeUndefined()
    expect(config(h).hosts.box.capabilities).toEqual(['docker'])
    const cfg = config(h); delete cfg.local_capabilities
    fs.writeFileSync(path.join(h, 'config.yaml'), YAML.stringify(cfg))
    moveMachineFacts(h, 's3', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'aaa' })
    expect(config(h).hosts.mac.capabilities).toBeUndefined()
    expect(config(h).local_capabilities).toEqual(['docker'])
  })

  it('the old machine\'s description goes under the key its row has; with no description in the copy, what was known stays', () => {
    const h = home('key', { hosts: { box: { hostname: 'box', transport: 'net', endpoint: 'bbb' }, 'spare-mac': { hostname: 'spare-mac.walnut-net.invalid', transport: 'net', endpoint: 'aaa' } } })
    moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'aaa' })
    expect(read(h, 'spare-mac')).toMatchObject({ host: 'spare-mac', userNote: 'The person\'s own laptop.' })
    expect(fs.existsSync(path.join(h, 'hosts', 'mac.json'))).toBe(false)

    const e = home('none', { local_capabilities: ['gpu'] }, { mac: { ...MAC_PROFILE, host: 'mac', userNote: 'Kept.' } })
    moveMachineFacts(e, 's1', { oldMachine: 'mac' })
    expect(read(e, 'mac')).toMatchObject({ host: 'mac', userNote: 'Kept.', kind: 'laptop' })
    // Its declared capabilities go to the door row the step gave it.
    expect(config(e).hosts.mac).toMatchObject({ transport: 'door', capabilities: ['gpu'] })
  })

  it('finds the old machine\'s row by its network id under any name, and never adds a second one', () => {
    const h = home('ep', { local_capabilities: ['calendar'], hosts: {
      box: { hostname: 'box.walnut-net.invalid', transport: 'net', endpoint: 'bbb' },
      'spare-mac': { hostname: 'spare-mac.walnut-net.invalid', transport: 'net', endpoint: 'aaa', capabilities: ['gpu'] },
    } })
    const r = moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'box', oldEndpoint: 'AAA' })
    expect(r.addedRow).toBeUndefined()
    expect(Object.keys(config(h).hosts).sort()).toEqual(['box', 'spare-mac'])
    expect(config(h).hosts['spare-mac'].capabilities).toEqual(['gpu', 'calendar'])
  })

  it('takes an empty hosts key, leaves a hosts key that is not a map alone, and keeps the comment above a removed key', () => {
    const a = path.join(root, 'empty-hosts')
    fs.mkdirSync(path.join(a, 'hosts'), { recursive: true })
    fs.writeFileSync(path.join(a, 'config.yaml'), '# mine\nlocal_capabilities: [ios-sim]\nhosts:\n')
    fs.writeFileSync(path.join(a, 'hosts', '__local__.json'), JSON.stringify(MAC_PROFILE))
    moveMachineFacts(a, 's1', { oldMachine: 'mac', oldEndpoint: 'aaa' })
    expect(config(a).hosts.mac).toMatchObject({ transport: 'net', endpoint: 'aaa', capabilities: ['ios-sim'] })
    expect(config(a).local_capabilities).toBeUndefined()
    expect(fs.readFileSync(path.join(a, 'config.yaml'), 'utf8')).toContain('# mine')

    const b = path.join(root, 'list-hosts')
    fs.mkdirSync(path.join(b, 'hosts'), { recursive: true })
    fs.writeFileSync(path.join(b, 'config.yaml'), 'local_capabilities: [ios-sim]\nhosts: []\n')
    moveMachineFacts(b, 's1', { oldMachine: 'mac', oldEndpoint: 'aaa' })
    expect(config(b).hosts).toEqual([])
    expect(read(b, 'mac').declaredCapabilities).toEqual(['ios-sim'])
  })

  it('stops on a copied profile it cannot read (copy damage), before writing anything', () => {
    const h = home('dmg', { local_capabilities: ['x'] }, { __local__: MAC_PROFILE })
    fs.writeFileSync(path.join(h, 'hosts', '__local__.json'), '{"host":"__local__","kind":"lap')
    const before = fs.readFileSync(path.join(h, 'config.yaml'), 'utf8')
    expect(() => moveMachineFacts(h, 's1', { oldMachine: 'mac', oldEndpoint: 'aaa' })).toThrow(/cut short or damaged/)
    expect(fs.readFileSync(path.join(h, 'config.yaml'), 'utf8')).toBe(before)
    expect(fs.existsSync(machineFactsFile(h, 's1'))).toBe(false)
  })

  it('refuses a key config.yaml cannot hold, and one key for both machines', () => {
    const h = home('e', {})
    expect(() => moveMachineFacts(h, 's1', { oldMachine: '__local__' })).toThrow(/not a host key/)
    expect(() => moveMachineFacts(h, 's1', { oldMachine: 'a b' })).toThrow(/not a host key/)
    expect(() => moveMachineFacts(h, 's1', { oldMachine: 'mac', newMachine: 'mac' })).toThrow(/one host key/)
  })
})

describe('promoteCopy between machines', () => {
  function copy(standby: string): void {
    const c = path.join(standby, 'copy')
    fs.mkdirSync(path.join(c, 'hosts'), { recursive: true })
    fs.writeFileSync(path.join(c, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, standby: { dir: '/old/target' }, local_capabilities: ['browser'] }))
    fs.writeFileSync(path.join(c, 'hosts', '__local__.json'), JSON.stringify(MAC_PROFILE))
    fs.writeFileSync(path.join(c, 'hosts', 'box.json'), JSON.stringify(BOX_PROFILE))
  }

  it('moves the machines\' descriptions only when the copy came over a daemon link, and the trial takes the changed profiles', async () => {
    const a = path.join(root, 'p')
    copy(path.join(a, 'standby'))
    const batch = ['config.yaml', 'hosts/__local__.json', 'hosts/box.json'].map((p) => ({ p, size: fs.statSync(path.join(a, 'standby', 'copy', p)).size }))
    const r = await promoteCopy({ switchId: 's1', standbyDir: path.join(a, 'standby'), home: path.join(a, 'home'), previousHome: '/old/home', reverseStandbyDir: '/old/standby', reverseStandbyHost: 'mac', ownHostKey: 'box', oldNetEndpoint: 'aaa' })
    expect(r.machineFacts?.addedRow).toBe('mac')
    expect(read(path.join(a, 'home'), '__local__').probed.os.platform).toBe('linux')
    const facts = { rows: {}, task: null, note: null, at: 'x' }
    const changed = Object.fromEntries(machineFactsFiles(path.join(a, 'home'), 's1').map((f) => [f, {}]))
    const off = await offlineCheck({ facts, home: path.join(a, 'home'), files: batch as never, roots: [], rules: [], changed })
    expect(off.problems.filter((p) => p.startsWith('hosts/'))).toEqual([])
    // Without the step's files the size check would fail on the rewritten profile: the guard is real.
    const strict = await offlineCheck({ facts, home: path.join(a, 'home'), files: batch as never, roots: [], rules: [] })
    expect(strict.problems.some((p) => p.startsWith('hosts/__local__.json'))).toBe(true)

    const b = path.join(root, 'q')
    copy(path.join(b, 'standby'))
    const one = await promoteCopy({ switchId: 's2', standbyDir: path.join(b, 'standby'), home: path.join(b, 'home'), previousHome: '/old/home', reverseStandbyDir: '/old/standby' })
    expect(one.machineFacts).toBeUndefined()
    expect(read(path.join(b, 'home'), '__local__').probed.os.platform).toBe('darwin')
  })
})
