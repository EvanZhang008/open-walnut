/**
 * The readback check run for real, for the test files of src/providers/readback-guard-hook.ts: the exact
 * commands Walnut puts in `--settings`, through a POSIX shell, with the JSON Claude Code hands each hook on
 * stdin, against a state folder of its own per session.
 *
 * MACHINE SAFETY: the hook reads its stdin and writes only its state file under the test's own temp folder;
 * every command in an event is data in that JSON and never runs.
 */
import { expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'
import { READBACK_GUARD_COMMAND, READBACK_CHECK_COMMAND, READBACK_PRE_COMMAND, READBACK_PROMPT_COMMAND, HELD_NOTE, QUIET_NOTE, readbackGuardHooks } from '../../src/providers/readback-guard-hook.js'
import { HIDDEN_FROM_CHAT_MARK, heldForReadback, hiddenFromChat, sentBackReply } from '../../src/lib/hidden-from-chat.js'

export const SHELLS = HOOK_SHELLS
/** Every session's state folder is under it; a test file removes it when it ends (`afterAll(removeReadbackRoot)`). */
export const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'readback-guard-'))
export const removeReadbackRoot = (): void => fs.rmSync(ROOT, { recursive: true, force: true })

/**
 * Class guard: at most this many hook runs a test. Each is a shell and an awk start (about 60 ms on a busy
 * dev host, more on a slow CI runner), so a test's time grows with its runs: 2026-12-18 the per-shell
 * write test made about 240 and timed out on CI at 15 s, four times. A test past it says so: split it
 * (it.each per entry), never raise the timeout.
 */
export const HOOK_RUNS_PER_TEST = 100
const runs = new Map<string, number>()
function countRun(): void {
  const st = expect.getState()
  const key = `${st.testPath ?? ''} > ${st.currentTestName ?? '(outside a test)'}`
  const k = (runs.get(key) ?? 0) + 1
  runs.set(key, k)
  if (k > HOOK_RUNS_PER_TEST) throw new Error(`${key}: more than ${HOOK_RUNS_PER_TEST} readback hook runs in one test; split it (it.each per entry)`)
}

