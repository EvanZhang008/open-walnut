/**
 * What each role's session is actually spawned with, captured where the bytes
 * leave the server: the start command the daemon receives (the CLI argv for
 * Claude Code, the adapter env for an ACP engine). The team charter
 * (src/core/team-charter.ts) must be in every new session's prompt, and a
 * session spawned before it keeps its own prompt on resume, byte for byte. A
 * resume launched on the current prompt reaches the model only where Claude Code
 * sends it: at once when nothing was asked since the last compaction, else from
 * the next compaction on (src/core/sessions/cli-prompt-record.ts), and until then
 * the session is told what the prompt it reads lacks.
 *
 * Real server, MockDaemon, mock CLI and no model call. Set CHARTER_PROMPT_DIR
 * to keep each captured prompt as a file for a human to read.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-team-charter'))
// Offline model for the background title refinement.
vi.mock('../../src/model/model.js', () => ({
  sendMessage: vi.fn(async () => ({ content: [{ type: 'text', text: 'Charter Task' }], stopReason: 'end_turn' })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { addTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, getSessionsForTask, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { parseHinted } from '../../src/core/hints/hint-format.js'
import { TEAM_CHARTER, TEAM_CHARTER_NODE, TEAM_CHARTER_WORKER } from '../../src/core/team-charter.js'
import { ensureMainTask } from '../../src/core/org/org-store.js'
import type { OrgRole } from '../../src/core/types.js'
import { acpWorkerBundle } from '../helpers/acp-worker-bundle.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const MOCK_CLI = path.join(REPO, 'tests/providers/mock-claude.mjs')
const MOCK_AGENT = path.join(REPO, 'tests/providers/mock-acp-agent.mjs')
const OUT = process.env.CHARTER_PROMPT_DIR

let server: HttpServer
let port: number
let daemon: MockDaemon

function keep(name: string, text: string): void {
  if (!OUT) return
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, name), text)
}

async function waitFor<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v as T
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** The prompt flags of one CLI argv: what the model is told before any message. */
function promptsOf(args: string[]): { append?: string; system?: string } {
  const out: { append?: string; system?: string } = {}
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    const value = args[i + 1]
    if (flag === '--append-system-prompt') out.append = value
    else if (flag === '--append-system-prompt-file') out.append = fs.readFileSync(value, 'utf8')
    else if (flag === '--system-prompt') out.system = value
    else if (flag === '--system-prompt-file') out.system = fs.readFileSync(value, 'utf8')
  }
  return out
}

function startsFor(sid: string): Array<{ args: string[]; resume: boolean }> {
  return daemon.getCommandHistoryFor('start')
    .filter((c) => c.payload.sid === sid)
    .map((c) => ({ args: (c.payload.args as string[]) ?? [], resume: c.payload.resume === true }))
}

const NOTICE = 'Walnut changed your default instructions'
/** What reached the CLI a resume of `sid` started: its start's line, or the lines written to it after. */
async function resumedLine(sid: string): Promise<string> {
  const start = daemon.getCommandHistoryFor('start').find((c) => c.payload.sid === sid && c.payload.resume === true)
  if (!start) return ''
  const lines = () => [start, ...daemon.getCommandHistoryFor('send').filter((c) => c.payload.sid === sid && c.timestamp >= start.timestamp)]
    .map((c) => String(c.payload.message ?? '')).filter(Boolean).join('\n\n')
  return waitFor(() => lines(), 'the resumed line', 30_000)
}

