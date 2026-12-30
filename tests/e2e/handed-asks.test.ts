/**
 * A thing a task handed the node above it to put before the user is not asked of him again by the
 * task, against a real server (src/core/handed-asks.ts; 2026-12-01: a task asked its VP to tell the
 * user to lock the phone and tap approve; the VP told him in its chat, and the task's turn-end status
 * put the same on his Needs you). Only the Claude CLI is mocked (nothing here runs one).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handed-asks'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRequest, settleReplied } from '../../src/core/session-requests.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { handedAsksOf, handedAskQuestion } from '../../src/core/handed-asks.js'

let base = ''
let n = 0
const MORE = { ask_more: 'The import of the shared passwords waits on it; nothing else in the task can move until it is done.' }
const KIND = { user_kind: 'permissions', user_kind_why: 'Only he can unlock and approve on his own phone' }
const HANDED = 'The import started but is blocked on two steps only he can do: 1. Lock the iPhone so Mirroring can connect; it says the phone is in use. '
  + '2. Tap approve once on the approval card for the vault read. Please tell him both, then I go on with the import.'

async function worker(title: string, project: string): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid } as never, { source: 'test' })
  return { id, sid }
}

async function report(taskId: string, body: unknown, sid: string): Promise<Response> {
  return fetch(`${base}/api/v1/tasks/${taskId}/report`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid }, body: JSON.stringify(body),
  })
}

let vp = ''
const VP_SID = 'efefefef-aaaa-4bbb-8ccc-eeeeeeeeeeee'

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  vp = (await ensureProjectLead('Vault')).id
  await createSessionRecord(VP_SID, vp, 'Vault', WALNUT_HOME)
  await updateSessionRecord(VP_SID, { process_status: 'stopped' } as never)
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task that handed its VP a thing to tell the user', () => {
  it('its status question lists the request, with what it asked beyond the preview', async () => {
    const a = await worker('Shared password import', 'Vault')
    const rq = await createSessionRequest({ fromSessionId: a.sid, toSessionId: VP_SID, toTaskId: vp, text: HANDED, fromTaskId: a.id })
    const q = handedAskQuestion(await handedAsksOf(a.id))
    expect(q).toContain(rq.id)
    expect(q).toContain('Tap approve once')
  })

  it('its turn-end needs naming that request is stored as a wait on the VP, not on his Needs you, after the VP answered', async () => {
    const a = await worker('Shared password import two', 'Vault')
    const rq = await createSessionRequest({ fromSessionId: a.sid, toSessionId: VP_SID, toTaskId: vp, text: HANDED, fromTaskId: a.id })
    // The VP answered at once ("told him in my chat"), as on 2026-12-01: no request is open any more.
    await settleReplied(rq.id)
    // A task at work, as the real one was when its turn ended.
    await updateTaskRaw(a.id, { phase: 'IN_PROGRESS' } as never, { source: 'test' })
    const now = Date.now()
    const stored = await applyStatusAnswer(a.id, a.sid, { state: 'needs', ask: 'Lock the iPhone and tap approve once on the card', at: new Date(now).toISOString(), same_as_request: rq.id }, now)
    expect(stored).toBe(true)
    const r = (await getTask(a.id))!.status_report!
    expect(r.state).toBe('waiting')
    expect(r.waiting_on).toContain(rq.id)
    expect(r.handed_ask?.taskId).toBe(vp)
    // What the user sees: not on his Needs you (a task with no parent, waiting on its VP).
    let shown = (await getTask(a.id))!.user_status
    for (let i = 0; i < 50 && shown?.state !== 'waiting'; i++) {
      await new Promise((res) => setTimeout(res, 200))
      shown = (await getTask(a.id))!.user_status
    }
    expect(shown?.state, JSON.stringify(shown)).toBe('waiting')
    // Not handed back to the user for waiting on nothing (report-phase.ts): the handed request is the wait.
    expect((await getTask(a.id))!.phase).toBe('WAITING')
  })

  it('a status set in nearly the words it handed over, naming no request, is written: he is asked it twice at worst', async () => {
    const b = await worker('Shared password import three', 'Vault')
    await createSessionRequest({ fromSessionId: b.sid, toSessionId: VP_SID, toTaskId: vp, text: HANDED, fromTaskId: b.id })
    const ask = 'Lock the iPhone so Mirroring can connect, then tap approve once on the approval card'
    const res = await report(b.id, { state: 'needs', ...MORE, ask, ...KIND }, b.sid)
    expect(res.status, await res.clone().text()).toBe(200)
    expect((await getTask(b.id))!.status_report).toMatchObject({ state: 'needs', ask })
  })

  it('same_as naming the request stores the wait; naming no request of its own is refused', async () => {
    const c = await worker('Shared password import four', 'Vault')
    const rq = await createSessionRequest({ fromSessionId: c.sid, toSessionId: VP_SID, toTaskId: vp, text: HANDED, fromTaskId: c.id })
    const ok = await report(c.id, { state: 'needs', ...MORE, ask: 'Unlock step on the phone', ...KIND, same_as: rq.id }, c.sid)
    expect(ok.status, await ok.clone().text()).toBe(200)
    expect((await getTask(c.id))!.status_report!.state).toBe('waiting')
    const bad = await report(c.id, { state: 'needs', ...MORE, ask: 'Unlock step on the phone', ...KIND, same_as: 'rq-0123456789ab' }, c.sid)
    expect(bad.status, await bad.clone().text()).toBe(409)
  })

  // Another question of the task's still waits on him: handing one matter over says nothing of that one. The very question it asked, handed over, is asked there.
  it.each(['its report', 'the end of its turn'])('by %s: a question it hands over ends its own very question to him, never another one he has not answered', async (door) => {
    const w = await worker('Garden shed', 'Vault'), SHED = 'Which day shall the shed be painted?', KEY = 'Unlock the shed door once'
    const rq = await createSessionRequest({ fromSessionId: w.sid, toSessionId: VP_SID, toTaskId: vp, text: HANDED, fromTaskId: w.id })
    const hands = async (ask: string): Promise<void> => {
      if (door === 'its report') { const r = await report(w.id, { state: 'needs', ...MORE, ask, ...KIND, same_as: rq.id }, w.sid); expect(r.status, await r.clone().text()).toBe(200); return }
      // A turn that ended after the report was written, hours on.
      const past = new Date(Date.now() - 3 * 3_600_000).toISOString()
      await updateTaskRaw(w.id, (cur) => ({ status_report: { ...cur.status_report!, at: past, turn_ended_at: past, own_write_at: past } }) as never, { source: 'test' })
      const now = Date.now()
      expect(await applyStatusAnswer(w.id, w.sid, { state: 'needs', ask, at: new Date(now).toISOString(), same_as_request: rq.id }, now)).toBe(true)
    }
    const put = await report(w.id, { state: 'needs', ...MORE, ask: SHED, ...KIND }, w.sid)
    expect(put.status, await put.clone().text()).toBe(200)
    await hands(KEY)
    expect((await getTask(w.id))!.status_report).toMatchObject({ state: 'needs', ask: SHED, handed_ask: { request: rq.id, ask: KEY }, turn_said: { state: 'waiting' } })
    await hands(SHED)
    const r = (await getTask(w.id))!.status_report!
    expect([r.state, r.ask, r.handed_ask?.ask]).toEqual(['waiting', undefined, SHED])
  })
})
