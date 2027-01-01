/**
 * E2E: a task_send to a task while it changes its AI in place, over the real path of an agent on any host:
 *
 *   gateway tools.call (capability-router.ts) → op executor → POST /api/v1/messages → session-send-core
 *   → the old session's queue → engine switch (Claude Code to Antigravity) → the new session's own prompt
 *
 * The send used to wait for the switch. Past 8 s it was refused ("delivery timed out"), and between the two sessions it
 * waited with no bound, so the gateway gave it up at 20 s (`hub_timeout`) while the message was kept and delivered; the
 * sender sent it again. Pinned: at every moment of the switch the send is answered at once and says the new session
 * gets it, and that session reads each message once.
 *
 * Mocked: constants, the daemon transport, the Claude CLI and the ACP agent, whose start waits for a file.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-send-mid-switch'))
vi.mock('../../src/model/model.js', () => ({
  sendMessage: vi.fn(async () => ({ content: [{ type: 'text', text: 'Switch Task' }], stopReason: 'end_turn' })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionsForTask } from '../../src/core/session-tracker.js'
import { createSessionRequest } from '../../src/core/session-requests.js'
import { handleGatewayCapability } from '../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../src/core/peers/peer-throttle.js'
import { _resetEngineProbeCache, _seedEngineProbeCache } from '../../src/core/agents/engine-probe.js'
import { acpWorkerBundle } from '../helpers/acp-worker-bundle.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const SENDER = '33333333-2222-3333-4444-0000000000a1'
/** Well under the 8 s a send is given and the 20 s the gateway waits. */
const AT_ONCE_MS = 5_000
const ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'MOCK_CLAUDE_TRANSCRIPT_DIR', 'MOCK_ACP_AGENT_NAME', 'MOCK_ACP_PROMPT_LOG'] as const
const saved: Record<string, string | undefined> = {}
let daemon: MockDaemon
let scratch: string
let port = 0
let senderTask = ''

async function until<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v as T
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}
const prompts = (): string[] => {
  const log = process.env.MOCK_ACP_PROMPT_LOG!
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => String(JSON.parse(l).text)) : []
}

interface Sent { at: string; ms: number; ok: boolean; outcome: string; raw: unknown }
async function send(at: string, args: Record<string, unknown>): Promise<Sent> {
  const t0 = Date.now()
  const r = await handleGatewayCapability('tools.call', SENDER, { name: 'task_send', args }, '__local__', { throttle: new PeerThrottle(), cloudMode: false })
  const sent = { at, ms: Date.now() - t0, ok: r.ok, outcome: r.ok ? String((r.result as { outcome?: unknown }).outcome) : JSON.stringify(r.error), raw: r }
  if (process.env.SHOW_SENDS) process.stderr.write(`SEND ${at}: ${sent.ms} ms, ok=${sent.ok}: ${sent.outcome}\n`)
  return sent
}

beforeAll(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k]
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-send-mid-switch-'))
  process.env.CLAUDE_CONFIG_DIR = path.join(scratch, 'claude')
  process.env.MOCK_CLAUDE_TRANSCRIPT_DIR = path.join(scratch, 'claude', 'projects')
  process.env.MOCK_ACP_AGENT_NAME = 'Antigravity ACP Server'
  process.env.MOCK_ACP_PROMPT_LOG = path.join(scratch, 'prompts.jsonl')
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(path.join(REPO, 'tests/providers/mock-claude.mjs'))
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  sessionRunner.setTestAcpArtifacts({
    workerCmd: [process.execPath, acpWorkerBundle()],
    adapterCmd: ['/bin/sh', '-c', 'while [ ! -e "$0" ]; do sleep 0.1; done; exec "$@"', path.join(scratch, 'open'), process.execPath, path.join(REPO, 'tests/providers/mock-acp-agent.mjs')],
  })
  const addr = (await startServer({ port: 0, dev: true })).address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  await updateConfig({ experimental: { antigravity_engine: true } } as never)
  _resetEngineProbeCache()
  _seedEngineProbeCache('antigravity', { installed: true, version: '1.0.0', reason: null } as never)
  senderTask = (await addTask({ title: 'Count the boats', project: 'harbour' })).task.id
  await createSessionRecord(SENDER, senderTask, 'harbour', scratch, { title: 'Count the boats' })
}, 60_000)

