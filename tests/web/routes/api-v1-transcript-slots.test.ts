/**
 * GET /api/v1/sessions/:id/transcript through the real server: an agent's reads build in its
 * session's slots (core/transcript-build-slots.ts), the app's never wait (2026-12-21: one routine's
 * script built 2,046 pages in 13 minutes from 8 threads right after a wake; the server at 7,317 MB).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-transcript-slots'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME, CLAUDE_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../../src/core/session-history.js'
import { transcriptBuildSlotsNow, TRANSCRIPT_BUILDS_PER_CALLER } from '../../../src/core/transcript-build-slots.js'

const CWD = '/Users/test/transcript-slots'

let server: HttpServer
let port: number

let seq = 0
const at = (): string => new Date(Date.UTC(2026, 0, 1) + (++seq) * 1000).toISOString()

const userLine = (text: string): unknown => ({
  type: 'user', uuid: `u-${++seq}`, timestamp: at(),
  message: { role: 'user', content: [{ type: 'text', text }] },
})
const proseLine = (id: string, text: string): unknown => ({
  type: 'assistant', uuid: `a-${++seq}`, timestamp: at(),
  message: { id, role: 'assistant', content: [{ type: 'text', text }] },
})
const toolCall = (id: string, command: string): unknown[] => [
  {
    type: 'assistant', uuid: `t-${++seq}`, timestamp: at(),
    message: { id, role: 'assistant', content: [{ type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command } }] },
  },
  {
    type: 'user', uuid: `r-${++seq}`, timestamp: at(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: 'ok' }] },
  },
]

/** The reported shape: one ask, then turns of many tool calls closed by one line. */
async function seedBusySession(sid: string, turns: number, callsPerTurn: number): Promise<void> {
  await createSessionRecord(sid, '', '', CWD, { title: 'Busy session', initialProcessStatus: 'idle' })
  const lines: unknown[] = [userLine('Clean up the orphaned records and report back.')]
  for (let t = 0; t < turns; t++) {
    for (let c = 0; c < callsPerTurn; c++) lines.push(...toolCall(`m-${t}-${c}`, `step ${t}.${c}`))
    lines.push(proseLine(`p-${t}`, `Turn ${t} done.`))
  }
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD))
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}


async function get(sid: string, headers: Record<string, string> = {}): Promise<number> {
  const res = await fetch(`http://localhost:${port}/api/v1/sessions/${sid}/transcript?fresh=1&ids=1&visible=200`, { headers })
  await res.text()
  return res.status
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  for (let i = 0; i < 8; i++) await seedBusySession(`sess-slots-${i}`, 40, 25)
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fs.rm(CLAUDE_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('transcript build slots on the route', () => {
  it("the app's reads never wait for a slot", async () => {
    const before = transcriptBuildSlotsNow().waited
    const statuses = await Promise.all(Array.from({ length: 8 }, (_, i) => get(`sess-slots-${i}`)))
    expect(statuses.every((s) => s === 200)).toBe(true)
    expect(transcriptBuildSlotsNow().waited).toBe(before)
  })

  it("one agent session's burst of reads waits its turn, and every read is answered", async () => {
    const before = transcriptBuildSlotsNow().waited
    const statuses = await Promise.all(Array.from({ length: 8 }, (_, i) => get(`sess-slots-${i}`, { 'x-walnut-caller-sid': 'agent-loop' })))
    expect(statuses.every((s) => s === 200)).toBe(true)
    // 8 at once from one caller: all but its share waited.
    expect(transcriptBuildSlotsNow().waited - before).toBeGreaterThanOrEqual(1)
    expect(transcriptBuildSlotsNow()).toMatchObject({ running: 0, waiting: 0 })
    expect(TRANSCRIPT_BUILDS_PER_CALLER).toBeLessThan(8)
  })
})
