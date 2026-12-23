/**
 * ACP worker unit tests — real AcpWorker against the scripted mock ACP agent
 * (tests/providers/mock-acp-agent.mjs). Only the agent binary is mocked.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { AcpWorker, providerErrorDetail, classifyPromptRejection, type ProviderErrorReport } from '../../src/providers/acp-worker/worker.js'
import { readJournal } from '../../src/providers/acp-worker/journal.js'
import {
  WALNUT_MCP_SERVER,
  resolveWalnutMcpServers,
  walnutMcpToolSet,
  withCoreWalnutTools,
  snapshotAcpModels,
  snapshotAcpConfigOptions,
} from '../../src/providers/acp-worker/protocol.js'
import type { WorkerStateSnapshot, JournalRecord } from '../../src/providers/acp-worker/protocol.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MOCK_AGENT = path.join(__dirname, 'mock-acp-agent.mjs')

let tmpDir: string
let worker: AcpWorker | null
let reqId = 0

function journalPath(): string { return path.join(tmpDir, 'session.acp.jsonl') }

async function op(w: AcpWorker, opName: string, params?: Record<string, unknown>) {
  return w.handle({ id: ++reqId, op: opName as never, params })
}

async function initWorker(env?: Record<string, string>): Promise<AcpWorker> {
  const w = new AcpWorker(journalPath())
  const resp = await op(w, 'initialize', { adapterCommand: [process.execPath, MOCK_AGENT], cwd: tmpDir, env })
  expect(resp.ok).toBe(true)
  return w
}

/** Poll the journal until predicate matches (worker journals asynchronously). */
async function waitForJournal(
  predicate: (records: JournalRecord[]) => boolean,
  timeoutMs = 5000,
): Promise<JournalRecord[]> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { records } = readJournal(journalPath())
    const recs = records.map((r) => r.record)
    if (predicate(recs)) return recs
    if (Date.now() > deadline) throw new Error(`journal predicate not met; have: ${JSON.stringify(recs.map(r => r.kind === 'meta' ? r.event.type : 'acp'))}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

const metas = (recs: JournalRecord[]) =>
  recs.filter((r): r is Extract<JournalRecord, { kind: 'meta' }> => r.kind === 'meta').map((r) => r.event)
const turnEnded = (recs: JournalRecord[]) => metas(recs).some((e) => e.type === 'turn-ended')

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-worker-test-'))
  worker = null
})

afterEach(async () => {
  if (worker) { await op(worker, 'shutdown').catch(() => {}) }
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('ACP model snapshots', () => {
  it('preserves grouped opaque values when the models extension is empty', () => {
    const id = '["provider","model/high"]'
    const response = {
      models: { availableModels: [] },
      configOptions: [{
        id: 'model', category: 'model', type: 'select', currentValue: id,
        options: [{ group: 'provider', name: 'Provider', options: [
          { value: id, name: 'Model', description: 'Large context' },
          { value: 'fallback', description: null },
          null,
        ] }],
      }],
    }
    expect(snapshotAcpModels(response)).toEqual({ currentModelId: id, availableModels: [
      { modelId: id, name: 'Model', description: 'Large context', groupId: 'provider', groupName: 'Provider' },
      { modelId: 'fallback', name: 'fallback', groupId: 'provider', groupName: 'Provider' },
    ] })
    expect(snapshotAcpConfigOptions({ configOptions: [null, {}, { type: 'boolean' }] })).toEqual([])
    expect(snapshotAcpModels({ configOptions: [] })).toEqual({ availableModels: [] })
    expect(snapshotAcpModels({ _meta: { models: { currentModelId: 'legacy', availableModels: [{ modelId: 'legacy' }] } } }))
      .toEqual({ currentModelId: 'legacy', availableModels: [{ modelId: 'legacy', name: 'legacy' }] })
  })
})

it('keeps effort variants while deriving the current selection from config options', () => {
  const models = { currentModelId: 'model[low]', availableModels: [
    { modelId: 'model[low]', name: 'Model (low)' },
    { modelId: 'model[high]', name: 'Model (high)' },
  ] }
  const configOptions = [
    { id: 'model', category: 'model', type: 'select', currentValue: 'model', options: [{ value: 'model', name: 'Model' }] },
    { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
  ]
  expect(snapshotAcpModels({ models, configOptions })).toEqual({ ...models, currentModelId: 'model[high]' })
  expect(snapshotAcpModels({ models, configOptions: configOptions.slice(0, 1) })).toEqual(models)
})

describe('AcpWorker lifecycle', () => {
  it('initialize → newSession returns providerSessionId and models', async () => {
    worker = await initWorker()
    const resp = await op(worker, 'newSession', { cwd: tmpDir })
    expect(resp.ok).toBe(true)
    const result = resp.result as { sessionId: string; models: { availableModels: unknown[] } }
    expect(result.sessionId).toMatch(/^mock-session-/)
    expect(result.models.availableModels.length).toBeGreaterThan(0)
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.models).toEqual({
      currentModelId: 'mock-gpt-best',
      availableModels: [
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
    expect(state.configOptions.map((option) => ({
      id: option.id,
      currentValue: option.currentValue,
    }))).toEqual([
      { id: 'mode', currentValue: 'agent' },
      { id: 'collaboration_mode', currentValue: 'default' },
      { id: 'model', currentValue: 'mock-gpt-best' },
    ])

    const recs = await waitForJournal((r) => metas(r).some((e) => e.type === 'session-created'))
    const created = metas(recs).find((e) => e.type === 'session-created')
    expect(created && 'providerSessionId' in created && created.providerSessionId).toBe(result.sessionId)
  })

  it('prompt streams session/update frames raw into the journal and ends the turn', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const resp = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-1',
      walnutMessageId: 'qm-1',
      text: 'hi there',
    })
    expect(resp.ok).toBe(true)
    expect((resp.result as { accepted: boolean }).accepted).toBe(true)

    const recs = await waitForJournal(turnEnded)
    const acpFrames = recs.filter((r) => r.kind === 'acp')
    expect(acpFrames.length).toBeGreaterThanOrEqual(2)
    const events = metas(recs).map((e) => e.type)
    expect(events).toContain('prompt-intent')
    expect(events).toContain('prompt-dispatch-attempted')
    expect(events).toContain('prompt-dispatched')
    expect(events).toContain('prompt-accepted')
    expect(events).toContain('turn-started')
    expect(events).toContain('turn-ended')
    const intentIndex = metas(recs).findIndex((e) => e.type === 'prompt-intent')
    const attemptedIndex = metas(recs).findIndex((e) => e.type === 'prompt-dispatch-attempted')
    const dispatchedIndex = metas(recs).findIndex((e) => e.type === 'prompt-dispatched')
    const acceptedIndex = metas(recs).findIndex((e) => e.type === 'prompt-accepted')
    const startedIndex = metas(recs).findIndex((e) => e.type === 'turn-started')
    expect(intentIndex).toBeLessThan(attemptedIndex)
    expect(attemptedIndex).toBeLessThan(dispatchedIndex)
    expect(dispatchedIndex).toBeLessThan(acceptedIndex)
    expect(acceptedIndex).toBeGreaterThanOrEqual(0)
    expect(acceptedIndex).toBeLessThan(startedIndex)
    const accepted = metas(recs).find((e) => e.type === 'prompt-accepted')
    expect(accepted).toEqual({
      type: 'prompt-accepted',
      commandId: 'acp-prompt:qm-1',
      walnutMessageId: 'qm-1',
      text: 'hi there',
    })
    const ended = metas(recs).find((e) => e.type === 'turn-ended')
    expect(ended && 'stopReason' in ended && ended.stopReason).toBe('end_turn')
  })

  it('tags post-turn straggler chunks live so the reply is not dropped (opencode ordering)', async () => {
    // REPRODUCE of the eaten-reply incident: opencode resolves the prompt RPC
    // BEFORE flushing the turn's final agent_message_chunks. Those stragglers
    // used to be tagged source='control' (the between-prompts default) and the
    // projector dropped them — the visible answer vanished from history.
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const resp = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-straggler',
      walnutMessageId: 'qm-straggler',
      text: 'straggler-reply',
    })
    expect(resp.ok).toBe(true)

    const recs = await waitForJournal((rs) =>
      rs.some((r) => r.kind === 'acp'
        && JSON.stringify(r.frame).includes('PONG')))
    const endedIndex = recs.findIndex((r) => r.kind === 'meta' && r.event.type === 'turn-ended')
    const chunks = recs.filter((r) => r.kind === 'acp' && JSON.stringify(r.frame).includes('STRAGGLER'))
    expect(endedIndex).toBeGreaterThanOrEqual(0)
    expect(chunks.length).toBeGreaterThanOrEqual(1)
    for (const c of chunks) {
      // They arrive after turn-ended…
      expect(recs.indexOf(c)).toBeGreaterThan(endedIndex)
      // …and still belong to the user's turn.
      expect(c.kind === 'acp' && c.source).toBe('live')
    }
  })

  it("a control prompt's stragglers stay control — title text must not leak into chat", async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const resp = await op(worker, 'prompt', {
      commandId: 'acp-self-report:straggler',
      control: 'self-report',
      text: 'straggler-reply',
    })
    expect(resp.ok).toBe(true)

    const recs = await waitForJournal((rs) =>
      rs.some((r) => r.kind === 'acp' && JSON.stringify(r.frame).includes('PONG')))
    const chunks = recs.filter((r) => r.kind === 'acp' && JSON.stringify(r.frame).includes('STRAGGLER'))
    expect(chunks.length).toBeGreaterThanOrEqual(1)
    for (const c of chunks) {
      expect(c.kind === 'acp' && c.source).toBe('control')
    }
  })

  it('rejects a user prompt without its durable message ID before adapter dispatch', async () => {
    const promptLog = path.join(tmpDir, 'missing-message-id-prompts.jsonl')
    worker = await initWorker({ MOCK_ACP_PROMPT_LOG: promptLog })
    await op(worker, 'newSession', { cwd: tmpDir })

    const rejected = await op(worker, 'prompt', {
      commandId: 'acp-prompt:missing',
      text: 'must not reach the provider',
    })

    expect(rejected.ok).toBe(false)
    expect(rejected.error).toEqual({
      kind: 'protocol',
      message: 'ACP provider protocol operation failed',
    })
    const records = await waitForJournal((recs) =>
      metas(recs).some((event) =>
        event.type === 'error' && event.errorKind === 'protocol'))
    expect(metas(records)).toContainEqual({
      type: 'error',
      errorKind: 'protocol',
      message: 'ACP provider protocol operation failed',
    })
    expect(fs.existsSync(promptLog)).toBe(false)

    const accepted = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-after-rejection',
      walnutMessageId: 'qm-after-rejection',
      text: 'identified prompt',
    })
    expect(accepted.ok).toBe(true)
    await waitForJournal(turnEnded)
    expect(fs.readFileSync(promptLog, 'utf-8').trim().split('\n')).toHaveLength(1)
  })

  it('a prompt the provider rejects for a missing key journals auth_required, never the provider text', async () => {
    const secret = 'no API key for provider route "anthropic"; export SUPER_SECRET_TOKEN=abc123'
    worker = await initWorker({ MOCK_ACP_REJECT_PROMPT: secret })
    await op(worker, 'newSession', { cwd: tmpDir })
    const p = await op(worker, 'prompt', { commandId: 'acp-prompt:qm-rejected', walnutMessageId: 'qm-rejected', text: 'hello' })
    expect(p.ok).toBe(true) // accepted for dispatch; the rejection lands in the journal
    const recs = await waitForJournal((r) => metas(r).some((e) => e.type === 'turn-interrupted'))
    const err = metas(recs).find((e) => e.type === 'error') as { errorKind: string; message: string } | undefined
    expect(err?.errorKind).toBe('auth_required')
    expect(err?.message).toBe('ACP provider authentication is required')
    expect(fs.readFileSync(journalPath(), 'utf-8')).not.toContain('SUPER_SECRET_TOKEN')
    expect(fs.readFileSync(journalPath(), 'utf-8')).not.toContain('abc123')
  })

  it('the provider words of a rejected prompt reach the daemon log redacted, and only there', async () => {
    const reports: Array<{ op: string; kind: string; detail: string }> = []
    const w = new AcpWorker(journalPath(), () => {}, () => {}, () => {}, (r) => reports.push(r))
    worker = w
    const secret = 'This chat uses local-proxy, but your current provider is hosted-provider. api_key=sk-abcdefghijklmnopqrstuvwx'
    expect((await op(w, 'initialize', { adapterCommand: [process.execPath, MOCK_AGENT], cwd: tmpDir, env: { MOCK_ACP_REJECT_PROMPT: secret } })).ok).toBe(true)
    await op(w, 'newSession', { cwd: tmpDir })
    await op(w, 'prompt', { commandId: 'acp-prompt:qm-said', walnutMessageId: 'qm-said', text: 'hello' })
    await waitForJournal((r) => metas(r).some((e) => e.type === 'turn-interrupted'))
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ op: 'prompt', kind: 'protocol' })
    expect(reports[0].detail).toContain('This chat uses local-proxy, but your current provider is hosted-provider.')
    expect(reports[0].detail).not.toContain('sk-abcdefghijklmnopqrstuvwx')
    expect(fs.readFileSync(journalPath(), 'utf-8')).not.toContain('local-proxy')
  })

  it('providerErrorDetail reads the adapter error shapes and caps them', () => {
    // codex-acp: JSON-RPC -32603 "Internal error" with the provider words in data.details.
    expect(providerErrorDetail({ code: -32603, message: 'Internal error', data: { details: 'thread not found' } })).toBe('thread not found')
    expect(providerErrorDetail(new Error('Invalid params:\n  bad block'))).toBe('Invalid params: bad block')
    expect(providerErrorDetail({ code: -32603, message: 'Internal error', data: {} })).toBeUndefined()
    expect(providerErrorDetail(undefined)).toBeUndefined()
    expect(providerErrorDetail(new Error('x'.repeat(2000)))!.length).toBe(501)
  })

  it('a prompt the usage limit refused journals usage_limit with the reset read on the host', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const before = Date.now()
    await op(worker, 'prompt', { commandId: 'acp-prompt:qm-limit', walnutMessageId: 'qm-limit', text: 'usage-limit-hit' })
    const recs = await waitForJournal((r) => metas(r).some((e) => e.type === 'turn-interrupted'))
    const err = metas(recs).find((e) => e.type === 'error') as { errorKind: string; message: string; resetsAt?: number } | undefined
    expect(err?.errorKind).toBe('usage_limit')
    expect(err?.message).toBe('Usage limit reached')
    expect(err?.resetsAt).toBeGreaterThanOrEqual(before + (2 * 60 + 13) * 60_000)
    expect(err?.resetsAt).toBeLessThan(Date.now() + (2 * 60 + 14) * 60_000)
  })

  it('classifyPromptRejection: a usage limit by its code or its words', () => {
    expect(classifyPromptRejection({ code: -32603, message: 'Internal error', data: { message: 'x', codexErrorInfo: 'usageLimitExceeded' } })).toBe('usage_limit')
    expect(classifyPromptRejection({ code: -32603, message: 'Internal error', data: { message: "You've hit your usage limit. Try again later." } })).toBe('usage_limit')
    expect(classifyPromptRejection(new Error('429 Too Many Requests'))).toBe('protocol')
  })

  it('classifyPromptRejection: auth-shaped text → auth_required, anything else → protocol', () => {
    expect(classifyPromptRejection(new Error('turn failed: llm-deepseek: no API key for provider route "deepseek-official"'))).toBe('auth_required')
    expect(classifyPromptRejection(new Error('401 Unauthorized'))).toBe('auth_required')
    expect(classifyPromptRejection(new Error('Not logged in. Run gemini to authenticate.'))).toBe('auth_required')
    expect(classifyPromptRejection(new Error('Invalid params: unsupported content block'))).toBe('protocol')
    expect(classifyPromptRejection('Method not found')).toBe('protocol')
    expect(classifyPromptRejection(undefined)).toBe('protocol')
    expect(classifyPromptRejection({ code: -32000, message: 'Sign in' })).toBe('auth_required')
    expect(classifyPromptRejection(new Error('API key service timed out'))).toBe('protocol')
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(classifyPromptRejection(cyclic)).toBe('protocol')
  })

  it('prompt while turn active → turn_active error', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'cmd-1', walnutMessageId: 'qm-1', text: 'slow' })
    const second = await op(worker, 'prompt', { commandId: 'cmd-2', walnutMessageId: 'qm-2', text: 'hi' })
    expect(second.ok).toBe(false)
    expect(second.error?.kind).toBe('turn_active')
    await waitForJournal(turnEnded)
  })

  it('commandId dedup: retrying prompt with same commandId returns original result, no second turn', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const first = await op(worker, 'prompt', { commandId: 'cmd-x', walnutMessageId: 'qm-x', text: 'hi' })
    const retry = await op(worker, 'prompt', { commandId: 'cmd-x', walnutMessageId: 'qm-x', text: 'hi' })
    expect(retry.ok).toBe(true)
    expect(retry.result).toEqual({ ...(first.result as object), repeated: true })
    const recs = await waitForJournal(turnEnded)
    expect(metas(recs).filter((e) => e.type === 'turn-started').length).toBe(1)
  })

  it('setConfigOption switches the model once and journals an audit fact', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const params = {
      commandId: 'acp-config:model:1',
      configId: 'model',
      value: 'mock-gpt-fast',
    }
    const first = await op(worker, 'setConfigOption', params)
    const retry = await op(worker, 'setConfigOption', params)
    expect(first).toMatchObject({ ok: true })
    expect(retry.result).toEqual(first.result)

    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.models.currentModelId).toBe('mock-gpt-fast')
    const records = readJournal(journalPath()).records.map(({ record }) => record)
    expect(metas(records).filter((event) => event.type === 'config-option-set'))
      .toEqual([{
        type: 'config-option-set',
        configId: 'model',
        value: 'mock-gpt-fast',
      }])
  })

  it('returns the complete dependent controls and accepts the empty provider default', async () => {
    worker = await initWorker({ MOCK_ACP_DEPENDENT_OPTIONS: '1', MOCK_ACP_CONFIG_ONLY: '1' })
    await op(worker, 'newSession', { cwd: tmpDir })
    for (const [configId, value, ids] of [
      ['reasoning_effort', 'high', ['model', 'reasoning_effort']],
      ['reasoning_effort', '', ['model', 'reasoning_effort']],
      ['model', 'mock-gpt-fast', ['model']],
      ['model', 'mock-gpt-best', ['model', 'reasoning_effort']],
    ] as const) {
      const response = await op(worker, 'setConfigOption', { commandId: `cfg-${configId}-${value}`, configId, value })
      expect(response.ok).toBe(true)
      const result = response.result as { configOptions: { id: string; currentValue: string }[] }
      expect(result.configOptions.map((option) => option.id)).toEqual(ids)
      expect(result.configOptions.find((option) => option.id === configId)?.currentValue).toBe(value)
      expect((await op(worker, 'getState')).result).toMatchObject({ configOptions: result.configOptions })
    }
  })

  it('setConfigOption updates the normalized session control currentValue', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const response = await op(worker, 'setConfigOption', {
      commandId: 'acp-config:mode:1',
      configId: 'mode',
      value: 'read-only',
    })
    expect(response.ok).toBe(true)

    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.configOptions.find((option) => option.id === 'mode')?.currentValue)
      .toBe('read-only')
  })

  it('persists only a safe category message for provider control errors', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const response = await op(worker, 'prompt', {
      commandId: 'acp-self-report:redaction',
      control: 'self-report',
      text: 'error',
    })
    expect(response.ok).toBe(true)

    const recs = await waitForJournal((records) =>
      metas(records).some((event) => event.type === 'control-ended'))
    const serialized = JSON.stringify(recs)
    expect(serialized).toContain('ACP provider protocol operation failed')
    expect(serialized).not.toContain('mock agent: scripted prompt failure')
  })

  it('rebuilds prompt command dedup from the journal after a worker restart', async () => {
    const promptLog = path.join(tmpDir, 'prompts.jsonl')
    worker = await initWorker({ MOCK_ACP_PROMPT_LOG: promptLog })
    await op(worker, 'newSession', { cwd: tmpDir })
    const params = {
      commandId: 'acp-prompt:qm-restart',
      walnutMessageId: 'qm-restart',
      text: 'only once',
    }
    const first = await op(worker, 'prompt', params)
    expect(first.ok).toBe(true)
    await waitForJournal(turnEnded)
    await op(worker, 'shutdown')
    worker = null

    worker = await initWorker({ MOCK_ACP_PROMPT_LOG: promptLog })
    await op(worker, 'loadSession', { providerSessionId: 'mock-session-restart', cwd: tmpDir })
    const retry = await op(worker, 'prompt', params)
    expect(retry.ok).toBe(true)
    expect(retry.result).toEqual({ ...(first.result as object), repeated: true })

    const invocations = fs.readFileSync(promptLog, 'utf-8').trim().split('\n')
    expect(invocations).toHaveLength(1)
    const recs = readJournal(journalPath()).records.map((r) => r.record)
    expect(metas(recs).filter((e) => e.type === 'prompt-accepted')).toHaveLength(1)
  })

  it('retries an intent-only command instead of falsely deduplicating it', async () => {
    const promptLog = path.join(tmpDir, 'intent-retry.jsonl')
    fs.writeFileSync(journalPath(), JSON.stringify({
      kind: 'meta',
      ts: 1,
      event: {
        type: 'prompt-intent',
        commandId: 'acp-prompt:qm-intent-only',
        walnutMessageId: 'qm-intent-only',
        text: 'recover this prompt',
      },
    }) + '\n')

    worker = await initWorker({ MOCK_ACP_PROMPT_LOG: promptLog })
    await op(worker, 'newSession', { cwd: tmpDir })
    const retry = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-intent-only',
      walnutMessageId: 'qm-intent-only',
      text: 'recover this prompt',
    })
    expect(retry.ok).toBe(true)
    const recs = await waitForJournal(turnEnded)
    expect(fs.readFileSync(promptLog, 'utf8').trim().split('\n')).toHaveLength(1)
    expect(metas(recs).filter((event) =>
      event.type === 'prompt-abandoned'
        && event.commandId === 'acp-prompt:qm-intent-only')).toHaveLength(1)
    expect(metas(recs).filter((event) =>
      event.type === 'prompt-dispatched'
        && event.commandId === 'acp-prompt:qm-intent-only')).toHaveLength(1)
  })

  it('recovers a dispatched command as accepted/interrupted without submitting it twice', async () => {
    const promptLog = path.join(tmpDir, 'dispatched-recovery.jsonl')
    fs.writeFileSync(journalPath(), [
      {
        kind: 'meta',
        ts: 1,
        event: {
          type: 'prompt-intent',
          commandId: 'acp-prompt:qm-dispatched',
          walnutMessageId: 'qm-dispatched',
          text: 'already crossed provider boundary',
        },
      },
      {
        kind: 'meta',
        ts: 2,
        event: { type: 'prompt-dispatched', commandId: 'acp-prompt:qm-dispatched' },
      },
    ].map((record) => JSON.stringify(record)).join('\n') + '\n')

    worker = await initWorker({ MOCK_ACP_PROMPT_LOG: promptLog })
    await op(worker, 'loadSession', { providerSessionId: 'mock-session-recovery', cwd: tmpDir })
    const retry = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-dispatched',
      walnutMessageId: 'qm-dispatched',
      text: 'already crossed provider boundary',
    })
    expect(retry.ok).toBe(true)
    expect(fs.existsSync(promptLog)).toBe(false)
    const recs = readJournal(journalPath()).records.map(({ record }) => record)
    expect(metas(recs).filter((event) =>
      event.type === 'prompt-accepted'
        && event.commandId === 'acp-prompt:qm-dispatched')).toHaveLength(1)
    expect(metas(recs)).toContainEqual({
      type: 'turn-interrupted',
      reason: 'worker-crash',
      commandId: 'acp-prompt:qm-dispatched',
    })
  })

  it('surfaces an indeterminate dispatch attempt without blindly submitting it twice', async () => {
    const promptLog = path.join(tmpDir, 'indeterminate-recovery.jsonl')
    fs.writeFileSync(journalPath(), [
      {
        kind: 'meta',
        ts: 1,
        event: {
          type: 'prompt-intent',
          commandId: 'acp-prompt:qm-indeterminate',
          walnutMessageId: 'qm-indeterminate',
          text: 'may already have crossed the provider boundary',
        },
      },
      {
        kind: 'meta',
        ts: 2,
        event: {
          type: 'prompt-dispatch-attempted',
          commandId: 'acp-prompt:qm-indeterminate',
        },
      },
    ].map((record) => JSON.stringify(record)).join('\n') + '\n')

    worker = await initWorker({ MOCK_ACP_PROMPT_LOG: promptLog })
    await op(worker, 'loadSession', {
      providerSessionId: 'mock-session-indeterminate',
      cwd: tmpDir,
    })
    const retry = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-indeterminate',
      walnutMessageId: 'qm-indeterminate',
      text: 'may already have crossed the provider boundary',
    })

    expect(retry.ok).toBe(true)
    expect(fs.existsSync(promptLog)).toBe(false)
    const recs = readJournal(journalPath()).records.map(({ record }) => record)
    expect(metas(recs)).toContainEqual({
      type: 'prompt-accepted',
      commandId: 'acp-prompt:qm-indeterminate',
      walnutMessageId: 'qm-indeterminate',
      text: 'may already have crossed the provider boundary',
    })
    expect(metas(recs)).toContainEqual({
      type: 'turn-interrupted',
      reason: 'dispatch-indeterminate',
      commandId: 'acp-prompt:qm-indeterminate',
    })
  })

  it('getState reflects session, turn, and journal offset', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const state1 = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state1.providerSessionId).toMatch(/^mock-session-/)
    expect(state1.turnActive).toBe(false)
    expect(state1.controlActive).toBe(false)
    expect(state1.adapterPid).toBeGreaterThan(0)
    expect(state1.journalOffset).toBeGreaterThan(0)
    expect(state1.capabilities).toEqual(expect.objectContaining({
      loadSession: true,
      listSessions: true,
      closeSession: true,
      forkSession: false,
      promptImages: true,
    }))
  })

  it('self-report control prompt is tagged, hidden from user-turn facts, and deduplicated', async () => {
    const promptLog = path.join(tmpDir, 'control-prompts.jsonl')
    worker = await initWorker({ MOCK_ACP_PROMPT_LOG: promptLog })
    await op(worker, 'newSession', { cwd: tmpDir })
    const params = {
      commandId: 'acp-self-report:report-1',
      control: 'self-report',
      text: 'self-report-test',
    }
    const first = await op(worker, 'prompt', params)
    const retry = await op(worker, 'prompt', params)
    expect(first.ok).toBe(true)
    expect(retry.result).toEqual(first.result)

    const recs = await waitForJournal((records) =>
      metas(records).some((event) =>
        event.type === 'control-ended'
          && event.commandId === 'acp-self-report:report-1'))
    expect(metas(recs).filter((event) => event.type === 'control-prompt-accepted'))
      .toHaveLength(1)
    expect(metas(recs).some((event) => event.type === 'prompt-accepted')).toBe(false)
    expect(metas(recs).some((event) => event.type === 'turn-started')).toBe(false)
    expect(metas(recs).some((event) => event.type === 'turn-ended')).toBe(false)
    const controlFrames = recs.filter((record) => record.kind === 'acp')
    expect(controlFrames.length).toBeGreaterThan(0)
    expect(controlFrames.every((record) => record.source === 'control')).toBe(true)
    expect(fs.readFileSync(promptLog, 'utf-8').trim().split('\n')).toHaveLength(1)
  })
})

// 2026-11-01: an 8B model on OpenCode took the turn-end "update this task's NOTE" as a job,
// wrote notes.md into the user's repo and started a subagent. A status question is answered
// in text only: the worker ends it at the first tool call, before the tool runs.
describe('a status question never runs a tool', () => {
  it('a tool call in a control prompt ends it as tool-refused, keeps the text so far, and the tool never runs', async () => {
    const toolFile = path.join(tmpDir, 'notes.md')
    worker = await initWorker({ MOCK_ACP_TOOL_FILE: toolFile })
    await op(worker, 'newSession', { cwd: tmpDir })
    const accepted = await op(worker, 'prompt', { commandId: 'acp-self-report:acts', control: 'self-report', text: 'acts-with-tool' })
    expect(accepted.ok).toBe(true)
    const recs = await waitForJournal((records) =>
      metas(records).some((event) => event.type === 'control-ended' && event.commandId === 'acp-self-report:acts'))
    const ended = metas(recs).find((event) => event.type === 'control-ended' && event.commandId === 'acp-self-report:acts')
    expect(ended).toMatchObject({ stopReason: 'tool-refused' })
    expect(metas(recs).some((event) => event.type === 'control-tool-refused' && event.commandId === 'acp-self-report:acts')).toBe(true)
    await new Promise((r) => setTimeout(r, 500))
    expect(fs.existsSync(toolFile)).toBe(false)
  })

  it('the same tool call in a user turn still runs (only status questions are text-only)', async () => {
    const toolFile = path.join(tmpDir, 'user-notes.md')
    worker = await initWorker({ MOCK_ACP_TOOL_FILE: toolFile })
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'user-acts', walnutMessageId: 'qm-acts', text: 'acts-with-tool' })
    await waitForJournal((records) => metas(records).some((event) => event.type === 'turn-ended'))
    expect(fs.readFileSync(toolFile, 'utf-8')).toBe('written by the tool')
  })
})

describe('MCP server mounts', () => {
  /** What the CLIENT actually put on the wire, as recorded by the mock agent. */
  function sessionRequests(logPath: string): Array<{
    method: string
    sessionId?: string
    mcpServers?: Array<{ name: string; command: string; args: string[]; env: unknown[] }>
  }> {
    if (!fs.existsSync(logPath)) return []
    return fs.readFileSync(logPath, 'utf-8').trim().split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
  }

  it('resolveWalnutMcpServers is opt-in: nothing unless session.acp_walnut_mcp is true', () => {
    expect(resolveWalnutMcpServers(undefined)).toEqual([])
    expect(resolveWalnutMcpServers(null)).toEqual([])
    expect(resolveWalnutMcpServers({})).toEqual([])
    expect(resolveWalnutMcpServers({ acp_walnut_mcp: false })).toEqual([])
    expect(resolveWalnutMcpServers({ acp_walnut_mcp: true })).toEqual([
      { name: 'walnut', command: 'open-walnut', args: ['mcp'], env: [] },
    ])
  })

  it('walnutMcpToolSet: core on every engine, Codex included, and config wins', () => {
    expect(walnutMcpToolSet('opencode', undefined)).toBe('core')
    expect(walnutMcpToolSet('goose', {})).toBe('core')
    expect(walnutMcpToolSet('codex', undefined)).toBe('core')
    expect(walnutMcpToolSet('codex', { acp_walnut_tools: 'all' })).toBe('all')
    expect(walnutMcpToolSet('opencode', { acp_walnut_tools: 'all' })).toBe('all')
    expect(walnutMcpToolSet('codex', { acp_walnut_tools: 'core' })).toBe('core')
    expect(walnutMcpToolSet('opencode', { acp_walnut_tools: 'bogus' })).toBe('core')
  })

  it('withCoreWalnutTools asks through env, never argv (an older open-walnut exits on an unknown flag), once, on a copy', () => {
    const bin = { name: 'walnut', command: '/x/walnut', args: ['/x/cli.js', 'mcp'], env: [{ name: 'A', value: '1' }] }
    const core = withCoreWalnutTools(bin)
    expect(core.args).toEqual(['/x/cli.js', 'mcp'])
    expect(core.env).toEqual([{ name: 'A', value: '1' }, { name: 'WALNUT_MCP_CORE', value: '1' }])
    expect(bin.env).toEqual([{ name: 'A', value: '1' }])
    expect(withCoreWalnutTools(core).env).toEqual(core.env)
    expect(withCoreWalnutTools(WALNUT_MCP_SERVER).args).toEqual(['mcp'])
    expect(WALNUT_MCP_SERVER.env).toEqual([])
  })

  it('default (no mcpServers param): newSession sends an empty mcpServers list', async () => {
    const sessionLog = path.join(tmpDir, 'sessions-default.jsonl')
    worker = await initWorker({ MOCK_ACP_SESSION_LOG: sessionLog })
    const resp = await op(worker, 'newSession', { cwd: tmpDir })
    expect(resp.ok).toBe(true)

    const requests = sessionRequests(sessionLog)
    expect(requests).toHaveLength(1)
    expect(requests[0].method).toBe('session/new')
    // Exactly as before the mount existed: present-but-empty, per ACP schema.
    expect(requests[0].mcpServers).toEqual([])
  })

  it('with the walnut mount: it rides BOTH newSession and loadSession', async () => {
    const sessionLog = path.join(tmpDir, 'sessions-mounted.jsonl')
    const mcpServers = resolveWalnutMcpServers({ acp_walnut_mcp: true })
    worker = await initWorker({ MOCK_ACP_SESSION_LOG: sessionLog })

    const created = await op(worker, 'newSession', { cwd: tmpDir, mcpServers })
    expect(created.ok).toBe(true)
    const loaded = await op(worker, 'loadSession', {
      providerSessionId: 'mock-session-mcp',
      cwd: tmpDir,
      mcpServers,
    })
    expect(loaded.ok).toBe(true)

    const requests = sessionRequests(sessionLog)
    expect(requests.map((r) => r.method)).toEqual(['session/new', 'session/load'])
    for (const request of requests) {
      expect(request.mcpServers).toEqual([{
        name: WALNUT_MCP_SERVER.name,
        command: WALNUT_MCP_SERVER.command,
        args: [...WALNUT_MCP_SERVER.args],
        env: [],
      }])
    }
  })

  it('forwards a custom mount verbatim, env entries included', async () => {
    const sessionLog = path.join(tmpDir, 'sessions-custom.jsonl')
    worker = await initWorker({ MOCK_ACP_SESSION_LOG: sessionLog })
    const resp = await op(worker, 'newSession', {
      cwd: tmpDir,
      mcpServers: [{
        name: 'extra',
        command: 'some-mcp',
        args: ['serve', '--stdio'],
        env: [{ name: 'EXTRA_MODE', value: 'on' }],
      }],
    })
    expect(resp.ok).toBe(true)

    expect(sessionRequests(sessionLog)[0].mcpServers).toEqual([{
      name: 'extra',
      command: 'some-mcp',
      args: ['serve', '--stdio'],
      env: [{ name: 'EXTRA_MODE', value: 'on' }],
    }])
  })
})

describe('permission round-trip', () => {
  it('keeps tool details in reconnect snapshots when permission requests carry only an id', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'cmd-minimal', walnutMessageId: 'qm-minimal', text: 'minimal-permission-test' })
    const records = await waitForJournal((r) => metas(r).some((e) => e.type === 'permission-requested'))
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.pendingPermissions[0].toolCall).toMatchObject({
      toolCallId: 'tc-1', title: 'Write file', rawInput: { path: 'mock.txt', content: 'approved' },
    })
    const request = records.find((r) => r.kind === 'acp' && (r.frame as { method?: string }).method === 'session/request_permission')
    expect((request as { frame: { params: { toolCall: unknown } } }).frame.params.toolCall).toEqual({ toolCallId: 'tc-1' })
    await op(worker, 'permissionResponse', { commandId: 'cmd-minimal-reject', providerRequestId: state.pendingPermissions[0].providerRequestId, optionId: 'reject-once' })
    await waitForJournal(turnEnded)
  })

  it('requestPermission → pending in state → respond → agent sees option id', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'cmd-p', walnutMessageId: 'qm-p', text: 'permission-test' })

    await waitForJournal((r) => metas(r).some((e) => e.type === 'permission-requested'))
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.pendingPermissions.length).toBe(1)
    const pending = state.pendingPermissions[0]
    expect((pending.options as Array<{ optionId: string }>).map((o) => o.optionId)).toContain('allow-once')

    const resp = await op(worker, 'permissionResponse', {
      commandId: 'cmd-pr', providerRequestId: pending.providerRequestId, optionId: 'allow-once',
    })
    expect(resp.ok).toBe(true)
    expect((resp.result as { answered: boolean }).answered).toBe(true)

    const recs = await waitForJournal(turnEnded)
    // Agent's post-approval chunk carries the chosen option id.
    const confirmed = recs.some((r) => r.kind === 'acp' && JSON.stringify(r.frame).includes('permission granted: allow-once'))
    expect(confirmed).toBe(true)
    const state2 = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state2.pendingPermissions.length).toBe(0)
  })

  it('permissionResponse for unknown request id is a no-op, not an error', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const resp = await op(worker, 'permissionResponse', {
      commandId: 'cmd-z', providerRequestId: 'perm-999', optionId: 'allow-once',
    })
    expect(resp.ok).toBe(true)
    expect((resp.result as { answered: boolean }).answered).toBe(false)
  })

  it('cancel mid-turn answers pending permission with cancelled and ends turn', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'cmd-c', walnutMessageId: 'qm-c', text: 'permission-test' })
    await waitForJournal((r) => metas(r).some((e) => e.type === 'permission-requested'))

    const resp = await op(worker, 'cancel', { commandId: 'cmd-cancel' })
    expect(resp.ok).toBe(true)

    const recs = await waitForJournal(turnEnded)
    expect(metas(recs).some((e) => e.type === 'permission-auto-cancelled')).toBe(true)
    const ended = metas(recs).find((e) => e.type === 'turn-ended')
    expect(ended && 'stopReason' in ended && ended.stopReason).toBe('cancelled')
  })
})

describe('load / resume', () => {
  it('loadSession succeeds and journals session-loaded', async () => {
    worker = await initWorker()
    const resp = await op(worker, 'loadSession', { providerSessionId: 'mock-session-42', cwd: tmpDir })
    expect(resp.ok).toBe(true)
    const recs = await waitForJournal((r) => metas(r).some((e) => e.type === 'session-loaded'))
    const loaded = metas(recs).find((e) => e.type === 'session-loaded')
    expect(loaded && 'providerSessionId' in loaded && loaded.providerSessionId).toBe('mock-session-42')
    const replay = recs.find((r) => r.kind === 'acp' && JSON.stringify(r.frame).includes('replayed: earlier reply'))
    expect(replay).toMatchObject({ kind: 'acp', source: 'provider-replay' })
    // Prompt works on the loaded session.
    const p = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-after-load',
      walnutMessageId: 'qm-after-load',
      text: 'hello',
    })
    expect(p.ok).toBe(true)
    const after = await waitForJournal(turnEnded)
    const live = after.filter((r) =>
      r.kind === 'acp' && JSON.stringify(r.frame).includes('hello from mock-acp'))
    expect(live.length).toBeGreaterThan(0)
    expect(live.every((r) => r.kind === 'acp' && r.source === 'live')).toBe(true)
  })

  it('a resume onto a NON-EMPTY journal drops the provider replay burst', async () => {
    worker = await initWorker()
    const created = await op(worker, 'newSession', { cwd: tmpDir })
    expect(created.ok).toBe(true)
    const providerSessionId = (created.result as { sessionId: string }).sessionId
    const first = await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-replay-1',
      walnutMessageId: 'qm-replay-1',
      text: 'first turn',
    })
    expect(first.ok).toBe(true)
    await waitForJournal(turnEnded)
    await op(worker, 'shutdown')
    worker = null

    // The journal now holds the whole conversation; a resume replaying it again
    // must not append anything (that re-append is the quadratic growth).
    const before = readJournal(journalPath())
    expect(before.nextOffset).toBeGreaterThan(0)
    const sessionCreated = metas(before.records.map((r) => r.record))
      .find((event) => event.type === 'session-created')
    expect(sessionCreated && 'providerSessionId' in sessionCreated
      && sessionCreated.providerSessionId).toBe(providerSessionId)

    worker = await initWorker()
    const loaded = await op(worker, 'loadSession', { providerSessionId, cwd: tmpDir })
    expect(loaded.ok).toBe(true)
    await waitForJournal((recs) => metas(recs).some((e) => e.type === 'session-loaded'))

    const appended = readJournal(journalPath(), before.nextOffset).records
      .map(({ record }) => record)
    expect(appended.filter((record) =>
      record.kind === 'acp' && record.source === 'provider-replay')).toHaveLength(0)
    expect(appended.some((record) => JSON.stringify(record).includes('replayed: earlier reply')))
      .toBe(false)
    // The lifecycle fact is still recorded — only the duplicate frames are dropped.
    expect(metas(appended).some((event) => event.type === 'session-loaded')).toBe(true)
  })

  it('a resume after the journal CONTENT was lost still records the replay burst', async () => {
    // The skip gate must read the ON-DISK journal, not the in-memory offset:
    // after a sweep/truncation the offset is still non-zero, but the disk holds
    // no conversation evidence — dropping the replay there would lose the
    // conversation forever (the journal is walnut's only copy).
    worker = await initWorker()
    const created = await op(worker, 'newSession', { cwd: tmpDir })
    const providerSessionId = (created.result as { sessionId: string }).sessionId
    await op(worker, 'prompt', {
      commandId: 'acp-prompt:qm-lost-1',
      walnutMessageId: 'qm-lost-1',
      text: 'soon to be lost',
    })
    await waitForJournal(turnEnded)

    // Simulate the loss under the LIVE worker (O_APPEND fd survives; the
    // in-memory offset stays > 0 while the disk now holds nothing).
    fs.truncateSync(journalPath(), 0)

    const loaded = await op(worker, 'loadSession', { providerSessionId, cwd: tmpDir })
    expect(loaded.ok).toBe(true)
    await waitForJournal((recs) => metas(recs).some((e) => e.type === 'session-loaded'))

    const recs = readJournal(journalPath()).records.map(({ record }) => record)
    expect(recs.filter((record) =>
      record.kind === 'acp' && record.source === 'provider-replay').length).toBeGreaterThan(0)
  })

  it('an adapter with NO session/load but session/resume (dsh) is resumed, not reloaded', async () => {
    const sessionLog = path.join(tmpDir, 'sessions.log')
    worker = await initWorker({ MOCK_ACP_RESUME_ONLY: '1', MOCK_ACP_SESSION_LOG: sessionLog })
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.capabilities.loadSession).toBe(false)
    expect(state.capabilities.resumeSession).toBe(true)

    const resp = await op(worker, 'loadSession', { providerSessionId: 'mock-session-77', cwd: tmpDir })
    expect(resp.ok).toBe(true)
    const recs = await waitForJournal((r) => metas(r).some((e) => e.type === 'session-loaded'))
    const loaded = metas(recs).find((e) => e.type === 'session-loaded')
    expect(loaded && 'providerSessionId' in loaded && loaded.providerSessionId).toBe('mock-session-77')
    // Resume restores without a replay burst — nothing tagged provider-replay.
    expect(recs.some((r) => r.kind === 'acp' && r.source === 'provider-replay')).toBe(false)
    const requests = fs.readFileSync(sessionLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as { method: string })
    expect(requests.map((r) => r.method)).toEqual(['session/resume'])

    // The thread is live: a prompt on it works and the model catalog is populated.
    const after = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(after.providerSessionId).toBe('mock-session-77')
    expect(after.configOptions.find((o) => o.id === 'model')?.options.length).toBeGreaterThan(0)
    const p = await op(worker, 'prompt', { commandId: 'acp-prompt:qm-after-resume', walnutMessageId: 'qm-after-resume', text: 'hello' })
    expect(p.ok).toBe(true)
    await waitForJournal(turnEnded)
  })

  it('a load-capable adapter is still LOADED even when it also advertises resume', async () => {
    const sessionLog = path.join(tmpDir, 'sessions.log')
    worker = await initWorker({ MOCK_ACP_SESSION_LOG: sessionLog, MOCK_ACP_RESUME: '1' })
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.capabilities).toMatchObject({ loadSession: true, resumeSession: true })
    const resp = await op(worker, 'loadSession', { providerSessionId: 'mock-session-78', cwd: tmpDir })
    expect(resp.ok).toBe(true)
    await waitForJournal((r) => metas(r).some((e) => e.type === 'session-loaded'))
    const requests = fs.readFileSync(sessionLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as { method: string })
    expect(requests.map((r) => r.method)).toEqual(['session/load'])
  })

  it('a GROUPED model select (dsh) is flattened into selectable choices, not read as empty', async () => {
    worker = await initWorker({ MOCK_ACP_GROUPED_MODELS: '1', MOCK_ACP_CONFIG_ONLY: '1' })
    const created = await op(worker, 'newSession', { cwd: tmpDir })
    expect(created.ok).toBe(true)
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    const model = state.configOptions.find((o) => o.id === 'model')
    expect(model).toBeDefined()
    expect(model!.options.map((o) => o.value)).toEqual(['mock-gpt-best', 'mock-gpt-fast'])
    expect(state.models.currentModelId).toBe('mock-gpt-best')
    expect(state.models.availableModels.map((m) => m.name)).toEqual(['Mock GPT Best', 'Mock GPT Fast'])
    // The group label survives the flattening so a mixed-provider list still reads.
    expect(model!.options.every((o) => o.groupId === 'mock-provider' && o.groupName === 'Mock Provider')).toBe(true)
    // Switching still works against the flattened value.
    const switched = await op(worker, 'setConfigOption', { commandId: 'acp-cfg:1', configId: 'model', value: model!.options.find((o) => o.value !== model!.currentValue)!.value })
    expect(switched.ok).toBe(true)
  })

  it('loadSession failure surfaces load_failed (fallback decision is the caller\'s)', async () => {
    worker = await initWorker({ MOCK_ACP_FAIL_LOAD: '1' })
    const resp = await op(worker, 'loadSession', { providerSessionId: 'mock-session-1', cwd: tmpDir })
    expect(resp.ok).toBe(false)
    expect(resp.error?.kind).toBe('load_failed')
    const recs = readJournal(journalPath()).records.map(({ record }) => record)
    expect(metas(recs).some((event) => event.type === 'error')).toBe(false)
  })

  it('a failed load reports the provider words once, to the daemon log only', async () => {
    const reports: Array<{ op: string; kind: string; detail: string }> = []
    const w = new AcpWorker(journalPath(), () => {}, () => {}, () => {}, (r) => reports.push(r))
    worker = w
    expect((await op(w, 'initialize', { adapterCommand: [process.execPath, MOCK_AGENT], cwd: tmpDir, env: { MOCK_ACP_FAIL_LOAD: '1' } })).ok).toBe(true)
    expect((await op(w, 'loadSession', { providerSessionId: 'mock-session-1', cwd: tmpDir })).error?.kind).toBe('load_failed')
    expect(reports).toEqual([{ op: 'loadSession', kind: 'load_failed', detail: 'mock agent: scripted load failure' }])
  })

  it('prompt without a session → no_session error', async () => {
    worker = await initWorker()
    const resp = await op(worker, 'prompt', { commandId: 'cmd-n', walnutMessageId: 'qm-n', text: 'hi' })
    expect(resp.ok).toBe(false)
    expect(resp.error?.kind).toBe('no_session')
  })
})

describe('journal replay contract', () => {
  it('readJournal(from) resumes exactly after previously consumed records', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const r1 = readJournal(journalPath())
    await op(worker, 'prompt', { commandId: 'cmd-r', walnutMessageId: 'qm-r', text: 'hi' })
    await waitForJournal(turnEnded)
    const r2 = readJournal(journalPath(), r1.nextOffset)
    expect(r2.records.length).toBeGreaterThan(0)
    // No overlap: first new record starts at the consumed offset.
    expect(r2.records[0].offset).toBe(r1.nextOffset)
    // Full read = prefix + suffix.
    const full = readJournal(journalPath())
    expect(full.records.length).toBe(r1.records.length + r2.records.length)
  })

  it('a torn trailing line is invisible and does not advance the cursor', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const before = readJournal(journalPath())
    // Simulate a mid-write crash: partial record, no trailing newline.
    fs.appendFileSync(journalPath(), '{"kind":"meta","ts":123,"event":{"type":"turn-')
    const after = readJournal(journalPath())
    expect(after.records.length).toBe(before.records.length)
    expect(after.nextOffset).toBe(before.nextOffset)
    // Completing the line makes it visible.
    fs.appendFileSync(journalPath(), 'started","commandId":"cmd-torn"}}\n')
    const completed = readJournal(journalPath(), after.nextOffset)
    expect(completed.records.length).toBe(1)
  })

  it('adapter death mid-turn journals turn-interrupted and auto-cancels pending permission', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'cmd-die', walnutMessageId: 'qm-die', text: 'permission-test' })
    await waitForJournal((r) => metas(r).some((e) => e.type === 'permission-requested'))

    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    process.kill(state.adapterPid!, 'SIGKILL')

    const recs = await waitForJournal((r) =>
      metas(r).some((e) => e.type === 'turn-interrupted') && metas(r).some((e) => e.type === 'permission-auto-cancelled'))
    expect(metas(recs).some((e) => e.type === 'turn-interrupted')).toBe(true)
  })
})

describe('mid-turn steering', () => {
  it('advertises steering from the adapter _meta at initialize', async () => {
    worker = await initWorker()
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.capabilities.steering).toBe(true)
    expect(state.capabilities.steeringInjectOnly).toBe(true)
  })

  it('steer injects into the LIVE turn: journal steer-accepted + echoed reply in the SAME turn', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'acp-prompt:qm-long', walnutMessageId: 'qm-long', text: 'steer-window' })
    // Wait until the turn is streaming (window open).
    await waitForJournal((r) => r.some((rec) => rec.kind === 'acp'
      && JSON.stringify(rec.frame).includes('steer window open')))

    const resp = await op(worker, 'steer', {
      commandId: 'acp-steer:qm-mid',
      walnutMessageId: 'qm-mid',
      text: 'ALSO check the tests',
    })
    expect(resp.ok).toBe(true)
    expect(resp.result).toEqual({
      accepted: true,
      steered: true,
      commandId: 'acp-steer:qm-mid',
      walnutMessageId: 'qm-mid',
    })

    const recs = await waitForJournal((r) => turnEnded(r), 10000)
    const steerAccepted = metas(recs).find((e) => e.type === 'steer-accepted')
    expect(steerAccepted).toEqual({
      type: 'steer-accepted',
      commandId: 'acp-steer:qm-mid',
      walnutMessageId: 'qm-mid',
      text: 'ALSO check the tests',
    })
    // The steered text was folded into the SAME turn's stream (mock echoes it).
    const streamed = recs.filter((r) => r.kind === 'acp').map((r) => JSON.stringify(r.frame)).join('')
    expect(streamed).toContain('steered:ALSO check the tests')
    // Exactly ONE turn: no second prompt-accepted / turn-started pair.
    expect(metas(recs).filter((e) => e.type === 'turn-started')).toHaveLength(1)
    expect(metas(recs).filter((e) => e.type === 'turn-ended')).toHaveLength(1)
  })

  // 2026-11-09: each refused steer was journaled as an `error`, which the server read
  // as the live turn's failure and answered by steering again: a loop of ~30,000.
  it('a steer the live turn refuses is steer_race and journals no error; the turn ends clean', async () => {
    worker = await initWorker({ MOCK_ACP_STEER_REFUSE: '1' })
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'acp-prompt:qm-run', walnutMessageId: 'qm-run', text: 'steer-window' })
    await waitForJournal((r) => r.some((rec) => rec.kind === 'acp'
      && JSON.stringify(rec.frame).includes('steer window open')))
    for (const n of [1, 2]) {
      const resp = await op(worker, 'steer', { commandId: 'acp-steer:qm-peer', walnutMessageId: 'qm-peer', text: `refused ${n}` })
      expect(resp.ok).toBe(false)
      expect(resp.error?.kind).toBe('steer_race')
    }
    const recs = await waitForJournal((r) => turnEnded(r), 10000)
    expect(metas(recs).filter((e) => e.type === 'error')).toEqual([])
    expect(metas(recs).filter((e) => e.type === 'steer-accepted')).toEqual([])
  })

  it('a steer with no live turn and a prompt while a turn runs journal no error', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    expect((await op(worker, 'steer', { commandId: 'acp-steer:qm-idle2', walnutMessageId: 'qm-idle2', text: 'x' })).error?.kind).toBe('no_turn')
    await op(worker, 'prompt', { commandId: 'acp-prompt:qm-a', walnutMessageId: 'qm-a', text: 'steer-window' })
    expect((await op(worker, 'prompt', { commandId: 'acp-prompt:qm-b', walnutMessageId: 'qm-b', text: 'second' })).error?.kind).toBe('turn_active')
    const recs = await waitForJournal((r) => turnEnded(r), 10000)
    expect(metas(recs).filter((e) => e.type === 'error')).toEqual([])
  })

  it('steer with no live turn → typed no_turn error (caller falls back to prompt)', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    const resp = await op(worker, 'steer', {
      commandId: 'acp-steer:qm-idle',
      walnutMessageId: 'qm-idle',
      text: 'nothing running',
    })
    expect(resp.ok).toBe(false)
    expect(resp.error?.kind).toBe('no_turn')
  })

  it('steer against a non-steering adapter → typed steer_unsupported error', async () => {
    worker = await initWorker({ MOCK_ACP_NO_STEERING: '1' })
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.capabilities.steering).toBe(false)
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'acp-prompt:qm-old', walnutMessageId: 'qm-old', text: 'steer-window' })
    const resp = await op(worker, 'steer', {
      commandId: 'acp-steer:qm-unsup',
      walnutMessageId: 'qm-unsup',
      text: 'should not reach adapter',
    })
    expect(resp.ok).toBe(false)
    expect(resp.error?.kind).toBe('steer_unsupported')
    await op(worker, 'cancel', { commandId: 'cancel-old' })
  })

  it('steer is idempotent: duplicate commandId returns the original result without re-injecting', async () => {
    worker = await initWorker()
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: 'acp-prompt:qm-dup', walnutMessageId: 'qm-dup', text: 'steer-window' })
    await waitForJournal((r) => r.some((rec) => rec.kind === 'acp'
      && JSON.stringify(rec.frame).includes('steer window open')))

    const first = await op(worker, 'steer', {
      commandId: 'acp-steer:qm-same', walnutMessageId: 'qm-same', text: 'once only',
    })
    const second = await op(worker, 'steer', {
      commandId: 'acp-steer:qm-same', walnutMessageId: 'qm-same', text: 'once only',
    })
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(second.result).toEqual(first.result)

    const recs = await waitForJournal((r) => turnEnded(r), 10000)
    expect(metas(recs).filter((e) => e.type === 'steer-accepted')).toHaveLength(1)
    const streamed = recs.filter((r) => r.kind === 'acp').map((r) => JSON.stringify(r.frame)).join('')
    expect(streamed.match(/steered:once only/g)).toHaveLength(1)
  })
})

// 2026-10-30: an OpenCode lane's provider died while the worker lived on, so
// every later op failed as "protocol" and the daemon never cold-resumed it.
describe('the worker goes away with its adapter', () => {
  it('an adapter that dies while idle calls onAdapterGone once', async () => {
    let gone = 0
    const w = new AcpWorker(journalPath(), () => {}, () => {}, () => { gone++ })
    worker = w
    expect((await op(w, 'initialize', { adapterCommand: [process.execPath, MOCK_AGENT], cwd: tmpDir })).ok).toBe(true)
    expect((await op(w, 'newSession', { cwd: tmpDir })).ok).toBe(true)
    const adapter = (w as unknown as { adapter: import('node:child_process').ChildProcess }).adapter
    adapter.kill('SIGKILL')
    const deadline = Date.now() + 5000
    while (gone === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
    expect(gone).toBe(1)
    worker = null
  })

  it('a shutdown never reads as the adapter going away', async () => {
    let gone = 0
    const w = new AcpWorker(journalPath(), () => {}, () => {}, () => { gone++ })
    expect((await op(w, 'initialize', { adapterCommand: [process.execPath, MOCK_AGENT], cwd: tmpDir })).ok).toBe(true)
    expect((await op(w, 'shutdown')).ok).toBe(true)
    await new Promise((r) => setTimeout(r, 100))
    expect(gone).toBe(0)
  })
})

describe('signing in after initialize (the descriptor auth plan)', () => {
  const plan = JSON.stringify({ byEnv: [['MOCK_KEY', 'mock-key']], otherwise: 'mock-oauth' })
  const authLog = () => path.join(tmpDir, 'auth.log')
  const asked = () => fs.existsSync(authLog()) ? fs.readFileSync(authLog(), 'utf-8').trim().split('\n') : []

  it('asks for the method whose variable is set, and session/new then works', async () => {
    worker = await initWorker({ MOCK_ACP_REQUIRE_AUTH: '1', MOCK_ACP_AUTH_LOG: authLog(), WALNUT_ACP_AUTH: plan, MOCK_KEY: 'k' })
    expect((await op(worker, 'newSession', { cwd: tmpDir })).ok).toBe(true)
    expect(asked()).toEqual(['mock-key'])
  })

  it('falls back to `otherwise` when no variable is set (an unset overlay value does not count)', async () => {
    worker = await initWorker({ MOCK_ACP_REQUIRE_AUTH: '1', MOCK_ACP_AUTH_LOG: authLog(), WALNUT_ACP_AUTH: plan, MOCK_KEY: '' })
    expect((await op(worker, 'newSession', { cwd: tmpDir })).ok).toBe(true)
    expect(asked()).toEqual(['mock-oauth'])
  })

  it('never asks for a method initialize did not advertise, nor without a plan: session/new is auth_required', async () => {
    for (const env of [{ WALNUT_ACP_AUTH: JSON.stringify({ otherwise: 'not-advertised' }) }, {}]) {
      const w = await initWorker({ MOCK_ACP_REQUIRE_AUTH: '1', MOCK_ACP_AUTH_LOG: authLog(), ...env })
      const resp = await op(w, 'newSession', { cwd: tmpDir })
      expect(resp.ok).toBe(false)
      expect(resp.error?.kind).toBe('auth_required')
      await op(w, 'shutdown')
    }
    expect(asked()).toEqual([])
  })

  it('a refused sign-in fails initialize as auth_required; the provider words reach only the daemon log', async () => {
    const reports: ProviderErrorReport[] = []
    const w = new AcpWorker(journalPath(), () => {}, () => {}, () => {}, (r) => reports.push(r))
    worker = w
    const resp = await op(w, 'initialize', {
      adapterCommand: [process.execPath, MOCK_AGENT], cwd: tmpDir,
      env: { MOCK_ACP_REQUIRE_AUTH: '1', MOCK_ACP_AUTH_FAIL: '1', WALNUT_ACP_AUTH: plan },
    })
    expect(resp.ok).toBe(false)
    expect(resp.error).toEqual({ kind: 'auth_required', message: 'ACP provider sign-in (mock-oauth) failed' })
    expect(reports).toEqual([expect.objectContaining({ op: 'initialize', kind: 'auth_required' })])
    expect(fs.readFileSync(journalPath(), 'utf-8')).not.toContain('SUPER_SECRET_AUTH_TOKEN')
  })
})

describe('a turn the provider answered but that failed', () => {
  // Only Antigravity's adapter writes the executor-error line (executor-error.ts isAntigravityAdapter).
  const AGY = { MOCK_ACP_AGENT_NAME: 'Antigravity ACP Server' }
  const turnMetas = async (text: string, env?: Record<string, string>) => {
    worker = await initWorker(env)
    await op(worker, 'newSession', { cwd: tmpDir })
    await op(worker, 'prompt', { commandId: `acp-prompt:qm-${text}`, walnutMessageId: `qm-${text}`, text })
    return metas(await waitForJournal(turnEnded))
  }
  const types = (events: Array<{ type: string }>) => events.map((e) => e.type).filter((t) => t === 'error' || t === 'turn-ended')

  it('an executor-error line for a bad key journals auth_required ahead of turn-ended, in Walnut words', async () => {
    const events = await turnMetas('executor-bad-key', AGY)
    expect(types(events)).toEqual(['error', 'turn-ended'])
    expect(events.find((e) => e.type === 'error')).toEqual({
      type: 'error', errorKind: 'auth_required', message: 'ACP provider authentication is required', commandId: 'acp-prompt:qm-executor-bad-key',
    })
    // The provider's line is in the journal only as the chat text it is.
    const raw = fs.readFileSync(journalPath(), 'utf-8').split('\n').filter((l) => l.includes('API key not valid'))
    expect(raw.every((l) => JSON.parse(l).kind === 'acp')).toBe(true)
  })

  it('a quota line journals usage_limit with the reset its delay names', async () => {
    const before = Date.now()
    const events = await turnMetas('executor-quota-out', AGY)
    const err = events.find((e) => e.type === 'error') as { errorKind: string; resetsAt?: number }
    expect(err.errorKind).toBe('usage_limit')
    expect(err.resetsAt).toBeGreaterThanOrEqual(before + 90 * 60_000)
    expect(err.resetsAt).toBeLessThanOrEqual(Date.now() + 90 * 60_000)
  })

  it('a refusal is the usage limit only on an adapter whose refusal is its quota (by agentInfo.name)', async () => {
    const quota = await turnMetas('refusal-stop', { MOCK_ACP_AGENT_NAME: 'Antigravity ACP Server' })
    expect(quota.find((e) => e.type === 'error')).toMatchObject({ errorKind: 'usage_limit', message: 'Usage limit reached' })
    await op(worker!, 'shutdown')
    fs.rmSync(journalPath(), { force: true })
    const plain = await turnMetas('refusal-stop')
    expect(types(plain)).toEqual(['turn-ended'])
  })

  it('a clean turn journals no error', async () => {
    expect(types(await turnMetas('hello'))).toEqual(['turn-ended'])
  })
})

describe('model switch on an adapter with models but no model control (Gemini CLI)', () => {
  it('a model config op goes as session/set_model and answers the same shape', async () => {
    worker = await initWorker({ MOCK_ACP_MODELS_ONLY: '1' })
    await op(worker, 'newSession', { cwd: tmpDir })
    const resp = await op(worker, 'setConfigOption', { commandId: 'cfg-model-fast', configId: 'model', value: 'mock-gpt-fast' })
    expect(resp.ok).toBe(true)
    expect(resp.result).toMatchObject({ applied: true, configId: 'model', value: 'mock-gpt-fast', configOptions: [], models: { currentModelId: 'mock-gpt-fast' } })
    const state = (await op(worker, 'getState')).result as WorkerStateSnapshot
    expect(state.models.currentModelId).toBe('mock-gpt-fast')
    expect(snapshotAcpModels(state.sessionResponse).currentModelId).toBe('mock-gpt-fast')
    expect(metas(readJournal(journalPath()).records.map(({ record }) => record)).filter((e) => e.type === 'config-option-set'))
      .toEqual([{ type: 'config-option-set', configId: 'model', value: 'mock-gpt-fast' }])
  })

  it('a model the adapter does not list still goes as a config op (and fails there)', async () => {
    worker = await initWorker({ MOCK_ACP_MODELS_ONLY: '1' })
    await op(worker, 'newSession', { cwd: tmpDir })
    const resp = await op(worker, 'setConfigOption', { commandId: 'cfg-model-x', configId: 'model', value: 'not-listed' })
    expect(resp.ok).toBe(false)
  })
})
