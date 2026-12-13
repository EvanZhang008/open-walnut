/**
 * A range read of this machine's transcript, with its process manager running inside the server's
 * own process, hands the server the bytes as read: nothing in the process encodes them to base64
 * and decodes them back (DaemonRuntime.readRangeBytes, core/daemon-file-reader.ts ownRangeRead).
 * The work runs in a bun child (tests/helpers/in-process-range-encode-proc.ts) that counts every
 * base64 encode and decode in its process while it reads.
 *
 * 2026-12-12, the Mac: the thread answer reader's deep read of a long chat read about 110 MB of
 * transcript this way, and its in-process fs.readRange frames encoded every byte to base64 and the
 * reader decoded it back, about 250 MB of the 800 MB the read allocated. Measured with this
 * fixture before the fix: 8.2 MB encoded and 11 MB decoded to read 4 MB twice; after: none.
 * What goes to another host over a real link is unchanged (its frame still carries base64).
 */
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const CHILD = path.join(ROOT, 'tests/helpers/in-process-range-encode-proc.ts')
// Overrides that would move the process manager's files out of the temp root.
const DROPPED_ENV = ['WALNUT_STREAMS_DIR', 'WALNUT_DAEMON_KEEP_SESSIONS', 'WALNUT_DAEMON_STATE_DIR', 'WALNUT_DAEMON_PARENT_PID', 'XDG_DATA_HOME']

describe('a range read through the process manager in this process', () => {
  it.skipIf(!process.versions.bun)('encodes none of the bytes it hands to itself', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inproc-range-'))
    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: root,
        WALNUT_HOME_OVERRIDE: root,
        OPEN_WALNUT_HOME: path.join(root, 'walnut-home'),
        WALNUT_DAEMON_DIR: path.join(root, 'd'),
        WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy'),
        WALNUT_IN_PROCESS_DAEMON: '1',
      }
      for (const k of DROPPED_ENV) delete env[k]
      const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
        const child = execFile(process.execPath, [CHILD], { cwd: ROOT, env, timeout: 80_000, maxBuffer: 16 * 1024 * 1024 }, (error, out, err) => {
          resolve({ stdout: String(out), stderr: String(err), code: error ? (typeof error.code === 'number' ? error.code : null) : 0 })
        })
        child.stdin?.end()
      })
      expect(code, stderr.slice(-2000)).toBe(0)
      const out = JSON.parse(stdout.trim().split('\n').pop()!)
      // The reads ran with the process manager in this process, and got the file's bytes.
      expect(out.inProcess).toBe(true)
      expect(out.same).toBe(true)
      expect(out.bytes).toBeGreaterThan(1024 * 1024)
      expect({ base64Encoded: out.base64Encoded, base64Decoded: out.base64Decoded }).toEqual({ base64Encoded: 0, base64Decoded: 0 })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})
