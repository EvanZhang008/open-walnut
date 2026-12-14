/**
 * The transcript read guard (transcript-read-guard-hook.ts) for sessions that run on an ACP
 * engine, through each engine's own way to refuse a tool call before it runs. Claude Code gets it
 * in its settings; the ACP engines get the same sh + awk program here, on the host where the
 * engine runs (this module runs in the host's ACP worker).
 *
 * - Codex: a PreToolUse hook on `codex app-server` (`-c hooks.PreToolUse=...`), which takes the
 *   Claude Code hook JSON and decision as they are. Codex skips a hook it does not trust, saying
 *   nothing, so the hook's trust rides beside it (`-c hooks.state=...`), and the worker reads it
 *   back from Codex (`hooks/list`) after the start: the hash Codex reports wins (codexGuardTrust).
 *   The command rides packed (hook-files.ts packedHookCommand), so no process list shows its text.
 * - Pi: an extension (`pi -e <file>`) on pi's `tool_call` event that hands each call to the
 *   same program in the Claude Code shape and blocks it with the program's reason. pi-acp starts
 *   pi with fixed arguments, so the extension rides a two-line wrapper the adapter runs as its pi
 *   command (PI_ACP_PI_COMMAND).
 * - The rest (Gemini, OpenCode, Goose, Antigravity, DeepSeek Harness, a custom adapter): no way
 *   checked yet; ACP_ENGINE_GUARDS says why for each, and a ratchet keeps the list whole.
 *
 * WALNUT_TRANSCRIPT_READ_GUARD=0 leaves it out, as it does for Claude Code sessions.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TRANSCRIPT_READ_GUARD_COMMAND } from './transcript-read-guard-hook.js'
import { packedHookCommand } from './hook-files.js'
import { tomlInline } from './codex-model-probe.js'

export const TRANSCRIPT_GUARD_SWITCH = 'WALNUT_TRANSCRIPT_READ_GUARD'

export function transcriptGuardOff(env: NodeJS.ProcessEnv): boolean {
  return env[TRANSCRIPT_GUARD_SWITCH] === '0' || process.platform === 'win32'
}

/** How each ACP engine (engine-registry.ts) gets the guard, or why it does not yet. */
export const ACP_ENGINE_GUARDS: Readonly<Record<string, { guarded: true; how: string } | { guarded: false; why: string }>> = {
  codex: { guarded: true, how: 'a PreToolUse hook on codex app-server, trusted and read back through hooks/list (through the codex-acp patch: trusted, not read back); commands typed into a shell it started earlier (write_stdin) run no hook' },
  pi: { guarded: true, how: 'a pi extension on the tool_call event, loaded with -e through the pi command the adapter runs' },
  gemini: { guarded: false, why: 'the Gemini CLI runs no BeforeTool hook on its ACP path (acp/acpSession.ts runTool); its policy rules are patterns, which cannot tell one file from many' },
  opencode: { guarded: false, why: 'a plugin (tool.execute.before) could refuse, but how one session loads it has not been run on a real OpenCode yet' },
  goose: { guarded: false, why: 'its PreToolUse hooks load only from plugins in the project or the user folder, and a new plugin is written into the user goose config: no way for one session' },
  antigravity: { guarded: false, why: 'its PreToolUse hooks have no per-session way in, and a hook that fails lets the call through' },
  dsh: { guarded: false, why: 'a plugin on tools/pre-execute could refuse, but its per-run overlay (--patch) has not been run on a real dsh yet' },
  custom: { guarded: false, why: 'an adapter the user names: Walnut does not know its engine' },
}

// --- Codex ---

export const CODEX_GUARD_MATCHER = 'Bash|apply_patch|mcp__.*'
/** Read by the codex-acp patch (patches/@agentclientprotocol%2Fcodex-acp@1.4.0.patch): a JSON list of startup arguments. */
export const CODEX_EXTRA_ARGS_ENV = 'WALNUT_CODEX_EXTRA_ARGS'
const CODEX_GUARD_TIMEOUT_SECS = 10
/** The key Codex gives the first PreToolUse hook of the command-line layer (`-c`). */
export const CODEX_GUARD_KEY = '/<session-flags>/config.toml:pre_tool_use:0:0'