/** Start a session on a task the way the UI's session:start does, and return its argv. */
async function startOn(role: OrgRole | undefined, title: string): Promise<{ sid: string; args: string[] }> {
  // Main is made the way the org makes it (an ask-like task in "Ask Walnut").
  const task = role === 'main'
    ? await ensureMainTask()
    : (await addTask({ title, project: 'marina', ...(role ? { org_role: role } : {}) })).task
  bus.emit(EventNames.SESSION_START, { taskId: task.id, message: 'hello', cwd: os.tmpdir() }, ['session-runner'], { source: 'web-ui' })
  const sid = await waitFor(async () => (await getSessionsForTask(task.id))[0]?.claudeSessionId, `${title} session`)
  const start = await waitFor(() => startsFor(sid)[0], `${title} start command`)
  return { sid, args: start.args }
}

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  // A worker bundle lets the ACP start establish (built from this tree's source).
  const worker = process.env.CHARTER_ACP_WORKER || acpWorkerBundle()
  sessionRunner.setTestAcpArtifacts({ workerCmd: [process.execPath, worker], adapterCmd: [process.execPath, MOCK_AGENT] })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}, 60_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  sessionRunner.setTestAcpArtifacts(undefined)
  await stopServer()
  await daemon.stop()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 30_000)

describe('the prompt each role is spawned with (Claude Code)', () => {
  let worker: { sid: string; args: string[] }

  it('a worker', async () => {
    worker = await startOn(undefined, 'Fix the flaky auth test')
    const { append } = promptsOf(worker.args)
    // A plain worker reads the charter without its bullets for a task that leads others (team-charter.ts).
    expect(append).toContain(TEAM_CHARTER_WORKER)
    expect(append).not.toContain(TEAM_CHARTER)
    keep('claude-worker-new.txt', append!)
  }, 60_000)

  it('a project lead', async () => {
    const { args } = await startOn('lead', 'marina lead')
    const { append } = promptsOf(args)
    // A role that leads reads the charter as the one its teams work under, never as the one who does the work (CHARTER_FOR_LEADERS).
    expect(append).toContain(TEAM_CHARTER_NODE)
    expect(append).not.toContain(TEAM_CHARTER)
    expect(append).toMatch(/You assign work, coordinate across teams and unblock/)
    keep('claude-lead-new.txt', append!)
  }, 60_000)

  it('Main', async () => {
    const { args } = await startOn('main', 'Main')
    const { append } = promptsOf(args)
    expect(append).toContain(TEAM_CHARTER_NODE)
    expect(append).not.toContain(TEAM_CHARTER)
    expect(append).toMatch(/you run their org as co-CEOs/)
    keep('claude-main-new.txt', append!)
  }, 60_000)

  it('a Personal AI ask: persona with the contract, plus the session context', async () => {
    const res = await fetch(`http://localhost:${port}/api/sessions/quick-start`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ walnutAgent: true, message: 'which task fixed the dedup bug?' }),
    })
    expect(res.status).toBe(200)
    const { sessionId } = await res.json() as { sessionId: string }
    const start = await waitFor(() => startsFor(sessionId)[0], 'ask start command')
    const { append, system } = promptsOf(start.args)
    const whole = [system, append].filter(Boolean).join('\n\n')
    // One copy per prompt: the session context carries the charter, and the persona
    // built beside it leaves it out (profiles.ts addSessionRules). An ask started
    // without its persona still gets it from the context.
    expect(whole.split(TEAM_CHARTER).length - 1).toBe(1)
    keep('claude-ask-new.txt', `${system ? `--system-prompt:\n${system}\n\n` : ''}--append-system-prompt:\n${append ?? ''}`)
  }, 60_000)

  it('a session spawned before a charter rule resumes with its own prompt, unchanged', async () => {
    // Stand in for a spawn before the charter's last rule: the record holds the prompt without it.
    // One rule, not the whole charter: past MIN_REFRESH_DEBT_BYTES (4 KB; the charter outgrew 8 KB
    // on 2026-11-21) a warm resume may run on the current prompt by design (prompt-refresh.ts).
    const full = promptsOf(worker.args).append!
    const lastRule = TEAM_CHARTER_WORKER.slice(TEAM_CHARTER_WORKER.lastIndexOf('\n- '))
    const old = full.replace(lastRule, '')
    expect(old).not.toContain(TEAM_CHARTER_WORKER)
    expect(old).not.toBe(full)
    // The runner stores the spawn prompt in the background: wait for it, so the
    // stand-in below is not overwritten by that write.
    await waitFor(async () => (await getSessionByClaudeId(worker.sid))?.appliedAppendSystemPrompt === full, 'stored spawn prompt')
    await updateSessionRecord(worker.sid, { appliedAppendSystemPrompt: old })
    expect((await getSessionByClaudeId(worker.sid))?.appliedAppendSystemPrompt).toBe(old)
    // The next send to a dead CLI answers session_dead, and the runner resumes.
    daemon.simulateDeath(worker.sid, 0)
    await sendMessageToSession(worker.sid, 'continue')
    const resumed = await waitFor(() => startsFor(worker.sid).find((s) => s.resume), 'resume start command', 30_000)
    const { append } = promptsOf(resumed.args)
    expect(append).toBe(old)
    keep('claude-worker-resumed-old.txt', append!)
    // Its prompt still lacks the rule: the resumed line tells it.
    expect(await resumedLine(worker.sid)).toContain(NOTICE)
  }, 60_000)

  /**
   * A session of its own whose stored prompt lacks the charter, its first turn ended (its cache
   * facts stored), its CLI dead, its cache two hours expired (`compacted`: its last request was a
   * compaction). Its own: the first resume test's resumed turn would end late and rewrite these facts.
   */
  async function expiredBehind(title: string, compacted: boolean): Promise<{ sid: string; old: string }> {
    const own = await startOn(undefined, title)
    const full = promptsOf(own.args).append!
    const old = full.replace(`\n\n${TEAM_CHARTER_WORKER}`, '')
    expect(old).not.toBe(full)
    await waitFor(async () => (await getSessionByClaudeId(own.sid))?.promptCache, 'first turn facts', 30_000)
    await waitFor(async () => (await getSessionByClaudeId(own.sid))?.appliedAppendSystemPrompt === full, 'stored spawn prompt')
    daemon.simulateDeath(own.sid, 0)
    await new Promise((r) => setTimeout(r, 500))
    const past = new Date(Date.now() - 2 * 3_600_000).toISOString()
    await updateSessionRecord(own.sid, {
      appliedAppendSystemPrompt: old,
      promptCache: { tokens: 300_000, ttlMs: 3_600_000, requestAt: past, expiresAt: past, ...(compacted ? { compactedAt: past } : {}) },
    })
    return { sid: own.sid, old }
  }

  /** The lines written into the live CLI of `sid` from `since` on (its sends, not a start). */
  const sentSince = (sid: string, since: number) => daemon.getCommandHistoryFor('send')
    .filter((c) => c.payload.sid === sid && c.timestamp >= since)
    .map((c) => String(c.payload.message ?? c.payload.text ?? ''))

  it('...unless its cache expired and the stored prompt is far behind: it launches on the current prompt, its CLI keeps sending the recorded one until it compacts, and is told what that one lacks (cli-prompt-record.ts)', async () => {
    // Asked since its last compaction: Claude Code sends the prompt the conversation recorded on
    // every later request and resume, whatever a launch passes, until the conversation compacts.
    const { sid, old } = await expiredBehind('Tidy the release notes', false)
    await sendMessageToSession(sid, 'continue')
    const resumed = await waitFor(() => startsFor(sid).find((s) => s.resume), 'resume start command', 30_000)
    const { append } = promptsOf(resumed.args)
    // Launched on the current prompt, charter included (prompt-refresh.ts: an expired cache pays any debt).
    expect(append).toContain(TEAM_CHARTER_WORKER)
    expect(append).not.toBe(old)
    // The model still reads the recorded prompt: the row keeps it, and the line carries one notice of the charter.
    const line = await resumedLine(sid)
    expect(line).toContain('continue')
    expect(line.split(NOTICE).length - 1).toBe(1)
    expect(line).toContain(TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith('- ') && l.length < 400)!)
    expect((await getSessionByClaudeId(sid))?.appliedAppendSystemPrompt).toBe(old)
    // Its next compaction renders the launch prompt: the row takes it, and the next line is told nothing.
    await sendMessageToSession(sid, '/compact')
    await waitFor(async () => (await getSessionByClaudeId(sid))?.appliedAppendSystemPrompt === append, 'the launch prompt at the compaction', 30_000)
    const since = Date.now()
    await sendMessageToSession(sid, 'after the compaction')
    const next = await waitFor(() => sentSince(sid, since).find((t) => t.includes('after the compaction')), 'the line after the compaction', 30_000)
    expect(next).not.toContain(NOTICE)
  }, 120_000)

  it('...and when nothing was asked since its last compaction, its CLI sends the launch prompt at once: stored, and the line is told nothing', async () => {
    const { sid, old } = await expiredBehind('Sort the changelog', true)
    await sendMessageToSession(sid, 'continue')
    const resumed = await waitFor(() => startsFor(sid).find((s) => s.resume), 'resume start command', 30_000)
    const { append } = promptsOf(resumed.args)
    expect(append).toContain(TEAM_CHARTER_WORKER)
    expect(append).not.toBe(old)
    // The line was frozen against the old prompt, with a notice of the charter; the new CLI holds it
    // all, so the line reaches it without (2026-11-21: 43 of 78 notices in 12 hours were that).
    const line = await resumedLine(sid)
    expect(line).toContain('continue')
    expect(line).not.toContain(NOTICE)
    // Stored before the spawn (SessionRunner.resumeSpawnPrompt), so it holds already.
    expect((await getSessionByClaudeId(sid))?.appliedAppendSystemPrompt).toBe(append)
  }, 90_000)
})

