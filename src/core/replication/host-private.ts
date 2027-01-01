/**
 * What the copies of a SHARED host never hold: a task Walnut keeps local (Task.sync_hold: made local,
 * created Local, found private by the user's words or the model, or still being judged) that does
 * not live on that host, every task under it (its subtasks at any depth, held or not), and
 * everything copied for them (their sessions, requests, board, letters and their bodies and cards,
 * routines, notifications, search docs; MEMORY.md and notes ride on the row).
 *
 * "Local" means one thing: not to an outside service. It never keeps a task from the user's other
 * machines, so a host only the user uses, and the cloud companion, take a local task as any other
 * (`privacyOnHost`, the one place that asks). A host other people use too (hosts/shared-host.ts: the
 * user's setting, a pod, a host nobody knows, settings nobody could read) is the exception, and there WHERE a task lives
 * decides: a task whose own session runs on it is worked on there, its CLI and transcript are there.
 * Kept off that host as well, its session could read neither its own task nor its subtasks once the
 * leader was away (2026-12-29: a lead and its workers, held for a tracker alone). So a shared host is
 * asked for by name (`HostPrivacy.forHost`), and a held task goes to the shared hosts its sessions
 * run on and to no other (`keptOn`).
 *
 * ONE place on the sending side. Every copy round (task-replica.ts, kinds/copy-kind.ts,
 * search-replica.ts) builds what a host target receives through `hostManifest` /
 * `searchKeyKeptFromHosts`, and so does every copy the host's daemon takes (host-slice.ts,
 * routines/trigger-push.ts, host-replica.ts: providers/daemon-twin-state.ts lists them, each with
 * where it is filtered), so a follower of any build, an older one included, never receives
 * such a row; a row it already holds goes at the next round by the protocol's own removal (the
 * manifest no longer names it). One kind asks the opposite, what lives on the host and under it
 * (`livesHereOnly`, livingPlaces: the Threads, kinds/threads.ts). The host learns only the ids it lacks (kinds/local-tasks.ts),
 * so its own answers can say why instead of "not found".
 *
 * Each copy kind names whose its rows are (`owners`): refs `task:<id>`, `session:<sid>`, or
 * `<kind>:<key>` for a row that belongs to a row of another kind (a letter body to its letter,
 * named in `derivedFrom`). A kind of no one's rows says why (`taskFree`).
 * tests/core/replication/host-private-guard.test.ts holds every kind and every daemon copy to it.
 * A change of the kept set reaches every copy within seconds (onHostPrivacyChange), not at its sweep.
 * A host manifest names the rows it leaves out (`leftOut`, kind.ts), so their removal never waits
 * on the half rule, however many tasks were made local at once. A routine of a kept task keeps its
 * clock off the host too (routines/clock-kept.ts).
 *
 * A `livesHereOnly` kind asks of the companion what it asks of any machine: it gets the rows of
 * the tasks that run on it and of what is under them.
 */

import type { SessionRecord, Task } from '../types.js'
import { normalizeHostKey } from '../host-key.js'
import { keptLocal } from '../private-tasks/visibility.js'
import { matchIdRef } from '../../lib/id-ref.js'
import { armKept, keepStoreWork, storeWork } from '../../lib/kept-work.js'
import { keptManifestHash, manifestHashOf, sha12, type ManifestEntry } from './kind.js'
import type { KindManifest } from './kind-leader.js'

/** A kind of no one's rows, and why (the guard test reads the reason). */
export interface TaskFree { taskFree: string }
/** Whose a row is: `task:<id>`, `session:<sid>`, `<kind>:<key>` (absent ids are skipped). */
export type RowOwners<Row> = ((row: Row) => ReadonlyArray<string | undefined | null | false>) | TaskFree

export function taskFree(why: string): TaskFree {
  return { taskFree: why }
}

export function isTaskFree(o: unknown): o is TaskFree {
  return !!o && typeof o === 'object' && typeof (o as TaskFree).taskFree === 'string'
}

/** What a copy kind tells this module: its name, its key, whose its rows are. */
export interface OwnedKind<Row> {
  kind: string
  key(row: Row): string
  owners?: RowOwners<Row>
  /** The kind whose rows this kind's `<kind>:<key>` refs name (inbox bodies: 'inbox'). */
  derivedFrom?: string
  /** The list of what a host lacks (kinds/local-tasks.ts, keyed by task id): it takes only the rows of the tasks kept off it. */
  keptOnly?: true
  /** The opposite question (kinds/threads.ts): a machine takes only the rows of the tasks that live on it (livingPlaces), the companion's own too. */
  livesHereOnly?: true
}

