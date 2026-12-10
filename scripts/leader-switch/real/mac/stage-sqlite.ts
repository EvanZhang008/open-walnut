/**
 * Walnut's own SQLite on the Mac rehearsal's B. bun on macOS loads Apple's SQLite unless src/lib/sqlite.ts finds
 * vendor/sqlite/darwin/libsqlite3.dylib (scripts/build-sqlite-dylib.mjs builds it, on a Mac only); production carries it, a stage
 * made on Linux had none, and run 6960f5's B ran on Apple's build, which refuses what Walnut's allows. So the stage packs the library
 * (make-mac-stage.ts refuses to pack without a current one) and prepare.sh proves B loads it (mac-load-check.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { SQLITE_VERSION, wantedStamp } from '../../../build-sqlite-dylib.mjs'

/** Where the library and its stamp sit under a package root: where src/lib/sqlite.ts builtSqliteLibrary() looks. */
export const STAGE_SQLITE_DIR = path.join('vendor', 'sqlite', 'darwin')
export const STAGE_SQLITE_FILES = ['libsqlite3.dylib', 'stamp.json'] as const

/**
 * Compile options of the pinned build (scripts/build-sqlite-dylib.mjs DEFINES, as PRAGMA compile_options names them) the Mac side
 * checks. Only names SQLite lists (read from the 3.53.4 build's own bytes; it lists no DEFAULT_FOREIGN_KEYS, for one).
 */
export const LOADED_OPTIONS = ['DEFAULT_WAL_SYNCHRONOUS=1', 'ENABLE_FTS5', 'THREADSAFE=2'] as const

/** A universal Mach-O file (the build makes arm64 and x86_64 in one) starts with this magic, big-endian. */
const FAT_MAGIC = 0xcafebabe
/** The arm64 CPU type in a universal file's architecture table. */
const CPU_ARM64 = 0x0100000c

/**
 * Why `dir` (holding libsqlite3.dylib and stamp.json) is no library to pack, or null: a file missing, a stamp other than the
 * pinned build's (scripts/build-sqlite-dylib.mjs wantedStamp: version, source hash, defines, archs), a file that is not a
 * universal Mach-O library holding arm64, or one that does not carry the pinned version (a stamp copied beside another build).
 * The Mac side checks the version the loaded library reports (loadedSqliteRefusal).
 */
export function sqliteStageRefusal(dir: string): string | null {
  const lib = path.join(dir, 'libsqlite3.dylib')
  const stamp = path.join(dir, 'stamp.json')
  const build = `build it on a Mac with \`bun scripts/build-sqlite-dylib.mjs\` and pass its vendor/sqlite/darwin folder as --sqlite (now ${dir})`
  for (const f of [lib, stamp]) if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return `no ${f}: ${build}`
  let got: unknown
  try { got = JSON.parse(fs.readFileSync(stamp, 'utf8')) } catch { return `${stamp} is not JSON: ${build}` }
  if (JSON.stringify(got) !== JSON.stringify(wantedStamp())) return `${stamp} is not the pinned build's (SQLite ${wantedStamp().version}, scripts/build-sqlite-dylib.mjs): ${build}`
  const fd = fs.openSync(lib, 'r')
  const head = Buffer.alloc(4096)
  let got4k = 0
  try { got4k = fs.readSync(fd, head, 0, head.length, 0) } finally { fs.closeSync(fd) }
  if (got4k < 8 || head.readUInt32BE(0) !== FAT_MAGIC) return `${lib} is not a universal Mach-O library: ${build}`
  const n = head.readUInt32BE(4)
  const cpus = Array.from({ length: Math.min(n, 16) }, (_, i) => 8 + i * 20 + 4 <= got4k ? head.readUInt32BE(8 + i * 20) : -1)
  if (!cpus.includes(CPU_ARM64)) return `${lib} holds no arm64 code: ${build}`
  // The version array ends in NUL; what comes before it need not be one (another constant's last byte), only no digit or dot.
  const carries = new RegExp(`(?<![0-9.])${SQLITE_VERSION.replace(/\./g, '\\.')}\0`)
  if (!carries.test(fs.readFileSync(lib).toString('latin1'))) return `${lib} does not carry SQLite ${SQLITE_VERSION}: ${build}`
  return null
}

/**
 * Why B, on a Mac, would not run on Walnut's own SQLite, or null: `library` is what src/lib/sqlite.ts sqliteLibrary() says the
 * process loaded, `version` and `options` what that library's sqlite_version() and PRAGMA compile_options answer, `want` the
 * packed file under the run's code. Off macOS there is nothing to load (bun carries its own).
 */
export function loadedSqliteRefusal(platform: string, library: string, version: string, options: readonly string[], problem: string | null, want: string): string | null {
  if (platform !== 'darwin') return null
  const real = (p: string) => { try { return fs.realpathSync(p) } catch { return p } }
  if (library === 'system' || real(library) !== real(want)) return `SQLite is ${library}, not Walnut's own ${want}${problem ? `: ${problem}` : ''}`
  if (version !== SQLITE_VERSION) return `SQLite ${want} is version ${version}, not the pinned ${SQLITE_VERSION}`
  const missing = LOADED_OPTIONS.filter((o) => !options.includes(o))
  if (missing.length) return `SQLite ${want} lacks the pinned build's ${missing.join(', ')} (PRAGMA compile_options)`
  return null
}

/**
 * The tar arguments of dist.tgz: the web build and the darwin daemon from the checkout (no Linux daemons, no source maps), and
 * the library's folder from `sqliteStage` (a folder holding vendor/sqlite/darwin), so both unpack into <root>/code.
 */
export const distTarArgs = (repo: string, sqliteStage: string): string[] =>
  ['-c', '-C', repo, '--exclude=*.map', '--exclude=dist/daemon-binaries/daemon-linux-*', '--exclude=dist/daemon-binaries/dtach-linux-*', 'dist', '-C', sqliteStage, STAGE_SQLITE_DIR.split(path.sep)[0]]
