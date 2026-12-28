/**
 * A one-shot model call the safeguards refuse is asked again on the next model family (2026-12-07 audit: five
 * reflection judge calls on Opus 5.5 were refused by the cyber safeguards and none tried another model, so two of
 * the user's messages went unjudged). Through model.ts sendMessage and the real claude-cli adapter, with a fake
 * `claude` that refuses the models it is told to, the way Claude Code answers a refusal (a synthetic assistant
 * reply and an is_error result with stop_reason refusal).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('refusal-fallback'))
const cfg = vi.hoisted(() => ({ command: '' }))
vi.mock('../../src/core/config-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/config-manager.js')>()),
  getConfig: async () => ({
    version: 1, user: {},
    agent: { main_provider: 'claude_cli', main_model: 'global.anthropic.claude-opus-5-5' },
    providers: { claude_cli: { api: 'claude-cli', claude_cli_command: cfg.command } },
  }),
}))
// This machine's Claude Code menu, as the host catalog holds it (a Bedrock-backed CLI: Fable's value is a full id).
const MENU = [
  { value: 'default', resolvedModel: 'global.anthropic.claude-opus-5-5', displayName: 'Default' },
  { value: 'sonnet', resolvedModel: 'global.anthropic.claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
  { value: 'global.anthropic.claude-fable-5-2[1m]', resolvedModel: 'global.anthropic.claude-fable-5-2', displayName: 'Fable' },
  { value: 'opus', resolvedModel: 'global.anthropic.claude-opus-5-5', displayName: 'Opus 5.5' },
  { value: 'haiku', resolvedModel: 'global.anthropic.claude-haiku-5-5', displayName: 'Haiku 5.5' },
  { value: 'gpt-6.2-astra', resolvedModel: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra' },
  { value: 'gpt-6.2-sol', resolvedModel: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' },
  { value: 'gpt-6-luna', resolvedModel: 'gpt-6-luna', displayName: 'GPT-6 Luna' },
]
vi.mock('../../src/core/host-model-catalog.js', () => ({
  getHostModelCatalog: async () => ({ models: MENU, fetchedAt: '2026-12-07T00:00:00Z' }),
}))

import { sendMessage } from '../../src/model/model.js'
import { askAgainOnRefusal, ModelRefusedError } from '../../src/model/refusal-fallback.js'
import { buildArgs, refusalOfLine } from '../../src/model/providers/adapter-claude-cli.js'
import { callModelDefault } from '../../src/core/org/reflection/judge.js'

let dir = ''
const models = () => fs.readFileSync(path.join(dir, 'models.log'), 'utf8').split('\n').filter(Boolean)
const refuse = (list: string) => fs.writeFileSync(path.join(dir, 'refuse.txt'), list)

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-refusal-fallback-'))
  cfg.command = path.join(dir, 'fake-claude.cjs')
  // Refuses when its --model (or "opus", the CLI's default here) is on the list; else answers which model it ran on.
  fs.writeFileSync(cfg.command, `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path'); const dir = ${JSON.stringify(dir)}
const argv = process.argv.slice(2); const i = argv.indexOf('--model'); const model = i >= 0 ? argv[i + 1] : 'opus'
fs.appendFileSync(path.join(dir, 'models.log'), model + '\\n')
fs.appendFileSync(path.join(dir, 'bare.log'), [argv.includes('--strict-mcp-config'), process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS === '1', process.env.DISABLE_PROMPT_CACHING === '1'].join() + '\\n')
const refused = fs.readFileSync(path.join(dir, 'refuse.txt'), 'utf8').split(',').filter(Boolean).some((m) => model.includes(m))
const stopped = fs.existsSync(path.join(dir, 'stop.txt')) && fs.readFileSync(path.join(dir, 'stop.txt'), 'utf8').split(',').filter(Boolean).some((m) => model.includes(m))
const broken = fs.existsSync(path.join(dir, 'broken.txt')) && fs.readFileSync(path.join(dir, 'broken.txt'), 'utf8').split(',').filter(Boolean).some((m) => model.includes(m))
if (broken) { process.stderr.write('model not available'); process.exit(1) }
const emit = (l) => process.stdout.write(JSON.stringify(l) + '\\n')
process.stdin.resume(); process.stdin.on('end', () => {
  if (refused) {
    const text = "API Error: " + model + "'s safeguards flagged this session. Details: [cyber]"
    emit({ type: 'assistant', is_api_error_message: true, error: 'invalid_request', message: { model: '<synthetic>', role: 'assistant', stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' }, content: [{ type: 'text', text }] } })
    emit({ type: 'result', subtype: 'success', is_error: true, stop_reason: 'refusal', result: text, usage: { input_tokens: 0, output_tokens: 0 } })
  } else if (stopped) {
    // 2026-12-10's shape: the classifier stops the model's own response part way, Claude Code has it go on.
    emit({ type: 'assistant', message: { model: 'claude-' + model, role: 'assistant', stop_reason: 'refusal', content: [{ type: 'text', text: '<thinking>The task is a label' }] } })
    emit({ type: 'result', subtype: 'success', result: "I can't provide that reasoning, but here's the label: stopped on " + model, usage: { input_tokens: 3, output_tokens: 2 } })
  } else emit({ type: 'result', subtype: 'success', result: '{"verdict":"no_issue","why":"answered on ' + model + '"}', usage: { input_tokens: 3, output_tokens: 2 } })
})
`, { mode: 0o755 })
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
beforeEach(() => { for (const f of ['models.log', 'broken.txt', 'stop.txt']) fs.rmSync(path.join(dir, f), { force: true }) })

const ask = { system: 'Judge the turn.', messages: [{ role: 'user' as const, content: 'TASK: x' }], purpose: 'background' as const }
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((b) => b.text ?? '').join('')

describe('a refused one-shot call', () => {
  it('is asked again on the next family, its menu value sent as it is, and answers from there', async () => {
    refuse('opus')
    const r = await sendMessage(ask)
    expect(text(r)).toContain('answered on global.anthropic.claude-fable-5-2[1m]')
    // The main model's Bedrock id goes as no --model (the CLI's default); Fable as the menu's value, as it is.
    expect(models()).toEqual(['opus', 'global.anthropic.claude-fable-5-2[1m]'])
  })

  it('goes Opus, Fable, Sonnet, Sol, Astra, never the small tiers, and fails as a refusal when all refuse', async () => {
    refuse('opus,fable,sonnet,sol,astra')
    await expect(sendMessage(ask)).rejects.toBeInstanceOf(ModelRefusedError)
    expect(models()).toEqual(['opus', 'global.anthropic.claude-fable-5-2[1m]', 'sonnet', 'gpt-6.2-sol', 'gpt-6.2-astra'])
  })

  it('a model this account cannot run is skipped, never the end of the chain', async () => {
    refuse('opus')
    fs.writeFileSync(path.join(dir, 'broken.txt'), 'fable')
    expect(text(await sendMessage(ask))).toContain('answered on sonnet')
    expect(models()).toEqual(['opus', 'global.anthropic.claude-fable-5-2[1m]', 'sonnet'])
  })

  // 2026-12-10: a task label came back "I can't provide that reasoning, but here's the label: ...".
  it('a response the safety classifier stopped part way is asked again on the next family', async () => {
    refuse('')
    fs.writeFileSync(path.join(dir, 'stop.txt'), 'opus')
    expect(text(await sendMessage(ask))).toContain('answered on global.anthropic.claude-fable-5-2[1m]')
    expect(models()).toEqual(['opus', 'global.anthropic.claude-fable-5-2[1m]'])
  })

  it('stopped on every family: what the model went on to write is the last resort, never an error', async () => {
    refuse('')
    fs.writeFileSync(path.join(dir, 'stop.txt'), 'opus,fable,sonnet,sol,astra')
    expect(text(await sendMessage(ask))).toContain('stopped on gpt-6.2-astra')
  })

  it('a call nobody refuses runs once, as before', async () => {
    refuse('')
    expect(text(await sendMessage(ask))).toContain('answered on opus')
    expect(models()).toEqual(['opus'])
  })

  it("the reflection's model call answers through the fallback: the judge reads a verdict, not a failed call", async () => {
    refuse('opus')
    const raw = await callModelDefault()('Judge the turn.', 'TASK: x', 'task-1')
    expect(JSON.parse(raw)).toEqual({ verdict: 'no_issue', why: 'answered on global.anthropic.claude-fable-5-2[1m]' })
    // Both calls went out self-contained: no MCP servers, no memory files, no prompt cache write.
    expect(fs.readFileSync(path.join(dir, 'bare.log'), 'utf8').trim().split('\n').slice(-2)).toEqual(['true,true,true', 'true,true,true'])
  })
})

describe('the claude-cli adapter reads a refusal from its own lines', () => {
  it('the synthetic error reply and the refused result, never a line that only says the word', () => {
    expect(refusalOfLine(JSON.stringify({ type: 'assistant', is_api_error_message: true, error: 'invalid_request', message: { model: '<synthetic>', stop_reason: 'refusal' } }))).toBe('reply')
    // Claude Code's refused result reads "success" with is_error set.
    expect(refusalOfLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, stop_reason: 'refusal' }))).toBe('result')
    expect(refusalOfLine(JSON.stringify({ type: 'result', is_error: false, result: 'a "refusal" is discussed here' }))).toBeNull()
    // The model's own response the classifier stopped part way: the CLI goes on, the one-shot asks another model.
    expect(refusalOfLine(JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', stop_reason: 'refusal' } }))).toBe('classifier')
    expect(refusalOfLine(JSON.stringify({ type: 'user', message: { content: 'a "refusal" here' } }))).toBeNull()
  })

  it('a menu value goes to --model as it is; a Bedrock id from the config still does not', () => {
    const base = { providerConfig: { api: 'claude-cli' as const }, maxTokens: 10, system: '', messages: [] }
    const at = (a: string[]) => a[a.indexOf('--model') + 1]
    expect(at(buildArgs({ ...base, model: 'global.anthropic.claude-fable-5-2[1m]', modelVerbatim: true }))).toBe('global.anthropic.claude-fable-5-2[1m]')
    expect(buildArgs({ ...base, model: 'global.anthropic.claude-opus-5-5' })).not.toContain('--model')
  })
})

describe('an API provider refusal (stopReason refusal), asked again by its catalog ids', () => {
  const rows = [{ id: 'global.anthropic.claude-opus-5-5' }, { id: 'global.anthropic.claude-haiku-5-5' }, { id: 'global.anthropic.claude-sonnet-5-5' }]
  const refusedWith = (txt: string) => ({ content: txt ? [{ type: 'text', text: txt }] : [], stopReason: 'refusal' }) as never
  it('goes to the next family by its id, and a last refusal with words is handed back as it was', async () => {
    const seen: Array<[string, boolean]> = []
    const r = await askAgainOnRefusal(refusedWith(''), 'global.anthropic.claude-opus-5-5', rows, false, async (id, v) => { seen.push([id, v]); return refusedWith('I cannot help with that.') })
    expect(seen).toEqual([['global.anthropic.claude-sonnet-5-5', false]])
    expect(text(r as never)).toBe('I cannot help with that.')
  })
  it("a stop by the caller ends the chain at once", async () => {
    const ac = new AbortController(); ac.abort()
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' })
    await expect(askAgainOnRefusal(refusedWith(''), 'global.anthropic.claude-opus-5-5', rows, false, async () => { throw abortErr }, ac.signal)).rejects.toBe(abortErr)
  })
})
