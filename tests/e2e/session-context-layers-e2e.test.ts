/**
 * GET /api/context/layers on a real server (src/core/sessions/session-context-layers.ts): a task
 * session's stored start prompt, split by the layer boundaries its spawn recorded (prompt-layers.ts),
 * else by the blocks found word for word; what its next message would carry and what a compaction
 * would add, both previews that record nothing; and its first request's measured size, read from the
 * engine's transcript on this machine. Only the Claude CLI is absent (no session runs: the record and
 * transcript are written as a spawn and a first turn leave them).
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
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { buildSessionContext, composeSessionContext } from '../../src/core/sessions/session-context.js'
import { promptLayersRecord } from '../../src/core/sessions/prompt-layers.js'
import { canonicalJsonlPath } from '../../src/core/session-file-reader.js'
import { seedFixtureHome } from '../helpers/prompt-size-fixture.js'

const SID = '5a5a5a5a-1111-4222-8333-444455556601'
let base = ''
let taskId = ''
let prompt = ''

type Part = { id: string; name: string; chars: number; text: string }
type Layers = {
  start: { stored: boolean; promptChars: number; split: string; layers: Part[] }
  messages: { parts: Part[]; told: Array<{ kind: string; at: string }> }
  compaction: { lastAt?: string; parts: Part[] }
  firstRequest?: { tokens: number; walnutTokens?: number }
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
  const ctx = await buildSessionContext(taskId, WALNUT_HOME)
  prompt = ctx.systemPrompt
  await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, {
    process_status: 'stopped', appliedAppendSystemPrompt: prompt, appliedPromptLayers: promptLayersRecord(prompt, ctx.layers)!,
    mcpMountStatus: { walnut: 'connected' },
  })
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
  it('splits the stored start prompt by the boundaries its spawn recorded, every character in one layer', async () => {
    const { start } = await layers()
    expect(start).toMatchObject({ stored: true, promptChars: prompt.length, split: 'recorded' })
    expect(start.layers.map((l) => l.name)).toEqual(['Opening and settings', 'Where work lives', 'How we work', 'USER.md'])
    expect(start.layers.reduce((n, l) => n + l.chars, 0)).toBe(prompt.length)
    expect(start.layers.find((l) => l.id === 'charter')!.text).toContain('## How we work')
  })

  it('previews its messages and a compaction from the send logic, and records nothing', async () => {
    const before = await getSessionByClaudeId(SID)
    const got = await layers()
    const mcp = got.messages.parts.find((p) => p.id === 'mcp')!
    expect(mcp.chars).toBe(mcp.text.length)
    for (const p of [...got.messages.parts, ...got.compaction.parts]) expect(p.text.length, p.id).toBe(p.chars)
    // Every message hint row is one the send pipeline planned (hint-send.ts), with its words.
    for (const p of got.messages.parts.filter((x) => x.id.startsWith('hint-'))) expect(p.text.trim().length).toBeGreaterThan(0)
    expect(got.compaction.lastAt).toBeUndefined()
    const after = await getSessionByClaudeId(SID)
    expect(after?.hintState ?? null).toEqual(before?.hintState ?? null)
    expect(after?.placeNoted ?? null).toEqual(before?.placeNoted ?? null)
  })

  it('says the first request\'s measured size alone, nothing subtracted', async () => {
    const got = await layers()
    expect(got.firstRequest).toEqual({ tokens: 70_715 })
  })

  it('without a record of its own, names only what matches word for word; an older wording is its own row', async () => {
    const { composed } = await composeSessionContext(taskId)
    const charter = composed.blocks.find((b) => b.id === 'how-we-work')!.text
    const older = prompt.replace(charter, () => '## How we work\n\nAn older charter this session started with.\n\n')
    // A refresh writes the prompt without boundaries: the old ones no longer match its hash.
    await updateSessionRecord(SID, { appliedAppendSystemPrompt: older })
    const { start } = await layers()
    expect(start.split).toBe('matched')
    expect(start.layers.find((l) => l.id === 'charter')).toBeUndefined()
    const row = start.layers.find((l) => l.id.startsWith('unmatched-'))!
    expect(row.name).toBe('Not matched (older wording)')
    expect(row.text).toContain('An older charter')
    expect(start.layers.reduce((n, l) => n + l.chars, 0)).toBe(older.length)
    await updateSessionRecord(SID, { appliedAppendSystemPrompt: prompt })
    expect((await layers()).start.split).toBe('recorded')
  })

  it('refuses a missing id and answers 404 for an unknown session', async () => {
    expect((await fetch(`${base}/api/context/layers`)).status).toBe(400)
    expect((await fetch(`${base}/api/context/layers?sessionId=nope`)).status).toBe(404)
  })
})
