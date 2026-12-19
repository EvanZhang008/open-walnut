/**
 * Every machine a task row names, after a switch between machines (promote.ts, run before the path
 * rewrite, beside the checks' hosts: check-hosts.ts, and the sessions' hosts: session-hosts.ts).
 *
 * A task names machines by host key: its folder's (Task.cwd_place.host, sessions/folder-record.ts),
 * its workspace's (Task.workspace.host), where a VP, lead or router itself runs (node_place), and
 * the hosts of its starts, queued start, engine switch and the rest (task-host-fields.ts lists them
 * all; its ratchet reads the Task type). '', 'local' or `__local__` is the leader's own machine, and
 * what they name does not move with the leader. So in the promoted home:
 *
 *   - a place on the old leader's own machine names the old machine's host row (`oldMachine`): the
 *     old machine is a host of the new leader now, and the folder is still there;
 *   - a place that names the new machine's own row (`newMachine`) is `__local__`: that machine
 *     leads now.
 *
 * Any other host (a `@tag` selector too) is another machine's and stays. A folder in the old DATA home stays `__local__`:
 * the data home moves with the leader and the path rewrite makes it the new home's (home-path-rules.ts
 * `task-home-places`; an Ask's folder is the data home). Without the old machine's host key nothing
 * moves, and with one key for both machines there is nothing to swap.
 *
 * A folder's `__local__` (and a node's) names the machine that wrote it (Task.cwd_place.machine, task-manager.ts
 * placeOf), so a switch an older Walnut made, which moves no host, leaves it not known rather than
 * this machine's (folder-record.ts recordedFolderHost). This step keeps that true: a place it moves
 * to the old machine's row loses the stamp, and one that is `__local__` after it (moved here, or a
 * data-home folder) is stamped with this machine (`here`; none known: unstamped, taken as written).
 * Which `__local__` folders are the old machine's goes by the same stamp: one this machine wrote
 * (left by an older Walnut's switch the other way) stays `__local__`; one the old leader wrote, or
 * one with no stamp, moves to its row; one a third machine wrote is left as it is (not known).
 * The other host fields carry no such stamp: their readers take them as written.
 *
 * Run once per switch: the swap is not its own inverse. The places it moves are written down first
 * (`local/leader-switch/task-hosts-<switch>.json`), then changed, then the record is marked done, so a
 * promotion resumed after a kill gives what one run gives and moves nothing it did not name.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database from '../../../lib/sqlite.js'
import { writeAtomic } from './home-paths.js'
import { homeSpellings, relInHome } from './home-sessions.js'
import { fieldId, TASK_HOST_FIELDS, type TaskHostField } from './task-host-fields.js'

/** The store this step changes (a database the path rewrite already rewrites: its size is not compared, its rows are kept). */
export const TASK_HOSTS_FILE = path.join('tasks', 'tasks.sqlite')
const LOCAL = '__local__'

/** The host fields this step swaps, by id; a record an earlier version wrote names two by their object. */
const FIELDS = new Map<string, TaskHostField>(TASK_HOST_FIELDS.map((f) => [fieldId(f), f]))
const LEGACY_IDS: Record<string, string> = { cwd_place: 'cwd_place.host', workspace: 'workspace.host' }
const fieldOf = (id: string): TaskHostField | undefined => FIELDS.get(LEGACY_IDS[id] ?? id)

export interface TaskHostsMove {
  /** The old leader machine's host row, as the new leader's config names it in hosts. */
  oldMachine?: string
  /** The new leader machine's host key, when the config gives it one. */
  newMachine?: string
  /** The old leader's data home, as its data names it: a folder in it stays `__local__`. */
  homeFrom?: string
  /** This machine's stable id (machine-id.ts), stamped on the folders that are `__local__` after the switch. */
  here?: string
  /** The old leader's machine id (the switch's `from`): only a `__local__` it wrote, or one with no stamp, is its. */
  oldMachineId?: string
}

export interface TaskHostsResult {
  toOldMachine: number
  toOwnDaemon: number
  alreadyDone: boolean
}

/** Tests only: where a kill lands. */
export interface TaskHostsHooks {
  afterRecord?: () => void
  afterWrite?: () => void
}

interface Move { id: string; field: string }
interface TaskHostsRecord {
  v: 1
  oldMachine: string
  newMachine: string | null
  toOld: Move[]
  toLocal: Move[]
  /** Folders that stay `__local__` (in the data home): stamped with this machine. */
  keepLocal?: Move[]
  here?: string | null
  at: string
  done?: true
}

/** The record of switch `switchId`'s task-hosts step in `home`. */
export function taskHostsFile(home: string, switchId: string): string {
  return path.join(home, 'local', 'leader-switch', `task-hosts-${switchId}.json`)
}

function readRecord(file: string): TaskHostsRecord | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<TaskHostsRecord> | null
    return v && v.v === 1 && Array.isArray(v.toOld) && Array.isArray(v.toLocal) ? v as TaskHostsRecord : null
  } catch { return null }
}