export function codexGuardHook(): { matcher: string; command: string; timeout: number } {
  return { matcher: CODEX_GUARD_MATCHER, command: packedHookCommand(TRANSCRIPT_READ_GUARD_COMMAND), timeout: CODEX_GUARD_TIMEOUT_SECS }
}

/**
 * The trust hash Codex computes for the hook (codex-rs hooks discovery: sha256 of the hook's
 * identity as JSON, keys sorted, no spaces), checked against Codex 0.144 and 0.175. It is Codex's
 * own detail: the worker takes the hash Codex reports when they differ.
 */
export function codexGuardHash(hook = codexGuardHook()): string {
  const identity = JSON.stringify({
    event_name: 'pre_tool_use',
    hooks: [{ async: false, command: hook.command, timeout: hook.timeout, type: 'command' }],
    matcher: hook.matcher,
  })
  return 'sha256:' + createHash('sha256').update(identity, 'utf8').digest('hex')
}

/** The `-c` overrides that put the guard on a codex app-server, trusted with `hash`. */
export function codexGuardArgs(env: NodeJS.ProcessEnv, hash?: string): string[] {
  if (transcriptGuardOff(env)) return []
  const hook = codexGuardHook()
  return [
    '-c', `hooks.PreToolUse=${tomlInline([{ matcher: hook.matcher, hooks: [{ type: 'command', command: hook.command, timeout: hook.timeout }] }])}`,
    '-c', `hooks.state=${tomlInline({ [CODEX_GUARD_KEY]: { trusted_hash: hash ?? codexGuardHash(hook) } })}`,
  ]
}

export type CodexGuardTrust = { state: 'trusted' } | { state: 'untrusted'; currentHash: string | null; status: string } | { state: 'missing' }

/** The guard as a `hooks/list` answer shows it: trusted, listed but skipped (with the hash Codex wants), or not there. */
export function codexGuardTrust(listed: unknown): CodexGuardTrust {
  const entries = Array.isArray((listed as { data?: unknown })?.data) ? (listed as { data: unknown[] }).data : []
  for (const entry of entries) {
    const hooks = Array.isArray((entry as { hooks?: unknown })?.hooks) ? (entry as { hooks: Array<Record<string, unknown>> }).hooks : []
    const mine = hooks.find((h) => h && h.key === CODEX_GUARD_KEY)
    if (!mine) continue
    if (mine.trustStatus === 'trusted' || mine.trustStatus === 'managed') return { state: 'trusted' }
    return { state: 'untrusted', currentHash: typeof mine.currentHash === 'string' ? mine.currentHash : null, status: String(mine.trustStatus) }
  }
  return { state: 'missing' }
}

// --- Pi ---

