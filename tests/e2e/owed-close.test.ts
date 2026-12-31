/**
 * A session's close of a task that still holds something for the user keeps it open as Partial and
 * Needs you, through every route a session can close by (src/core/sessions/owed-to-user.ts).
 * A task must not read as done, to the user or to Main, while its own Progress still names a step
 * for the user.
 *
 * Every source of "the user still has this" (an open Progress item naming them, its status's ask,
 * an unanswered decision letter, an unanswered Board choice, a lead's thread waiting on them that names
 * it) times every close route: never a clean Done; a
 * ratchet fails on a source with no case here. A person's close, a close with nothing owed, a lead's
 * forced close with a reason, and another session's forced close quoting the user's words do close.
 * Only the Claude CLI is absent; session records are written directly.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-owed-close'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sendLetter } from '../../src/core/human-inbox/store.js'
import { setBoardHtml } from '../../src/core/boards/board-store.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { isPartial, openOwed } from '../../src/core/peers/structured-reply.js'
import { applyReportPhase } from '../../src/core/sessions/report-phase.js'
import { openNodeThread, patchThread, readThreads, withTaskAsks } from '../../src/core/org/threads-store.js'
import { prepareUserAskCapture } from '../../src/core/sessions/user-asks.js'
import type { Task } from '../../src/core/types.js'
import { choiceOptions } from '../helpers/choice-card.js'

let server: HttpServer
let base: string
let n = 0

const json = (method: string, url: string, body: unknown, sid?: string) => fetch(`${base}${url}`, {
  method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
  body: JSON.stringify(body),
})

type Route = { name: string; close: (t: Task, sid?: string, extra?: Record<string, unknown>) => Promise<Response> }
const ROUTES: Route[] = [
  { name: 'v1 POST complete', close: (t, sid, x) => json('POST', `/api/v1/tasks/${t.id}/complete`, { ...x }, sid) },
  { name: 'v1 PATCH phase', close: (t, sid, x) => json('PATCH', `/api/v1/tasks/${t.id}`, { phase: 'COMPLETE', ...x }, sid) },
  { name: 'v1 PATCH status done', close: (t, sid, x) => json('PATCH', `/api/v1/tasks/${t.id}`, { status: 'done', ...x }, sid) },
  { name: 'v1 batch phase', close: (t, sid) => json('POST', '/api/v1/tasks/batch/phase', { task_ids: [t.id], phase: 'COMPLETE' }, sid) },
  { name: 'PATCH phase', close: (t, sid, x) => json('PATCH', `/api/tasks/${t.id}`, { phase: 'COMPLETE', ...x }, sid) },
  { name: 'POST complete', close: (t, sid, x) => json('POST', `/api/tasks/${t.id}/complete`, { ...x }, sid) },
  { name: 'toggle complete', close: (t, sid, x) => json('POST', `/api/tasks/${t.id}/toggle-complete`, { ...x }, sid) },
  { name: 'batch phase', close: (t, sid) => json('POST', '/api/tasks/batch/phase', { task_ids: [t.id], phase: 'COMPLETE' }, sid) },
]

const PROGRESS = (item: string) => `## Executive Summary\nDone but one step.\n\n## Progress\n- [DONE] The comparison\n- [TODO] ${item}\n`

/** A decision letter the task's session sent him. */
async function letterTo(t: Task, sid: string, subject: string): Promise<void> {
  await sendLetter({
    subject, type: 'action_required', markdown: 'A or B?',
    actions: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], sender: { sessionId: sid, taskId: t.id },
  } as never)
}

/** Each way a task holds something for the user, set up on a fresh task with an idle session. */
const SOURCES: Record<string, (t: Task, sid: string) => Promise<void>> = {
  progress: async (t) => { await updateTaskRaw(t.id, { note: PROGRESS('You: resubmit the seed list by tomorrow') }, { emitEvent: true }) },
  ask: async (t) => {
    // A person sets its line, so it is a Needs you with nothing else behind it.
    expect((await json('PUT', `/api/v1/tasks/${t.id}/report`, { state: 'needs', ask: 'Pick the release name' })).status).toBe(200)
    await syncUserStatuses(null)
    expect((await getTask(t.id)).user_status).toMatchObject({ state: 'needs', ask: 'Pick the release name' })
  },
  letter: (t, sid) => letterTo(t, sid, 'Pick a design'),
  choice: async (t) => {
    await setBoardHtml(t.id, `<html><body><walnut-choice id="c1" title="Which host?" options="a:Mac,b:Cloud"></walnut-choice></body></html>`, { by: `task:${t.id}` })
  },
  // A lead can put a question on the user's Threads naming the task, which then tries to close.
  thread: async (t) => { await leadThread(t, 'Order the seeds for the garden beds?') },
}

/** The user's own words in the task's chat (what user_words must quote). */
async function said(task: Task, text: string): Promise<void> {
  // Strictly after the hold it answers (user_words counts only his words since then).
  await new Promise((r) => setTimeout(r, 5))
  const capture = await prepareUserAskCapture({ task: await getTask(task.id), message: text, inChat: true })
  expect(capture, 'his words are filed').not.toBeNull()
  await capture!.commit()
}
const HIS = 'I left the new seed list at the library desk'

