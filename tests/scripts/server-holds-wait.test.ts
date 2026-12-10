/**
 * A browser spec that wants a switch another running spec holds the other way waits for that hold to
 * end (tests/e2e/browser/server-holds.ts holdWhenFree), where it threw at once: on CI, which files
 * overlap is chance, and that error failed 8 tests with no defect on one run of main (2026-12-10).
 * Pinned here: the wait, its bound, all of a call's switches or none (no two calls wait for each
 * other), and a holder whose process is gone never blocks.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { claimHolds, holdWhenFree, longestHolder, releaseHolds, withServerHolds, type Hold } from '../e2e/browser/server-holds'

// Other worker processes: alive ones hold, a dead one's holds are dropped.
let otherWorker: ChildProcess
let secondWorker: ChildProcess
let deadPid = 0
beforeAll(async () => {
  otherWorker = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore' })
  secondWorker = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore' })
  const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  deadPid = gone.pid!
  await new Promise((r) => gone.once('exit', r))
})
afterAll(() => { otherWorker.kill(); secondWorker.kill() })

const other = (tag = 'a') => `${otherWorker.pid}:${tag}`
const second = (tag = 'b') => `${secondWorker.pid}:${tag}`
const self = (tag: string) => `${process.pid}:${tag}`
let fixtures = 0
const fixture = () => `server-holds-wait-${process.pid}-${Date.now()}-${fixtures++}`
const seed = (key: string, holds: Record<string, Hold<boolean>>) => withServerHolds<boolean, void>('flag', key, async (h) => { Object.assign(h, holds) })
const holdsOf = (key: string) => withServerHolds<boolean, Record<string, Hold<boolean>>>('flag', key, async (h) => structuredClone(h))

/** A fake server: its flags, and every write a call made. */
function fakeServer(start: Record<string, boolean> = {}) {
  const flags = { ...start }
  const writes: Record<string, boolean>[] = []
  return {
    flags,
    writes,
    wait(want: Record<string, boolean>, more: { boundMs?: number; said?: string[]; waited?: number[] } = {}) {
      return {
        read: async () => ({ ...flags }),
        write: async () => { writes.push({ ...want }); Object.assign(flags, want) },
        bound: () => ({ ms: more.boundMs ?? 60_000, why: 'a test bound' }),
        pollMs: 20,
        say: (line: string) => more.said?.push(line),
        willWait: (ms: number) => more.waited?.push(ms),
      }
    },
  }
}

describe('holdWhenFree', () => {
  it('waits for a hold the other way to end, says so once, then takes its own', async () => {
    const key = fixture()
    await seed(key, { garden_gate: { value: true, was: null, holders: [other()] } })
    const server = fakeServer({ garden_gate: true })
    const said: string[] = []
    const waited: number[] = []
    let taken = false
    const holding = holdWhenFree('flag', key, self('w'), { garden_gate: false }, server.wait({ garden_gate: false }, { said, waited })).then(() => { taken = true })
    // The wait is under way (it has said so) and the call holds nothing yet.
    await expect.poll(() => said.length).toBe(1)
    expect(taken).toBe(false)
    expect(server.writes).toEqual([])
    expect(said[0]).toMatch(/^\[server-holds\] waiting since \d{4}-\d\d-\d\dT.*: garden_gate is held at true by another spec; this one wants false \(gives up after 60 s: a test bound\)$/)
    expect(waited).toEqual([60_000 + 40])
    // The other spec lets go: the waiting call takes the hold, and keeps what the server had first.
    await withServerHolds<boolean, void>('flag', key, async (h) => { releaseHolds(h, ['garden_gate'], other()) })
    await holding
    expect(server.writes).toEqual([{ garden_gate: false }])
    expect((await holdsOf(key)).garden_gate).toEqual({ value: false, was: null, holders: [self('w')] })
    expect(said).toHaveLength(1)
  })

  it('gives up after its bound with the error a conflict always gave, and leaves the line', async () => {
    const key = fixture()
    await seed(key, { garden_gate: { value: true, was: null, holders: [other()] } })
    const server = fakeServer({ garden_gate: true })
    await expect(holdWhenFree('flag', key, self('w'), { garden_gate: false }, server.wait({ garden_gate: false }, { boundMs: 100 })))
      .rejects.toThrow(/^garden_gate is held at true by another spec; this one wants false \(waited \d+ s, the bound: a test bound\)$/)
    expect(server.writes).toEqual([])
    expect((await holdsOf(key)).garden_gate).toEqual({ value: true, was: null, holders: [other()] })
  })

  it('never waits for a holder whose process is gone', async () => {
    const key = fixture()
    await seed(key, { garden_gate: { value: true, was: false, holders: [`${deadPid}:x`] } })
    const server = fakeServer({ garden_gate: true })
    const said: string[] = []
    await holdWhenFree('flag', key, self('w'), { garden_gate: false }, server.wait({ garden_gate: false }, { said }))
    expect(said).toEqual([])
    // The dead holder's record of what the server had first is kept: the server's now is theirs.
    expect((await holdsOf(key)).garden_gate).toEqual({ value: false, was: false, holders: [self('w')] })
  })

  it('fails at once on a hold the other way of this same worker: one worker runs one hook at a time', async () => {
    const key = fixture()
    await seed(key, { garden_gate: { value: true, was: null, holders: [self('earlier')] } })
    const server = fakeServer({ garden_gate: true })
    const said: string[] = []
    await expect(holdWhenFree('flag', key, self('w'), { garden_gate: false }, server.wait({ garden_gate: false }, { said })))
      .rejects.toThrow('garden_gate is held at true by an earlier hold of this same worker that was never let go; this one wants false')
    expect(said).toEqual([])
    expect((await holdsOf(key)).garden_gate.waiting).toBeUndefined()
  })

  it('joins a hold the same way at once', async () => {
    const key = fixture()
    await seed(key, { garden_gate: { value: true, was: null, holders: [other()] } })
    const server = fakeServer({ garden_gate: true })
    const said: string[] = []
    await holdWhenFree('flag', key, self('w'), { garden_gate: true }, server.wait({ garden_gate: true }, { said }))
    expect(said).toEqual([])
    expect((await holdsOf(key)).garden_gate.holders).toEqual([other(), self('w')])
  })
})

