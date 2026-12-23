/**
 * A saved history is written whole once, then only what each save changed (src/core/history-disk-steps.ts).
 *
 * 2026-12-22: each read that found a working session's transcript grown wrote the session's whole
 * parsed history again (4 to 5 MB for a 20 MB transcript), and no line of the disk-write ledger named
 * it. Pinned here: an hour of such saves costs a few whole files; what is read back is what was saved,
 * after any run of changes, restarts between them included; a step a crash cut short is as if never
 * saved; and an older Walnut reads and writes the file as before.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-history-disk-steps', {
  HISTORY_CACHE_DIR: path.join(os.tmpdir(), `walnut-history-disk-steps-${Date.now()}-${Math.random().toString(36).slice(2)}`, 'cache', 'history'),
}))

import { HISTORY_CACHE_DIR } from '../../src/constants.js'
import { deleteHistoryCache, flushHistoryCacheWrites, pruneHistoryCache, readHistoryCache, writeHistoryCache, HISTORY_CACHE_SCHEMA, type PersistedHistoryInc } from '../../src/core/history-disk-cache.js'
import { _forgetHistoryFilesForTesting } from '../../src/core/history-disk-steps.js'
import { STEPS_MAX_RATIO } from '../../src/core/row-steps.js'
import { _resetDiskWritesForTesting, diskWritesSince } from '../../src/core/observability/disk-writes.js'
import type { SessionHistoryMessage } from '../../src/core/session-history.js'

const SID = 'steps-session'
const base = (sid = SID): string => path.join(HISTORY_CACHE_DIR, `${sid}.json`)
const steps = (sid = SID): string => path.join(HISTORY_CACHE_DIR, `${sid}.steps`)
const size = async (file: string): Promise<number> => (await fs.stat(file).catch(() => null))?.size ?? 0
const noted = (): number => diskWritesSince().filter((r) => r.kind.startsWith('history/')).reduce((n, r) => n + r.bytes, 0)

let seq = 0
const row = (text: string, chars = 1_300): SessionHistoryMessage => ({ role: 'assistant', text: `${text} `.padEnd(chars, `acme build ${seq++}; `), msgId: `m${seq}`, timestamp: '2026-12-22T10:00:00.000Z' } as SessionHistoryMessage)
const inc = (n: number, dead: string[] | null = null): PersistedHistoryInc => ({
  v: 2, filePath: '/p/t.jsonl', tailStartByte: n, parsedBytes: n + 10, lastLineStart: n + 1, lastLineCheck: null, pendingToolIds: [], prefixCount: 1,
  prefixLastKey: 'm1', cutsKey: '', deadUuids: dead, queueDeadKeys: [],
})
interface Saved { rows: SessionHistoryMessage[]; mtime: number; ids?: string[]; size?: number; inc?: PersistedHistoryInc }
async function save(s: Saved, sid = SID): Promise<void> {
  writeHistoryCache(sid, s.rows, s.mtime, s.ids, s.size, s.inc)
  await flushHistoryCacheWrites()
}
/** What the files say to a process that never saw them. */
async function readAfresh(sid = SID): Promise<Saved | null> {
  _forgetHistoryFilesForTesting()
  return asSaved(await readHistoryCache(sid))
}
const asSaved = (got: Awaited<ReturnType<typeof readHistoryCache>>): Saved | null => (got ? {
  rows: got.messages, mtime: got.mtimeMs!, ...(got.finishedAgentIds ? { ids: got.finishedAgentIds } : {}),
  ...(got.size !== undefined ? { size: got.size } : {}), ...(got.inc ? { inc: got.inc } : {}),
} : null)

beforeEach(async () => {
  await flushHistoryCacheWrites()
  await fs.rm(HISTORY_CACHE_DIR, { recursive: true, force: true })
  await fs.mkdir(HISTORY_CACHE_DIR, { recursive: true })
  _forgetHistoryFilesForTesting()
  _resetDiskWritesForTesting()
})
afterAll(async () => { await fs.rm(path.dirname(path.dirname(HISTORY_CACHE_DIR)), { recursive: true, force: true }).catch(() => {}) })

