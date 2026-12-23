/**
 * Class guard: no hook a session gets refuses a thread write for its words or the claims in them.
 *
 * 2026-12-21, the user: freedom first on threads, restrictions later. In one week a hook refused 65
 * thread_create calls (usage-watch's `hook_refused`): the readback check read the thread's words for a
 * claim (done, a cause, a number, a decision with no "Checked:" line, "the rule you set"), and the caller
 * learned the rule only from the refusal. A thread write now goes as sent.
 *
 * Every PreToolUse hook of sessionSettingsHooks (every hook on, a Main session with its own readback, the
 * user's name set) whose matcher takes the call is run for real through /bin/sh, by MCP and through the
 * CLI, in a session whose state makes those claims refusable: the person asked a question, a push is not
 * read back and nothing was read since. The same words on a report op that is no thread write are still
 * refused, so the session is one where a check would bite. A new hook that refuses a thread write fails here.
 * Every example is made up.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { asSh } from '../helpers/hook-shells.js'
import { SHELLS, removeReadbackRoot, session } from './readback-session.js'
import { sessionSettingsHooks } from '../../src/providers/session-settings-hooks.js'
import { OWN_READBACK_MARK } from '../../src/core/sessions/own-readback-mark.js'
import { USER_TEXT_OPS } from '../../src/lib/user-text-ops.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

type Group = { matcher?: string; hooks: Array<{ type: string; command: string }> }
const HOOKS = sessionSettingsHooks({}, { orgRole: 'main', prompt: OWN_READBACK_MARK, userName: 'Alice' }) as Record<string, Group[]>

/** As Claude Code reads a matcher: none or `*` takes every tool, else the tool's name matches it whole. */
const takes = (matcher: string | undefined, tool: string): boolean => !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(tool)

/** Every claim the readback check reads, in one text: a done word, a cause, a number, a phone number, his rule, a "cannot sign in". */
const CLAIMS = 'It is pushed and merged. The pump stopped because the fuse blew. The new kit cost 64 dollars; '
  + 'call the shop at 555-0142. As you said in the rule you set on 12-15, we turn it on. I cannot sign in to the portal.'

/** A call of `op` with every top-level text field it has carrying the claims, and a decision put to the user. */
function callOf(op: string): Record<string, unknown> {
  const args: Record<string, unknown> = { id: 'th-0a1b2c3d4e5f', state: 'needs', ask: 'Turn the pump timer on?', user_kind: 'irreversible', user_kind_why: 'a write to the garden controller' }
  for (const f of USER_TEXT_OPS[op]!.fields) if (!f.includes('.')) args[f] = CLAIMS
  return args
}

/** What each PreToolUse hook that takes the call answers, in session `s`; a refusal names its hook. */
function refusals(s: ReturnType<typeof session>, tool_name: string, tool_input: Record<string, unknown>): string[] {
  const input = JSON.stringify({ session_id: s.sid, transcript_path: '/x.jsonl', cwd: '/home/u/repo', permission_mode: 'bypassPermissions', hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'toolu_thread_1' })
  const out: string[] = []
  for (const [g, group] of (HOOKS.PreToolUse ?? []).entries()) {
    if (!takes(group.matcher, tool_name)) continue
    for (const hook of group.hooks) {
      const r = spawnSync(asSh(SHELLS[0]!), ['-c', hook.command], { input, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u', TMPDIR: s.tmp } })
      if (r.status === 2 || /"permissionDecision"\s*:\s*"(deny|ask)"|"decision"\s*:\s*"block"/.test(r.stdout ?? '')) out.push(`hook ${g} (${group.matcher ?? '*'}): ${(r.stdout || r.stderr).slice(0, 300)}`)
    }
  }
  return out
}

/** A session where a claim is refusable: the person asked, a push is not read back, nothing was read since. */
function primed(): ReturnType<typeof session> {
  const s = session(undefined, { name: 'Alice', leads: true })
  s.ask('why did the pump stop, and is the fix pushed?')
  s.bash('git push origin main')
  return s
}

const THREAD_OPS = Object.keys(USER_TEXT_OPS).filter((op) => op.startsWith('thread_')).sort()

describe('no hook refuses a thread write for its words', () => {
  it('the thread ops with words for the user are known here', () => {
    expect(THREAD_OPS).toEqual(expect.arrayContaining(['thread_create', 'thread_update', 'thread_compact']))
    expect(HOOKS.PreToolUse?.length).toBeGreaterThan(0)
  })

  it('the same words on a report op that is no thread write are still refused (the session is one a check bites in)', () => {
    expect(refusals(primed(), 'mcp__walnut__task_send', { to: 'mk7w2abc', text: CLAIMS }).length).toBeGreaterThan(0)
    expect(refusals(primed(), 'Bash', { command: `walnut tools call task_send '${JSON.stringify({ to: 'mk7w2abc', text: CLAIMS })}'`, description: 'd' }).length).toBeGreaterThan(0)
  })

  it('a thread write chained with a report op in one command is not read with it', () => {
    const send = `walnut tools call task_send '${JSON.stringify({ to: 'mk7w2abc', text: 'Thread opened.' })}'`
    const thread = `walnut tools call thread_create '${JSON.stringify(callOf('thread_create'))}'`
    for (const command of [`${thread} && ${send}`, `${send} && ${thread}`]) expect(refusals(primed(), 'Bash', { command, description: 'd' }), command).toEqual([])
  })

  it.each(THREAD_OPS)('%s by MCP goes as sent', (op) => {
    expect(refusals(primed(), `mcp__walnut__${op}`, callOf(op))).toEqual([])
  })

  it.each(THREAD_OPS)('%s through the CLI goes as sent', (op) => {
    expect(refusals(primed(), 'Bash', { command: `walnut tools call ${op} '${JSON.stringify(callOf(op))}'`, description: 'd' })).toEqual([])
  })
})
