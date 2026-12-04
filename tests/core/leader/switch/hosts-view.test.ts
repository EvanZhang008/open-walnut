/**
 * The facts Settings > Remote Hosts reads of the switchable leader (core/leader/switch/hosts-view.ts): each host
 * row's role, the witnesses' places, how far behind the copy is, and the witnesses' read for the page (cached,
 * each one's last confirmation kept).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { behindSeconds, hostRoles, resetWitnessCacheForTests, takenOverOf, TAKEN_OVER_SHOWN_MS, rowOfMachine, witnessFacts, witnessPlaceFacts, WITNESS_READ_MS } from '../../../../src/core/leader/switch/hosts-view.js'
import { machineOfHost, ownHostRow } from '../../../../src/core/leader/switch/own-host-row.js'
import type { LeaderSwitchSettings } from '../../../../src/core/leader/switch/settings.js'

const settings = {
  witnesses: [
    { id: 'w-b', host: 'cloud-box', machine: 'm-b' },
    { id: 'w-k', url: 'https://companion.example.net/leader-witness', key: 'a'.repeat(64) },
    { id: 'w-s', host: 'spare-box', relay: 'w-k' },
  ],
  machines: [
    { id: 'm-a', home: '/a', standbyDir: '/a/s', port: 3456 },
    { id: 'm-b', home: '/b', standbyDir: '/b/s', port: 3456, hostKey: 'cloud-box' },
  ],
} as unknown as LeaderSwitchSettings

afterEach(() => resetWitnessCacheForTests())

describe('this machine\'s own host row', () => {
  it('after a switch the new leader is a host of the old one\'s config: its host_key row, else its id; none without the row', () => {
    expect(ownHostRow(settings, 'm-b', { 'cloud-box': {} })).toBe('cloud-box')
    expect(ownHostRow(settings, 'm-b', { 'm-b': {} })).toBe('m-b')
    expect(ownHostRow(settings, 'm-b', {})).toBeNull()
    expect(ownHostRow(settings, 'm-a', { 'cloud-box': {} })).toBeNull()
    expect(ownHostRow(settings, null, { 'cloud-box': {} })).toBeNull()
    expect(ownHostRow(null, 'm-b', { 'cloud-box': {} })).toBeNull()
  })
})

describe('host roles', () => {
  it('the standby host that is a machine of the switch is its target; another host is neither', () => {
    expect(machineOfHost(settings, 'cloud-box')).toBe('m-b')
    expect(machineOfHost(settings, 'm-b')).toBe('m-b')
    expect(machineOfHost(settings, 'home-pc')).toBeUndefined()
    expect(hostRoles({ aliases: ['cloud-box', 'spare-box', 'home-pc'], standbyHost: 'cloud-box', settings })).toEqual({
      'cloud-box': { machine: 'm-b', role: 'standby', switchTarget: true },
      'spare-box': { role: null, switchTarget: false },
      'home-pc': { role: null, switchTarget: false },
    })
  })

  it('a standby on a host no machine names is the standby, never a target; no section: no machines', () => {
    expect(hostRoles({ aliases: ['spare-box'], standbyHost: 'spare-box', settings })).toEqual({ 'spare-box': { role: 'standby', switchTarget: false } })
    expect(hostRoles({ aliases: ['cloud-box'], standbyHost: 'cloud-box', settings: null })).toEqual({ 'cloud-box': { role: 'standby', switchTarget: false } })
  })
})

describe('witness places', () => {
  it('names the host row, this machine, the door host and how many it relays', () => {
    expect(witnessPlaceFacts(settings.witnesses, 'm-b')).toEqual([
      { id: 'w-b', host: 'cloud-box', here: true },
      { id: 'w-k', doorHost: 'companion.example.net', relays: 1 },
      { id: 'w-s', host: 'spare-box' },
    ])
    expect(witnessPlaceFacts([{ id: 'w1', dir: '/w/1' }], null)).toEqual([{ id: 'w1', here: true }])
  })

  it('a witness another machine of the set keeps, its place naming no host: that machine\'s row, when this config has it', () => {
    // After a switch to m-b, the old leader m-a's own witness (its machine and a door, no host) is m-a's row here,
    // never "the Cloud companion" because its door shares the companion's host.
    const places = [
      { id: 'w-a', machine: 'm-a', url: 'https://companion.example.net/a', key: 'a'.repeat(64) },
      { id: 'w-b', host: 'cloud-box', machine: 'm-b' },
    ]
    const rowOf = rowOfMachine(settings, { 'm-a': {}, 'cloud-box': {} })
    expect(witnessPlaceFacts(places, 'm-b', 'companion.example.net', rowOf)).toEqual([
      { id: 'w-a', host: 'm-a', doorHost: 'companion.example.net', companion: true },
      { id: 'w-b', host: 'cloud-box', here: true },
    ])
    // No row for it: as before (its door); this machine's own witness is never its row.
    expect(witnessPlaceFacts(places, 'm-b', null, rowOfMachine(settings, { 'cloud-box': {} }))[0]).toEqual({ id: 'w-a', doorHost: 'companion.example.net' })
    expect(witnessPlaceFacts(places, 'm-a', null, rowOf)[0]).toEqual({ id: 'w-a', here: true, doorHost: 'companion.example.net' })
    // A machine by its host_key: m-b's row is cloud-box.
    expect(rowOfMachine(settings, { 'cloud-box': {} })('m-b')).toBe('cloud-box')
    expect(rowOfMachine(settings, null)('m-b')).toBeUndefined()
  })
})

describe('copy behind', () => {
  it('by the moment of the batch the copy holds; none held: null', () => {
    const now = Date.parse('2026-12-01T21:41:00.000Z')
    expect(behindSeconds({ host: 'cloud-box', dir: '/s', held: { batch: 3, takenAt: '2026-12-01T21:40:48.000Z' } }, now)).toBe(12)
    expect(behindSeconds({ host: 'cloud-box', dir: '/s', held: null }, now)).toBeNull()
    expect(behindSeconds(null, now)).toBeNull()
  })
})

describe('witness read for the page', () => {
  const list = ['w-b', 'w-k', 'w-s']
  it('one read at a time until the permission\'s own read settles, a late answer lands, and a failed read waits its interval too', async () => {
    let reads = 0
    let release!: (v: { answered: number; of: number; sightings: Array<{ witness: string }>; behind: string[]; leading: boolean }) => void
    const all = { answered: 3, of: 3, sightings: list.map((witness) => ({ witness })), behind: [] as string[], leading: true }
    const t0 = Date.now()
    await witnessFacts(async () => { reads++; return all }, list, t0)
    const slow = () => { reads++; return new Promise<typeof all>((r) => { release = r }) }
    await witnessFacts(slow, list, t0 + WITNESS_READ_MS + 1)
    // Past the next interval, the first slow read still runs: no second one queues behind it.
    const meanwhile = await witnessFacts(slow, list, t0 + 2 * WITNESS_READ_MS + 2)
    expect(reads).toBe(2)
    expect(meanwhile).toMatchObject({ naming: 3 })
    release({ ...all, behind: ['w-k'] })
    await new Promise((r) => setTimeout(r, 0))
    // The late answer is what the page reads now (a new read starts beside it: the last began an interval ago).
    expect(await witnessFacts(async () => { reads++; return all }, list, t0 + 2 * WITNESS_READ_MS + 3)).toMatchObject({ naming: 2, unconfirmed: [{ id: 'w-k' }] })
    expect(reads).toBe(3)
    await new Promise((r) => setTimeout(r, 0))
    const broken = async () => { reads++; throw new Error('closed') }
    await witnessFacts(broken, list, t0 + 3 * WITNESS_READ_MS + 4)
    await new Promise((r) => setTimeout(r, 0))
    // Failed: the next read waits its interval like any other.
    expect(await witnessFacts(broken, list, t0 + 3 * WITNESS_READ_MS + 5)).toMatchObject({ error: 'closed' })
    expect(reads).toBe(4)
  })

  it('counts the ones that hold this record, lists the others with when they last did, and reads again only after its interval', async () => {
    let reads = 0
    let answer = { answered: 3, of: 3, sightings: list.map((witness) => ({ witness })), behind: [] as string[], leading: true }
    const read = async () => { reads++; return answer }
    const t0 = Date.now()
    const a = await witnessFacts(read, list, t0)
    expect(a).toMatchObject({ answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [] })
    // Within the interval: the same read.
    await witnessFacts(read, list, t0 + 1_000)
    expect(reads).toBe(1)
    // The companion's witness misses this record: unconfirmed, since its last confirmation.
    answer = { answered: 3, of: 3, sightings: list.map((witness) => ({ witness })), behind: ['w-k'], leading: true }
    await witnessFacts(read, list, t0 + WITNESS_READ_MS + 1)
    await new Promise((r) => setTimeout(r, 0))
    const b = await witnessFacts(read, list, t0 + WITNESS_READ_MS + 2)
    expect(reads).toBe(2)
    expect(b).toMatchObject({ naming: 2, unconfirmed: [{ id: 'w-k', since: expect.any(Number) }] })
    expect(b!.unconfirmed[0]!.since).toBe(a!.at)
  })

  it('a witness that does not answer is unconfirmed; a read that fails keeps the last one with its error', async () => {
    const first = await witnessFacts(async () => ({ answered: 2, of: 3, sightings: [{ witness: 'w-b' }, { witness: 'w-s' }], behind: [], leading: true }), list, Date.now())
    expect(first).toMatchObject({ naming: 2, unconfirmed: [{ id: 'w-k', since: null }] })
    await witnessFacts(async () => { throw new Error('closed') }, list, Date.now() + WITNESS_READ_MS + 1)
    await new Promise((r) => setTimeout(r, 0))
    const after = await witnessFacts(async () => { throw new Error('closed') }, list, Date.now() + WITNESS_READ_MS + 2)
    expect(after).toMatchObject({ naming: 2, error: 'closed' })
  })

  it('a server that does not lead confirms none', async () => {
    const r = await witnessFacts(async () => ({ answered: 3, of: 3, sightings: list.map((witness) => ({ witness })), leading: false }), list, Date.now())
    expect(r).toMatchObject({ naming: 0, unconfirmed: list.map((id) => ({ id })) })
  })
})

describe('takenOverOf', () => {
  const NOW = Date.parse('2026-12-03T10:00:00.000Z')
  const LED = '2026-12-03T09:00:00.000Z'
  const t = { id: 'takeover-1', from: 'm-a', to: 'm-b', ledAt: LED, takenAt: '2026-12-03T08:59:00.000Z', behindAtMostMs: 4_000 }
  const h = (switchId: string, to: string) => ({ switchId, to })
  it('the takeover that made this machine the leader, while it is the last change of leader and under a week old', () => {
    expect(takenOverOf({ history: [h('sw-0', 'm-a'), h('takeover-1', 'm-b')], takeovers: [t], machine: 'm-b', now: NOW }))
      .toEqual({ id: 'takeover-1', from: 'm-a', to: 'm-b', ledAt: LED, takenAt: t.takenAt, behindAtMostMs: 4_000, byHand: false })
    expect(takenOverOf({ history: [h('takeover-1', 'm-b')], takeovers: [{ ...t, acceptedBehind: true }], machine: 'm-b', now: NOW })?.byHand).toBe(true)
  })
  it('none after a later switch, on another machine, before it led, a week after, or for a hand switch', () => {
    const one = (o: Partial<Parameters<typeof takenOverOf>[0]>) => takenOverOf({ history: [h('takeover-1', 'm-b')], takeovers: [t], machine: 'm-b', now: NOW, ...o })
    expect(one({ history: [h('takeover-1', 'm-b'), h('sw-2', 'm-a')] })).toBeNull()
    expect(one({ history: [h('takeover-1', 'm-b'), h('sw-3', 'm-b')] })).toBeNull()
    expect(one({ machine: 'm-a' })).toBeNull()
    expect(one({ machine: null })).toBeNull()
    expect(one({ takeovers: [{ ...t, ledAt: undefined }] })).toBeNull()
    expect(one({ now: Date.parse(LED) + TAKEN_OVER_SHOWN_MS })).toBeNull()
    expect(one({ now: Date.parse(LED) + TAKEN_OVER_SHOWN_MS - 1 })).not.toBeNull()
    expect(one({ history: [] })).toBeNull()
  })
})