/** A task held by its own mark: the one that keeps it from outside services. It is kept off every shared host it does not live on (keptOn). */
export function keptFromHosts(task: { sync_hold?: unknown }): boolean {
  return keptLocal(task)
}

/** The tasks kept off shared hosts this round, and their sessions. */
export interface HostPrivacy {
  /** Every task kept: held itself, or under a held task (its subtasks, at any depth). */
  readonly tasks: ReadonlySet<string>
  readonly sessions: ReadonlySet<string>
  /** Changes whenever either set does ('' when nothing is kept). */
  readonly sig: string
  /** Keys of another kind's rows left out this round, by kind (filled as kinds are filtered). */
  readonly derived: Map<string, ReadonlySet<string>>
  /**
   * The same for one shared host, reached by `names` (its key and aliases): without the tasks that
   * live there. Whether the host is shared is asked before it (privacyOnHost, which every copy goes
   * through); the sets above are what no shared host would hold if no task ran on one. Absent on a
   * value that is one host's already.
   */
  readonly forHost?: (names: readonly string[]) => HostPrivacy
  /** The tasks that live on this host (withTasksHere): what a `livesHereOnly` kind sends there, and nothing else. */
  readonly here?: ReadonlySet<string>
}

type PrivacyTask = Pick<Task, 'id'> & { sync_hold?: unknown; parent_task_id?: string | null }

/** Each task's parent as every reader resolves it (lib/id-ref.ts: the exact id, else a legacy prefix). */
function parentReader(tasks: ReadonlyArray<PrivacyTask>): (t: PrivacyTask) => PrivacyTask | undefined {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  // A legacy prefix ref: its candidates are read once per ref, and never name the child itself.
  const byPrefix = new Map<string, PrivacyTask[]>()
  return (t) => {
    const ref = t.parent_task_id
    if (!ref || ref === t.id) return undefined
    const exact = byId.get(ref)
    if (exact) return exact
    let hits = byPrefix.get(ref)
    if (!hits) byPrefix.set(ref, hits = matchIdRef(tasks, ref))
    return hits.find((x) => x.id !== t.id)
  }
}

/**
 * The tasks kept: each held task and everything under it. A subtask restates its lead's work,
 * so it is kept with it whether or not it carries a hold of its own. A loop in the parent chain
 * ends the walk there, as `atLoop` says. `verdict`: a task's own answer, before its parent's is asked (true: kept,
 * false: not, null: as its parent).
 */
function keptTasksOf(
  tasks: ReadonlyArray<PrivacyTask>, parentOf: (t: PrivacyTask) => PrivacyTask | undefined, verdict: (t: PrivacyTask) => boolean | null, atLoop = false,
): Set<string> {
  const kept = new Set<string>()
  const memo = new Map<string, boolean>()
  for (const t of tasks) {
    const path: string[] = []
    const seen = new Set<string>()
    let cur: PrivacyTask | undefined = t
    let result = false
    while (cur) {
      const known = memo.get(cur.id)
      if (known !== undefined) { result = known; break }
      if (seen.has(cur.id)) { result = atLoop; break }
      seen.add(cur.id)
      path.push(cur.id)
      const own = verdict(cur)
      if (own !== null) { result = own; break }
      cur = parentOf(cur)
    }
    for (const id of path) memo.set(id, result)
    if (result) kept.add(t.id)
  }
  return kept
}

type PrivacySession = Pick<SessionRecord, 'claudeSessionId' | 'taskId'> & Partial<Pick<SessionRecord, 'host' | 'archived' | 'provider' | 'type'>> & { legacyTaskId?: string }

/** A session that makes its task live on the machine it runs on: a CLI's, not one put away. */
function placesTask(s: PrivacySession): boolean {
  return !s.archived && s.provider !== 'embedded' && s.provider !== 'sdk'
}

/**
 * A background run of Walnut's own about a task (triage, a hook, a clock, a built-in helper): it runs
 * where the leader runs whatever the task, and its record is dropped after 30 days, so it never says
 * where the task was worked on. Its row still stays off a host it did not run on.
 */
function backgroundRun(s: PrivacySession): boolean {
  return s.type === 'triage' || s.type === 'hook' || s.type === 'cron' || (s.type === 'subagent' && s.provider === 'embedded')
}

const sigOf = (tasks: Iterable<string>, sessions: Iterable<string>): string => sha12(`${[...tasks].sort().join('\n')}\n--\n${[...sessions].sort().join('\n')}`)

