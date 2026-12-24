/**
 * Class guard: no hook a session gets refuses a message, a report, a letter or a thread write for its words
 * or the claims in them, and none sends a finished reply back for them.
 *
 * 2026-12-23, the user: a program scanned replies for words ("because", "merged", "the rule you set") and
 * held them; of 214 holds of one day read one by one, 44 were right. It held an answer
 * that quoted what he had said a minute before. His words: "the real way is a prompt", "do not build these
 * very dumb rules", "think about the root cause". The program is gone; what may be told as fact is one
 * paragraph in the prompt (src/core/tell-and-ask-rule.ts). This keeps a new one from coming back.
 *
 * Every PreToolUse hook of sessionSettingsHooks (every hook on, a Main session with its own readback) whose
 * matcher takes the call is run for real through /bin/sh, by MCP and through the CLI, on every op whose
 * words reach someone (USER_TEXT_OPS), with a text full of claims. Every Stop hook is run on a reply with
 * the same claims. A hook that refuses or sends back fails here. The safety guards (secrets, the user's
 * data, sound, process signals, temp-dir git) read commands and paths, never prose: they stay and pass.
 * Every example is made up.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'
import { sessionSettingsHooks } from '../../src/providers/session-settings-hooks.js'
import { OWN_READBACK_MARK } from '../../src/core/sessions/own-readback-mark.js'
import { USER_TEXT_OPS } from '../../src/lib/user-text-ops.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'no-hook-reads-words-'))
// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest.
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }))

type Group = { matcher?: string; hooks: Array<{ type: string; command: string }> }
const HOOKS = sessionSettingsHooks({}, { orgRole: 'main', prompt: OWN_READBACK_MARK, codexProvider: true }) as Record<string, Group[]>
const SID = '11111111-2222-4333-8444-5555555555aa'

/** As Claude Code reads a matcher: none or `*` takes every tool, else the tool's name matches it whole. */
const takes = (matcher: string | undefined, tool: string): boolean => !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(tool)

/** Claims of every kind in one text: a done word, a cause, a number, a phone number, his rule, a "cannot sign in". */
const CLAIMS = 'It is pushed and merged. The pump stopped because the fuse blew. The new kit cost 64 dollars; '
  + 'call the shop at 555-0142. As you said in the rule you set on 12-15, we turn it on. I cannot sign in to the portal.'

/** A call of `op` with every top-level text field it has carrying the claims, and a decision put to the user. */
function callOf(op: string): Record<string, unknown> {
  const args: Record<string, unknown> = { id: 'th-0a1b2c3d4e5f', to: 'mk7w2abc', text: CLAIMS, state: 'needs', ask: 'Turn the pump timer on?', user_kind: 'irreversible', user_kind_why: 'a write to the garden controller' }
  for (const f of USER_TEXT_OPS[op]!.fields) if (!f.includes('.')) args[f] = CLAIMS
  return args
}

const run = (command: string, input: string) =>
  spawnSync(asSh(HOOK_SHELLS[0]!), ['-c', command], { input, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u', TMPDIR: TMP } })
const blocks = (r: { status: number | null; stdout: string | null }): boolean =>
  r.status === 2 || /"permissionDecision"\s*:\s*"(deny|ask)"|"decision"\s*:\s*"block"/.test(r.stdout ?? '')

/** What each PreToolUse hook that takes the call answers; a refusal names its hook. */
function refusals(tool_name: string, tool_input: Record<string, unknown>): string[] {
  const input = JSON.stringify({ session_id: SID, transcript_path: '/x.jsonl', cwd: '/home/u/repo', permission_mode: 'bypassPermissions', hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'toolu_words_1' })
  const out: string[] = []
  for (const [g, group] of (HOOKS.PreToolUse ?? []).entries()) {
    if (!takes(group.matcher, tool_name)) continue
    for (const hook of group.hooks) {
      const r = run(hook.command, input)
      if (blocks(r)) out.push(`hook ${g} (${group.matcher ?? '*'}): ${(r.stdout || r.stderr).slice(0, 300)}`)
    }
  }
  return out
}

const OPS = Object.keys(USER_TEXT_OPS).sort()

describe('no hook reads what a session says', () => {
  it('the ops with words for someone are known here, and the hooks are mounted', () => {
    expect(OPS).toEqual(expect.arrayContaining(['task_send', 'human_inbox_send', 'thread_create', 'thread_update']))
    expect(HOOKS.PreToolUse?.length).toBeGreaterThan(0)
  })

  it.each(OPS)('%s by MCP goes as sent', (op) => {
    expect(refusals(`mcp__walnut__${op}`, callOf(op))).toEqual([])
  })

  it.each(OPS)('%s through the CLI goes as sent', (op) => {
    expect(refusals('Bash', { command: `walnut tools call ${op} '${JSON.stringify(callOf(op))}'`, description: 'd' })).toEqual([])
  })

  it('a reply full of claims ends the turn: no Stop hook sends it back for its words', () => {
    // `walnut` is not on this PATH, so a hook that asks the server (the unanswered-request reminder) answers nothing.
    const input = JSON.stringify({ session_id: SID, transcript_path: '/x.jsonl', cwd: '/home/u/repo', hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: CLAIMS })
    const sent: string[] = []
    for (const group of HOOKS.Stop ?? []) for (const hook of group.hooks) if (blocks(run(hook.command, input))) sent.push(hook.command.slice(0, 120))
    expect(sent).toEqual([])
  })
})
