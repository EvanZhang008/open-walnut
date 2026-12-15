/**
 * What the readers of one turn end's last words allocate together (sessions/session-request-notify.ts
 * readLastTurn, readLastWords, readLastTurnWroteWords, through sessions/turn-end-transcript.ts):
 * measured in a child with the collector off, so its growth is every byte allocated, garbage included
 * (tests/helpers/last-turn-allocation-proc.ts, a made-up 34 MB transcript).
 *
 * 2026-12-15 02:02Z, the Mac: one phase change of a task whose session's transcript is 24 MB grew the
 * server 322 MB inside the request watch. Each reader built the tail projection itself from the 4 MB
 * window (about 23 MB allocated per build), four readers of one end four times, and a read that ran out
 * of time was built a second time beside the first. Now they share one build of a 512 KB tail.
 * Measured on clouddev with this fixture (2026-12-15): before, 4 reads of 16 MB in all and 128 MB; after,
 * 1 read of 512 KB and 2 to 3 MB.
 */
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const CHILD = path.join(ROOT, 'tests/helpers/last-turn-allocation-proc.ts')
/** MB the four readers allocate at most (2 to 3 measured, with margin for one wide read); 128 when each built its own 4 MB read. */
const MAX_MB = 30
/** KB of transcript the four readers read at most: one short tail (512 KB); 16384 before. */
const MAX_READ_KB = 600

interface Got { reads: number; readKb: number; grewMb: number; words?: string; wrote?: boolean }

function runChild(home: string): Promise<Got> {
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
        LAST_MODE: 'edge',
        // The collector off: growth is allocation (as tests/core/org/late-end-allocation.test.ts).
        BUN_JSC_useGC: '0',
      },
    }, (err, stdout, stderr) => {
      const last = stdout.trim().split('\n').pop() ?? ''
      if (err || !last.startsWith('{')) { reject(new Error(`child failed: ${err?.message ?? ''}\n${stderr.slice(-2000)}`)); return }
      resolve(JSON.parse(last))
    })
  })
}

describe('the readers of one turn end\'s last words', () => {
  it.skipIf(!process.versions.bun)('share one short read of the tail and allocate a bounded amount', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'last-turn-alloc-'))
    try {
      const got = await runChild(home)
      // They read the turn: its last words, and that it wrote some.
      expect(got.words).toMatch(/^Bed \d+ is watered/)
      expect(got.wrote).toBe(true)
      expect(got.reads, 'transcript reads: one for the four readers').toBe(1)
      expect(got.readKb, `transcript read: ${got.readKb} KB`).toBeLessThanOrEqual(MAX_READ_KB)
      expect(got.grewMb, `four readers allocated ${got.grewMb} MB`).toBeLessThan(MAX_MB)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 180_000)
})