type SessionPlace = { sid: string; host: string; places: boolean; background: boolean }

/**
 * What one host leaves out of the kept set `all`. A task goes to the host when a session of its own
 * runs there (`lives`). Else it goes where its parent goes, but for a held one only while no session of
 * it was ever on another machine, archived or not: its work is there, and following its parent would
 * carry it off that machine. A session of a task that goes, run elsewhere, stays off (its title and
 * folder are that machine's).
 */
function keptOn(
  names: readonly string[], all: ReadonlySet<string>, keptTasks: ReadonlyArray<PrivacyTask>, parentOf: (t: PrivacyTask) => PrivacyTask | undefined,
  sessionsOf: ReadonlyMap<string, ReadonlyArray<SessionPlace>>, base: HostPrivacy,
): HostPrivacy {
  const here = new Set(names.map(normalizeHostKey))
  const lives = (id: string): boolean => sessionsOf.get(id)?.some((s) => s.places && here.has(s.host)) === true
  const elsewhere = (id: string): boolean => sessionsOf.get(id)?.some((s) => !s.background && !here.has(s.host)) === true
  const tasks = keptTasksOf(keptTasks, parentOf, (t) => {
    if (lives(t.id)) return false
    // Above the kept tasks: one that does not run here gives its children no reason to come.
    if (!all.has(t.id)) return true
    if (keptFromHosts(t) && elsewhere(t.id)) return true
    // As its parent; with none, a held task that runs nowhere is on no host.
    return parentOf(t) ? null : true
  }, true)
  const sessions = new Set<string>()
  for (const id of all) {
    const off = tasks.has(id)
    for (const s of sessionsOf.get(id) ?? []) if (off || !here.has(s.host)) sessions.add(s.sid)
  }
  if (tasks.size === base.tasks.size && sessions.size === base.sessions.size) return { tasks: base.tasks, sessions: base.sessions, sig: base.sig, derived: new Map() }
  return { tasks, sessions, sig: tasks.size === 0 && sessions.size === 0 ? '' : sigOf(tasks, sessions), derived: new Map() }
}

export function hostPrivacyOf(tasks: ReadonlyArray<PrivacyTask>, sessions: ReadonlyArray<PrivacySession>): HostPrivacy {
  if (!tasks.some((t) => keptFromHosts(t))) return nothingKept()
  const parentOf = parentReader(tasks)
  const kept = keptTasksOf(tasks, parentOf, (t) => (keptFromHosts(t) ? true : null))
  const sids = new Set<string>()
  // The kept tasks and the tasks right above them: a held one that runs nowhere goes where that parent runs.
  const keptTasks = tasks.filter((t) => kept.has(t.id))
  const above = new Set<string>()
  for (const t of keptTasks) { const p = parentOf(t); if (p && !kept.has(p.id)) above.add(p.id) }
  // Whose session each is: a session a newer one detached places no task, and is its old task's still.
  const sessionsOf = new Map<string, SessionPlace[]>()
  const add = (id: string, row: SessionPlace): void => {
    const list = sessionsOf.get(id)
    if (list) list.push(row)
    else sessionsOf.set(id, [row])
  }
  // What a host's part is worked out from beside the ids: who holds, who is above, where each session runs.
  const where = keptTasks.map((t) => `${t.id}<${parentOf(t)?.id ?? ''}${keptFromHosts(t) ? '!' : ''}`)
  for (const s of sessions) {
    const own = kept.has(s.taskId)
    const legacy = s.legacyTaskId !== undefined && kept.has(s.legacyTaskId)
    const over = !own && above.has(s.taskId)
    if (!own && !legacy && !over) continue
    const sid = s.claudeSessionId
    const row = { sid, host: normalizeHostKey(s.host), places: placesTask(s), background: backgroundRun(s) }
    if (own || legacy) sids.add(sid)
    if (own || over) add(s.taskId, row)
    if (legacy && s.legacyTaskId !== s.taskId) add(s.legacyTaskId!, { ...row, places: false })
    // A session that moved to another machine, or was put away, moves its task: every host's copy is worked out again.
    // So does one a newer session detached: whose it is, and whose it was, are part of the place.
    where.push(`${sid}@${row.host}${row.places ? '' : '-'}${row.background ? '~' : ''}<${s.taskId}<${s.legacyTaskId ?? ''}`)
  }
  const base: HostPrivacy = { tasks: kept, sessions: sids, sig: sigOf(kept, where), derived: new Map() }
  const byHost = new Map<string, HostPrivacy>()
  return {
    ...base,
    forHost: (names) => {
      const key = [...new Set(names.map(normalizeHostKey))].sort().join('\n')
      let one = byHost.get(key)
      if (!one) byHost.set(key, one = keptOn(names, kept, keptTasks, parentOf, sessionsOf, base))
      return { ...one, derived: new Map() }
    },
  }
}

