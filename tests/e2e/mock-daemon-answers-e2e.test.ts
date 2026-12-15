/**
 * What the server sends a MockDaemon by itself, it answers, never "unknown command".
 *
 * The MockDaemon declares the capabilities of a current daemon (ADVERTISED_DAEMON_CAPABILITIES, less
 * the few it does not model: NOT_MODELLED_CAPABILITIES in tests/helpers/mock-daemon.ts), and the
 * server sends a daemon commands by itself under them: the host copy, the trigger set, the Walnut's
 * description, the fleet's reading. One it answered "unknown command" was a capability it declared and
 * did not keep, and a test then read another host than the one it modelled: 2026-12-15, the browser
 * fixture's local card had no reading (host.vitals, host.facts), so host-exec-grants.spec.ts named
 * it "This Mac" on a Linux runner; the same runs logged leader.configure, triggers.configure and
 * replica.sync answered "unknown command" on every connect.
 *
 * Real server, MockDaemon, mock CLI, no model call. The list is what the server really sends on a
 * connect and a session's turn, not a list kept here (the first run of this guard found two more than
 * the logs named: hooks.configure and cron.metadata).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-mock-daemon-answers'))
vi.mock('../../src/model/model.js', () => ({
  sendMessage: vi.fn(async () => ({ content: [{ type: 'text', text: 'Answers Task' }], stopReason: 'end_turn' })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

let server: HttpServer
let port: number
let daemon: MockDaemon

async function waitFor<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v as T
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}, 60_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 30_000)

describe('a MockDaemon answers what the server sends it by itself', () => {
  it('a connect and a turn: every command answered, none "unknown command"', async () => {
    const res = await fetch(`http://localhost:${port}/api/sessions/quick-start`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: os.tmpdir(), message: 'hello' }),
    })
    expect(res.status).toBe(200)
    const { sessionId } = await res.json() as { sessionId: string }
    // The connect's own rounds ran: the host copy, then the Walnut's description after it.
    await waitFor(() => daemon.getCommandHistoryFor('host.slice').length > 0, 'the host copy')
    await waitFor(() => daemon.getCommandHistoryFor('leader.configure').length > 0, 'the Walnut description')
    // (The fleet's reading of this host is not waited for: it reads whichever of this host's daemons
    // connected first, here the server's own in-process one too. tests/providers/mock-daemon-host-reads.test.ts
    // keeps those commands answered.)
    // The turn ended: its result came back and the record holds it.
    await waitFor(async () => (await getSessionByClaudeId(sessionId))?.promptCache, 'the turn\'s end')
    expect(daemon.unknownCommandsAnswered()).toEqual([])
  }, 90_000)
})
