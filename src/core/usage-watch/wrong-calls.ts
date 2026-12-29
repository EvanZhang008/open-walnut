/**
 * Calls refused for their arguments, by the session that made them, and how many of them the
 * "A tool is often called wrong" alarm counts.
 *
 * The alarm asks one thing: does the tool lead agents wrong? Many agents making the mistake say so;
 * one agent's loop says only that its script was not read. In the 14 days to 2026-12-29 it rang six
 * times. Two were memory_read's, wrong in 12 sessions and at most 3 times in one: a real fault of the
 * tool. Three were task_list's, each one session's loop (12 of 13, 12 of 15 and 9 of 10 calls, most
 * within a minute). One was a script's with no session, which the share leaves out since 12-26. So one
 * session counts for at most ONE_SESSION_COUNTS: it takes several to ring.
 */
import { readEvents, readToolErrors, type ToolErrorRow } from './store.js'

/**
 * The codes of a call refused for its arguments, as each source names it: the gateway and an MCP
 * result say `bad_args` (normalize.ts toolErrorCode), the CLI's failure JSON `invalid_arguments`.
 * The gateway tells every such call, the hook only the one its agent read: told once.
 */
export const BAD_ARGS_CODE = 'bad_args'
export const BAD_ARGS_CODES: ReadonlySet<string> = new Set([BAD_ARGS_CODE, 'invalid_arguments', 'invalid_args'])

/** The session a call is kept under when no session made it (a bare `walnut`, a script). */
export const NO_SESSION_SID = 'no-session'

/** The most wrong calls of one session the alarm counts. */
export const ONE_SESSION_COUNTS = 3

/**
 * The codes the tool's wrong calls were kept under. An API's own refusal of the arguments keeps its
 * code (missing_title), so they are read from the calls counted. One the tool also refuses by design
 * or fails with (unknown_task: a 400 from one route, a 404 from another) is not surely a wrong call:
 * in only with `unsure`.
 */
function wrongCallCodes(op: string, since: number, unsure: boolean): Set<string> {
  const met = (problems: readonly string[]) => readEvents({ kind: 'op', name: op, problems, since, limit: 500 }).flatMap((e) => e.code ?? [])
  const others = new Set(unsure ? [] : met(['refused', 'error', 'timeout', 'unreachable']))
  return new Set([...BAD_ARGS_CODES, ...met(['bad_args']).filter((c) => !others.has(c))])
}

/**
 * The calls of `op` refused for their arguments since `since`, by session (no session's left out). The
 * tool counts every such call; one caller's are kept for at most 100 a minute (record.ts noteGatewayRow).
 */
export function wrongCallsBySession(op: string, since: number, unsure = false): Map<string, ToolErrorRow[]> {
  const codes = wrongCallCodes(op, since, unsure)
  const by = new Map<string, ToolErrorRow[]>()
  for (const r of readToolErrors({ since, op })) {
    if (r.sid === NO_SESSION_SID || !codes.has(r.code)) continue
    const own = by.get(r.sid)
    if (own) own.push(r); else by.set(r.sid, [r])
  }
  return by
}

/**
 * Of `calls` made by sessions, `bad` of them refused for their arguments, what the alarm's share is
 * read from: each session's wrong calls up to ONE_SESSION_COUNTS, the rest as if never made (a call
 * whose caller was not kept is one of a flood, past its session's 100 in that minute). With no caller
 * kept at all there is nothing to tell a loop by, and every call counts, as does a code that may be a
 * wrong call's.
 */
export function wrongCallsCounted(op: string, since: number, made: { calls: number; bad: number }): { calls: number; bad: number } {
  const by = wrongCallsBySession(op, since, true)
  if (!by.size) return made
  let counted = 0
  for (const rows of by.values()) counted += Math.min(rows.length, ONE_SESSION_COUNTS)
  const bad = Math.min(made.bad, counted)
  return { calls: made.calls - (made.bad - bad), bad }
}
