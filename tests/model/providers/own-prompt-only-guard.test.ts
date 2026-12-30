/**
 * A model call Walnut makes for itself (a check, a title, a summary) reads its caller's prompt and nothing else:
 * no CLAUDE.md or memory file, no MCP server's tool list, no hook's text. `claude -p` adds all of these to every
 * call otherwise, and a judge that reads them judges by them.
 *
 * The first part runs the adapter against a fake `claude` that records how it was started; the second reads the
 * source, so a new way to start one fails here until it keeps those files out too.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ClaudeCliAdapter } from '../../../src/model/providers/adapter-claude-cli.js'
import { closeAccountDoors } from '../../../src/core/leader/switch/doors.js'
import type { AdapterCallOptions } from '../../../src/model/providers/types.js'

let dir = ''
let fake = ''
let seen = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-own-prompt-'))
  fake = path.join(dir, 'fake-claude.sh')
  seen = path.join(dir, 'seen.log')
  fs.writeFileSync(fake, `#!/usr/bin/env bash
cat >/dev/null
settings= prev=
for arg in "$@"; do
  # Walnut hands a long or private value over in a file.
  if [ "$prev" = --settings ]; then if [ -f "$arg" ]; then settings=$(cat "$arg"); else settings=$arg; fi; fi
  prev=$arg
done
echo "settings=$settings mds=$CLAUDE_CODE_DISABLE_CLAUDE_MDS mem=$CLAUDE_CODE_DISABLE_AUTO_MEMORY cache_off=$DISABLE_PROMPT_CACHING argv=$*" >> ${JSON.stringify(seen)}
echo '{"type":"result","subtype":"success","result":"{}","usage":{"input_tokens":3,"output_tokens":2}}'
`, { mode: 0o755 })
})

afterEach(() => {
  closeAccountDoors(null)
  fs.rmSync(dir, { recursive: true, force: true })
})

const call = (extra: Partial<AdapterCallOptions> = {}): AdapterCallOptions => ({
  providerConfig: { api: 'claude-cli', claude_cli_command: fake },
  model: 'haiku', maxTokens: 64, system: 'Judge the moment.',
  messages: [{ role: 'user', content: 'the pier lights were left on' }],
  ...extra,
})

const ROOT = path.resolve(import.meta.dirname, '../../..')
const source = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('a call of the claude-cli adapter', () => {
  const clean = (line: string): void => {
    expect(line).toContain('mds=1 mem=1 ')
    expect(line).toContain('--strict-mcp-config')
    expect(line).toContain('settings={"disableAllHooks":true} ')
    expect(line).toContain('--system-prompt')
  }

  it('reads no instruction file, MCP server or hook, whoever calls and whatever they pass', async () => {
    const adapter = new ClaudeCliAdapter()
    await adapter.sendMessage(call())
    await adapter.sendMessage(call({ purpose: 'background', messages: [{ role: 'user', content: 'a second question' }] }))
    await adapter.sendMessageStream(call({ messages: [{ role: 'user', content: 'a third question' }] }))
    const lines = fs.readFileSync(seen, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(3)
    for (const line of lines) clean(line)
  })

  it('still answers where the organization manages the MCP servers, and asks such a claude only once', async () => {
    const body = fs.readFileSync(fake, 'utf8').replace('cat >/dev/null\n', `cat >/dev/null
case " $* " in *" --strict-mcp-config "*) echo refused >> ${JSON.stringify(seen)}
  echo 'You cannot use --strict-mcp-config when an enterprise MCP config is present' >&2; exit 1;; esac
`)
    fs.writeFileSync(fake, body, { mode: 0o755 })
    const adapter = new ClaudeCliAdapter()
    await adapter.sendMessage(call())
    await adapter.sendMessage(call({ messages: [{ role: 'user', content: 'a second question' }] }))
    const lines = fs.readFileSync(seen, 'utf8').trim().split('\n')
    expect(lines.map((l) => l.startsWith('refused'))).toEqual([true, false, false])
    for (const line of lines.slice(1)) {
      expect(line).toContain('settings={"disableAllHooks":true} mds=1 mem=1 ')
      expect(line).not.toContain('--strict-mcp-config')
    }
    // On a copy of the person's data it fails instead: a server there reaches their real accounts.
    closeAccountDoors('a copy of the data')
    await expect(adapter.sendMessage(call({ messages: [{ role: 'user', content: 'a third question' }] }))).rejects.toThrow('--strict-mcp-config')
  })

  it('writes no prompt cache only when its caller says so', async () => {
    await new ClaudeCliAdapter().sendMessage(call())
    await new ClaudeCliAdapter().sendMessage(call({ uncached: true }))
    const [plain, uncached] = fs.readFileSync(seen, 'utf8').trim().split('\n')
    expect(plain).toContain('cache_off= ')
    expect(uncached).toContain('cache_off=1 ')
  })
})

describe('every way Walnut starts a one-shot claude (source)', () => {
  /** What keeps the instruction files out of each. */
  const STARTERS: Record<string, RegExp[]> = {
    'src/model/providers/adapter-claude-cli.ts': [/Object\.assign\(env, NO_INSTRUCTION_FILES_ENV\)/],
    'src/providers/inline-subagent.ts': [/settingSources = slim \? '' : undefined/, /bare = slim/],
    'src/providers/micro-claude-warm.ts': [/'--setting-sources', '',\s+'--bare'/],
  }
  const files = (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).map((f) => path.posix.join('src', f.split(path.sep).join('/')))

  it('is listed with what keeps the instruction files out', () => {
    const starters = files.filter((f) => !f.endsWith('oneshot-client.ts') && /\bstartOneShot\(/.test(source(f))).sort()
    expect(starters, 'a new starter: keep CLAUDE.md files, MCP servers and hooks out of its prompt, then list it').toEqual(Object.keys(STARTERS).sort())
    for (const [file, marks] of Object.entries(STARTERS)) {
      for (const mark of marks) expect(source(file), file).toMatch(mark)
      expect(source(file).match(/\bstartOneShot\(/g), `${file}: a second start keeps them out too, then gets its own mark`).toHaveLength(1)
    }
  })

  it('has no other file that writes the arguments of a claude -p', () => {
    // The flag in an argument list with claude's stream formats, or in a direct start of a claude.
    const writes = /^\s*[^\s*/].*['"](?:-p|--print)['"]\s*,\s*['"]--(?:in|out)put-format['"]|^\s*['"](?:-p|--print)['"]\s*,\s*['"]--(?:in|out)put-format['"]|\b(?:spawn|exec)\w*\(\s*[^,()]*claude[^,()]*,\s*\[[^\]]*['"](?:-p|--print)['"]/im
    expect(files.filter((f) => writes.test(source(f))).sort())
      // The last one starts the user's own chats, which do read their files.
      .toEqual([...Object.keys(STARTERS), 'src/providers/claude-session-argv.ts'].sort())
  })

  it('runs an inline subagent slim, the form that loads no settings and no CLAUDE.md', () => {
    const calls = files.filter((f) => f !== 'src/providers/inline-subagent.ts')
      .flatMap((f) => [...source(f).matchAll(/\brunInlineSubagent\(\{[\s\S]*?\n\s*\}\)/g)].map((m) => ({ f, text: m[0] })))
    expect(calls.length).toBeGreaterThan(0)
    for (const { f, text } of calls) expect(text, f).toMatch(/\bslim: true\b/)
  })
})
