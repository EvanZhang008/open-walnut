/**
 * ACP session server E2E — the full Phase 3 stack through a REAL web server:
 *
 *   HTTP quick-start (engine=codex) → SessionRunner.handleAcpStart → AcpSession
 *   → real daemon binary (acp* RPC family) → real acp-worker bundle → mock ACP
 *   agent → journal push frames → acp-stream-normalizer → Walnut bus events.
 *
 * Only the ACP agent binary is mocked (tests/AGENTS.md rule). Covers:
 * quick-start stream, warm follow-up, permission approve/deny over the HTTP
 * permission route, interrupt-and-replace, re-attach after the runner loses
 * its in-memory session (web-server-restart equivalent), and worker-kill +
 * lazy resume on next message.
 *
 * The deep suite stays codex-only. A second, deliberately small suite runs the
 * conformance core once per registry ACP engine (engine stamp, reply text,
 * permission approve, model-catalog route), plus the custom engine's
 * unconfigured-adapter error path.
 */
import { describe, it, expect, beforeAll, afterAll, vi, onTestFinished } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import type { Server as HttpServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createMockConstants } from '../helpers/mock-constants.js'

const isolatedDaemonEnv = vi.hoisted(() => {
  const previous = process.env.WALNUT_DAEMON_DIR
  const daemonDir = `/tmp/acp-srv-e2e-daemon-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  process.env.WALNUT_DAEMON_DIR = daemonDir
  // The binary this test starts holds the directory: the server must not run one of its own there.
  const previousInProcess = process.env.WALNUT_IN_PROCESS_DAEMON
  process.env.WALNUT_IN_PROCESS_DAEMON = '0'
  return { daemonDir, previous, previousInProcess }
})

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-acp-session'))

// Offline model for async task-title refinement.
vi.mock('../../src/model/model.js', () => ({
  sendMessage: vi.fn(async () => ({
    content: [{ type: 'text', text: 'Codex Task' }],
    stopReason: 'end_turn',
  })),
}))

import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { getDirectDaemonConnection } from '../../src/providers/daemon-connection.js'
import { localDaemon } from '../../src/providers/local-daemon.js'
import { getConfig, updateConfig } from '../../src/core/config-manager.js'
import { _seedEngineModelCatalogCache, resetEngineModelCatalogCache } from '../../src/providers/engine-model-probe.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { getSessionsForTask } from '../../src/core/session-tracker.js'
import { addTask, getTask, listTasks } from '../../src/core/task-manager.js'
import { getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { acpEngineIds } from '../../src/core/agents/engine-registry.js'
import type { SessionEngine, SessionMode } from '../../src/core/types.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { HOST_DAEMON_BINARY } from './fixtures/budget-artifacts.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
const DAEMON_BIN = path.join(REPO_ROOT, 'dist/daemon-binaries', HOST_DAEMON_BINARY)
const WORKER_BUNDLE = path.join(REPO_ROOT, 'dist/daemon-binaries/acp-worker.js')
const MOCK_AGENT = path.join(REPO_ROOT, 'tests/providers/mock-acp-agent.mjs')
const MOCK_CLI = path.join(REPO_ROOT, 'tests/providers/mock-claude.mjs')

const HAVE_BIN = fs.existsSync(DAEMON_BIN) && fs.existsSync(WORKER_BUNDLE)

/** Injected worker+adapter vectors. Engine-neutral by design: injecting
 *  artifacts also suppresses the engine's executable resolution, which is what
 *  lets every ACP engine run against the same mock adapter here. */
const TEST_ARTIFACTS = {
  workerCmd: [process.execPath, WORKER_BUNDLE],
  adapterCmd: [process.execPath, MOCK_AGENT],
}

let server: HttpServer
let port: number
let daemonProc: ChildProcess | null = null
let daemonWsUrl: string
let daemonDir: string
let streamsDir: string

// ── Bus capture ──

interface Captured {
  name: string
  data: Record<string, unknown>
  destinations: string[]
}
const captured: Captured[] = []

function eventsFor(sessionId: string, name?: string): Captured[] {
  return captured.filter((e) =>
    (e.data as { sessionId?: string }).sessionId === sessionId && (!name || e.name === name))
}

function textFor(sessionId: string): string {
  return eventsFor(sessionId, EventNames.SESSION_TEXT_DELTA)
    .map((e) => (e.data as { delta?: string }).delta ?? '').join('')
}

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 15_000, what = 'condition'): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = fn()
    if (v) return v as T
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

async function waitForAsync<T>(
  fn: () => Promise<T | undefined | false>,
  timeoutMs = 15_000,
  what = 'condition',
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await fn()
    if (value) return value as T
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function apiUrl(p: string): string { return `http://localhost:${port}${p}` }

async function quickStart(message: string, engine: SessionEngine, mode?: SessionMode): Promise<{ taskId: string }> {
  const res = await fetch(apiUrl('/api/sessions/quick-start'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd: os.tmpdir(), message, engine, mode }),
  })
  expect(res.status).toBe(200)
  return await res.json() as { taskId: string }
}

interface PromptAcceptedFact {
  kind: 'meta'
  event: {
    type: 'prompt-accepted'
    commandId: string
    walnutMessageId: string
    text: string
  }
}

function journalRecords(runtimeId: string): Array<Record<string, unknown>> {
  const content = fs.readFileSync(path.join(streamsDir, runtimeId + '.acp.jsonl'), 'utf-8')
  return content.split('\n').filter(Boolean).map((line) =>
    JSON.parse(line) as Record<string, unknown>)
}

function promptFacts(runtimeId: string): PromptAcceptedFact[] {
  return journalRecords(runtimeId).filter((record): record is PromptAcceptedFact =>
    record.kind === 'meta'
      && (record.event as { type?: string } | undefined)?.type === 'prompt-accepted')
}

/** Poll the session record the AcpSession creates once session/new answers.
 *  ACP records always carry an EXPLICIT engine, so the plain equality holds for
 *  every ACP engine (only claude persists as undefined). */
