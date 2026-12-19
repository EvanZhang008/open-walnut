/**
 * The Done check's reads are gathered in memory and written into the thread check's file in one
 * write (src/core/org/thread-audit-store.ts noteDoneReads, flushDoneReads). A `pass` here is any change
 * of a node's day row, as the retired thread check made one.
 *
 * 2026-12-09, on a day the server wrote 89 GiB to disk: each read at a turn's end bumped a counter
 * by writing the whole 3.3 MB file again, 15 writes and 49 MiB in ten minutes. A read now writes
 * nothing; the counts a person reads still hold it; the gathered reads go into the file with its
 * next change (a pass), else in one write DONE_FLUSH_MS after the first of them, and at the
 * server's stop. 2026-12-10: a write of their own every five minutes was still two of the file's
 * three writes (3.4 MB each) in ten minutes, so they ride the pass's write and wait 30 minutes.
 *
 * 2026-12-10, later: the passes themselves were the file's writes (253 in eight hours, 14 writes
 * and 48 MB in the ten minutes after one start). A change now waits in memory as the function that
 * makes it, is read at once by every reader here, and the file is written at most once every
 * AUDIT_WRITE_GAP_MS and at the server's stop, with the changes applied to the file as it is then.
 */
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-audit-done-flush'))

import { noteDoneRead, type DoneCard } from '../../../src/core/org/done-has-result.js'
import {
  AUDIT_WRITE_GAP_MS, DONE_FLUSH_MS, _forgetDoneReadsForTesting, auditFilePath, dayOf, emptyNode, flushAuditWrites, flushDoneReads, noteDoneReads, readAudit,
  updateAudit, type AuditFile, type DayCounts,
} from '../../../src/core/org/thread-audit-store.js'

const NOW = Date.now()
const onDisk = (): AuditFile => JSON.parse(fs.readFileSync(auditFilePath(), 'utf8')) as AuditFile
/** A write replaces the file (a rename): the same inode is a file nobody wrote. */
const inode = () => fs.statSync(auditFilePath()).ino
/** Today's rows of one node or of all, added up (the done counts only where there are any). */
const totals = async (task?: string) => {
  const rows = Object.entries((await readAudit()).days[dayOf(NOW)] ?? {}).filter(([id]) => !task || id === task).map(([, r]) => r)
  const out: Partial<DayCounts> & { passes: number; calls: number; callMs: number } = { passes: 0, calls: 0, callMs: 0 }
  for (const r of rows) {
    out.passes += r.passes ?? 0
    out.calls += r.calls ?? 0
    out.callMs += r.callMs ?? 0
    if (r.done) { out.done = { ...out.done }; for (const [k, n] of Object.entries(r.done)) out.done[k] = (out.done[k] ?? 0) + n; out.doneMs = (out.doneMs ?? 0) + (r.doneMs ?? 0) }
    if (r.doneLate) out.doneLate = (out.doneLate ?? 0) + r.doneLate
    if (r.doneTimedOut) out.doneTimedOut = (out.doneTimedOut ?? 0) + r.doneTimedOut
  }
  return out
}
/** A change of a node's day row, as any writer of the file makes one: a pass counted with its model calls. */
const pass = (node: string, calls = 0, callMs = 0) => (cur: AuditFile): AuditFile => {
  const day = dayOf(NOW)
  const row = cur.days[day]?.[node]
  const next: DayCounts = { ...row, passes: (row?.passes ?? 0) + 1, calls: (row?.calls ?? 0) + calls, callMs: (row?.callMs ?? 0) + callMs }
  return { ...cur, days: { ...cur.days, [day]: { ...cur.days[day], [node]: next } } }
}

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
    await updateAudit(pass('nA', 2, 900))
    // The pass waits for the file's next write (the file was written a moment ago): one write holds both.
    expect(inode()).toBe(before)
    await flushAuditWrites()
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
    await updateAudit(pass('nA'))
    // The write is refused (a directory where the file belongs): the pass and the reads wait on, and are still read.
    await flushAuditWrites()
    expect(await totals('nA')).toMatchObject({ passes: 1, done: { result: 1 }, doneMs: 700 })
    noteDoneReads('nA', ['none'], 300, NOW)
    fs.rmSync(auditFilePath(), { recursive: true })
    await flushDoneReads()
    expect(onDisk().days[dayOf(NOW)].nA).toMatchObject({ passes: 1, done: { result: 1, none: 1 }, doneMs: 1_000 })
    expect(await totals('nA')).toMatchObject({ passes: 1, done: { result: 1, none: 1 }, doneMs: 1_000 })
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

