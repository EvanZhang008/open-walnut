/**
 * GET /api/context/layers on a real server (src/core/sessions/session-context-layers.ts): a task
 * session's stored start prompt, split into the layers prompt-layers.ts names, by the same builder
 * the spawn uses; the parts sent beside it; what a compaction sends again; and its first request's
 * size, read from the engine's transcript on this machine. Only the Claude CLI is absent (no
 * session runs: the record and transcript are written as a spawn and a first turn leave them).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-context-layers'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { buildSessionContext, composeSessionContext } from '../../src/core/sessions/session-context.js'
import { canonicalJsonlPath } from '../../src/core/session-file-reader.js'
import { seedFixtureHome } from '../helpers/prompt-size-fixture.js'

const SID = '5a5a5a5a-1111-4222-8333-444455556601'
let base = ''
let taskId = ''
let prompt = ''

type Layers = {
  stored: boolean; promptChars: number
  layers: Array<{ id: string; name: string; chars: number; text: string; changed?: true }>
  sent: Array<{ id: string; chars: number }>
  compaction: { lastAt?: string; parts: Array<{ id: string; chars: number }> }
  firstRequest?: { tokens: number; walnutTokens: number }
}

async function layers(): Promise<Layers> {
  const res = await fetch(`${base}/api/context/layers?sessionId=${SID}`)
  expect(res.status).toBe(200)
  return res.json() as Promise<Layers>
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await seedFixtureHome(WALNUT_HOME)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Sort the garden seed list', project: 'Garden' })).task.id
  // The prompt a spawn of this task stores (claude-code-session.ts appliedAppendSystemPrompt).
  prompt = (await buildSessionContext(taskId, WALNUT_HOME)).systemPrompt
  await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped', appliedAppendSystemPrompt: prompt, mcpMountStatus: { walnut: 'connected' } })
  // Its first turn, as the engine writes its transcript: a user line, then the reply with its usage.
  const file = canonicalJsonlPath(SID, WALNUT_HOME)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, [
    JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Sort it.' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a1', isSidechain: true, message: { role: 'assistant', content: [], usage: { input_tokens: 9, cache_read_input_tokens: 1 } } }),
    JSON.stringify({ type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 12, cache_creation_input_tokens: 40_000, cache_read_input_tokens: 30_703, output_tokens: 5 } } }),
  ].join('\n') + '\n')
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('GET /api/context/layers', () => {
  it('splits the stored start prompt into named layers that hold every character', async () => {
    const got = await layers()
    expect(got.stored).toBe(true)
    expect(got.promptChars).toBe(prompt.length)
    expect(got.layers.map((l) => l.name)).toEqual(['Opening and settings', 'Where work lives', 'How we work', 'USER.md'])
    expect(got.layers.reduce((n, l) => n + l.chars, 0)).toBe(prompt.length)
    expect(got.layers.every((l) => !l.changed)).toBe(true)
    expect(got.layers.find((l) => l.id === 'charter')!.text).toContain('## How we work')
  })

  it('lists Walnut\'s tool instructions beside it and the first request\'s size', async () => {
    const got = await layers()
    expect(got.sent.map((p) => p.id)).toContain('mcp')
    expect(got.firstRequest?.tokens).toBe(70_715)
    expect(got.firstRequest!.walnutTokens).toBeGreaterThan(1_000)
    expect(got.firstRequest!.walnutTokens).toBeLessThan(70_715)
  })

  it('marks a layer the session holds in an older wording, and a compaction sends the change again', async () => {
    const { composed } = await composeSessionContext(taskId)
    const charter = composed.blocks.find((b) => b.id === 'how-we-work')!.text
    const older = prompt.replace(charter, () => '## How we work\n\nAn older charter this session started with.\n\n')
    await updateSessionRecord(SID, { appliedAppendSystemPrompt: older })
    const got = await layers()
    const layer = got.layers.find((l) => l.id === 'charter')!
    expect(layer.changed).toBe(true)
    expect(layer.text).toContain('An older charter')
    expect(got.layers.reduce((n, l) => n + l.chars, 0)).toBe(older.length)
    expect(got.compaction.parts.find((p) => p.id === 'instructions')?.chars).toBeGreaterThan(0)
    await updateSessionRecord(SID, { appliedAppendSystemPrompt: prompt })
  })

  it('refuses a missing id and answers 404 for an unknown session', async () => {
    expect((await fetch(`${base}/api/context/layers`)).status).toBe(400)
    expect((await fetch(`${base}/api/context/layers?sessionId=nope`)).status).toBe(404)
  })
})
