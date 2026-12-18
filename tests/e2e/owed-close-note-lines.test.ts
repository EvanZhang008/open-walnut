/**
 * A refused close never makes the user a Needs you out of its task's own note lines (experiment
 * needs_his_kinds_only, src/core/sessions/owed-to-user.ts noteLinesOnly). 2026-12-18: a peer's close of
 * a task was held because the task's note still had a "[TODO] You:" line, done a month before; the hold
 * put it on his Needs you, and a second close wrote it again. No agent said the line is his: with the
 * switch on, such a hold answers its closer as a lead's does (Partial, phase kept, its lead settles), and
 * a decision that is his reaches him only through a door that names its kind and is read.
 * Only the Claude CLI is absent; session records are written directly.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-owed-close-note-lines'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { isPartial } from '../../src/core/peers/structured-reply.js'
import type { Task } from '../../src/core/types.js'
import { log } from '../../src/logging/index.js'
import { __resetNoteHoldTold } from '../../src/core/sessions/owed-note-lines.js'

let server: HttpServer
let base: string
let n = 0

const json = (method: string, url: string, body: unknown, sid?: string) => fetch(`${base}${url}`, {
  method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
  body: JSON.stringify(body),
})
// The gate needs the card read it rides with (threads_card_whole) on too.
const setSwitch = async (on: boolean) => expect((await json('PUT', '/api/config', { experimental: { needs_his_kinds_only: on, threads_card_whole: true } })).status).toBe(200)

// The case's shape, in invented words: a step of the user's that was done long ago, still [TODO] in the note.
const STALE = 'You: sign in to the garden sensor hub once so it can sync'
const NOTE = (line: string) => `## Executive Summary\nThe hub syncs every night now.\n\n## Progress\n- [DONE] The sync script\n- [TODO] ${line}\n`
const FIXED = (line: string) => NOTE(line).replace('[TODO]', '[DONE]')
/** Its user status once the status passes settled (a pass begun earlier may still be writing it). */
async function settledState(id: string): Promise<string | undefined> {
  let state: string | undefined
  await expect.poll(async () => { await syncUserStatuses(null); state = (await getTask(id)).user_status?.state; return state }, { timeout: 10_000 }).toBeDefined()
  return state
}