describe('what a working session\'s saves cost', () => {
  it('sixty turns of a 4 MB history write a few whole files, not sixty, and every byte is named', async () => {
    let rows = Array.from({ length: 3_000 }, (_, i) => row(`old ${i}`))
    await save({ rows, mtime: 1, inc: inc(1) })
    const whole = await size(base())
    expect(whole).toBeGreaterThan(3_900_000)
    _resetDiskWritesForTesting()
    for (let turn = 1; turn <= 60; turn++) {
      // The last row gains its tool's answer, and the turn adds about 50 KB.
      rows = [...rows.slice(0, -1), { ...rows.at(-1)!, text: `${rows.at(-1)!.text} answered` }, ...Array.from({ length: 40 }, (_, i) => row(`turn ${turn}.${i}`))]
      await save({ rows, mtime: 1 + turn, size: turn, inc: inc(turn) })
      expect((await readHistoryCache(SID))!.messages.length).toBe(rows.length)
    }
    expect(noted()).toBeGreaterThan(60 * 50_000)
    expect(noted()).toBeLessThan(3 * whole)
    expect(await size(steps())).toBeLessThanOrEqual(STEPS_MAX_RATIO * await size(base()))
    expect(await readAfresh()).toEqual({ rows, mtime: 61, size: 60, inc: inc(60) })
  })

  it('a start that saves before it reads adds a step to the files it finds, not a whole file', async () => {
    let rows = Array.from({ length: 1_500 }, (_, i) => row(`old ${i}`))
    await save({ rows, mtime: 1, inc: inc(1, ['cut-a', 'cut-b']) })
    const whole = await size(base())
    const ino = (await fs.stat(base())).ino
    _resetDiskWritesForTesting()
    for (let start = 1; start <= 12; start++) {
      _forgetHistoryFilesForTesting()
      rows = [...rows, ...Array.from({ length: 20 }, (_, i) => row(`start ${start}.${i}`))]
      await save({ rows, mtime: 1 + start, size: start, inc: inc(start, ['cut-a', 'cut-b']) })
    }
    expect((await fs.stat(base())).ino).toBe(ino)
    expect(noted()).toBeLessThan(whole)
    expect(await readAfresh()).toEqual({ rows, mtime: 13, size: 12, inc: inc(12, ['cut-a', 'cut-b']) })
    // A step cut short is found by that start too: the save is whole, and right.
    await fs.truncate(steps(), await size(steps()) - 5)
    _forgetHistoryFilesForTesting()
    rows = [...rows, row('after the crash')]
    await save({ rows, mtime: 20, size: 20 })
    expect((await fs.stat(base())).ino).not.toBe(ino)
    expect((await readAfresh())!.rows).toEqual(rows)
    // And so is a whole file cut short, which no step can mend.
    await fs.truncate(base(), await size(base()) - 1_000)
    _forgetHistoryFilesForTesting()
    await save({ rows, mtime: 21, size: 21 })
    expect((await readAfresh())!.rows).toEqual(rows)
  })

  it('a small history is written whole: a step would cost the disk as much', async () => {
    await save({ rows: [row('a')], mtime: 1 })
    await save({ rows: [row('a'), row('b')], mtime: 2 })
    expect(await size(steps())).toBe(0)
    expect((await readAfresh())!.rows).toHaveLength(2)
  })
})

