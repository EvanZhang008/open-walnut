/**
 * A machine's own guards, asked before Walnut runs something there for somebody else.
 *
 * A person protects a machine with PreToolUse hooks in its Claude Code settings: a hook that refuses
 * a write to a live account, a push, a review sent out. They run in the sessions of that machine.
 * A command another machine's session sends here (host_exec) passed none of them: it was judged by
 * the hooks of the machine it came FROM, and a machine with no hooks (a fresh pod) judged nothing,
 * while the command ran with this machine's sign-ins.
 *
 * So the machine that runs a line asks its own guards first, wherever the line came from. Walnut adds
 * no rule and no approval of its own: what the hooks let through runs, what they refuse does not, and
 * their own words go back to the caller.
 *
 * Which hooks: PreToolUse in the account's settings.json and in the machine's managed settings, the
 * files that hold for every session here. Not a project's settings (a cloned repository would bring
 * its own programs) and not a plugin's hooks.
 *
 * As which tool: a line from elsewhere is a host_exec call and runs as Bash, so the guards of both
 * are asked, all at once. A guard installed for both is asked as host_exec first and as Bash only
 * when that passed: its rule for a line from elsewhere ("cannot ask for approval from there") comes
 * before it would ring a person's phone and wait.
 *
 * A guard that gives no answer is a no, unlike in a session, where the engine goes on past a hook
 * that crashed or ran out of time: there a person sees the error beside the command; here the line
 * would run on a signed-in machine with nobody told that nothing checked it. A machine with no guards
 * installed runs the line, as it runs its own sessions' lines, and the answer says so.
 *
 * Who asks: exec.run (host-exec-core.ts), mcp.call (host-mcp-core.ts), a trigger's check
 * (daemon-trigger-runs.ts, daemon-trigger-commands.ts) and a project's script (workspace-core.ts).
 * Ratchet: tests/providers/host-guards-paths-ratchet.test.ts. Doc: docs/reference/agent-guards.md.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { clause, errClause } from '../utils/format.js'
import type { ChildProcessUse } from './daemon-child-spawn.js'

/** How one short program of this daemon ended (trigger-check-core.ts runCheckProcess, handed in as `run`). */
export interface ProgramEnd { exitCode: number | null; signal: string | null; stdout: string; stderrTail: string; timedOut: boolean; stdoutOverflow: boolean; spawnError?: string }
/** The daemon's one bounded runner of a short program: its own process group, a deadline, its output capped. */
export type RunProgram = (p: { run: string; cwd: string; timeoutSeconds: number }, stdin: string, o: { env: NodeJS.ProcessEnv; childProcess: ChildProcessUse<'spawn'>; signal: AbortSignal; startLine: string; exitGraceMs: number }) => Promise<ProgramEnd>

const HOST_EXEC_TOOL = 'mcp__walnut__host_exec'
const HOST_MCP_TOOL = 'mcp__walnut__host_mcp_call'

/**
 * How long all guards of one call may take together. Walnut's own number: the server waits 30 s for
 * a run to start (host-exec.ts REPLY_MARGIN_MS), so the answer must be out before that.
 */
export const GUARDS_ANSWER_MS = 25_000
/** A hook's time when its settings name none (the engine's own default is longer than GUARDS_ANSWER_MS). */
const HOOK_DEFAULT_S = 60
/** A guard's words as the caller reads them. */
const REASON_MAX = 4_000

/** How long a hook that exited may keep its output open (a child it left behind): what it said by then is its answer. */
const EXIT_GRACE_MS = 300

/** What is about to run here. `host`: the name the caller used for this machine. */
export type GuardedCall =
  | { kind: 'line'; command: string; argv?: string[]; cwd: string; host?: string; taskId?: string | null; taskDir?: string | null }
  | { kind: 'mcp'; server: string; tool: string; arguments: Record<string, unknown>; cwd: string; host?: string; taskId?: string | null }

