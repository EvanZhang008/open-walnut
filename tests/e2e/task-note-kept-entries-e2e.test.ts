/**
 * A task note's kept entries on a real server, through every door a writer has: the op an agent calls
 * (task_note_write), the phone's route (/api/v1) and the web's. What is appended stays word for word
 * through a turn-end summary that rewrites every section, the lines that summary leaves out can be read
 * back through agent_memory_read, and the op's answer says which part of the note is whose.
 *
 * 2026-12-15: an agent appended dated entries to its task note; the next summaries folded them and
 * shortened the sections, with no mark and nothing kept. Only the session is faked here (its answer to
 * the hidden question); every text is made up.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-note-kept-entries-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { executeOp } from '../../src/ops/index.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { runTriage, __resetTriageRateLimiter } from '../../src/core/session-hooks/builtins.js'
import type { OnTurnCompletePayload } from '../../src/core/session-hooks/types.js'
import { KEPT_ENTRIES_HEADER, NOTE_LEFT_OUT_FILE, splitNote } from '../../src/core/note-sections.js'

const SID = 'note-kept-entries-session'
let base = ''
let taskId = ''

const SECTIONS = `## Executive Summary
Moving the port crane schedule to the new planner. Berth 1 is done.

## User Request
Move every berth's schedule to the new planner without losing a booking.

## Context
The old planner stops taking bookings in March.

## Progress
- [DONE] Berth 1 moved
- [WIP] Berth 2 dry run

## Work Log
- Berth 1 moved; ticket DOCK-101 closed.
- Dry run of berth 2 found two overlapping bookings on the night shift.`

const REWRITE_ALL = `EXEC_SUMMARY: Crane schedule move: berth 1 done, berth 2 in dry run.
USER_REQUEST: Move every berth to the new planner, no booking lost.
CONTEXT: Old planner stops in March.
PROGRESS: - [DONE] Berth 1\n- [WIP] Berth 2
WORK_LOG: rewrite: - Berth 1 moved (DOCK-101); berth 2 dry run started.
RECAP: Folded the note.
STATUS: succeeded
PHASE_SIGNAL: reconfirmed
USER_INTENT: autonomous`

const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: base })
const result = (r: Awaited<ReturnType<typeof op>>): Record<string, unknown> => {
  if (!r.ok) throw new Error(`op failed: ${r.message}`)
  return r.result as Record<string, unknown>
}

function fakeSession(answer: string): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (sessionRunner as any).sessions.set(SID, {
    sessionId: SID, askSideQuestion: vi.fn(async () => answer), detach: () => {}, kill: () => {}, get active() { return false },
  })
}

beforeAll(async () => {
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Crane schedule move' })).task.id
}, 40_000)

afterAll(async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (sessionRunner as any).sessions.delete(SID)
  await stopServer()
})

describe('a task note\'s kept entries, through a real server', () => {
  const ENTRIES = {
    op: 'Cell readings: north 14 bookings, south 9, east 0. East is the odd one.',
    opAgain: 'Side finding: the tide table import skips leap days.\n\n- reproduced twice',
    phone: 'From the phone: ask the pilot office for the March tide table.',
    web: 'From the web box: berth 3 crane is out on the 9th.',
  }

  it('a replace says which part the summary rewrites', async () => {
    const r = result(await op('task_note_write', { id: taskId, content: SECTIONS }))
    expect(r.outcome).toContain('The turn-end summary rewrites the note\'s sections')
    expect(r.outcome).toContain(KEPT_ENTRIES_HEADER)
    expect(r.keptEntriesChars).toBe(0)
  })

  it('the op, the phone route and the web route all append under the one kept header, each under its time', async () => {
    const first = result(await op('task_note_write', { id: taskId, mode: 'append', content: ENTRIES.op }))
    expect(first.outcome).toContain(`Entry added under "${KEPT_ENTRIES_HEADER}"`)
    expect(first.keptEntriesChars as number).toBeGreaterThan(ENTRIES.op.length)
    result(await op('task_note_write', { id: taskId, mode: 'append', content: ENTRIES.opAgain }))
    expect((await post(`/api/v1/tasks/${taskId}/notes`, { content: ENTRIES.phone })).status).toBe(200)
    expect((await post(`/api/tasks/${taskId}/notes`, { content: ENTRIES.web })).status).toBe(200)

    const note = (await getTask(taskId)).note ?? ''
    expect(note.startsWith(SECTIONS)).toBe(true)
    expect(note.split(KEPT_ENTRIES_HEADER)).toHaveLength(2)
    const entries = splitNote(note).entries
    expect(entries.match(/^### \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/gm)).toHaveLength(4)
    const at = Object.values(ENTRIES).map((e) => entries.indexOf(e))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at) // in the order written
  })

  it('a summary that rewrites every section leaves them word for word, and what it left out reads back', async () => {
    const before = (await getTask(taskId)).note ?? ''
    const kept = splitNote(before).entries
    __resetTriageRateLimiter()
    fakeSession(REWRITE_ALL)
    const task = await getTask(taskId)
    await runTriage({ sessionId: SID, taskId, task, session: { provider: 'claude-code', cwd: '/tmp/x' }, result: 'done', totalCost: 0, duration: 1, turnIndex: 1 } as OnTurnCompletePayload)

    // What an agent reads: task_get, whole.
    const got = result(await op('task_get', { id: taskId, fields: ['note'] }))
    const note = String((got.task as { note?: string } | undefined)?.note ?? got.note ?? '')
    expect(note).toContain('Berth 1 moved (DOCK-101); berth 2 dry run started.')
    expect(note).not.toContain('two overlapping bookings on the night shift') // the summary folded its own section
    expect(splitNote(note).entries).toBe(kept)

    // The folded line is not gone: the file the write op names holds it, read with the op it names.
    const left = result(await op('agent_memory_read', { task: taskId, file: NOTE_LEFT_OUT_FILE }))
    expect(JSON.stringify(left)).toContain('Dry run of berth 2 found two overlapping bookings on the night shift.')
    expect(JSON.stringify(left)).not.toContain('tide table import skips leap days')

    // The next write is told where the left-out lines are.
    const next = result(await op('task_note_write', { id: taskId, mode: 'append', content: 'One more entry.' }))
    expect(next.leftOutFile).toBe(NOTE_LEFT_OUT_FILE)
    expect(next.outcome).toContain(`agent_memory_read {"file":"${NOTE_LEFT_OUT_FILE}"}`)
    const entriesNow = splitNote((await getTask(taskId)).note ?? '').entries
    expect(entriesNow.startsWith(`${kept}\n\n### `)).toBe(true)
    expect(entriesNow.endsWith('One more entry.')).toBe(true)
  })

  it('an agent\'s replace sets the sections and leaves every entry; the person\'s own edit sets all of it', async () => {
    const kept = splitNote((await getTask(taskId)).note ?? '').entries
    const r = result(await op('task_note_write', { id: taskId, content: '## Progress\n- [TODO] a new plan' }))
    expect(r.outcome).toContain('its kept entries')
    expect(r.outcome).toContain('stay as they were')
    expect(r.keptEntriesChars).toBe(kept.length)
    expect(splitNote((await getTask(taskId)).note ?? '')).toEqual({ managed: '## Progress\n- [TODO] a new plan', entries: kept, header: true })

    // The web editor and the phone send the person's text: it is the whole note.
    const put = await fetch(`${base}/api/tasks/${taskId}/note`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'the person rewrote it all' }) })
    expect(put.status).toBe(200)
    expect((await getTask(taskId)).note).toBe('the person rewrote it all')
  })

  it('an entry with no text: the op refuses it, the phone\'s frozen route answers 200 and writes nothing', async () => {
    const r = await op('task_note_write', { id: taskId, mode: 'append', content: '   ' })
    expect(r.ok).toBe(false)
    const phone = await post(`/api/v1/tasks/${taskId}/notes`, { content: '' })
    expect(phone.status).toBe(200)
    expect(((await phone.json()) as { task: { note: string } }).task.note).toBe('the person rewrote it all')
    expect((await getTask(taskId)).note).toBe('the person rewrote it all')
  })

  it('an agent\'s replace with no text clears the sections and leaves the entries', async () => {
    result(await op('task_note_write', { id: taskId, mode: 'append', content: 'Still here.' }))
    const kept = splitNote((await getTask(taskId)).note ?? '').entries
    const r = result(await op('task_note_write', { id: taskId, content: '' }))
    expect(r.keptEntriesChars).toBe(kept.length)
    expect((await getTask(taskId)).note).toBe(`${KEPT_ENTRIES_HEADER}\n${kept}`)
  })

  it('an agent may not write Walnut\'s left-out file as a note of its own', async () => {
    const r = await op('agent_memory_write', { task: taskId, file: NOTE_LEFT_OUT_FILE, content: 'mine now' })
    expect(r.ok).toBe(false)
  })
})