async function sessionIdForTask(taskId: string, engine: SessionEngine): Promise<string> {
  const deadline = Date.now() + 20_000
  for (;;) {
    const records = await getSessionsForTask(taskId)
    const rec = records.find((r) => r.engine === engine)
    if (rec) return rec.claudeSessionId
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${engine} session record for task ${taskId}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))

  // Real daemon binary in an isolated dir (never the prod daemon).
  daemonDir = isolatedDaemonEnv.daemonDir
  fs.rmSync(daemonDir, { recursive: true, force: true })
  fs.mkdirSync(daemonDir, { recursive: true })
  streamsDir = daemonDir + '-streams'
  const daemonPort = await new Promise<number>((resolve, reject) => {
    const p = spawn(DAEMON_BIN, ['--start'], {
      env: {
        ...process.env,
        WALNUT_DAEMON_DIR: daemonDir,
        MOCK_ACP_STATUS_TOOL_MS: '1500',
        MOCK_ACP_CHILD_PID_FILE: path.join(daemonDir, 'ignored-cancel-child.pid'),
        MOCK_ACP_FAIL_LOAD_FILE: path.join(daemonDir, 'fail-next-load'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    daemonProc = p
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 15_000)
    p.stdout!.on('data', (chunk: Buffer) => {
      const m = chunk.toString().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    onDaemonEarlyExit(p, { daemonDir: daemonDir }, (err) => { clearTimeout(timer); reject(err) })
  })

  daemonWsUrl = `ws://127.0.0.1:${daemonPort}`
  sessionRunner.setTestDaemonUrl(daemonWsUrl)
  sessionRunner.setTestAcpArtifacts(TEST_ARTIFACTS)
  // Native lane points at mock-claude (same wiring as the Playwright fixture).
  // No test here starts a native session — this is a containment guard: if an
  // engine ever mis-routes to the native lane, it spawns the mock, never a real
  // `claude` process against real credentials.
  sessionRunner.setCliCommand(MOCK_CLI)

  bus.subscribe('test-capture-acp', (event) => {
    captured.push({
      name: event.name,
      data: (event.data ?? {}) as Record<string, unknown>,
      destinations: event.destinations,
    })
  }, {
    global: true,
    interest: [
      EventNames.SESSION_TEXT_DELTA, EventNames.SESSION_THINKING_DELTA,
      EventNames.SESSION_TOOL_USE, EventNames.SESSION_TOOL_RESULT,
      EventNames.SESSION_RESULT, EventNames.SESSION_ERROR,
      EventNames.SESSION_PERMISSION_REQUEST, EventNames.SESSION_PERMISSION_RESOLVED,
      EventNames.SESSION_SYSTEM_EVENT, EventNames.SESSION_START, EventNames.SESSION_REPLY_HELD,
      EventNames.SESSION_STATUS_CHANGED, EventNames.SESSION_BATCH_COMPLETED,
    ],
  })

  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  await new Promise((r) => setTimeout(r, 1500)) // let subscribers settle
}, 40_000)

afterAll(async () => {
  try { bus.unsubscribe('test-capture-acp') } catch { /* ignore */ }
  sessionRunner.setTestDaemonUrl(undefined)
  sessionRunner.setTestAcpArtifacts(undefined)
  await stopServer()
  if (daemonProc && daemonProc.exitCode === null) daemonProc.kill('SIGKILL')
  daemonProc = null
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  fs.rmSync(daemonDir, { recursive: true, force: true })
  fs.rmSync(streamsDir, { recursive: true, force: true })
  if (isolatedDaemonEnv.previous === undefined) {
    delete process.env.WALNUT_DAEMON_DIR
  } else {
    process.env.WALNUT_DAEMON_DIR = isolatedDaemonEnv.previous
  }
  if (isolatedDaemonEnv.previousInProcess === undefined) delete process.env.WALNUT_IN_PROCESS_DAEMON
  else process.env.WALNUT_IN_PROCESS_DAEMON = isolatedDaemonEnv.previousInProcess
})

describe.runIf(HAVE_BIN)('ACP codex session through the real server', () => {
  let taskId: string
  let sessionId: string

  it('quick-start engine=codex creates a codex session record and streams the reply', async () => {
    const resp = await quickStart('hello codex e2e', 'codex')
    taskId = resp.taskId
    expect(taskId).toBeTruthy()

    sessionId = await sessionIdForTask(taskId, 'codex')
    expect(sessionId).toMatch(/^mock-session-/)

    await waitFor(() => eventsFor(sessionId, EventNames.SESSION_RESULT).length > 0, 15_000, 'first turn result')
    expect(textFor(sessionId)).toContain('you said: hello codex e2e')

    const records = await getSessionsForTask(taskId)
    const rec = records.find((r) => r.claudeSessionId === sessionId)!
    expect(rec.engine).toBe('codex')
    expect(rec.acpRuntimeId).toMatch(/^acp-/)
    expect(rec.host ?? '__local__').toBe('__local__')
    expect(rec.messageCount).toBe(1)
    expect(rec.process_status).toBe('idle')
    expect(rec.status_reason).toBe('turn_completed')

    const task = await getTask(taskId)
    expect(task.exec_session_id).toBe(sessionId)
    expect(task.session_id).toBe(sessionId)
    expect(task.session_ids.filter((id) => id === sessionId)).toHaveLength(1)

    const facts = promptFacts(rec.acpRuntimeId!)
    expect(facts).toHaveLength(1)
    expect(facts[0].event).toEqual(expect.objectContaining({
      commandId: `acp-prompt:${facts[0].event.walnutMessageId}`,
      // The person's words; what Walnut adds to a first message stands beside them.
      text: expect.stringContaining('hello codex e2e'),
    }))
    expect(facts[0].event.walnutMessageId).toMatch(/^qm-/)

    const search = await fetch(apiUrl(`/api/search?q=${sessionId}&types=task,memory`))
    expect(search.status).toBe(200)
    expect((await search.json() as { results: unknown[] }).results).toEqual([
      expect.objectContaining({ type: 'task', taskId, sessionId }),
    ])
  }, 30_000)

  it('loads draft Codex models through the real server and daemon without starting a thread', async () => {
    const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-native-model-'))
    const binary = path.join(stubDir, 'codex')
    const callsFile = path.join(stubDir, 'calls.jsonl')
    const previousEngines = (await getConfig()).engines
    const oldFixture = process.env.WALNUT_ENGINE_PROBE_ALL
    vi.spyOn(localDaemon, 'wsUrl', 'get').mockReturnValue(daemonWsUrl)
    try {
      fs.writeFileSync(binary, `#!${process.execPath}\nconst fs = require('node:fs');
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', line => {
  const msg = JSON.parse(line); fs.appendFileSync(${JSON.stringify(callsFile)}, line + '\\n');
  if (msg.id === undefined) return;
  let result;
  if (msg.method === 'initialize') result = {};
  else if (msg.method === 'config/read') result = {config:{model:'native-test',model_reasoning_effort:'high'}};
  else if (msg.method === 'model/list') result = {data:[{id:'native-test',displayName:'Native Test',description:'Read-only catalog',defaultReasoningEffort:'low',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low',description:'Fast'},{reasoningEffort:'high',description:'Deep'}]}],nextCursor:null};
  else { process.stdout.write(JSON.stringify({id:msg.id,error:{code:-32601,message:'unexpected method'}})+'\\n'); return; }
  process.stdout.write(JSON.stringify({id:msg.id,result})+'\\n');
});`, { mode: 0o755 })
      await updateConfig({ engines: { ...previousEngines, codex: { env: { WALNUT_CODEX_PATH: binary } } } })
      delete process.env.WALNUT_ENGINE_PROBE_ALL
      resetEngineModelCatalogCache()
      const response = await fetch(apiUrl(`/api/engines/codex/models?cwd=${encodeURIComponent(stubDir)}&refresh=1`))
      expect(response.status).toBe(200)
      const catalog = await response.json() as { models: Array<{modelId:string}>; currentModelId:string }
      expect(catalog.currentModelId).toBe('native-test[high]')
      expect(catalog.models.map(row => row.modelId)).toEqual(['native-test[low]', 'native-test[high]'])
      const methods = fs.readFileSync(callsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line).method)
      expect(methods).toEqual(['initialize', 'initialized', 'config/read', 'model/list'])
    } finally {
      vi.restoreAllMocks()
      await updateConfig({ engines: previousEngines ?? {} })
      if (oldFixture === undefined) delete process.env.WALNUT_ENGINE_PROBE_ALL
      else process.env.WALNUT_ENGINE_PROBE_ALL = oldFixture
      resetEngineModelCatalogCache()
      fs.rmSync(stubDir, { recursive: true, force: true })
    }
  }, 30_000)

  it('discovers ACP models, switches live, and persists acpModel', async () => {
    const catalogResponse = await fetch(apiUrl(`/api/sessions/${sessionId}/model-catalog`))
    expect(catalogResponse.status).toBe(200)
    expect(await catalogResponse.json()).toEqual({
      source: 'acp',
      currentModelId: 'mock-gpt-best',
      models: [
        {
          modelId: 'mock-gpt-best',
          name: 'Mock GPT Best',
          description: 'Best mock model',
        },
        {
          modelId: 'mock-gpt-fast',
          name: 'Mock GPT Fast',
          description: 'Fast mock model',
        },
      ],
    })

    const switchResponse = await fetch(apiUrl(`/api/sessions/${sessionId}/model`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'mock-gpt-fast' }),
    })
    expect(switchResponse.status).toBe(200)
    expect(await switchResponse.json()).toEqual({
      applied: true,
      model: 'mock-gpt-fast',
    })

    const sessionResponse = await fetch(apiUrl(`/api/sessions/${sessionId}`))
    expect(sessionResponse.status).toBe(200)
    const switched = (await sessionResponse.json() as {
      session: { acpModel?: string; acpModelName?: string }
    }).session
    expect(switched.acpModel).toBe('mock-gpt-fast')
    // The adapter advertised a real display name, so the record carries it and
    // the pill shows it verbatim instead of prettifying the id.
    expect(switched.acpModelName).toBe('Mock GPT Fast')
  }, 30_000)

  it('discovers and changes generic ACP controls through compatibility routes', async () => {
    const initialResponse = await fetch(apiUrl(`/api/sessions/${sessionId}/controls`))
    expect(initialResponse.status).toBe(200)
    expect((await initialResponse.json() as {
      controls: Array<{ id: string; currentValue: string }>
    }).controls.map(({ id, currentValue }) => ({ id, currentValue }))).toEqual([
      { id: 'mode', currentValue: 'agent' },
      { id: 'collaboration_mode', currentValue: 'default' },
    ])

    const modeResponse = await fetch(apiUrl(`/api/sessions/${sessionId}/controls`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'mode', value: 'read-only' }),
    })
    expect(modeResponse.status).toBe(200)

    const afterMode = await fetch(apiUrl(`/api/sessions/${sessionId}/controls`))
    expect((await afterMode.json() as {
      controls: Array<{ id: string; currentValue: string }>
    }).controls.find((control) => control.id === 'mode')?.currentValue).toBe('read-only')

    const patchResponse = await fetch(apiUrl(`/api/sessions/${sessionId}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'plan' }),
    })
    expect(patchResponse.status).toBe(200)

    await waitForAsync(async () => {
      const response = await fetch(apiUrl(`/api/sessions/${sessionId}/controls`))
      const body = await response.json() as {
        controls: Array<{ id: string; currentValue: string }>
      }
      return body.controls.find((control) => control.id === 'collaboration_mode')?.currentValue === 'plan'
    }, 5_000, 'live collaboration mode plan')

    const restoreResponse = await fetch(apiUrl(`/api/sessions/${sessionId}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'default' }),
    })
    expect(restoreResponse.status).toBe(200)
    await waitForAsync(async () => {
      const response = await fetch(apiUrl(`/api/sessions/${sessionId}/controls`))
      const body = await response.json() as {
        controls: Array<{ id: string; currentValue: string }>
      }
      return body.controls.find((control) => control.id === 'collaboration_mode')?.currentValue === 'default'
    }, 5_000, 'live collaboration mode restore')
  }, 30_000)

  it('warm follow-up reuses the live worker (no session-loaded replay)', async () => {
    const beforeRecord = (await getSessionsForTask(taskId))
      .find((record) => record.claudeSessionId === sessionId)!
    const runtimeId = beforeRecord.acpRuntimeId!
    const before = eventsFor(sessionId, EventNames.SESSION_RESULT).length
    await sendMessageToSession(sessionId, 'follow-up message', { source: 'ui', taskId })
    await waitFor(() => eventsFor(sessionId, EventNames.SESSION_RESULT).length > before, 15_000, 'follow-up result')
    expect(textFor(sessionId)).toContain('you said: follow-up message')
    const afterRecord = (await getSessionsForTask(taskId))
      .find((record) => record.claudeSessionId === sessionId)!
    expect(afterRecord.acpRuntimeId).toBe(runtimeId)
    expect(afterRecord.messageCount).toBe(2)
    expect(afterRecord.process_status).toBe('idle')
    expect(promptFacts(runtimeId).map((fact) => fact.event.text))
      .toEqual([expect.stringContaining('hello codex e2e'), expect.stringContaining('follow-up message')])
    // Warm path: the journal must NOT contain a session-loaded meta (no cold resume).
    const journal = fs.readFileSync(path.join(streamsDir, runtimeId + '.acp.jsonl'), 'utf-8')
    expect(journal).not.toContain('"session-loaded"')
  }, 30_000)

  it('keeps ACP status and journal streaming alive across a daemon WS flap', async () => {
    const statusesBefore = eventsFor(sessionId, EventNames.SESSION_STATUS_CHANGED).length
    const resultsBefore = eventsFor(sessionId, EventNames.SESSION_RESULT).length
    // The turn holds after its first chunk until this file exists, so the flap
    // lands mid-turn however slow the machine is.
    const gate = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-acp-gate-')), 'release')
    // A failed assertion must not leave the agent holding the turn for the next test.
    onTestFinished(() => { fs.writeFileSync(gate, '') })
    await sendMessageToSession(sessionId, `lifecycle-gate ${gate} slow reconnect stream`, {
      source: 'ui',
      taskId,
    })
    await waitFor(
      () => textFor(sessionId).includes('thinking...'),
      15_000,
      'first pre-flap stream chunk',
    )
    await waitForAsync(async () => {
      const record = (await getSessionsForTask(taskId))
        .find((candidate) => candidate.claudeSessionId === sessionId)
      return record?.process_status === 'running'
    }, 15_000, 'running ACP record before flap')

    const conn = await getDirectDaemonConnection('__local__', daemonWsUrl)
    const socket = (conn as unknown as {
      ws: { terminate(): void } | null
    }).ws
    expect(socket).not.toBeNull()
    socket!.terminate()

    await waitFor(() => !conn.connected, 5_000, 'daemon connection drop')
    await waitFor(() => conn.connected, 10_000, 'daemon connection reconnect')
    // The turn is still held, so the reconnect finds it running and leaves the
    // record as it is (daemon-connection writes daemon_reconnected only when
    // the status changed). The old check waited for that write, which happened
    // only when the turn ended inside the outage: a race CI won and a loaded
    // machine lost. What must hold is that nothing marked the session stopped.
    const afterReconnect = (await getSessionsForTask(taskId))
      .find((candidate) => candidate.claudeSessionId === sessionId)
    expect(afterReconnect?.process_status).toBe('running')
    // The rest of the turn is produced only now, so it can only arrive through
    // the journal the reconnect re-subscribed.
    fs.writeFileSync(gate, '')
    await waitFor(
      () => textFor(sessionId).includes('still working...'),
      10_000,
      'post-reconnect stream chunk',
    )
    await waitFor(
      () => eventsFor(sessionId, EventNames.SESSION_RESULT).length > resultsBefore,
      15_000,
      'post-reconnect result event',
    )
    expect(textFor(sessionId)).toContain('done: slow reply')
    expect(eventsFor(sessionId, EventNames.SESSION_STATUS_CHANGED)
      .slice(statusesBefore)
      .map((event) => event.data.process_status))
      .not.toContain('stopped')
  }, 35_000)

  it('keeps status authoritative while steering follow-ups into a slow tool turn', async () => {
    const runtimeId = findRuntimeId()
    const before = eventsFor(sessionId, EventNames.SESSION_RESULT).length
    const statusesBefore = eventsFor(sessionId, EventNames.SESSION_STATUS_CHANGED).length
    await sendMessageToSession(sessionId, 'status-slow-tool queue gate', { source: 'ui', taskId })
    await waitFor(
      () => eventsFor(sessionId, EventNames.SESSION_TOOL_USE)
        .some((event) => event.data.toolName === 'Status slow subprocess'),
      15_000,
      'slow tool start',
    )
    await waitForAsync(async () => {
      const record = (await getSessionsForTask(taskId))
        .find((candidate) => candidate.claudeSessionId === sessionId)
      return record?.process_status === 'running'
    }, 15_000, 'running session record')
    expect(eventsFor(sessionId, EventNames.SESSION_STATUS_CHANGED).at(-1)).toMatchObject({
      data: { process_status: 'running' },
      destinations: ['*'],
    })

    await sendMessageToSession(sessionId, 'rapid follow-up one', { source: 'ui', taskId })
    await sendMessageToSession(sessionId, 'rapid follow-up two', { source: 'ui', taskId })
    await waitForAsync(async () => (await getQueue(sessionId)).length === 0,
      5_000, 'steered queue drain')
    expect((await getSessionsForTask(taskId))
      .find((candidate) => candidate.claudeSessionId === sessionId)?.process_status)
      .toBe('running')

    await waitFor(
      () => eventsFor(sessionId, EventNames.SESSION_RESULT).length >= before + 1,
      20_000,
      'one steered terminal turn',
    )
    const records = journalRecords(runtimeId)
    const prompts = records.filter((record) =>
      record.kind === 'meta'
        && (record.event as { type?: string } | undefined)?.type === 'prompt-accepted')
    const steers = records.filter((record) =>
      record.kind === 'meta'
        && (record.event as { type?: string } | undefined)?.type === 'steer-accepted')
      .map((record) => (record.event as { text?: string }).text)
    expect((prompts.at(-1)?.event as { text?: string }).text).toBe('status-slow-tool queue gate')
    expect(steers.slice(-2)).toEqual(['rapid follow-up one', 'rapid follow-up two'])
    const statusEvents = eventsFor(sessionId, EventNames.SESSION_STATUS_CHANGED)
      .slice(statusesBefore)
    expect(statusEvents.map((event) => event.data.process_status)).toEqual([
      'running', 'idle',
    ])
    expect(statusEvents.every((event) => {
      const data = event.data as Record<string, unknown>
      const status = data.status as Record<string, unknown> | undefined
      const snapshotFields = [
        'sessionId', 'taskId', 'process_status', 'activity', 'mode',
        'planCompleted', 'archived', 'errorMessage', 'pendingPermissionTool',
        'provider', 'engine', 'statusRevision', 'statusUpdatedAt',
      ]
      return typeof data.statusRevision === 'number'
        && typeof data.statusUpdatedAt === 'string'
        && data.activity !== undefined
        && data.mode !== undefined
        && data.planCompleted !== undefined
        && data.archived !== undefined
        && data.errorMessage !== undefined
        && data.provider !== undefined
        && data.engine !== undefined
        && data.taskId !== undefined
        && status !== undefined
        && Object.keys(status).length === snapshotFields.length
        && snapshotFields.every((field) => status[field] === data[field])
    })).toBe(true)
    const revisions = statusEvents.map((event) =>
      Number((event.data as { statusRevision: number }).statusRevision))
    expect(revisions.slice(1).every((revision, index) =>
      revision === revisions[index] + 1)).toBe(true)
    expect(statusEvents.every((event) =>
      event.destinations.length === 1 && event.destinations[0] === '*')).toBe(true)
  }, 30_000)

  it('restores a pending permission through GET after the runner loses its ACP session', async () => {
    const permissionEventsBefore = eventsFor(
      sessionId,
      EventNames.SESSION_PERMISSION_REQUEST,
    ).length
    const resultsBefore = eventsFor(sessionId, EventNames.SESSION_RESULT).length
    await sendMessageToSession(sessionId, 'permission-test reload recovery', {
      source: 'ui',
      taskId,
    })
    const initialPermission = await waitFor(
      () => eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST)[permissionEventsBefore],
      15_000,
      'permission request before reload',
    )
    const requestId = initialPermission.data.requestId as string
    await waitForAsync(async () => {
      const record = (await getSessionsForTask(taskId))
        .find((candidate) => candidate.claudeSessionId === sessionId)
      return record?.pendingPermission?.requestId === requestId ? record : false
    }, 5_000, 'durable ACP permission')

    const state = sessionRunner as unknown as {
      acpSessions: Map<string, { detach(): void }>
    }
    for (const session of new Set(state.acpSessions.values())) session.detach()
    state.acpSessions.clear()

    const response = await fetch(apiUrl(`/api/sessions/${sessionId}`))
    expect(response.status).toBe(200)
    const body = await response.json() as {
      pendingPermissions: Array<{
        requestId: string
        toolName?: string
        input?: Record<string, unknown>
      }>
    }
    expect(body.pendingPermissions).toEqual([expect.objectContaining({
      requestId,
      toolName: 'Write file /tmp/mock.txt',
    })])

    await waitFor(
      () => eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST).length
        === permissionEventsBefore + 2,
      15_000,
      'restored permission event',
    )
    const secondResponse = await fetch(apiUrl(`/api/sessions/${sessionId}`))
    expect(secondResponse.status).toBe(200)
    expect(eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST))
      .toHaveLength(permissionEventsBefore + 2)

    const permissionResponse = await fetch(apiUrl(`/api/sessions/${sessionId}/permission`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, allow: true }),
    })
    expect(permissionResponse.status).toBe(200)
    await waitFor(
      () => eventsFor(sessionId, EventNames.SESSION_RESULT).length > resultsBefore,
      15_000,
      'permission turn result after reload',
    )
    await waitForAsync(async () => {
      const record = (await getSessionsForTask(taskId))
        .find((candidate) => candidate.claudeSessionId === sessionId)
      return record?.pendingPermission === undefined
    }, 5_000, 'durable ACP permission clear')
  }, 30_000)

  it('permission approve round-trips through the HTTP permission route', async () => {
    const before = eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST).length
    await sendMessageToSession(sessionId, 'permission-test', { source: 'ui', taskId })
    const permEvent = await waitFor(() => eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST)[before],
      15_000, 'permission request event')
    const requestId = (permEvent.data as { requestId?: string }).requestId!
    expect(requestId).toBeTruthy()
    const options = (permEvent.data as { acpOptions?: Array<{ optionId: string }> }).acpOptions ?? []
    expect(options.map((o) => o.optionId)).toContain('allow-once')

    const res = await fetch(apiUrl(`/api/sessions/${sessionId}/permission`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, allow: true }),
    })
    expect(res.status).toBe(200)

    await waitFor(() => eventsFor(sessionId, EventNames.SESSION_PERMISSION_RESOLVED)
      .some((e) => (e.data as { requestId?: string }).requestId === requestId), 15_000, 'permission resolved')
    await waitFor(() => textFor(sessionId).includes('permission granted: allow-once'), 15_000, 'granted text')
  }, 30_000)

  it('permission deny picks the reject option', async () => {
    const before = eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST).length
    await sendMessageToSession(sessionId, 'permission-test again', { source: 'ui', taskId })
    const permEvent = await waitFor(() => eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST)[before],
      15_000, 'second permission request')
    const requestId = (permEvent.data as { requestId?: string }).requestId!

    const res = await fetch(apiUrl(`/api/sessions/${sessionId}/permission`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, allow: false }),
    })
    expect(res.status).toBe(200)
    await waitFor(() => textFor(sessionId).includes('permission granted: reject-once'), 15_000, 'reject option text')
  }, 30_000)

  it('interrupt kills the tool descendant before accepting the queued replacement', async () => {
    const runtimeId = findRuntimeId()
    const childPidFile = path.join(daemonDir, 'ignored-cancel-child.pid')
    await fsp.rm(childPidFile, { force: true })
    await sendMessageToSession(sessionId, 'ignored-cancel-child', { source: 'ui', taskId })
    await waitFor(() => fs.existsSync(childPidFile), 15_000, 'mock tool child pid')
    const childPid = Number(fs.readFileSync(childPidFile, 'utf-8'))
    expect(childPid).toBeGreaterThan(0)

    await sendMessageToSession(sessionId, 'after interrupt', { source: 'ui', taskId, interrupt: true })
    await waitFor(() => textFor(sessionId).includes('you said: after interrupt'), 20_000, 'replacement turn reply')

    expect(() => process.kill(childPid, 0)).toThrow()
    const records = journalRecords(runtimeId)
    const interruptedAt = records.findIndex((record) =>
      record.kind === 'meta'
        && (record.event as { type?: string } | undefined)?.type === 'turn-interrupted')
    const replacementAt = records.findIndex((record) =>
      record.kind === 'meta'
        && (record.event as { type?: string; text?: string } | undefined)?.type === 'prompt-accepted'
        && (record.event as { text?: string }).text === 'after interrupt')
    expect(interruptedAt).toBeGreaterThanOrEqual(0)
    expect(replacementAt).toBeGreaterThan(interruptedAt)
  }, 30_000)

  it('holds a concurrent send until an active ACP turn has restarted', async () => {
    const session = sessionRunner.findAcpSession(sessionId)!
    const priorTools = eventsFor(sessionId, EventNames.SESSION_TOOL_USE).length
    await sendMessageToSession(sessionId, 'status-slow-tool-long', { source: 'ui', taskId })
    await waitFor(() => eventsFor(sessionId, EventNames.SESSION_TOOL_USE).length > priorTools, 15_000, 'active tool')
    let release!: () => void
    let entered!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { entered = resolve })
    const establish = session.establish.bind(session)
    const spy = vi.spyOn(session, 'establish').mockImplementation(async () => {
      entered()
      await hold
      return establish()
    })
    const response = fetch(apiUrl(`/api/sessions/${sessionId}/restart`), { method: 'POST' })
    try {
      await started
      await sendMessageToSession(sessionId, 'queued during ACP restart', { source: 'ui', taskId })
      expect(textFor(sessionId)).not.toContain('you said: queued during ACP restart')
    } finally {
      release()
      spy.mockRestore()
    }
    expect((await response).status).toBe(200)
    await waitFor(() => textFor(sessionId).includes('you said: queued during ACP restart'), 20_000, 'queued restart reply')
    const records = journalRecords(session.runtimeId)
    const accepted = records.findIndex((row) => row.kind === 'meta' && (row.event as { text?: string }).text === 'queued during ACP restart')
    const loaded = records.findLastIndex((row) => row.kind === 'meta' && row.event.type === 'session-loaded')
    expect(loaded).toBeGreaterThanOrEqual(0)
    expect(accepted).toBeGreaterThan(loaded)
    expect(sessionRunner.findSessionByClaudeId(sessionId)).toBeUndefined()
    expect(promptFacts(session.runtimeId).filter((fact) => fact.event.text === 'queued during ACP restart')).toHaveLength(1)
  }, 40_000)

  it('recovers a concurrent send when ACP restart fails after aborting the old turn', async () => {
    const session = sessionRunner.findAcpSession(sessionId)!
    const priorTools = eventsFor(sessionId, EventNames.SESSION_TOOL_USE).length
    const priorBatches = eventsFor(sessionId, EventNames.SESSION_BATCH_COMPLETED).length
    await sendMessageToSession(sessionId, 'status-slow-tool-long', { source: 'ui', taskId })
    await waitFor(() => eventsFor(sessionId, EventNames.SESSION_TOOL_USE).length > priorTools, 15_000, 'active tool before failed restart')
    let release!: () => void
    let entered!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { entered = resolve })
    const spy = vi.spyOn(session, 'establish').mockImplementationOnce(async () => {
      entered()
      await hold
      throw new Error('Injected ACP restart failure')
    })
    const response = fetch(apiUrl(`/api/sessions/${sessionId}/restart`), { method: 'POST' })
    try {
      try {
        await started
        await waitFor(() => eventsFor(sessionId, EventNames.SESSION_BATCH_COMPLETED).length > priorBatches, 5_000, 'interrupted batch settled')
        await sendMessageToSession(sessionId, 'queued during failed ACP restart', { source: 'ui', taskId })
        expect(textFor(sessionId)).not.toContain('you said: queued during failed ACP restart')
      } finally {
        release()
      }
      expect((await response).status).toBe(500)
      await waitFor(() => textFor(sessionId).includes('you said: queued during failed ACP restart'), 20_000, 'normal recovery after failed restart')
      await untilSessionSettled(sessionId, { timeout: 10_000, statuses: ['idle'], what: 'recovered session idle' })
      expect(promptFacts(session.runtimeId).filter((fact) => fact.event.text === 'queued during failed ACP restart')).toHaveLength(1)
      expect(sessionRunner.findSessionByClaudeId(sessionId)).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  }, 40_000)

  it('settles the old batch when restart fails before abort and lets the live turn finish', async () => {
    const session = sessionRunner.findAcpSession(sessionId)!
    const textBefore = textFor(sessionId).length
    const priorBatches = eventsFor(sessionId, EventNames.SESSION_BATCH_COMPLETED).length
    await sendMessageToSession(sessionId, 'steer-window', { source: 'ui', taskId })
    await waitFor(() => textFor(sessionId).slice(textBefore).includes('steer window open'), 15_000, 'live turn before restart rejection')
    const spy = vi.spyOn(session, 'restart').mockRejectedValueOnce(new Error('Injected restart connection failure'))
    try {
      const response = await fetch(apiUrl(`/api/sessions/${sessionId}/restart`), { method: 'POST' })
      expect(response.status).toBe(500)
      expect(eventsFor(sessionId, EventNames.SESSION_BATCH_COMPLETED).length).toBeGreaterThan(priorBatches)
      await sendMessageToSession(sessionId, 'after rejected restart', { source: 'ui', taskId })
      await waitFor(() => textFor(sessionId).includes('steered:after rejected restart'), 20_000, 'delivery into the surviving live turn')
      await untilSessionSettled(sessionId, { timeout: 10_000, statuses: ['idle'], what: 'live turn and recovery idle' })
      expect(journalRecords(session.runtimeId).filter((row) => row.kind === 'meta' && (row.event as { type?: string; text?: string }).type === 'steer-accepted' && (row.event as { text?: string }).text === 'after rejected restart')).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  }, 40_000)

  it('re-attaches from the record after the runner loses its in-memory session (server-restart equivalent)', async () => {
    // Simulate a web-server restart: the runner's in-memory ACP map is empty,
    // but the record (engine + acpRuntimeId + providerSessionId) survives.
    const recordBefore = await untilSessionSettled(sessionId, { timeout: 15_000, statuses: ['idle'], what: 'interrupt replacement committed idle' })
    const statusCountBefore = eventsFor(sessionId, EventNames.SESSION_STATUS_CHANGED).length
    const journalPath = path.join(streamsDir, findRuntimeId() + '.acp.jsonl')
    const loadedBefore = fs.readFileSync(journalPath, 'utf-8').match(/"session-loaded"/g)?.length ?? 0
    const state = sessionRunner as unknown as {
      acpSessions: Map<string, { detach(): void }>
    }
    for (const session of new Set(state.acpSessions.values())) session.detach()
    state.acpSessions.clear()

    await sendMessageToSession(sessionId, 'post-restart message', { source: 'ui', taskId })
    await waitFor(() => textFor(sessionId).includes('you said: post-restart message'), 20_000, 'post-restart reply')
    const recordAfter = await untilSessionSettled(sessionId, {
      timeout: 20_000, statuses: ['idle'], also: (record) => record.statusRevision === recordBefore.statusRevision! + 2, what: 'post-restart committed idle revision',
    })
    const statusEvents = eventsFor(sessionId, EventNames.SESSION_STATUS_CHANGED)
      .slice(statusCountBefore)
    expect(statusEvents.map((event) => event.data.process_status)).toEqual([
      'running',
      'idle',
    ])
    expect(statusEvents.map((event) => event.data.statusRevision)).toEqual([
      recordBefore.statusRevision! + 1,
      recordBefore.statusRevision! + 2,
    ])
    expect(recordAfter.statusRevision).toBe(statusEvents[1].data.statusRevision)
    expect(recordAfter.statusUpdatedAt).toBe(statusEvents[1].data.statusUpdatedAt)
    // Worker was still alive → attach (alive:true), not a cold session/load.
    const loadedAfter = fs.readFileSync(journalPath, 'utf-8').match(/"session-loaded"/g)?.length ?? 0
    expect(loadedAfter).toBe(loadedBefore)
  }, 30_000)

  it('worker kill → next message lazy-resumes via session/load', async () => {
    // Kill the worker out from under the daemon (idle-reap / crash stand-in).
    const pids = JSON.parse(fs.readFileSync(path.join(daemonDir, 'acp-workers.json'), 'utf-8')) as Record<string, number | { pid: number }>
    const runtimeId = findRuntimeId()
    expect(pids[runtimeId]).toBeTruthy()
    process.kill(workerPid(pids[runtimeId]), 'SIGKILL')
    await new Promise((r) => setTimeout(r, 500)) // daemon reaps the exit

    await sendMessageToSession(sessionId, 'after worker death', { source: 'ui', taskId })
    await waitFor(() => textFor(sessionId).includes('you said: after worker death'), 20_000, 'post-resume reply')

    // This time it WAS a cold resume: session/load journaled, but provider-load
    // history remains diagnostic and is not emitted as current live output.
    const journal = fs.readFileSync(path.join(streamsDir, runtimeId + '.acp.jsonl'), 'utf-8')
    expect(journal).toContain('"session-loaded"')
    expect(textFor(sessionId)).not.toContain('replayed: earlier reply')
  }, 30_000)

  it('load failure preserves history, migrates identity once, and leaves no phantom queue', async () => {
    const previousSessionId = sessionId
    // The turn before is over in the record too, not only in its words: its end is a revision of its own.
    const beforeRecord = await waitForAsync(async () => (await getSessionsForTask(taskId))
      .find((record) => record.claudeSessionId === previousSessionId && record.process_status === 'idle' && record.status_reason === 'turn_completed'), 20_000, 'the turn before settled')
    const runtimeId = beforeRecord.acpRuntimeId!
    const errorsBefore = eventsFor(previousSessionId, EventNames.SESSION_ERROR).length
    const failOnceFile = path.join(daemonDir, 'fail-next-load')
    fs.writeFileSync(failOnceFile, 'fail next session/load')
    const drains = vi.spyOn(sessionRunner as unknown as { drainAcpUnderNewId(s: unknown, previousId: string, late: boolean): void }, 'drainAcpUnderNewId')

    const pids = JSON.parse(
      fs.readFileSync(path.join(daemonDir, 'acp-workers.json'), 'utf-8'),
    ) as Record<string, number | { pid: number }>
    expect(pids[runtimeId]).toBeTruthy()
    process.kill(workerPid(pids[runtimeId]), 'SIGKILL')
    await new Promise((resolve) => setTimeout(resolve, 500))

    await sendMessageToSession(previousSessionId, 'after load fallback', {
      source: 'ui',
      taskId,
    })

    const replacement = await waitForAsync(async () => {
      const records = await getSessionsForTask(taskId)
      return records.find((record) =>
        record.engine === 'codex'
          && record.claudeSessionId !== previousSessionId
          && record.acpRuntimeId === runtimeId)
    }, 20_000, 'fallback replacement session record')
    const newSessionId = replacement.claudeSessionId

    await waitFor(
      () => eventsFor(newSessionId, EventNames.SESSION_RESULT).length > 0,
      20_000,
      'fallback turn result',
    )
    const history = await waitForAsync(async () => {
      const response = await fetch(apiUrl(`/api/sessions/${newSessionId}/history`))
      if (response.status !== 200) return false
      const body = await response.json() as {
        messages: Array<{ role: string; text: string }>
      }
      return body.messages.some((message) => message.text.includes('after load fallback'))
        ? body.messages
        : false
    }, 20_000, 'fallback history')
    const historyText = history.map((message) => `${message.role}:${message.text}`).join('\n')
    expect(historyText).toContain('user:hello codex e2e')
    expect(historyText).toContain('assistant:hello from mock-acp (you said: hello codex e2e)')
    expect(historyText).toContain('user:after load fallback')
    expect(historyText).toContain('assistant:hello from mock-acp (you said: after load fallback)')

    // The transcript says it once, in the place where the thread changed.
    expect(history.filter((message) => message.role === 'system'
      && message.text.startsWith('Could not resume the earlier conversation'))).toHaveLength(1)
    expect(eventsFor(previousSessionId, EventNames.SESSION_ERROR)).toHaveLength(errorsBefore)

    await waitForAsync(async () => (await getQueue(previousSessionId)).length === 0
      && (await getQueue(newSessionId)).length === 0, 10_000, 'fallback delivery queue settled')
    // The old id's archived redirect is retired a moment after the replacement event
    // (ACP_REDIRECT_RETIRE_MS), so a read a page sent before that event is still answered.
    await waitForAsync(async () => !(await getSessionsForTask(taskId))
      .find((record) => record.claudeSessionId === previousSessionId), 15_000, 'old id retired')
    // What was queued as the id changed is drained then, and again for what came to the old id until it was retired.
    await vi.waitFor(() => expect(drains.mock.calls.map(([, id, late]) => [id, late])).toEqual([[previousSessionId, false], [previousSessionId, true]]))
    drains.mockRestore()
    const settled = (await getSessionsForTask(taskId))
      .find((record) => record.claudeSessionId === newSessionId)!
    expect(settled.messageCount).toBe(beforeRecord.messageCount + 1)
    expect(settled.process_status).toBe('idle')
    expect(settled.status_reason).toBe('turn_completed')
    const migrationStatus = eventsFor(newSessionId, EventNames.SESSION_STATUS_CHANGED)
      .find((event) => event.data.previousSessionId === previousSessionId)
    expect(migrationStatus).toMatchObject({
      data: {
        sessionId: newSessionId,
        previousSessionId,
        statusRevision: beforeRecord.statusRevision! + 2,
      },
      destinations: ['*'],
    })

    const task = await getTask(taskId)
    expect(task.session_id).toBe(newSessionId)
    expect(task.exec_session_id).toBe(newSessionId)
    expect(task.session_ids).toContain(newSessionId)
    expect(task.session_ids).not.toContain(previousSessionId)
    sessionId = newSessionId
  }, 40_000)

  it('restarts across a provider identity boundary when the old thread cannot load', async () => {
    const previousSessionId = sessionId
    const session = sessionRunner.findAcpSession(previousSessionId)!
    const promptsBefore = promptFacts(session.runtimeId).length
    fs.writeFileSync(path.join(daemonDir, 'fail-next-load'), 'reject restart load')
    let release!: () => void
    let entered!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { entered = resolve })
    const establish = session.establish.bind(session)
    const spy = vi.spyOn(session, 'establish').mockImplementationOnce(async () => {
      entered()
      await hold
      return establish()
    })
    const response = fetch(apiUrl(`/api/sessions/${previousSessionId}/restart`), { method: 'POST' })
    try {
      await started
      await sendMessageToSession(previousSessionId, 'after restart identity change', { source: 'ui', taskId })
      expect(promptFacts(session.runtimeId)).toHaveLength(promptsBefore)
    } finally {
      release()
      spy.mockRestore()
    }
    expect((await response).status).toBe(200)
    // The old id's own row still answers reads for a moment: the session is the other one.
    const replacement = (await getSessionsForTask(taskId))
      .find((record) => record.acpRuntimeId === session.runtimeId && record.claudeSessionId !== previousSessionId)!
    expect(replacement).toBeDefined()
    sessionId = replacement.claudeSessionId
    expect((await getTask(taskId)).session_id).toBe(sessionId)
    await waitFor(() => textFor(sessionId).includes('you said: after restart identity change'), 20_000, 'queued message follows restart identity change')
    await waitForAsync(async () => (await getQueue(previousSessionId)).length === 0 && (await getQueue(sessionId)).length === 0, 10_000, 'identity queues drained')
    expect(promptFacts(session.runtimeId).filter((fact) => fact.event.text.includes('after restart identity change'))).toHaveLength(1)
    expect(sessionRunner.findSessionByClaudeId(sessionId)).toBeUndefined()
  }, 40_000)

  it('rejects Codex fork before task creation or native session start', async () => {
    const taskIdsBefore = new Set((await listTasks()).map((task) => task.id))
    const nativeStartsBefore = captured.filter((event) =>
      event.name === EventNames.SESSION_START
        && (event.data as { forkedFromSessionId?: string }).forkedFromSessionId === sessionId).length

    const response = await fetch(apiUrl(`/api/sessions/${sessionId}/fork`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        create_child_task: true,
        message: 'unsupported Codex fork probe',
      }),
    })

    expect([409, 501]).toContain(response.status)
    expect(await response.json()).toEqual(expect.objectContaining({
      code: 'ACP_FORK_UNSUPPORTED',
    }))
    expect(new Set((await listTasks()).map((task) => task.id))).toEqual(taskIdsBefore)
    expect(captured.filter((event) =>
      event.name === EventNames.SESSION_START
        && (event.data as { forkedFromSessionId?: string }).forkedFromSessionId === sessionId))
      .toHaveLength(nativeStartsBefore)
  })

  // Declared LAST in this suite on purpose: it creates a SECOND codex session,
  // and findRuntimeId() (used by the re-attach + worker-kill tests above)
  // asserts a single journal in streamsDir.
  it('launches with a draft-picked model: quick-start model rides acpConfig and applies at spawn', async () => {
    // The draft picker's selection travels the normal quick-start `model`
    // param; for ACP engines it must land as acpConfig and be APPLIED to the
    // adapter right after establish (replayPersistedConfig), not just saved.
    const resp = await fetch(apiUrl('/api/sessions/quick-start'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd: os.tmpdir(), message: 'hello with a picked model', engine: 'codex', model: 'mock-gpt-fast' }),
    })
    expect(resp.status).toBe(200)
    const { taskId: pickedTaskId } = await resp.json() as { taskId: string }
    const pickedSessionId = await sessionIdForTask(pickedTaskId, 'codex')
    await waitFor(() => eventsFor(pickedSessionId, EventNames.SESSION_RESULT).length > 0, 15_000, 'picked-model first turn')

    // Record carries the choice (pill truth) + the durable replay copy.
    const records = await getSessionsForTask(pickedTaskId)
    const rec = records.find((r) => r.claudeSessionId === pickedSessionId)!
    expect(rec.acpModel).toBe('mock-gpt-fast')
    expect(rec.acpConfig).toEqual(expect.objectContaining({ model: 'mock-gpt-fast' }))

    // The ADAPTER actually runs it — the live catalog's currentModelId is the
    // provider's own answer, not a walnut-side echo.
    const catalog = await fetch(apiUrl(`/api/sessions/${pickedSessionId}/model-catalog`))
    expect(catalog.status).toBe(200)
    expect((await catalog.json() as { currentModelId?: string }).currentModelId).toBe('mock-gpt-fast')
  }, 30_000)

  // 2026-10-30: a loaded OpenCode thread kept the model it was made with, so a
  // lane ran on the old model after the user changed their default.
  it('a cold load follows the engine default model unless someone picked one', async () => {
    const resp = await fetch(apiUrl('/api/sessions/quick-start'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd: os.tmpdir(), message: 'hello on the default model', engine: 'codex' }),
    })
    expect(resp.status).toBe(200)
    const { taskId: defTaskId } = await resp.json() as { taskId: string }
    const defSessionId = await sessionIdForTask(defTaskId, 'codex')
    await waitFor(() => eventsFor(defSessionId, EventNames.SESSION_RESULT).length > 0, 15_000, 'default-model first turn')
    const before = (await getSessionsForTask(defTaskId)).find((r) => r.claudeSessionId === defSessionId)!
    expect(before.acpModel).toBe('mock-gpt-best')
    expect(before.acpConfig?.model).toBeUndefined()

    // The user's default moved (what a NEW session would now get).
    _seedEngineModelCatalogCache('codex', os.tmpdir(), { result: {
      engine: 'codex', currentModelId: 'mock-gpt-fast', fetchedAt: Date.now(), source: 'probe',
      models: [{ modelId: 'mock-gpt-best', name: 'Mock GPT Best' }, { modelId: 'mock-gpt-fast', name: 'Mock GPT Fast' }],
    } })
    onTestFinished(() => resetEngineModelCatalogCache())
    const pids = JSON.parse(fs.readFileSync(path.join(daemonDir, 'acp-workers.json'), 'utf-8')) as Record<string, number | { pid: number }>
    const entry = pids[before.acpRuntimeId!]
    process.kill(typeof entry === 'number' ? entry : entry.pid, 'SIGKILL')
    await new Promise((r) => setTimeout(r, 500))

    await sendMessageToSession(defSessionId, 'after the default moved', { source: 'ui', taskId: defTaskId })
    await waitFor(() => textFor(defSessionId).includes('you said: after the default moved'), 20_000, 'post-resume reply')
    const after = (await getSessionsForTask(defTaskId)).find((r) => r.claudeSessionId === defSessionId)!
    expect(after.acpModel).toBe('mock-gpt-fast')
    expect(after.acpConfig?.model).toBeUndefined()
    const catalog = await fetch(apiUrl(`/api/sessions/${defSessionId}/model-catalog`))
    expect((await catalog.json() as { currentModelId?: string }).currentModelId).toBe('mock-gpt-fast')

    // A session someone picked a model for keeps it across a cold load.
    const picked = await fetch(apiUrl('/api/sessions/quick-start'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd: os.tmpdir(), message: 'hello on a picked model', engine: 'codex', model: 'mock-gpt-best' }),
    })
    expect(picked.status).toBe(200)
    const { taskId: pickTaskId } = await picked.json() as { taskId: string }
    const pickSessionId = await sessionIdForTask(pickTaskId, 'codex')
    await waitFor(() => eventsFor(pickSessionId, EventNames.SESSION_RESULT).length > 0, 15_000, 'picked-model first turn')
    const pickBefore = (await getSessionsForTask(pickTaskId)).find((r) => r.claudeSessionId === pickSessionId)!
    expect(pickBefore.acpConfig?.model).toBe('mock-gpt-best')
    const pids2 = JSON.parse(fs.readFileSync(path.join(daemonDir, 'acp-workers.json'), 'utf-8')) as Record<string, number | { pid: number }>
    const entry2 = pids2[pickBefore.acpRuntimeId!]
    process.kill(typeof entry2 === 'number' ? entry2 : entry2.pid, 'SIGKILL')
    await new Promise((r) => setTimeout(r, 500))
    await sendMessageToSession(pickSessionId, 'after the kill', { source: 'ui', taskId: pickTaskId })
    await waitFor(() => textFor(pickSessionId).includes('you said: after the kill'), 20_000, 'picked post-resume reply')
    const pickAfter = (await getSessionsForTask(pickTaskId)).find((r) => r.claudeSessionId === pickSessionId)!
    expect(pickAfter.acpModel).toBe('mock-gpt-best')
  }, 75_000)

  it('launches with an EFFORT-qualified pick: base model applies, unknown effort is dropped without failing the launch', async () => {
    // Codex dialect: "base[effort]" splits into acpConfig
    // {model, reasoning_effort}. The mock adapter advertises the model option
    // but NO reasoning_effort option — replayPersistedConfig must apply the
    // base and skip the effort (log-and-continue), never fail the spawn.
    const resp = await fetch(apiUrl('/api/sessions/quick-start'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd: os.tmpdir(), message: 'hello with an effort-qualified model', engine: 'codex', model: 'mock-gpt-fast[high]' }),
    })
    expect(resp.status).toBe(200)
    const { taskId: effortTaskId } = await resp.json() as { taskId: string }
    const effortSessionId = await sessionIdForTask(effortTaskId, 'codex')
    await waitFor(() => eventsFor(effortSessionId, EventNames.SESSION_RESULT).length > 0, 15_000, 'effort-qualified first turn')

    // The record keeps the FULL qualified pick (pill truth), and the replay
    // copy carries both halves — the base under 'model', the qualifier under
    // 'reasoning_effort' for adapters that do advertise it.
    const records = await getSessionsForTask(effortTaskId)
    const rec = records.find((r) => r.claudeSessionId === effortSessionId)!
    expect(rec.acpModel).toBe('mock-gpt-fast[high]')
    expect(rec.acpConfig).toEqual(expect.objectContaining({ model: 'mock-gpt-fast', reasoning_effort: 'high' }))

    // Adapter truth: the base model applied; the missing effort option did
    // not poison the switch.
    const catalog = await fetch(apiUrl(`/api/sessions/${effortSessionId}/model-catalog`))
    expect(catalog.status).toBe(200)
    expect((await catalog.json() as { currentModelId?: string }).currentModelId).toBe('mock-gpt-fast')
  }, 30_000)


  it('a response cut off stays in the history, with the retry below it, through the real worker and history route', async () => {
    const started = await quickStart('stream-retry-check', 'codex')
    const sid = await sessionIdForTask(started.taskId, 'codex')
    await waitFor(() => eventsFor(sid, EventNames.SESSION_RESULT).length > 0, 15_000, 'retry turn result')
    const response = await fetch(apiUrl(`/api/sessions/${sid}/history`))
    expect(response.status).toBe(200)
    const history = await response.json() as { messages: Array<{ role: string; text: string; msgId?: string; systemDetail?: string }> }
    const retry = history.messages.filter(row => row.role === 'system' && row.text === 'Response interrupted. Codex is retrying.')
    expect(retry).toHaveLength(1)
    expect(retry[0].systemDetail).toBeUndefined()
    expect(history.messages.filter(row => row.role === 'assistant' && row.text)).toEqual([
      expect.objectContaining({ text: 'Partial reply before transport stopped.' }),
      expect.objectContaining({ text: 'Final reply after recovery.', afterStop: true, wholeAgain: true }),
    ])
    const notices = eventsFor(sid, EventNames.SESSION_SYSTEM_EVENT)
      .filter(event => event.data.message === 'Response interrupted. Codex is retrying.')
    expect(notices).toHaveLength(1)
    expect(notices[0].data.uuid).toBe(retry[0].msgId)
    expect(eventsFor(sid, EventNames.SESSION_REPLY_HELD).map(event => event.data.msgId)).toEqual([
      history.messages.find(row => row.text === 'Partial reply before transport stopped.')!.msgId,
    ])
    expect(eventsFor(sid, EventNames.SESSION_RESULT).at(-1)!.data.result).toBe('Final reply after recovery.')
  }, 30_000)

  function findRuntimeId(): string {
    const files = fs.readdirSync(streamsDir).filter((f) => f.endsWith('.acp.jsonl'))
    expect(files.length).toBe(1)
    return files[0].replace('.acp.jsonl', '')
  }
})

