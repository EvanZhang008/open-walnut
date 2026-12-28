/**
 * A self-contained one-shot call (AdapterCallOptions.selfContained) sends its own prompt and nothing else:
 * no CLAUDE.md files, no MCP servers, no prompt cache write. 2026-12-28: each reflection call sent about
 * 48K tokens, 44K of them the server folder's memory files and MCP tool lists, all written to the 1-hour
 * cache at twice the input price for a prompt no later call reads (122M tokens in one week).
 *
 * `claude` is a fake script that records its argv and the two switches it was started with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ClaudeCliAdapter } from '../../../src/model/providers/adapter-claude-cli.js'
import type { AdapterCallOptions } from '../../../src/model/providers/types.js'

let dir = ''
let fake = ''
let seen = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-self-contained-'))
  fake = path.join(dir, 'fake-claude.sh')
  seen = path.join(dir, 'seen.log')
  fs.writeFileSync(fake, `#!/usr/bin/env bash
cat >/dev/null
echo "mds=$CLAUDE_CODE_DISABLE_CLAUDE_MDS cache_off=$DISABLE_PROMPT_CACHING argv=$*" >> ${JSON.stringify(seen)}
echo '{"type":"result","subtype":"success","result":"{}","usage":{"input_tokens":3,"output_tokens":2}}'
`, { mode: 0o755 })
})

afterEach(() => {
  vi.doUnmock('../../../src/model/model.js')
  vi.resetModules()
  fs.rmSync(dir, { recursive: true, force: true })
})

const call = (extra: Partial<AdapterCallOptions> = {}): AdapterCallOptions => ({
  providerConfig: { api: 'claude-cli', claude_cli_command: fake },
  model: 'haiku', maxTokens: 64, system: 'Judge the moment.',
  messages: [{ role: 'user', content: 'the pier lights were left on' }],
  ...extra,
})

describe('a self-contained call', () => {
  it('starts claude with no memory files, no MCP servers and no cache write', async () => {
    await new ClaudeCliAdapter().sendMessage(call({ selfContained: true }))
    const line = fs.readFileSync(seen, 'utf8')
    expect(line).toContain('mds=1 cache_off=1')
    expect(line).toContain('--strict-mcp-config')
    expect(line).toContain('--system-prompt')
  })

  it('leaves every other call as it was', async () => {
    await new ClaudeCliAdapter().sendMessage(call())
    const line = fs.readFileSync(seen, 'utf8')
    expect(line).toContain('mds= cache_off= ')
    expect(line).not.toContain('--strict-mcp-config')
  })

  it('is what every reflection call is', async () => {
    const sendMessage = vi.fn(async () => ({ content: [{ type: 'text', text: '{}' }], stopReason: 'end_turn' }))
    vi.resetModules()
    vi.doMock('../../../src/model/model.js', () => ({ sendMessage }))
    const { callModelDefault } = await import('../../../src/core/org/reflection/judge.js')
    await callModelDefault()('system', 'user', 'task-1')
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ selfContained: true, purpose: 'background' }))
  })
})
