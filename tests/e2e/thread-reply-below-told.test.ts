/**
 * His reply under a card of a task below, typed in the lead's Threads, goes to that task, and the lead
 * hears it at once (2026-12-22: the lead's chat showed nothing, and he asked the lead three times
 * whether it got his message). On a real server with only the CLI faked (src/core/org/thread-reply.ts
 * tellViewer, routes/org-threads-v1.ts POST /tasks/:id/threads with `owner`, as the web card sends it).
 *
 *   Garden lead (his Threads view)
 *   └─ Prune the apple trees (holds "Ladder for the tall trees")
 *
 * The lead's session gets one line riding its next message (never a wake) naming the task and his
 * words (the leaders' line once the task read it still comes, as before); a chat Follow up, whose
 * words reach the lead's session themselves, adds no line.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-below-told'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the sessions' CLI itself, so the server's runner takes no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { ANSWERED_KEY, _clearAnsweredForTest } from '../../src/core/org/thread-answered-notes.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const LEAD_SID = '55555555-5555-6666-7777-0000000be001'
const CHILD_SID = '55555555-5555-6666-7777-0000000be002'
const CARD = 'th-be0e0001'
const WORDS = 'Use the long ladder from the shed for the tall trees, and ask someone to hold it.'
let base = ''
let leadId = ''
let childId = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** The child's card: its question to him. */
const childThreads = (): OrgThread[] => [
  { id: CARD, title: 'Ladder for the tall trees', titled: true, state: 'working', reply: 'The tall trees need a ladder: which one?', replyAt: ago(20), createdAt: ago(30), updatedAt: ago(20), by: 'task:child',
    messages: [{ id: 'tm-be0e0001', at: ago(30), text: 'Prune the tall apple trees too.', via: 'chat', answer: { text: 'Which ladder should I use?', at: ago(20) } }] },
] as OrgThread[]

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { phase: 'IN_PROGRESS', session_id: LEAD_SID, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(LEAD_SID, leadId, 'Garden', '/repo/garden', { title: 'Garden lead' })
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' })
  childId = (await addTask({ title: 'Prune the apple trees', project: 'Garden', parent_task_id: leadId })).task.id
  await updateTaskRaw(childId, { phase: 'IN_PROGRESS', session_id: CHILD_SID, threads_on: true } as never, { source: 'test' })
  await createSessionRecord(CHILD_SID, childId, 'Garden', '/repo/garden', { title: 'Prune the apple trees' })
  await updateSessionRecord(CHILD_SID, { process_status: 'idle' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${childId}.json`), JSON.stringify({ version: 1, taskId: childId, threads: childThreads() }))
}, 30_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his reply under a child\'s card, typed in the lead\'s Threads', () => {
  it('is filed on the child\'s card, and the lead hears at once that it went there, with his words', async () => {
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: WORDS, thread: CARD, owner: childId }),
    })
    expect(res.status).toBeLessThan(300)
    const body = await res.json() as { owner?: { task_id: string } }
    expect(body.owner?.task_id).toBe(childId)
    const card = (await readThreads(childId)).threads.find((t) => t.id === CARD)!
    expect(card.messages.map((m) => m.text)).toContain(WORDS)
    // Nothing of it on the lead's own Threads.
    expect((await readThreads(leadId)).threads.some((t) => t.messages.some((m) => m.text === WORDS))).toBe(false)
    const line = ridingLine(LEAD_SID, ANSWERED_KEY) ?? ''
    expect(line).toContain(`"Prune the apple trees" (${childId}): his reply on its card ${CARD} "Ladder for the tall trees", typed in your Threads, goes to it, not to you`)
    expect(line).toContain('Use the long ladder from the shed')
    // One line for it, riding the lead's next message (rideAnswered never wakes a session).
    expect(line.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(1)
  })

  it('a chat Follow up, whose words reach the lead\'s session themselves, adds no line', async () => {
    _clearAnsweredForTest()
    const before = ridingLine(LEAD_SID, ANSWERED_KEY) ?? ''
    await replyOnThread({ viewer: leadId, node: childId, threadId: CARD, text: 'And wear gloves for the thorny branches.', by: 'human', at: new Date().toISOString(), viewerHeard: true })
    expect(ridingLine(LEAD_SID, ANSWERED_KEY) ?? '').toBe(before)
  })
})