describe('what is read back is what was saved', () => {
  it('after any run of changes, restarts between them included', async () => {
    let r = 7
    const rand = (n: number): number => { r = (r * 48_271) % 2_147_483_647; return r % n }
    const dead = Array.from({ length: 50 }, (_, i) => `dead-${i}`)
    let rows = Array.from({ length: 200 }, (_, i) => row(`old ${i}`))
    let stepped = 0
    for (let i = 1; i <= 150; i++) {
      const what = rand(8)
      if (what <= 3) rows = [...rows, ...Array.from({ length: 1 + rand(4) }, (_, k) => row(`new ${i}.${k}`, 100 + rand(3_000)))]
      else if (what === 4) rows = [...rows.slice(0, -1), row(`last ${i}`)]
      else if (what === 5) rows = rows.slice(0, Math.max(120, rows.length - rand(10)))
      else if (what === 6) { const at = rand(rows.length); rows = [...rows.slice(0, at), row(`middle ${i}`), ...rows.slice(at + 1)] }
      const saved: Saved = {
        rows, mtime: i, ...(rand(3) ? { size: i * 10 } : {}), ...(rand(3) ? { ids: [`agent-${i}`] } : {}),
        ...(rand(4) ? { inc: inc(i, rand(5) ? dead : rand(2) ? null : [...dead, `dead-${i}`]) } : {}),
      }
      if (rand(4) === 0) { _forgetHistoryFilesForTesting(); if (rand(2)) await readHistoryCache(SID) }
      await save(saved)
      if (await size(steps())) stepped++
      expect(asSaved(await readHistoryCache(SID))).toEqual(saved)
      if (rand(3) === 0) expect(await readAfresh()).toEqual(saved)
    }
    expect(stepped).toBeGreaterThan(60)
  })

  it('a process that read the files back goes on with steps', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => row(`old ${i}`))
    await save({ rows, mtime: 1 })
    await save({ rows: [...rows, row('two')], mtime: 2 })
    _forgetHistoryFilesForTesting()
    await readHistoryCache(SID)
    const whole = await size(base())
    _resetDiskWritesForTesting()
    await save({ rows: [...rows, row('two'), row('three')], mtime: 3 })
    expect(noted()).toBeLessThan(whole / 4)
    expect((await readAfresh())!.rows).toHaveLength(302)
  })

  it('a read while the write is under way gets the newest, and a delete then leaves nothing', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => row(`old ${i}`))
    await save({ rows, mtime: 1 })
    writeHistoryCache(SID, [...rows, row('next')], 2)
    const under = flushHistoryCacheWrites()
    expect((await readHistoryCache(SID))!.messages).toHaveLength(301)
    writeHistoryCache(SID, [...rows, row('next'), row('gone')], 3)
    const last = flushHistoryCacheWrites()
    await deleteHistoryCache(SID)
    await Promise.all([under, last])
    expect(await readHistoryCache(SID)).toBeNull()
    expect(await fs.readdir(HISTORY_CACHE_DIR)).toEqual([])
  })
})

describe('a rewind', () => {
  it('from the delete on no read gets the rows it cut, with a write under way', async () => {
    const cut = Array.from({ length: 200 }, (_, i) => row(`cut ${i}`))
    await save({ rows: cut, mtime: 1 })
    writeHistoryCache(SID, [...cut, row('one more')], 2)
    const write = flushHistoryCacheWrites()
    const removed = deleteHistoryCache(SID)
    // The file of the first save is still there: the write runs first, then the removal.
    expect(await readHistoryCache(SID)).toBeNull()
    await Promise.all([write, removed])
    expect(await readHistoryCache(SID)).toBeNull()
  })

  it('a read begun before it gives nothing, and rows saved since are the entry', async () => {
    const cut = Array.from({ length: 200 }, (_, i) => row(`cut ${i}`))
    await save({ rows: cut, mtime: 3 })
    const early = readHistoryCache(SID)
    const removed = deleteHistoryCache(SID)
    const after = [row('after the rewind')]
    writeHistoryCache(SID, after, 4)
    expect((await readHistoryCache(SID))?.messages).toEqual(after)
    expect(await early).toBeNull()
    await removed
    await flushHistoryCacheWrites()
    expect((await readAfresh())?.rows).toEqual(after)
  })
})