export type RefusalKind =
  /** A guard said no. */
  | 'refused'
  /** A guard wants a person's yes, and nobody can be asked from another machine's command. */
  | 'asks'
  /** A guard changes the call in a way Walnut cannot carry out here. */
  | 'changes'
  /** A guard gave no answer: it crashed, ran out of time, or Walnut cannot run its kind here. */
  | 'no_answer'

export interface GuardRefusal { kind: RefusalKind; reason: string }

/** `guards`: how many were asked; 0 on a machine with none for this call. */
export interface GuardVerdict { guards: number; ms: number; /** The person turned these checks off. */ off?: true; refusal?: GuardRefusal; /** The line a guard put in the place of the one asked about. */ command?: string }

interface Hook { type?: unknown; command?: unknown; args?: unknown; timeout?: unknown; async?: unknown; asyncRewake?: unknown; if?: unknown }
interface HookGroup { matcher?: unknown; hooks?: unknown }
interface Settings { disableAllHooks?: unknown; allowManagedHooksOnly?: unknown; env?: unknown; hooks?: { PreToolUse?: unknown } }

export interface HostGuardsDeps {
  home: string
  run: RunProgram
  /** Where the account's Claude Code settings are (default `<home>/.claude`). */
  configDir?: string
  /** The env a hook starts with: that of a host_exec run here. Read at each call. */
  env: () => NodeJS.ProcessEnv
  /** How a hook's program starts (daemon-child-spawn.ts); default node's. */
  childProcess?: ChildProcessUse<'spawn'>
  platform?: NodeJS.Platform
  /** The machine's managed settings files (tests); default the engine's own places. */
  managedFiles?: readonly string[]
  /** Whether the user's switch leaves the guards on (config `session.host_guards`). */
  on?: () => boolean | Promise<boolean>
  /** How long all guards of one call may take together; default GUARDS_ANSWER_MS. */
  answerMs?: number
  /** The line its hooks' starts wait in, where starts go through the spawn pool: a command never waits behind the checks. */
  startLine?: string
  now?: () => number
  log?: (level: 'info' | 'warn', message: string, fields?: Record<string, unknown>) => void
}

/** `signal`: the call was called off (a stop, a handover): its hooks are ended and the verdict is a refusal. `answerMs`: what this call's asker has, when that is less. */
export interface JudgeOptions { signal?: AbortSignal; answerMs?: number }
export interface HostGuards { judge(call: GuardedCall, o?: JudgeOptions): Promise<GuardVerdict> }

// ── The settings ──

/** Where the engine keeps the settings a machine's owner manages. */
function managedPlaces(platform: NodeJS.Platform): { file: string; dir: string } {
  const root = platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code'
  return { file: path.join(root, 'managed-settings.json'), dir: path.join(root, 'managed-settings.d') }
}

async function managedFilesOf(platform: NodeJS.Platform): Promise<string[]> {
  const { file, dir } = managedPlaces(platform)
  const more = await fsp.readdir(dir).catch(() => [] as string[])
  return [file, ...more.filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort().map((f) => path.join(dir, f))]
}

/** A settings file, null when there is none. Throws when it is there and cannot be read: its guards are then unknown. */
async function readSettings(file: string): Promise<Settings | null> {
  let text: string
  try { text = (await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, '') } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new Error(`${file} cannot be read (${code ?? (err as Error).message})`)
  }
  if (!text.trim()) return null
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Settings
  } catch { /* said below */ }
  throw new Error(`${file} is not valid JSON`)
}

// ── Which hooks a call meets ──

/** The engine's matcher: none or `*` is every tool; letters, digits, `_`, `-`, `|` and `,` are names; else a regular expression. */
export function matcherTakes(matcher: unknown, tool: string): boolean {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true
  if (typeof matcher !== 'string') return false
  if (/^[\w\s|,-]+$/.test(matcher)) return matcher.split(/[|,]/).some((m) => m.trim() === tool)
  // One that does not compile guards something nobody can tell: it takes the call, and its hook is asked.
  try { return new RegExp(matcher).test(tool) } catch { return true }
}

