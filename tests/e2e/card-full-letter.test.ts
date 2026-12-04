/**
 * A routine letter filed as a thread card is read alone, and what it leaves unsaid reaches the
 * session in human_inbox_send's own answer (src/core/org/card-full.ts, experiment threads_card_full;
 * 2026-12-02 review: the read counted a telling, and the op's answer dropped the note). Through the
 * op as a session calls it, on a real server; the fast model is stubbed through the read seam.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-full-letter', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { threadsForEveryTask } from '../../src/core/org/keeps-threads.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { cardFullOn, fullNote } from '../../src/core/org/card-full.js'

let base = ''
const SID = 'card-full-letter-session'
const reads: string[] = []

const send = async (args: Record<string, unknown>) => {
  const out = await executeOp('human_inbox_send', args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: SID })
  if (!out.ok) throw new Error(out.message)
  return out.result as { threadId?: string; instruction?: string; filedToThread?: Record<string, unknown> }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const task = (await addTask({ title: 'Garden app reviews', project: 'Garden' })).task.id
  await createSessionRecord(SID, task, 'Garden')
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { task_threads: true, threads_card_full: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(async () => { expect(threadsForEveryTask()).toBe(true); expect(await cardFullOn()).toBe(true) }, { timeout: 5000 })
  setAuditReadOverride('whole', async (input) => {
    const card = /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''
    reads.push(card)
    if (/build check/.test(card)) return 'Cannot place: which ones\nMISSING: which builds wait for the check'
    return /still wait/.test(card) ? 'Cannot place: which ones\nMISSING: which changes still wait' : 'Cannot place: nothing\nWHOLE'
  })
})

afterAll(async () => {
  setAuditReadOverride('whole', null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a routine letter filed as a card that only counts', () => {
  it('the op\'s answer says what the card leaves unsaid; each telling that reaches the session counts, and after two the card goes quiet', async () => {
    const first = await send({ subject: 'Review status', type: 'info', markdown: '2 still wait for approval.', text: '2 still wait for approval.' })
    const id = first.threadId!
    expect(id).toMatch(/^th-/)
    const note = fullNote(id, 'which changes still wait')
    expect(first.filedToThread?.card_note).toBe(note)
    expect(first.instruction).toContain(note)
    // Other thin words on the same thread with the same gap: read, and not told again (2026-12-04: told twice in other words).
    const m = reads.length
    const second = await send({ subject: 'Review status', type: 'info', markdown: 'Merged one more; 2 still wait for approval.', text: 'Merged one more; 2 still wait for approval.' })
    expect(second.threadId).toBe(id)
    expect(reads.length).toBe(m + 1)
    expect(second.instruction).not.toContain('leaves unsaid')
    // Another gap: told in the answer, the second telling.
    const other = await send({ subject: 'Review status', type: 'info', markdown: 'Merged two more; 2 still wait for approval and 3 for the build check.', text: 'Merged two more; 2 still wait for approval and 3 for the build check.' })
    expect(other.threadId).toBe(id)
    expect(other.instruction).toContain(fullNote(id, 'which builds wait for the check'))
    // Two tellings reached the session: the card goes quiet, unread.
    const n = reads.length
    const third = await send({ subject: 'Review status', type: 'info', markdown: 'Merged three more; 2 still wait for approval.', text: 'Merged three more; 2 still wait for approval.' })
    expect(third.threadId).toBe(id)
    expect(third.instruction).not.toContain('leaves unsaid')
    expect(reads.length).toBe(n)
  }, 60_000)
})
