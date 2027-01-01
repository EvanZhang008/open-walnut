/**
 * Who a session is reaches every engine: Main's and an ask's persona (with the standing memory and the
 * skills index), and a VP's role, in the text the engine is really given.
 *
 * 2027-01-01: a start of Main or an ask on an ACP engine (a switch to Codex, OpenCode or Pi, a move of
 * such a session) was handed no persona: it kept its task and rules and answered as another assistant.
 * Pinned over every engine of the registry, so a new one fails here until the persona reaches it:
 *   - the start hands the persona over, and the engine gets it once, beside the session context, on the
 *     engine's own channel (developer instructions, or the first prompt);
 *   - the record keeps it: a worker started again from the record, and the message after a compaction,
 *     carry it too;
 *   - the repair before a message renews it, and gives it to a session started before this.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

const h = vi.hoisted(() => ({ started: [] as Array<Record<string, any>> }))
vi.mock('../../../src/constants.js', () => createMockConstants('agent-persona-every-engine'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'
vi.mock('../../../src/core/agents/engine-switch-gate.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/agents/engine-switch-gate.js')>()),
  assertEngineOn: async () => {}, engineOffNow: async () => null,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { ENGINE_REGISTRY, isAcpEngine } from '../../../src/core/agents/engine-registry.js'
import { LANE_MEMORY_HEADER, refreshWalnutSessionProfile } from '../../../src/core/sessions/personal-ai-lane.js'
import { acpPersonaProfile } from '../../../src/core/sessions/prompt-blocks.js'
import { orgRoleParts } from '../../../src/core/sessions/session-context.js'
import { startSessionForTask } from '../../../src/core/sessions/task-start.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { addTask } from '../../../src/core/task-manager.js'
import { AcpSession } from '../../../src/providers/acp-session.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { sessionPort } from '../../../src/core/sessions/session-port.js'
import type { SessionEngine } from '../../../src/core/types.js'
import { fixtureMemoryMd, seedFixtureHome } from '../../helpers/prompt-size-fixture.js'

const PERSONA = '## Persona override'
const memoryLine = fixtureMemoryMd().split('\n').find((l) => l.startsWith('- '))!
const MAIN = { title: 'CEO', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' }
const ASK = { title: 'Which tasks moved?', project: 'Ask Walnut', walnut_agent: true }
const VP = { title: 'Marina VP', project: 'Marina', org_role: 'lead' }
const ACP = [...ENGINE_REGISTRY.keys()].filter((e) => isAcpEngine(e))

const count = (text: string, part: string) => text.split(part).length - 1

let seq = 0
const workerState = {
  adapterPid: 4242, turnActive: false, controlActive: false, pendingPermissions: [], initializeResponse: {},
  capabilities: { loadSession: true }, sessionResponse: {}, lastAcceptedCommands: {}, journalOffset: 0,
}

/** A real AcpSession with only its worker faked; `read()` is all the engine was given. */
function engineOf(engine: SessionEngine, cfg: Record<string, unknown>, sid: string) {
  const session = new AcpSession({ project: '', cwd: '/tmp', mode: 'default', engine, artifacts: { workerCmd: ['worker'], adapterCmd: ['adapter'] }, ...cfg } as never)
  const send = vi.fn(async (command: string) => (command === 'acpStart' ? { ok: true, session: { sessionId: sid }, state: workerState } : { ok: true }))
  Object.assign(session as object, { conn: { connected: true, send } })
  const calls = (name: string) => (send.mock.calls as unknown as Array<[string, Record<string, any>]>).filter((c) => c[0] === name).map((c) => c[1])
  const read = () => {
    const env = calls('acpStart').at(-1)?.env?.CODEX_CONFIG
    return [env ? String(JSON.parse(env).developer_instructions ?? '') : '', ...calls('acpSend').map((p) => String(p.text))].join('\n')
  }
  return { session, read, lastPrompt: () => String(calls('acpSend').at(-1)?.text) }
}

/** A start of `fields` on `engine` through the real start, then the session it would open. */
async function startOn(fields: Record<string, unknown>, engine: SessionEngine) {
  const { task } = await addTask({ ...fields } as never)
  await startSessionForTask({ taskIdPrefix: task.id, message: 'Carry on.', source: 'engine-switch', ownMove: true, expectReply: false, awaitStart: true, engine })
  const launch = h.started.at(-1)!
  const sid = `${engine}-thread-${++seq}`
  const profile = acpPersonaProfile(launch.profile)
  const one = engineOf(engine, { taskId: task.id, ...(profile ? { profile } : {}) }, sid)
  await one.session.sendAccepted('Carry on.', `qm-${seq}`)
  return { task, sid, launch, ...one }
}
const again = async (engine: SessionEngine, taskId: string, sid: string) => {
  const row = (await getSessionByClaudeId(sid))!
  return engineOf(engine, { taskId, providerSessionId: sid, runtimeId: row.acpRuntimeId }, sid)
}

