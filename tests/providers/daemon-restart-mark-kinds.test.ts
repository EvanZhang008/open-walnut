/**
 * Every kind of production daemon runtime leaves the restart mark when it stops, so a `walnut`
 * call (the CLI, the MCP server) made before its successor listens waits for it instead of
 * failing at once (daemon-restart-mark.ts, wn-cli.ts requestRidingRestart).
 *
 * 2026-11-30: the Mac's server runs its daemon in its own process, which writes no daemon.pid.
 * noteRestarting read that file first, the read threw, and no mark was ever left: every call in
 * the ~6 s of each deploy's restart failed with hub_unreachable (93 in a day, at 55 restarts).
 *
 * The kinds are what decides whether a runtime names itself in daemon.pid (WRITES_PID_FILE): a
 * program, a runtime inside a server, a host's one service; and a server's runtime beside a
 * daemon.pid left by a dead daemon (the mark is left) or naming another live one (it is not). A
 * new way to decide it fails the text check below until it is added to the fixture's kinds.
 *
 * MACHINE SAFETY: each runtime lives in a short temp root and is stopped by the fixture; no
 * session runs; nothing reaches a real server.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const FIXTURE = path.resolve(__dirname, 'fixtures/daemon-restart-mark-kinds.ts')
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const BUN = process.versions.bun ? process.execPath : null
const roots: string[] = []
afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }) })

describe.skipIf(!BUN)('a stopping daemon of every kind leaves the restart mark', () => {
  it('a call between two runtimes waits for the successor, whatever the kind', async () => {
    // Short: the gateway socket's path must stay under 104 bytes.
    const root = fs.mkdtempSync('/tmp/rmk.')
    roots.push(root)
    const { stdout, code, stderr } = await new Promise<{ stdout: string; code: number | null; stderr: string }>((resolve) => {
      const child = execFile(BUN!, [FIXTURE, root], {
        timeout: 90_000, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, WALNUT_DAEMON_SHUTDOWN_DRAIN_MS: '500' },
      }, (error, out, err) => {
        resolve({ stdout: String(out), stderr: String(err), code: error ? (typeof error.code === 'number' ? error.code : null) : 0 })
      })
      child.stdin?.end()
    })
    expect(code, stderr.slice(-2000)).toBe(0)
    const out = JSON.parse(stdout.trim().split('\n').pop()!) as Record<string, Record<string, unknown>>
    expect(Object.keys(out).sort()).toEqual(['program', 'server', 'server-other-live', 'server-stale-pid', 'service'])
    // daemon.pid naming another live process: that daemon is up, nothing waits, as before.
    const other = out['server-other-live']!
    expect({ markAfterStop: other.markAfterStop, answered: other.answered }).toEqual({ markAfterStop: false, answered: false })
    for (const [kind, r] of Object.entries(out)) {
      if (kind === 'server-other-live') continue
      expect({ kind, listened: r.listened, markAfterStop: r.markAfterStop }).toEqual({ kind, listened: true, markAfterStop: true })
      // The call found no listener, waited, and the successor answered it (no server here, so not ok).
      expect({ kind, answered: r.answered, code: r.code }).toEqual({ kind, answered: true, code: 'hub_unreachable' })
      expect(r.waitedMs as number).toBeGreaterThanOrEqual(1_500)
      // The successor took the mark down once its socket listened.
      expect({ kind, markAfterSuccessor: r.markAfterSuccessor }).toEqual({ kind, markAfterSuccessor: false })
    }
  }, 120_000)

  it('what decides daemon.pid is still LISTEN or pidFile, the two flags the fixture\'s kinds cover', () => {
    expect(fs.readFileSync(STANDALONE, 'utf8')).toContain('const WRITES_PID_FILE = LISTEN || options.pidFile === true')
  })
})
