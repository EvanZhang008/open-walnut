/**
 * Stopping the standby copy (core/leader/switch/standby-stop.ts): the takeover off first, then the read back of the
 * standby's watch, and only an `off` note that is fresh, not dated ahead, and newer than the moment the takeover was
 * turned off lets the copies stop. Anything else stops nothing and says why; pressing again reads back again. No
 * standby, a stop running, or a switch running refuse before anything is written. The takeover alone is turned off
 * the same way (turnTakeoverOff): off, the same read back, the copies run on; either's read back is the takeover's last.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { readBackVerdict, resetStandbyStopForTests, stopStandbyCopy, lastStandbyStop, lastTakeoverOff, turnTakeoverOff, StandbyStopRefused, type OffRecord, type OffStore, type StandbyStopDeps } from '../../../../src/core/leader/switch/standby-stop.js'
import type { SwitchNote } from '../../../../src/core/leader/switch/witness-wire.js'

const BOUNDS = { staleMs: 13 * 60_000, aheadMs: 2 * 60_000 }
const NOW = Date.parse('2026-12-03T12:00:00.000Z')
const note = (step: string, agoMs: number): SwitchNote => ({ switchId: 'watch', machine: 'm-b', step, at: new Date(NOW - agoMs).toISOString() } as SwitchNote)
const notes = (...n: SwitchNote[]) => new Map(n.map((x) => [x.machine, x]))

describe('readBackVerdict', () => {
  const v = (o: Partial<Parameters<typeof readBackVerdict>[0]>) => readBackVerdict({ machine: 'm-b', name: 'cloud-box', notes: notes(note('off', 60_000)), now: NOW, since: null, bounds: BOUNDS, ...o })

  it('a fresh off passes', () => {
    expect(v({})).toEqual({ ok: true, at: new Date(NOW - 60_000).toISOString() })
  })

  it('each other reading stops nothing, with its reason', () => {
    expect(v({ machine: null })).toMatchObject({ ok: false, code: 'unknown-machine' })
    expect(v({ notes: null })).toMatchObject({ ok: false, code: 'unreached', why: "no witness answered the read back of cloud-box's watch" })
    expect(v({ notes: new Map() })).toMatchObject({ ok: false, code: 'no-note' })
    expect(v({ notes: notes(note('off', 14 * 60_000)) })).toMatchObject({ ok: false, code: 'stale' })
    expect(v({ notes: notes(note('off', -3 * 60_000)) })).toMatchObject({ ok: false, code: 'ahead' })
    expect(v({ since: NOW - 30_000 })).toMatchObject({ ok: false, code: 'not-yet' })
    for (const step of ['watching', 'gone', 'waiting-for-person', 'started', 'given-up']) {
      expect(v({ notes: notes(note(step, 10_000)) }), step).toMatchObject({ ok: false, code: 'active', step })
    }
    expect(v({ notes: notes(note('watching', 10_000)) }).ok === false && v({ notes: notes(note('watching', 10_000)) })).toMatchObject({ why: "at its last check, cloud-box's watch still watches to take over" })
  })

  it('only the standby machine\'s own note counts', () => {
    expect(v({ notes: notes({ ...note('off', 1_000), machine: 'm-c' }) })).toMatchObject({ ok: false, code: 'no-note' })
  })
})

let log: string[]
let takeover: boolean
let clock: number
let watch: Map<string, SwitchNote> | null
const deps = (over: Partial<StandbyStopDeps> = {}): StandbyStopDeps => ({
  now: () => clock,
  switchUnderWay: () => null,
  standby: () => ({ host: 'cloud-box', machine: 'm-b' }),
  name: (h) => h ?? 'this machine',
  takeoverOn: () => takeover,
  turnTakeoverOff: async () => { log.push('takeover off'); takeover = false },
  readWatch: async () => { log.push('read back'); return watch },
  bounds: BOUNDS,
  removeStandby: async () => { log.push('copies stop') },
  ...over,
})

describe('stopStandbyCopy', () => {
  beforeEach(() => { resetStandbyStopForTests(); log = []; takeover = false; clock = NOW; watch = notes(note('off', 60_000)) })

  it('a stop confirmed for another place than the one keeping the copy does nothing (standby_moved)', async () => {
    takeover = true
    await expect(stopStandbyCopy(deps(), { host: 'spare-box' })).rejects.toMatchObject({ code: 'standby_moved' })
    await expect(stopStandbyCopy(deps(), { host: null })).rejects.toMatchObject({ code: 'standby_moved', message: 'The standby copy is kept on cloud-box now, not this machine: nothing was done. Read the page again.' })
    expect([log, takeover]).toEqual([[], true])
    // The place it was confirmed for: the stop goes on (the takeover off first, so the older note is not yet enough).
    expect(await stopStandbyCopy(deps(), { host: 'cloud-box' })).toMatchObject({ stopped: false, code: 'not-yet', takeoverTurnedOff: true })
    expect(log).toEqual(['takeover off', 'read back'])
  })

  it('the takeover already off and an off note: the copies stop after the read back', async () => {
    const r = await stopStandbyCopy(deps())
    expect(r).toMatchObject({ stopped: true, host: 'cloud-box' })
    expect(log).toEqual(['read back', 'copies stop'])
    expect(lastStandbyStop()).toEqual(r)
  })

  it('the takeover on: off first; an off note from before that stops nothing; one after it stops the copies', async () => {
    takeover = true
    const first = await stopStandbyCopy(deps())
    expect(first).toMatchObject({ stopped: false, code: 'not-yet', takeoverTurnedOff: true })
    expect(log).toEqual(['takeover off', 'read back'])
    // The standby's next check, after the copy with the takeover off landed.
    clock = NOW + 90_000
    watch = notes({ ...note('off', 0), at: new Date(NOW + 60_000).toISOString() })
    const again = await stopStandbyCopy(deps())
    expect(again).toMatchObject({ stopped: true })
    expect(log).toEqual(['takeover off', 'read back', 'read back', 'copies stop'])
  })

  it('a watch that may take over, or no answer: nothing stops', async () => {
    watch = notes(note('watching', 5_000))
    expect(await stopStandbyCopy(deps())).toMatchObject({ stopped: false, code: 'active' })
    watch = null
    expect(await stopStandbyCopy(deps())).toMatchObject({ stopped: false, code: 'unreached' })
    expect(log).not.toContain('copies stop')
  })

  it('a copy kept in a folder here has no watch elsewhere: it stops at once', async () => {
    const r = await stopStandbyCopy(deps({ standby: () => ({ host: null, machine: null }) }))
    expect(r).toMatchObject({ stopped: true, host: null })
    expect(log).toEqual(['copies stop'])
  })

  it('no standby, or a switch running: refused before anything is written', async () => {
    await expect(stopStandbyCopy(deps({ standby: () => null }))).rejects.toMatchObject({ code: 'no_standby' })
    takeover = true
    await expect(stopStandbyCopy(deps({ switchUnderWay: () => 'a leader switch runs from this home now' }))).rejects.toBeInstanceOf(StandbyStopRefused)
    expect(log).toEqual([])
  })

  it('one at a time', async () => {
    let release!: () => void
    const slow = deps({ readWatch: () => new Promise((r) => { release = () => r(watch) }) })
    const first = stopStandbyCopy(slow)
    await expect(stopStandbyCopy(deps())).rejects.toMatchObject({ code: 'stop_running' })
    await new Promise((r) => setTimeout(r, 0))
    release()
    expect(await first).toMatchObject({ stopped: true })
  })
})

describe('turnTakeoverOff', () => {
  beforeEach(() => { resetStandbyStopForTests(); log = []; takeover = true; clock = NOW; watch = notes(note('off', 60_000)) })

  it('off first, then the read back; an off note from before it is not yet enough; the copies run on', async () => {
    const first = await turnTakeoverOff(deps(), { host: 'cloud-box' })
    expect(first).toMatchObject({ confirmed: false, host: 'cloud-box', code: 'not-yet', turnedOff: true })
    expect(await lastTakeoverOff()).toEqual(first)
    // Pressed again once the standby checked with the change: nothing written, read back again, confirmed.
    clock = NOW + 90_000
    watch = notes({ ...note('off', 0), at: new Date(NOW + 60_000).toISOString() })
    const again = await turnTakeoverOff(deps())
    expect(again).toEqual({ confirmed: true, host: 'cloud-box', at: NOW + 90_000, readBack: new Date(NOW + 60_000).toISOString(), turnedOff: false })
    expect(await lastTakeoverOff()).toEqual(again)
    expect(log).toEqual(['takeover off', 'read back', 'read back'])
  })

  it('a watch that may take over, or no answer: still not confirmed, with why', async () => {
    // Off already (by hand): any fresh note counts, and this one is not off.
    takeover = false
    watch = notes(note('gone', 5_000))
    expect(await turnTakeoverOff(deps())).toMatchObject({ confirmed: false, code: 'active', step: 'gone' })
    watch = null
    expect(await turnTakeoverOff(deps())).toMatchObject({ confirmed: false, code: 'unreached' })
    expect(log).not.toContain('copies stop')
  })

  it('no standby copy, or one in a folder here: no other machine can take over, confirmed at once', async () => {
    expect(await turnTakeoverOff(deps({ standby: () => null }))).toMatchObject({ confirmed: true, host: null, readBack: null, turnedOff: true })
    takeover = true
    expect(await turnTakeoverOff(deps({ standby: () => ({ host: null, machine: null }) }))).toMatchObject({ confirmed: true, host: null, readBack: null })
    expect(log).toEqual(['takeover off', 'takeover off'])
  })

  it('Check again only asks: never a write, and a takeover on again is refused as it is (takeover_on)', async () => {
    takeover = false
    expect(await turnTakeoverOff(deps(), undefined, { check: true })).toMatchObject({ confirmed: true, turnedOff: false })
    takeover = true
    await expect(turnTakeoverOff(deps(), undefined, { check: true })).rejects.toMatchObject({ code: 'takeover_on' })
    expect([log, takeover]).toEqual([['read back'], true])
  })

  it('Check again with the takeover turned on by hand while it reads its record: refused, and still no write', async () => {
    takeover = false
    const record = { read: async () => { takeover = true; return null }, write: async () => {} }
    await expect(turnTakeoverOff(deps({ record }), undefined, { check: true })).rejects.toMatchObject({ code: 'takeover_on' })
    expect([log, takeover]).toEqual([[], true])
  })

  it('confirmed for another place than the one keeping the copy: nothing done (standby_moved)', async () => {
    await expect(turnTakeoverOff(deps(), { host: 'spare-box' })).rejects.toMatchObject({ code: 'standby_moved' })
    expect([log, takeover, await lastTakeoverOff()]).toEqual([[], true, null])
  })

  it('one at a time with the stop, either way round', async () => {
    let release!: () => void
    const slow = deps({ readWatch: () => new Promise((r) => { release = () => r(watch) }) })
    const off = turnTakeoverOff(slow)
    await expect(stopStandbyCopy(deps())).rejects.toMatchObject({ code: 'stop_running' })
    await new Promise((r) => setTimeout(r, 0))
    release()
    await off
    const stop = stopStandbyCopy(slow)
    await expect(turnTakeoverOff(deps())).rejects.toMatchObject({ code: 'stop_running' })
    await new Promise((r) => setTimeout(r, 0))
    release()
    await stop
  })

  it('a stop that turned it off and could not read it back leaves it not confirmed; one that went through, no takeover to wait on', async () => {
    const r = await stopStandbyCopy(deps())
    expect(r).toMatchObject({ stopped: false, code: 'not-yet', takeoverTurnedOff: true })
    expect(await lastTakeoverOff()).toMatchObject({ confirmed: false, host: 'cloud-box', code: 'not-yet', turnedOff: true })
    clock = NOW + 90_000
    watch = notes({ ...note('off', 0), at: new Date(NOW + 60_000).toISOString() })
    expect(await stopStandbyCopy(deps())).toMatchObject({ stopped: true })
    expect(await lastTakeoverOff()).toBeNull()
  })

  it('a stop with the takeover off by hand (not by this server) that cannot read back says nothing of the takeover', async () => {
    takeover = false
    watch = null
    expect(await stopStandbyCopy(deps())).toMatchObject({ stopped: false, takeoverTurnedOff: false })
    expect(await lastTakeoverOff()).toBeNull()
  })
})

describe('the turn-off kept beside the home', () => {
  let file: OffRecord | null
  const store: OffStore = { read: async () => file, write: async (r) => { file = JSON.parse(JSON.stringify(r)) } }
  const restart = () => resetStandbyStopForTests()
  beforeEach(() => { resetStandbyStopForTests(); file = null; log = []; takeover = true; clock = NOW; watch = notes(note('off', 60_000)) })

  it('a restart keeps an unconfirmed turn-off, and its moment: an older off note still does not confirm it', async () => {
    expect(await turnTakeoverOff(deps({ record: store }))).toMatchObject({ confirmed: false, code: 'not-yet' })
    expect(file).toMatchObject({ v: 1, offAt: NOW, last: { confirmed: false, code: 'not-yet' } })
    restart()
    expect(await lastTakeoverOff({ record: store })).toMatchObject({ confirmed: false, host: 'cloud-box', code: 'not-yet' })
    // Pressed again after the restart: the takeover is off now, and the old note is older than the kept moment.
    clock = NOW + 30_000
    expect(await turnTakeoverOff(deps({ record: store }))).toMatchObject({ confirmed: false, code: 'not-yet', turnedOff: false })
  })

  it('the config on again by hand: the earlier turn-off says nothing any more, kept or not', async () => {
    watch = notes({ ...note('off', 0), at: new Date(NOW + 1_000).toISOString() })
    clock = NOW
    await turnTakeoverOff(deps({ record: store }))
    clock = NOW + 2_000
    expect(await turnTakeoverOff(deps({ record: store }))).toMatchObject({ confirmed: true })
    expect(await lastTakeoverOff({ record: store, takeoverOn: true })).toBeNull()
    expect(file).toEqual({ v: 1, offAt: null, last: null })
    restart()
    expect(await lastTakeoverOff({ record: store })).toBeNull()
  })

  it('a page\'s read of the config from before the turn-off ended (it overlapped the press) clears nothing', async () => {
    const readBefore = Date.now() - 1
    expect(await turnTakeoverOff(deps({ record: store }))).toMatchObject({ confirmed: false, code: 'not-yet' })
    // That read still saw the takeover on: the turn-off and its record stay.
    expect(await lastTakeoverOff({ record: store, takeoverOn: true, readAt: readBefore })).toMatchObject({ confirmed: false, code: 'not-yet' })
    expect(file).toMatchObject({ offAt: NOW, last: { confirmed: false } })
    // A read after it that finds it on (turned on again by hand): now it says nothing any more.
    await new Promise((r) => setTimeout(r, 2))
    expect(await lastTakeoverOff({ record: store, takeoverOn: true, readAt: Date.now() })).toBeNull()
    expect(file).toEqual({ v: 1, offAt: null, last: null })
  })

  it('a write that lands and then fails to say so still has only newer notes confirm it; a read back that throws is unanswered', async () => {
    const failing = deps({ record: store, turnTakeoverOff: async () => { takeover = false; throw new Error('the windows were not told') } })
    await expect(turnTakeoverOff(failing)).rejects.toThrow('the windows were not told')
    expect(file?.offAt).toBe(NOW)
    clock = NOW + 30_000
    expect(await turnTakeoverOff(deps({ record: store }))).toMatchObject({ confirmed: false, code: 'not-yet' })
    expect(await turnTakeoverOff(deps({ record: store, readWatch: async () => { throw new Error('no route') } }))).toMatchObject({ confirmed: false, code: 'unreached' })
  })
})
