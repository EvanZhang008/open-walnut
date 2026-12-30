/**
 * Which tasks a call closes, read the way the op executor reads the call (executor.ts parseOpArgs):
 * the op's own other names (arg-renames.ts), then a spelling or another name of a key (arg-hints.ts
 * inferRenames: `task_id`, `taskId`, `task`, `ID` and `Id` are a task op's `id`, `Phase` is `phase`),
 * and a call with a key left that the op does not take is no close (the executor refuses it whole).
 *
 * The one rule for "this call closes the caller's own task" while the leader is away: the host's
 * hold (providers/offline-host-core.ts holdOwnClose, with its bulk split), the cloud companion's
 * refusal (core/leader/backup-gateway.ts) and the leader's replay (core/offline-merge/held-close.ts)
 * all read a call through here, so no two of them read one call two ways (2026-12-08 review:
 * `task_complete {task_id: <own>, result}` passed the host's hold and the companion's refusal, which
 * read only `id`, and the companion completed it at once). Each side resolves the task a row names
 * on its own data, as the server does (src/lib/id-ref.ts: the whole id wins, else a unique start).
 *
 * Pure and bundled into the host daemon (scripts/build-daemon.sh SOURCES, daemon-version-check.ts):
 * it holds the keys each close op takes as the registry declares them, pinned to the registry by
 * tests/ops/close-call.test.ts, whose samples are generated from the executor's renaming rules.
 */
import { inferRenames } from './arg-hints.js'
import { dropRetiredInput, type OwnNames } from './arg-renames.js'
import { CALL_ID_ARG } from '../lib/op-call-id.js'

/** The ops by which a session closes a task (an `api` call to a close route among them). */
export const CLOSE_OPS = ['task_complete', 'task_update', 'task_complete_bulk', 'task_update_bulk', 'api'] as const
export type CloseOp = (typeof CLOSE_OPS)[number]

interface CloseInput extends OwnNames {
  /** The top-level keys the op takes. */
  readonly keys: readonly string[]
  /** A list of objects the op validates strictly, and the keys each takes. */
  readonly items?: { readonly list: string; readonly keys: readonly string[] }
}

/** Each close op's keys and its own other names, as src/ops/tasks.ts and core.ts declare them. */
export const CLOSE_OP_INPUTS: Readonly<Record<CloseOp, CloseInput>> = {
  task_complete: {
    keys: ['id', 'result', 'evidence', 'not_done', 'score', 'force', 'reason', 'user_words'],
    renamedInput: [{ from: 'summary', to: 'result' }],
  },
  task_update: {
    keys: [
      'id', 'phase', 'wait_until', 'waiting_on', 'priority', 'due_date', 'start_date', 'project', 'user_words', 'title',
      'description', 'tags', 'force', 'reason', 'parent_task_id', 'watched_at', 'background_at', 'threads_on', 'director', 'report',
    ],
    retiredInput: ['wait_report'],
    renamedInput: [{ from: 'wait_report', to: 'waiting_on', max: 300 }],
  },
  task_complete_bulk: { keys: ['ids'] },
  task_update_bulk: {
    keys: ['updates'],
    items: {
      list: 'updates',
      keys: [
        'id', 'phase', 'wait_until', 'waiting_on', 'priority', 'due_date', 'start_date', 'project', 'title', 'description',
        'tags', 'parent_task_id', 'watched_at', 'background_at', 'director', 'user_words',
      ],
    },
    retiredInput: ['updates[].wait_report'],
    renamedInput: [{ from: 'updates[].wait_report', to: 'updates[].waiting_on', max: 300 }],
  },
  api: { keys: ['method', 'path', 'body'] },
}

/** Keys the executor takes out of a call before it reads it (executeOp: a caller's call id, a whole answer's mark and its alias; no op checked here has a `full` of its own). */
// Written out, not imported from answer.ts: this module runs in the Walnut server's process manager bundle; tests/ops/close-call.test.ts pins them to FULL_ARG and FULL_ALIAS.
export const CALL_META_KEYS: readonly string[] = [CALL_ID_ARG, '_full', 'full']

/** The single op a close runs as: the call itself, or one row of a bulk call. */
export type CloseRowOp = 'task_complete' | 'task_update' | 'api'

export interface CloseRow {
  /** The task as the call names it (a whole id or the start of one), resolved by each side as the server does. */
  ref: string
  op: CloseRowOp
  /** The row's arguments as that op reads them. */
  args: Record<string, unknown>
  /** A bulk call's row: its place in the call's list. */
  index?: number
  /** A toggle route: a close only of a task that is open (it reopens a complete one). */
  toggle?: true
}

