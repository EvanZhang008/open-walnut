/**
 * A start kept for the Mac while it is away (journal kind `start-asked`,
 * core/offline-merge/asked-starts.ts): the `task_start` arguments its asker gave, as the op takes
 * them. The start route's body (what the op sends: ops/task-execution.ts startTask) is turned back
 * into the op's input: `no_workspace` is `workspace: false`, and what the op adds or what only one
 * start may carry (`cwd_chosen`, `thread_handed`, `start_attempt_id`, an inbox item's frozen launch)
 * is left out; `create_thread` (the create's thread, not handed on where it was made) is `thread`. Anything else unknown is dropped too: the Mac's own op checks the rest when it starts it.
 *
 * No Walnut imports: both the companion and a host's own server build a record with it.
 */

/** The `task_start` inputs a kept start carries (ops/task-execution.ts TASK_START_INPUT, less start_attempt_id). */
export const ASKED_START_KEYS: readonly string[] = [
  'message', 'cwd', 'host', 'model', 'mode', 'engine', 'effort', 'user_request', 'fixes_host', 'create_cwd',
  'workspace', 'expect_reply', 'reply_timeout', 'hands_on', 'thread',
]

/** The op arguments of a start, from the op's input or the start route's body. Never `id`. */
export function askedStartArgs(body: unknown): Record<string, unknown> {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const out: Record<string, unknown> = {}
  for (const k of ASKED_START_KEYS) if (b[k] !== undefined && b[k] !== null) out[k] = b[k]
  if (b.no_workspace === true && out.workspace === undefined) out.workspace = false
  // The create's thread, which a follower's create could not hand on (ops/tasks.ts): the Mac's start hands it.
  if (out.thread === undefined && typeof b.create_thread === 'string' && b.create_thread) out.thread = b.create_thread
  return out
}

/**
 * The asking host a kept start's record may name (the companion's: the host whose session asked):
 * trimmed, bounded, and never `__local__`, the Mac's own name (caller-origin.ts LOCAL_ORIGIN), which
 * would make the Mac's start a call from the Mac itself. Undefined when there is none to name.
 */
export function askerHostLabel(host: unknown): string | undefined {
  const h = typeof host === 'string' ? host.trim().slice(0, 200) : ''
  return h && h !== '__local__' ? h : undefined
}
