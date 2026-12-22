/**
 * A task whose own ask a later status step takes off Needs you still shows its thread card that
 * waits on the user, on a real server (src/core/user-status-sync.ts ownThreadStillNeeds;
 * 2026-12-22: a task's stale sign-in ask was held as a wait once sign-in worked, "so the user is not
 * asked", and its card asking another decision, whether to nudge a team that had not answered, left
 * his Needs you with it). Only the Claude CLI is mocked (no CLI runs).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-ask-held-thread'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, listTasksByIds } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { saveConfig, getConfig } from '../../src/core/config-manager.js'
import { askThreadOf } from '../../src/core/user-status.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SID = '77777777-8888-4999-aaaa-bbbbbbbbbbbb'
const NUDGE = 'The vendor has not answered our three questions for two weeks. Nudge their owner in the original channel?'
const OPTIONS = [{ id: 'nudge', label: 'Post the nudge', recommended: true }, { id: 'wait', label: 'Keep waiting' }]
const SIGN_IN = 'The sign-in on the Mac expired, so the reply check cannot read. Please run acmelogin on the Mac to sign in again.'
let base = ''
let taskId = ''
let card: OrgThread

async function statusOf() {
  const { syncUserStatuses } = await import('../../src/core/user-status-sync.js')
  await syncUserStatuses(new Set([taskId]))
  return (await listTasksByIds([taskId]))[0]!.user_status
}

const writeSignInState = async (body: unknown) => {
  const dir = path.join(WALNUT_HOME, 'local')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'sign-in-state.json'), JSON.stringify(body))
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await saveConfig({ ...await getConfig(), ssh_login_hint: 'run acmelogin on the Mac' } as never)
  taskId = (await addTask({ title: 'Vendor questions follow-up', project: 'Garden' })).task.id
  await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  const on = await fetch(`${base}/api/tasks/${taskId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  expect(on.status).toBe(200)
})

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task whose own ask is held still shows its card that waits on the user', () => {
  it('its card asking another decision waits on him, and its own ask is a sign-in', async () => {
    const res = await fetch(`${base}/api/v1/tasks/${taskId}/threads/open`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
      body: JSON.stringify({ title: 'Nudge the vendor', text: NUDGE, reply: NUDGE, state: 'needs', from: 'node', options: OPTIONS, user_kind: 'outward', user_kind_why: 'It posts in his name to another team.' }),
    })
    expect(res.status, await res.clone().text()).toBe(201)
    card = ((await res.json()) as { thread: OrgThread }).thread
    const set = await fetch(`${base}/api/v1/tasks/${taskId}/report`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
      body: JSON.stringify({ state: 'needs', ask: SIGN_IN, ask_more: 'Once signed in, the half-hourly check reads the vendor\'s replies again by itself.', user_kind: 'credentials', user_kind_why: 'Only he has the PIN and the key', same_ask_reason: 'The sign-in is another ask than the nudge.' }),
    })
    expect(set.status, await set.clone().text()).toBe(200)
  })

  it('once sign-in works, its Needs you is the card, not a wait that hides it', async () => {
    await writeSignInState({ ok: true, checkedAt: new Date().toISOString(), by: 'the sign-in plugin' })
    await expect.poll(async () => (await statusOf())?.source, { timeout: 10_000 }).toBe('thread')
    const s = (await statusOf())!
    expect(s.state).toBe('needs')
    expect(askThreadOf(s)?.id).toBe(card.id)
    expect(s.waitingOn ?? '').not.toMatch(/so the user is not asked/)
  })

  it('with the card answered, the held sign-in reads as the wait it is', async () => {
    const closed = await fetch(`${base}/api/v1/tasks/${taskId}/threads/${card.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'acked' }) })
    expect(closed.status, await closed.clone().text()).toBe(200)
    await expect.poll(async () => (await statusOf())?.state, { timeout: 10_000 }).toBe('waiting')
    expect((await statusOf())?.waitingOn).toMatch(/sign-in works/)
  })
})
