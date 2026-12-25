/**
 * Loaded by real/mac/prepare.sh under the sandbox, with the run's environment: the modules machine-server.ts imports must load
 * on this machine (a Linux install's node_modules on a Mac), and SQLite must be Walnut's own library the stage packed
 * (real/mac/stage-sqlite.ts), not Apple's. Loading opens no port and starts nothing. Then a database FILE in the run's temp folder,
 * as B's own are (WAL, a second connection reading beside the writer, closed and opened again): run 6960f5 could not open the two
 * databases of the new home, which a database in memory does not show.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database, { sqliteLibrary, sqliteLibraryProblem } from '../../src/lib/sqlite.js'
import { loadedSqliteRefusal, STAGE_SQLITE_DIR } from './real/mac/stage-sqlite.js'
import { removeTreeSync } from '../../src/utils/remove-tree.js'

await import('../../src/web/server.js')
await import('./machine-ops.js')
const library = sqliteLibrary()
const mem = new Database(':memory:')
const version = String((mem.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v)
const options = (mem.prepare('PRAGMA compile_options').all() as Array<{ compile_options: string }>).map((r) => r.compile_options)
mem.close()
const refused = loadedSqliteRefusal(process.platform, library, version, options, sqliteLibraryProblem(), path.resolve(import.meta.dirname, '../..', STAGE_SQLITE_DIR, 'libsqlite3.dylib'))
if (refused) { console.error(`mac-load-check: ${refused}`); process.exit(1) }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-check-'))
try {
  const file = path.join(dir, 'check.db')
  const read = (d: InstanceType<typeof Database>) => (d.prepare('SELECT v FROM t ORDER BY id').all() as Array<{ v: string }>).map((r) => r.v).join(',')
  const writer = new Database(file)
  const mode = writer.pragma('journal_mode = WAL', { simple: true })
  if (mode !== 'wal') throw new Error(`the journal mode is ${JSON.stringify(mode)}, not wal`)
  writer.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t (v) VALUES ('a')")
  const reader = new Database(file)
  writer.exec("INSERT INTO t (v) VALUES ('b')")
  const beside = read(reader)
  reader.close()
  writer.close()
  const again = new Database(file)
  const after = read(again)
  again.close()
  if (beside !== 'a,b' || after !== 'a,b') throw new Error(`read ${JSON.stringify(beside)} beside the writer and ${JSON.stringify(after)} after reopening, not a,b`)
  console.log('sqlite file: ok')
} catch (e) {
  console.error(`mac-load-check: a SQLite database file under ${dir}: ${e instanceof Error ? e.message : String(e)}`)
  process.exitCode = 1
} finally { removeTreeSync(dir) }
if (process.exitCode) process.exit(1)
console.log('loaded')
process.exit(0)
