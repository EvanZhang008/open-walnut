/**
 * What 14 late turn ends of 12 sessions, heard together, allocate (session-hooks/builtins.ts
 * turnCompleteTriageHook's late branch: org/turn-lines-durable.ts lateTurnMessages, then the filing,
 * org/reply-card.ts turnEndedWith): measured in a child with the collector off, so its growth is
 * every byte allocated, garbage included (tests/helpers/late-end-allocation-proc.ts).
 *
 * 2026-12-14 17:34Z, the Mac: the host links came back after a moment away, 14 turn ends of about 12
 * sessions arrived late within two seconds, and the server grew 472 MB while one of them ran. Each
 * end read its session's transcript tail (a 4 MB window parsed into rows), a
 * session with two ends twice, and each filing that wrote a card line read the same tail again for
 * its reply's row. Now one read per session among ends heard together, its reply's row taken from
 * the same rows, at most LATE_READS_AT_ONCE sessions reading at once.
 * Measured with this fixture (120 MB transcripts, 2026-12-14): before, 26 reads and 531 MB (one read
 * about 19 MB, a filing past its read about 4 MB); after, 12 reads and 269 MB, at most 2 at once.
 *
 * 2026-12-15 00:10Z, the Mac woke from a 50 s sleep: 11 late ends in one burst still grew it 338 MB,
 * each read parsing the 4 MB tail window into rows (about 20 MB allocated) for a turn that is nearly
 * always in its last few hundred KB. Now each end reads a short tail first (turn-lines-durable.ts
 * LATE_FIRST_READ_BYTES, about 3 MB allocated) and the wide one only for a turn the short one does
 * not hold whole. Measured on clouddev, same fixture and machine: 266 MB and 48 MB read before, 41 MB
 * and 6 MB read after (12 reads both).
 */
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const CHILD = path.join(ROOT, 'tests/helpers/late-end-allocation-proc.ts')
/** MB the 14 ends allocate at most: the 12 short reads and the 14 filings (41 measured), with margin; 266 with wide reads. */
const MAX_MB = 110
/** MB of transcript the 14 ends read at most: each session's short tail (6 measured); 48 with wide reads. */
const MAX_READ_MB = 12

interface Got { reads: number; readMb: number; grewMb: number; filed: number; applied: number; ends: number; sessions: number }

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
        LATE_MODE: 'concurrent',
        // The collector off: growth is allocation (as tests/core/history-window-read-allocation.test.ts).
        BUN_JSC_useGC: '0',
      },
    }, (err, stdout, stderr) => {
      const last = stdout.trim().split('\n').pop() ?? ''
      if (err || !last.startsWith('{')) { reject(new Error(`child failed: ${err?.message ?? ''}\n${stderr.slice(-2000)}`)); return }
      resolve(JSON.parse(last))
    })
  })
}

describe('late turn ends heard together', () => {
  it.skipIf(!process.versions.bun)('read each session\'s short tail once and allocate a bounded amount', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'late-end-alloc-'))
    try {
      const got = await runChild(home)
      expect(got.ends).toBe(14)
      // Every end filed, its card lines written: the measure covers the whole filing.
      expect(got.filed).toBe(14)
      expect(got.applied).toBeGreaterThan(0)
      expect(got.reads, 'transcript reads: one per session').toBe(got.sessions)
      expect(got.readMb, `transcript bytes read: ${got.readMb} MB, each session's short tail`).toBeLessThanOrEqual(MAX_READ_MB)
      expect(got.grewMb, `14 late ends allocated ${got.grewMb} MB`).toBeLessThan(MAX_MB)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 180_000)
})