/** Whether this step finished for `switchId` in `home`. */
export function taskHostsMarked(home: string, switchId: string): boolean {
  return readRecord(taskHostsFile(home, switchId))?.done === true
}

const isLocalHost = (host: unknown): boolean => host === '' || host === 'local' || host === LOCAL

/** The object at `at` (a dotted path) in a payload, when it is one. */
function objectAt(p: unknown, at: string): Record<string, unknown> | undefined {
  let v: unknown = p
  for (const k of at.split('.')) v = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined
}

export function moveTaskHosts(home: string, switchId: string, move: TaskHostsMove, hooks: TaskHostsHooks = {}): TaskHostsResult {
  const none: TaskHostsResult = { toOldMachine: 0, toOwnDaemon: 0, alreadyDone: false }
  const { oldMachine, newMachine } = move
  if (!oldMachine || oldMachine === newMachine) return none
  const recordFile = taskHostsFile(home, switchId)
  let record = readRecord(recordFile)
  if (record?.done) return { ...none, alreadyDone: true }
  const file = path.join(home, TASK_HOSTS_FILE)
  if (!fs.existsSync(file)) return none
  const db = new Database(file)
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get()) return none
    if (!record) {
      // The places as the copy holds them, read once: the swap below is decided from this, never from the store as a kill left it.
      const spellings = move.homeFrom ? homeSpellings(move.homeFrom) : []
      // Only rows that can hold a host field (each field's top object is named in the payload).
      const tops = [...new Set(TASK_HOST_FIELDS.map((f) => f.at.split('.')[0]))]
      const rows = db.prepare(`SELECT id, payload FROM tasks WHERE payload IS NOT NULL AND (${tops.map(() => 'instr(payload, ?) > 0').join(' OR ')})`).all(...tops.map((t) => `"${t}"`)) as Array<{ id: string; payload: string }>
      const toOld: Move[] = []
      const toLocal: Move[] = []
      const keepLocal: Move[] = []
      for (const r of rows) {
        let p: unknown
        try { p = JSON.parse(r.payload) } catch { continue }
        for (const f of TASK_HOST_FIELDS) {
          const field = fieldId(f)
          const at = objectAt(p, f.at)
          if (!at) continue
          const host = at[f.key] === undefined && f.absentIsLocal ? LOCAL : at[f.key]
          if (typeof host !== 'string') continue
          if (isLocalHost(host)) {
            // Which machine wrote this '__local__' (a stamped field's; the others have none): an older
            // Walnut's switch moves no host, so it may name this machine already, or a third one.
            const machine = f.stamped ? at.machine : undefined
            if (typeof machine === 'string' && move.here && machine === move.here) {
              keepLocal.push({ id: r.id, field })
              continue
            }
            if (typeof machine === 'string' && move.oldMachineId && machine !== move.oldMachineId) continue
            const dir = f.folder?.(at)
            if (spellings.length && typeof dir === 'string' && relInHome(dir, spellings) !== null) {
              if (f.stamped) keepLocal.push({ id: r.id, field })
              continue
            }
            toOld.push({ id: r.id, field })
          } else if (newMachine && host === newMachine) {
            toLocal.push({ id: r.id, field })
          }
        }
      }
      record = { v: 1, oldMachine, newMachine: newMachine ?? null, toOld, toLocal, keepLocal, here: move.here ?? null, at: new Date().toISOString() }
      fs.mkdirSync(path.dirname(recordFile), { recursive: true })
      writeAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`)
    }
    hooks.afterRecord?.()
    // JSON paths from the field table only (never from the record's text): a field it does not know is skipped.
    const at = (m: Move) => `$.${fieldOf(m.field)!.at}`
    const where = (m: Move) => `WHERE id = ? AND json_valid(payload) AND json_type(payload, '${at(m)}') = 'object'`
    const set = (m: Move, host: string) => { if (fieldOf(m.field)) db.prepare(`UPDATE tasks SET payload = json_set(payload, '${at(m)}.${fieldOf(m.field)!.key}', ?) ${where(m)}`).run(host, m.id) }
    // A stamped field's mark of the machine that wrote its `__local__`.
    const stamp = (m: Move, machine: string | null) => {
      if (!fieldOf(m.field)?.stamped) return
      if (machine) db.prepare(`UPDATE tasks SET payload = json_set(payload, '${at(m)}.machine', ?) ${where(m)}`).run(machine, m.id)
      else db.prepare(`UPDATE tasks SET payload = json_remove(payload, '${at(m)}.machine') ${where(m)}`).run(m.id)
    }
    const here = record.here ?? null
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const m of record.toOld) { set(m, record.oldMachine); stamp(m, null) }
      for (const m of record.toLocal) { set(m, LOCAL); stamp(m, here) }
      for (const m of record.keepLocal ?? []) stamp(m, here)
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch { /* none open */ }
      throw err
    }
  } finally {
    db.close()
  }
  hooks.afterWrite?.()
  writeAtomic(recordFile, `${JSON.stringify({ ...record, done: true }, null, 2)}\n`)
  return { toOldMachine: record.toOld.length, toOwnDaemon: record.toLocal.length, alreadyDone: false }
}