/** The pi extension: each tool call in the Claude Code shape through the guard program; its refusal blocks the call. */
export function piGuardExtension(): string {
  return `// Walnut's transcript read guard for pi (written by Walnut's ACP worker: src/providers/acp-transcript-guard.ts).
import { spawn } from 'node:child_process'
const COMMAND = ${JSON.stringify(TRANSCRIPT_READ_GUARD_COMMAND)}
const q = (s) => "'" + String(s ?? '').replace(/'/g, "'\\\\''") + "'"
function shaped(name, input, cwd) {
  const i = input || {}
  if (name === 'bash') return { tool_name: 'Bash', tool_input: { command: String(i.command ?? '') } }
  if (name === 'read') return { tool_name: 'Read', tool_input: { file_path: String(i.path ?? '') } }
  if (name === 'grep') return { tool_name: 'Grep', tool_input: { path: String(i.path ?? cwd), glob: String(i.glob ?? '') } }
  if (name === 'find') return { tool_name: 'Bash', tool_input: { command: 'find ' + q(i.path ?? '.') + ' -name ' + q(i.pattern ?? '*') } }
  if (name === 'ls') return { tool_name: 'Bash', tool_input: { command: 'ls ' + q(i.path ?? '.') } }
  if (name === 'write') return { tool_name: 'Write', tool_input: { file_path: String(i.path ?? ''), content: String(i.content ?? '') } }
  // What an edit puts on disk: its new text only (the old text it replaces is gone after it).
  if (name === 'edit') return { tool_name: 'Edit', tool_input: { file_path: String(i.path ?? ''), new_string: Array.isArray(i.edits) ? i.edits.map((e) => String(e?.newText ?? '')).join('\\n') : String(i.newText ?? '') } }
  return { tool_name: String(name), tool_input: i }
}
function judge(call) {
  return new Promise((resolve) => {
    let out = ''
    let child
    try { child = spawn('/bin/sh', ['-c', COMMAND], { stdio: ['pipe', 'pipe', 'ignore'] }) } catch { resolve(''); return }
    const timer = setTimeout(() => { try { child.kill() } catch {} resolve('') }, 10000)
    child.stdout.on('data', (b) => { out += b })
    child.on('error', () => { clearTimeout(timer); resolve('') })
    child.on('close', () => { clearTimeout(timer); resolve(out) })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', cwd: call.cwd, ...call.shape }))
  })
}
export default function (pi) {
  if (process.env.${TRANSCRIPT_GUARD_SWITCH} === '0') return
  pi.on('tool_call', async (event, ctx) => {
    const cwd = (ctx && ctx.cwd) || process.cwd()
    const out = await judge({ cwd, shape: shaped(event.toolName, event.input, cwd) })
    if (!out.includes('"permissionDecision":"deny"')) return undefined
    let reason = 'Walnut refused this call: it reads many of the user conversation records at once.'
    try { reason = JSON.parse(out).hookSpecificOutput.permissionDecisionReason || reason } catch {}
    return { block: true, reason }
  })
}
`
}

/**
 * A folder of this user's own under the temp dir, never one another user made or a link: the
 * named one, else (someone else took that name on a shared /tmp) a fresh one of this start's own.
 */
async function guardDir(env: NodeJS.ProcessEnv): Promise<string> {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  const base = env.TMPDIR || os.tmpdir()
  const dir = path.join(base, `walnut-acp-guard-${uid}`)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => {})
  const st = await fs.lstat(dir).catch(() => null)
  if (!st || !st.isDirectory() || st.isSymbolicLink() || (typeof process.getuid === 'function' && st.uid !== uid)) {
    return fs.mkdtemp(path.join(base, 'walnut-acp-guard-'))
  }
  await fs.chmod(dir, 0o700)
  return dir
}

/** Written whole (a rename), and written again on every start so a temp cleaner never finds it old. */
async function writeOnce(file: string, text: string, mode: number): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, text, { mode })
  await fs.rename(tmp, file)
}

/**
 * The env an ACP adapter starts with, guarded: codex-acp's app-server gets the hook's overrides, and
 * pi's command turns into the wrapper that loads the extension. The same env when the guard is off
 * or the adapter is neither. Throws when the files
 * cannot be written (the caller logs it, and the start goes on without the guard).
 */
export async function guardedAdapterEnv(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  if (transcriptGuardOff(env)) return env
  // Each on its own: the worker's own env may carry the other engine's variable.
  // Codex through the codex-acp adapter (engines.codex.transport: acp): its patch adds these to the app-server it starts.
  const codex = env.CODEX_PATH ? { [CODEX_EXTRA_ARGS_ENV]: JSON.stringify(codexGuardArgs(env)) } : {}
  const pi = env.PI_ACP_PI_COMMAND
  if (!pi) return { ...env, ...codex }
  const dir = await guardDir(env)
  const source = piGuardExtension()
  const tag = createHash('sha256').update(source).update('\0').update(pi).digest('hex').slice(0, 16)
  const extension = path.join(dir, `pi-guard-${tag}.ts`)
  const wrapper = path.join(dir, `pi-guarded-${tag}`)
  const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  await writeOnce(extension, source, 0o600)
  await writeOnce(wrapper, `#!/bin/sh\nexec ${sq(pi)} -e ${sq(extension)} "$@"\n`, 0o700)
  return { ...env, ...codex, PI_ACP_PI_COMMAND: wrapper }
}
