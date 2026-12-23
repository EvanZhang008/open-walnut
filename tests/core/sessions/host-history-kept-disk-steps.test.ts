/**
 * A kept host answer that changed is appended to its file, not written whole again
 * (src/core/sessions/host-history-kept-file.ts, host-history-kept-disk.ts).
 *
 * 2026-12-11: every working session's polled tail (0.6 to 0.8 MB a file) was replaced about every
 * five minutes on the live server, 198 writes and 169 MB in 49 minutes, though a sixth of those
 * bytes were rows the file did not hold yet: rows gone at the front and rows added at the end, or
 * the head alone. Pinned here: such a change costs the bytes of what is new, the answer read back
 * is the newest one row for row, a file that grew too much is written whole, a step cut short
 * leaves the answer above it, a file another process changed is not appended to, and a file with
 * no step is the text an older build wrote and reads.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-disk-steps'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  KEPT_FILE_ROWS_MAX, _resetKeptAnswersForTesting, flushKeptAnswers, loadKeptAnswer, saveKeptAnswer, type KeptOnDisk,
} from '../../../src/core/sessions/host-history-kept-disk.js'
import { KEPT_FILE_MAX_RATIO, decodeKept, encodeKept } from '../../../src/core/sessions/host-history-kept-file.js'
import { versionOfRows, versionOfValueJson } from '../../../src/core/sessions/host-history-delta.js'
import { readMemoryHolders } from '../../../src/core/observability/memory-ledger.js'
import { _resetDiskWritesForTesting, diskWritesSince } from '../../../src/core/observability/disk-writes.js'

const HOST = 'remote-dev'
const KEY = 'sid-1\u0000readSessionHistoryTail\u0000[]'
const dir = () => path.join(WALNUT_HOME as string, 'cache', 'host-answers')
const theFile = () => path.join(dir(), fs.readdirSync(dir()).filter((n) => n.endsWith('.jsonl'))[0]!)
/** Test data: a row of about 2 KB, with a non-ASCII word (Latin and CJK). */
const row = (n: number) => ({ role: n % 2 ? 'assistant' : 'user', text: `row ${n} café 日本 ${'x'.repeat(2000)}`, timestamp: `t${n}` })
/** The tail window [from, to): rows from..to-1, stamped with the version the host would give it. */
async function tail(from: number, to: number, start = from): Promise<KeptOnDisk> {
  const head = { k: 'rows' as const, meta: { windowStart: { byte: start * 1000 } } }
  const rows = Array.from({ length: to - from }, (_, i) => row(from + i))
  return { version: await versionOfRows(head as never, rows as never), chars: JSON.stringify(rows).length, wire: { ...head, rows } as never }
}
/** Test data: the same window with rows that are almost all CJK (three bytes a character on disk). */
async function cjkTail(from: number, to: number): Promise<KeptOnDisk> {
  const head = { k: 'rows' as const }
  const rows = Array.from({ length: to - from }, (_, i) => ({ role: 'assistant', text: `${from + i} ${'\u65e5\u672c\u8a9e'.repeat(500)}`, timestamp: `t${from + i}` }))
  return { version: await versionOfRows(head, rows as never), chars: JSON.stringify(rows).length, wire: { ...head, rows } as never }
}
/** An answer of rows beside a value (a reader's `{ messages, ...rest }`). */
async function withValue(from: number, to: number, value: Record<string, unknown>): Promise<KeptOnDisk> {
  const head = { k: 'with' as const, value }
  const rows = Array.from({ length: to - from }, (_, i) => row(from + i))
  return { version: await versionOfRows(head as never, rows as never), chars: JSON.stringify(rows).length, wire: { ...head, rows } as never }
}
const written = () => diskWritesSince().filter((r) => r.kind.endsWith('.jsonl')).reduce((n, r) => n + r.bytes, 0)
/** Write what waits, as the timer would. */
async function write(copy: KeptOnDisk): Promise<number> {
  const before = written()
  saveKeptAnswer(HOST, KEY, copy)
  await flushKeptAnswers()
  return written() - before
}
/** This server restarts: the new process knows nothing of the files. */
const restart = () => _resetKeptAnswersForTesting()
const rowsOf = (copy: { wire: unknown } | null) => (copy?.wire as { rows: unknown[] }).rows

beforeEach(async () => { await fsp.mkdir(WALNUT_HOME as string, { recursive: true }); await _resetKeptAnswersForTesting({ files: true }); _resetDiskWritesForTesting() })
afterEach(async () => { vi.restoreAllMocks(); await _resetKeptAnswersForTesting({ files: true }); await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true }) })

