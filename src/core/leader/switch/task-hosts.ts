/**
 * Where a task's recorded folder and its isolated workspace live, after a switch between machines
 * (promote.ts, run before the path rewrite, beside the checks' hosts: check-hosts.ts, and the
 * sessions' hosts: session-hosts.ts).
 *
 * A task names the host of its folder (Task.cwd_place.host, sessions/folder-record.ts) and of its
 * workspace (Task.workspace.host) by key; no key ('', 'local' or `__local__`) is the leader's own
 * machine. Those folders are that machine's files, and they do not move with the leader. So in the
 * promoted home:
 *
 *   - a place on the old leader's own machine names the old machine's host row (`oldMachine`): the
 *     old machine is a host of the new leader now, and the folder is still there;
 *   - a place that names the new machine's own row (`newMachine`) is `__local__`: that machine
 *     leads now.
 *
 * Any other host is another machine's and stays. A folder in the old DATA home stays `__local__`:
 * the data home moves with the leader and the path rewrite makes it the new home's (home-path-rules.ts
 * `task-home-places`; an Ask's folder is the data home). Without the old machine's host key nothing
 * moves, and with one key for both machines there is nothing to swap.
 *
 * A folder's `__local__` names the machine that wrote it (Task.cwd_place.machine, task-manager.ts
 * placeOf), so a switch an older Walnut made, which moves no host, leaves it not known rather than
 * this machine's (folder-record.ts recordedFolderHost). This step keeps that true: a place it moves
 * to the old machine's row loses the stamp, and one that is `__local__` after it (moved here, or a
 * data-home folder) is stamped with this machine (`here`; none known: unstamped, taken as written).
 * Which `__local__` folders are the old machine's goes by the same stamp: one this machine wrote
 * (left by an older Walnut's switch the other way) stays `__local__`; one the old leader wrote, or
 * one with no stamp, moves to its row; one a third machine wrote is left as it is (not known).
 * A workspace's host carries no such stamp: its readers take `workspace.host` as written.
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

/** The store this step changes (a database the path rewrite already rewrites: its size is not compared, its rows are kept). */
export const TASK_HOSTS_FILE = path.join('tasks', 'tasks.sqlite')
const LOCAL = '__local__'

/** The host fields of a task's payload this step swaps, by their JSON path. */
const FIELDS = { cwd_place: '$.cwd_place.host', workspace: '$.workspace.host' } as const
type Field = keyof typeof FIELDS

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

interface Move { id: string; field: Field }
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

type Payload = { cwd_place?: { host?: unknown; cwd?: unknown } | null; workspace?: { host?: unknown; root?: unknown; cwd?: unknown } | null }

/** The folder each field's host is the host of (a workspace's root, else its folder). */
function folderOf(p: Payload, field: Field): unknown {
  return field === 'cwd_place' ? p.cwd_place?.cwd : p.workspace?.root ?? p.workspace?.cwd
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
      const rows = db.prepare("SELECT id, payload FROM tasks WHERE payload IS NOT NULL AND (instr(payload, '\"cwd_place\"') > 0 OR instr(payload, '\"workspace\"') > 0)").all() as Array<{ id: string; payload: string }>
      const toOld: Move[] = []
      const toLocal: Move[] = []
      const keepLocal: Move[] = []
      for (const r of rows) {
        let p: Payload
        try { p = JSON.parse(r.payload) as Payload } catch { continue }
        for (const field of Object.keys(FIELDS) as Field[]) {
          const at = p[field]
          if (!at || typeof at !== 'object' || typeof at.host !== 'string') continue
          if (isLocalHost(at.host)) {
            // Which machine wrote this '__local__' (a folder's stamp; a workspace has none): an older
            // Walnut's switch moves no host, so it may name this machine already, or a third one.
            const machine = field === 'cwd_place' ? (at as { machine?: unknown }).machine : undefined
            if (typeof machine === 'string' && move.here && machine === move.here) {
              keepLocal.push({ id: r.id, field })
              continue
            }
            if (typeof machine === 'string' && move.oldMachineId && machine !== move.oldMachineId) continue
            const dir = folderOf(p, field)
            if (spellings.length && typeof dir === 'string' && relInHome(dir, spellings) !== null) {
              if (field === 'cwd_place') keepLocal.push({ id: r.id, field })
              continue
            }
            toOld.push({ id: r.id, field })
          } else if (newMachine && at.host === newMachine) {
            toLocal.push({ id: r.id, field })
          }
        }
      }
      record = { v: 1, oldMachine, newMachine: newMachine ?? null, toOld, toLocal, keepLocal, here: move.here ?? null, at: new Date().toISOString() }
      fs.mkdirSync(path.dirname(recordFile), { recursive: true })
      writeAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`)
    }
    hooks.afterRecord?.()
    const at = (m: Move) => FIELDS[m.field].replace(/\.host$/, '')
    const where = (m: Move) => `WHERE id = ? AND json_valid(payload) AND json_type(payload, '${at(m)}') = 'object'`
    const set = (m: Move, host: string) => db.prepare(`UPDATE tasks SET payload = json_set(payload, '${FIELDS[m.field]}', ?) ${where(m)}`).run(host, m.id)
    // A folder's stamp of the machine that wrote its `__local__` (a workspace has none).
    const stamp = (m: Move, machine: string | null) => {
      if (m.field !== 'cwd_place') return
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
