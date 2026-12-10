/**
 * Pure leader on a real server (Task.pure_leader, src/core/org/pure-leader.ts; 2026-12-10, the user:
 * "turn a button on, pure leader, so it shoudl only orchedtraer, do task delegation, make decision,
 * plan and for detiala or subtask, acreate the subagtne or usubtask"):
 *
 *   1. off by default, and with the experiment off the field changes nothing;
 *   2. the switch (PATCH /api/tasks/:id pure_leader) stores it, null clears it, a bad value is refused;
 *   3. on under the experiment: the prompt carries the block, a running session spawned before hears
 *      it, the hand-on hint rides a message, and the spawn's hooks hold the leader's reminder;
 *   4. off again: the block leaves the prompt and a session spawned on hears it is gone;
 *   5. Main or a VP with the field set reads no block (they always lead).
 * Only the Claude CLI is mocked (no CLI runs: the messages wait in the queue).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-pure-leader'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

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
import { sessionSettingsHooks } from '../../src/providers/session-settings-hooks.js'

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
    // false is stored as absent too (presence-only).
    expect((await patch(leaderId, { pure_leader: false })).status).toBe(200)
    expect('pure_leader' in (await getTask(leaderId))).toBe(false)
  })

  it('with the experiment off, the field changes nothing', async () => {
    await setExperiment(false)
    await patch(leaderId, { pure_leader: true })
    const leader = await getTask(leaderId)
    expect(defaultInstructions(leader)).not.toContain(HEAD)
    expect(await hintsOn('how many nodes do the new regions run?')).not.toContain('you lead this task')
    spawnedOff = defaultInstructions(leader)
  })

  it('on: the prompt has the block, a running session hears it, the hint rides, the hooks remind', async () => {
    await setExperiment(true)
    const leader = await getTask(leaderId)
    spawnedOn = defaultInstructions(leader)
    expect(spawnedOn).toContain(HEAD)
    expect(spawnedOn).toContain('Split only the work the user gave you')
    const told = instructionNoticeFor({ appliedAppendSystemPrompt: spawnedOff, engine: 'claude-code' } as never, leader, { ignoreTold: false })
    expect(told).toContain(HEAD)
    expect(await hintsOn('why does it need so much?')).toContain('you lead this task')
    expect(pureLeaderOfPrompt(spawnedOn)).toBe(true)
    expect(JSON.stringify(sessionSettingsHooks({}, { pureLeader: pureLeaderOfPrompt(spawnedOn), prompt: spawnedOn }))).toContain("ROLE='leader'")
  })

  it('off again: the block leaves and a session spawned on hears it is gone', async () => {
    expect((await patch(leaderId, { pure_leader: null })).status).toBe(200)
    const leader = await getTask(leaderId)
    expect(defaultInstructions(leader)).not.toContain(HEAD)
    const gone = instructionNoticeFor({ appliedAppendSystemPrompt: spawnedOn, engine: 'claude-code' } as never, leader, { ignoreTold: false })
    expect(gone).toContain('is gone; none of its lines apply any more')
    expect(gone).toContain('You lead this task')
  })

  it('Main or a VP with the field set reads no block', async () => {
    const vp = (await addTask({ title: 'Orchard VP', project: 'Orchard' })).task
    expect((await patch(vp.id, { pure_leader: true })).status).toBe(200)
    expect(defaultInstructions({ ...(await getTask(vp.id)), org_role: 'lead' })).not.toContain(HEAD)
  })
})
