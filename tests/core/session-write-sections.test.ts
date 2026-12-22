/**
 * The write sections counted per label (src/core/session-db.ts "Write sections counted per label"):
 * one log line of totals, "session-db: write sections", every 10 min and at closeDb, with every label
 * that ran and every section of it. Against a real store in a temp home:
 *  - per label, the line's n is the number of sections that ran, on the free path and after a wait for the lock;
 *  - a section inside a caller's transaction is counted as nested, with no BEGIN or COMMIT of its own;
 *  - a section that gives up waiting for the lock is counted as gaveUpBusy, one the store's close stops as
 *    gaveUpClosed, on the close's own line; a wait that ends after a line is on the next one, with no n;
 *  - a nested section's statements are its nestedMs too (its parent's stmtMs takes them in);
 *  - the line holds labels and numbers only;
 *  - the labels it keeps numbers for from the start are the literal labels of src/ (the label ratchet's scan).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { holdWriteLock } from '../helpers/session-write-lock-holder.js'
import { LABEL, literalLabels, scanTree } from '../helpers/session-write-labels-scan.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-write-sections'))

import { WALNUT_HOME } from '../../src/constants.js'
import type { Database as DatabaseType } from '../../src/lib/sqlite.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import * as sessionDb from '../../src/core/session-db.js'
import { log } from '../../src/logging/index.js'

const ROOT = path.resolve(__dirname, '../..')
const SID = '44444444-4444-4444-8444-444444444444'
const MESSAGE = 'session-db: write sections'
const FIELDS = ['label', 'n', 'stmtMs', 'stmtMaxMs', 'beginMs', 'commitMs', 'commitMaxMs', 'lockWaits', 'lockWaitMs', 'gaveUpBusy', 'gaveUpClosed', 'nested', 'nestedMs']

type Section = Record<string, number | string>
type Line = { pid: number; perMs: number; sections: Section[] }
/** The write-sections lines the spy saw, each as its meta. */
function lines(info: ReturnType<typeof vi.spyOn>): Line[] {
  return info.mock.calls.filter((c) => c[0] === MESSAGE).map((c) => c[1] as Line)
}
/** The one line's entry for `label`. */
function entry(info: ReturnType<typeof vi.spyOn>, label: string): Section | undefined {
  const all = lines(info)
  expect(all).toHaveLength(1)
  return all[0]!.sections.find((s) => s.label === label)
}

const write = (title: string) => (h: DatabaseType) => {
  h.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run(title, SID)
}

