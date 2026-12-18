/**
 * A server stop waits for the audit lines of the renames and deletes before it (src/core/session-audit.ts):
 * nobody else awaits them, so a stop that ends the process right after a delete lost the line, the
 * only lasting record of it (session-audit.ts: runtime logs rotate), and a switch's final batch took the
 * file without it. Its step is bounded like every stop step (src/web/shutdown-steps.ts); its place in
 * stopServer is pinned in the quick tier (tests/web/shutdown-steps-ratchet.test.ts).
 *
 * Here the append is held until the stop is seen waiting in that step, and still in it a while later,
 * then let go: the line lands while the stop is in that step.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-audit-stop'))

// Loaded while the file is collected, where no test or hook clock runs (a cold import of the server's
// graph is most of this file's time on a loaded host).
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { shutdownStepNow } from '../../src/web/shutdown-steps.js'
import { createSessionRecord, deleteSessionRecords } from '../../src/core/session-tracker.js'

const AUDIT = path.join(WALNUT_HOME as string, 'session-audit.jsonl')
const STEP = 'session audit lines'

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  await startServer({ port: 0, dev: true })
}, 120_000)

afterAll(() => { vi.restoreAllMocks() })

describe('a stop right after a session delete', () => {
  it('waits for the delete\'s audit line in a step of its own, and the line lands while the stop is in it', async () => {
    await createSessionRecord('stop-audit-0001', 'task-stop', 'proj', '/cwd', { title: 'Gone at stop' })

    // The audit append waits for this gate (a slow disk). When the line is on disk, the step the stop is in.
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    let stepWhenOnDisk: string | undefined | null = null
    const appendFile = fsp.appendFile
    vi.spyOn(fsp, 'appendFile').mockImplementation(async (...args: Parameters<typeof appendFile>) => {
      if (String(args[0]) !== AUDIT) return appendFile(...args)
      await gate
      await appendFile(...args)
      stepWhenOnDisk = shutdownStepNow()?.name
    })
    expect(await deleteSessionRecords(new Set(['stop-audit-0001']), 'stop-test')).toBe(1)

    let stopped = false
    // No bail: every step is awaited to its end (shutdown-steps.ts), so the held line holds the stop.
    const stop = stopServer({ endsProcess: true }).then(() => { stopped = true })
    try {
      const seen: string[] = []
      const until = Date.now() + 20_000
      while (!stopped && Date.now() < until) {
        const step = shutdownStepNow()?.name
        if (step && seen.at(-1) !== step) seen.push(step)
        if (step === STEP) break
        await new Promise((r) => setTimeout(r, 2))
      }
      expect(seen.at(-1), `the stop never waited for the audit line (its steps: ${seen.join(', ')})`).toBe(STEP)
      // It stays there while the line is held: the stop has not gone on, and the line is not on disk.
      await new Promise((r) => setTimeout(r, 50))
      expect(stopped).toBe(false)
      expect(shutdownStepNow()?.name).toBe(STEP)
      await expect(fsp.access(AUDIT)).rejects.toThrow()
    } finally {
      open()
      await stop
    }
    expect(stepWhenOnDisk, 'the line landed after the stop went on past its step').toBe(STEP)
    const lines = (await fsp.readFile(AUDIT, 'utf-8')).trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.map((l) => [l.op, l.sessionId, l.reason])).toEqual([['delete', 'stop-audit-0001', 'stop-test']])
  }, 120_000)
})