describe('claimHolds: all of a call or none, in one order of arrival', () => {
  const was = () => null
  it('takes none of a call when one switch is held the other way, and queues on every switch of it', () => {
    const holds: Record<string, Hold<boolean>> = { bakery_open: { value: false, was: null, holders: [other()] } }
    const blocked = claimHolds(holds, { bakery_open: true, oven_on: true }, second(), was)
    expect(blocked).toEqual([{ key: 'bakery_open', value: false, want: true, by: [other()] }])
    // oven_on was free, but it is not taken: only queued for, so no one else's call can stall on half of this one.
    expect(holds.oven_on).toEqual({ value: true, was: null, holders: [], waiting: [{ id: second(), value: true }] })
    expect(holds.bakery_open.waiting).toEqual([{ id: second(), value: true }])
  })

  it('two calls that want two switches opposite ways never wait for each other', () => {
    // A third spec holds bakery_open off and oven_on on; X wants both on, Y both off; X asked first.
    const holds: Record<string, Hold<boolean>> = {
      bakery_open: { value: false, was: null, holders: ['z'] },
      oven_on: { value: true, was: null, holders: ['z'] },
    }
    const x = { bakery_open: true, oven_on: true }
    const y = { bakery_open: false, oven_on: false }
    expect(claimHolds(holds, x, 'x', was)).not.toEqual([])
    // Y could join bakery_open off beside Z, but X stands ahead of it in that line.
    expect(claimHolds(holds, y, 'y', was).map((b) => [b.key, b.by])).toEqual([['bakery_open', ['x']], ['oven_on', ['z']]])
    releaseHolds(holds, ['bakery_open', 'oven_on'], 'z')
    // Both switches are free: X, first in both lines, takes both; Y still waits, for X only.
    expect(claimHolds(holds, y, 'y', was).map((b) => b.by)).toEqual([['x'], ['x']])
    expect(claimHolds(holds, x, 'x', was)).toEqual([])
    expect(claimHolds(holds, y, 'y', was).map((b) => b.by)).toEqual([['x'], ['x']])
    releaseHolds(holds, ['bakery_open', 'oven_on'], 'x')
    expect(claimHolds(holds, y, 'y', was)).toEqual([])
    expect(holds).toEqual({ bakery_open: { value: false, was: null, holders: ['y'] }, oven_on: { value: false, was: null, holders: ['y'] } })
  })

  it('a call that wants the held way still waits behind one in line that wants the other way', () => {
    const holds: Record<string, Hold<boolean>> = { bakery_open: { value: true, was: null, holders: ['a'] } }
    expect(claimHolds(holds, { bakery_open: false }, 'w', was)).not.toEqual([])
    expect(claimHolds(holds, { bakery_open: true }, 'late', was)).toEqual([{ key: 'bakery_open', value: false, want: true, by: ['w'] }])
  })

  it('the last holder to let go puts back what the server had, and a line keeps the hold for its head', () => {
    const holds: Record<string, Hold<boolean>> = { bakery_open: { value: true, was: false, holders: ['a'], waiting: [{ id: 'w', value: false }] } }
    expect(releaseHolds(holds, ['bakery_open'], 'a')).toEqual({ bakery_open: false })
    expect(holds.bakery_open).toEqual({ value: true, was: false, holders: [], waiting: [{ id: 'w', value: false }] })
    expect(claimHolds(holds, { bakery_open: false }, 'w', was)).toEqual([])
    expect(holds.bakery_open).toEqual({ value: false, was: false, holders: ['w'] })
    expect(releaseHolds(holds, ['bakery_open'], 'w')).toEqual({ bakery_open: false })
    expect(holds).toEqual({})
  })
})

describe('longestHolder: the bound of the wait comes from CI times', () => {
  it('names the spec file with the most CI seconds among those that hold flags', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'longest-holder-'))
    fs.writeFileSync(path.join(dir, 'bakery.spec.ts'), 'await holdServerFlags(request, home, { oven_on: true })')
    fs.writeFileSync(path.join(dir, 'garden.spec.ts'), 'await holdServerFlags(request, home, { garden_gate: true })')
    fs.writeFileSync(path.join(dir, 'slow.spec.ts'), 'await setServerFlags(request, { garden_gate: true })')
    const times = path.join(dir, 'times.json')
    fs.writeFileSync(times, JSON.stringify({ files: { 'bakery.spec.ts': 120, 'garden.spec.ts': 300, 'slow.spec.ts': 900, 'gone.spec.ts': 2000 } }))
    expect(longestHolder(dir, times, /\bholdServerFlags\(/)).toEqual({ file: 'garden.spec.ts', seconds: 300 })
    expect(longestHolder(dir, path.join(dir, 'missing.json'), /\bholdServerFlags\(/)).toBeNull()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('on the real CI times, finds a holding spec file', () => {
    const dir = path.resolve(__dirname, '../e2e/browser')
    const found = longestHolder(dir, path.join(dir, 'ci-spec-times.json'), /\bholdServerFlags\(/)
    expect(found).not.toBeNull()
    expect(fs.readFileSync(path.join(dir, found!.file), 'utf8')).toMatch(/\bholdServerFlags\(/)
  })
})
