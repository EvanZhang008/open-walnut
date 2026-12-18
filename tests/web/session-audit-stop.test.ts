/**
 * A server stop waits for the audit lines of the renames and deletes before it (src/core/session-audit.ts):
 * nobody else awaits them, so a stop that ends the process right after a delete lost the line, the
 * only lasting record of it (session-audit.ts: runtime logs rotate). Its step is bounded like every
 * stop step (src/web/shutdown-steps.ts).
 *
 * Here the append is held until the stop is seen waiting in that step, then let go.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-audit-stop'))

import { WALNUT_HOME } from '../../src/constants.js'

afterAll(() => { vi.restoreAllMocks() })

describe('a stop right after a session delete', () => {
  it('waits for the delete\'s audit line in a step of its own, and the line is on disk when the stop returns', async () => {
    await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
    const { startServer, stopServer } = await import('../../src/web/server.js')
    const { shutdownStepNow } = await import('../../src/web/shutdown-steps.js')
    const { createSessionRecord, deleteSessionRecords } = await import('../../src/core/session-tracker.js')
    await startServer({ port: 0, dev: true })
    await createSessionRecord('stop-audit-0001', 'task-stop', 'proj', '/cwd', { title: 'Gone at stop' })

    // The audit append waits for this gate (a slow disk).
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    const appendFile = fsp.appendFile
    vi.spyOn(fsp, 'appendFile').mockImplementation(async (...args: Parameters<typeof appendFile>) => {
      if (String(args[0]).endsWith('session-audit.jsonl')) await gate
      return appendFile(...args)
    })
    expect(await deleteSessionRecords(new Set(['stop-audit-0001']), 'stop-test')).toBe(1)

    let stopped = false
    const stop = stopServer({ endsProcess: true, bailMs: 7_000 }).then(() => { stopped = true })
    // The stop reaches the step that waits for the line, and stays in it while the line is held.
    const seen: string[] = []
    const until = Date.now() + 20_000
    while (!stopped && Date.now() < until) {
      const step = shutdownStepNow()?.name
      if (step && seen.at(-1) !== step) seen.push(step)
      if (step === 'session audit lines') break
      await new Promise((r) => setTimeout(r, 2))
    }
    expect(seen.at(-1), `the stop never waited for the audit line (its steps: ${seen.join(', ')})`).toBe('session audit lines')
    open()
    await stop
    const lines = (await fsp.readFile(path.join(WALNUT_HOME as string, 'session-audit.jsonl'), 'utf-8')).trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.map((l) => [l.op, l.sessionId, l.reason])).toEqual([['delete', 'stop-audit-0001', 'stop-test']])
  })
})