describe('session write sections counted per label', () => {
  let info: ReturnType<typeof vi.spyOn>
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    sessionDb.closeDb()
    _resetSessionTrackerForTesting()
    sessionDb._setSessionLockBudgetForTesting(null)
    // One pass per section, whatever the run sets (tests/setup/section-rerun.ts): these cases count sections.
    sessionDb._setSectionRerunForTesting(null)
    await createSessionRecord(SID, '', 'proj', undefined, { title: 'before' })
    sessionDb._resetWriteSectionsForTesting()
    info = vi.spyOn(log.session, 'info')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    sessionDb.closeDb()
    sessionDb._setSessionLockBudgetForTesting(null)
  })

  it('reports every 10 minutes', () => {
    expect(sessionDb.WRITE_SECTIONS_REPORT_MS).toBe(10 * 60_000)
  })

  it('counts each label\'s sections, on the free path and after a wait for the lock', async () => {
    for (let i = 0; i < 7; i++) expect(sessionDb.transactionWhenFree('test.count-a', write(`a${i}`))).not.toBeInstanceOf(Promise)
    for (let i = 0; i < 3; i++) sessionDb.transactionWhenFree('test.count-b', write(`b${i}`))
    const holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
    const waited = sessionDb.transactionWhenFree('test.count-waited', write('waited'))
    expect(waited).toBeInstanceOf(Promise)
    await holder.release()
    await waited
    sessionDb._reportWriteSectionsForTesting()
    expect(entry(info, 'test.count-a')).toMatchObject({ n: 7, lockWaits: 0, gaveUpBusy: 0, gaveUpClosed: 0, nested: 0 })
    expect(entry(info, 'test.count-b')).toMatchObject({ n: 3, lockWaits: 0, gaveUpBusy: 0, gaveUpClosed: 0, nested: 0 })
    const w = entry(info, 'test.count-waited')!
    expect(w).toMatchObject({ n: 1, lockWaits: 1, gaveUpBusy: 0, gaveUpClosed: 0, nested: 0 })
    expect(w.lockWaitMs as number).toBeGreaterThan(0)
    for (const label of ['test.count-a', 'test.count-b', 'test.count-waited']) {
      const e = entry(info, label)!
      // Each ran its statements and its COMMIT on this thread.
      expect(e.stmtMs as number).toBeGreaterThan(0)
      expect(e.commitMs as number).toBeGreaterThan(0)
      expect(e.stmtMaxMs as number).toBeLessThanOrEqual(e.stmtMs as number)
      expect(e.commitMaxMs as number).toBeLessThanOrEqual(e.commitMs as number)
    }
  }, 30_000)

  it('a line is made of the sections since the last one, and closeDb writes one', () => {
    sessionDb.transactionWhenFree('test.since', write('one'))
    sessionDb._reportWriteSectionsForTesting()
    sessionDb.transactionWhenFree('test.since', write('two'))
    sessionDb.transactionWhenFree('test.since', write('three'))
    sessionDb.closeDb()
    const all = lines(info)
    expect(all.map((l) => l.sections.find((s) => s.label === 'test.since')?.n)).toEqual([1, 2])
    // A label that did not run since the last line is not on the next one.
    sessionDb._reportWriteSectionsForTesting()
    expect(lines(info)).toHaveLength(2)
  })

  it('counts a section inside a caller\'s transaction as nested, with no BEGIN or COMMIT of its own', () => {
    sessionDb.transactionWhenFree('test.outer', (h) => {
      write('outer')(h)
      sessionDb.transactionWhenFree('test.inner', write('inner'))
    })
    sessionDb._reportWriteSectionsForTesting()
    expect(entry(info, 'test.outer')).toMatchObject({ n: 1, nested: 0, nestedMs: 0 })
    const inner = entry(info, 'test.inner')!
    expect(inner).toMatchObject({ n: 1, nested: 1, beginMs: 0, commitMs: 0, commitMaxMs: 0, lockWaits: 0 })
    // All of the inner section's statements ran nested, inside the outer one's (whose stmtMs takes them in).
    expect(inner.nestedMs as number).toBeGreaterThan(0)
    expect(inner.nestedMs).toBe(inner.stmtMs)
    expect(entry(info, 'test.outer')!.stmtMs as number).toBeGreaterThanOrEqual(inner.stmtMs as number)
  })

  it('counts a section that gave up waiting for the lock', async () => {
    sessionDb._setSessionLockBudgetForTesting(80)
    const holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
    try {
      await expect(sessionDb.transactionWhenFree('test.gave-up', write('never'))).rejects.toMatchObject({ code: 'SQLITE_BUSY' })
    } finally {
      await holder.release()
    }
    sessionDb._reportWriteSectionsForTesting()
    // The lock stayed held past the budget: contention, not a close.
    expect(entry(info, 'test.gave-up')).toMatchObject({ n: 1, gaveUpBusy: 1, gaveUpClosed: 0, lockWaits: 0, stmtMs: 0, commitMs: 0 })
  }, 30_000)

  it('a wait that began before a line and gave up after it is on the next line, though the label did not start again', async () => {
    sessionDb._setSessionLockBudgetForTesting(300)
    const holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
    let gaveUp: Promise<unknown>
    try {
      const waiting = sessionDb.transactionWhenFree('test.across', write('never'))
      expect(waiting).toBeInstanceOf(Promise)
      gaveUp = expect(waiting).rejects.toMatchObject({ code: 'SQLITE_BUSY' })
      // The line while it waits: it started, nothing else yet.
      sessionDb._reportWriteSectionsForTesting()
      await gaveUp
    } finally {
      await holder.release()
    }
    // Another label runs, so the next line has something of its own as well.
    sessionDb.transactionWhenFree('test.other', write('other'))
    sessionDb._reportWriteSectionsForTesting()
    const all = lines(info)
    expect(all).toHaveLength(2)
    expect(all[0]!.sections.find((s) => s.label === 'test.across')).toMatchObject({ n: 1, gaveUpBusy: 0 })
    expect(all[1]!.sections.find((s) => s.label === 'test.across')).toMatchObject({ n: 0, gaveUpBusy: 1, gaveUpClosed: 0 })
  }, 30_000)

  it('a write the store\'s close stops is counted on the close\'s own line, as gaveUpClosed, once', async () => {
    const holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
    try {
      const waiting = sessionDb.transactionWhenFree('test.closed', write('never'))
      expect(waiting).toBeInstanceOf(Promise)
      const stopped = expect(waiting).rejects.toMatchObject({ code: 'SESSION_DB_CLOSED' })
      sessionDb.closeDb()
      // The close's line has it, before the write itself sees the close on its next try.
      const all = lines(info)
      expect(all).toHaveLength(1)
      expect(all[0]!.sections.find((s) => s.label === 'test.closed')).toMatchObject({ n: 1, gaveUpClosed: 1, gaveUpBusy: 0, lockWaits: 0 })
      await stopped
    } finally {
      await holder.release()
    }
    // Not counted again when it gives up.
    sessionDb._reportWriteSectionsForTesting()
    expect(lines(info).flatMap((l) => l.sections).filter((s) => s.label === 'test.closed')).toHaveLength(1)
  }, 30_000)

  it('the line holds labels and numbers only', () => {
    sessionDb.transactionWhenFree('test.shape', write('shape'))
    sessionDb.transactionWhenFree('tracker.update-record', write('real label'))
    sessionDb._reportWriteSectionsForTesting()
    const all = lines(info)
    expect(all).toHaveLength(1)
    const line = all[0]
    expect(Object.keys(line!).sort()).toEqual(['perMs', 'pid', 'sections'])
    expect(Number.isFinite(line!.perMs)).toBe(true)
    // The writing process: another one that opens the store writes to the same day's log.
    expect(line!.pid).toBe(process.pid)
    expect(line!.sections.length).toBeGreaterThanOrEqual(2)
    for (const s of line!.sections) {
      expect(Object.keys(s).sort()).toEqual([...FIELDS].sort())
      expect(s.label).toMatch(LABEL)
      for (const k of FIELDS.slice(1)) expect(Number.isFinite(s[k])).toBe(true)
    }
  })

  it('keeps numbers from the start for exactly the literal labels of src/', () => {
    const inSrc = new Set([...literalLabels(scanTree(ROOT)), sessionDb.UNLABELLED_SECTION])
    expect(new Set((sessionDb as { WRITE_SECTION_LABELS?: readonly string[] }).WRITE_SECTION_LABELS ?? [])).toEqual(inSrc)
    // The 18 sections stage 2 moves are among them.
    expect(inSrc.has('tracker.apply-host-channel-batch')).toBe(true)
    expect(inSrc.has('prompt-jobs.pass-batch')).toBe(true)
  })
})
