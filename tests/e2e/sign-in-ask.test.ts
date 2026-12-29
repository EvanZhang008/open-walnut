/**
 * A letter naming a sign-in in its field, and an ask answered above, against a real server
 * (src/core/sign-in-ask.ts, src/core/same-ask.ts). 2026-11-05: tasks asked the user to run his login
 * command while he had signed in long before; and a task asked him again a date Main had already
 * decided in a plain message.
 *
 *  - a letter whose credential_ask names this Mac is refused while a checker says sign-in works;
 *  - an answer above holds for the same ask reworded and for one part of it asked again (status,
 *    report line, a letter item), and a second answer keeps the first;
 *  - a lead's plain message to a task with an open ask says answers_ask is what takes it off.
 * The login command is invented (config ssh_login_hint). Only the Claude CLI is mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { untilSessionSettled } from '../helpers/session-settled.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-sign-in-ask'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'

let base = ''
let n = 0

async function asking(title: string, ask: string | null, project: string, parent?: string): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project, ...(parent ? { parent_task_id: parent } : {}) } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid } as never, { source: 'test' })
  if (ask) await report(id, ask)
  // Created apart, so "the one asked first" is fixed.
  await new Promise((r) => setTimeout(r, 15))
  return { id, sid }
}

async function report(id: string, ask: string, kind = 'credentials'): Promise<void> {
  await updateTask(id, { phase: 'NEED_ACTION' })
  await new Promise((r) => setTimeout(r, 5))
  await updateTaskRaw(id, { status_report: { state: 'needs', ask, ask_own: { kind, why: 'Only he can sign in' }, at: new Date().toISOString(), rule: 2 } } as never, { source: 'test' })
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
}

async function call(method: string, url: string, body: unknown, callerSid?: string): Promise<Response> {
  return fetch(`${base}${url}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, body: JSON.stringify(body),
  })
}

const LOCAL = () => path.join(WALNUT_HOME, 'local')
async function writeLocal(name: string, value: unknown): Promise<void> {
  await fs.mkdir(LOCAL(), { recursive: true })
  await fs.writeFile(path.join(LOCAL(), name), JSON.stringify(value))
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'ssh_login_hint: run acmelogin -o on this Mac\n')
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const statusOfId = async (id: string) => (await getTask(id)).user_status

describe('a letter that names a sign-in in its credential_ask field', () => {
  it('is refused while a checker says sign-in works; a report that only talks of one goes', async () => {
    const t = await asking('Restore the tests', null, 'Plugin')
    const send = (step: string, credential_ask?: unknown) => call('POST', '/api/v1/human-inbox', {
      subject: `${step}: sign in on this Mac`, type: 'review', summary: `Please run acmelogin on this Mac for ${step}`, markdown: `Please run acmelogin on this Mac for ${step}.`, ...(credential_ask ? { credential_ask } : {}),
    }, t.sid)
    await writeLocal('sign-in-state.json', { ok: true, checkedAt: new Date().toISOString(), by: 'the sign-in check' })
    const refused = await send('The restore', { host: '__local__', kind: 'login' })
    expect(refused.status).toBe(409)
    expect(JSON.stringify(await refused.json())).toContain('sign-in works')
    expect((await send('The upload')).ok).toBe(true)
    await fs.rm(path.join(LOCAL(), 'sign-in-state.json'))
    const asked = await send('The restore', { host: '__local__', kind: 'login' })
    expect(asked.ok, await asked.text()).toBe(true)
  })
})

describe('an ask answered above stays answered (2026-11-05)', () => {
  const LEAD_SID = 'cccccccc-aaaa-4bbb-8ccc-eeeeeeeeeeee'
  const SIX = 'Decide for the review: the launch month, the owner team, the budget line, the region list, the beta date and the rollback owner'
  let lead = ''
  let worker: { id: string; sid: string }

  beforeAll(async () => {
    lead = (await ensureProjectLead('Lantern')).id
    await createSessionRecord(LEAD_SID, lead, 'Lantern', WALNUT_HOME)
    await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
    worker = await asking('Meadow review prep', null, 'Lantern', lead)
    await report(worker.id, SIX, 'user_own')
    await settle()
  })

  it("a lead's plain message to a task with an open ask says answers_ask is what takes it off", async () => {
    const res = await call('POST', '/api/v1/messages', { to: worker.id, title: 'Dates', text: 'Use milestone 9 for the launch.', expect_reply: false }, LEAD_SID)
    expect(res.status, await res.clone().text()).toBe(202)
    // The op's outcome turns it into "send answers_ask: true" (ops/work.ts).
    expect(((await res.json()) as { openAsk?: string }).openAsk).toBe(SIX)
  })

  it('one part of it asked again in other words is his again, in a report or a letter item, and a second answer keeps the first', async () => {
    const res = await call('POST', '/api/v1/messages', { to: worker.id, title: 'Decided', text: 'Launch month: milestone 9, low confidence. The rest as proposed.', answers_ask: true, expect_reply: false }, LEAD_SID)
    expect(res.status, await res.clone().text()).toBe(202)
    // The answer goes into the worker's session as a turn: its next turn starts after that one has
    // ended. Read before it ends, the turn's own "running" (written whenever its CLI comes up, late
    // on a loaded host) read the task as Working (2026-12-13, clouddev, 3 runs in 4).
    await untilSessionSettled(worker.sid, { what: 'the answer delivered as its turn' })
    const recorded = (await getTask(worker.id)).ask_answered!
    await updateTaskRaw(worker.id, { ask_answered: { ...recorded, at: new Date(Date.now() + 120_000).toISOString() }, asks_answered: [{ ...recorded, at: new Date(Date.now() + 120_000).toISOString() }] } as never, { source: 'test' })
    // One part of it, in other words and under no id, from its own next turn: an answer holds for the question it was
    // given to (its id, or its words word for word), so this one is put to him. Until 2026-12-28 words that were a part
    // of the answered question were taken for it.
    await updateSessionRecord(worker.sid, { process_status: 'idle' } as never)
    await report(worker.id, 'Decide the launch month for the review', 'user_own')
    await settle()
    expect(await statusOfId(worker.id)).toMatchObject({ state: 'needs', ask: 'Decide the launch month for the review' })
    // The same part as one item of a decision letter: the lead's answer no longer speaks for it. What stops the letter
    // is the task's own status, which asks those very words (one task asks him one thing in one place).
    const letter = await call('POST', '/api/v1/human-inbox', {
      type: 'action_required', subject: 'Three open points for the review', markdown: '1. Pick the review room\n2. Decide the launch month for the review\n3. Name a second reviewer',
      actions: [{ id: 'ok', label: 'OK' }],
    }, worker.sid)
    expect(letter.status).toBe(409)
    const refusal = JSON.stringify(await letter.json())
    expect(refusal).toContain('your own status already asks')
    expect(refusal).not.toContain('milestone 9')
    // A second answer of another ask keeps the first.
    await updateSessionRecord(worker.sid, { process_status: 'idle' } as never)
    await report(worker.id, 'Pick the review room for Thursday', 'user_own')
    await settle()
    const second = await call('POST', '/api/v1/messages', { to: worker.id, title: 'Room', text: 'Room 4.', answers_ask: true, expect_reply: false }, LEAD_SID)
    expect(second.status, await second.clone().text()).toBe(202)
    const kept = (await getTask(worker.id)).asks_answered ?? []
    expect(kept.map((a) => a.text)).toEqual(['Launch month: milestone 9, low confidence. The rest as proposed.', 'Room 4.'])
  })
})
