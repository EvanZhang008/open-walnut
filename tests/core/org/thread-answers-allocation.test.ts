/**
 * What the thread answer reader allocates and reads on a turn end (src/core/org/thread-answers.ts
 * rowsSinceRead, run 1.5 s after each turn result of a node with a message waiting): measured in a
 * child with the collector off, so its growth is every byte allocated, garbage included
 * (tests/helpers/thread-answers-allocation-proc.ts, a made-up 24 MB transcript).
 *
 * 2026-12-15 03:19Z, the Mac: `org-thread-answers<session:result +369 MB in 498 ms`. The newest page
 * was built from the 4 MB tail window, and each older page stretched back to 200 visible rows: a page
 * of a file under the full read's ceiling read the whole file, a larger one up to four 4 MB windows,
 * though the answers need only the rows from `since` on and the start of the turn before them.
 * Measured on clouddev with this fixture (2026-12-15): quiet, before 4096 KB read and 21 to 25 MB, after
 * 512 KB and 3 MB; busy (about 12 MB of rows since `since`), before 151 MB, after 67 MB and the same
 * 1008 rows from `since` on.
 */
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const CHILD = path.join(ROOT, 'tests/helpers/thread-answers-allocation-proc.ts')

type Mode = 'quiet' | 'busy' | 'longturn'
interface Got { reads: number; readKb: number; grewMb: number; rows: number; reached: boolean; cut: boolean; firstBeforeSince: boolean; sinceRows: number; last?: string }

function runChild(home: string, mode: Mode): Promise<Got> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CHILD], {
      cwd: ROOT,
      timeout: 150_000,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        HOME: home,
        OPEN_WALNUT_HOME: path.join(home, 'walnut'),
        WALNUT_DAEMON_DIR: path.join(home, 'daemon'),
        ANS_MODE: mode,
        // The collector off: growth is allocation (as tests/core/sessions/last-turn-allocation.test.ts).
        BUN_JSC_useGC: '0',
      },
    }, (err, stdout, stderr) => {
      const last = stdout.trim().split('\n').pop() ?? ''
      if (err || !last.startsWith('{')) { reject(new Error(`child failed: ${err?.message ?? ''}\n${stderr.slice(-2000)}`)); return }
      resolve(JSON.parse(last))
    })
  })
}

async function measure(mode: Mode): Promise<Got> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `answers-alloc-${mode}-`))
  try {
    const got = await runChild(home, mode)
    console.log(`thread answers ${mode}: ${JSON.stringify(got)}`)
    return got
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

describe('the thread answer reader on a turn end', () => {
  it.skipIf(!process.versions.bun)('after a long quiet, reads the short tail only', async () => {
    const got = await measure('quiet')
    // It holds every row from `since` on (the two turns), and reaches back past it.
    expect(got.reached).toBe(true)
    expect(got.firstBeforeSince).toBe(true)
    expect(got.sinceRows).toBeGreaterThanOrEqual(8)
    expect(got.last).toMatch(/^Bed \d+ is watered/)
    expect(got.readKb, `transcript read: ${got.readKb} KB`).toBeLessThanOrEqual(QUIET_MAX_READ_KB)
    expect(got.grewMb, `allocated ${got.grewMb} MB`).toBeLessThan(QUIET_MAX_MB)
  }, 180_000)

  it.skipIf(!process.versions.bun)('paging back past the tail, reads only the windows the rows since `since` need', async () => {
    const got = await measure('busy')
    expect(got.reached).toBe(true)
    expect(got.cut).toBe(false)
    expect(got.firstBeforeSince).toBe(true)
    // 251 turns of four rows (his message, the opening words, the tool call, the reply).
    expect(got.sinceRows).toBeGreaterThanOrEqual(251 * 4)
    expect(got.readKb, `transcript read: ${got.readKb} KB`).toBeLessThanOrEqual(BUSY_MAX_READ_KB)
    // The same read in two processes: what the engine itself takes differs by up to 10 MB a process and only adds.
    const grewMb = Math.min(got.grewMb, (await measure('busy')).grewMb)
    expect(grewMb, `allocated ${grewMb} MB`).toBeLessThan(BUSY_MAX_MB)
  }, 180_000)

  it.skipIf(!process.versions.bun)('in a long tool turn whose start lies far back, reads no window past the rows a page keeps', async () => {
    const got = await measure('longturn')
    expect(got.reached).toBe(true)
    expect(got.firstBeforeSince).toBe(true)
    // About 60 steps before his message and 900 KB of steps after it, a tool row each.
    expect(got.sinceRows).toBeGreaterThanOrEqual(500)
    expect(got.readKb, `transcript read: ${got.readKb} KB`).toBeLessThanOrEqual(LONG_MAX_READ_KB)
  }, 180_000)
})

/** KB the quiet read reads at most: the short tail (512 KB); 4096 before (the 4 MB tail). */
const QUIET_MAX_READ_KB = 600
/** MB it allocates at most: 3 measured; 21 to 25 before. */
const QUIET_MAX_MB = 12
/** KB the busy read reads at most: the windows back to the turn before `since` (17 MB measured, about 12 MB of rows); before, a full read of the file the counted reader does not see. */
const BUSY_MAX_READ_KB = 20 * 1024
/** MB it allocates at most: 99 to 107 measured on Linux since the day it came (67 on the machine it was written on); 151 before there (the whole 24 MB file parsed for one older page). */
const BUSY_MAX_MB = 110
/** KB the long-turn read reads at most: the short tail and the last window (2.5 MB) with its heads; before the page cap, the windows back to the turn's start (7 MB and more). */
const LONG_MAX_READ_KB = 4608
