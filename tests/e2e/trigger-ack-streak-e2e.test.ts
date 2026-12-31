/**
 * The noisy-trigger brake through the real server (src/core/routines/trigger-answers.ts): a fire
 * whose turn ends on the agent-ack line alone is recorded on its History row, and after three in a
 * row the next fire carries the line asking to judge in the check; trigger_list shows the count.
 * A trigger whose fires need no action still costs a turn each, so the session is asked to narrow it.
 *
 * The daemon lookup is stubbed and the fires handed to the sink, as tests/e2e/trigger-routines.test.ts
 * does; everything after it (delivery into the live session, the mock CLI's turn, the bus events the
 * runner emits, the History row) is the real path. Only the Claude CLI is mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-trigger-ack-streak-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { setTriggerDaemonLookupForTest, type TriggerDaemon } from '../../src/core/routines/trigger-daemon.js'
import { handleTriggerFired } from '../../src/core/routines/trigger-events.js'
import { getOp } from '../../src/ops/index.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: HttpServer
let port = 0
let daemon: MockDaemon

const fakeDaemon: TriggerDaemon = {
  host: '__local__', hasCapability: (cap) => cap === 'triggers-v1', triggersPushed: true,
  async send() { return { ok: true } },
}

async function post(p: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://localhost:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => null) as any }
}
async function fireLog(id: string): Promise<Array<{ seq?: number; answer?: string; ackNote?: boolean; outcome: string }>> {
  const res = await fetch(`http://localhost:${port}/api/routines/${id}`)
  return ((await res.json()) as any).job.state.fireLog ?? []
}
/** Every trigger message the session queue sent on (its session:send), oldest first. */
const sentTexts: string[] = []
function envelopes(): string[] { return sentTexts.filter((t) => t.includes('<walnut-message kind="trigger"')) }
/** Sessions whose turn ended (session:result). */
const results = new Set<string>()
async function until<T>(read: () => Promise<T> | T, ok: (v: T) => boolean, what: string, ms = 60_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (ok(v)) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  // The note rides a fire only with its experiment on (src/core/experimental.ts trigger_ack_streak_note).
  const put = await fetch(`http://localhost:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { trigger_ack_streak_note: true } }) })
  expect(put.status).toBe(200)
  setTriggerDaemonLookupForTest(() => fakeDaemon)
  bus.subscribe('trigger-ack-streak-e2e', (e) => {
    const m = (e.data as { message?: unknown }).message
    if (typeof m === 'string' && m) sentTexts.push(m)
  }, { global: true, interest: [EventNames.SESSION_SEND] })
  bus.subscribe('trigger-ack-streak-e2e-results', (e) => {
    const sid = (e.data as { sessionId?: unknown }).sessionId
    if (typeof sid === 'string') results.add(sid)
  }, { global: true, interest: [EventNames.SESSION_RESULT] })
}, 120_000)

afterAll(async () => {
  setTriggerDaemonLookupForTest(null)
  bus.unsubscribe('trigger-ack-streak-e2e')
  bus.unsubscribe('trigger-ack-streak-e2e-results')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a trigger whose fires end on the agent-ack line alone', () => {
  it('records each answer, says so on the fire after three in a row, and trigger_list shows the count', async () => {
    const started = await post('/api/sessions/quick-start', { cwd: '/tmp', message: 'watch the seed trays' })
    expect(started.status).toBe(200)
    const taskId = started.json.taskId as string
    // The first turn ends before the fires come, so each fire is a turn of its own.
    await until(() => results.size, (n) => n > 0, 'the first turn\'s end')
    const created = await post('/api/v1/routines/trigger', {
      name: 'new seed trays', run: 'bash trays.sh', every: '30m', session: taskId,
      prompt: 'MOCK_ACK_ONLY: read the new seed trays and report any that are too dry.',
      description: 'Fires once per newly planted seed tray; the session reads its label.',
    })
    expect(created.status).toBe(201)
    const id = created.json.job.id as string

    for (let seq = 1; seq <= 5; seq++) {
      await handleTriggerFired('__local__', {
        type: 'trigger.fired', id, seq, atMs: Date.now(), items: [{ id: `tray-${seq}`, title: `tray ${seq} planted` }], durationMs: 5,
      })
      await until(() => envelopes().length, (n) => n >= seq, `fire ${seq} delivered`)
      // Its turn ended on the ack line alone, and the answer is on its History row.
      await until(() => fireLog(id), (l) => l.find((e) => e.seq === seq)?.answer === 'ack', `fire ${seq} answered`)
    }
    const sent = envelopes()
    for (const text of sent.slice(0, 3)) expect(text).not.toContain('ended on the agent-ack line alone')
    expect(sent[3]).toContain(`Walnut: the last 3 fires of this trigger (${id}) each ended on the agent-ack line alone with nothing changed`)
    expect(sent[3]).toContain('"Fire only on a finding"')
    // The line is Walnut's own words: after the fire's data block, inside the envelope (words beside
    // an envelope read as the user's).
    const at = sent[3]!.indexOf('Walnut: the last 3 fires')
    expect(at).toBeGreaterThan(sent[3]!.lastIndexOf('</external-content>'))
    expect(at).toBeLessThan(sent[3]!.lastIndexOf('</walnut-message>'))
    expect(sent[3]!.trimEnd().endsWith('</walnut-message>')).toBe(true)
    // Once per run: the fire after it, with the run still going, does not say it again.
    expect(sent[4]).not.toContain('ended on the agent-ack line alone')
    expect((await fireLog(id)).find((e) => e.seq === 4)).toMatchObject({ answer: 'ack', ackNote: true })

    const listed = await getOp('trigger_list')!.handler!({ name: id }, async (_m, p) => {
      const res = await fetch(`http://localhost:${port}/api/v1${p}`)
      return await res.json()
    }) as { triggers: Array<Record<string, any>> }
    const row = listed.triggers.find((t) => t.id === id)!
    expect(row).toMatchObject({ ackStreak: expect.any(Number) })
    expect(row.ackStreak).toBe(5)
  }, 240_000)
})