const KIND = { user_kind: 'spending', user_kind_why: 'Ordering the seeds is a purchase for the user to approve' }
/** A lead's thread waiting on the user that names the task, asking `ask`. Only a task that keeps
 *  Threads holds its workers' closes (keepsThreads): this lead is a task with Threads on, which joins
 *  no Org team, so the matrix's workers in one project do not fold their same asks into one. */
async function leadThread(task: Task, ask: string): Promise<{ lead: Task; thread: string }> {
  const lead = await threadsLead(task.project)
  const th = await openNodeThread(lead.id, { title: 'Garden seed order', text: 'A new document is a seed list.', from: 'task', state: 'needs', tasks: [task.id], ref: task.id, ...KIND, options: [{ label: 'Go ahead' }, { label: 'Hold it' }] }, `task:${lead.id}`)
  await patchThread(lead.id, th.id, { ask, reply: 'The document the worker opened is a seed list; the order is ready to send.', state: 'needs', ...KIND, options: [{ label: 'Go ahead' }, { label: 'Hold it' }] } as never, `task:${lead.id}`)
  return { lead, thread: th.id }
}

/** A task that keeps Threads without being an Org node (Task.threads_on, the user turned them on). */
async function threadsLead(project: string): Promise<Task> {
  const added = (await addTask({ title: `Lead ${++n}`, project })).task
  await updateTaskRaw(added.id, { threads_on: true } as never, { emitEvent: true })
  return { ...added, threads_on: true } as Task
}

async function worker(project: string): Promise<{ task: Task; sid: string }> {
  const task = (await addTask({ title: `Worker ${++n}`, project })).task
  const sid = `sess-owed-${n}`
  await createSessionRecord(sid, task.id, project)
  await updateSessionRecord(sid, { process_status: 'idle' })
  await updateTaskRaw(task.id, { session_id: sid } as never, { emitEvent: true })
  await updateTask(task.id, { phase: 'IN_PROGRESS' })
  return { task: (await getTask(task.id)), sid }
}

/** A later session of the same task: the first one is archived first (one active session per task). */
async function laterSession(task: Task, sid: string): Promise<string> {
  await updateSessionRecord(sid, { process_status: 'stopped', archived: true, archive_reason: 'engine_switched:claude' } as never)
  const later = `${sid}-later`
  await createSessionRecord(later, task.id, 'Owed')
  await updateSessionRecord(later, { process_status: 'idle' })
  return later
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://localhost:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a session never closes a task the user still has something of', () => {
  for (const [source, setUp] of Object.entries(SOURCES)) {
    for (const route of ROUTES) {
      it(`${source} x ${route.name}: kept open as Partial and Needs you`, async () => {
        const { task, sid } = await worker('Owed')
        await setUp(task, sid)
        // Its own conclusion alone is asked once with nothing written (a misread line never flashes
        // on the user's Needs you); the same conclusion again is held.
        if (source === 'decision') {
          const first = await route.close(await getTask(task.id), sid)
          if (route.name.includes('batch')) expect(((await first.json()) as { failed?: { error: string }[] }).failed?.[0]?.error ?? '').toMatch(/^owed_to_user:/)
          else expect(first.status).toBe(409)
          expect((await getTask(task.id)).phase).toBe('IN_PROGRESS')
        }
        const res = await route.close(await getTask(task.id), sid)
        const body = await res.json() as { code?: string; failed?: { error: string }[] }
        if (route.name.includes('batch')) expect(body.failed?.[0]?.error ?? '').toMatch(/^owed_to_user:/)
        else { expect(res.status).toBe(409); expect(JSON.stringify(body)).toContain('owed_to_user') }
        const after = await getTask(task.id)
        expect(after.phase).toBe('NEED_ACTION')
        expect(isPartial(after.result_report)).toBe(true)
        // Every hold is written with its kind (owed-kind.ts), whichever source made it.
        expect(after.result_report?.owed?.kind, source).toBeTruthy()
        await syncUserStatuses(null)
        const s = (await getTask(task.id)).user_status
        expect(s?.state, JSON.stringify(s)).toBe('needs')
        expect(s?.ask ?? '').not.toBe('')
      }, 60_000)
    }
  }
})

