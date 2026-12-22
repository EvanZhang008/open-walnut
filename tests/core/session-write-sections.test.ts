/**
 * The write sections counted per label (src/core/session-db.ts "Write sections counted per label"):
 * one log line of totals, "session-db: write sections", every 10 min and at closeDb, with every label
 * that ran and every section of it. Against a real store in a temp home:
 *  - per label, the line's n is the number of sections that ran, on the free path and after a wait for the lock;
 *  - a section inside a caller's transaction is counted as nested, with no BEGIN or COMMIT of its own;
 *  - a section that gives up waiting for the lock is counted as gaveUp;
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
const FIELDS = ['label', 'n', 'stmtMs', 'stmtMaxMs', 'beginMs', 'commitMs', 'commitMaxMs', 'lockWaits', 'lockWaitMs', 'gaveUp', 'nested']

type Section = Record<string, number | string>
/** The write-sections lines the spy saw, each as its meta. */
function lines(info: ReturnType<typeof vi.spyOn>): Array<{ perMs: number; sections: Section[] }> {
  return info.mock.calls.filter((c) => c[0] === MESSAGE).map((c) => c[1] as { perMs: number; sections: Section[] })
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
    expect(entry(info, 'test.count-a')).toMatchObject({ n: 7, lockWaits: 0, gaveUp: 0, nested: 0 })
    expect(entry(info, 'test.count-b')).toMatchObject({ n: 3, lockWaits: 0, gaveUp: 0, nested: 0 })
    const w = entry(info, 'test.count-waited')!
    expect(w).toMatchObject({ n: 1, lockWaits: 1, gaveUp: 0, nested: 0 })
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
    expect(entry(info, 'test.outer')).toMatchObject({ n: 1, nested: 0 })
    expect(entry(info, 'test.inner')).toMatchObject({ n: 1, nested: 1, beginMs: 0, commitMs: 0, commitMaxMs: 0, lockWaits: 0 })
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
    expect(entry(info, 'test.gave-up')).toMatchObject({ n: 1, gaveUp: 1, lockWaits: 0, stmtMs: 0, commitMs: 0 })
  }, 30_000)

  it('the line holds labels and numbers only', () => {
    sessionDb.transactionWhenFree('test.shape', write('shape'))
    sessionDb.transactionWhenFree('tracker.update-record', write('real label'))
    sessionDb._reportWriteSectionsForTesting()
    const all = lines(info)
    expect(all).toHaveLength(1)
    const line = all[0]
    expect(Object.keys(line!).sort()).toEqual(['perMs', 'sections'])
    expect(Number.isFinite(line!.perMs)).toBe(true)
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