/**
 * `p` for the host reached by `names`; a value that is one host's already, as it is. A host only the
 * user uses is kept off nothing. One machine under several names is shared when any of them is.
 */
export async function privacyOnHost(p: HostPrivacy, names: readonly string[]): Promise<HostPrivacy> {
  if (p.tasks.size === 0 || !p.forHost) return p
  const { hostIsShared } = await import('../hosts/shared-host.js')
  for (const name of names) if (await hostIsShared(name)) return p.forHost(names)
  return nothingKept()
}

/**
 * Every name the leader reaches a copy target's machine by (replica-targets.ts `host:<key>`). The
 * companion's machine is a host of its own (hosts/cloud-box-host.ts): what lives there is what runs there.
 * Told by the target's `kind`: a host may be named like the companion's target id.
 */
async function namesOfTarget(target: { id: string; kind?: string }): Promise<string[]> {
  const { hostNamesOf } = await import('../session-channel/start-task-rows.js')
  if (target.kind === 'companion') return hostNamesOf((await import('../hosts/cloud-box-host.js')).CLOUD_BOX_HOST_ALIAS)
  return hostNamesOf(target.id.startsWith('host:') ? target.id.slice('host:'.length) : target.id)
}

/**
 * `p` for one copy target (replica-targets.ts `host:<key>`), by every name the leader reaches that
 * machine by. The one way a copy round asks: a round that filtered every host by one set would keep
 * a task off the host it runs on.
 */
export async function privacyForTarget(p: HostPrivacy, target: { id: string; kind?: string }): Promise<HostPrivacy> {
  return privacyOnHost(p, await namesOfTarget(target))
}

/** Where every task lives, read once from both stores and asked for each host of a round (livingPlaces). */
export interface LivingPlaces {
  /** Every machine a task's own session runs on, by its normalized name. */
  readonly hosts: ReadonlySet<string>
  /**
   * The tasks that live on the host reached by `names`: each task one of whose own sessions runs there
   * (placesTask), and every task under one, but none `off` keeps off that host (on a shared one, a held
   * subtask that runs elsewhere, and what is under it). The question a `livesHereOnly` kind asks, where every other kind
   * asks what a host must not hold.
   */
  on(names: readonly string[], off: Pick<HostPrivacy, 'tasks'>): ReadonlySet<string>
}

/** Tasks or sessions looked at before the event loop runs again: about 13 ms for 8,600 and 6,000 in one step. */
const PLACES_SLICE = 2_000

/** One pass over each store, whatever the number of hosts: a host's own answer then walks only down from its tasks. */
export async function livingPlaces(taskRows: ReadonlyArray<PrivacyTask>, sessionRows: ReadonlyArray<PrivacySession>): Promise<LivingPlaces> {
  // The stores' own lists change in place while this waits.
  const tasks = [...taskRows], sessions = [...sessionRows]
  const nextTurn = (): Promise<void> => new Promise((r) => setImmediate(r))
  await nextTurn()
  const parentOf = parentReader(tasks)
  const under = new Map<string, string[]>()
  for (const [i, t] of tasks.entries()) {
    if (i % PLACES_SLICE === PLACES_SLICE - 1) await nextTurn()
    const parent = parentOf(t)?.id
    const beside = under.get(parent ?? '')
    if (beside) beside.push(t.id)
    else under.set(parent ?? '', [t.id])
  }
  const known = new Set(tasks.map((t) => t.id))
  const own = new Map<string, Set<string>>()
  for (const [i, s] of sessions.entries()) {
    if (i % PLACES_SLICE === PLACES_SLICE - 1) await nextTurn()
    if (!placesTask(s)) continue
    const host = normalizeHostKey(s.host)
    const there = own.get(host)
    if (there) there.add(s.taskId)
    else own.set(host, new Set([s.taskId]))
  }
  return {
    hosts: new Set(own.keys()),
    on: (names, off) => {
      const out = new Set<string>()
      const next = [...new Set(names.map(normalizeHostKey))].flatMap((h) => [...(own.get(h) ?? [])]).filter((id) => known.has(id))
      for (let id = next.pop(); id !== undefined; id = next.pop()) {
        if (out.has(id)) continue
        out.add(id)
        for (const kid of under.get(id) ?? []) next.push(kid)
      }
      for (const id of off.tasks) out.delete(id)
      return out
    },
  }
}