describe('a close while a step of the user is left', () => {
  it('its own session closes it mid-turn with a step of the user left; the turn-end report cannot undo the hold', async () => {
    const lead = await worker('Owed')
    const { task, sid } = await worker('Owed')
    // With a lead, a done report would move it to WAITING for the lead to check, were it not held.
    await updateTask(task.id, { parent_task_id: lead.task.id })
    // Asked of him by letter: a note line alone would be the lead's to settle (owed-close-note-lines.test.ts).
    await letterTo(task, sid, 'Send the seed list again with "Shade bed" by tomorrow')
    await updateSessionRecord(sid, { process_status: 'running' })
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'All questions answered.', evidence: ['notes/order.md'] }, sid)
    expect(res.status).toBe(409)
    expect(JSON.stringify(await res.json())).toContain('Shade bed')
    const after = await getTask(task.id)
    expect(after.phase).toBe('NEED_ACTION')
    expect(after.result_report).toMatchObject({ result: 'All questions answered.', evidence: ['notes/order.md'] })
    expect(after.result_report?.not_done?.[0]).toContain('Shade bed')
    expect(after.result_report?.owed?.items[0]).toContain('Shade bed')

    // The turn ends and its own report says done (status-question.ts stores it, report-phase.ts
    // applies it): still Needs you, still NEED_ACTION.
    await updateSessionRecord(sid, { process_status: 'idle' })
    await new Promise((r) => setTimeout(r, 20))
    const ended = Date.now()
    const report = { state: 'done', at: new Date(ended).toISOString(), turn_ended_at: new Date(ended).toISOString(), now: 'Answered every question.' } as never
    await updateTaskRaw(task.id, { status_report: report }, { emitEvent: true })
    expect(await applyReportPhase(task.id, sid, report, ended)).not.toBe('WAITING')
    await syncUserStatuses(null)
    const later = await getTask(task.id)
    expect(later.phase).toBe('NEED_ACTION')
    expect(later.user_status?.state, JSON.stringify(later.user_status)).toBe('needs')
    expect(later.user_status?.ask ?? '').toContain('Shade bed')
  }, 60_000)

  it('a second close names the same items: the hold is not written again and its ask is not nested', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    await syncUserStatuses(null)
    const first = (await getTask(task.id)).result_report!
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)
    expect(res.status).toBe(409)
    const body = await res.json() as { items?: { text: string }[] }
    expect(body.items?.map((i) => i.text)).toEqual(first.owed!.items)
    const second = (await getTask(task.id)).result_report!
    expect(second.owed).toEqual(first.owed)
    expect(second.owed!.ask).not.toMatch(/Left for you.*Left for you/)
  }, 60_000)
})