let n = 0
type Hooked = { hooks: Array<{ command: string }> }
/** The commands of each event as readbackGuardHooks gives them for a user of this name (it sets his name's words first), or of a session that leads. */
function namedCommands(name: string | null, leads = false): Record<string, string> {
  const h = readbackGuardHooks({}, name, leads) as Record<string, Hooked[]>
  const of = (ev: string) => h[ev]![0]!.hooks[0]!.command
  return { PostToolUse: of('PostToolUse'), Warm: of('PostToolUse'), Stop: of('Stop'), UserPromptSubmit: of('UserPromptSubmit'), PreToolUse: of('PreToolUse'), PostToolUseFailure: of('PostToolUseFailure') }
}
/** One session's hook, in a state folder of its own; `name`: the user's own name, as his config sets it; `leads`: a session that leads others. */
export function session(shell = SHELLS[0], opts: { warm?: boolean; name?: string; leads?: boolean } = {}) {
  const named = opts.name === undefined && !opts.leads ? null : namedCommands(opts.name ?? null, opts.leads)
  const tmp = fs.mkdtempSync(path.join(ROOT, 's-'))
  const sid = `sess-${++n}`
  // The hook's clock, when a test sets one (WRB_NOW, seconds): what a day keeps is read by it.
  let now: number | undefined
  const at = (seconds: number): void => { now = seconds }
  const call = (event: Record<string, unknown>, opts: { ascii?: boolean } = {}) => {
    let input = JSON.stringify({ session_id: sid, transcript_path: '/x.jsonl', cwd: '/home/u/repo', permission_mode: 'bypassPermissions', ...event })
    // Some CLIs write every non-ASCII character as a \u escape.
    if (opts.ascii) input = input.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
    // The PostToolUse command carries the program and writes it; the other two run the file it wrote.
    const ev = event.hook_event_name
    countRun()
    const command = named ? named[ev as string]! : ev === 'PostToolUse' || ev === 'Warm' ? READBACK_GUARD_COMMAND : ev === 'Stop' ? READBACK_CHECK_COMMAND : ev === 'UserPromptSubmit' ? READBACK_PROMPT_COMMAND : READBACK_PRE_COMMAND
    const r = spawnSync(asSh(shell), ['-c', command], { input, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u', TMPDIR: tmp, ...(now === undefined ? {} : { WRB_NOW: String(now) }) } })
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    return r.stdout ? JSON.parse(r.stdout) as Record<string, any> : null
  }
  let id = 0
  const post = (tool_name: string, tool_input: Record<string, unknown>, response: unknown = { stdout: 'ok' }) =>
    call({ hook_event_name: 'PostToolUse', tool_name, tool_input, tool_response: response, tool_use_id: `toolu_${++id}` })?.hookSpecificOutput?.additionalContext as string | undefined
  /** A call one of the session's subagents made: Claude Code runs the session's own hooks for it, with the subagent's id. */
  const agentPost = (agent_id: string, tool_name: string, tool_input: Record<string, unknown>, response: unknown = { stdout: 'ok' }) =>
    call({ agent_id, agent_type: 'Explore', hook_event_name: 'PostToolUse', tool_name, tool_input, tool_response: response, tool_use_id: `toolu_${++id}` })
  const bash = (command: string) => post('Bash', { command, description: 'd' })
  /** A call that failed (PostToolUseFailure: a command that exited non-zero, a tool that errored): it answers nothing. */
  const fail = (tool_name: string, tool_input: Record<string, unknown>, error = 'Exit code 1') => {
    expect(call({ hook_event_name: 'PostToolUseFailure', tool_name, tool_input, error, tool_use_id: `toolu_${++id}` })).toBeNull()
  }
  // Class guard, on every hold of every test in this file: a reply the check holds is shown in no chat, so its
  // reason is a hidden note that marks the reply as sent back (`heldIsHidden`); a refused call hides nothing.
  const stop = (text: string, opts: { active?: boolean; ascii?: boolean } = {}) => {
    const r = call({ hook_event_name: 'Stop', stop_hook_active: !!opts.active, last_assistant_message: text }, opts) as { decision?: string; reason?: string } | null
    if (r) heldIsHidden(r.reason)
    return r
  }
  const pre = (tool_name: string, tool_input: Record<string, unknown>) => {
    const r = call({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: `toolu_${++id}` })?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined
    expect(r?.permissionDecisionReason ?? '').not.toContain(HIDDEN_FROM_CHAT_MARK)
    return r
  }
  /** A message reaches the session (the person's, or a Walnut envelope). */
  const ask = (prompt: string) => call({ hook_event_name: 'UserPromptSubmit', prompt })
  const state = () => {
    const dir = fs.readdirSync(tmp).find((d) => d.startsWith('walnut-readback-'))
    const f = dir ? path.join(tmp, dir, sid) : ''
    return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
  }
  // Any earlier tool call on this host wrote the program (another session's counts too).
  if (opts.warm !== false) call({ hook_event_name: 'Warm' })
  return { post, agentPost, bash, fail, stop, pre, ask, state, at, tmp, sid }
}

/** The line Claude Code writes into the session when a Stop hook holds a reply (read from the CLI's own stream). */
export const feedback = (reason: string | undefined) => `Stop hook feedback:\n${reason ?? ''}`
export function heldIsHidden(reason: string | undefined): void {
  // (The hold of one more update before the looking is done opens with the shorter note: nothing more is asked for.)
  const note = [HELD_NOTE, QUIET_NOTE].find((x) => reason?.startsWith(x))
  expect(note, reason).toBeDefined()
  expect(reason?.slice(note!.length), reason).toMatch(/^Walnut readback: /)
  expect(hiddenFromChat(feedback(reason)) && heldForReadback(feedback(reason)), reason).toBe(true)
  // The reply stays in the chat, and the note never asks for it again (2026-12-23).
  expect(sentBackReply(feedback(reason), new Date().toISOString()), reason).toBe(false)
  expect(reason!.slice(note!.length), reason).not.toMatch(/write (it|your reply|that one) again|again, whole|does not see|never saw|is not shown/i)
}

/** The cause hold lets this reply go, however short it is: the reply before it stays in the chat. */
export function settles(s: { stop: (text: string, opts?: { active?: boolean }) => { reason?: string } | null }, text: string): void {
  expect(s.stop(text, { active: true }), text).toBeNull()
}

/** The alternatives of a word list of the check, as it joins them: a class guard walks them, so a new one with no example fails. */
export function listEntries(list: string): RegExp[] {
  const body = list.slice(1, -1)
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') i++
    else if (c === '[') { while (body[i] !== ']') i++ }
    else if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === '|' && depth === 0) { out.push(body.slice(from, i)); from = i + 1 }
  }
  out.push(body.slice(from))
  return out.map((e) => new RegExp(e, 'u'))
}