/** Both stores read now (kinds/threads.ts, and once per round for the hosts it serves: copy-kind.ts). */
export async function livingPlacesNow(): Promise<LivingPlaces> {
  const [tm, st] = await Promise.all([import('../task-manager.js'), import('../session-tracker.js')])
  return livingPlaces((await tm.taskStoreForReplica()).tasks, await st.sessionRowsForReplica())
}

/** `p` (one host's: privacyForTarget) with the tasks that live on that target. */
export async function withTasksHere(p: HostPrivacy, target: { id: string; kind?: string }, places: LivingPlaces): Promise<HostPrivacy> {
  const here = places.on(await namesOfTarget(target), p)
  // The set is part of what a derived manifest is kept by (hostManifest).
  return { ...p, here, derived: new Map(), sig: `${p.sig}|${sigOf(here, [])}` }
}

/** What a host's daemon copy leaves out now: the privacy for the host reached by `hostKeys`, and `keptOff` by it. */
export async function keptOffHostNow(hostKeys: readonly string[]): Promise<{ privacy: HostPrivacy; keptOff: (id: string | undefined | null) => boolean }> {
  const privacy = await privacyOnHost(await hostPrivacyNow(), hostKeys)
  return { privacy, keptOff: (id) => !!id && privacy.tasks.has(id) }
}

/** Ids in a text: the runs of letters, digits and hyphens a task or session id is made of. */
const ID_TOKEN = /[A-Za-z0-9][A-Za-z0-9-]{5,}/g

/**
 * Whether a free text of the memory copy (a session summary's `Task: <id>` line, a compaction
 * snapshot, a daily log) names a kept task or one of its sessions: such a file is that task's
 * and leaves a host's copy whole (host-replica.ts).
 */
export function textKeptFromHosts(text: string, p: HostPrivacy): boolean {
  if (nothingLeftOut(p)) return false
  for (const m of text.matchAll(ID_TOKEN)) if (p.tasks.has(m[0]) || p.sessions.has(m[0])) return true
  return false
}

/** Whether a row of `kind` is kept off this host, by the kind's own `owners` (a row of no one's never is). */
export function ownedRowKept<Row>(kind: Pick<OwnedKind<Row>, 'owners'>, row: Row, p: HostPrivacy): boolean {
  const owners = kind.owners
  if (nothingLeftOut(p) || !owners || isTaskFree(owners)) return false
  return rowKept(owners, row, p)
}

/** A host may lack no task and still leave out a session: one of a task that lives there, run elsewhere. */
export function nothingLeftOut(p: HostPrivacy): boolean {
  return p.tasks.size === 0 && p.sessions.size === 0
}

/** Nothing kept: what a target that is not a host gets, and a round with no host target. */
export function nothingKept(): HostPrivacy {
  return { tasks: new Set(), sessions: new Set(), sig: '', derived: new Map() }
}

/** The leader's privacy now: its task store (or the rows the caller already read) and its sessions. */
export async function hostPrivacyNow(tasks?: ReadonlyArray<PrivacyTask>): Promise<HostPrivacy> {
  if (tasks) {
    // Nothing kept: the memo goes too, or it would hold a whole generation of rows until a task is kept again.
    if (!tasks.some((t) => keptFromHosts(t))) { rowsMemo = null; return nothingKept() }
    const sessions = await (await import('../session-tracker.js')).sessionRowsForReplica()
    // The same row objects as the last call's (the stores replace a row on a write, never change
    // it): the same answer, worked out once. Every task replica round asked with its own copy of
    // the list, about 5 MB each over the Mac's 8,600 tasks (2026-12-05, measured on a copy).
    const last = rowsMemo
    if (last && sameRows(last.tasks, tasks) && sameRows(last.sessions, sessions)) return { ...last.value, derived: new Map() }
    const value = hostPrivacyOf(tasks, sessions)
    rowsMemo = { tasks: [...tasks], sessions, value }
    return { ...value, derived: new Map() }
  }
  const tm = await import('../task-manager.js')
  const rows = (await tm.taskStoreForReplica()).tasks
  const taskGen = tm.taskStoreGeneration()
  // Worked out once per change of the stores: every host slice and copy round asks, and each
  // read walked every task and session (2026-11-24: a tenth of the CPU in a 5.7 GB burst). Each
  // read still goes through the stores' own reads, which drop a snapshot another connection made
  // stale (and so move its generation). Each caller gets its own `derived` (filled per round
  // from other kinds' rows).
  if (privacyMemo?.taskGen === taskGen && privacyMemo.sessionGen === null) return nothingKept()
  // Sessions are read only when a task is kept: the common case reads nothing more.
  if (privacyMemo?.taskGen !== taskGen && !rows.some((t) => keptFromHosts(t))) {
    privacyMemo = { taskGen, sessionGen: null, value: nothingKept() }
    return nothingKept()
  }
  const st = await import('../session-tracker.js')
  const sessions = await st.sessionRowsForReplica()
  const sessionGen = st.sessionStoreGeneration()
  let memo = privacyMemo
  if (!(memo?.taskGen === taskGen && memo.sessionGen === sessionGen)) {
    memo = privacyMemo = { taskGen, sessionGen, value: hostPrivacyOf(rows, sessions) }
  }
  return { ...memo.value, derived: new Map() }
}

