/**
 * The Done check's reads are gathered in memory and written into the thread check's file in one
 * write (src/core/org/thread-audit-store.ts noteDoneReads, flushDoneReads).
 *
 * 2026-12-09, on a day the server wrote 89 GiB to disk: each read at a turn's end bumped a counter
 * by writing the whole 3.3 MB file again, 15 writes and 49 MiB in ten minutes. A read now writes
 * nothing; the counts a person reads still hold it; the gathered reads go into the file with its
 * next change (a pass), else in one write DONE_FLUSH_MS after the first of them, and at the
 * server's stop. 2026-12-10: a write of their own every five minutes was still two of the file's
 * three writes (3.4 MB each) in ten minutes, so they ride the pass's write and wait 30 minutes.
 */
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-audit-done-flush'))

import { noteDoneRead, type DoneCard } from '../../../src/core/org/done-has-result.js'
import {
  DONE_FLUSH_MS, _forgetDoneReadsForTesting, auditFilePath, countsView, dayOf, emptyNode, flushDoneReads, noteDoneReads, readAudit, recordPass,
  updateAudit, zeroKinds, type AuditFile,
} from '../../../src/core/org/thread-audit-store.js'

const NOW = Date.now()
const onDisk = (): AuditFile => JSON.parse(fs.readFileSync(auditFilePath(), 'utf8')) as AuditFile
/** A write replaces the file (a rename): the same inode is a file nobody wrote. */
const inode = () => fs.statSync(auditFilePath()).ino
const totals = async (task?: string) => countsView(await readAudit(), { days: 1, ...(task ? { task } : {}) }, NOW).totals

beforeEach(async () => {
  _forgetDoneReadsForTesting()
  fs.rmSync(auditFilePath(), { recursive: true, force: true })
  await updateAudit((cur) => ({ ...cur, nodes: { nA: emptyNode() } }))
})
afterEach(() => _forgetDoneReadsForTesting())

