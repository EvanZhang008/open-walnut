/**
 * A store of rows in two files (utils/json-settled-rows.ts): every read is both files together, a
 * row leaves the live file only once the settled one has held it long enough, and an older Walnut
 * that knows the live file alone loses nothing and costs nothing lost.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetJsonKeptForTesting, _setRacyMsForTest } from '../../src/utils/json-kept.js'
import { GONE_KEY, LEAVE_AFTER_MS, settledRowsFile, type SettledRowsFile } from '../../src/utils/json-settled-rows.js'

interface Row { id: string; done?: boolean; text: string; n?: number }
let dir: string
let store: SettledRowsFile<Row>
const live = () => path.join(dir, 'rows.json')
const old = () => path.join(dir, 'local', 'rows-settled.json')
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>
const ids = (rows: readonly Row[]) => rows.map((r) => r.id)
const open = () => settledRowsFile<Row>({ file: live, settledFile: old, key: 'rows', id: (r) => r.id, settled: (r) => !!r.done })
const change = (id: string, to: Partial<Row>) => store.update((rows) => rows.map((r) => (r.id === id ? { ...r, ...to } : r)))
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  _setRacyMsForTest(-1e15)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settled-rows-'))
  store = open()
})
afterEach(() => {
  vi.useRealTimers()
  _setRacyMsForTest(null)
  _resetJsonKeptForTesting()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** An older Walnut's file: ten long settled rows and one open. Then one change, and one after the settled file held them long enough. */
async function splitUp(): Promise<void> {
  fs.writeFileSync(live(), JSON.stringify({ rows: [...Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, done: true, text: 'x'.repeat(500) })), { id: 'open', text: 'o' }] }))
  await change('open', { n: 1 })
  // Written to the settled file first; the live one still holds every row.
  expect(json(old()).rows).toHaveLength(10)
  expect(json(live()).rows).toHaveLength(11)
  later(LEAVE_AFTER_MS)
  await change('open', { n: 2 })
}

describe('two files, one list', () => {
  it('moves the settled rows of an older file out, and reads every row in its order', async () => {
    await splitUp()
    expect(ids(json(live()).rows)).toEqual(['open'])
    expect(ids(await store.read())).toEqual([...Array.from({ length: 10 }, (_, i) => `s${i}`), 'open'])
    expect((await store.read()).at(-1)).toEqual({ id: 'open', text: 'o', n: 2 })
    // A process that starts now reads the same.
    _resetJsonKeptForTesting()
    expect(await open().read()).toHaveLength(11)
  })

  it('a small change then writes only the live file', async () => {
    await splitUp()
    const before = fs.statSync(old())
    await change('open', { n: 3 })
    expect(fs.statSync(old()).ino).toBe(before.ino)
    expect(fs.statSync(live()).size).toBeLessThan(200)
  })

  it('a settled row that changes again is read as changed, and settles again', async () => {
    await splitUp()
    await change('s3', { done: false, n: 7 })
    expect((await store.read()).find((r) => r.id === 's3')).toMatchObject({ done: false, n: 7 })
    expect(await store.read()).toHaveLength(11)
    await change('s3', { done: true, text: 'y'.repeat(9000) })
    later(LEAVE_AFTER_MS)
    await change('open', { n: 4 })
    later(LEAVE_AFTER_MS)
    await change('open', { n: 5 })
    expect(ids(json(live()).rows)).toEqual(['open'])
    expect((await store.read()).find((r) => r.id === 's3')?.text).toHaveLength(9000)
  })

  it('a removed row stays removed while the settled file still holds it', async () => {
    await splitUp()
    await store.update((rows) => rows.filter((r) => r.id !== 's0'))
    expect(json(old()).rows).toHaveLength(10)
    expect(json(live())[GONE_KEY]).toEqual(['s0'])
    await change('open', { n: 3 })
    expect(ids(await store.read())).not.toContain('s0')
    // Added again, it is there again.
    await store.update((rows) => [...rows, { id: 's0', text: 'again' }])
    expect((await store.read()).filter((r) => r.id === 's0')).toEqual([{ id: 's0', text: 'again' }])
    expect(json(live())[GONE_KEY]).toBeUndefined()
  })

  it('no change writes nothing, and the stamp moves with a write of either file', async () => {
    await splitUp()
    const stamp = await store.stamp()
    const at = fs.statSync(live()).ino
    await store.update(() => undefined)
    expect(fs.statSync(live()).ino).toBe(at)
    expect(await store.stamp()).toBe(stamp)
    fs.writeFileSync(old(), JSON.stringify({ version: 1, at: 0, rows: [] }))
    expect(await store.stamp()).not.toBe(stamp)
  })
})

