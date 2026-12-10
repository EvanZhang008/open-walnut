/**
 * Loaded by real/mac/prepare.sh under the sandbox, with the run's environment: the modules machine-server.ts imports must load
 * on this machine (a Linux install's node_modules on a Mac), and SQLite must be Walnut's own library the stage packed
 * (real/mac/stage-sqlite.ts), not Apple's. Loading opens no port and starts nothing.
 */
import path from 'node:path'
import { sqliteLibrary, sqliteLibraryProblem } from '../../src/lib/sqlite.js'
import { loadedSqliteRefusal, STAGE_SQLITE_DIR } from './real/mac/stage-sqlite.js'

await import('../../src/web/server.js')
await import('./machine-ops.js')
const refused = loadedSqliteRefusal(process.platform, sqliteLibrary(), sqliteLibraryProblem(), path.resolve(import.meta.dirname, '../..', STAGE_SQLITE_DIR, 'libsqlite3.dylib'))
if (refused) { console.error(`mac-load-check: ${refused}`); process.exit(1) }
console.log('loaded')
process.exit(0)
