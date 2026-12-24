/**
 * A trigger's prompt goes into a conversation once (src/core/routines/trigger-fire-text.ts), through
 * the real server: the fire that carried it counts as told only once the delivery ledger says its
 * session read it, and here that word comes from the runner's own events, not from the test.
 *
 * As tests/e2e/trigger-ack-streak-e2e.test.ts: the daemon lookup is stubbed and the fires are handed
 * to the sink; the delivery, the mock CLI's turns, the bus events and the ledger are the real path.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-trigger-fire-text-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { setTriggerDaemonLookupForTest, type TriggerDaemon } from '../../src/core/routines/trigger-daemon.js'
import { handleTriggerFired } from '../../src/core/routines/trigger-events.js'
import { getSessionsForTask } from '../../src/core/session-tracker.js'
import { deliveryLedgerWritten } from '../../src/core/sessions/delivery-ledger.js'
import { notePlaceCompaction } from '../../src/core/sessions/place-notice.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'

const PROMPT = 'MOCK_ACK_ONLY: read each new cell and compare its numbers with the ones of the cell before it. '
  + 'When one is over the line, open its dashboard, name the resource that is over and say what changed since the last deploy. '
  + 'When none is, end the turn. Never restart anything from here, and never page anyone. PROMPT-END'
const SHORT = 'Same instruction as this trigger\'s earlier fire in this conversation'

let daemon: MockDaemon
let base = ''
const sent: string[] = []
let turns = 0
const fakeDaemon: TriggerDaemon = {
  host: '__local__', hasCapability: (cap) => cap === 'triggers-v1', triggersPushed: true, async send() { return { ok: true } },
}

async function post(p: string, body: unknown) {
  const res = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => null) as any }
}
async function until(ok: () => boolean, what: string, ms = 60_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(path.resolve(import.meta.dirname, '../providers/mock-claude.mjs'))
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  const server = await startServer({ port: 0, dev: true })
  base = `http://localhost:${(server.address() as AddressInfo).port}`
  setTriggerDaemonLookupForTest(() => fakeDaemon)
  bus.subscribe('trigger-fire-text-e2e', (e) => {
    if (e.name === EventNames.SESSION_RESULT) { turns += 1; return }
    const m = (e.data as { message?: unknown }).message
    if (typeof m === 'string' && m.includes('<walnut-message kind="trigger"')) sent.push(m)
  }, { global: true, interest: [EventNames.SESSION_SEND, EventNames.SESSION_RESULT] })
}, 120_000)

afterAll(async () => {
  setTriggerDaemonLookupForTest(null)
  bus.unsubscribe('trigger-fire-text-e2e')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a trigger firing into a live session', () => {
  it('says its prompt once, then one line, and whole again after a compaction', async () => {
    const started = await post('/api/sessions/quick-start', { cwd: '/tmp', message: 'watch the cells' })
    expect(started.status).toBe(200)
    const taskId = started.json.taskId as string
    await until(() => turns > 0, 'the first turn\'s end')
    const created = await post('/api/v1/routines/trigger', {
      name: 'new cells', run: 'bash cells.sh', every: '30m', session: taskId, prompt: PROMPT, description: 'Fires once per new cell.',
    })
    expect(created.status).toBe(201)
    const id = created.json.job.id as string

    let seq = 0
    const fire = async (): Promise<string> => {
      const before = turns
      seq += 1
      await handleTriggerFired('__local__', { type: 'trigger.fired', id, seq, atMs: Date.now(), items: [{ id: `cell-${seq}`, title: `cell ${seq} deployed` }], durationMs: 5 })
      await until(() => sent.length >= seq && turns > before, `fire ${seq}'s turn`)
      await deliveryLedgerWritten()
      const text = sent[seq - 1]!
      expect(text).toContain(`cell ${seq} deployed`)
      return text
    }
    expect(await fire()).toContain('PROMPT-END')
    for (let n = 0; n < 2; n++) {
      const text = await fire()
      expect(text).toContain(SHORT)
      expect(text).not.toContain('PROMPT-END')
    }
    const sid = (await getSessionsForTask(taskId))[0]!.claudeSessionId
    await notePlaceCompaction(sid, 'boundary-e2e')
    expect(await fire()).toContain('PROMPT-END')
    expect(await fire()).toContain(SHORT)
  }, 240_000)
})
