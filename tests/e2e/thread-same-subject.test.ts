/**
 * No thread is refused for looking like another; the node knows its threads and sorts repeats out
 * itself (2026-11-29; src/core/org/threads-held.ts, thread-audit-buffer.ts, thread-audit-tell.ts),
 * on a real server. A task of a lead's team keeps its own threads; the lead:
 *   1. opens a thread whose title repeats one of its open threads word for word and names that task:
 *      it is created (201), and thread_create's answer lists its other open thread and the task's,
 *      with how to join the new one to one of them; an older session's separate_reason is no error;
 *   2. the task then opens threads that wait on him (shown on the lead's Threads): with the lead's
 *      own two, the buffer is full and the lead's thread check runs at once; the pair judged one
 *      matter is told to the idle lead in a message that starts its turn, once.
 * Mocked: constants, the daemon file reader, the CLI's turn (processNext), the model (the check's seams).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-same-subject'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, updateTask } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, readThreads } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { executeOp } from '../../src/ops/index.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { setAuditJudgeOverride, setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { readAudit } from '../../src/core/org/thread-audit-store.js'

const LEAD_SID = '66666666-6666-4777-8888-999999999991'
const TITLE = 'Gamma failover switch for the west orchard'
let base = ''
let leadId = ''
let workerId = ''
let workerThread = ''
let first = ''
let second = ''
const judged: string[] = []

const open = (body: Record<string, unknown>) => fetch(`${base}/api/v1/tasks/${leadId}/threads/open`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID },
  body: JSON.stringify({ text: 'What reached me.', from: 'node', state: 'answered', ...((body.state ?? 'answered') === 'answered' ? { reply: 'What reached me.' } : {}), ...body }),
})
/** The check's notes queued for the lead, one entry per note. */
const auditNotes = async (): Promise<string[]> => (await getQueue(LEAD_SID))
  .flatMap((m) => m.message.split('<walnut-message ').filter((part) => part.includes('outcome="threads-audit"')))
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his own orchard budget to spend.', options: [{ label: 'Buy one spare switch', recommended: true }, { label: 'Skip the spare' }] }

beforeAll(async () => {
  // The lead's two opens and the task's two that wait on him fill the buffer.
  process.env.WALNUT_THREAD_BUFFER_COUNT = '4'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  _resetOrgEnabledForTesting(true)
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  expect((await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_audit: true, threads_pop_up: true } }) })).status).toBe(200)
  setAuditReadOverride('propose', async () => '')
  setAuditJudgeOverride(async (input) => { judged.push(input); return Array.from({ length: 10 }, (_, i) => `${i + 1} SAME: one failover switch, told twice`).join('\n') })
  workerId = (await addTask({ title: 'Failover review', project: 'Acme' })).task.id
  await updateTask(workerId, { threads_on: true })
  leadId = (await ensureProjectLead('Acme')).id
  await createSessionRecord(LEAD_SID, leadId, 'Acme', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' })
  workerThread = (await openNodeThread(workerId, { title: 'Gamma auto failover switch for the west orchard', text: 'The switch is off in gamma.', from: 'node', state: 'answered', reply: 'The auto failover switch is off in gamma.' }, `task:${workerId}`)).id
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_BUFFER_COUNT
  setAuditJudgeOverride(null)
  setAuditReadOverride('propose', null)
  _resetOrgEnabledForTesting()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
}, 60_000)

describe('a thread that repeats an open one, word for word', () => {
  it('is created, and the answer lists the node\'s other open threads and those of the task it names', async () => {
    const a = await open({ title: TITLE })
    expect(a.status).toBe(201)
    first = ((await a.json()) as { thread: { id: string } }).thread.id
    // The same title, naming a task below that keeps open threads, with an older session's separate_reason.
    const b = await open({ title: TITLE, tasks: [workerId], separate_reason: 'An older session still sends this reason.' })
    expect(b.status).toBe(201)
    const body = await b.json() as { thread: { id: string }; open_threads: string[]; same_matter: string }
    second = body.thread.id
    expect(second).not.toBe(first)
    expect(body.open_threads).toEqual(expect.arrayContaining([
      `${first} [answered] "${TITLE}"`,
      `${workerThread} [answered] "Gamma auto failover switch for the west orchard" on task ${workerId}`,
    ]))
    expect(body.open_threads.some((l) => l.startsWith(second))).toBe(false)
    expect(body.same_matter).toBe(`If the new thread is the same matter as one of these open threads, join them: thread_update {"id":"${second}","merge_into":"<that id>"}.`)
    expect((await readThreads(leadId)).threads.filter((t) => !t.closed && t.title === TITLE)).toHaveLength(2)
  })

  it('the op answers the same list after its receipt', async () => {
    const op = await executeOp('thread_create', { title: 'Orchard ladder inspection', text: 'The ladders are due.', reply: 'The ladders are due.', from: 'node', state: 'answered' }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })
    expect(op.ok, JSON.stringify(op)).toBe(true)
    const text = JSON.stringify(op)
    expect(text).toContain('open_threads')
    expect(text).toContain(`${first} [answered]`)
    expect(text).toContain('Your other open threads are listed in open_threads. If the new thread is the same matter')
    expect(text.length).toBeLessThan(4_000)
  })
})

describe('new threads gather, then the lead\'s check runs', () => {
  it('threads the task opens that wait on him fill the lead\'s buffer; the pair is told to the idle lead in one message that starts its turn', async () => {
    const before = judged.length
    // The lead's third open above counted too: two more fill the buffer of four once one shows here.
    await openNodeThread(workerId, { title: 'Buy a spare switch for the orchard', text: 'One spare.', from: 'node', reply: 'Buy one spare switch for the west orchard? I recommend yes.', ...KIND }, `task:${workerId}`)
    await vi.waitFor(async () => {
      expect(judged.length).toBeGreaterThan(before)
      // A queued notice may share its row with another one (the queue merges them): counted by the note itself.
      const notes = await auditNotes()
      expect(notes).toHaveLength(1)
      expect(notes[0]).toContain('outcome="threads-audit"')
      expect(notes[0]).toContain('- repeat: ')
      expect(notes[0]).toContain(first)
      expect(notes[0]).toContain(second)
    }, { timeout: 30_000, interval: 200 })
    // The pass records its send after the note is queued: wait for that write too (a full run raced it).
    await vi.waitFor(async () => expect((await readAudit()).nodes[leadId]?.wokeAt).toBeTruthy(), { timeout: 10_000, interval: 100 })
    // One more batch within 30 minutes wakes it no more.
    for (let i = 0; i < 4; i++) await openNodeThread(leadId, { title: `Orchard row ${i} pruning`, text: 'Due.', from: 'node', state: 'answered', reply: `Row ${i} is due for pruning.` }, `task:${leadId}`)
    await new Promise((r) => setTimeout(r, 1_500))
    expect(await auditNotes()).toHaveLength(1)
  }, 60_000)
})