// ── Per-engine conformance slice ──
// The deep suite above stays codex-only; this is the SAME core scenario run once
// per ACP engine, so a new engine descriptor cannot ship without server-level
// coverage: the engine stamp on the record, the reply text, the permission
// approve path, and the provider-advertised model catalog route.
//
// Declared AFTER the codex suite on purpose: it creates one journal per engine,
// and that suite's findRuntimeId() asserts a single journal file in streamsDir.
describe.runIf(HAVE_BIN)('ACP engine conformance through the real server', () => {
  it('covers every ACP engine in the registry', () => {
    expect(acpEngineIds()).toEqual(['codex', 'antigravity', 'gemini', 'opencode', 'goose', 'pi', 'dsh', 'custom'])
  })

  describe.each(acpEngineIds())('engine=%s', (engine) => {
    let taskId: string
    let sessionId: string

    beforeAll(async () => {
      // Every engine but Codex runs without asking unless a mode is chosen: this suite answers a request.
      const resp = await quickStart(`hello ${engine} conformance`, engine, 'default')
      taskId = resp.taskId
      sessionId = await sessionIdForTask(taskId, engine)
      await waitFor(() => eventsFor(sessionId, EventNames.SESSION_RESULT).length > 0,
        20_000, `${engine} first turn result`)
    }, 40_000)

    it('stamps the engine on the record and streams the reply', async () => {
      expect(sessionId).toMatch(/^mock-session-/)
      const record = (await getSessionsForTask(taskId))
        .find((candidate) => candidate.claudeSessionId === sessionId)!
      expect(record.engine).toBe(engine)
      expect(record.acpRuntimeId).toMatch(/^acp-/)
      expect(record.host ?? '__local__').toBe('__local__')
      expect(record.process_status).toBe('idle')
      expect(textFor(sessionId)).toContain(`you said: hello ${engine} conformance`)
    })

    it('restarts the ACP worker without creating a native session or an extra turn', async () => {
      const session = sessionRunner.findAcpSession(sessionId)!
      const journalPath = path.join(streamsDir, `${session.runtimeId}.acp.jsonl`)
      const readJournal = () => fs.readFileSync(journalPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      const promptsBefore = readJournal().filter((row) => row.event?.type === 'prompt-accepted').length
      const responses = await Promise.all([1, 2].map(() => fetch(apiUrl(`/api/sessions/${sessionId}/restart`), { method: 'POST' })))
      for (const response of responses) expect(response.status).toBe(200)
      expect(sessionRunner.findSessionByClaudeId(sessionId)).toBeUndefined()
      expect(sessionRunner.findAcpSession(sessionId)?.active).toBe(true)
      const records = readJournal()
      expect(records.some((row) => row.event?.type === 'session-loaded')).toBe(true)
      expect(records.filter((row) => row.event?.type === 'prompt-accepted')).toHaveLength(promptsBefore)
      await sendMessageToSession(sessionId, `after restart ${engine}`, { source: 'ui', taskId })
      await waitFor(() => textFor(sessionId).includes(`you said: after restart ${engine}`), 20_000, 'post-restart reply')
      await untilSessionSettled(sessionId, { timeout: 10_000, statuses: ['idle'], what: 'post-restart idle' })
      expect(eventsFor(sessionId, EventNames.SESSION_ERROR)).toHaveLength(0)
    }, 40_000)

    it('serves the provider-advertised model catalog', async () => {
      const response = await fetch(apiUrl(`/api/sessions/${sessionId}/model-catalog`))
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        source: 'acp',
        currentModelId: 'mock-gpt-best',
        models: expect.arrayContaining([
          expect.objectContaining({ modelId: 'mock-gpt-best', name: 'Mock GPT Best' }),
        ]),
      })
    })

    it('approves a permission request through the HTTP route', async () => {
      const before = eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST).length
      await sendMessageToSession(sessionId, 'permission-test', { source: 'ui', taskId })
      const permissionEvent = await waitFor(
        () => eventsFor(sessionId, EventNames.SESSION_PERMISSION_REQUEST)[before],
        20_000, `${engine} permission request`)
      const requestId = (permissionEvent.data as { requestId?: string }).requestId!
      expect(requestId).toBeTruthy()

      const response = await fetch(apiUrl(`/api/sessions/${sessionId}/permission`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, allow: true }),
      })
      expect(response.status).toBe(200)
      await waitFor(() => eventsFor(sessionId, EventNames.SESSION_PERMISSION_RESOLVED)
        .some((event) => (event.data as { requestId?: string }).requestId === requestId),
      20_000, `${engine} permission resolved`)
      await waitFor(() => textFor(sessionId).includes('permission granted: allow-once'),
        20_000, `${engine} granted text`)
    }, 40_000)
  })
})