async function worker(project = 'NoteLines'): Promise<{ task: Task; sid: string }> {
  const task = (await addTask({ title: `Worker ${++n}`, project })).task
  const sid = `sess-note-${n}`
  await createSessionRecord(sid, task.id, project)
  await updateSessionRecord(sid, { process_status: 'idle' })
  await updateTaskRaw(task.id, { session_id: sid } as never, { emitEvent: true })
  await updateTask(task.id, { phase: 'IN_PROGRESS' })
  return { task: await getTask(task.id), sid }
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

describe('a hold made only of the note\'s own lines is not his Needs you', () => {
  it('a peer\'s close: 409 to the peer, Partial, phase kept, no Needs you; the same close again writes nothing; its lead settles it', async () => {
    await setSwitch(true)
    const lead = await worker()
    const peer = await worker()
    const { task } = await worker()
    await updateTask(task.id, { parent_task_id: lead.task.id })
    await updateTaskRaw(task.id, { note: NOTE(STALE) }, { emitEvent: true })
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, peer.sid)
    expect(res.status).toBe(409)
    const body = JSON.stringify(await res.json())
    expect(body).toContain('owed_to_user')
    expect(body).toContain('sign in to the garden sensor hub')
    expect(body).toMatch(/no one said they are his/)
    expect(body).toMatch(/names its kind/)
    const held = await getTask(task.id)
    expect(held.phase).toBe('IN_PROGRESS')
    expect(isPartial(held.result_report)).toBe(true)
    expect(held.result_report?.owed).toMatchObject({ toCloser: true, fromNote: true, told: [peer.task.id] })
    expect(await settledState(task.id)).not.toBe('needs')
    // The case closed twice: the second close is refused again and writes nothing.
    const at = held.result_report!.at
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, peer.sid)).status).toBe(409)
    const again = await getTask(task.id)
    expect(again.result_report?.at).toBe(at)
    expect(again.phase).toBe('IN_PROGRESS')
    // Its lead is held by the same lines (a force before it was told is held first), still not his,
    // then settles them with a reason.
    const reason = 'The hub sign-in was done on 11-19; the note line is stale.'
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason }, lead.sid)).status).toBe(409)
    expect((await getTask(task.id)).result_report?.owed).toMatchObject({ toCloser: true })
    expect((await getTask(task.id)).phase).toBe('IN_PROGRESS')
    const forced = await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason }, lead.sid)
    expect(forced.status).toBe(200)
    expect((await getTask(task.id)).phase).toBe('COMPLETE')
  }, 60_000)

  it('its own session\'s close: held to itself, told to bring the note up to date, never his Needs you', async () => {
    await setSwitch(true)
    const { task, sid } = await worker()
    await updateTaskRaw(task.id, { note: NOTE(STALE) }, { emitEvent: true })
    const res = await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)
    expect(res.status).toBe(409)
    expect(JSON.stringify(await res.json())).toMatch(/task_note_write/)
    expect((await getTask(task.id)).phase).toBe('IN_PROGRESS')
    expect(await settledState(task.id)).not.toBe('needs')
  }, 60_000)

  it('switch off: the same close is his Needs you, as before', async () => {
    await setSwitch(false)
    const peer = await worker()
    const { task } = await worker()
    await updateTaskRaw(task.id, { note: NOTE(STALE) }, { emitEvent: true })
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, peer.sid)).status).toBe(409)
    const after = await getTask(task.id)
    expect(after.phase).toBe('NEED_ACTION')
    expect(after.result_report?.owed?.fromNote).toBeUndefined()
    expect(await settledState(task.id)).toBe('needs')
  }, 60_000)

  it('a note line beside an ask already in front of him is held as his, as before', async () => {
    await setSwitch(true)
    const peer = await worker()
    const { task } = await worker()
    await updateTaskRaw(task.id, { note: NOTE(STALE) }, { emitEvent: true })
    expect((await json('PUT', `/api/v1/tasks/${task.id}/report`, { state: 'needs', ask: 'Pick the hub name' })).status).toBe(200)
    await syncUserStatuses(null)
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, peer.sid)).status).toBe(409)
    const after = await getTask(task.id)
    expect(after.phase).toBe('NEED_ACTION')
    expect(after.result_report?.owed?.fromNote).toBeUndefined()
  }, 60_000)

  // 2026-12-18 review: a lead's hold dropped fromNote; with the note then fixed, the next close by
  // anyone else read the held item as his.
  for (const first of ['peer then lead', 'lead'] as const) {
    it(`${first} held it, the note is fixed, its own session closes: still not his Needs you`, async () => {
      await setSwitch(true)
      const lead = await worker()
      const peer = await worker()
      const { task, sid } = await worker()
      await updateTask(task.id, { parent_task_id: lead.task.id })
      await updateTaskRaw(task.id, { note: NOTE(STALE) }, { emitEvent: true })
      if (first === 'peer then lead') expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, peer.sid)).status).toBe(409)
      expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason: 'The sign-in was done on 11-19 already.' }, lead.sid)).status).toBe(409)
      expect((await getTask(task.id)).result_report?.owed).toMatchObject({ toCloser: true, fromNote: true })
      await updateTaskRaw(task.id, { note: FIXED(STALE) }, { emitEvent: true })
      expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
      const t = await getTask(task.id)
      expect(t.phase).toBe('IN_PROGRESS')
      expect(t.result_report?.owed).toMatchObject({ toCloser: true, fromNote: true })
      expect(await settledState(task.id)).not.toBe('needs')
    }, 60_000)
  }

  it('only a task above it settles a note-lines hold: its own session and a peer are refused, its lead settles it', async () => {
    await setSwitch(true)
    const lead = await worker()
    const peer = await worker()
    const { task, sid } = await worker()
    await updateTask(task.id, { parent_task_id: lead.task.id })
    await updateTaskRaw(task.id, { note: NOTE('You: resubmit the permit form by tomorrow') }, { emitEvent: true })
    expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
    for (const who of [sid, peer.sid]) {
      const r = await json('POST', `/api/v1/tasks/${task.id}/not-done`, { how: 'dropped', note: 'It was done already, the note was stale.' }, who)
      expect(r.status).toBe(409)
      const body = JSON.stringify(await r.json())
      expect(body).toContain('not_above')
      expect(body).toContain(lead.task.id)
    }
    expect(isPartial((await getTask(task.id)).result_report)).toBe(true)
    expect((await json('POST', `/api/v1/tasks/${task.id}/not-done`, { how: 'dropped', note: 'The lead checked: the permit form went in on time.' }, lead.sid)).status).toBe(200)
    expect(isPartial((await getTask(task.id)).result_report)).toBe(false)
  }, 60_000)

  it('the first open lead above it with a live session is told once, never the closer itself', async () => {
    await setSwitch(true)
    __resetNoteHoldTold()
    const rows: Array<{ msg: string; data: Record<string, unknown> }> = []
    const info = log.task.info.bind(log.task)
    const spy = vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }); info(msg, data) }) as never)
    try {
      const lead = await worker()
      const { task, sid } = await worker()
      await updateTask(task.id, { parent_task_id: lead.task.id })
      await updateTaskRaw(task.id, { note: NOTE('You: resubmit the permit form by tomorrow') }, { emitEvent: true })
      const r = await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)
      expect(JSON.stringify(await r.json())).toContain(lead.task.id)
      // Rows of this task only: an earlier case's tell may still be on its way.
      const mine = () => rows.filter((x) => x.msg.startsWith('note-lines hold:') && x.data.taskId === task.id)
      await expect.poll(() => mine()[0]?.data, { timeout: 10_000 }).toMatchObject({ taskId: task.id, lead: lead.task.id })
      expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, {}, sid)).status).toBe(409)
      await new Promise((r) => setTimeout(r, 300))
      expect(mine().length).toBe(1)
    } finally { spy.mockRestore() }
  }, 60_000)

  it('a lead\'s own close is told to nobody else', async () => {
    await setSwitch(true)
    __resetNoteHoldTold()
    const rows: string[] = []
    const info = log.task.info.bind(log.task)
    const spy = vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push(msg); info(msg, data) }) as never)
    try {
      const lead = await worker()
      const { task } = await worker()
      await updateTask(task.id, { parent_task_id: lead.task.id })
      await updateTaskRaw(task.id, { note: NOTE(STALE) }, { emitEvent: true })
      expect((await json('POST', `/api/v1/tasks/${task.id}/complete`, { force: true, reason: 'The sign-in was done on 11-19 already.' }, lead.sid)).status).toBe(409)
      await new Promise((r) => setTimeout(r, 300))
      expect(rows.filter((m) => m.startsWith('note-lines hold:'))).toEqual([])
    } finally { spy.mockRestore() }
  }, 60_000)
})
