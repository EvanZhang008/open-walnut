/**
 * Pure leader on a real server (Task.pure_leader, src/core/org/pure-leader.ts). With the switch on,
 * a lead only coordinates: it plans, decides and delegates, and hands detailed work to subagents or
 * subtasks:
 *
 *   1. off by default, and with the experiment off the field changes nothing;
 *   2. the switch (PATCH /api/tasks/:id pure_leader) stores it, null clears it, a bad value is refused;
 *   3. on under the experiment: the prompt carries the block, a running session spawned before hears
 *      it, and the hand-on hint rides a message;
 *   4. off again: the block leaves the prompt and a session spawned on hears it is gone;
 *   5. Auto: on with 3 open subtasks, off below and when Off; a task is made with its setting;
 *   6. Main or a VP with the field set reads no block (they always lead).
 * Only the Claude CLI is mocked (no CLI runs: the messages wait in the queue).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-pure-leader'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { duplexPair } from 'node:stream'
import { acceptBackendLeaderStream } from '../../src/core/plugins/backend-leader-door.js'
import { askOverLink } from '../../src/core/sessions/leader-prompt.js'
import { createBackendLeaderClient, setHostLeaderClient } from '../../src/replica/backend-leader-client.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { defaultInstructions } from '../../src/core/sessions/session-context.js'
import { instructionNoticeFor } from '../../src/core/sessions/instruction-notice.js'
import { pureLeaderOfPrompt } from '../../src/core/org/pure-leader.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'

const SID = '77777777-6666-4777-8888-999999999a01'
const HEAD = "Pure leader, the user's setting for your task ("
let base = ''
let leaderId = ''
let spawnedOff = ''
let spawnedOn = ''

const patch = (id: string, body: unknown) => fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function setExperiment(on: boolean): Promise<void> {
  const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { pure_leader: on } }) })
  expect(res.ok).toBe(true)
  await refreshPromptInputs()
}

/** The hint text a message to the leader would carry (the web send's own first step). */
async function hintsOn(text: string): Promise<string> {
  const record = await getSessionByClaudeId(SID)
  return (await prepareHintedSend(SID, record, text, { sentBy: 'person' })).enqueueText
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leaderId = (await addTask({ title: 'Fleet cost review', project: 'Orchard' })).task.id
  await addTask({ title: 'Count the nodes', project: 'Orchard', parent_task_id: leaderId })
  await createSessionRecord(SID, leaderId, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
})

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('Pure leader on a task', () => {
  it('is off by default; the switch stores it, null clears it, a bad value is refused', async () => {
    expect((await getTask(leaderId)).pure_leader).toBeUndefined()
    expect((await patch(leaderId, { pure_leader: 'yes' })).status).toBe(400)
    expect((await patch(leaderId, { pure_leader: true })).status).toBe(200)
    expect((await getTask(leaderId)).pure_leader).toBe(true)
    expect((await patch(leaderId, { pure_leader: null })).status).toBe(200)
    expect((await getTask(leaderId)).pure_leader).toBeUndefined()
    // Off is stored (false), so Auto never turns it on; null is Auto again.
    expect((await patch(leaderId, { pure_leader: false })).status).toBe(200)
    expect((await getTask(leaderId)).pure_leader).toBe(false)
    expect((await patch(leaderId, { pure_leader: null })).status).toBe(200)
    expect('pure_leader' in (await getTask(leaderId))).toBe(false)
  })

  it('with the experiment off, the field changes nothing', async () => {
    await setExperiment(false)
    await patch(leaderId, { pure_leader: true })
    const leader = await getTask(leaderId)
    expect(defaultInstructions(leader)).not.toContain(HEAD)
    expect(await hintsOn('how many nodes do the new regions run?')).not.toContain('you lead. To know or check something')
    spawnedOff = defaultInstructions(leader)
  })

  it('on: the prompt has the block, a running session hears it, the hint rides', async () => {
    await setExperiment(true)
    const leader = await getTask(leaderId)
    spawnedOn = defaultInstructions(leader)
    expect(spawnedOn).toContain(HEAD)
    expect(spawnedOn).toContain('Split only the work he gave you')
    const told = instructionNoticeFor({ appliedAppendSystemPrompt: spawnedOff, engine: 'claude-code' } as never, leader, { ignoreTold: false })
    expect(told).toContain(HEAD)
    expect(await hintsOn('why does it need so much?')).toContain('you lead. To know or check something')
    expect(pureLeaderOfPrompt(spawnedOn)).toBe(true)
  })

  it('a host that runs the session asks for its prompt: a worker\'s prompt on a Pure leader comes back as the leader\'s', async () => {
    // The host's own client over a byte stream into the leader's real door; only the relay between the machines is not here
    // (2026-12-23: the unit tests faked the whole call, and on a real host every ask was answered 503 by the host itself).
    await updateSessionRecord(SID, { host: 'devbox' })
    const linkFrom = (hostKey: string) => createBackendLeaderClient({
      linked: () => true,
      open: async () => { const [near, far] = duplexPair(); acceptBackendLeaderStream({ hostKey, machineId: null }, far); return near },
    })
    const ask = async (prompt: string, extra: Record<string, unknown> = {}) => {
      setHostLeaderClient(linkFrom('devbox'))
      const res = await askOverLink({ sessionId: SID, prompt, ...extra })
      expect(res!.status).toBe(200)
      return res!.body as { fresh: string | null; debtBytes: number; otherRole: boolean; open?: boolean }
    }
    const behind = await ask(spawnedOff, { decided: true })
    expect(behind.otherRole).toBe(true)
    // The role changed, so the respawn pays whatever its size (prompt-refresh-respawn.ts verdict).
    expect(behind.debtBytes).toBeGreaterThan(0)
    expect(behind.fresh).toContain(HEAD)
    expect(behind.fresh).not.toContain('do the work with your own tools')
    const now = await ask(behind.fresh!, { decided: true })
    expect(now).toMatchObject({ otherRole: false, debtBytes: 0, open: true })
    // Another host is told nothing of it.
    setHostLeaderClient(linkFrom('otherbox'))
    expect((await askOverLink({ sessionId: SID, prompt: spawnedOff }))!.status).toBe(403)
    setHostLeaderClient(null)
    await updateSessionRecord(SID, { host: undefined })
  })

  it('off again: the block leaves and a session spawned on hears it is gone', async () => {
    expect((await patch(leaderId, { pure_leader: null })).status).toBe(200)
    const leader = await getTask(leaderId)
    expect(defaultInstructions(leader)).not.toContain(HEAD)
    const gone = instructionNoticeFor({ appliedAppendSystemPrompt: spawnedOn, engine: 'claude-code' } as never, leader, { ignoreTold: false })
    expect(gone).toContain('is gone; none of its lines apply any more')
    expect(gone).toContain('You lead this task')
  })

  it('Auto: a 3rd subtask makes it a Pure leader, it stays one while one is open; Off holds it off', async () => {
    const auto = (await addTask({ title: 'Region capacity review', project: 'Orchard' })).task.id
    const kids: string[] = []
    for (const t of ['Count east', 'Count west']) kids.push((await addTask({ title: t, project: 'Orchard', parent_task_id: auto })).task.id)
    await refreshPromptInputs()
    expect(defaultInstructions(await getTask(auto))).not.toContain(HEAD)
    kids.push((await addTask({ title: 'Count north', project: 'Orchard', parent_task_id: auto })).task.id)
    await refreshPromptInputs()
    const on = defaultInstructions(await getTask(auto))
    expect(on).toContain(HEAD)
    expect(on).toContain('it is on Auto')
    // Off holds it off with three open.
    expect((await patch(auto, { pure_leader: false })).status).toBe(200)
    expect(defaultInstructions(await getTask(auto))).not.toContain(HEAD)
    expect((await patch(auto, { pure_leader: null })).status).toBe(200)
    // One done: still a leader of three while two are open; all done, Auto is off.
    expect((await patch(kids[0], { phase: 'COMPLETE' })).status).toBe(200)
    await refreshPromptInputs()
    expect(defaultInstructions(await getTask(auto))).toContain(HEAD)
    for (const k of kids.slice(1)) expect((await patch(k, { phase: 'COMPLETE' })).status).toBe(200)
    await refreshPromptInputs()
    expect(defaultInstructions(await getTask(auto))).not.toContain(HEAD)
  })

  it('a task says what it is to its parent when it is made: role, a known one only', async () => {
    const parent = await addTask({ title: 'Lead the harvest', project: 'Orchard' })
    const post = async (route: string, body: Record<string, unknown>) => {
      const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: 'Orchard', parent_task_id: parent.task.id, ...body }) })
      const json = await res.json() as { task?: { id: string }; id?: string }
      return { status: res.status, id: json.task?.id ?? json.id }
    }
    for (const route of ['/api/tasks', '/api/v1/tasks']) {
      const made = await post(route, { title: 'Read the plan', role: 'reviewer' })
      expect(made.status, route).toBeLessThan(300)
      expect((await getTask(made.id!)).role, route).toBe('reviewer')
      expect((await post(route, { title: 'x', role: 'boss' })).status, route).toBe(400)
      const plain = await post(route, { title: 'Review: a title says nothing' })
      expect((await getTask(plain.id!)).role, route).toBeUndefined()
    }
  })

  it('a task is made with its setting: POST /api/tasks and a quick start\'s taskMeta', async () => {
    const made = await fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Lead the audit', project: 'Orchard', pure_leader: true }) })
    expect(made.status).toBeLessThan(300)
    const id = ((await made.json()) as { task: { id: string } }).task.id
    expect((await getTask(id)).pure_leader).toBe(true)
    const off = await fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Do it yourself', project: 'Orchard', pure_leader: false }) })
    expect((await getTask(((await off.json()) as { task: { id: string } }).task.id)).pure_leader).toBe(false)
    const bad = await fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', pure_leader: 'yes' }) })
    expect(bad.status).toBe(400)
    // The agent's task_create goes through /api/v1 (src/ops/executor.ts).
    const v1 = await fetch(`${base}/api/v1/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Lead the review', project: 'Orchard', pure_leader: true }) })
    const v1Body = await v1.json() as { task?: { id: string }; id?: string }
    expect(v1.status, JSON.stringify(v1Body)).toBeLessThan(300)
    expect((await getTask((v1Body.task?.id ?? v1Body.id)!)).pure_leader).toBe(true)
    const v1Bad = await fetch(`${base}/api/v1/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', pure_leader: 'yes' }) })
    expect(v1Bad.status).toBe(400)
    const quick = async (body: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/sessions/quick-start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: WALNUT_HOME, ...body }) })
      expect(res.status, await res.clone().text()).toBeLessThan(300)
      return ((await res.json()) as { taskId: string }).taskId
    }
    const started = await quick({ message: 'Plan the migration', taskMeta: { pure_leader: true } })
    expect((await getTask(started)).pure_leader).toBe(true)
    // On an existing task the draft's pick is written before its session starts.
    expect(await quick({ message: 'go on', taskId: started, taskMeta: { pure_leader: false } })).toBe(started)
    expect((await getTask(started)).pure_leader).toBe(false)
    const badMeta = await fetch(`${base}/api/sessions/quick-start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: WALNUT_HOME, message: 'x', taskMeta: { pure_leader: 'on' } }) })
    expect(badMeta.status).toBe(400)
  })

  it('Main or a VP with the field set reads no block', async () => {
    const vp = (await addTask({ title: 'Orchard VP', project: 'Orchard' })).task
    expect((await patch(vp.id, { pure_leader: true })).status).toBe(200)
    expect(defaultInstructions({ ...(await getTask(vp.id)), org_role: 'lead' })).not.toContain(HEAD)
  })
})
