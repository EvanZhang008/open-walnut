/**
 * A build of the notes index that keeps failing is tried again less and less often.
 *
 * Every try clears the index and reads every note, and an open page asks for its backlinks and tags again
 * for as long as they have no answer: with a cause that lasts (a full disk) a fixed pause made that a
 * rebuild every half minute for as long as a page was open.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-notes-index-retry-pause'))
const disk = vi.hoisted(() => ({ full: true, builds: [] as number[] }))
vi.mock('../../src/core/notes-index.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/notes-index.js')>()
  return {
    ...real,
    // The first write of every build.
    clearAll: () => {
      disk.builds.push(Date.now() / 1_000)
      if (disk.full) throw new Error('the disk is full (test)')
      real.clearAll()
    },
  }
})

import { NOTES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { closeNotesIndexDb } from '../../src/core/notes-index.js'
import { notesIndexBuilt, notesIndexerIdle, rebuildIndex, resetNotesIndexer, settleNotesIndexer } from '../../src/core/notes-indexer.js'

let clock = 0
beforeEach(async () => {
  vi.stubEnv('WALNUT_DISABLE_SEARCH', '1')
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(NOTES_DIR, { recursive: true })
  await fs.writeFile(`${NOTES_DIR}/garden.md`, '# Garden\n')
  clock = 0
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  resetNotesIndexer()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await settleNotesIndexer()
  closeNotesIndexDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

/** An open page: it asks every 30 s of the test's clock until `until` (in seconds). */
async function askUntil(until: number): Promise<void> {
  while (clock / 1_000 < until) {
    clock += 30_000
    await notesIndexBuilt(Infinity).catch(() => {})
  }
}

it('the pause doubles up to ten minutes, and starts over after a whole build or one that was asked for', async () => {
  await expect(rebuildIndex()).rejects.toThrow('the disk is full')
  await askUntil(3_600)
  expect(disk.builds, 'when a build ran, in seconds').toEqual([0, 30, 60, 120, 210, 390, 720, 1_320, 1_920, 2_520, 3_120])

  // Asked for by hand: tried at once, and the pause after it is the short one again.
  await expect(rebuildIndex()).rejects.toThrow('the disk is full')
  await askUntil(3_630)
  expect(disk.builds.slice(-2)).toEqual([3_600, 3_630])

  disk.full = false
  await askUntil(3_690)
  await expect(notesIndexBuilt()).resolves.toBeUndefined()
  await notesIndexerIdle() // its search pass too
  disk.full = true
  disk.builds.length = 0
  await expect(rebuildIndex()).rejects.toThrow('the disk is full')
  await askUntil(3_720)
  expect(disk.builds).toEqual([3_690, 3_720])
})
