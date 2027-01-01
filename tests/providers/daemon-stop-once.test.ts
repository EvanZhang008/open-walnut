/**
 * A stop, by its id, ends what ran when it was asked, once, on the host that carries it out
 * (daemon-session-stop.ts cmdStop). A server that was away asks again for the stop its companion made
 * meanwhile: the process started since is somebody's newer work, and nothing about it changes. The
 * process that was there before the stop (a first try that failed) is still ended.
 *
 * The real stop command over the real resume record, supervision store and gate; only the processes are
 * made up. A process manager that is no service keeps no supervision: the rule is the same there.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startedAfterStop, type StopDone } from '../../src/providers/daemon-session-stop.js'
import { BOOT, NEW_PID, NOW, OLD_PID, SID, stopHost as host } from '../helpers/stop-host.js'

const STOP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const LATER_STOP = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'

describe.each([['a service', true], ['no service', false]] as const)('a stop asked again of the host that carried it out (%s)', (_name, service) => {
  let dir: string
  let h: Awaited<ReturnType<typeof host>>
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-stop-once-'))
    h = await host(dir, service)
    h.hostResume.remember(SID, { args: ['claude'], cwd: '/w' })
  })
  afterEach(async () => { vi.restoreAllMocks(); await fs.rm(dir, { recursive: true, force: true }) })

  it('leaves what was started since, and changes nothing about it', async () => {
    h.runs(OLD_PID)
    expect(await h.stop(STOP)).toMatchObject({ ok: true, stopped: true })
    expect(h.alive.has(OLD_PID)).toBe(false)
    h.runs(NEW_PID, { spawnTs: Date.now() - 90_000 })
    h.at(NOW + 60_000)
    const [fence, mark, version] = [h.store.get(SID), h.hostResume.stopOf(SID), h.versions.get(SID)]
    h.signals.length = 0
    const again = await h.stop(STOP)
    // And since when it runs, by no clock: the server that asks tells its own later press from it.
    expect(again).toEqual({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: true, pid: NEW_PID, startedMsAgo: expect.any(Number) })
    expect(Math.round((again.startedMsAgo as number) / 30_000)).toBe(3)
    expect(h.signals).toEqual([])
    expect(h.sessions.get(SID)!.state).toBe('running')
    expect(h.store.get(SID)).toEqual(fence)
    expect(h.hostResume.stopOf(SID)).toEqual(mark)
    expect(h.versions.get(SID)).toBe(version)
  })

  it('knows its own by identity after the host\'s Walnut server restarted, whatever the clocks say', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    vi.restoreAllMocks()
    h = await host(dir, service)
    // Adopted: no spawn time of this daemon's, and a start nothing can read as a date.
    h.runs(NEW_PID, { startTime: 'unreadable' })
    expect(await h.stop(STOP)).toMatchObject({ noop: true, running: true, pid: NEW_PID })
    expect(h.signals).toEqual([])
  })

  it('found nothing when it was asked: whatever runs now is newer', async () => {
    await h.stop(STOP)
    h.runs(NEW_PID, { spawnTs: NOW - 60_000 })
    expect(await h.stop(STOP)).toMatchObject({ noop: true, running: true, pid: NEW_PID })
    expect(h.signals).toEqual([])
  })

  it('ends the process that was there before it, when its first try did not', async () => {
    h.runs(OLD_PID)
    h.stubborn.add(OLD_PID)
    expect(await h.stop(STOP)).toMatchObject({ ok: false })
    const [mark, version] = [h.hostResume.stopOf(SID), h.versions.get(SID)!]
    h.stubborn.clear()
    h.signals.length = 0
    h.at(NOW + 60_000)
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true })
    expect(h.signals).toEqual([[OLD_PID, 'SIGINT']])
    // As at its first try: a start on its way is superseded and supervision goes off. What it first found stands.
    expect(h.versions.get(SID)).toBe(version + 1)
    expect(h.disables).toEqual(service ? [STOP, STOP] : [])
    expect(h.hostResume.stopOf(SID)).toEqual(mark)
    expect(mark).toEqual({ id: STOP, at: expect.any(Number), found: { pid: OLD_PID, startTime: String(OLD_PID), bootId: BOOT } })
  })

  it.each([
    ['taken over after a restart of the host\'s Walnut server', {}],
    ['spawned by this one', { spawnTs: NOW - 60_000 }],
  ])('a process whose start could not be read the first time, %s: the same stop ends it once it can', async (_name, over) => {
    h.runs(OLD_PID, { startTime: null, args: ['claude', '-p', '--resume', SID], ...over })
    h.os.start = null
    expect(await h.stop(STOP)).toMatchObject({ ok: false, error: expect.stringContaining('identity is unknown') })
    // Still unread: it is refused again, never answered as done while the process works on.
    expect(await h.stop(STOP)).toMatchObject({ ok: false })
    expect(h.signals).toEqual([])
    Object.assign(h.os, { start: '900', line: `claude -p --resume ${SID}` })
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true })
    expect(h.alive.has(OLD_PID)).toBe(false)
  })

  it('something the registry does not hold is noted as not known, so once it does it goes by time', async () => {
    h.os.outside = true
    await h.stop(STOP)
    const mark = h.hostResume.stopOf(SID)!
    expect(mark).toEqual({ id: STOP, at: expect.any(Number) })
    h.os.outside = false
    h.runs(OLD_PID, { spawnTs: mark.at - 5_000 })
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true })
    h.runs(NEW_PID, { spawnTs: mark.at + 5_000 })
    expect(await h.stop(STOP)).toMatchObject({ noop: true, running: true, pid: NEW_PID })
  })

  it('a start queued before it lands first and counts; with nothing at work the one behind it is not superseded', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    const version = h.versions.get(SID)
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: false })
    expect(h.versions.get(SID)).toBe(version)
    const starting = h.gate.run(SID, async () => { h.runs(NEW_PID) })
    const again = h.stop(STOP)
    await starting
    expect(await again).toMatchObject({ running: true, pid: NEW_PID })
    expect(h.alive.has(NEW_PID)).toBe(true)
  })

  it('says that something started since it has ended by itself, and never so of what had ended before it', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    const at = h.hostResume.stopOf(SID)!.at
    h.runs(NEW_PID, { spawnTs: at + 5_000, state: 'dead' })
    h.alive.delete(NEW_PID)
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: false, ranSince: true })
    h.runs(OLD_PID, { spawnTs: at - 5_000, state: 'dead' })
    h.alive.delete(OLD_PID)
    await h.stop(LATER_STOP)
    expect(await h.stop(LATER_STOP)).toEqual({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: false })
  })

  it('a stop of another id, or of none, asked after the new work ends it', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    h.runs(NEW_PID)
    expect(await h.stop(LATER_STOP)).toEqual({ ok: true, stopped: true })
    expect(h.hostResume.stopOf(SID)).toMatchObject({ id: LATER_STOP, found: { pid: NEW_PID } })
    h.runs(OLD_PID)
    expect(await h.stop(undefined)).toEqual({ ok: true, stopped: true })
    expect(h.alive.size).toBe(0)
  })
})

describe('whether a process was started after a stop', () => {
  const since = (stop: StopDone, startedAt: number | null, exact = true) => startedAfterStop(stop, { pid: NEW_PID, startTime: '900', bootId: BOOT, startedAt, exact })

  it('goes by time where the stop kept no finding (an older build carried it out)', () => {
    expect(since({ at: NOW }, NOW + 1)).toBe(true)
    expect(since({ at: NOW }, NOW - 1)).toBe(false)
    // What the OS says is only right to a second or two: a process it cannot place is left running.
    expect(since({ at: NOW }, NOW - 1_000, false)).toBe(true)
    expect(since({ at: NOW }, NOW - 10_000, false)).toBe(false)
  })

  it('leaves a process whose start, or whose stop, cannot be told', () => {
    expect(since({ at: NOW }, null)).toBe(true)
    expect(since({ at: undefined }, NOW - 60_000)).toBe(true)
  })

  it('tells a pid given again from the process it stopped', () => {
    const found = (startTime: string | null): StopDone => ({ at: NOW, found: { pid: NEW_PID, startTime, bootId: BOOT } })
    expect(since(found('900'), NOW + 1)).toBe(false)
    expect(since(found('100'), NOW - 1)).toBe(true)
  })

  it('takes the same pid of the same boot for the same process while a start is unread, unless this server spawned it since', () => {
    const found = (startTime: string | null, bootId?: string): StopDone => ({ at: NOW, found: { pid: NEW_PID, startTime, ...(bootId ? { bootId } : {}) } })
    const now = (startTime: string | null, startedAt: number | null = null, exact = false) => ({ pid: NEW_PID, startTime, bootId: BOOT, startedAt, exact })
    for (const [then, at] of [[null, '900'], ['900', null], [null, null]] as const) expect(startedAfterStop(found(then, BOOT), now(at))).toBe(false)
    // What the OS says of a start is right to a second or two only, so it proves nothing by itself.
    expect(startedAfterStop(found(null, BOOT), now('900', NOW + 1_000))).toBe(false)
    expect(startedAfterStop(found(null, BOOT), now(null, NOW + 1, true))).toBe(true)
    expect(startedAfterStop(found(null, BOOT), now(null, NOW - 1, true))).toBe(false)
  })

  it('takes no process of another boot for the one it stopped, the same pid and start included', () => {
    const mark: StopDone = { at: NOW, found: { pid: NEW_PID, startTime: '900', bootId: 'boot-0' } }
    expect(since(mark, NOW - 1)).toBe(true)
    expect(since({ ...mark, found: { ...mark.found!, bootId: BOOT } }, NOW - 1)).toBe(false)
  })
})

describe('a stop an older build of a service carried out', () => {
  it('is known by the fence it left, with no mark in the record', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-stop-once-'))
    try {
      const h = await host(dir, true)
      h.hostResume.remember(SID, { args: ['claude'], cwd: '/w' })
      await h.disable(SID, STOP)
      h.runs(NEW_PID, { spawnTs: NOW + 5_000 })
      expect(await h.stop(STOP)).toMatchObject({ noop: true, running: true, pid: NEW_PID })
      h.runs(OLD_PID, { spawnTs: NOW - 5_000 })
      expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true })
      expect(h.signals).toEqual([[OLD_PID, 'SIGINT']])
    } finally { vi.restoreAllMocks(); await fs.rm(dir, { recursive: true, force: true }) }
  })
})
