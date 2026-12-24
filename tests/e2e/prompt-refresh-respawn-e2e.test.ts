/**
 * After a compaction, a session whose stored prompt is far behind moves onto its current prompt
 * through the real server (mock daemon + mock CLI): once its turn ended and it stayed quiet, the
 * CLI is respawned with no turn on the current prompt, keeping its conversation
 * (src/core/sessions/prompt-refresh-respawn.ts). 2026-11-11, the org review: the Walnut VP was
 * restated about 33 KB of instructions after each compaction for weeks.
 *
 * Pinned: the respawn spawns with --resume and the current prompt; the record stores it and the
 * decision; the task's phase does not move; the next message carries no instruction notice; a
 * session already on its current prompt is left alone.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-prompt-refresh-respawn-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { TASK_CONTEXT_JOIN } from '../../src/core/sessions/prompt-refresh.js'
import { sessionHooksVersion } from '../../src/providers/claude-session-settings.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

let server: HttpServer
let port: number
let daemon: MockDaemon

async function req(method: string, p: string, body?: unknown) {
  const res = await fetch(`http://localhost:${port}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, json: await res.json().catch(() => null) as any }
}

async function until<T>(what: string, probe: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let v = await probe()
  while (!ok(v) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100))
    v = await probe()
  }
  if (!ok(v)) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)?.slice(0, 400)}`)
  return v
}

async function task(id: string): Promise<any> {
  const r = await req('GET', `/api/tasks/${id}`)
  return r.json.task ?? r.json
}

const starts = (sid: string) => daemon.getCommandHistoryFor('start').filter((c) => c.payload.sid === sid)
const promptOf = (c: { payload: Record<string, unknown> }) => {
  const args = (c.payload.args ?? []) as string[]
  const i = args.indexOf('--append-system-prompt')
  return i >= 0 ? args[i + 1] : undefined
}
/** The hooks a start was given in its --settings. */
const hooksOf = (c: { payload: Record<string, unknown> }): Record<string, unknown> => {
  const args = (c.payload.args ?? []) as string[]
  const i = args.indexOf('--settings')
  return i >= 0 ? (JSON.parse(args[i + 1]!) as { hooks?: Record<string, unknown> }).hooks ?? {} : {}
}
const sentTexts = (sid: string) => daemon.getCommandHistoryFor('send')
  .filter((c) => c.payload.sid === sid)
  .map((c) => String(c.payload.text ?? c.payload.message ?? ''))

async function startSession(): Promise<{ sid: string; taskId: string; current: string }> {
  const started = await req('POST', '/api/sessions/quick-start', { cwd: '/tmp', message: 'big-context-turn:60000:1h' })
  expect(started.status, JSON.stringify(started.json)).toBe(200)
  const w = { sid: started.json.sessionId as string, taskId: started.json.taskId as string }
  await until('first hand-back', () => task(w.taskId), (t) => t.phase === 'NEED_ACTION')
  const rec = await until('prompt stored', () => getSessionByClaudeId(w.sid), (r) => !!r?.appliedAppendSystemPrompt && !!r.promptCache?.expiresAt)
  return { ...w, current: rec!.appliedAppendSystemPrompt! }
}

/**
 * A CLI launched on `prompt` (one spawned weeks ago): its row, and the launch the runner holds for the
 * live process, which the CLI renders at its compaction (src/core/sessions/cli-prompt-record.ts).
 */
async function launchedOn(sid: string, prompt: string): Promise<void> {
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: prompt })
  const live = sessionRunner.findSessionByClaudeId(sid) as unknown as { _spawnAppendPrompt?: string } | undefined
  if (live) live._spawnAppendPrompt = prompt
}

/** The stored prompt as a session spawned weeks ago has it: the Walnut part cut to its first lines. */
function aged(current: string): string {
  const join = current.indexOf(TASK_CONTEXT_JOIN)
  const head = join >= 0 ? current.slice(0, join + TASK_CONTEXT_JOIN.length) : ''
  const walnut = join >= 0 ? current.slice(join + TASK_CONTEXT_JOIN.length) : current
  return head + walnut.split('\n').slice(0, 3).join('\n')
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  process.env.WALNUT_PROMPT_REFRESH_QUIET_MS = '4000'
  process.env.MOCK_COMPACT_MS = '500'
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}, 120_000)