describe('nothing is lost between the two writes', () => {
  it('a write of the live file that fails after the settled file was written leaves every row, once', async () => {
    fs.writeFileSync(live(), JSON.stringify({ rows: [{ id: 'a', done: true, text: 'x' }, { id: 'b', text: 'b' }] }))
    const whole = fs.readFileSync(live(), 'utf8')
    await change('b', { n: 1 })
    expect(fs.existsSync(old())).toBe(true)
    fs.writeFileSync(live(), whole)
    expect(await store.read()).toEqual([{ id: 'a', done: true, text: 'x' }, { id: 'b', text: 'b' }])
  })

  it('a copy that took either file up to LEAVE_AFTER_MS before the other holds every row', async () => {
    fs.writeFileSync(live(), JSON.stringify({ rows: [] }))
    const taken: Array<{ at: number; live: string; old: string | null }> = []
    for (let i = 0; i < 120; i++) {
      await store.update((rows) => [...rows.map((r) => ({ ...r, done: true })), { id: `r${i}`, text: 'x'.repeat(300) }])
      taken.push({ at: Date.now(), live: fs.readFileSync(live(), 'utf8'), old: fs.existsSync(old()) ? fs.readFileSync(old(), 'utf8') : null })
      later(LEAVE_AFTER_MS / 8)
    }
    // The settled file did move rows out, many times.
    expect(new Set(taken.map((t) => t.old)).size).toBeGreaterThan(5)
    expect(JSON.parse(taken.at(-1)!.live).rows.length).toBeLessThan(60)
    for (const [i, a] of taken.entries()) for (const b of taken.slice(i, i + 8)) {
      for (const [l, o] of [[a, b], [b, a]] as const) {
        fs.writeFileSync(live(), l.live)
        if (o.old) fs.writeFileSync(old(), o.old); else fs.rmSync(old(), { force: true })
        _resetJsonKeptForTesting()
        const got = new Set(ids(await open().read()))
        for (let k = 0; k <= i; k++) if (!got.has(`r${k}`)) throw new Error(`r${k} missing: live of step ${taken.indexOf(l)}, settled of ${taken.indexOf(o)}`)
      }
    }
  })

  it('a settled file that cannot be read fails the write and the strict read, and is never written over', async () => {
    await splitUp()
    // A link to itself (ELOOP, as root too), standing in for EACCES or EMFILE.
    fs.renameSync(old(), `${old()}.kept`)
    fs.symlinkSync(path.basename(old()), old())
    await expect(change('open', { n: 9 })).rejects.toThrow(/ELOOP/)
    await expect(store.read({ readErrors: 'throw' })).rejects.toThrow(/ELOOP/)
    expect(json(live()).rows[0].n).toBe(2)
  })

  it('a settled file that is no JSON is set aside whole, and the live rows go on', async () => {
    await splitUp()
    fs.writeFileSync(old(), '{"rows": [')
    await expect(store.read({ readErrors: 'throw' })).rejects.toThrow()
    await change('open', { n: 9 })
    expect(await store.read()).toEqual([{ id: 'open', text: 'o', n: 9 }])
    const aside = fs.readdirSync(path.dirname(old())).find((f) => f.includes('.corrupt-'))!
    expect(fs.readFileSync(path.join(path.dirname(old()), aside), 'utf8')).toBe('{"rows": [')
  })

  it('a settled file that cannot be written leaves every row in the live file, and the change is made', async () => {
    fs.writeFileSync(live(), JSON.stringify({ rows: [{ id: 'a', done: true, text: 'x' }, { id: 'b', text: 'b' }] }))
    const real = fs.promises.rename
    const rename = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === old()) throw new Error('ENOSPC')
      return real(from, to)
    })
    try { await change('b', { n: 1 }) } finally { rename.mockRestore() }
    expect(fs.existsSync(old())).toBe(false)
    expect(json(live()).rows).toEqual([{ id: 'a', done: true, text: 'x' }, { id: 'b', text: 'b', n: 1 }])
  })

  it('a file of another shape reads as no rows', async () => {
    fs.writeFileSync(live(), 'null')
    expect(await store.read()).toEqual([])
    await store.update((rows) => [...rows, { id: 'a', text: 'a' }])
    expect(ids(await store.read())).toEqual(['a'])
  })
})

describe('an older Walnut between two of this one', () => {
  it('reads and writes the live file in its format, and nothing is lost on the way back', async () => {
    await splitUp()
    await store.update((rows) => rows.filter((r) => r.id !== 's0'))
    // It keeps only what it knows: the rows. One it settled, one it added.
    const theirs = json(live()).rows as Row[]
    expect(ids(theirs)).toEqual(['open'])
    fs.writeFileSync(live(), JSON.stringify({ rows: [...theirs.map((r) => ({ ...r, done: true })), { id: 'new', text: 'n' }] }, null, 2))
    const rows = await store.read()
    expect(rows.find((r) => r.id === 'open')?.done).toBe(true)
    expect(ids(rows)).toEqual(expect.arrayContaining(['s1', 's9', 'open', 'new']))
    expect(rows.length).toBe(new Set(ids(rows)).size)
  })
})