describe('a crash, and another Walnut', () => {
  it('a file of another schema is written whole, so the entry reads after a restart', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => row(`kept ${i}`))
    await save({ rows, mtime: 1 })
    await fs.writeFile(base(), (await fs.readFile(base(), 'utf8')).replace(`"schema":${HISTORY_CACHE_SCHEMA}`, `"schema":${HISTORY_CACHE_SCHEMA - 1}`))
    // The start after an update: the entry is dropped, the transcript parsed again and saved.
    expect(await readAfresh()).toBeNull()
    const next = [...rows, row('new')]
    await save({ rows: next, mtime: 2 })
    expect(await readAfresh()).toMatchObject({ rows: next, mtime: 2 })
    expect(await size(steps())).toBe(0)
  })

  const rows = Array.from({ length: 300 }, (_, i) => row(`old ${i}`))
  const two = [...rows, row('two')]
  const three = [...two, row('three')]
  async function threeSaves(): Promise<void> {
    await save({ rows, mtime: 1 })
    await save({ rows: two, mtime: 2 })
    await save({ rows: three, mtime: 3 })
  }

  it('a step cut short anywhere is as if never saved, and the next save is whole and right', async () => {
    await threeSaves()
    const text = await fs.readFile(steps(), 'utf-8')
    const first = text.indexOf('\n') + 1
    for (const cut of [first + 1, first + 40, text.length - 2, text.length - 1]) {
      await fs.writeFile(steps(), text.slice(0, cut))
      expect(await readAfresh()).toEqual({ rows: two, mtime: 2 })
    }
    const four = [...three, row('four')]
    await save({ rows: four, mtime: 4 })
    expect(await readAfresh()).toEqual({ rows: four, mtime: 4 })
  })

  it('the steps of the file before a whole write never count over the new one', async () => {
    await threeSaves()
    const old = await fs.readFile(steps(), 'utf-8')
    // No row of the file before it: a step would be longer than the whole file is worth.
    const others = Array.from({ length: 250 }, (_, i) => row(`other ${i}`))
    await save({ rows: others, mtime: 9 })
    expect(await size(steps())).toBe(0)
    await fs.writeFile(steps(), old) // the crash came before they were removed
    expect(await readAfresh()).toEqual({ rows: others, mtime: 9 })
  })

  it('an older Walnut reads the last whole file by itself, and a file it writes is read without the steps', async () => {
    await threeSaves()
    const older = JSON.parse(await fs.readFile(base(), 'utf-8')) as { schema: number; messages: unknown[]; mtimeMs: number }
    expect({ schema: older.schema, rows: older.messages, mtime: older.mtimeMs }).toEqual({ schema: HISTORY_CACHE_SCHEMA, rows, mtime: 1 })
    await fs.writeFile(base(), JSON.stringify({ schema: HISTORY_CACHE_SCHEMA, messages: [row('older')], cachedAt: 'x', mtimeMs: 7 }))
    expect((await readAfresh())!.mtime).toBe(7)
    await save({ rows: three, mtime: 8 })
    expect(await readAfresh()).toEqual({ rows: three, mtime: 8 })
  })

  it('the prune counts the steps with their file, keeps a session by its last step, and drops steps left alone', async () => {
    await threeSaves()
    const old = new Date(Date.now() - 60_000)
    await fs.utimes(base(), old, old)
    await fs.writeFile(path.join(HISTORY_CACHE_DIR, 'alone.steps'), 'x\n')
    expect((await pruneHistoryCache({ maxAgeMs: 30_000 })).removed).toBe(0)
    expect((await fs.readdir(HISTORY_CACHE_DIR)).sort()).toEqual([`${SID}.json`, `${SID}.steps`])
    const both = await size(base()) + await size(steps())
    expect((await pruneHistoryCache({ maxBytes: both - 1 })).freedBytes).toBe(both)
    expect(await fs.readdir(HISTORY_CACHE_DIR)).toEqual([])
  })
})
