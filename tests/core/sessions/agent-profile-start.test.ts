/**
 * Every start of Main or an ask through startSessionForTask spawns with its Walnut agent's profile:
 * the start a move to another host makes, the one that brings it back, an engine switch's, a fresh one.
 * 2026-12-30, read in the code before Main's first move: those starts named no profile, so the moved
 * session kept the task and its conversation and lost its persona, standing memory and skills index.
 *
 * On another host the persona names no file of this machine, and the mount is that host's own
 * `walnut mcp-server`. The real start, stores and persona builder; only the runner is a stub.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

const h = vi.hoisted(() => ({ started: [] as Array<Record<string, any>>, linked: true, caps: new Set(['walnut-mcp-v1']) }))
vi.mock('../../../src/constants.js', () => createMockConstants('agent-profile-start'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'
vi.mock('../../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { startSession: async (d: Record<string, any>) => { h.started.push(d); return { claudeSessionId: d.preassignedSessionId } } },
}))
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/providers/daemon-connection.js')>()),
  getConnectedDaemonConnection: () => (h.linked ? { hasCapability: (c: string) => h.caps.has(c) } : null),
}))
vi.mock('../../../src/core/config-manager.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/config-manager.js')>()
  return { ...real, getConfig: async () => ({ ...(await real.getConfig()), hosts: { cloud: { hostname: 'cloud.invalid', enabled: true } } }) }
})
vi.mock('../../../src/core/sessions/task-dir-place.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/task-dir-place.js')>()),
  taskDirForHost: async (id: string, host?: string | null) => (host && host !== '__local__' ? `/home/me/tasks/${id}` : `/Users/me/tasks/${id}`),
  ensureTaskDirOnHost: async (id: string, host?: string | null) => ({ path: host && host !== '__local__' ? `/home/me/tasks/${id}` : `/Users/me/tasks/${id}`, host: host || '__local__' }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, getTask } from '../../../src/core/task-manager.js'
import { startSessionForTask } from '../../../src/core/sessions/task-start.js'
import { getSessionByClaudeId, updateSessionRecord, createSessionRecord } from '../../../src/core/session-tracker.js'
import { hostWalnutMcpServer, isHubMount } from '../../../src/core/sessions/walnut-mcp-mount.js'
import { LANE_MEMORY_HEADER, refreshWalnutSessionProfile } from '../../../src/core/sessions/personal-ai-lane.js'
import { fixtureMemoryMd, seedFixtureHome } from '../../helpers/prompt-size-fixture.js'

const PERSONA = '## Persona override'
const memoryLine = fixtureMemoryMd().split('\n').find((l) => l.startsWith('- '))!
const MAIN = { title: 'CEO', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' }
const ASK = { title: 'Which tasks moved?', project: 'Ask Walnut', walnut_agent: true }

beforeAll(async () => { await seedFixtureHome(WALNUT_HOME) })
beforeEach(() => { h.started.length = 0; h.linked = true; h.caps = new Set(['walnut-mcp-v1']) })

async function startOn(fields: Record<string, unknown>, params: Record<string, unknown>) {
  const { task } = await addTask({ ...fields } as never)
  await startSessionForTask({ taskIdPrefix: task.id, message: 'Carry on.', source: 'engine-switch', ownMove: true, expectReply: false, awaitStart: true, ...params })
  const launch = h.started.at(-1)!
  return { task, launch, record: (await getSessionByClaudeId(String(launch.preassignedSessionId)))! }
}

for (const [name, fields] of [['Main', MAIN], ['an ask', ASK]] as const) {
  describe(name, () => {
    it('started on another host: its persona, memory and skills, no path of this machine, that host\'s own tools', async () => {
      const { launch, record } = await startOn(fields, { host: 'cloud', cwd: '/home/me/tasks/x' })
      const prompt = String(launch.profile?.systemPrompt)
      expect(launch.host).toBe('cloud')
      expect(prompt).toContain(PERSONA)
      expect(prompt).toContain(LANE_MEMORY_HEADER)
      expect(prompt).toContain(memoryLine)
      expect(prompt).toContain('memory_read')
      expect(prompt).not.toContain('under your working directory')
      expect(prompt).not.toContain(WALNUT_HOME)
      expect(launch.profile.mcpServers).toEqual({ walnut: hostWalnutMcpServer() })
      // The record keeps it, so a later resume says the same.
      expect(record.profile?.systemPrompt).toBe(prompt)
    })

    it('started on this machine: its persona and this install\'s mount, in the data folder', async () => {
      const { launch } = await startOn(fields, { host: '__local__' })
      expect(launch.cwd).toBe(WALNUT_HOME)
      expect(String(launch.profile?.systemPrompt)).toContain(PERSONA)
      expect(String(launch.profile?.systemPrompt)).toContain('under your working directory')
      expect(isHubMount(launch.profile.mcpServers.walnut)).toBe(true)
    })

    it('the repair before a later message keeps the host\'s words and mount', async () => {
      const { record } = await startOn(fields, { host: 'cloud', cwd: '/home/me/tasks/x' })
      const sid = record.claudeSessionId
      const minted = record.profile!
      await updateSessionRecord(sid, { profile: { ...minted, systemPrompt: `${minted.systemPrompt}\n\nAn older line.` } } as never)
      // The host's link is down at that moment: what it was given stays.
      h.linked = false
      await refreshWalnutSessionProfile(sid)
      expect((await getSessionByClaudeId(sid))!.profile).toEqual(minted)
    })
  })
}

it('an ask that started on a host while the leader was away keeps running with no mount, and loses this machine\'s', async () => {
  const { task } = await addTask({ ...ASK } as never)
  const { buildLaneProfile } = await import('../../../src/core/sessions/personal-ai-lane.js')
  const { getConfig } = await import('../../../src/core/config-manager.js')
  const hub = (await buildLaneProfile(await getConfig(), 'general')).profile
  const sid = '55555555-5555-6666-7777-000000000001'
  await createSessionRecord(sid, task.id, 'Ask Walnut', '/home/me/tasks/y', { title: task.title, host: 'cloud' })
  await updateSessionRecord(sid, { profile: hub } as never)
  await refreshWalnutSessionProfile(sid)
  expect((await getSessionByClaudeId(sid))!.profile!.mcpServers).toBeUndefined()
})

it('a host whose Walnut server is too old for the tools: the persona without a mount', async () => {
  h.caps = new Set()
  const { launch } = await startOn(MAIN, { host: 'cloud', cwd: '/home/me/tasks/x' })
  expect(String(launch.profile?.systemPrompt)).toContain(PERSONA)
  expect(launch.profile.mcpServers).toBeUndefined()
})

it('a VP and an ordinary task get no persona, as before', async () => {
  for (const fields of [{ title: 'Marina VP', project: 'Marina', org_role: 'lead' }, { title: 'Speed up the parser', project: 'Marina' }]) {
    const { launch, task } = await startOn(fields, { host: 'cloud', cwd: '/home/me/tasks/x' })
    expect(launch.profile, task.title).toBeUndefined()
    expect((await getTask(task.id)).walnut_agent).toBeFalsy()
  }
})

it('a session its host runs keeps the profile it was given: neither side rebuilds it from its own files', async () => {
  const { record } = await startOn(MAIN, { host: 'cloud', cwd: '/home/me/tasks/x' })
  const sid = record.claudeSessionId
  const given = { ...record.profile!, systemPrompt: `${record.profile!.systemPrompt}\n\nAs the leader built it.` }
  await updateSessionRecord(sid, { profile: given } as never)
  await updateSessionRecord(sid, { judge: 'host' } as never)
  await refreshWalnutSessionProfile(sid)
  expect((await getSessionByClaudeId(sid))!.profile).toEqual(given)
})