let privacyMemo: { taskGen: number; sessionGen: number | null; value: HostPrivacy } | null = null
/** The last answer for rows the caller read, with a copy of its list and the session list of that moment (never changed: sessionRowsForReplica). */
let rowsMemo: { tasks: readonly unknown[]; sessions: readonly unknown[]; value: HostPrivacy } | null = null
/** The same objects in the same places. */
function sameRows(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
/** Tests: forget the memo. */
export function _resetHostPrivacyMemoForTesting(): void { privacyMemo = null; rowsMemo = null }

/** A task change is read for a new kept set this long after it (a burst is one read). */
export const PRIVACY_WATCH_MS = 2_000
/** `hosts`: which hosts are shared changed (the kept tasks may stand as they were). */
type PrivacyListener = (moved: { hosts: boolean }) => void
const privacyListeners = new Set<PrivacyListener>()
interface PrivacyWatch { timer: (() => void) | null; sig: string | null; mark: string; name: string; offs: Array<() => void> }
let privacyWatch: PrivacyWatch | null = null

/**
 * `fn` runs when the kept set of any host changes (a task made local or created Local, a hold
 * cleared, a subtask moved under a kept lead, a host marked shared or no longer), so every copy
 * drops or regains those rows within seconds instead of at its next sweep. One subscription for
 * every listener, read a little after each task change, each write of the config and each change of which names are one machine. `read`: tests only.
 */
export function onHostPrivacyChange(fn: PrivacyListener, read: () => Promise<HostPrivacy> = () => hostPrivacyNow()): () => void {
  privacyListeners.add(fn)
  if (!privacyWatch) {
    const w: PrivacyWatch = { timer: null, sig: null, mark: '', name: `host-privacy-${Math.random().toString(36).slice(2, 10)}`, offs: [] }
    privacyWatch = w
    // Read again only after a write of the config, or when two names prove to be one machine: a task change says nothing about the hosts.
    let hosts: Promise<string> | null = null
    const sharedMark = async (): Promise<string> => sha12(await (await import('../hosts/shared-host.js')).sharedHostsMark())
    const hostsMoved = (): void => { hosts = null; later() }
    const check = async (): Promise<void> => {
      const kept = (await read()).sig
      // With nothing kept, whose a host is changes no copy.
      const mark = kept && await (hosts ??= sharedMark().catch((err) => { hosts = null; throw err }))
      const sig = kept && `${kept}|${mark}`
      const changed = w.sig !== null && sig !== w.sig
      const moved = { hosts: !!w.mark && !!mark && mark !== w.mark }
      w.sig = sig
      w.mark = mark
      if (changed && privacyWatch === w) for (const l of [...privacyListeners]) { try { l(moved) } catch { /* a listener's own failure */ } }
    }
    const later = (): void => {
      if (w.timer || privacyWatch !== w) return
      // Nobody awaits this read of the task store: kept, so a test's end cancels it or waits it out before its store goes.
      w.timer = armKept(storeWork(), PRIVACY_WATCH_MS, () => { w.timer = null; return check() }, () => { w.timer = null })
    }
    void keepStoreWork(check()).catch(() => {})
    void import('../event-bus.js').then(({ bus }) => {
      if (privacyWatch !== w) return
      bus.subscribe(w.name, (event) => { if (event.name.startsWith('task:')) later() }, { global: true, interest: ['task:'] })
    }).catch(() => {})
    // A session that moved machine or was archived changes no task, and moves one all the same.
    void import('../session-tracker.js').then(({ onSessionStoreWrite }) => { if (privacyWatch === w) w.offs.push(onSessionStoreWrite(later)) }).catch(() => {})
    void import('../config-manager.js').then(({ onConfigWritten }) => { if (privacyWatch === w) w.offs.push(onConfigWritten(hostsMoved)) }).catch(() => {})
    void import('../hosts/daemon-twins.js').then(({ onDaemonTwinsChange }) => { if (privacyWatch === w) w.offs.push(onDaemonTwinsChange(hostsMoved)) }).catch(() => {})
  }
  return () => {
    privacyListeners.delete(fn)
    if (privacyListeners.size > 0 || !privacyWatch) return
    const w = privacyWatch
    privacyWatch = null
    w.timer?.()
    for (const off of w.offs) off()
    void import('../event-bus.js').then(({ bus }) => bus.unsubscribe(w.name)).catch(() => {})
  }
}

/** The targets the rule is asked for: a host's replica, never the companion (the user's own). */
export function leavesOutPrivate(target: { kind: string }): boolean {
  return target.kind === 'host'
}

/** Whether `ref` names something kept off hosts. */
export function refKept(ref: string, p: HostPrivacy): boolean {
  const at = ref.indexOf(':')
  if (at <= 0) return false
  const kind = ref.slice(0, at)
  const id = ref.slice(at + 1)
  if (!id) return false
  if (kind === 'task') return p.tasks.has(id)
  if (kind === 'session') return p.sessions.has(id)
  return p.derived.get(kind)?.has(id) === true
}

function rowKept<Row>(owners: Exclude<RowOwners<Row>, TaskFree>, row: Row, p: HostPrivacy): boolean {
  for (const ref of owners(row)) if (typeof ref === 'string' && ref && refKept(ref, p)) return true
  return false
}

/** Whether every task `row` belongs to lives on the host (`here`): a row that names none does not. */
function rowHere<Row>(owners: Exclude<RowOwners<Row>, TaskFree>, row: Row, here: ReadonlySet<string>): boolean {
  const refs = owners(row).filter((r): r is string => typeof r === 'string' && r !== '')
  return refs.length > 0 && refs.every((r) => r.startsWith('task:') && here.has(r.slice('task:'.length)))
}

/** A kind's own rows' keys kept off hosts, worked out once per round (for the kinds derived from it). */
async function derivedKeys(name: string, p: HostPrivacy, resolve: (name: string) => Promise<ParentKind | undefined>): Promise<void> {
  if (p.derived.has(name)) return
  const parent = await resolve(name)
  const owners = parent?.owners
  if (!parent || !owners || isTaskFree(owners)) { p.derived.set(name, new Set()); return }
  if (parent.derivedFrom) await derivedKeys(parent.derivedFrom, p, resolve)
  const out = new Set<string>()
  for (const row of await parent.rows()) if (rowKept(owners, row, p)) out.add(parent.key(row))
  p.derived.set(name, out)
}

/** A kind another kind's refs name: its rows are read when no round of it ran first. */
export interface ParentKind extends OwnedKind<any> { rows(): Promise<readonly any[]> }

async function defaultResolve(name: string): Promise<ParentKind | undefined> {
  return (await import('./kinds/index.js')).copyKinds().find((k) => k.kind === name)
}

/** A sync names at most this many left-out keys; past it none (the half rule counts them as before). */
export const LEFT_OUT_MAX = 20_000

/** By the privacy it was filtered with: the hosts of one round leave out different tasks (keptOn). */
const derivedManifests = new WeakMap<object, Map<string, { out: KindManifest<unknown>; left: ReadonlySet<string> }>>()

/**
 * The manifest a host target takes of `kind`: `manifest` without the rows kept off hosts (and
 * without their keys in `keep`). The same object when nothing is left out, so every memo of the
 * round holds as before; else one derived manifest per (manifest, privacy), shared by the hosts
 * that leave out the same. A `keptOnly` kind is the other half: only the rows of what the host lacks.
 */
export async function hostManifest<Row>(
  kind: OwnedKind<Row>, manifest: KindManifest<Row>, p: HostPrivacy,
  resolve: (name: string) => Promise<ParentKind | undefined> = defaultResolve,
): Promise<KindManifest<Row>> {
  const owners = kind.owners
  // Never the whole kind to a host whose tasks were not worked out.
  if (kind.livesHereOnly && (!p.here || !owners || isTaskFree(owners))) throw new Error(`the tasks that live on this host are not known for ${kind.kind}`)
  if (!kind.keptOnly && !kind.livesHereOnly && (nothingLeftOut(p) || !owners || isTaskFree(owners))) {
    if (!p.derived.has(kind.kind)) p.derived.set(kind.kind, new Set())
    return manifest
  }
  const leftOff = (key: string, row: Row): boolean => (kind.keptOnly ? !p.tasks.has(key) : kind.livesHereOnly ? !rowHere(owners as Exclude<RowOwners<Row>, TaskFree>, row, p.here!) : rowKept(owners as Exclude<RowOwners<Row>, TaskFree>, row, p))
  const hit = derivedManifests.get(manifest)?.get(p.sig)
  if (hit && !kind.derivedFrom) {
    p.derived.set(kind.kind, hit.left)
    return hit.out as KindManifest<Row>
  }
  if (kind.derivedFrom) await derivedKeys(kind.derivedFrom, p, resolve)
  const entries: ManifestEntry[] = []
  const byKey = new Map<string, Row>()
  const left = new Set<string>()
  for (const e of manifest.entries) {
    const row = manifest.byKey.get(e.k)
    if (row !== undefined && leftOff(e.k, row)) { left.add(e.k); continue }
    entries.push(e)
    if (row !== undefined) byKey.set(e.k, row)
  }
  p.derived.set(kind.kind, left)
  // A `livesHereOnly` kind's unread keys are task ids (kinds/threads.ts): only this host's own.
  const keep = manifest.keep?.filter((k) => !p.tasks.has(k) && !p.sessions.has(k) && !left.has(k) && (!kind.livesHereOnly || p.here!.has(k)))
  let out: KindManifest<Row>
  if (left.size === 0 && (keep?.length ?? 0) === (manifest.keep?.length ?? 0)) out = manifest
  else {
    const hash = manifestHashOf(entries)
    // Named to the follower, so their removal never waits on the half rule (kind.ts leftOut).
    const stillKept = new Set(keep)
    const leftOut = [...left, ...(manifest.keep ?? []).filter((k) => !stillKept.has(k))].sort()
    out = {
      entries, byKey, hash: keep && keep.length > 0 ? keptManifestHash(hash, keep) : hash,
      ...(keep && keep.length > 0 ? { keep } : {}),
      ...(manifest.window ? { window: manifest.window } : {}),
      // Not for a `livesHereOnly` kind: it would name every other host's rows here. Its `window` says why a row goes.
      ...(leftOut.length > 0 && leftOut.length <= LEFT_OUT_MAX && !kind.livesHereOnly ? { leftOut } : {}),
    }
  }
  if (!kind.derivedFrom) {
    let bySig = derivedManifests.get(manifest)
    if (!bySig) derivedManifests.set(manifest, bySig = new Map())
    bySig.set(p.sig, { out: out as KindManifest<unknown>, left })
  }
  return out
}

/**
 * Whether a host's search copy leaves out the doc `key` (search/replica-refs.ts keys): a kept
 * task's or session's doc, and a file doc under a kept task's own folder (its MEMORY.md,
 * `artifacts/nodes/<id>/`).
 */
export function searchKeyKeptFromHosts(key: string, p: HostPrivacy): boolean {
  if (nothingLeftOut(p)) return false
  const at = key.indexOf(':')
  if (at <= 0) return false
  const kind = key.slice(0, at)
  const ref = key.slice(at + 1)
  if (kind === 'task') return p.tasks.has(ref)
  if (kind === 'session') return p.sessions.has(ref)
  if (p.tasks.has(ref) || p.sessions.has(ref)) return true
  return ref.split('/').some((seg) => p.tasks.has(seg))
}

/**
 * The vault folders a host's notes copy leaves out (host-replica.ts): each kept task's own
 * artifacts folder (`nodes/<id>`: its MEMORY.md, its notes, guidance and reflections), relative
 * to the vault `root`, where the vault holds it (the one tree, whose vault is the artifacts
 * folder). In the by-project layout a task's folder is its project's, shared with the project's
 * other tasks: nothing is left out there. The privacy is read only when the vault holds the
 * task folders at all.
 */
export async function keptVaultFolders(root: string, privacy: () => Promise<HostPrivacy>): Promise<string[]> {
  const { artifactsByProject, artifactsDir, nodeArtifactsDir, TASK_ID_RE } = await import('../artifacts/paths.js')
  if (artifactsByProject()) return []
  const path = await import('node:path')
  const under = (abs: string): string | null => {
    const rel = path.relative(root, abs)
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null
  }
  if (under(path.join(artifactsDir(), 'nodes')) === null) return []
  const p = await privacy()
  const out: string[] = []
  for (const id of p.tasks) {
    const rel = TASK_ID_RE.test(id) ? under(nodeArtifactsDir(id)) : null
    if (rel) out.push(rel)
  }
  return out.sort()
}