afterAll(async () => {
  delete process.env.WALNUT_PROMPT_REFRESH_QUIET_MS
  delete process.env.MOCK_COMPACT_MS
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a session whose stored prompt is far behind', () => {
  it('is respawned on its current prompt once quiet after its compaction, and is told nothing on its next message', async () => {
    const w = await startSession()
    const old = aged(w.current)
    expect(Buffer.byteLength(w.current) - Buffer.byteLength(old)).toBeGreaterThan(8_192)
    await launchedOn(w.sid, old)
    const startsBefore = starts(w.sid).length
    const before = await task(w.taskId)

    await sendMessageToSession(w.sid, '/compact', { source: 'ui', taskId: w.taskId })
    const rec = await until('respawned', () => getSessionByClaudeId(w.sid), (r) => r?.promptRefresh?.outcome === 'respawned' && starts(w.sid).length > startsBefore, 30_000)
    expect(rec!.promptRefresh).toMatchObject({ compactUuid: rec!.lastCompactUuid, rewriteTokens: 0 })
    // The current prompt as of the respawn (the task's title may have been refined meanwhile):
    // the whole Walnut part is back, not the aged head.
    expect(Buffer.byteLength(rec!.appliedAppendSystemPrompt!)).toBeGreaterThan(Buffer.byteLength(old) + 8_192)

    // The respawn resumed the conversation on the current prompt, and ran no turn.
    const respawn = starts(w.sid).at(-1)!
    expect((respawn.payload.args as string[])).toContain('--resume')
    expect(promptOf(respawn)).toBe(rec!.appliedAppendSystemPrompt)
    await untilSessionSettled(w.sid, { timeout: 30_000, statuses: ['idle'], what: 'idle again' })
    expect((await task(w.taskId)).phase).toBe(before.phase)

    // The next message rides the new process with no restatement of the instructions.
    const sendsBefore = sentTexts(w.sid).length
    await sendMessageToSession(w.sid, 'big-context-turn:30000:1h', { source: 'ui', taskId: w.taskId })
    const texts = await until('next line sent', async () => sentTexts(w.sid), (t) => t.length > sendsBefore)
    expect(texts.at(-1)).not.toContain('Walnut changed your default instructions')
  }, 120_000)

  it('gives way when the host says the CLI is not quiet (a line its own same-host delivery wrote): the prompt stays, nothing is decided', async () => {
    const w = await startSession()
    await launchedOn(w.sid, aged(w.current))
    const startsBefore = starts(w.sid).length
    daemon.notQuiet = true
    try {
      await sendMessageToSession(w.sid, '/compact', { source: 'ui', taskId: w.taskId })
      await until('compacted', () => getSessionByClaudeId(w.sid), (r) => !!r?.lastCompactUuid)
      // Past the quiet time and its own reads: the respawn was tried and gave way.
      await new Promise((r) => setTimeout(r, 9_000))
      const rec = await getSessionByClaudeId(w.sid)
      expect(rec!.promptRefresh).toBeUndefined()
      expect(rec!.appliedAppendSystemPrompt).toBe(aged(w.current))
      expect(starts(w.sid).length).toBe(startsBefore)
      expect(rec!.process_status).toBe('idle')
    } finally { daemon.notQuiet = false }
  }, 120_000)

  it('a lead the cost rule alone would leave behind is respawned on its current prompt too (2026-11-21, the Walnut VP)', async () => {
    // The VP's compaction came mid-turn and its turn went on: the conversation was read again, so
    // the cost rule said a respawn does not pay. The respawner's verdict says it does
    // (restatementTooLarge); the runner judged it again by the cost rule alone, answered 'not-due',
    // and the VP was restated 14 KB after its next compaction.
    const { addTask } = await import('../../src/core/task-manager.js')
    const id = (await addTask({ title: 'Lead', project: 'Acme', source: 'local', org_role: 'lead' } as never)).task.id
    const started = await req('POST', `/api/v1/tasks/${id}/start`, { message: 'big-context-turn:60000:1h' })
    expect(started.status, JSON.stringify(started.json)).toBeLessThan(300)
    const sid = (await until('session', async () => (await task(id)).session_id, (s) => !!s)) as string
    const first = await untilSessionSettled(sid, { timeout: 30_000, statuses: ['idle'], also: (r) => !!r.appliedAppendSystemPrompt && !!r.promptCache?.expiresAt, what: 'first turn ended' })
    const current = first!.appliedAppendSystemPrompt!
    const old = aged(current)
    expect(Buffer.byteLength(current) - Buffer.byteLength(old)).toBeGreaterThan(8_192)
    await launchedOn(sid, old)
    await sendMessageToSession(sid, '/compact', { source: 'ui', taskId: id })
    await until('compacted', () => getSessionByClaudeId(sid), (r) => !!r?.lastCompactUuid)
    // The turn after it reads a large conversation again: the cost rule alone no longer pays.
    const startsBefore = starts(sid).length
    await sendMessageToSession(sid, 'big-context-turn:400000:1h', { source: 'ui', taskId: id })
    const rec = await until('decided', () => getSessionByClaudeId(sid), (r) => !!r?.promptRefresh, 40_000)
    expect(rec!.promptRefresh, JSON.stringify(rec!.promptRefresh)).toMatchObject({ outcome: 'respawned' })
    expect(rec!.promptRefresh!.rewriteTokens).toBeGreaterThan(100_000)
    await until('respawn start sent', async () => starts(sid).length, (n) => n > startsBefore)
    // Launched on the current prompt. The conversation was asked again after its compaction, so its
    // CLI keeps the prompt it recorded until it next compacts (cli-prompt-record.ts): the row keeps it too.
    expect(Buffer.byteLength(promptOf(starts(sid).at(-1)!)!)).toBeGreaterThan(Buffer.byteLength(old) + 8_192)
    expect((await getSessionByClaudeId(sid))!.appliedAppendSystemPrompt).toBe(old)
  }, 120_000)

  it('a worker (no org role) the cost rule alone would leave behind is respawned once on its current prompt, and told nothing after (2026-12-11, the context audit)', async () => {
    // The audit: a worker restated 27.1K characters at each of 16 compactions in 2.3 days, kept on its
    // stored prompt because the cost rule counted on it for one more compaction only.
    const w = await startSession()
    const old = aged(w.current)
    await launchedOn(w.sid, old)
    await sendMessageToSession(w.sid, '/compact', { source: 'ui', taskId: w.taskId })
    await until('compacted', () => getSessionByClaudeId(w.sid), (r) => !!r?.lastCompactUuid)
    // The turn after it reads a large conversation again: the cost rule alone no longer pays.
    const startsBefore = starts(w.sid).length
    await sendMessageToSession(w.sid, 'big-context-turn:400000:1h', { source: 'ui', taskId: w.taskId })
    const rec = await until('decided', () => getSessionByClaudeId(w.sid), (r) => !!r?.promptRefresh, 40_000)
    expect(rec!.promptRefresh, JSON.stringify(rec!.promptRefresh)).toMatchObject({ outcome: 'respawned', compactUuid: rec!.lastCompactUuid })
    expect(rec!.promptRefresh!.rewriteTokens).toBeGreaterThan(100_000)
    await until('respawn start sent', async () => starts(w.sid).length, (n) => n > startsBefore)
    await untilSessionSettled(w.sid, { timeout: 30_000, statuses: ['idle'], what: 'idle again' })
    const respawn = starts(w.sid).at(-1)!
    expect(respawn.payload.args as string[]).toContain('--resume')
    const launch = promptOf(respawn)!
    expect(Buffer.byteLength(launch)).toBeGreaterThan(Buffer.byteLength(old) + 8_192)
    // Asked since its compaction, its CLI keeps the prompt it recorded until it next compacts
    // (cli-prompt-record.ts): the row keeps it, and what it lacks is still told.
    expect((await getSessionByClaudeId(w.sid))!.appliedAppendSystemPrompt).toBe(old)
    expect(starts(w.sid).length).toBe(startsBefore + 1)
    // Its next compaction renders the launch prompt: the row takes it, and nothing is told after.
    await sendMessageToSession(w.sid, '/compact', { source: 'ui', taskId: w.taskId })
    await until('on the launch prompt', () => getSessionByClaudeId(w.sid), (r) => r?.appliedAppendSystemPrompt === launch)
    await untilSessionSettled(w.sid, { timeout: 30_000, statuses: ['idle'], what: 'idle after the second compaction' })
    const sendsBefore = sentTexts(w.sid).length
    await sendMessageToSession(w.sid, 'big-context-turn:30000:1h', { source: 'ui', taskId: w.taskId })
    const texts = await until('next line sent', async () => sentTexts(w.sid), (t) => t.length > sendsBefore)
    expect(texts.at(-1)).not.toContain('Walnut changed your default instructions')
    expect(starts(w.sid).length).toBe(startsBefore + 1)
  }, 120_000)

  it('a small restatement still goes as text: the worker is not respawned for it', async () => {
    const w = await startSession()
    // One short paragraph of the Walnut part missing: a few hundred bytes, under the threshold.
    const join = w.current.indexOf(TASK_CONTEXT_JOIN)
    const walnut = join >= 0 ? w.current.slice(join + TASK_CONTEXT_JOIN.length) : w.current
    const para = walnut.split('\n\n').slice(1).find((p) => p.length > 200 && p.length < 1_500 && !p.startsWith('#'))
    expect(para, 'a short paragraph to take out').toBeTruthy()
    const old = w.current.replace(para!, '').replace(/\n{3,}/g, '\n\n')
    await launchedOn(w.sid, old)
    await sendMessageToSession(w.sid, '/compact', { source: 'ui', taskId: w.taskId })
    await until('compacted', () => getSessionByClaudeId(w.sid), (r) => !!r?.lastCompactUuid)
    const startsBefore = starts(w.sid).length
    await sendMessageToSession(w.sid, 'big-context-turn:400000:1h', { source: 'ui', taskId: w.taskId })
    const rec = await until('decided', () => getSessionByClaudeId(w.sid), (r) => !!r?.promptRefresh, 40_000)
    expect(rec!.promptRefresh, JSON.stringify(rec!.promptRefresh)).toMatchObject({ outcome: 'not-worth' })
    const { MIN_REFRESH_DEBT_BYTES } = await import('../../src/core/sessions/prompt-refresh.js')
    expect(rec!.promptRefresh!.debtBytes).toBeGreaterThan(0)
    expect(rec!.promptRefresh!.debtBytes).toBeLessThan(MIN_REFRESH_DEBT_BYTES)
    expect(starts(w.sid).length).toBe(startsBefore)
    expect(rec!.appliedAppendSystemPrompt).toBe(old)
    // The restatement stays text, and goes: the compaction's hook of the instructions' own gets it from
    // the server (asked here as that hook asks: the mock CLI runs no hooks, and the notice in front of a
    // line waits out its gap after a fresh spawn), in one part, the paragraph the prompt lacks in it.
    const { INSTRUCTION_HOOK_PARTS } = await import('../../src/core/sessions/instruction-hook-parts.js')
    const hooked = await fetch(`http://localhost:${port}/api/v1/me/open?hook=compact&part=1&of=${INSTRUCTION_HOOK_PARTS}`, {
      headers: { 'x-walnut-caller-sid': w.sid },
    })
    expect(hooked.status).toBe(200)
    const part = await hooked.json() as { text: string; instructionPart?: { part: number; of: number } }
    expect(part.instructionPart).toEqual({ part: 1, of: 1 })
    expect(part.text).toContain(para!.slice(0, 60))
    expect(part.text.length).toBeLessThan(MIN_REFRESH_DEBT_BYTES)
  }, 120_000)

  it('a CLI started on an older build\'s hooks is respawned on its stored prompt after its compaction, and runs this build\'s (2026-12-04)', async () => {
    const w = await startSession()
    // The spawn recorded the hooks it runs.
    await until('hooks version stored', () => getSessionByClaudeId(w.sid), (r) => r?.appliedHooksVersion === sessionHooksVersion())
    await updateSessionRecord(w.sid, { appliedHooksVersion: '0000000000000000' })
    const startsBefore = starts(w.sid).length
    const thisBuilds = hooksOf(starts(w.sid).at(-1)!)
    expect(Object.keys(thisBuilds).length).toBeGreaterThan(0)
    await sendMessageToSession(w.sid, '/compact', { source: 'ui', taskId: w.taskId })
    const rec = await until('respawned', () => getSessionByClaudeId(w.sid), (r) => r?.promptRefresh?.outcome === 'respawned' && starts(w.sid).length > startsBefore, 30_000)
    expect(rec!.promptRefresh).toMatchObject({ debtBytes: 0 })
    const respawn = starts(w.sid).at(-1)!
    expect(respawn.payload.args as string[]).toContain('--resume')
    // On the prompt the record holds (the task's title may have been refined since the first spawn), this build's hooks.
    expect(promptOf(respawn)).toBe((await getSessionByClaudeId(w.sid))!.appliedAppendSystemPrompt)
    expect(hooksOf(respawn)).toEqual(thisBuilds)
    await until('new hooks version stored', () => getSessionByClaudeId(w.sid), (r) => r?.appliedHooksVersion === sessionHooksVersion())
  }, 120_000)

  it('a session already on its current prompt is left alone after its compaction', async () => {
    const w = await startSession()
    const startsBefore = starts(w.sid).length
    await sendMessageToSession(w.sid, '/compact', { source: 'ui', taskId: w.taskId })
    const rec = await until('decided', () => getSessionByClaudeId(w.sid), (r) => !!r?.promptRefresh, 30_000)
    expect(rec!.promptRefresh!.outcome).toBe('current')
    expect(starts(w.sid).length).toBe(startsBefore)
  }, 120_000)
})
