/**
 * Older builds of the native macOS helpers (core/helper-build.ts) under the data home's cache: a
 * version bump builds a new program beside the old one, and nothing removed the old ones.
 *
 * The newest built version and the one before it stay: the release before this one asks for that
 * one, and an update can be taken back. A version no server asks for goes, with its plist and
 * hash, unless its program runs (a server of the older release may still hold it).
 *
 * The calendar helper alone is also READ from an older version: macOS keeps the Calendars
 * permission with the program it was given to, so an old one may be the only one that can read the
 * calendar (calendar/sources/eventkit.ts findGrantedOlderHelper), and no build makes it again. Its
 * old versions go only once the current one holds that permission itself.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import type { Removed } from '../lib/folder-limit.js'
import { execFile } from '../lib/spawn-off-thread.js'
import { psProgram } from '../utils/ps-program.js'

const HELPER_FILE = /^(walnut-[a-z]+)-v(\d+)(?:\.plist|\.srchash|\.tmp-\d+)?$/
const CALENDAR = 'walnut-calendar'
/** The newest version and the one before it. */
const KEPT_VERSIONS = 2

export interface HelperDeps {
  dir?: string
  platform?: string
  /** The command lines running now; null when they could not be read (then nothing goes). */
  running?: () => Promise<string | null>
  /** Whether the current calendar route holds the Calendars permission; it never prompts. */
  calendarGranted?: () => Promise<boolean>
}

const psArgs = (): Promise<string | null> => new Promise((resolve) => {
  execFile(psProgram(), ['-axww', '-o', 'args='], { timeout: 15_000, maxBuffer: 16 << 20 }, (err, out) => resolve(err ? null : String(out)))
})

async function currentCalendarGranted(): Promise<boolean> {
  const { calendarAuthStatus } = await import('./calendar/sources/eventkit.js')
  return (await calendarAuthStatus()) === 'granted'
}

export async function removeOldHelpers(d: HelperDeps = {}): Promise<Removed> {
  const out: Removed = { files: 0, bytes: 0 }
  if ((d.platform ?? process.platform) !== 'darwin') return out
  const dir = d.dir ?? path.join(WALNUT_HOME, 'cache')
  const files: Array<{ file: string; program: string; name: string; version: number; size: number }> = []
  for (const entry of await fsp.readdir(dir).catch(() => [] as string[])) {
    const m = HELPER_FILE.exec(entry)
    const file = path.join(dir, entry)
    const st = m && await fsp.lstat(file).catch(() => null)
    if (m && st && st.isFile()) files.push({ file, program: path.join(dir, `${m[1]}-v${m[2]}`), name: m[1]!, version: Number(m[2]), size: st.size })
  }
  const old = files.filter((f) => {
    const built = files.filter((o) => o.name === f.name && o.file === o.program).map((o) => o.version).sort((a, b) => b - a)
    return built.length >= KEPT_VERSIONS && f.version < built[KEPT_VERSIONS - 1]!
  })
  if (old.length === 0) return out
  const running = await (d.running ?? psArgs)()
  if (running === null) return out
  const calendarToo = old.some((f) => f.name === CALENDAR) && await (d.calendarGranted ?? currentCalendarGranted)().catch(() => false)
  for (const f of old) {
    if (running.includes(f.program) || (f.name === CALENDAR && !calendarToo)) continue
    try {
      await fsp.unlink(f.file)
      out.files++
      out.bytes += f.size
    } catch { /* gone, or the next round's */ }
  }
  return out
}
