/**
 * The last part of an index build, which resolves every link again against the finished notes table
 * (notes-index.ts reresolveAllEdges), never holds the server's loop for long: each link reads the whole
 * notes table, and the pass took every link of the vault in one synchronous transaction, so a vault of
 * a few thousand linked notes answered nobody for seconds at the end of its first build (2026-12-26).
 * It goes in short steps now, and gives the index's file lock back every few of them, so a note saved
 * meanwhile gets its turn too, and it ends with the edges the one long pass gave. A lock it waits for in
 * vain is asked for again: one busy holder does not fail a build at its last part.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-notes-links-settle'))
/** How many asks for a lock time out before one is given (each stands for a wait of 10 s), and how often a lock was given. */
const lock = vi.hoisted(() => ({ refuse: 0, refused: 0, given: 0 }))
vi.mock('../../src/utils/file-lock.js', async (orig) => {
  const real = await orig<typeof import('../../src/utils/file-lock.js')>()
  return {
    ...real,
    withFileLock: (async (file: string, fn: () => Promise<unknown>, opts?: { timeoutMs?: number }) => {
      if (lock.refuse > 0) { lock.refuse -= 1; lock.refused += 1; throw new real.FileLockTimeoutError(file, 10_000) }
      return real.withFileLock(file, () => { lock.given += 1; return fn() }, opts)
    }) as typeof real.withFileLock,
  }
})

import path from 'node:path'
import { NOTES_DIR, WALNUT_HOME } from '../../src/constants.js'
import * as ni from '../../src/core/notes-index.js'
import { reconcileNoteNow, settleAllLinks } from '../../src/core/notes-indexer.js'
import { FileLockTimeoutError, withFileLock } from '../../src/utils/file-lock.js'
import { longestLoopHold } from '../helpers/loop-sqlite-verdict.js'

const NOTES = 1_500
const LINKS = 3
/**
 * The loop's CPU between two turns, at most: one step (8 ms of links and one link more), with room for a
 * slower core. The one long pass held it for the whole of its time, seconds on this vault.
 */
const CPU_HOLD_MS = 60
/**
 * How many times the pass may take the lock again past a save that waits for it. One is what the free
 * time between two turns gives; a pass that took it back at once kept a save out for turn after turn,
 * until the save gave up. Counted in turns, for a busy machine makes a turn longer, not the queue.
 */
const TURNS_PAST_A_SAVE = 5

const unresolveAll = () => ni.getNotesIndexDb()!.exec(`UPDATE links SET dst_id=NULL, status='unresolved', candidates=NULL`)
const edges = () => ni.getNotesIndexDb()!.prepare('SELECT src_id, dst_name, dst_id, status, candidates FROM links ORDER BY src_id, dst_name').all()

beforeAll(async () => {
  const writes: ni.NoteWrite[] = []
  for (let i = 0; i < NOTES; i++) {
    const names = [`Note ${(i * 7 + 1) % NOTES}`, `Nowhere ${i}`, i % 2 ? 'Twin' : `Areas/f${(i + 5) % 40}/note-${(i + 5) % NOTES}`]
    writes.push({
      note: {
        id: `n${i}`, path: `Areas/f${i % 40}/note-${i}.md`, title: i < 2 ? 'Twin' : `Note ${i}`, content_hash: `h${i}`, body: `Body of note ${i}`,
        frontmatter: `id: n${i}`, created: '2026-01-01', modified: '2026-01-01T00:00:00.000Z', size: 40, headings: '',
      },
      // As a build leaves them: no link knows its note yet.
      links: names.slice(0, LINKS).map((dstName) => ({ dstId: null, dstName, status: 'unresolved' as const, context: '' })),
      tags: [],
    } as unknown as ni.NoteWrite)
  }
  for (let i = 0; i < writes.length; i += 200) ni.upsertNotes(writes.slice(i, i + 200))
  ni.getNotesIndexDb()!.exec(`UPDATE links SET dst_id=NULL, status='unresolved', candidates=NULL`)
}, 120_000)