describe('what ends a hold, and what still closes', () => {
  it('a person closes it whatever is left, and the hold ends with it', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {})).status).toBe(200)
    const done = await getTask(task.id)
    expect(done.phase).toBe('COMPLETE')
    expect(isPartial(done.result_report)).toBe(false)
  })

  for (const route of ROUTES) {
    it(`a person's close through ${route.name} ends the hold, settled as taken`, async () => {
      const { task, sid } = await worker('Owed')
      await SOURCES.progress(task, sid)
      expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
      const res = await route.close(await getTask(task.id))
      expect(res.status, await res.clone().text()).toBe(200)
      const done = await getTask(task.id)
      expect(done.phase).toBe('COMPLETE')
      expect(isPartial(done.result_report), JSON.stringify(done.result_report)).toBe(false)
      expect(done.result_report?.owed?.settled).toMatchObject({ how: 'taken', by: 'human' })
    })
  }

  it('a person\'s close that says what came of it keeps that result, and ends the hold', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Submitted it myself.' })).status).toBe(200)
    const done = await getTask(task.id)
    expect(done.result_report).toMatchObject({ result: 'Submitted it myself.', owed: { settled: { how: 'taken' } } })
    expect(isPartial(done.result_report)).toBe(false)
    // No caller header: the person on the primary wrote that result.
    expect(done.result_report).toMatchObject({ by: 'human', host: 'local', owed: { settled: { by: 'human' } } })
  })

  it('a close with a caller header Walnut cannot resolve still closes, but its result names an unknown writer and no host', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Submitted it.' }, 'sess-owed-no-such-record')
    expect(res.status, await res.clone().text()).toBe(200)
    const done = await getTask(task.id)
    expect(done.phase).toBe('COMPLETE')
    expect(done.result_report).toMatchObject({ result: 'Submitted it.', by: 'unknown', owed: { settled: { how: 'taken', by: 'unknown' } } })
    expect(done.result_report?.host).toBeUndefined()
    expect(done.result_report?.owed?.settled?.note ?? '').not.toMatch(/user/i)
  })

  // A person's (or an unresolved caller's) close that brings only part of the result keeps the rest
  // of the held result, and a report of mixed writers names none of them.
  const PERSON_CLOSERS = [
    { name: 'a person (no header)', sid: undefined as string | undefined, writer: { by: 'human', host: 'local' } },
    { name: 'an unresolved caller', sid: 'sess-owed-no-such-record', writer: { by: 'unknown' } },
  ]
  const PARTS = [
    { name: 'evidence only', body: { evidence: ['notes/receipt.md'] }, want: { result: 'Compared both plans.', evidence: ['notes/receipt.md'] }, mixed: true },
    { name: 'result only', body: { result: 'Submitted it myself.' }, want: { result: 'Submitted it myself.', evidence: ['notes/plans.md'] }, mixed: true },
    { name: 'result and evidence', body: { result: 'Submitted it myself.', evidence: ['notes/receipt.md'] }, want: { result: 'Submitted it myself.', evidence: ['notes/receipt.md'] }, mixed: false },
  ]
  for (const closer of PERSON_CLOSERS) {
    for (const part of PARTS) {
      it(`${closer.name}'s close with ${part.name} keeps the held fields it does not bring, with the right writer`, async () => {
        const { task, sid } = await worker('Owed')
        await SOURCES.progress(task, sid)
        expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Compared both plans.', evidence: ['notes/plans.md'] }, sid)).status).toBe(409)
        expect((await getTask(task.id)).result_report).toMatchObject({ result: 'Compared both plans.', evidence: ['notes/plans.md'], by: `task:${task.id}`, sessionId: sid })
        const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, part.body, closer.sid)
        expect(res.status, await res.clone().text()).toBe(200)
        const done = await getTask(task.id)
        expect(done.phase).toBe('COMPLETE')
        expect(done.result_report).toMatchObject({ ...part.want, owed: { settled: { how: 'taken', by: closer.writer.by } } })
        expect(isPartial(done.result_report)).toBe(false)
        expect(done.result_report?.sessionId).toBeUndefined()
        if (part.mixed) {
          expect(done.result_report?.by).toBe('unknown')
          expect(done.result_report?.host).toBeUndefined()
        } else {
          expect(done.result_report?.by).toBe(closer.writer.by)
          expect(done.result_report?.host).toBe(closer.writer.host)
        }
      })
    }
  }

  for (const closer of PERSON_CLOSERS) {
    it(`${closer.name}'s close with not_done only keeps the held result with its writer, and marks its not-done unknown`, async () => {
      const { task, sid } = await worker('Owed')
      await SOURCES.progress(task, sid)
      expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Compared both plans.', evidence: ['notes/plans.md'] }, sid)).status).toBe(409)
      expect((await getTask(task.id)).result_report).toMatchObject({ result: 'Compared both plans.', evidence: ['notes/plans.md'], by: `task:${task.id}`, sessionId: sid })
      const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { not_done: ['iOS not tested'] }, closer.sid)
      expect(res.status, await res.clone().text()).toBe(200)
      const done = await getTask(task.id)
      expect(done.phase).toBe('COMPLETE')
      expect(done.result_report).toMatchObject({
        result: 'Compared both plans.', evidence: ['notes/plans.md'], by: `task:${task.id}`, sessionId: sid,
        not_done: ['iOS not tested'], not_done_by: 'unknown', owed: { settled: { how: 'taken', by: closer.writer.by } },
      })
      expect(done.result_report?.host).toBeUndefined()
      expect(done.result_report?.settled).toBeUndefined()
      expect(isPartial(done.result_report)).toBe(true)
    })
  }

  it('a close with no result keeps the earlier result\'s own writer, whoever closes', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    const held = (await getTask(task.id)).result_report!
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {})).status).toBe(200)
    const done = (await getTask(task.id)).result_report!
    expect(done.by).toBe(held.by)
    expect(done.host).toBe(held.host)
    expect(done.owed?.settled).toMatchObject({ how: 'taken', by: 'human' })
  })

  it('a forced close by an id prefix settles the items on the task itself', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    const prefix = task.id.split('-')[0]
    expect((await json('POST', `/api/v1/tasks/${prefix}/complete`, {}, sid)).status).toBe(409)
    await said(task, HIS)
    expect((await json('POST', `/api/v1/tasks/${prefix}/complete`, { force: true, user_words: HIS, reason: 'The user left the new seed list at the library desk' }, sid)).status).toBe(200)
    const done = await getTask(task.id)
    expect(done.phase).toBe('COMPLETE')
    expect(done.result_report?.owed?.settled?.how).toBe('dropped')
  })

  it('a forced close with a new result records the closing session itself as its writer', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Compared both plans.' }, sid)).status).toBe(409)
    await said(task, HIS)
    expect((await getTask(task.id)).result_report).toMatchObject({ result: 'Compared both plans.', by: `task:${task.id}`, sessionId: sid })
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, user_words: HIS, reason: 'The user left the new seed list at the library desk', result: 'Seed list handed in, copy 42.' }, sid)
    expect(res.status, await res.clone().text()).toBe(200)
    const done = (await getTask(task.id)).result_report!
    expect(done).toMatchObject({ result: 'Seed list handed in, copy 42.', by: `task:${task.id}`, sessionId: sid, owed: { settled: { how: 'dropped', by: `task:${task.id}` } } })
    expect(done.host).toBeUndefined()
  })

  it('a forced close with no new result keeps the earlier result with the session that wrote it', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Compared both plans.', evidence: ['notes/plans.md'] }, sid)).status).toBe(409)
    await said(task, HIS)
    // A later session of the same task closes it: the result is still the first session's.
    const later = await laterSession(task, sid)
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, user_words: HIS, reason: 'The user left the new seed list at the library desk' }, later)
    expect(res.status, await res.clone().text()).toBe(200)
    const done = (await getTask(task.id)).result_report!
    expect(done).toMatchObject({ result: 'Compared both plans.', evidence: ['notes/plans.md'], by: `task:${task.id}`, sessionId: sid })
    expect(done.sessionId).not.toBe(later)
    expect(done.owed?.settled).toMatchObject({ how: 'dropped', by: `task:${task.id}` })
  })

  it('a forced close adding evidence by another session keeps the earlier result too, and names no single writer', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Compared both plans.' }, sid)).status).toBe(409)
    await said(task, HIS)
    const later = await laterSession(task, sid)
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, user_words: HIS, reason: 'The user left the new seed list at the library desk', evidence: ['notes/receipt.md'] }, later)
    expect(res.status, await res.clone().text()).toBe(200)
    const done = (await getTask(task.id)).result_report!
    expect(done).toMatchObject({ result: 'Compared both plans.', evidence: ['notes/receipt.md'], by: 'unknown', owed: { settled: { how: 'dropped', by: `task:${task.id}` } } })
    expect(done.sessionId).toBeUndefined()
    expect(done.host).toBeUndefined()
  })

  it('a session settles the user\'s items only with a note saying how', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    expect((await json('POST', `/api/v1/tasks/${task.id}/not-done`, { how: 'dropped' }, sid)).status).toBe(409)
    expect(isPartial((await getTask(task.id)).result_report)).toBe(true)
    expect((await json('POST', `/api/v1/tasks/${task.id}/not-done`, { how: 'taken', note: 'The user handed in the seed list' }, sid)).status).toBe(200)
    expect(isPartial((await getTask(task.id)).result_report)).toBe(false)
  })

  it('a not-done item already settled stays settled when a later close is held', async () => {
    const { task, sid } = await worker('Owed')
    await updateTaskRaw(task.id, { result_report: { via: 'reply', at: new Date().toISOString(), not_done: ['iOS not tested'], settled: { at: new Date().toISOString(), by: 'human', how: 'dropped' } } } as never, { emitEvent: true })
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    expect((await getTask(task.id)).result_report?.not_done).toEqual(['[TODO] You: resubmit the seed list by tomorrow'])
  })

  it('the not-done settle ends the hold: no longer Needs you', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    expect((await json('POST', `/api/v1/tasks/${task.id}/not-done`, { how: 'taken', note: 'handed it in myself' })).status).toBe(200)
    const after = await getTask(task.id)
    expect(after.result_report?.owed?.settled?.how).toBe('taken')
    expect(isPartial(after.result_report)).toBe(false)
    await syncUserStatuses(null)
    expect((await getTask(task.id)).user_status?.ask ?? '').not.toContain('Left for you')
  })

  it('a session closes a task with nothing left for the user; its own open item does not hold it', async () => {
    const { task, sid } = await worker('Owed')
    await updateTaskRaw(task.id, { note: PROGRESS('Ship the user-status fix') }, { emitEvent: true })
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(200)
    expect((await getTask(task.id)).phase).toBe('COMPLETE')
  })

  it('Main and a lead are never held', async () => {
    for (const role of ['main', 'lead'] as const) {
      const { task, sid } = await worker('Owed')
      await updateTaskRaw(task.id, { org_role: role } as never, { emitEvent: true })
      await SOURCES.progress(task, sid)
      expect((await json('PATCH', `/api/v1/tasks/${task.id}`, { phase: 'COMPLETE' }, sid)).status, role).toBe(200)
    }
  })

  it('force works only once a hold named the items; it settles them and keeps its own not-done Partial', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    const reason = 'The user left the new seed list at the library desk'
    // A force before any hold is held first, so the items are named.
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason }, sid)).status).toBe(409)
    await said(task, HIS)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason: 'short' }, sid)).status).toBe(409)
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, user_words: HIS, reason, result: 'Shipped.', evidence: ['run 42'], not_done: ['iOS not tested'] }, sid)
    expect(res.status).toBe(200)
    expect((await res.json() as { owed_settled?: string[] }).owed_settled?.[0]).toContain('You: resubmit the seed list')
    const done = await getTask(task.id)
    expect(done.phase).toBe('COMPLETE')
    expect(done.result_report).toMatchObject({ result: 'Shipped.', evidence: ['run 42'], not_done: ['iOS not tested'] })
    expect(done.result_report?.settled).toBeUndefined()
    expect(done.result_report?.owed?.settled).toMatchObject({ how: 'dropped', note: reason })
    expect(isPartial(done.result_report)).toBe(true)
  })

  it('a force settles only what this closer was told: an item found after the hold is held again', async () => {
    const { task, sid } = await worker('Owed')
    await SOURCES.progress(task, sid)
    const body = { force: true, user_words: HIS, reason: 'The user left the new seed list at the library desk' }
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    await said(task, HIS)
    await SOURCES.letter(task, sid)
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, body, sid)
    expect(res.status).toBe(409)
    expect(JSON.stringify(await res.json())).toContain('Pick a design')
    // His words came before the new item was named: they settle only what he saw.
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, body, sid)).status).toBe(409)
    await said(task, 'Picked design A as well')
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { ...body, user_words: 'Picked design A as well' }, sid)).status).toBe(200)
  })

  it('a lead closing its worker meets the same gate: held first, then its forced close settles the items', async () => {
    const lead = await worker('Owed')
    const { task } = await worker('Owed')
    await updateTask(task.id, { parent_task_id: lead.task.id })
    await updateTaskRaw(task.id, { note: PROGRESS('You: approve the release') }, { emitEvent: true })
    const body = { force: true, reason: 'not in use any more by anyone' }
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, body, lead.sid)).status).toBe(409)
    // The hold is the lead's to settle, so the task keeps its phase and stays off the user's Needs you.
    expect((await getTask(task.id)).phase).toBe('IN_PROGRESS')
    expect((await getTask(task.id)).result_report?.owed?.toCloser).toBe(true)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, body, lead.sid)).status).toBe(200)
    expect((await getTask(task.id)).result_report?.owed?.settled?.how).toBe('dropped')
  })
})