describe('a kept host answer that changed is appended to its file', () => {
  it('a tail that slid costs its new rows, and the answer read back is the newest, row for row', async () => {
    const first = await tail(0, 100)
    const whole = await write(first)
    expect(whole).toBeGreaterThan(200_000)
    const ino = fs.statSync(theFile()).ino
    // Ten rows gone at the front, twelve new at the end.
    const second = await tail(10, 112)
    const step = await write(second)
    expect(step).toBeLessThan(whole * 0.2)
    expect(step).toBeGreaterThan(12 * 2000)
    // Appended: the same file, as many bytes larger as were counted.
    expect(fs.statSync(theFile()).ino).toBe(ino)
    expect(fs.statSync(theFile()).size).toBe(whole + step)
    // A second step on the first.
    const third = await tail(15, 120)
    expect(await write(third)).toBeLessThan(whole * 0.2)
    await restart()
    const back = await loadKeptAnswer(HOST, KEY)
    expect(back?.version).toBe(third.version)
    expect(back?.chars).toBe(third.chars)
    expect(back?.wire).toEqual(third.wire)
    // The process that read it back appends to it too.
    const fourth = await tail(20, 125)
    expect(await write(fourth)).toBeLessThan(whole * 0.2)
    expect(fs.statSync(theFile()).ino).toBe(ino)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(fourth.wire)
  })

  it('a change of the head alone (the transcript grew, the rows did not) is a few hundred bytes', async () => {
    const whole = await write(await tail(0, 100))
    const moved = await tail(0, 100, 7)
    const step = await write(moved)
    expect(step).toBeLessThan(600)
    expect(step).toBeGreaterThan(0)
    await restart()
    const back = await loadKeptAnswer(HOST, KEY)
    expect(back?.version).toBe(moved.version)
    expect(back?.wire).toEqual(moved.wire)
    expect(fs.statSync(theFile()).size).toBe(whole + step)
  })

  it('a first row cut differently and rows changed at the end are still a step; rows with nothing in common are written whole', async () => {
    const first = await tail(0, 100)
    const whole = await write(first)
    const ino = fs.statSync(theFile()).ino
    // The window's first row is cut differently, and the last row (a turn still streaming) changed.
    const cut = await tail(5, 105)
    const rows = [...rowsOf(cut)] as Array<{ text: string }>
    rows[0] = { ...rows[0]!, text: 'cut differently' }
    rows[rows.length - 1] = { ...rows[rows.length - 1]!, text: 'now finished' }
    const head = { k: 'rows' as const }
    const changed: KeptOnDisk = { version: await versionOfRows(head, rows as never), chars: cut.chars, wire: { ...head, rows } as never }
    expect(await write(changed)).toBeLessThan(whole * 0.2)
    expect(fs.statSync(theFile()).ino).toBe(ino)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(changed.wire)
    // Another window altogether: nothing to keep.
    const other = await tail(500, 600)
    expect(await write(other)).toBeGreaterThan(whole * 0.9)
    expect(fs.statSync(theFile()).ino).not.toBe(ino)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(other.wire)
  })

  it('a file that grew past its limit is written whole, and its dead rows go', async () => {
    const whole = await write(await tail(0, 100))
    let from = 0
    let wholeWrites = 0
    let total = 0
    let last: KeptOnDisk | undefined
    // Thirty slides of a sixth of the window each: what the live tails do between two polls.
    for (let i = 0; i < 30; i++) {
      from += 17
      last = await tail(from, from + 100)
      const cost = await write(last)
      total += cost
      if (cost > whole * 0.9) wholeWrites += 1
      expect(fs.statSync(theFile()).size).toBeLessThanOrEqual(whole * KEPT_FILE_MAX_RATIO * 1.05)
    }
    expect(wholeWrites).toBeGreaterThanOrEqual(3)
    expect(wholeWrites).toBeLessThanOrEqual(7)
    // The thirty changes cost under four tenths of thirty whole files.
    expect(total).toBeLessThan(30 * whole * 0.4)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(last!.wire)
  })

  it('a step cut short by a crash leaves the answer above it, and the next write is whole', async () => {
    const first = await tail(0, 100)
    const whole = await write(first)
    const second = await tail(10, 112)
    await write(second)
    const third = await tail(20, 124)
    await write(third)
    // The crash: the last step's final rows never reached the file, or its last row only in part
    // (as many lines as the step names, the last one cut).
    const text = fs.readFileSync(theFile(), 'utf8')
    for (const cut of [100, 1500, 2100, 3000]) {
      const got = await decodeKept(text.slice(0, text.length - cut), HOST, KEY)
      expect(got?.copy.version, `cut ${cut}`).toBe(second.version)
      expect(got?.clean, `cut ${cut}`).toBe(false)
    }
    fs.writeFileSync(theFile(), text.slice(0, text.length - 100))
    await restart()
    const back = await loadKeptAnswer(HOST, KEY)
    expect(back?.version).toBe(second.version)
    expect(back?.wire).toEqual(second.wire)
    // Nothing is appended after the torn lines.
    const ino = fs.statSync(theFile()).ino
    const fourth = await tail(30, 130)
    expect(await write(fourth)).toBeGreaterThan(whole * 0.9)
    expect(fs.statSync(theFile()).ino).not.toBe(ino)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(fourth.wire)
  })

  it('a file another process changed is not appended to', async () => {
    const whole = await write(await tail(0, 100))
    // Another server of this Walnut (a start beside a stop) appended its own step.
    fs.appendFileSync(theFile(), '{"s":1,"base":"someone-else"}\n')
    const next = await tail(10, 112)
    expect(await write(next)).toBeGreaterThan(whole * 0.9)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(next.wire)
  })

  it('rows that are not the version they are stamped with are never read back, with steps or without', async () => {
    await write(await tail(0, 100))
    await write(await tail(10, 112))
    const file = theFile()
    const text = fs.readFileSync(file, 'utf8')
    // One character of a kept row changed on disk.
    fs.writeFileSync(file, text.replace('row 50 ', 'row 5O '))
    await restart()
    expect(await loadKeptAnswer(HOST, KEY)).toBeNull()
    expect(fs.existsSync(file)).toBe(false)
  })

  it('rows that are almost all CJK are appended too: the limits count bytes, as the file does', async () => {
    const whole = await write(await cjkTail(0, 100))
    // About 4.5 KB a row on disk, 1.5 K characters.
    expect(whole).toBeGreaterThan(400_000)
    const ino = fs.statSync(theFile()).ino
    let last: KeptOnDisk | undefined
    for (let i = 1; i <= 4; i++) {
      last = await cjkTail(i * 10, 100 + i * 12)
      expect(await write(last)).toBeLessThan(whole * 0.2)
    }
    expect(fs.statSync(theFile()).ino).toBe(ino)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(last!.wire)
  })

  it('an answer of rows beside a value goes through a step, its value with it', async () => {
    const whole = await write(await withValue(0, 100, { total: 100, more: false }))
    const next = await withValue(10, 112, { total: 112, more: true })
    expect(await write(next)).toBeLessThan(whole * 0.2)
    await restart()
    const back = await loadKeptAnswer(HOST, KEY)
    expect(back?.version).toBe(next.version)
    expect(back?.wire).toEqual(next.wire)
  })

  it('a file that went away between the check and the append comes back whole, never as a step with no header', async () => {
    const whole = await write(await tail(0, 100))
    const file = theFile()
    // The prune (or a forget) removes the file just as the step is about to be appended.
    const open = vi.spyOn(fsp, 'open').mockImplementationOnce(async (...args: Parameters<typeof fsp.open>) => {
      fs.unlinkSync(file)
      open.mockRestore()
      return fsp.open(...args)
    })
    const next = await tail(10, 112)
    expect(await write(next)).toBeGreaterThan(whole * 0.9)
    expect(JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]!)).toMatchObject({ f: 1, version: next.version, rows: 102 })
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(next.wire)
  })

  it('an append that fails is written whole', async () => {
    const whole = await write(await tail(0, 100))
    const ino = fs.statSync(theFile()).ino
    vi.spyOn(fsp, 'open').mockImplementationOnce(async () => { throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }) })
    const next = await tail(10, 112)
    expect(await write(next)).toBeGreaterThan(whole * 0.9)
    expect(fs.statSync(theFile()).ino).not.toBe(ino)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(next.wire)
  })

  it('a file whose last line has no newline after it is read, and not appended to', async () => {
    const first = await tail(0, 100)
    const whole = await write(first)
    const file = theFile()
    const text = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, text.slice(0, -1))
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(first.wire)
    const ino = fs.statSync(file).ino
    const next = await tail(10, 112)
    expect(await write(next)).toBeGreaterThan(whole * 0.9)
    expect(fs.statSync(file).ino).not.toBe(ino)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(next.wire)
  })

  it('a step of another answer after a whole step: the answer above it is read, and the next write is whole', async () => {
    const whole = await write(await tail(0, 100))
    const second = await tail(10, 112)
    await write(second)
    // Another process appended a step on a version this file never held, with rows of its own.
    fs.appendFileSync(theFile(), `${JSON.stringify({ s: 1, base: 'someone-else', version: 'v', chars: 9, head: { k: 'rows' }, from: 0, keep: 1, lead: 0, add: 1 })}\n${JSON.stringify(row(999))}\n`)
    await restart()
    const back = await loadKeptAnswer(HOST, KEY)
    expect(back?.version).toBe(second.version)
    expect(back?.wire).toEqual(second.wire)
    const next = await tail(20, 124)
    expect(await write(next)).toBeGreaterThan(whole * 0.9)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(next.wire)
  })

  it('a step whose numbers do not fit the file (rows it keeps or adds that are not there) is not followed', async () => {
    const first = await tail(0, 3)
    const { text } = await encodeKept(HOST, KEY, first)
    const step = (o: Record<string, unknown>) => `${JSON.stringify({ s: 1, base: first.version, version: 'v2', chars: 9, head: { k: 'rows' }, from: 0, keep: 3, lead: 0, add: 0, ...o })}\n`
    for (const bad of [{ from: 2, keep: 2 }, { keep: 0 }, { add: 1 }, { lead: -1 }, { keep: 1.5 }, { head: { k: 'v' } }, { version: 7 }, { s: 2 }]) {
      const got = await decodeKept(`${text}${step(bad)}`, HOST, KEY)
      expect(got?.copy.version).toBe(first.version)
      expect(got?.clean).toBe(false)
    }
  })

  it('a value after rows, then rows again: each is the whole file', async () => {
    const whole = await write(await tail(0, 100))
    const json = JSON.stringify({ text: 'one' })
    const value: KeptOnDisk = { version: versionOfValueJson(json), chars: json.length, wire: { k: 'v', value: { text: 'one' } } }
    expect(await write(value)).toBeLessThan(600)
    expect(fs.readFileSync(theFile(), 'utf8').split('\n').length).toBe(2)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(value.wire)
    const rows = await tail(10, 112)
    expect(await write(rows)).toBeGreaterThan(whole * 0.9)
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual(rows.wire)
  })

  it('the rows kept for appending are on the memory ledger, and go with their file', async () => {
    const holder = () => readMemoryHolders().find((h) => h.name === 'host-history.kept-file-rows')!
    expect(holder()).toBeDefined()
    await write(await tail(0, 100))
    expect(holder().entries).toBe(1)
    expect(holder().bytes).toBe(100 * 8)
    await write(await tail(10, 112))
    expect(holder().bytes).toBe(102 * 8)
    await restart()
    expect(holder().entries).toBe(0)
    expect(holder().bytes).toBe(0)
  })

  // A whole history is kept on disk up to the host's 32 MiB ceiling: tens of thousands of rows.
  it('a file of more rows than a quarter of the ledger is not kept for appending, so the polled tails\' rows stay', async () => {
    const holder = () => readMemoryHolders().find((h) => h.name === 'host-history.kept-file-rows')!
    await write(await tail(0, 100))
    expect(holder().entries).toBe(1)
    const head = { k: 'rows' as const }
    const rows = Array.from({ length: KEPT_FILE_ROWS_MAX / 4 + 1 }, (_, i) => ({ role: 'user', text: `r${i}`, timestamp: `t${i}` }))
    saveKeptAnswer(HOST, 'sid-2\u0000readSessionHistory\u0000[null]', { version: await versionOfRows(head, rows as never), chars: JSON.stringify(rows).length, wire: { ...head, rows } as never })
    await flushKeptAnswers()
    expect(fs.readdirSync(dir()).filter((n) => n.endsWith('.jsonl')).length).toBe(2)
    expect(holder().entries).toBe(1)
    expect(holder().bytes).toBe(100 * 8)
  })

  it('a file with no step is the text an older build wrote and reads: a header naming its rows, then one row a line', async () => {
    const copy = await tail(0, 3)
    const { text, append } = await encodeKept(HOST, KEY, copy)
    expect(append).toBe(false)
    const lines = text.split('\n')
    expect(lines.pop()).toBe('')
    expect(JSON.parse(lines[0]!)).toEqual({ f: 1, host: HOST, key: KEY, version: copy.version, chars: copy.chars, head: { k: 'rows', meta: { windowStart: { byte: 0 } } }, rows: 3 })
    expect(lines.slice(1).map((l) => JSON.parse(l))).toEqual(rowsOf(copy))
    // And one with a step has more lines than its header names: an older build drops it and asks whole.
    const held = (await decodeKept(text, HOST, KEY))!
    const next = await encodeKept(HOST, KEY, await tail(1, 5), { version: copy.version, hashes: held.hashes!, bytes: Buffer.byteLength(text) })
    expect(next.append).toBe(true)
    expect(`${text}${next.text}`.split('\n').length - 2).toBeGreaterThan(3)
  })
})
