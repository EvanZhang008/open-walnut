/**
 * Which program sent a request to Walnut's API, said by the program itself, for the server's request
 * log (web/middleware/caller-log-fields.ts). A LABEL, NEVER A PROOF: any process can write it, so no
 * route, gate or rule reads it (tests/core/caller-name-guard.test.ts holds that); who a caller IS for a
 * decision stays the caller sid, the origin and the proofs (web/routes/person-caller.ts).
 *
 * Why (2026-12-21): after a wake the Mac's server took about 6,300 requests in six minutes, every
 * task's detail, sessions and transcript read about ten times, and no line could say which process
 * sent them (the log named an origin and nothing else). Each Walnut program now says what it is:
 *   x-walnut-caller       `<kind>` or `<kind>:<detail>` (a hook's name, a plugin's id), CALLER_KINDS
 *   x-walnut-caller-op    the op a self-call runs for (ops/executor.ts)
 *   x-walnut-caller-task  the task the calling session works for, when its process knows it
 * A script an agent wrote says only its task, by that header or as its agent string (`walnut-task/<id>`,
 * scriptTaskOf): the log names it `task-script`.
 * The apps already say which they are (`x-walnut-client`, core/sessions/sent-from.ts) or are told by
 * their agent string; the log reads those as their name, and a request that says nothing is logged
 * `unnamed` with what can trace it.
 *
 * Zero imports: the CLI's slim entry, the MCP server, the daemon and the server all load this.
 */

export const CALLER_HEADER = 'x-walnut-caller'
export const CALLER_OP_HEADER = 'x-walnut-caller-op'
export const CALLER_TASK_HEADER = 'x-walnut-caller-task'

/** Every kind of Walnut program that calls the API. A new caller adds its kind here first. */
export const CALLER_KINDS = {
  web: 'the console in a browser (said by x-walnut-client)',
  mac: "the Mac app: its web view (x-walnut-client) or its own native calls (its agent string)",
  iphone: "the phone app, direct or through the cloud companion (its agent string, x-walnut-client)",
  cli: 'the walnut CLI: a person at a terminal, a session\'s Bash, a script',
  mcp: "a session's Walnut MCP server",
  hook: 'a session hook Walnut installs (detail: which hook)',
  'trigger-check': "a trigger's check script",
  plugin: "a plugin's server code (detail: the plugin id)",
  'plugin-cli': 'the plugin developer CLI',
  'browser-extension': 'the Walnut browser extension',
  server: "this Walnut server's own work: an op it runs itself, a self-call (detail: which part)",
  'host-http': "an agent's host_http call to this machine",
  'search-helper': "the search helper agent's own search call",
  launcher: 'a launcher extension (detail: alfred, raycast)',
  windows: 'the Windows app',
  script: "one of this repo's scripts that run or deploy the server (detail: which)",
  'task-script': 'a script an agent wrote for its task, calling the API itself: it says its task and nothing else',
  browser: 'a browser request that named nothing: a beacon, an image, a page (its Sec-Fetch-Site)',
} as const

export type CallerKind = keyof typeof CALLER_KINDS

/** What the log writes for a request no program named and nothing told. */
export const UNNAMED_CALLER = 'unnamed'

const DETAIL = /^[A-Za-z0-9._/-]{1,40}$/
const TASK = /^[A-Za-z0-9-]{4,64}$/
/** An op's name as the registry writes them (task_history, host_exec). */
export const OP_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

export function isCallerKind(v: unknown): v is CallerKind {
  return typeof v === 'string' && Object.hasOwn(CALLER_KINDS, v)
}

/** The header value for `kind` with an optional detail, made a short plain word (other characters become `-`). */
export function callerValue(kind: CallerKind, detail?: string): string {
  const d = (detail ?? '').trim().replace(/[^A-Za-z0-9._/-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return d && DETAIL.test(d) ? `${kind}:${d}` : kind
}

/** A header value read back: its kind and detail, or undefined when it is not one this file writes. */
export function parseCallerValue(raw: unknown): { kind: CallerKind; detail?: string } | undefined {
  const v = (Array.isArray(raw) ? raw[0] : raw)
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  const at = s.indexOf(':')
  const kind = at < 0 ? s : s.slice(0, at)
  if (!isCallerKind(kind)) return undefined
  const detail = at < 0 ? undefined : s.slice(at + 1)
  return detail && DETAIL.test(detail) ? { kind, detail } : { kind }
}

/** A task id as the log keeps it, or undefined. */
export function taskIdOf(raw: unknown): string | undefined {
  const v = (Array.isArray(raw) ? raw[0] : raw)
  return typeof v === 'string' && TASK.test(v.trim()) ? v.trim() : undefined
}

const TASK_AGENT = /^walnut-task\/([A-Za-z0-9-]{4,64})(?=\s|$)/

/** The task a script that names no program says it works for: its header, else its agent string. */
export function scriptTaskOf(header: unknown, agent: string | undefined): string | undefined {
  return taskIdOf(header) ?? TASK_AGENT.exec(agent ?? '')?.[1]
}

/** An environment as this file reads it: no Node types, so the browser extension's build loads it too. */
type Env = Record<string, string | undefined>
const processEnv = (): Env => (globalThis as { process?: { env?: Env } }).process?.env ?? {}

let processCaller: { kind: CallerKind; detail?: string; task?: string } | undefined

/**
 * Name this process once at its entry (the CLI, the MCP server, the Walnut server): every request it
 * sends through callerHeaders says so unless the call names another kind.
 */
export function setProcessCaller(kind: CallerKind, opts: { detail?: string; task?: string } = {}): void {
  const task = taskIdOf(opts.task)
  processCaller = { kind, ...(opts.detail ? { detail: opts.detail } : {}), ...(task ? { task } : {}) }
}

export function processCallerKind(): CallerKind | undefined {
  return processCaller?.kind
}

/** Tests: forget the process's name. */
export function _resetProcessCallerForTest(): void {
  processCaller = undefined
}

/**
 * The CLI's own name from its environment: a trigger's check (its token), else the CLI. The task is the
 * session's (its task directory's last segment). A hook's call is named by its op (ops/op-caller-name.ts).
 */
export function cliCallerFromEnv(env: Env = processEnv()): { kind: CallerKind; task?: string } {
  const dir = (env.WALNUT_TASK_DIR ?? '').trim().replace(/\/+$/, '')
  const task = taskIdOf(env.WALNUT_TASK_ID) ?? taskIdOf(dir ? dir.slice(dir.lastIndexOf('/') + 1) : undefined)
  return { kind: (env.WALNUT_CHECK_TOKEN ?? '').trim() ? 'trigger-check' : 'cli', ...(task ? { task } : {}) }
}

/**
 * The headers that name the caller: `kind` (else this process's name), the op, the task. Empty when
 * nothing names it, so the log reads the request as unnamed rather than as a wrong name.
 */
export function callerHeaders(opts: { kind?: CallerKind; detail?: string; op?: string; task?: string } = {}): Record<string, string> {
  const kind = opts.kind ?? processCaller?.kind
  if (!kind) return {}
  const detail = opts.kind ? opts.detail : opts.detail ?? processCaller?.detail
  // The task is the process's own (its session's env): only a CLI or MCP process ever holds one.
  const task = taskIdOf(opts.task) ?? processCaller?.task
  const op = opts.op && OP_NAME.test(opts.op) ? opts.op : undefined
  return {
    [CALLER_HEADER]: callerValue(kind, detail),
    ...(op ? { [CALLER_OP_HEADER]: op } : {}),
    ...(task ? { [CALLER_TASK_HEADER]: task } : {}),
  }
}
