/**
 * Walnut's own SQLite on the Mac rehearsal's B. bun on macOS loads Apple's SQLite unless src/lib/sqlite.ts finds
 * vendor/sqlite/darwin/libsqlite3.dylib (scripts/build-sqlite-dylib.mjs builds it, on a Mac only); production carries it, a stage
 * made on Linux had none, and run 6960f5's B ran on Apple's build, which refuses what Walnut's allows. So the stage packs the library
 * (make-mac-stage.ts refuses to pack without a current one) and prepare.sh proves B loads it (mac-load-check.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { wantedStamp } from '../../../build-sqlite-dylib.mjs'

/** Where the library and its stamp sit under a package root: where src/lib/sqlite.ts builtSqliteLibrary() looks. */
export const STAGE_SQLITE_DIR = path.join('vendor', 'sqlite', 'darwin')
export const STAGE_SQLITE_FILES = ['libsqlite3.dylib', 'stamp.json'] as const

/** A universal Mach-O file (the build makes arm64 and x86_64 in one) starts with this magic, big-endian. */
const FAT_MAGIC = 0xcafebabe
/** The arm64 CPU type in a universal file's architecture table. */
const CPU_ARM64 = 0x0100000c

/**
 * Why `dir` (holding libsqlite3.dylib and stamp.json) is no library to pack, or null: a file missing, a stamp other than the
 * pinned build's (scripts/build-sqlite-dylib.mjs wantedStamp: version, source hash, defines, archs), or a file that is not a
 * universal Mach-O library holding arm64.
 */
export function sqliteStageRefusal(dir: string): string | null {
  const lib = path.join(dir, 'libsqlite3.dylib')
  const stamp = path.join(dir, 'stamp.json')
  const build = 'build it on a Mac with `bun scripts/build-sqlite-dylib.mjs` and copy vendor/sqlite/darwin here'
  for (const f of [lib, stamp]) if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return `no ${f}: ${build}`
  let got: unknown
  try { got = JSON.parse(fs.readFileSync(stamp, 'utf8')) } catch { return `${stamp} is not JSON: ${build}` }
  if (JSON.stringify(got) !== JSON.stringify(wantedStamp())) return `${stamp} is not the pinned build's (SQLite ${wantedStamp().version}, scripts/build-sqlite-dylib.mjs): ${build}`
  const head = fs.readFileSync(lib).subarray(0, 4096)
  if (head.length < 8 || head.readUInt32BE(0) !== FAT_MAGIC) return `${lib} is not a universal Mach-O library: ${build}`
  const n = head.readUInt32BE(4)
  const cpus = Array.from({ length: Math.min(n, 16) }, (_, i) => 8 + i * 20 + 4 <= head.length ? head.readUInt32BE(8 + i * 20) : -1)
  if (!cpus.includes(CPU_ARM64)) return `${lib} holds no arm64 code: ${build}`
  return null
}

/**
 * Why B, on a Mac, would not run on Walnut's own SQLite, or null: `library` is what src/lib/sqlite.ts sqliteLibrary() says the
 * process loaded, `want` the packed file under the run's code. Off macOS there is nothing to load (bun carries its own).
 */
export function loadedSqliteRefusal(platform: string, library: string, problem: string | null, want: string): string | null {
  if (platform !== 'darwin') return null
  const real = (p: string) => { try { return fs.realpathSync(p) } catch { return p } }
  if (library === 'system' || real(library) !== real(want)) return `SQLite is ${library}, not Walnut's own ${want}${problem ? `: ${problem}` : ''}`
  return null
}
