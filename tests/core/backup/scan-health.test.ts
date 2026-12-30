/**
 * The cloud backup skips the top-level health/ folder: it is excluded
 * from the raw scan AND from the sqlite snapshot pass (findCanonicalSqlite would
 * otherwise pick up a database in it as "canonical data" and snapshot it to S3).
 * Only the top-level folder is excluded: a folder of the same name inside notes/
 * is ordinary content and is backed up.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { EXCLUDED_DIRS, findCanonicalSqlite, isExcluded, scanDataDir } from '../../../src/core/backup/scan.js'
import { CONFIG_HISTORY_DIR_NAME } from '../../../src/core/config-history.js'

/** Top-level folder name that the backup scan excludes. */
const EXCLUDED_DIR = 'health'
/** Invented sqlite file inside the excluded folder; the path is relative to the temporary test root. */
const STORE_DB = `${EXCLUDED_DIR}/oven-timer.sqlite`
/** A note whose parent folder only shares its name with the store's folder. */
const SAME_NAME_NOTE = `notes/garden/${path.posix.dirname(STORE_DB)}/seed-list.md`

let root: string

beforeEach(async () => {
  root = path.join(os.tmpdir(), `walnut-backup-health-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  await fsp.mkdir(root, { recursive: true })
})

afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
})

const write = async (rel: string, content = 'x'): Promise<void> => {
  const abs = path.join(root, rel)
  await fsp.mkdir(path.dirname(abs), { recursive: true })
  await fsp.writeFile(abs, content)
}

describe('backup excludes the top-level health/ folder', () => {
  it('health/ is an excluded directory for every file in it', () => {
    expect(EXCLUDED_DIRS.has('health')).toBe(true)
    for (const rel of [STORE_DB, `${STORE_DB}-wal`, `${STORE_DB}-shm`]) {
      expect(isExcluded(rel), rel).toBe(true)
    }
    expect(isExcluded(SAME_NAME_NOTE)).toBe(false)
  })

  it('neither the raw scan nor the sqlite snapshot pass picks it up', async () => {
    await write(STORE_DB)
    await write(`${STORE_DB}-wal`)
    await write('sessions.sqlite')
    await write(SAME_NAME_NOTE)
    expect(await findCanonicalSqlite(root)).toEqual(['sessions.sqlite'])
    const scanned = (await scanDataDir(root)).map((e) => e.path)
    expect(scanned).toContain(SAME_NAME_NOTE)
    expect(scanned.some((p) => p.startsWith('health/'))).toBe(false)
  })
})

describe('backup excludes the Places store', () => {
  it('places/ is excluded from the raw scan and the sqlite snapshot pass', async () => {
    expect(EXCLUDED_DIRS.has('places')).toBe(true)
    await write('places/places.sqlite')
    await write('places/places.sqlite-wal')
    await write('sessions.sqlite')
    await write('notes/library/places/returns-box.md')
    expect(await findCanonicalSqlite(root)).toEqual(['sessions.sqlite'])
    const scanned = (await scanDataDir(root)).map((e) => e.path)
    expect(scanned).toContain('notes/library/places/returns-box.md')
    expect(scanned.some((p) => p.startsWith('places/'))).toBe(false)
  })
})

describe('backup leaves out the dated copies of config.yaml', () => {
  it('config.yaml is backed up, its history folder is not', async () => {
    expect(EXCLUDED_DIRS.has(CONFIG_HISTORY_DIR_NAME)).toBe(true)
    await write('config.yaml', 'version: 1\n')
    await write(`${CONFIG_HISTORY_DIR_NAME}/config-20261114T101112.123Z-0123456789ab.yaml`, 'version: 1\n')
    const scanned = (await scanDataDir(root)).map((e) => e.path)
    expect(scanned).toContain('config.yaml')
    expect(scanned.some((p) => p.startsWith(`${CONFIG_HISTORY_DIR_NAME}/`))).toBe(false)
  })
})
