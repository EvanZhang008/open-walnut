/**
 * The Organize key's record file (src/core/org/thread-audit-store.ts) is written with a gap between
 * writes. A `pass` here is any change of a node's day row, as the retired thread check made one.
 *
 * 2026-12-10: each change wrote the whole 3.4 MB file again (253 in eight hours, 14 writes and 48 MB
 * in the ten minutes after one start). A change waits in memory as the function that makes it, is
 * read at once by every reader here, and the file is written at most once every AUDIT_WRITE_GAP_MS
 * and at the server's stop, with the changes applied to the file as it is then.
 */
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-audit-writes'))

import {
  AUDIT_WRITE_GAP_MS, _resetAuditWritesForTesting, auditFilePath, dayOf, emptyNode, flushAuditWrites, readAudit, updateAudit, type AuditFile,
} from '../../../src/core/org/thread-audit-store.js'

const NOW = Date.now()
const onDisk = (): AuditFile => JSON.parse(fs.readFileSync(auditFilePath(), 'utf8')) as AuditFile
const inode = (): number => fs.statSync(auditFilePath()).ino
type Row = { passes: number; calls: number }
const rowOf = (v: unknown): Row => ({ passes: 0, calls: 0, ...(v as Partial<Row> | undefined) })
/** The counts a reader gets, of one node or of all. */
async function totals(node?: string): Promise<Row> {
  const rows = Object.values((await readAudit()).days).flatMap((d) => Object.entries(d)).filter(([id]) => !node || id === node).map(([, r]) => rowOf(r))
  return rows.reduce((a, r) => ({ passes: a.passes + r.passes, calls: a.calls + r.calls }), { passes: 0, calls: 0 })
}
/** A change of a node's day row: a pass counted with its model calls. */
const pass = (node: string, calls = 0) => (cur: AuditFile): AuditFile => {
  const day = dayOf(NOW)
  const row = rowOf(cur.days[day]?.[node])
  return { ...cur, days: { ...cur.days, [day]: { ...cur.days[day], [node]: { ...row, passes: row.passes + 1, calls: row.calls + calls } } } }
}

beforeEach(async () => {
  _resetAuditWritesForTesting()
  fs.rmSync(auditFilePath(), { recursive: true, force: true })
  await updateAudit((cur) => ({ ...cur, nodes: { nA: emptyNode() } }))
})
afterEach(() => _resetAuditWritesForTesting())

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

  it('a change whose write fails waits on, is still read, and goes in with the next write', async () => {
    fs.rmSync(auditFilePath())
    fs.mkdirSync(auditFilePath())
    fs.writeFileSync(`${auditFilePath()}/in-the-way`, 'x')
    await updateAudit(pass('nA', 1))
    // The write is refused: a directory stands where the file belongs.
    await flushAuditWrites()
    expect(await totals('nA')).toMatchObject({ passes: 1, calls: 1 })
    await updateAudit(pass('nA', 2))
    fs.rmSync(auditFilePath(), { recursive: true })
    await flushAuditWrites()
    expect(onDisk().days[dayOf(NOW)].nA).toMatchObject({ passes: 2, calls: 3 })
    expect(await totals('nA')).toMatchObject({ passes: 2, calls: 3 })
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
      await flushAuditWrites(true)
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
    expect(step.slice(0, step.indexOf('budgetMs'))).toContain('flushAuditWrites(true)')
  })
})