// The 'custom' engine takes its adapter argv from walnut config
// (engines.custom.adapter_cmd) instead of a PATH binary, so an unconfigured
// start must fail NAMING that key — not half-start and not time out.
describe.runIf(HAVE_BIN)('custom engine with no adapter_cmd configured', () => {
  it('fails the start with an error naming engines.custom.adapter_cmd', async () => {
    const { task } = await addTask({
      title: 'custom adapter probe',
      project: '',
      source: 'local',
      cwd: os.tmpdir(),
    })
    // Test artifacts are what normally suppress adapter resolution — drop them
    // so the real 'config' source runs. The cwd is deliberately nonexistent: the
    // adapter error must arrive BEFORE anything is spawned, so a routing
    // regression that sent this to the native lane fails on cwd instead of
    // spawning a real CLI on the machine.
    sessionRunner.setTestAcpArtifacts(undefined)
    try {
      await expect(sessionRunner.startSession({
        taskId: task.id,
        message: 'should never reach an adapter',
        cwd: path.join(os.tmpdir(), 'walnut-no-such-dir-for-custom-engine'),
        engine: 'custom',
      })).rejects.toThrow(/engines\.custom\.adapter_cmd/)
    } finally {
      sessionRunner.setTestAcpArtifacts(TEST_ARTIFACTS)
    }
  }, 40_000)
})
// acp-workers.json holds a bare pid (older daemons) or { pid, ... }.
const workerPid = (e: number | { pid: number }): number => (typeof e === 'number' ? e : e.pid)

