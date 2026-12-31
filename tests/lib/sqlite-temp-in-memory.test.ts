/**
 * A sort or a temporary table past SQLite's page cache goes to a temporary file unless the connection
 * says memory. Such a file is written, never named in the log and gone at once, so a new connection
 * without the setting shows only as disk writes nobody can explain.
 *  - every database opened through src/lib/sqlite.ts has it;
 *  - so has every worker source that opens one itself, but those in ON_DISK, each with its reason.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from '../../src/lib/sqlite.js'
import { keptReader, readOffThread } from '../../src/lib/sqlite-read-worker.js'
import { loadSources } from '../helpers/source-files.js'

const MEMORY = 2
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-temp-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** Connections a worker source opens itself and leaves at SQLite's own choice: how many, and why. */
const ON_DISK: Record<string, [number, string]> = {
  'src/core/backup/sqlite-mirror.ts': [1, 'sets it in its own words, after its journal settings'],
  'src/core/sqlite-wal-checkpoint.ts': [2, 'checkpoints only: no sort, no temporary table'],
  'src/core/standby/sqlite-pin.ts': [1, 'holds a snapshot for a copy: no sort, no temporary table'],
  'src/lib/sqlite-clean-copy.ts': [2, 'VACUUM INTO: a whole database'],
  'src/lib/sqlite-late-index.ts': [1, 'CREATE INDEX: a whole index of a large table'],
  'src/lib/sqlite-vacuum.ts': [1, 'VACUUM: a whole database'],
  'src/lib/sqlite.ts': [2, 'VACUUM INTO and integrity_check'],
}

describe('sorts and temporary tables stay in memory', () => {
  it('on every connection of the one opener, read-only too', () => {
    const file = path.join(dir, 'a.sqlite')
    const db = new Database(file)
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)')
    const back = new Database(file, { readonly: true })
    expect([db.pragma('temp_store', { simple: true }), back.pragma('temp_store', { simple: true })]).toEqual([MEMORY, MEMORY])
    back.close(); db.close()
  })

  it('on the workers that read off the loop', async () => {
    const db = new Database(path.join(dir, 'b.sqlite'))
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)')
    const [rows] = await readOffThread(db, [{ sql: 'PRAGMA temp_store' }])
    expect(rows).toEqual([{ temp_store: MEMORY }])
    db.close()
  })

  it('in every worker source that opens a file itself, or it is listed with why not', async () => {
    const sources = await loadSources(path.resolve(import.meta.dirname, '../..'), ['src'])
    const without: Record<string, number> = {}
    for (const rel of sources.files) {
      // A worker's source is a raw string. One given the opener's own driver has the setting from there.
      const workers = [...sources.code(rel).matchAll(/String\.raw`((?:\\.|[^`\\])*)`/g)].map((m) => m[1]!).filter((w) => !w.includes('require(workerData.driver)'))
      const count = (word: string) => workers.reduce((n, w) => n + w.split(word).length - 1, 0)
      const left = count('new Database(') - count("db.exec('${TEMP_IN_MEMORY}')")
      if (left) without[rel] = left
    }
    expect(without).toEqual(Object.fromEntries(Object.entries(ON_DISK).map(([rel, [n]]) => [rel, n])))
  })
})
