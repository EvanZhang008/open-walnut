/**
 * The task fields only the cloud companion writes while the Mac is away, beside the queueable
 * fields every replica writes (offline-host-core.ts QUEUEABLE_TASK_FIELDS): a task's watch
 * (task_watch, PUT /api/v1/tasks/:id/watch) and a node's Brief (brief_write, PUT
 * /api/v1/tasks/:id/brief). Before, a host held both calls for the Mac while it was away; the
 * companion, which holds an exact copy of the task store, now runs their routes on its copy while
 * it leads the host (core/leader/backup-gateway.ts), and the write reaches the Mac by field
 * (`task-fields`, live or through its journal), merged like any other field
 * (task-fields.ts: the Mac's value untouched since the companion's base takes it, else the newer
 * write wins by its field time).
 *
 *   one word    the Mac says it merges them by naming COMPANION_FIELDS_KIND in its drain of the
 *               companion's journal (apply-v2.ts drainedV2Kinds). A companion that has not heard
 *               it takes neither call, and the host holds it for the Mac as before: an older Mac
 *               refuses a record naming a field it does not merge, whole.
 *   one source  the Mac takes them only from the companion (its journal, its live ops), never from
 *               a host's journal: a host never writes them (its own list is QUEUEABLE_TASK_FIELDS).
 *   one check   the online routes' own refusals, made by the Mac on the row it lands on
 *               (patch-check.ts checkResolvedPatch, under the row's lock): a complete task takes
 *               neither, a Brief is Main's or a lead's, and each value has its stored shape.
 *
 * The watch clock runs on the Mac only (status-reconcile.ts): a watch set on the companion acts
 * once the Mac is back, and the route's answer says so. Pure: no store, no config.
 */

/** The fields the Mac merges from the companion alone. */
export const COMPANION_TASK_FIELDS = ['watch', 'brief'] as const
export type CompanionTaskField = (typeof COMPANION_TASK_FIELDS)[number]

/**
 * The word a Mac adds to its drain of the companion's journal when it merges COMPANION_TASK_FIELDS.
 * No record has this kind: the drain filters records by kind, so naming it hands out nothing.
 */
export const COMPANION_FIELDS_KIND = 'task-fields-watch-brief'

/**
 * In the companion's drain answers (`writes`): a new task whose maker asked for local only never goes in a `task-create`
 * record there, and every record says what this box knew of the tasks above it (`notLocal`, `localOnly`, `asAbove`:
 * core/companion-journal.ts). A Mac names `task-create` to this box only once
 * it read the word (offline-merge/apply-v2.ts drainedV2Kinds).
 */
export const CREATES_SAY_NOT_LOCAL = 'task-create-says-not-local'

/** The op that writes each field, as the companion's gateway takes it while it leads a host. */
export const COMPANION_FIELD_OPS: Readonly<Record<string, CompanionTaskField>> = { task_watch: 'watch', brief_write: 'brief' }

export function isCompanionTaskField(field: string): field is CompanionTaskField {
  return (COMPANION_TASK_FIELDS as readonly string[]).includes(field)
}

const isIso = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v))
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The row a refusal reads: its id, title, phase and org role. */
export interface CompanionFieldRow { id: string; title?: string; phase?: string; status?: string; org_role?: string | null }

/**
 * Why the Mac refuses `patch`'s companion fields on `row` (null: they may land): the refusals the
 * online route gives (task-watch-v1.ts, brief-write.ts), and a value without the stored shape. Only
 * fields the patch writes are read; a patch without them is never refused here.
 */
export function companionFieldRefusal(row: CompanionFieldRow, patch: Record<string, unknown>): string | null {
  const name = `"${row.title ?? row.id}"`
  const complete = row.phase === 'COMPLETE' || row.status === 'done'
  if ('watch' in patch) {
    if (complete) return `${name} is complete: a watch ends with a completion`
    const w = patch.watch
    if (w !== null && !(isObject(w) && typeof w.by === 'string' && w.by && w.by !== row.id
      && typeof w.every_ms === 'number' && Number.isFinite(w.every_ms) && w.every_ms > 0 && isIso(w.set_at))) {
      return 'a watch must name the task that hears it (not the task itself), how often, and when it was set'
    }
  }
  if ('brief' in patch) {
    if (row.org_role !== 'main' && row.org_role !== 'lead') return `${name} is not Main or a lead: only they keep a Brief`
    if (complete) return `${name} is complete: its Brief is kept as it was`
    const b = patch.brief
    if (!(isObject(b) && typeof b.text === 'string' && b.text.trim() && isIso(b.at))) return 'a Brief must have its text and when it was written'
  }
  return null
}
