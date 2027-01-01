/**
 * A delete of a task while a session of it runs, on real processes: one rule wherever it is asked
 * (src/core/task-manager.ts deleteTask, src/core/leader/delete-check.ts).
 *
 *   - asked on the phone with the Mac there, or away: refused 409, in the same words, and the session goes on;
 *   - with `force`, or after a stop: the session ends and the task is gone, on both once the Mac is back;
 *   - a delete made away that meets a session running on the Mac: the task is there on both, and says so;
 *   - a session the Mac has no record of (its task is gone) is ended by the phone's stop.
 *
 * The Mac's server runs in this process, the companion is a child with the session runtime in it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-delete-live'))
import { getTask, linkSession } from '../../src/core/task-manager.js'
import { createSessionRecord, deleteSessionRecords, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { handleSessionControlRelay } from '../../src/core/sessions/session-controls.js'
import { getConnectedDaemonConnection } from '../../src/providers/daemon-connection.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { macAndCompanion, type MacAndCompanion } from '../helpers/mac-and-companion.js'

let w: MacAndCompanion
beforeAll(async () => { w = await macAndCompanion() }, 420_000)
afterAll(async () => { await w?.stop() }, 60_000)

const LONG = 'snapshot-long-turn:900000'
const back = async () => { w.macReturns(); await w.waitFor(async () => !(await w.leads()) && getConnectedDaemonConnection(CLOUD_BOX_HOST_ALIAS)?.connected, 120_000, 'the Mac to lead') }
const onMac = async (id: string) => await getTask(id).then((t) => t.id === id, () => false)
const del = (id: string, q = '') => w.phone('DELETE', `/api/v1/tasks/${id}${q}`)
const listed = async (sid: string): Promise<string | undefined> => (await w.phone('GET', '/api/v1/sessions')).body.sessions?.find((s: any) => s.id === sid)?.process_status
/** What that machine itself says of the process, asked over the Mac's link. */
const alive = async (sid: string): Promise<boolean> => (await getConnectedDaemonConnection(CLOUD_BOX_HOST_ALIAS)!.send('status', { sid })).alive === true
const REFUSED = (sid: string) => ({ status: 409, body: { error: { code: 'conflict', message: `Cannot delete task: has active sessions: ${sid}` }, active_session_ids: [sid] } })

async function started(title: string, message: string): Promise<{ id: string; sid: string }> {
  const id = await w.task(title)
  const r = await w.phone('POST', `/api/v1/tasks/${id}/start`, { message })
  expect(r.body.started, JSON.stringify(r)).toBe(true)
  const sid = r.body.sessionId ?? await w.waitFor(async () => (await getTask(id)).session_id, 60_000, 'its session')
  await w.waitFor(() => w.stream(sid).length > 0, 60_000, 'its process')
  return { id, sid }
}

describe('a delete of a task whose session runs', () => {
  it('the companion has its own copies, and the Mac read its journal', () => w.ready(), 400_000)

  let made: { id: string; sid: string }
  it('the Mac there: refused 409', async () => {
    made = await started('Bed by the gate', LONG)
    await w.waitFor(async () => await listed(made.sid) === 'running', 60_000, 'the phone to list it')
    expect(await del(made.id)).toMatchObject(REFUSED(made.sid))
  }, 400_000)

  it('away: one the Mac started and one started away, at work and idle, are refused the same way and go on', async () => {
    await w.away()
    expect(await del(made.id)).toMatchObject(REFUSED(made.sid))
    const work = await started('Bed by the wall', LONG), idle = await started('Bed by the pond', 'snapshot-clean-turn:pond')
    await w.waitFor(async () => await listed(idle.sid) === 'idle', 60_000, 'its turn to end')
    for (const t of [work, idle]) {
      expect(await del(t.id)).toMatchObject(REFUSED(t.sid))
      expect((await w.phone('GET', `/api/v1/tasks/${t.id}`)).status).toBe(200)
    }
    // Forced, as the phone's second question does: the session ends with its task.
    expect((await del(work.id, '?force=true')).status).toBe(204)
    // Stopped first, one of each: nothing holds the delete any more.
    for (const t of [idle, made]) {
      expect((await w.phone('POST', `/api/v1/sessions/${t.sid}/terminate`, {})).status).toBe(200)
      expect((await del(t.id)).status).toBe(204)
    }
    await back()
    for (const t of [work, idle, made]) {
      await w.waitFor(async () => !(await onMac(t.id)) && !(await alive(t.sid)), 90_000, `${t.id} to be gone on both, with its session`)
      expect((await w.phone('GET', `/api/v1/tasks/${t.id}`)).status).toBe(404)
    }
  }, 900_000)

  it('a delete made away that meets a session running on the Mac: the task is there on both, and says so', async () => {
    await back()
    const id = await w.task('Bed by the shed')
    await w.waitFor(() => onMac(id), 60_000, 'the Mac to have it')
    await w.away()
    expect((await del(id)).status).toBe(204)
    // The Mac, which nobody can reach, started it meanwhile.
    const sid = '5e0f3f0a-5b60-4d5e-9d0b-6f1f0b9f7a11'
    await createSessionRecord(sid, id, 'Garden', undefined, { provider: 'sdk' })
    await updateSessionRecord(sid, { process_status: 'running' })
    await linkSession(id, sid)
    await back()
    const note = /A delete of this task, asked for at \d\d:\d\d UTC on \d{4}-\d\d-\d\d while this computer could not be reached, was not done: a session of it is running\./
    await w.waitFor(async () => note.test((await getTask(id)).note ?? ''), 90_000, 'the task to say so')
    const shown = await w.waitFor(async () => { const r = await w.phone('GET', `/api/v1/tasks/${id}`); return r.status === 200 && r.body.task }, 90_000, 'the phone to have it back')
    expect(shown.note).toMatch(note)
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
    await updateSessionRecord(sid, { process_status: 'stopped' })
  }, 400_000)

  it('a session the Mac has no record of is ended by the stop the phone sends', async () => {
    await w.away()
    const t = await started('Bed by the fence', LONG)
    await back()
    await w.waitFor(async () => (await getTask(t.id).catch(() => null))?.session_id === t.sid, 120_000, 'the Mac to take it over')
    await deleteSessionRecords(new Set([t.sid]), 'test')
    expect(await alive(t.sid)).toBe(true)
    expect(await handleSessionControlRelay('terminate', t.sid, { by: 'human' })).toMatchObject({ ok: false, errorKind: 'not_found' })
    expect(await handleSessionControlRelay('terminate', t.sid, { by: 'human', on_companion: true })).toMatchObject({ ok: true, result: { status: 'terminated' } })
    expect(await alive(t.sid)).toBe(false)
  }, 400_000)
})
