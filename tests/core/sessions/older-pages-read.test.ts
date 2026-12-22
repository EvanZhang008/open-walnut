/**
 * What paging many local sessions back to their start reads (session-history-pages.ts olderPageRead),
 * measured in a child (tests/helpers/last-turn-allocation-proc.ts, made-up transcripts).
 *
 * 2026-12-22 16:41Z, the Mac: an agent's script paged 176 sessions back, 1,054 older pages in three
 * minutes, and the server reached 6.7 GB with 3.1 GB of it live. A local file under 32 MB was read
 * and parsed whole for a page; the parse cache keeps only a few such files, so a session's next page,
 * asked after the others', parsed it whole again.
 */
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const CHILD = path.join(ROOT, 'tests/helpers/last-turn-allocation-proc.ts')
// More than the parse cache holds: with five such files it kept them all, and the old read passed.
const SESSIONS = 12
const FILE_MB = 24

interface Got { wholeReads: number; pages: number; readMb: number; turns: number; said: number[] }

function runChild(home: string): Promise<Got> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CHILD], {
      cwd: ROOT,
      timeout: 280_000,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env, HOME: home, OPEN_WALNUT_HOME: path.join(home, 'walnut'), WALNUT_DAEMON_DIR: path.join(home, 'daemon'),
        LAST_MODE: 'pages', LAST_SESSIONS: String(SESSIONS), LAST_TRANSCRIPT_MB: String(FILE_MB), LAST_TAIL_MB: String(FILE_MB),
      },
    }, (err, stdout, stderr) => {
      const last = stdout.trim().split('\n').pop() ?? ''
      if (err || !last.startsWith('{')) { reject(new Error(`child failed: ${err?.message ?? ''}\n${stderr.slice(-2000)}`)); return }
      resolve(JSON.parse(last))
    })
  })
}

describe('paging many local sessions back to their start', () => {
  it.skipIf(!process.versions.bun)('never reads a transcript whole, and misses no turn', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'older-pages-'))
    try {
      const got = await runChild(home)
      expect(got.pages).toBeGreaterThan(SESSIONS * 2)
      expect(got.said, 'every turn of every session came on some page').toEqual(Array.from({ length: SESSIONS }, () => got.turns))
      expect(got.wholeReads, `whole reads in ${got.pages} pages of ${FILE_MB} MB files`).toBe(0)
      // Each page reads a few windows and its own tail, not the file.
      expect(got.readMb, `${got.pages} pages read ${got.readMb} MB`).toBeLessThan(got.pages * FILE_MB / 2)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 300_000)
})