describe('a lead\'s close is answered to the lead, never put on the user\'s Needs you', () => {
  // A lead closing a router-made task whose stale note still said
  // "[WAIT] You:" put three items on the user's Needs you for a decision the VP had already made.
  for (const kind of ['org lead', 'parent task'] as const) {
    it(`${kind}: 409 names the items to the caller, the task keeps its phase and Partial, Needs you stays clear, a force closes it`, async () => {
      const lead = await worker('Owed')
      const { task, sid } = await worker('Owed')
      if (kind === 'org lead') await updateTaskRaw(lead.task.id, { org_role: 'lead' } as never, { emitEvent: true })
      else await updateTask(task.id, { parent_task_id: lead.task.id })
      await updateTaskRaw(task.id, { note: PROGRESS('You: get the python3.9 function list') }, { emitEvent: true })
      const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, lead.sid)
      expect(res.status).toBe(409)
      const body = JSON.stringify(await res.json())
      expect(body).toContain('owed_to_user')
      expect(body).toContain('python3.9 function list')
      expect(body).toMatch(/yours to settle/)
      const held = await getTask(task.id)
      // The protection stays: nothing is dropped, the items are on the result, the phase is untouched.
      expect(held.phase).toBe('IN_PROGRESS')
      expect(isPartial(held.result_report)).toBe(true)
      expect(held.result_report?.owed).toMatchObject({ toCloser: true, told: [lead.task.id] })
      await syncUserStatuses(null)
      expect((await getTask(task.id)).user_status?.state).not.toBe('needs')
      // A later report of its own does not move it to NEED_ACTION for the lead's hold either.
      await applyReportPhase(task.id, sid, { state: 'done' } as never, Date.now())
      expect((await getTask(task.id)).phase).not.toBe('NEED_ACTION')
      const forced = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason: 'The user\'s items were settled by the lead: not Personal work.' }, lead.sid)
      expect(forced.status).toBe(200)
      expect((await getTask(task.id)).phase).toBe('COMPLETE')
    }, 60_000)
  }

  it('a lead\'s hold turns into the user\'s once a non-lead close is held by the same items', async () => {
    const lead = await worker('Owed')
    const peer = await worker('Owed')
    const { task, sid } = await worker('Owed')
    await updateTask(task.id, { parent_task_id: lead.task.id })
    await letterTo(task, sid, 'Approve the release')
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, lead.sid)).status).toBe(409)
    expect((await getTask(task.id)).result_report?.owed?.toCloser).toBe(true)
    // A peer's close (forced past task_in_use, as the task now reads Partial) is held by the same items.
    const peerClose = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason: 'A peer thinks this is done now.' }, peer.sid)
    expect(peerClose.status).toBe(409)
    expect(JSON.stringify(await peerClose.json())).toContain('owed_to_user')
    const after = await getTask(task.id)
    expect(after.result_report?.owed?.toCloser).toBeUndefined()
    expect(after.phase).toBe('NEED_ACTION')
    await syncUserStatuses(null)
    expect((await getTask(task.id)).user_status?.state).toBe('needs')
  }, 60_000)
})

