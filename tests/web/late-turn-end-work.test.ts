/**
 * A burst of turn ends heard late (BusEvent.late: a host's facts read back after a wake) arms no
 * stream-convergence check in the server's result handler (web/server.ts main-ai, session:result),
 * while a live turn end still arms one.
 *
 * 2026-12-16 18:10Z, the Mac: after a wake the leader heard 59 late turn ends of 32 sessions in ten
 * seconds; each armed the check, and 15 s later 8 whole-history reads of those sessions began within
 * one second (each answer 0.37 to 0.89 M chars, 43 s over the link) while the server stood at 5.5 GB.
 *
 * Real: startServer and the bus; the result handler runs as in production. Spied: the check's arm
 * (it reads history 15 s later, which this test does not wait for).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import yaml from 'js-yaml'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

const spies = vi.hoisted(() => ({ arm: vi.fn() }))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-late-turn-end-work'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/observability/stream-convergence.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/observability/stream-convergence.js')>()),
  armStreamConvergenceCheck: spies.arm,
}))

import { WALNUT_HOME, CONFIG_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

let server: HttpServer

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, user: { name: 'Ada' }, provider: { type: 'claude-code' } }), 'utf-8')
  server = await startServer({ port: 0, dev: true })
}, 60_000)

afterAll(async () => {
  if (server) await stopServer()
})

/** A turn of `sid` that streamed one reply, then its end; `late` as a host's fact read back late. */
function turn(sid: string, late: boolean): void {
  bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: sid, taskId: '', delta: `The orchard ${sid} is pruned.`, msgId: `msg-${sid}` }, ['main-ai'], { source: 'session-runner' })
  bus.emit(EventNames.SESSION_RESULT, { sessionId: sid, taskId: '', result: `The orchard ${sid} is pruned.` }, ['main-ai', 'session-runner'], { source: 'test', ...(late ? { late: true as const } : {}) })
}

describe('late turn ends after a wake', () => {
  it('N late turn ends arm no convergence check; a live one arms one', async () => {
    const N = 40
    for (let i = 0; i < N; i++) turn(`late-orchard-${i % 8}-${i}`, true)
    // The live end comes after them: once its check is armed, theirs would have been (same handler step, earlier).
    turn('live-orchard', false)
    await vi.waitFor(() => expect(spies.arm).toHaveBeenCalled(), { timeout: 10_000 })
    expect(spies.arm).toHaveBeenCalledTimes(1)
    expect(spies.arm.mock.calls[0]![0]).toBe('live-orchard')
    expect(spies.arm.mock.calls[0]![1]).toEqual(['msg-live-orchard'])
  }, 30_000)
})