afterAll(async () => {
  ni.closeNotesIndexDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('the links of a finished build', () => {
  it('are resolved in short steps, with room for a save meanwhile', async () => {
    expect(edges()).toHaveLength(NOTES * LINKS)
    let running = true
    let saves = 0
    let mostTurns = 0
    // What a save does: it takes the index's lock for a write of its own.
    const saver = (async () => {
      while (running) {
        const before = lock.given
        await withFileLock(ni.NOTES_INDEX_PATH, async () => { saves += 1; mostTurns = Math.max(mostTurns, lock.given - before - 1) })
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    })()
    const { cpuHoldMs, longest } = await longestLoopHold(async () => {
      // One pass, and more on a fast machine: a save kept out for all of it was kept out for more turns than it may be.
      const from = lock.given
      do { await settleAllLinks() } while (lock.given - from - saves <= 2 * TURNS_PAST_A_SAVE)
    })
    const savedMeanwhile = saves
    running = false
    await saver
    expect(cpuHoldMs, `the longest turn: ${JSON.stringify(longest)}`).toBeLessThan(CPU_HOLD_MS)
    expect(mostTurns, 'turns of the pass that a save waiting for the lock was kept out for').toBeLessThanOrEqual(TURNS_PAST_A_SAVE)
    expect(savedMeanwhile, 'saves that got the lock while the links were resolved').toBeGreaterThan(1)

    const rows = edges() as Array<{ src_id: string; dst_name: string; dst_id: string | null; status: string; candidates: string | null }>
    const of = (src: string) => Object.fromEntries(rows.filter((r) => r.src_id === src).map((r) => [r.dst_name.split(/[ /]/)[0], [r.status, r.dst_id, r.candidates]]))
    expect(of('n10')).toEqual({ Note: ['resolved', 'n71', null], Nowhere: ['unresolved', null, null], Areas: ['resolved', 'n15', null] })
    expect(of('n11').Twin).toEqual(['ambiguous', null, JSON.stringify(['n0', 'n1'])])
    // The whole pass again changes nothing, and the unnamed form (no lock, the merge's) gives the same.
    await ni.reresolveAllEdges()
    expect(edges()).toEqual(rows)
  }, 240_000)

  it('are right for a note saved, and one deleted, between two turns of the pass', async () => {
    unresolveAll()
    const relOf = (i: number) => `Areas/f${i % 40}/note-${i}.md`
    const saved = 1200
    const gone = 1300
    await fs.mkdir(path.dirname(path.join(NOTES_DIR, relOf(saved))), { recursive: true })
    await fs.writeFile(path.join(NOTES_DIR, relOf(saved)), `---\nid: n${saved}\n---\n# Note ${saved}\nSee [[Note 3]], [[Twin]] and [[Nowhere at all]].\n`)
    let turns = 0
    await ni.reresolveAllEdges(async (steps) => {
      turns += 1
      if (turns === 2) {
        await reconcileNoteNow(relOf(saved))
        ni.deleteNoteByPath(relOf(gone))
      }
      await steps()
    })
    expect(turns).toBeGreaterThanOrEqual(2)
    const rows = edges() as Array<{ src_id: string; dst_name: string; dst_id: string | null; status: string }>
    const of = (src: string) => rows.filter((r) => r.src_id === src).map((r) => [r.dst_name, r.status, r.dst_id])
    expect(of(`n${saved}`)).toEqual([['Note 3', 'resolved', 'n3'], ['Nowhere at all', 'unresolved', null], ['Twin', 'ambiguous', null]])
    expect(of(`n${gone}`), 'links written back for a note that is gone').toEqual([])
    const toGone = rows.filter((r) => r.dst_name === `Note ${gone}`)
    expect(toGone.length).toBeGreaterThan(0)
    expect(rows.filter((r) => r.dst_id === `n${gone}`), 'links that still point at it').toEqual([])
    // The pass over the table as it stands now has nothing left to change.
    await ni.reresolveAllEdges()
    expect(edges()).toEqual(rows)
  }, 120_000)

  it('ask again for a lock that timed out, and give up after some tries', async () => {
    unresolveAll()
    Object.assign(lock, { refuse: 3, refused: 0 })
    await settleAllLinks()
    expect(lock.refused).toBe(3)
    expect((edges() as Array<{ status: string }>).filter((e) => e.status === 'resolved').length).toBeGreaterThan(NOTES)
    Object.assign(lock, { refuse: 1_000, refused: 0 })
    await expect(settleAllLinks()).rejects.toBeInstanceOf(FileLockTimeoutError)
    expect(lock.refused).toBe(6)
    lock.refuse = 0
  }, 120_000)

  it('stop part way when the server stops', async () => {
    const settled = () => (edges() as Array<{ status: string }>).filter((e) => e.status !== 'unresolved').length
    // What a whole pass settles: "part way" is less than that, on a machine of any speed.
    unresolveAll()
    await ni.reresolveAllEdges()
    const whole = settled()
    unresolveAll()
    // The pass asks between two steps whether to go on: told to stop at its third ask, it has done two steps.
    let turns = 0
    let asked = 0
    await ni.reresolveAllEdges(async (steps) => { turns += 1; await steps() }, () => (asked += 1) > 2)
    expect(turns).toBe(1)
    expect(settled()).toBeGreaterThan(0)
    expect(settled()).toBeLessThan(whole)
  })
})
