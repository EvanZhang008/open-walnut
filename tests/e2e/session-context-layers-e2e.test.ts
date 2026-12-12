/**
 * GET /api/context/layers on a real server (src/core/sessions/session-context-layers.ts): a task
 * session's stored start prompt, split by the layer boundaries its spawn recorded (prompt-layers.ts),
 * else by the blocks found word for word, with which start stored it and when; for a VP, what its
 * startup hook would read back now; what its next message would carry (the tool instructions only
 * while its process has the tools) and what only a message calls for; what a compaction would add,
 * only for an engine that runs those hooks; all previews record nothing; and its first request's
 * measured size, read from the engine's transcript on this machine, or the reason it is not shown. Only the Claude CLI is absent (no session runs: the record and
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
import { changeNodeMemory } from '../../src/core/artifacts/node-memory.js'
import { OWN_READBACK_LINE } from '../../src/core/sessions/session-context.js'
import { seedFixtureHome } from '../helpers/prompt-size-fixture.js'

const SID = '5a5a5a5a-1111-4222-8333-444455556601'
let base = ''
let taskId = ''
let prompt = ''

type Part = { id: string; name: string; source: string; chars: number; text: string }
type Gap = { what: string; why: string }
type Layers = {
  taskTitle?: string
  engineName: string
  start: { stored: boolean; promptChars: number; split: string; layers: Part[]; by?: string; at?: string; notRecorded?: string; startup?: Part; startupHooked: boolean; gaps: Gap[] }
  messages: { parts: Part[]; told: Array<{ kind: string; at: string }>; conditional: string[]; notice: string; gaps: Gap[] }
  compaction: { lastAt?: string; hooked: boolean; off: string[]; parts: Part[]; gaps: Gap[] }
  firstRequest?: { tokens: number; walnutTokens?: number }
  firstRequestUnread?: string
}

async function layers(sid = SID): Promise<Layers> {
  const res = await fetch(`${base}/api/context/layers?sessionId=${sid}`)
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
    expect(got.firstRequestUnread).toBeUndefined()
  })

  it('names which start stored the prompt and when, and what only a message calls for', async () => {
    const got = await layers()
    expect(got.start.by).toBe('launch')
    expect(Date.parse(got.start.at ?? '')).toBeGreaterThan(0)
    expect(got.start.notRecorded).toBeUndefined()
    expect(got.taskTitle).toBe('Sort the garden seed list')
    // A worker gets no startup readback: that hook is Main's and a VP's.
    expect(got.start.startup).toBeUndefined()
    expect(got.start.startupHooked).toBe(false)
    expect(got.messages.conditional.some((c) => c.startsWith('Question number'))).toBe(true)
    // Its prompt holds today's instructions: no notice is due, and that is read, not assumed.
    expect(got.messages.notice).toBe('none')
    expect(got.messages.parts.find((p) => p.id === 'notice')).toBeUndefined()
    // Every preview read whole: no gaps.
    expect([...got.start.gaps, ...got.messages.gaps, ...got.compaction.gaps]).toEqual([])
    expect(got.compaction).toMatchObject({ hooked: true, off: [] })
  })

  it('shows no tool instructions while its process does not have the tools', async () => {
    await updateSessionRecord(SID, { mcpMountStatus: { walnut: 'blocked' } })
    expect((await layers()).messages.parts.find((p) => p.id === 'mcp')).toBeUndefined()
    await updateSessionRecord(SID, { mcpMountStatus: { walnut: 'connected' } })
    expect((await layers()).messages.parts.find((p) => p.id === 'mcp')).toBeDefined()
  })

  it('names why the first request is not shown: no transcript, or one with no request in it yet', async () => {
    // A task has one session at a time: each case below has its own.
    const own = (await addTask({ title: 'Water the seed trays', project: 'Garden' })).task.id
    const sid = '5a5a5a5a-1111-4222-8333-444455556602'
    await createSessionRecord(sid, own, 'Garden', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped', appliedAppendSystemPrompt: prompt })
    expect((await layers(sid)).firstRequestUnread).toBe('missing')
    const file = canonicalJsonlPath(sid, WALNUT_HOME)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Sort it.' } }) + '\n')
    const got = await layers(sid)
    // Read to its end with no usage row: said as no usage recorded, not as no request made.
    expect(got.firstRequestUnread).toBe('no-usage')
    expect(got.firstRequest).toBeUndefined()
    // Written by no start that recorded it: its time is not claimed.
    expect(got.start.by).toBeUndefined()
    expect(got.start.split).toBe('matched')
  })

  it('a Codex session: its start text is named as not recorded, and no compaction note is previewed', async () => {
    const own = (await addTask({ title: 'Label the seed trays', project: 'Garden' })).task.id
    const sid = '5a5a5a5a-1111-4222-8333-444455556603'
    await createSessionRecord(sid, own, 'Garden', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped', engine: 'codex' } as never)
    const got = await layers(sid)
    expect(got.start.stored).toBe(false)
    expect(got.start.notRecorded).toMatch(/developer instructions/)
    expect(got.compaction).toMatchObject({ hooked: false, off: [], parts: [] })
    // Codex keeps no usage row this view reads: not measured for that engine, never a missing transcript.
    expect(got.firstRequestUnread).toBe('engine')
    expect(got.engineName).toBe('Codex')
  })

  it('a VP: what its startup hook would read back, through the own readback\'s own code', async () => {
    // Another project's VP, so the Garden worker's own blocks stay as they were for the cases after it.
    const { task } = await addTask({ title: 'Lagoon VP', project: 'Lagoon', source: 'local', org_role: 'lead' } as never)
    await changeNodeMemory(task.id, () => ({ text: '- the greenhouse door sticks in the cold', at: new Date().toISOString() }))
    const sid = '5a5a5a5a-1111-4222-8333-444455556604'
    await createSessionRecord(sid, task.id, 'Lagoon', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped', appliedAppendSystemPrompt: `Your task is the VP of project Lagoon.\n${OWN_READBACK_LINE}` })
    const got = await layers(sid)
    expect(got.start.startup?.text).toContain('at the start of this new one')
    expect(got.start.startup?.text).toContain('greenhouse door sticks')
    expect(got.compaction.parts.find((p) => p.id === 'own-readback')?.text).toContain('after this compaction')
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
    // Its start lacks today's charter: the queue's notice is due, in its exact words, with when it rides.
    const { messages } = await layers()
    expect(messages.notice).toBe('due')
    const notice = messages.parts.find((p) => p.id === 'notice')!
    expect(notice.source).toMatch(/^Due now\. It leads the next message/)
    const { previewInstructionNotice } = await import('../../src/core/sessions/instruction-notice.js')
    expect(notice.text).toBe((await previewInstructionNotice(SID))!.text)
    expect(notice.chars).toBe(notice.text.length)
    await updateSessionRecord(SID, { appliedAppendSystemPrompt: prompt })
    expect((await layers()).start.split).toBe('recorded')
  })

  it('runs the compaction hooks\' own switches: with the note switched off on this server, none is previewed', async () => {
    process.env.WALNUT_COMPACT_OPEN_ITEMS = '0'
    try {
      const got = await layers()
      expect(got.compaction.hooked).toBe(false)
      expect(got.compaction.off).toEqual(["Walnut's note after a compaction"])
      expect(got.compaction.parts).toEqual([])
    } finally {
      delete process.env.WALNUT_COMPACT_OPEN_ITEMS
    }
    expect((await layers()).compaction.hooked).toBe(true)
  })

  it('refuses a missing id and answers 404 for an unknown session', async () => {
    expect((await fetch(`${base}/api/context/layers`)).status).toBe(400)
    expect((await fetch(`${base}/api/context/layers?sessionId=nope`)).status).toBe(404)
  })
})