/** What may stand in front of a command in its part of a line: a keyword, a redirection, an assignment. */
const IN_FRONT = /^(?:(?:if|then|elif|else|while|until|do|time|coproc|!)(?=\s|$)|(?:\d*|&)(?:<|>>?|>\|)&?\s*\S+|[A-Za-z_]\w*\+?=\S*(?=\s))\s*/
/** A program that runs the command behind it. Its options are not parsed: any of its next words may be that command. */
const RUNS_ANOTHER = /^(?:\S*\/)?(?:sudo|doas|env|nohup|nice|ionice|time|timeout|stdbuf|setsid|flock|chrt|taskset|command|builtin|exec|xargs|watch)\s/
const WORDS_TRIED = 24
/**
 * Between two commands of a line; the `&` of `2>&1` and the bar of `>|` are parts of a redirection. `&>` is cut
 * all the same: in a plain sh its `&` ends the command, and one cut too many only asks a hook more.
 */
const BETWEEN = /&&|\|\||(?<![<>])&|(?<!>)\||[;\n(){}]/

/** `glob` (only `*` is special) against the whole text, in one pass: a rule with many stars never holds the loop. */
function globTakes(glob: string, text: string): boolean {
  const parts = glob.split('*')
  if (parts.length === 1) return text === glob
  const first = parts[0]!
  const last = parts.at(-1)!
  if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false
  let at = first.length
  const end = text.length - last.length
  for (const p of parts.slice(1, -1)) {
    const i = text.indexOf(p, at)
    if (i < 0 || i + p.length > end) return false
    at = i + p.length
  }
  return true
}

/**
 * A hook's `if` (`Bash(git *)`): whether it takes this call. Each part of the line between shell
 * operators counts, as it is and without what stands in front of its command (IN_FRONT); behind a
 * program that runs another, every next word may be the command (one more hook asked, never one less). A line whose
 * parts cannot be told apart (a substitution, a quote around an operator) meets the hook, as in the engine.
 */