describe('every way a task waits on the user holds a close', () => {
  it('ratchet: each OwedSource has a case in SOURCES above (a new way to wait on him that closes fails here)', async () => {
    const src = await fs.readFile(new URL('../../src/core/sessions/owed-to-user.ts', import.meta.url), 'utf8')
    const union = /export type OwedSource\s*=\s*((?:'[a-z_]+'\s*\|?\s*)+);/.exec(src)?.[1]
    expect(union, 'OwedSource not found in owed-to-user.ts').toBeTruthy()
    // `held` is a hold's own memory of the others, covered by every hold below.
    const members = [...union!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).filter((m) => m !== 'held').sort()
    expect(Object.keys(SOURCES).sort(), 'A new OwedSource: add a SOURCES case that sets it up').toEqual(members)
  })

  it.each([['of its own', true], ['of its lead', false]])('a Board choice holds the close when a card %s has it, though no status lists it then', async (_whose, own) => {
    expect((await json('PUT', '/api/config', { experimental: { brief_off: true } })).status).toBe(200)
    try {
      const { task, sid } = await worker('Owed by a card')
      const lead = own ? null : await threadsLead('Owed by a card')
      if (own) await updateTaskRaw(task.id, { threads_on: true } as never, { emitEvent: true })
      const board = lead?.id ?? task.id
      await setBoardHtml(board, `<html><body><walnut-choice id="mulch" title="Which mulch?" options="a:Straw,b:Bark" task="${task.id}"></walnut-choice></body></html>`, { by: `task:${board}` })
      await vi.waitFor(async () => expect((await readThreads(board)).threads.filter((t) => t.choice?.id === 'mulch' && t.state === 'needs')).toHaveLength(1), { timeout: 10_000 })
      await syncUserStatuses(new Set([task.id]))
      const close = () => json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)
      const first = await close()
      expect(first.status, JSON.stringify(first.body)).toBe(409)
      expect((await getTask(task.id)).result_report?.not_done, 'once, whichever card has it').toEqual(['Answer the Board choice "Which mulch?"'])
      expect((await json('PUT', `/api/v1/tasks/${board}/board/choices/mulch`, { option: 'b' })).status).toBe(200)
      expect((await close()).status, 'answered: nothing holds it').toBe(200)
    } finally {
      expect((await json('PUT', '/api/config', { experimental: { brief_off: false } })).status).toBe(200)
    }
  })

  it('only the user settles what waits on him: its own session\'s force needs his words, quoted', async () => {
    // Its own project, with no lead in it: what its note leaves for him is his.
    const { task, sid } = await worker('Alone')
    // His first words to the task, from before the hold: they never settle what it names later.
    await said(task, 'Please look at the new garden catalog for me')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason: 'The user left the new seed list at the library desk', user_words: 'Please look at the new garden catalog for me' }, sid)).status).toBe(409)
    const reason = 'The user left the new seed list at the library desk'
    const bare = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason }, sid)
    expect(bare.status).toBe(409)
    expect(JSON.stringify(await bare.json())).toContain('force needs user_words')
    // Words he never wrote do not count.
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason, user_words: 'Sure, drop it' }, sid)).status).toBe(409)
    expect((await getTask(task.id)).phase).toBe('NEED_ACTION')
    await said(task, 'Done, I handed in the seed list myself')
    // Its own session is not shown his words again: the first force quoting them closes it.
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason, user_words: 'Done, I handed in the seed list myself' }, sid)).status).toBe(200)
    expect((await getTask(task.id)).phase).toBe('COMPLETE')
  }, 60_000)
})

