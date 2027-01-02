/**
 * What a create made on this host while the primary is away does with each field of its body: one typed
 * row per field `task_create` sends, so a field added to the op does not compile until it is decided here.
 *
 *   field     a field of the record, as an update's (write-port.ts QUEUEABLE_TASK_FIELDS)
 *   place     where the task is filed (away-create-placement.ts)
 *   asks      what the record says beside its fields, for a process manager and a primary that keep it
 *             (KEYED_CREATE_CAP), else refused
 *   dropped   nothing is lost by it: `why`
 *   refused   the create is refused with `why`, and nothing is made
 *
 * A body key that is none of the op's (a phone's, the console's) is a field when it may queue, else refused.
 */
import type { TASK_CREATE } from '../ops/tasks.js'
import type { TASK_START_INPUT } from '../ops/task-execution.js'

/** The op's own keys that never reach the create route: the start's, the message and how it is to start. */
type StartOnly = Exclude<keyof typeof TASK_START_INPUT, 'thread'> | 'record_only' | 'start_session' | 'start_message'
/** Those keys, one by one: a start input the op gains does not compile until it is here (leader-had-core.ts reads them). */
export const CREATE_START_ONLY: { readonly [K in StartOnly]: true } = {
  message: true, cwd: true, host: true, model: true, mode: true, engine: true, effort: true, fixes_host: true, user_request: true, create_cwd: true, workspace: true,
  expect_reply: true, reply_timeout: true, hands_on: true, start_attempt_id: true, record_only: true, start_session: true, start_message: true,
}
export type CreateBodyField = Exclude<keyof typeof TASK_CREATE.input, StartOnly> | 'launch_cwd' | 'launch_host' | 'launch_host_asked'

export type AwayCreateRule =
  | { as: 'field' | 'place' | 'asks' }
  | { as: 'dropped'; why: string; /** Only for a start that follows: a paired device sends none, so its own is refused. */ start?: true }
  | { as: 'refused'; why: string }

const RETIRED: AwayCreateRule = { as: 'dropped', why: 'retired: the primary ignores it too' }
const START_HINT: AwayCreateRule = { as: 'dropped', start: true, why: 'the start that follows names the machine and folder itself, and the task records them when its session is taken over' }

export const AWAY_CREATE_FIELDS: { readonly [F in CreateBodyField]: AwayCreateRule } = {
  title: { as: 'field' }, description: { as: 'field' }, tags: { as: 'field' }, priority: { as: 'field' },
  due_date: { as: 'field' }, start_date: { as: 'field' }, end_date: { as: 'field' }, pinned: { as: 'field' },
  project: { as: 'place' }, group_id: { as: 'place' }, focus_tier: { as: 'place' },
  local: { as: 'asks' }, idempotency_key: { as: 'asks' },
  project_reason: RETIRED, confirm_new: RETIRED, new_reason: RETIRED,
  launch_cwd: START_HINT, launch_host: START_HINT, launch_host_asked: START_HINT,
  user_words: { as: 'refused', why: 'your Mac checks them against the project they name' },
  thread: { as: 'refused', why: 'threads are handed on by your Mac' },
  director: { as: 'refused', why: 'only your Mac gives a task that part' },
  pure_leader: { as: 'refused', why: 'only your Mac gives a task that part' },
  role: { as: 'refused', why: 'only your Mac gives a task that part' },
}

/**
 * The daemon capability whose follower.op task_create keeps `private` and `created_by_key`. A primary that
 * files a task by them says so in its drains (`task-create-keyed`), which the daemon checks.
 */
export const KEYED_CREATE_CAP = 'follower-create-keyed-v1'

/** What a create asks beside its fields (`asks`), read from its body. */
export interface CreateAsks { private?: true; key?: string }

/**
 * A create's body sorted by the table: the inputs that go on, what it asks, and each refused field with why.
 * `device`: made by a paired device, whose create no start follows.
 */
export function sortCreateBody(body: Record<string, unknown>, device: boolean): { inputs: Record<string, unknown>; asks: CreateAsks; refused: Array<{ field: string; why: string }> } {
  const inputs: Record<string, unknown> = {}
  const asks: CreateAsks = {}
  const refused: Array<{ field: string; why: string }> = []
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue
    const rule: AwayCreateRule | undefined = Object.prototype.hasOwnProperty.call(AWAY_CREATE_FIELDS, k) ? AWAY_CREATE_FIELDS[k as CreateBodyField] : undefined
    if (!rule || rule.as === 'field' || rule.as === 'place') { inputs[k] = v; continue }
    if (rule.as === 'refused') { refused.push({ field: k, why: rule.why }); continue }
    if (rule.as === 'dropped') { if (rule.start && device) refused.push({ field: k, why: 'a start asked with it needs your Mac' }); continue }
    // `local: false` is what a create that names none asks.
    if (k === 'local' && v === true) asks.private = true
    if (k === 'idempotency_key' && typeof v === 'string') asks.key = v
  }
  return { inputs, asks, refused }
}