describe('the file\'s changes between writes (2026-12-10)', () => {

  it('the first change after a quiet gap is written at once; the next ones wait, are read at once, and go in one write', async () => {
    // beforeEach made the first change: it is in the file.
    expect(onDisk().nodes.nA).toEqual(emptyNode())
    const before = inode()
    await updateAudit(pass('nA', 1))
    await updateAudit(pass('nB', 2))
    await updateAudit(pass('nA', 4))
    expect(inode()).toBe(before)
    expect(onDisk().days).toEqual({})
    expect(await totals('nA')).toMatchObject({ passes: 2, calls: 5 })
    await flushAuditWrites()
    const written = inode()
    expect(written).not.toBe(before)
    expect(onDisk().days[dayOf(NOW)]).toMatchObject({ nA: { passes: 2, calls: 5 }, nB: { passes: 1, calls: 2 } })
    // Counted once after the write too, and nothing more waits.
    expect(await totals()).toMatchObject({ passes: 3, calls: 7 })
    await flushAuditWrites()
    expect(inode()).toBe(written)
    expect(AUDIT_WRITE_GAP_MS).toBeGreaterThanOrEqual(5 * 60_000)
  })

  it('a change that sees the waiting ones builds on them, and a change that changes nothing does not wait', async () => {
    await updateAudit((cur) => ({ ...cur, nodes: { ...cur.nodes, nB: { ...emptyNode(), wokeAt: 'first' } } }))
    let seen: string | undefined
    await updateAudit((cur) => { seen = cur.nodes.nB?.wokeAt; return cur })
    expect(seen).toBe('first')
    const before = inode()
    await flushAuditWrites()
    expect(onDisk().nodes.nB?.wokeAt).toBe('first')
    const written = inode()
    expect(written).not.toBe(before)
    // The change that handed back the file it was given was never one: nothing more to write.
    await flushAuditWrites()
    expect(inode()).toBe(written)
  })

  it('a change made to the file from outside while changes wait is kept: the write applies them to the file as it is then', async () => {
    await updateAudit(pass('nB', 3))
    const outside = onDisk()
    // A field this release does not know: kept as it is, whoever wrote it.
    const mark = (n: unknown) => (n as { note?: string } | undefined)?.note
    outside.nodes.nC = { ...emptyNode(), note: 'written by another hand' } as never
    fs.writeFileSync(auditFilePath(), JSON.stringify(outside))
    // Read at once with what waits here on top of it.
    await vi.waitFor(async () => expect(mark((await readAudit()).nodes.nC)).toBe('written by another hand'))
    expect(await totals('nB')).toMatchObject({ passes: 1, calls: 3 })
    await flushAuditWrites()
    expect(mark(onDisk().nodes.nC)).toBe('written by another hand')
    expect(onDisk().days[dayOf(NOW)].nB).toMatchObject({ passes: 1, calls: 3 })
    expect(await totals('nB')).toMatchObject({ passes: 1, calls: 3 })
  })

  it('while a write is under way, right after another write of the file, every read still holds its changes', async () => {
    // A file changed in the last 100 ms is parsed anew at every read (json-kept.ts): which object
    // a read hands back says nothing of whether the write under way has landed.
    await updateAudit(pass('nB', 3))
    await flushAuditWrites()
    await updateAudit(pass('nB', 4))
    const write = flushAuditWrites()
    const seen: number[] = []
    for (let n = 0; n < 40; n++) seen.push((await totals('nB')).calls)
    await write
    expect(new Set(seen)).toEqual(new Set([7]))
    expect(onDisk().days[dayOf(NOW)].nB).toMatchObject({ passes: 2, calls: 7 })
    expect(await totals('nB')).toMatchObject({ passes: 2, calls: 7 })
  })

  it('the server\'s stop writes what waits, under a leader switch\'s stop too, where the gap\'s own write is not made', async () => {
    const { stopLeaderClocks, resumeLeaderClocks } = await import('../../../src/lib/leader-clocks.js')
    await updateAudit(pass('nB', 1))
    stopLeaderClocks()
    try {
      const before = inode()
      await flushAuditWrites()
      expect(inode()).toBe(before)
      expect(await totals('nB')).toMatchObject({ passes: 1 })
      await flushDoneReads(true)
      expect(onDisk().days[dayOf(NOW)].nB).toMatchObject({ passes: 1, calls: 1 })
      // A server started again in this process is held back as before: the stop's leave does not last.
      await updateAudit(pass('nB', 1))
      const after = inode()
      await flushAuditWrites()
      expect(inode()).toBe(after)
    } finally { resumeLeaderClocks() }
  })

  it('the stop\'s step in the server writes them', () => {
    const server = fs.readFileSync('src/web/server.ts', 'utf8')
    const step = server.slice(server.indexOf("shutdownStep('thread check counts'"))
    expect(step.slice(0, step.indexOf('budgetMs'))).toContain('flushDoneReads(true)')
  })
})