describe('what does not hold, and who settles', () => {
  it('a thread that went to several tasks ("which first?") holds the last one open', async () => {
    const { task, sid } = await worker('Wide')
    const other = await worker('Wide')
    const lead = await threadsLead('Wide')
    await updateTask(task.id, { parent_task_id: lead.id })
    await updateTask(other.task.id, { parent_task_id: lead.id })
    await openNodeThread(lead.id, { title: 'Order', text: 'Which goes first? The importer is ready to ship; the exporter still waits on review.', from: 'task', state: 'needs', options: choiceOptions('The importer', 'The exporter'), tasks: [task.id, other.task.id], ...KIND }, `task:${lead.id}`)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Shipped the importer.' }, sid)).status).toBe(200)
    const last = await json('POST', `/api/v1/tasks/${other.task.id}/complete`, { result: 'Shipped the exporter.' }, other.sid)
    expect(last.status).toBe(409)
    expect((await last.json() as { items: Array<{ source: string }> }).items.map((i) => i.source)).toEqual(['thread'])
  })

  it('the words of a close hold nothing: what is not done is on its result, as Partial', async () => {
    const { task, sid } = await worker('Owed')
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Whether to order is the user\'s decision.', not_done: ['The land is still running'] }, sid)
    expect(res.status, await res.clone().text()).toBe(200)
    expect((await getTask(task.id)).result_report?.not_done).toEqual(['The land is still running'])
  })

  it('an item an older Walnut read from the conclusion (owed.said) still holds until it is settled: he has it on Needs you', async () => {
    const { task, sid } = await worker('Owed')
    const items = ['Whether to repaint is his decision', 'You: pick the color']
    await updateTaskRaw(task.id, { result_report: { via: 'complete', at: new Date().toISOString(), by: 'human', result: 'A paint list.', not_done: items,
      owed: { items, said: [items[0]], ask: `Left for you: ${items.join('; ')}`, at: new Date().toISOString(), by: 'human', told: [] } } } as never, { emitEvent: true })
    const held = await json('POST', `/api/v1/tasks/${task.id}/complete`, { result: 'Reported the paint list.' }, sid)
    expect(held.status).toBe(409)
    expect((await held.json() as { items: Array<{ text: string }> }).items.map((i) => i.text)).toEqual(items)
  })

  it('the ask keeps another item of the user beside the thread\'s question', async () => {
    const { task, sid } = await worker('Mixed')
    await leadThread(task, 'Order the paint for the garden shed?')
    await SOURCES.progress(task, sid)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    const ask = (await getTask(task.id)).result_report?.owed?.ask ?? ''
    expect(ask).toContain('Order the paint for the garden shed?')
    expect(ask).toContain('resubmit the seed list')
  })

  it('another team\'s lead settles nothing of the user with a reason alone; the task\'s own lead does', async () => {
    // Its own project: the same ask in one team folds to one (the matrix above asks it in Owed).
    const own = await worker('Teams')
    // A lead of another project's team.
    const other = await worker('Elsewhere')
    await updateTaskRaw(other.task.id, { org_role: 'lead' } as never, { emitEvent: true })
    const { task, sid } = await worker('Teams')
    await updateTask(task.id, { parent_task_id: own.task.id })
    await SOURCES.letter(task, sid)
    const body = { force: true, reason: 'Settled by a lead: not the user\'s.' }
    // Each is held once (the items named to it), then forces.
    for (let i = 0; i < 3; i++) expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, body, other.sid)).status).toBe(409)
    // Another team's lead is not its lead: the hold is the user's, on his Needs you, not answered to that lead.
    const held = await getTask(task.id)
    expect(held.phase).toBe('NEED_ACTION')
    expect(held.result_report?.owed?.toCloser).toBeUndefined()
    await syncUserStatuses(null)
    const st = (await getTask(task.id)).user_status
    expect(st?.state, JSON.stringify(st)).toBe('needs')
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, body, own.sid)).status).toBe(409)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, body, own.sid)).status).toBe(200)
  }, 60_000)
})