beforeAll(async () => { await seedFixtureHome(WALNUT_HOME) })
beforeEach(() => {
  h.started.length = 0
  vi.spyOn(sessionRunner, 'startSession').mockImplementation((async (d: Record<string, any>) => { h.started.push(d); return { claudeSessionId: d.preassignedSessionId ?? 'started' } }) as never)
})

describe.each(ACP)('%s', (engine) => {
  it.each([['Main', MAIN], ['an ask', ASK]] as const)('%s keeps its persona, memory and skills, once, and after a restart and a compaction', async (_name, fields) => {
    const { task, sid, read } = await startOn(fields, engine)
    for (const part of [PERSONA, LANE_MEMORY_HEADER, memoryLine]) expect(count(read(), part), part).toBe(1)
    const kept = (await getSessionByClaudeId(sid))!.profile!
    expect(read()).toContain(kept.systemPrompt!)
    expect(kept.mcpServers).toBeUndefined()

    await updateSessionRecord(sid, { lastCompactUuid: 'fell-1', messageCount: 4 } as never)
    const restarted = await again(engine, task.id, sid)
    await restarted.session.sendAccepted('Go on.', `qm-again-${seq}`)
    expect(count(restarted.read(), PERSONA)).toBe(1)
    await restarted.session.sendAccepted('And then?', `qm-then-${seq}`)
    expect(restarted.lastPrompt()).toBe('And then?')
  })

  it('a VP keeps its role and rules, and gets no persona', async () => {
    const { launch, read } = await startOn(VP, engine)
    expect(launch.profile).toBeUndefined()
    for (const [id, text] of orgRoleParts(VP as never)) expect(read(), id).toContain(text.trim())
    expect(read()).not.toContain(PERSONA)
  })

  it('the repair gives the persona to an ask started before this, and renews an older one', async () => {
    for (const [i, profile] of [undefined, { systemPrompt: 'An older persona.', systemPromptMode: 'append' }].entries()) {
      const { task } = await addTask({ ...ASK } as never)
      const sid = `${engine}-old-${i}`
      await createSessionRecord(sid, task.id, 'Ask Walnut', '/tmp', { initialProcessStatus: 'idle', engine, acpRuntimeId: `acp-${sid}`, messageCount: 4, ...(profile ? { profile } : {}) } as never)
      await refreshWalnutSessionProfile(sid)
      expect((await getSessionByClaudeId(sid))!.profile?.systemPrompt).toContain(PERSONA)
    }
  })
})

describe('what cannot be given is not taken as given', () => {
  it('a compaction whose session context could not be read: the persona goes, and the next message still carries the rules', async () => {
    const { task, sid } = await startOn(ASK, 'opencode')
    await updateSessionRecord(sid, { lastCompactUuid: 'fell-1', messageCount: 4 } as never)
    const restarted = await again('opencode', task.id, sid)
    const failed = vi.spyOn(sessionPort().launch, 'loadSessionContext').mockRejectedValueOnce(new Error('unreadable'))
    await restarted.session.sendAccepted('Go on.', 'qm-unread-1')
    failed.mockRestore()
    expect(restarted.lastPrompt()).toContain(PERSONA)
    expect(restarted.lastPrompt()).not.toContain(task.id)
    await restarted.session.sendAccepted('And then?', 'qm-unread-2')
    expect(restarted.lastPrompt()).toContain(task.id)
    await restarted.session.sendAccepted('Last one.', 'qm-unread-3')
    expect(restarted.lastPrompt()).toBe('Last one.')
  })

  it('a persona too big for one env string: Codex still starts, with the session context', async () => {
    const { task } = await addTask({ ...ASK } as never)
    const one = engineOf('codex', { taskId: task.id, profile: { systemPrompt: `${PERSONA}\n${'字'.repeat(45_000)}`, systemPromptMode: 'append' } }, 'codex-big')
    await one.session.sendAccepted('Carry on.', 'qm-big')
    expect(one.read()).not.toContain(PERSONA)
    expect(one.read()).toContain(task.id)
  })
})