afterAll(async () => {
  fs.writeFileSync(path.join(scratch, 'open'), '')
  sessionRunner.setTestDaemonUrl(undefined)
  sessionRunner.setTestAcpArtifacts(undefined)
  _resetEngineProbeCache()
  await stopServer()
  await daemon.stop()
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fsp.rm(scratch, { recursive: true, force: true }).catch(() => {})
}, 30_000)

describe('task_send to a task that changes its AI', () => {
  it('is answered at once at every moment of the switch, and the new session reads each message once', async () => {
    const { task } = await addTask({ title: 'Paint the pier', project: 'marina' })
    bus.emit(EventNames.SESSION_START, { taskId: task.id, message: 'Paint the first plank.', cwd: scratch }, ['session-runner'], { source: 'web-ui' })
    const sid = await until('the first session', async () => (await getSessionsForTask(task.id))[0]?.claudeSessionId)
    await untilSessionSettled(sid, { timeout: 30_000, what: 'the first turn' })
    // What it asked the sender: its answer comes mid-switch too.
    const asked = await createSessionRequest({ fromSessionId: sid, fromTaskId: task.id, toSessionId: SENDER, toTaskId: senderTask, text: 'How many boats?' })

    const switching = fetch(`http://127.0.0.1:${port}/api/v1/tasks/${task.id}/switch-engine`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: 'antigravity', text: 'Go on.', wait_ms: 60_000 }),
    }).then((r) => r.json() as Promise<{ state: string; sessionId: string }>)
    const words = (w: string) => ({ to: task.id, text: `Use the ${w} brush.`, title: `The ${w} brush`, expect_reply: false })
    const sends: Array<Promise<Sent>> = []
    try {
      await until('the switch to begin', async () => (await getTask(task.id)).engine_switch?.state === 'switching')
      sends.push(send('as it begins', words('HERON')))
      await until('the old session to be put away', async () => (await getSessionsForTask(task.id)).find((s) => s.claudeSessionId === sid)?.archived)
      sends.push(send('between the two sessions', words('PLOVER')), send('to the old session', { ...words('GULL'), to: sid }))
      await until('the new session to start', () => daemon.getCommandHistoryFor('acpStart').length > 0)
      await new Promise((r) => setTimeout(r, 500))
      sends.push(send('while the new one starts', words('TERN')), send('an answer it asked for', { in_reply_to: asked.id, text: 'Nine OSPREY boats.', title: 'Nine boats' }))
      const late = new Promise<'waits'>((r) => { setTimeout(() => r('waits'), 15_000).unref() })
      await Promise.race([Promise.all(sends), late])
    } finally { fs.writeFileSync(path.join(scratch, 'open'), '') }

    const done = await switching
    expect(done.state).toBe('done')
    const answers = await Promise.all(sends)
    for (const a of answers) {
      expect(a.ok, `${a.at}: ${a.outcome}`).toBe(true)
      expect(a.ms, a.at).toBeLessThan(AT_ONCE_MS)
      expect(a.outcome, a.at).toMatch(/Its new session gets the message as soon as it is up.*Do NOT resend/)
    }
    const names = ['HERON', 'PLOVER', 'GULL', 'TERN', 'OSPREY']
    await until('every message to be read', () => names.every((w) => prompts().some((p) => p.includes(w))))
    await untilSessionSettled(done.sessionId, { timeout: 30_000, what: 'the new session' })
    for (const w of names) expect(prompts().join('\n').split(w === 'OSPREY' ? 'Nine OSPREY boats.' : `Use the ${w} brush.`), w).toHaveLength(2)
  }, 90_000)
})