describe('a look that found a decision for the user', () => {
  // Passing a decision to the lead does not settle it: a worker that marks the user's step [DONE]
  // because it was passed on must not complete while its lead's thread still asks the user that
  // question and names the worker.
  it('its close is held, it waits on the user once, his answer lets it finish, then it closes', async () => {
    // Its own project: the matrix above asks the same words, and one team asking it folds to one ask.
    const { task, sid } = await worker('Seeds')
    const ask = 'Order the seeds for the garden beds?'
    const { lead, thread } = await leadThread(task, ask)
    await updateTask(task.id, { parent_task_id: lead.id })
    await updateTaskRaw(task.id, {
      note: '## Executive Summary\nThe new document is a seed list. Whether to order it is the user\'s decision, passed to the lead.\n\n## Progress\n- [DONE] Identify the document\n- [DONE] You: decide whether to order the seeds (passed to the lead)\n',
    }, { emitEvent: true })
    await updateSessionRecord(sid, { process_status: 'running' })
    const close = await json('POST', `/api/v1/tasks/${task.id}/complete`, {
      result: 'The new document is a seed list; whether to order is the user\'s decision (reported to the lead).',
      not_done: ['Whether to order the seeds is the user\'s decision'],
    }, sid)
    expect(close.status).toBe(409)
    const why = JSON.stringify(await close.json())
    expect(why).toContain('owed_to_user')
    expect(why).toContain(ask)
    expect(why).toContain('not when his decision was handed on')
    const held = await getTask(task.id)
    expect(held.phase).toBe('NEED_ACTION')
    expect(isPartial(held.result_report)).toBe(true)
    // Its turn ends: what the user reads now.
    await updateSessionRecord(sid, { process_status: 'idle' })
    await syncUserStatuses(null)
    // On the task, in the thread's own words. The lead's thread asks him too, until the lead says that the task asks it.
    const st = (await getTask(task.id)).user_status
    expect(st, JSON.stringify(st)).toMatchObject({ state: 'needs', ask })
    const onLead = async () => (await withTaskAsks(lead.id, (await readThreads(lead.id)).threads)).find((t) => t.id === thread)
    expect(await onLead()).toMatchObject({ state: 'needs' })
    await patchThread(lead.id, thread, { ask_owner: task.id }, `task:${lead.id}`)
    expect(await onLead()).toMatchObject({ state: 'pending', askedIn: { task: task.id, via: 'owner' } })
    // Its own session cannot force past it without his words.
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason: 'Handed the order decision to the lead' }, sid)).status).toBe(409)
    expect((await getTask(task.id)).phase).toBe('NEED_ACTION')
    // He answers in the task; it sends the order and closes, quoting him.
    await said(task, 'yes order it')
    const body = { force: true, reason: 'The user said order; seeds ordered, list saved', user_words: 'yes order it', result: 'Ordered the seeds; list saved.', not_done: [] }
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, body, sid)
    expect(res.status, await res.clone().text()).toBe(200)
    const done = await getTask(task.id)
    expect(done.phase).toBe('COMPLETE')
    expect(done.result_report?.owed?.settled).toMatchObject({ how: 'dropped' })
    // The lead's thread does not ask him again once the task is done: it went quiet for the lead.
    const after = (await withTaskAsks(lead.id, (await readThreads(lead.id)).threads)).find((t) => t.id === thread)
    expect(after?.state).toBe('pending')
  }, 60_000)

  it('he closes the held task himself: the lead\'s thread that asked it goes quiet too, found by the place the hold keeps', async () => {
    const { task, sid } = await worker('Bulbs')
    const ask = 'Plant the bulbs before the first frost?'
    const { lead, thread } = await leadThread(task, ask)
    await updateTask(task.id, { parent_task_id: lead.id })
    const stored = async () => (await readThreads(lead.id)).threads.find((t) => t.id === thread)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    expect(Object.values((await getTask(task.id)).result_report?.owed?.threads ?? {})).toEqual([[`${lead.id}/${thread}`]])
    expect((await stored())?.state).toBe('needs')
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {})).status).toBe(200)
    expect((await getTask(task.id)).phase).toBe('COMPLETE')
    expect((await stored())?.state).toBe('pending')
  }, 60_000)
})
