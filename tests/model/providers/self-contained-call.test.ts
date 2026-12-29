/**
 * A self-contained one-shot call (AdapterCallOptions.selfContained) sends its own prompt and nothing else:
 * no CLAUDE.md files, no MCP servers, no prompt cache write. `claude -p` otherwise adds the instruction
 * files of the server's folder and of the user to every call: about 100K tokens around a 2K prompt, and a
 * judge that reads them judges by them.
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

  it('is what the private-task check is: nothing but the rule and the task reaches the judge', async () => {
    const sendMessage = vi.fn(async () => ({ content: [{ type: 'text', text: '{"pass":true,"reason":"work"}' }], stopReason: 'end_turn' }))
    vi.resetModules()
    vi.doMock('../../../src/model/model.js', () => ({ sendMessage }))
    const { judgeTaskPrivacy } = await import('../../../src/core/private-tasks/privacy-judge.js')
    await judgeTaskPrivacy({ title: 'Fix the login retry', service: 'Tracker' })
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ selfContained: true }))
  })
})
