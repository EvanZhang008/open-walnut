/**
 * The pi extension of Walnut's transcript read guard, as the text the host's ACP worker writes and
 * pi loads (`pi -e`; src/providers/acp-transcript-guard.ts). It runs inside pi's own process, never
 * Walnut's: each tool call goes, in the Claude Code hook shape, to the guard's sh program, and the
 * program's refusal blocks the call with its reason.
 */
export function piTranscriptGuardSource(command: string, switchName: string): string {
  return `// Walnut's transcript read guard for pi (written by Walnut's ACP worker: src/providers/acp-transcript-guard.ts).
import { spawn } from 'node:child_process'
const COMMAND = ${JSON.stringify(command)}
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
  if (process.env.${switchName} === '0') return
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
