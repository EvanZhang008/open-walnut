/**
 * The in-process path of host_get's launcher (the host's one Walnut service, `walnut serve`: its runtime
 * says the facts the server's own beat read, options.launcherFacts): a change after hello reaches the
 * linked server as `launcher-facts`, and facts that went away as null. The standalone path is
 * launcher-facts-live-e2e.test.ts. 2026-12-16: one of the two hosts whose host_get went stale ran this way.
 *
 * MACHINE SAFETY: the runtime lives in a temp root (HOME, daemon dir) inside a bun child the test starts;
 * no socket listens, nothing is signalled.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FIXTURE = path.resolve(__dirname, 'fixtures/launcher-facts-in-process-runtime.ts')
const BUN = process.versions.bun ? process.execPath : null
const roots: string[] = []
afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }) })

describe.skipIf(!BUN)('launcher facts in an in-process runtime', () => {
  it('a commit after hello, then the facts going away, each reach the in-process client', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-facts-in-process-'))
    roots.push(root)
    const stdout = await new Promise<string>((resolve) => {
      const child = execFile(BUN!, [FIXTURE, root], { timeout: 90_000, maxBuffer: 16 * 1024 * 1024 }, (_error, out) => resolve(String(out)))
      child.stdin?.end()
    })
    const out = JSON.parse(stdout.trim().split('\n').pop()!)
    expect(out.error).toBeUndefined()
    expect(out.helloPhase).toBe('probation')
    expect(out.repeatsBefore).toBe(0)
    expect(out.committedHeard).toBe(true)
    expect(out.goneHeard).toBe(true)
    expect(out.stop).toBe(0)
  }, 120_000)
})