describe('the Done check\'s reads between writes', () => {
  it('a read writes nothing, and the counts read hold it at once', async () => {
    const before = inode()
    noteDoneReads('nA', ['result', 'none'], 1_200, NOW)
    noteDoneReads('nA', ['handed'], 300, NOW, { late: true })
    noteDoneReads('nB', ['none'], 5_000, NOW, { timedOut: true })
    expect(inode()).toBe(before)
    expect(onDisk().days).toEqual({})
    expect(await totals()).toMatchObject({ done: { result: 1, none: 2, handed: 1 }, doneMs: 6_500, doneLate: 1, doneTimedOut: 1 })
    expect(await totals('nB')).toMatchObject({ done: { none: 1 }, doneMs: 5_000, doneTimedOut: 1 })
    // The nodes are the file's own: only the day rows are a copy.
    expect((await readAudit()).nodes.nA).toEqual(emptyNode())
  })

  it('the flush puts every gathered read in the file in one write, counted once', async () => {
    noteDoneReads('nA', ['result', 'none'], 1_200, NOW)
    noteDoneReads('nA', ['handed'], 300, NOW, { late: true })
    noteDoneReads('nB', ['none'], 5_000, NOW, { timedOut: true })
    const before = inode()
    await flushDoneReads()
    expect(inode()).not.toBe(before)
    const day = onDisk().days[dayOf(NOW)]
    expect(day.nA).toMatchObject({ done: { result: 1, none: 1, handed: 1 }, doneMs: 1_500, doneLate: 1 })
    expect(day.nB).toMatchObject({ done: { none: 1 }, doneMs: 5_000, doneTimedOut: 1 })
    expect(await totals()).toMatchObject({ done: { result: 1, none: 2, handed: 1 }, doneMs: 6_500, doneLate: 1, doneTimedOut: 1 })
    // Nothing waits now: a second flush writes nothing.
    const after = inode()
    await flushDoneReads()
    expect(inode()).toBe(after)
  })

  it('one timer of DONE_FLUSH_MS is armed for all the reads of its window, and its firing writes them', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout')
    let armed: Array<[() => void, number]>
    try {
      noteDoneReads('nA', ['result'], 100, NOW)
      noteDoneReads('nA', ['result'], 100, NOW)
      noteDoneReads('nB', ['none'], 100, NOW)
      armed = timers.mock.calls.filter((c) => c[1] === DONE_FLUSH_MS).map((c) => [c[0] as () => void, Number(c[1])])
    } finally {
      timers.mockRestore()
    }
    expect(DONE_FLUSH_MS).toBe(30 * 60_000)
    expect(armed).toHaveLength(1)
    armed[0][0]()
    await vi.waitFor(() => expect(onDisk().days[dayOf(NOW)]?.nA?.done).toEqual({ result: 2 }))
    expect(onDisk().days[dayOf(NOW)].nB.done).toEqual({ none: 1 })
  })

  it('a pass written while reads wait takes them along: one write holds both, and none of their own follows', async () => {
    for (let n = 0; n < 20; n++) noteDoneReads('nA', ['result'], 35, NOW)
    noteDoneReads('nB', ['none'], 300, NOW)
    const before = inode()
    await updateAudit((cur) => recordPass(cur, 'nA', emptyNode(), { found: [], reported: [], fixed: zeroKinds(), calls: 2, callMs: 900 }, NOW))
    const written = inode()
    expect(written).not.toBe(before)
    expect(onDisk().days[dayOf(NOW)].nA).toMatchObject({ passes: 1, calls: 2, callMs: 900, done: { result: 20 }, doneMs: 700 })
    expect(onDisk().days[dayOf(NOW)].nB).toMatchObject({ done: { none: 1 }, doneMs: 300 })
    // Counted once, in the file and in what a person reads.
    expect(await totals('nA')).toMatchObject({ passes: 1, calls: 2, done: { result: 20 }, doneMs: 700 })
    // Nothing waits: the flush (the timer's, the stop's) writes nothing.
    await flushDoneReads(true)
    expect(inode()).toBe(written)
  })

  it('a change that leaves the file as read writes nothing, and the reads wait for the next write', async () => {
    noteDoneReads('nA', ['result'], 700, NOW)
    const before = inode()
    await updateAudit((cur) => cur)
    expect(inode()).toBe(before)
    expect(onDisk().days).toEqual({})
    expect(await totals('nA')).toMatchObject({ done: { result: 1 }, doneMs: 700 })
    await flushDoneReads()
    expect(onDisk().days[dayOf(NOW)].nA).toMatchObject({ done: { result: 1 }, doneMs: 700 })
  })

  it('a pass whose write fails keeps the reads it took, in front of the ones noted meanwhile', async () => {
    noteDoneReads('nA', ['result'], 700, NOW)
    fs.rmSync(auditFilePath())
    fs.mkdirSync(auditFilePath())
    fs.writeFileSync(`${auditFilePath()}/in-the-way`, 'x')
    await expect(updateAudit((cur) => recordPass(cur, 'nA', emptyNode(), { found: [], reported: [], fixed: zeroKinds(), calls: 0, callMs: 0 }, NOW))).rejects.toThrow()
    noteDoneReads('nA', ['none'], 300, NOW)
    fs.rmSync(auditFilePath(), { recursive: true })
    await flushDoneReads()
    expect(onDisk().days[dayOf(NOW)].nA).toMatchObject({ done: { result: 1, none: 1 }, doneMs: 1_000 })
  })

  it('a flush whose write fails keeps the reads for the next one', async () => {
    noteDoneReads('nA', ['result'], 700, NOW)
    // A directory where the file belongs: the write's rename is refused.
    fs.rmSync(auditFilePath())
    fs.mkdirSync(auditFilePath())
    fs.writeFileSync(`${auditFilePath()}/in-the-way`, 'x')
    await flushDoneReads()
    noteDoneReads('nA', ['none'], 300, NOW)
    fs.rmSync(auditFilePath(), { recursive: true })
    await flushDoneReads()
    expect(onDisk().days[dayOf(NOW)].nA).toMatchObject({ done: { result: 1, none: 1 }, doneMs: 1_000 })
  })

  it('a second flush (the server\'s stop) waits for the write of the first, so the counts are on disk when it returns', async () => {
    noteDoneReads('node-a', ['result'], 12, Date.now())
    const timer = flushDoneReads()
    // The stop's flush finds nothing waiting: the timer's flush took it and is still writing.
    await flushDoneReads()
    expect(Object.values(onDisk().days)[0]?.['node-a']?.done?.result).toBe(1)
    await timer
  })

  it('under a leader switch\'s stop the timer writes nothing, and the server\'s own stop writes the counts', async () => {
    const { stopLeaderClocks, resumeLeaderClocks } = await import('../../../src/lib/leader-clocks.js')
    noteDoneReads('nA', ['result'], 700, NOW)
    stopLeaderClocks()
    try {
      await flushDoneReads()
      expect(onDisk().days).toEqual({})
      await flushDoneReads(true)
      expect(onDisk().days[dayOf(NOW)].nA).toMatchObject({ done: { result: 1 }, doneMs: 700 })
    } finally { resumeLeaderClocks() }
  })

  it('the Done check itself (noteDoneRead) counts its read without writing the file', async () => {
    const cards: DoneCard[] = [{ id: 'th-aaaaaaaaaaaa', title: 'Fence', summary: 'Done: painted' }, { id: 'th-bbbbbbbbbbbb', title: 'Gate', summary: 'ok' }]
    const keys = new Map(cards.map((c) => [c.id, `nA:${c.id}`]))
    const before = inode()
    noteDoneRead('nA', cards, keys, { verdicts: new Map([[cards[0].id, { kind: 'result', why: 'names the result' }]]), called: true, ms: 2_400 }, false)
    await vi.waitFor(async () => expect((await totals('nA')).done).toEqual({ result: 1, none: 1 }))
    expect((await totals('nA')).doneMs).toBe(2_400)
    expect(inode()).toBe(before)
    expect(onDisk().days).toEqual({})
  })
})
