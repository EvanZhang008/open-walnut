/**
 * What a host_exec answer means to the Mac rehearsal's operator (judgeHostExecAnswer), and what a process listing says about a
 * prompt on the Mac between steps (promptSeen). Split out of mac-judge.ts, which re-exports both.
 */
import { dialogShaped, newDialogs, type DialogProc } from './mac-judge.js'
import type { ProcRow } from './mac-proc.js'

export type AnswerVerdict = { kind: 'ok' } | { kind: 'needs-allow'; why: string } | { kind: 'busy'; why: string } | { kind: 'stop'; why: string }

/**
 * What an answer of host_exec means to the operator. The only thing that is a person's is the one Allow of the first call
 * (403 exec_grant_required). Every other prompt, dialog or refusal stops the run (cleanup, report): never allow_prompts,
 * never a retry. A busy host (429) is a wait, not a prompt.
 */
export function judgeHostExecAnswer(answer: unknown): AnswerVerdict {
  const parsed = typeof answer === 'string' ? (() => { try { return JSON.parse(answer) as unknown } catch { return answer } })() : answer
  // What the command printed (`output`) is not the host's answer about it: a process list holds words like Keychain, a log holds
  // numbers like 409. The words of the answer itself are read; the output only for an exit 97 (the screen gate's own).
  const rest = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...(parsed as Record<string, unknown>), output: undefined } : parsed
  const text = (() => { try { return typeof rest === 'string' ? rest : JSON.stringify(rest ?? '') } catch { return String(rest) } })()
  if (/exec_grant_required/.test(text)) return { kind: 'needs-allow', why: 'the first call of this task on that host asks the user to allow it (a letter): the one tap that is his' }
  const stop: Array<[RegExp, string]> = [
    [/may[_ ]?prompt/i, 'host_exec refused a command that could put a password or permission dialog on the screen (409 may_prompt)'],
    [/makes[_ ]?sound/i, 'host_exec refused a command that makes sound (409 makes_sound)'],
    [/foreground[_ ]?input/i, 'host_exec refused a command that sends input to the front window (409 foreground_input)'],
    [/screen[_ ]?gate[_ ]?files/i, 'host_exec refused a line that writes the screen gate files (409 screen_gate_files)'],
    [/screen[_ ]?in[_ ]?use/i, 'the screen gate refused the line: somebody is at the Mac (exit 97, screen_in_use)'],
    [/"status"\s*:\s*"blocked"|\bblocked\b.{0,40}dialog|found waiting at a dialog/i, 'a run was found waiting at a dialog and was stopped (blocked)'],
    [/allow[_ ]?prompts/i, 'the answer asks for allow_prompts: that is the user\'s to give, never ours'],
    [/\bkeychain\b|\bpassword\b.{0,30}\b(dialog|prompt)\b|\bpermission\b.{0,30}\b(dialog|prompt)\b/i, 'the answer names a Keychain, password or permission dialog'],
    [/"(code|status)"\s*:\s*"?40[39]"?|\bHTTP 40[39]\b|^\s*(error:?\s*)?40[39]\b/i, 'host_exec answered 403 or 409 in a form this check does not know'],
  ]
  for (const [re, why] of stop) if (re.test(text)) return { kind: 'stop', why }
  if (/"(code|status)"\s*:\s*"?429"?|\b429\b|host_busy|"error"\s*:\s*"busy"/.test(text)) return { kind: 'busy', why: 'the host is busy (429): wait and ask again, it is no prompt' }
  // Fail closed: only an affirmative success shape is fine. An empty answer (the CLI wrote its refusal to stderr), a failure
  // object, or any shape this check does not know stops the run, and the operator reads it.
  if (text.trim() === '' || text === '""' || text === 'null') return { kind: 'stop', why: 'an empty answer: a refusal may have gone to stderr; read it before anything else runs' }
  const o = parsed
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { kind: 'stop', why: 'an answer that is not a host_exec answer object (read it)' }
  const r = o as Record<string, unknown>
  if (r.ok === false || r.success === false || ('error' in r && r.error) || (typeof r.code === 'number' && r.code >= 400) || (typeof r.status === 'number' && r.status >= 400)) return { kind: 'stop', why: `a failure answer: ${text.slice(0, 160)}` }
  const success = ['jobId', 'job_id', 'exitCode', 'exit_code', 'output', 'state', 'nextOffset'].some((k) => k in (parsed as Record<string, unknown>))
  return success ? { kind: 'ok' } : { kind: 'stop', why: `an answer of an unknown shape (no job id, exit code or output): ${text.slice(0, 160)}` }
}

/** What a process listing says about a prompt on the Mac at the end of a step: the operator's check between steps. */
export const promptSeen = (baseline: DialogProc[], rows: ProcRow[]): string[] => newDialogs(baseline, dialogShaped(rows)).map((d) => `${d.what} (pid ${d.pid})`)