describe('ACP engines', () => {
  let lastStartSid = ''
  async function acpStartFor(engine: string): Promise<Record<string, string>> {
    const before = daemon.getCommandHistoryFor('acpStart').length
    const res = await fetch(`http://localhost:${port}/api/sessions/quick-start`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: os.tmpdir(), message: 'hello', engine }),
    })
    expect(res.status).toBe(200)
    const cmd = await waitFor(() => daemon.getCommandHistoryFor('acpStart')[before], `${engine} acpStart`)
    lastStartSid = String(cmd.payload.sid ?? '')
    return (cmd.payload.env ?? {}) as Record<string, string>
  }

  it('Codex gets the session context, charter included, as developer_instructions', async () => {
    const env = await acpStartFor('codex')
    const config = JSON.parse(env.CODEX_CONFIG ?? '{}') as { developer_instructions?: string }
    expect(config.developer_instructions).toContain(TEAM_CHARTER_WORKER)
    keep('codex-worker-developer-instructions.txt', config.developer_instructions!)
  }, 60_000)

  it('another ACP engine reads the session context, charter included, on its first prompt', async () => {
    const env = await acpStartFor('opencode')
    // No instructions channel: nothing rides the adapter env...
    expect(env.CODEX_CONFIG).toBeUndefined()
    expect(JSON.stringify(env)).not.toContain('How we work')
    keep('opencode-adapter-env-keys.txt', Object.keys(env).sort().join('\n') + '\n')
    // ...so the first prompt carries it, as a Walnut hint block ahead of the message.
    const send = await waitFor(() => daemon.getCommandHistoryFor('acpSend').find((c) => c.payload.sid === lastStartSid), 'opencode acpSend')
    const text = String((send.payload as { text?: unknown }).text ?? '')
    expect(text).toMatch(/^<system-reminder>\nWalnut \(session-context\): /)
    expect(text).toContain(TEAM_CHARTER_WORKER)
    expect(parseHinted(text).text).toBe('hello')
    keep('opencode-first-prompt.txt', text)
  }, 60_000)
})