export function conditionTakes(condition: unknown, tool: string, command: string | undefined): boolean {
  if (typeof condition !== 'string' || !condition.trim()) return true
  const m = /^([^(]+)(?:\(([\s\S]*)\))?$/.exec(condition.trim())
  if (!m) return true
  if (!matcherTakes(m[1]!.trim(), tool)) return false
  const rule = m[2]
  if (rule === undefined || rule === '' || rule === '*' || command === undefined) return true
  if (/[`'"\\]|\$[({]|<<|[<>]\(/.test(command)) return true
  const glob = rule.replace(/:\*$/, ' *')
  const bare = glob.endsWith(' *') ? glob.slice(0, -2) : null
  return command.split(BETWEEN).some((part) => {
    let text = part.replace(/\s+/g, ' ').trim()
    for (;;) {
      if (globTakes(glob, text) || text === bare) return true
      if (RUNS_ANOTHER.test(text)) {
        for (let i = 0, at = text.indexOf(' '); at > 0; i++, at = text.indexOf(' ', at + 1)) {
          if (i === WORDS_TRIED) return true // more words than are tried: the hook is asked
          const rest = text.slice(at + 1)
          if (globTakes(glob, rest) || rest === bare) return true
        }
        return false
      }
      const next = text.replace(IN_FRONT, '')
      if (next === text || !next) return false
      text = next
    }
  })
}

interface Ask { tool: string; input: Record<string, unknown>; command?: string }

/** The tools a call is judged as, in the order one guard is asked. */
function asksOf(call: GuardedCall): Ask[] {
  const host = call.host ? { host: call.host } : {}
  if (call.kind === 'mcp') {
    // The engine names a server's tools with every other character as `_`.
    const part = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_')
    return [
      { tool: HOST_MCP_TOOL, input: { ...host, server: call.server, tool: call.tool, arguments: call.arguments } },
      { tool: `mcp__${part(call.server)}__${part(call.tool)}`, input: call.arguments },
    ]
  }
  return [
    { tool: HOST_EXEC_TOOL, input: { ...host, ...(call.argv ? { argv: call.argv } : { command: call.command }), cwd: call.cwd } },
    { tool: 'Bash', input: { command: call.command, description: 'Run a command another machine sent' }, command: call.command },
  ]
}

// ── One guard's answer ──

type Said = { refusal?: GuardRefusal; /** What the guard puts in the place of the call's input. */ updated?: Record<string, unknown> }

const cut = (s: string) => { const t = s.trim(); return t.length > REASON_MAX ? `${t.slice(0, REASON_MAX)}…` : t }
const nameOf = (h: Hook) => (typeof h.command === 'string' ? h.command.replace(/\s+/g, ' ').trim().slice(0, 160) : `type ${String(h.type)}`)
const noAnswer = (h: Hook, why: string): Said => ({ refusal: { kind: 'no_answer', reason: `The guard \`${nameOf(h)}\` ${clause(why)}.` } })

/** The engine's reading of a PreToolUse hook: exit 2 refuses with its stderr, exit 0 may refuse in JSON. */
export function readHook(h: Hook, r: ProgramEnd, limitMs: number): Said {
  if (r.timedOut) return noAnswer(h, `gave no answer in ${Math.round(limitMs / 1000)} s`)
  if (r.spawnError) return noAnswer(h, `did not start: ${r.spawnError}`)
  if (r.stdoutOverflow) return noAnswer(h, 'printed more than an answer can hold')
  if (r.exitCode === 2) return { refusal: { kind: 'refused', reason: cut(r.stderrTail) || `The guard \`${nameOf(h)}\` refused it and gave no reason.` } }
  if (r.exitCode !== 0) {
    const how = r.exitCode === null ? `was ended by ${r.signal ?? 'a signal'}` : `failed (exit ${r.exitCode})`
    return noAnswer(h, `${how}${r.stderrTail.trim() ? `: ${r.stderrTail.trim().slice(-400)}` : ''}`)
  }
  const out = r.stdout.trim()
  if (!out.startsWith('{')) return {}
  let said: Record<string, unknown>
  try { said = JSON.parse(out) as Record<string, unknown> } catch { return noAnswer(h, 'printed JSON that cannot be read') }
  const own = (said.hookSpecificOutput && typeof said.hookSpecificOutput === 'object' ? said.hookSpecificOutput : {}) as Record<string, unknown>
  const text = (...all: unknown[]) => cut(String(all.find((x) => typeof x === 'string' && x.trim()) ?? '')) || `The guard \`${nameOf(h)}\` gave no reason.`
  if (said.continue === false) return { refusal: { kind: 'refused', reason: text(said.stopReason, own.permissionDecisionReason) } }
  const decision = own.permissionDecision ?? said.decision
  if (decision === 'deny' || decision === 'block') return { refusal: { kind: 'refused', reason: text(own.permissionDecisionReason, said.reason) } }
  if (decision === 'ask' || decision === 'defer') return { refusal: { kind: 'asks', reason: text(own.permissionDecisionReason, said.reason) } }
  return own.updatedInput && typeof own.updatedInput === 'object' && !Array.isArray(own.updatedInput) ? { updated: own.updatedInput as Record<string, unknown> } : {}
}

/**
 * What a guard's changed input makes of the call: nothing (the same again), another line for a line,
 * or a change Walnut cannot carry out, which is said: running the call as it was would pass over the guard.
 */
function changeOf(ask: Ask, call: GuardedCall, updated: Record<string, unknown>, h: Hook): Said & { command?: string } {
  const cannot = (what: string): Said => ({ refusal: { kind: 'changes', reason: `The guard \`${nameOf(h)}\` changes ${what}.` } })
  const same = (k: string) => JSON.stringify(updated[k]) === JSON.stringify(ask.input[k])
  if (call.kind === 'mcp') {
    const moved = Object.keys({ ...ask.input, ...updated }).filter((k) => (k in updated || ask.tool !== HOST_MCP_TOOL) && !same(k))
    return moved.length ? cannot(`what the tool is called with (${moved.slice(0, 5).join(', ')})`) : {}
  }
  const moved = ['argv', 'cwd', 'host'].filter((k) => k in updated && k in ask.input && !same(k))
  if (moved.length) return cannot(`the command's ${moved.join(', ')}`)
  return typeof updated.command === 'string' && updated.command !== call.command ? { command: updated.command } : {}
}

export function createHostGuards(deps: HostGuardsDeps): HostGuards {
  const now = deps.now ?? (() => performance.now())
  const mostMs = deps.answerMs ?? GUARDS_ANSWER_MS

  /** The PreToolUse groups that hold for every session of this machine, and the env its settings add. */
  async function installed(): Promise<{ groups: HookGroup[]; env: Record<string, string> }> {
    const dir = deps.configDir ?? path.join(deps.home, '.claude')
    const managedFiles = deps.managedFiles ?? await managedFilesOf(deps.platform ?? process.platform)
    const [user, ...managed] = await Promise.all([readSettings(path.join(dir, 'settings.json')), ...managedFiles.map(readSettings)])
    const own = managed.some((s) => s?.allowManagedHooksOnly === true) || user?.disableAllHooks === true ? [] : [user]
    const groups = [...own, ...managed].flatMap((s) => (Array.isArray(s?.hooks?.PreToolUse) ? s.hooks.PreToolUse as HookGroup[] : []))
    const added: Record<string, string> = {}
    for (const s of [user, ...managed]) {
      for (const [k, v] of Object.entries(s?.env && typeof s.env === 'object' ? s.env as Record<string, unknown> : {})) if (typeof v === 'string') added[k] = v
    }
    return { groups, env: added }
  }

  function hooksFor(groups: readonly HookGroup[], ask: Ask): Hook[] {
    const out = new Map<string, Hook>()
    for (const g of groups) {
      if (!g || typeof g !== 'object' || !matcherTakes(g.matcher, ask.tool)) continue
      for (const h of Array.isArray(g.hooks) ? g.hooks as Hook[] : []) {
        // One that runs beside the call never stops it, in the engine either.
        if (!h || typeof h !== 'object' || h.async === true || h.asyncRewake === true || !conditionTakes(h.if, ask.tool, ask.command)) continue
        out.set(JSON.stringify([h.type, h.command, h.args]), h) // the same program twice runs once, as in the engine
      }
    }
    return [...out.values()]
  }

  async function askOne(h: Hook, stdin: string, cwd: string, env: NodeJS.ProcessEnv, leftMs: number, signal: AbortSignal): Promise<Said> {
    if (h.type !== 'command' || typeof h.command !== 'string' || !h.command.trim()) return noAnswer(h, 'is of a kind only a Claude Code session can run')
    const own = typeof h.timeout === 'number' && h.timeout > 0 ? h.timeout : HOOK_DEFAULT_S
    const limitMs = Math.min(own * 1000, leftMs)
    if (limitMs < 1 || signal.aborted) return noAnswer(h, 'had no time left to answer')
    const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`
    const run = Array.isArray(h.args) ? `exec ${[h.command, ...h.args.map(String)].map(quote).join(' ')}` : h.command
    const r = await deps.run({ run, cwd, timeoutSeconds: Math.max(1, Math.ceil(limitMs / 1000)) }, stdin, {
      env, childProcess: { spawn: deps.childProcess?.spawn, env: {} } as ChildProcessUse<'spawn'>, signal, startLine: deps.startLine ?? 'host-guard', exitGraceMs: EXIT_GRACE_MS,
    })
    return readHook(h, r, limitMs)
  }

  async function judge(call: GuardedCall, o: JudgeOptions = {}): Promise<GuardVerdict> {
    const off = o.signal
    const answerMs = Math.min(mostMs, o.answerMs ?? mostMs)
    const began = now()
    const spent = () => Math.round(now() - began)
    if (deps.on && !(await deps.on())) return { guards: 0, ms: 0, off: true }
    const base = deps.env()
    // One end for them all: past it, or when the call is called off, the read of the settings is not waited for and every
    // hook still running is ended (its process group), which the answer does not wait for either.
    const ended = new AbortController()
    const end = () => ended.abort()
    const timer = setTimeout(end, Math.max(0, answerMs - spent()))
    off?.addEventListener('abort', end, { once: true })
    if (off?.aborted) end()
    const over = new Promise<'over'>((resolve) => { if (ended.signal.aborted) resolve('over'); else ended.signal.addEventListener('abort', () => resolve('over'), { once: true }) })
    const done = () => { clearTimeout(timer); off?.removeEventListener('abort', end) }
    let found: Awaited<ReturnType<typeof installed>>
    let from = call.cwd
    try {
      // A directory that is not there stops the call itself, in its own words: the guards still read it, from the home directory.
      const there = fsp.stat(call.cwd).then((st) => st.isDirectory(), () => false)
      const read = await Promise.race([Promise.all([installed(), there]), over])
      if (read === 'over') throw new Error(off?.aborted ? 'the call was stopped' : `no answer in ${Math.round(answerMs / 1000)} s`)
      found = read[0]
      if (!read[1]) from = deps.home
    } catch (err) {
      done()
      return { guards: 0, ms: spent(), refusal: { kind: 'no_answer', reason: `The guards there cannot be read: ${errClause(err)}.` } }
    }
    const env: NodeJS.ProcessEnv = {
      ...base, ...found.env, CLAUDE_PROJECT_DIR: call.cwd,
      ...(call.taskId ? { WALNUT_TASK_ID: call.taskId } : {}),
      ...(call.kind === 'line' && call.taskDir ? { WALNUT_TASK_DIR: call.taskDir } : {}),
    }
    const stdinOf = (ask: Ask): string => JSON.stringify({
      session_id: `walnut-host-exec-${call.taskId ?? 'none'}`, transcript_path: '', cwd: call.cwd, permission_mode: 'bypassPermissions',
      hook_event_name: 'PreToolUse', tool_name: ask.tool, tool_input: ask.input, tool_use_id: `walnut-${Date.now().toString(36)}`,
    })
    // Each guard is asked as one tool and then, when that passed, as the other; different guards at once.
    const chains = new Map<string, Array<{ hook: Hook; ask: Ask }>>()
    for (const ask of asksOf(call)) {
      for (const hook of hooksFor(found.groups, ask)) {
        const key = JSON.stringify([hook.type, hook.command, hook.args])
        chains.set(key, [...(chains.get(key) ?? []), { hook, ask }])
      }
    }
    type Judged = Said & { command?: string }
    const said = await Promise.all([...chains.values()].map(async (chain): Promise<Judged> => {
      let line: string | undefined
      for (const { hook, ask } of chain) {
        const one = await Promise.race([askOne(hook, stdinOf(ask), from, env, answerMs - spent(), ended.signal), over])
        if (one === 'over' || ended.signal.aborted) return noAnswer(hook, off?.aborted ? 'was not waited for: the call was stopped' : `gave no answer in ${Math.round(answerMs / 1000)} s`)
        const judged: Judged = one.updated ? changeOf(ask, call, one.updated, hook) : one
        if (judged.refusal) return judged
        line = judged.command ?? line
      }
      return line === undefined ? {} : { command: line }
    })).finally(done)
    // A guard's own no is the answer, before one that gave none.
    for (const kind of ['refused', 'asks', 'changes', 'no_answer'] as const) {
      const hit = said.find((x) => x.refusal?.kind === kind)
      if (hit) return { guards: chains.size, ms: spent(), refusal: hit.refusal }
    }
    const lines = [...new Set(said.flatMap((x) => (x.command === undefined ? [] : [x.command])))]
    if (lines.length > 1) return { guards: chains.size, ms: spent(), refusal: { kind: 'changes', reason: 'Two guards change the command in different ways.' } }
    return { guards: chains.size, ms: spent(), ...(lines.length ? { command: lines[0] } : {}) }
  }

  return {
    async judge(call, o) {
      const v = await judge(call, o)
      if (v.refusal) deps.log?.(v.refusal.kind === 'no_answer' ? 'warn' : 'info', "this machine's guards stopped a call from elsewhere", { taskId: call.taskId ?? null, kind: v.refusal.kind, guards: v.guards, ms: v.ms, reason: v.refusal.reason.slice(0, 300) })
      return v
    },
  }
}

/** The refusal as the caller reads it: whose no it is, the guard's own words, and that nothing ran. */
export function guardRefusalText(r: GuardRefusal): string {
  if (r.kind === 'refused') return `A guard installed on that machine refused this, so nothing ran there, and sending it again changes nothing. Its words:\n${r.reason}`
  if (r.kind === 'asks') return `A guard installed on that machine lets this run only with a person's yes, and what Walnut runs there for somebody else cannot ask for one, so nothing ran there. Run it in a session on that machine. Its words:\n${r.reason}`
  if (r.kind === 'changes') return `A guard installed on that machine changes this call before it runs, which Walnut cannot do for it here, so nothing ran there. ${r.reason} Run it in a session on that machine, or as a plain host_exec command (no strict, keep, argv or input reason).`
  return `A guard installed on that machine gave no answer, so nothing ran there: what Walnut runs there for somebody else runs only once that machine's guards let it. ${r.reason} `
    + 'If it ran out of time, try once more; else the guard needs repair on that machine (a session there can do it). Only the person can turn these checks off (`session.host_guards` in Walnut\'s config).'
}

/** Why a line may not run, or null: for a trigger's check and a project's script, which have no call to answer. `silent`: a guard gave no answer, so it is the machine's fault, not the line's. */
export type LineRefused = (command: string, cwd: string, home: string, taskId?: string, answerMs?: number) => Promise<{ why: string; silent: boolean } | null>

export function lineRefusedBy(guards: (home: unknown) => HostGuards): LineRefused {
  return async (command, cwd, home, taskId, answerMs) => {
    const v = await guards(home).judge({ kind: 'line', command, cwd, taskId: taskId ?? null }, { answerMs })
    if (v.refusal) return { why: guardRefusalText(v.refusal), silent: v.refusal.kind === 'no_answer' }
    // It runs as it was written or not at all: nothing here can put another line in its place.
    return v.command === undefined ? null : { why: guardRefusalText({ kind: 'changes', reason: 'It puts another command in its place.' }), silent: false }
  }
}

/**
 * The person's switch (config `session.host_guards`, on unless `false`), as each Walnut that uses this
 * machine last sent it (turns.configure): off for that Walnut's calls only. Kept on disk, so it holds
 * after a restart, before that Walnut links again.
 */
export function createGuardSwitch(file: string, noteWrite?: (file: string, bytes: number) => void) {
  let off = new Set<string>()
  const ready = fsp.readFile(file, 'utf8').then((text) => {
    const kept = (JSON.parse(text) as { off?: unknown }).off
    if (Array.isArray(kept)) off = new Set(kept.filter((h): h is string => typeof h === 'string'))
  }).catch(() => { /* none kept: on for everyone */ })
  return {
    async on(home: unknown): Promise<boolean> { await ready; return !off.has(typeof home === 'string' ? home : '') },
    async set(home: string, on: boolean): Promise<void> {
      await ready
      if (on === !off.has(home)) return
      if (on) off.delete(home)
      else off.add(home)
      await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      const temp = `${file}.${process.pid}.tmp`
      const text = JSON.stringify({ off: [...off] })
      await fsp.writeFile(temp, text, { mode: 0o600 })
      await fsp.rename(temp, file)
      noteWrite?.(file, Buffer.byteLength(text))
    },
  }
}
export type GuardSwitch = ReturnType<typeof createGuardSwitch>
