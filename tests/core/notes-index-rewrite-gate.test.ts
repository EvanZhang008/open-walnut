/**
 * The writers of the notes index while its file is written anew (src/core/notes-index.ts
 * rewriteNotesIndex, which holds the index's file lock for the whole of it).
 *
 *   - A writer that stood in the file lock's line when the rewrite took it, and was turned away by the
 *     line's 10 s, writes once the rewrite ends. It used to give up, and the note's row stayed old.
 *   - A writer turned away with no rewrite between fails as before.
 *
 * Real: the notes index and its rewrite. Mocked: constants; the file lock's line, which turns one writer
 * away the way a 10 s wait does.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-notes-rewrite-gate'))
const line = vi.hoisted(() => ({ turnAway: null as null | (() => Promise<void>) }))
vi.mock('../../src/utils/file-lock.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/file-lock.js')>()
  return {
    ...real,
    withFileLock: (async (file: string, fn: () => Promise<unknown>, ...rest: []) => {
      const away = line.turnAway
      if (away) {
        line.turnAway = null
        await away()
        throw new real.FileLockTimeoutError(`${file}.lock`, 10_000)
      }
      return real.withFileLock(file, fn, ...rest)
    }) as typeof real.withFileLock,
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { FileLockTimeoutError } from '../../src/utils/file-lock.js'
import { closeNotesIndexDb, getIndexMeta, getNotesIndexDb, rewriteNotesIndex, setIndexMeta, withNotesIndexWrite } from '../../src/core/notes-index.js'

beforeEach(async () => { closeNotesIndexDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }); getNotesIndexDb() })
afterEach(() => { line.turnAway = null; closeNotesIndexDb() })

it('a writer the rewrite kept out of the line writes after it', async () => {
  let rewrite: Promise<boolean | null> | null = null
  line.turnAway = async () => { rewrite = rewriteNotesIndex(); await Promise.resolve() }
  await withNotesIndexWrite(async () => { setIndexMeta('probe', 'kept') })
  expect(await rewrite).toBe(true)
  expect(getIndexMeta('probe')).toBe('kept')
})

it('a writer turned away with no rewrite between fails', async () => {
  line.turnAway = async () => {}
  await expect(withNotesIndexWrite(async () => { setIndexMeta('probe', 'lost') })).rejects.toBeInstanceOf(FileLockTimeoutError)
  expect(getIndexMeta('probe')).toBeNull()
})