export interface CallCloses {
  /** The whole call is the close (task_complete, task_update, api); false: a bulk call, `rows` its closing rows. */
  whole: boolean
  rows: CloseRow[]
  /** The call as the executor reads it. */
  read: Record<string, unknown>
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const isRef = (v: unknown): v is string => typeof v === 'string' && v !== ''

/**
 * A close op's call as the executor reads its keys, or null when it would refuse the call for a
 * key (one the op does not take, under any name it reads) or the op is no close op. Values are
 * not judged here (the executor's schema does that, on the leader at the latest).
 */
export function readAsExecutor(name: string, raw: unknown): Record<string, unknown> | null {
  const spec = (CLOSE_OP_INPUTS as Readonly<Record<string, CloseInput>>)[name]
  const input = spec ? readKeysAsExecutor(name, spec, raw) : null
  if (!spec || !input) return null
  if (spec.items) {
    const itemKeys = new Set(spec.items.keys)
    const list = input[spec.items.list]
    // A list item with a key it does not take: the strict item schema refuses the call whole.
    if (Array.isArray(list) && list.some((u) => !isPlain(u) || Object.keys(u).some((k) => !itemKeys.has(k)))) return null
  }
  return input
}

/** A core op's arguments under the keys it declares, read as the executor reads them; null when it would refuse a key. */
export function readKeysAsExecutor(name: string, spec: OwnNames & { readonly keys: readonly string[] }, raw: unknown): Record<string, unknown> | null {
  if (!isPlain(raw)) return null
  const given: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) if (!CALL_META_KEYS.includes(k)) given[k] = v
  let input = dropRetiredInput(spec, given).input
  const declared = new Set(spec.keys)
  const unknown = Object.keys(input).filter((k) => !declared.has(k))
  if (unknown.length) {
    // The renaming reads only the declared keys' names, never their schemas.
    const shape = Object.fromEntries(spec.keys.map((k) => [k, true])) as unknown as Parameters<typeof inferRenames>[1]
    const moves = inferRenames(name, shape, input, unknown, true)
    if (moves.length) {
      input = { ...input }
      for (const m of moves) { if (!m.dup) input[m.to] = input[m.from]; delete input[m.from] }
    }
  }
  if (Object.keys(input).some((k) => !declared.has(k))) return null
  return input
}

/**
 * The task route an `api` call closes, read as the server's routers and the host's away table
 * read a path (case aside, `%`-escapes decoded, a doubled or trailing `/` taken as one): POST
 * `/api(/v1)/tasks/:id/complete`, POST `.../toggle-complete` (a close only of an open task), or
 * PATCH `/api(/v1)/tasks/:id` whose body sets phase COMPLETE or status done. The method is the
 * op's own exact choice (its schema takes only upper case).
 */
function apiClose(a: Record<string, unknown>): CallCloses | null {
  const method = a.method
  if ((method !== 'POST' && method !== 'PATCH') || typeof a.path !== 'string' || !a.path.startsWith('/api/')) return null
  const segs = a.path.split(/[?#]/)[0]!.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s) } catch { return s }
  })
  const low = segs.map((s) => s.toLowerCase())
  const at = low[1] === 'v1' ? 2 : 1
  if (low[0] !== 'api' || low[at] !== 'tasks' || !isRef(segs[at + 1])) return null
  const ref = segs[at + 1]!
  const rest = low.slice(at + 2)
  if (rest.length === 1 && method === 'POST' && (rest[0] === 'complete' || rest[0] === 'toggle-complete')) {
    return { whole: true, read: a, rows: [{ ref, op: 'api', args: a, ...(rest[0] === 'toggle-complete' ? { toggle: true as const } : {}) }] }
  }
  const body = isPlain(a.body) ? a.body : {}
  if (rest.length === 0 && method === 'PATCH' && (body.phase === 'COMPLETE' || body.status === 'done')) {
    return { whole: true, read: a, rows: [{ ref, op: 'api', args: a }] }
  }
  return null
}

/**
 * The closes a call makes, each with the task it names, or null when it closes nothing: a
 * task_complete; a task_update to phase COMPLETE (it takes no `status`); each id of
 * task_complete_bulk (trimmed, as its handler reads it) and each task_update_bulk row to
 * COMPLETE; an `api` call to a close route (apiClose).
 */
export function closesOfCall(name: string, raw: unknown): CallCloses | null {
  const a = readAsExecutor(name, raw)
  if (!a) return null
  if (name === 'task_complete') return isRef(a.id) ? { whole: true, read: a, rows: [{ ref: a.id, op: 'task_complete', args: a }] } : null
  if (name === 'task_update') return isRef(a.id) && a.phase === 'COMPLETE' ? { whole: true, read: a, rows: [{ ref: a.id, op: 'task_update', args: a }] } : null
  if (name === 'api') return apiClose(a)
  if (name === 'task_complete_bulk') {
    if (!Array.isArray(a.ids) || !a.ids.every((v) => typeof v === 'string')) return null
    // Every entry, a repeat too (the handler runs each id once): a side takes out every entry of a task it holds.
    const rows = (a.ids as string[]).flatMap((given, index): CloseRow[] => {
      const id = given.trim()
      return id ? [{ ref: id, op: 'task_complete', args: { id }, index }] : []
    })
    return rows.length ? { whole: false, read: a, rows } : null
  }
  if (name === 'task_update_bulk') {
    if (!Array.isArray(a.updates)) return null
    const rows = (a.updates as Array<Record<string, unknown>>).flatMap((u, index): CloseRow[] =>
      isRef(u.id) && u.phase === 'COMPLETE' ? [{ ref: u.id, op: 'task_update', args: { ...u }, index }] : [])
    return rows.length ? { whole: false, read: a, rows } : null
  }
  return null
}

/**
 * The call left once the rows at `indexes` are taken out of a bulk call (`read`: as the executor
 * reads it), or null when nothing is left.
 */
export function bulkWithout(name: string, read: Record<string, unknown>, indexes: ReadonlySet<number>): Record<string, unknown> | null {
  const list = name === 'task_complete_bulk' ? 'ids' : name === 'task_update_bulk' ? 'updates' : ''
  const items = list ? read[list] : undefined
  if (!Array.isArray(items)) return null
  const left = items.filter((_, i) => !indexes.has(i))
  return left.length ? { ...read, [list]: left } : null
}
