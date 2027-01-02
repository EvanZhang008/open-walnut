/**
 * Deleting a task's pod with its disk (docs/reference/kubernetes-pods.md, "When it goes"), and the
 * only place that does: `config.pods.delete_after_days` (2) after its task is done, and only when
 * nothing on it would be lost. That is, all of:
 *   - no repository on it holds uncommitted or untracked work, a stash or an unfinished operation;
 *   - every commit of its branches is elsewhere: on a real remote after a fresh fetch, or on the
 *     branch its repository's configured source names, as itself or as the very same change under
 *     another hash (a land re-hashes commits, and may put one beside lines changed meanwhile);
 *   - every conversation on it and every file its tasks delivered are here, checked (saved.ts);
 *   - nothing runs in it but what the task left behind at rest (manager.ts), no message waits for it, and no open task has a session on it.
 * Whatever is not known counts as not so: the pod stays, `task.pod.kept_reason` says why, and it is
 * looked at again every 6 hours. A reopened task calls it all off.
 *
 * Leader only, never a test server or one whose home was handed over: a copy of the task list must
 * not delete the real pods. The times are on the task's own row, so a restart picks them up.
 */
import { IS_EPHEMERAL } from '../../constants.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { log } from '../../logging/index.js'
import { bus, EventNames, type BusEvent } from '../event-bus.js'
import { runPeriodic, type PeriodicHandle } from '../periodic-task.js'
import { isFollower } from '../server-role.js'
import type { Config, Task } from '../types.js'
import { clause } from '../../utils/format.js'
import { isTestPod } from './test-pod-name.js'
import { isTestRunTask } from '../test-run.js'
import { DEFAULT_DELETE_AFTER_DAYS, podBackend, podBackends } from './config.js'
import { ControllerAwayError, podsClient, type PodsClient } from './client.js'
import { patience, patienceSignal } from './patience.js'
import { linkIsDown, withLinkWait } from '../transfer/link-wait.js'
import { forgetPolled } from './status.js'
import { CHANGES_SCRIPT, COMMITS_MAX, REMOTE_SCRIPT, REPOS_MAX, SCAN_SCRIPT, SOURCE_SCRIPT, TWIN_DAYS } from './closing-scripts.js'
import { savePod, type SaveResult, type ScriptRunner } from './saved.js'
import type { PodView } from '../../pods/protocol.js'
import type { PodBackendConfig, TaskPod } from './types.js'

export const CHECK_EVERY_MS = 6 * 60 * 60_000
const SWEEP_MS = 15 * 60_000
const SWEEP_BUDGET_MS = 30 * 60_000
const FIRST_SWEEP_MS = 4 * 60_000
const WAKE_MS = 8 * 60_000
/**
 * A pod woken for the look runs what Walnut and its plugins do on a fresh link (an update of its Walnut
 * server, of the model proxy): it is given this long to fall quiet before anything on it is checked.
 */
const SETTLE_LOOK_MS = 15_000
const SETTLE_LOOKS = 20
/** The cluster or the pod could not be reached, or it is busy right now: looked at again after this. */
const AWAY_AGAIN_MS = 10 * 60_000
/** Away this long, with this machine awake and online: the user is told it is still there. */
const AWAY_TOLD_MS = 6 * 60 * 60_000
/** One file of it onto this machine, over its own link (at most 2 GB); a dropped link is waited for DROP_MS inside it. */
const RELAY_MS = 60 * 60_000
const DROP_MS = 2 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** What landed is looked for by the files it touches in no more of them than this: the time it takes grows with each. */
const PATHS_MAX = 100
const SUBSCRIBER = 'pod-closing'
const DELETED = 'Its pod and disk were deleted after its task was done. Its conversations and files are kept in Walnut.'

// ── What the scan said ──

/** One file's change in a commit: its id with the lines around it, and that of the lines it added and removed alone. '' when git gives none. */
interface Part { exact: string; own: string }
export interface RepoScan {
  path: string
  /** What keeps it, each said of the repository ("has a stash"). */
  problems: string[]
  tips: string[]
  /** Newest first, at most COMMITS_MAX: a commit and its parents. */
  commits: Array<{ sha: string; parents: string[] }>
  more: boolean
  parts: Map<string, Part[]>
  /** The files each changed; with `parts`, read only of the commits nobody holds (findElsewhere). */
  files: Map<string, string[]>
  /** When each was written, to the second, and its title: a land keeps both. */
  written: Map<string, string>
  ended: boolean
}
export interface PodScan { home: string; repos: RepoScan[]; bad: string[]; done: boolean }

const idOf = (s?: string) => (s && /^[0-9a-f]{40,64}$/.test(s) ? s : '')
const addTo = <T>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }
type Changes = Pick<RepoScan, 'parts' | 'files' | 'written'>
/** What a pod and a source say alike of a commit. */
function takeChange(into: Changes, kind: string, sha: string, rest: string[]): boolean {
  if (kind === 'part') addTo(into.parts, sha, { exact: idOf(rest[0]), own: idOf(rest[1]) })
  else if (kind === 'file') addTo(into.files, sha, rest.join('\t'))
  else if (kind === 'written') into.written.set(sha, rest.join('\t'))
  else return false
  return true
}

export function parseScan(out: string): PodScan {
  const scan: PodScan = { home: '', repos: [], bad: [], done: false }
  let cur: RepoScan | null = null
  for (const line of out.split('\n')) {
    if (!line) continue
    if (scan.done) { scan.bad.push('its answer went on past its end'); break }
    const [kind, a = '', ...rest] = line.split('\t')
    const b = rest.join('\t')
    if (kind === 'home') scan.home = a
    else if (kind === 'done') scan.done = true
    else if (kind === 'repo') { cur = { path: a, problems: [], tips: [], commits: [], more: false, parts: new Map(), written: new Map(), files: new Map(), ended: false }; scan.repos.push(cur) }
    else if (kind === 'bare') scan.bad.push(`${a} is a bare repository`)
    else if (!cur || cur.ended) scan.bad.push(kind === 'bad' ? a : 'an answer that could not be read')
    else if (kind === 'end') cur.ended = true
    else if (kind === 'bad') cur.problems.push(`could not be checked: ${a}`)
    else if (kind === 'dirty') cur.problems.push(`has ${a} uncommitted or untracked ${a === '1' ? 'file' : 'files'}`)
    else if (kind === 'hidden') cur.problems.push(`has ${a} ${a === '1' ? 'file' : 'files'} git was told to overlook`)
    else if (kind === 'stash') cur.problems.push('has a stash')
    else if (kind === 'op') cur.problems.push(`has an unfinished git operation (${a})`)
    else if (kind === 'tip') cur.tips.push(a)
    else if (kind === 'commit') cur.commits.push({ sha: a, parents: b.split(' ').filter(Boolean) })
    else if (kind === 'more') cur.more = true
    else if (takeChange(cur, kind, a, rest)) continue
    else if (kind !== 'remote') cur.problems.push('gave an answer that could not be read')
  }
  return scan
}

/** What is elsewhere: commits as themselves, and what landed: every file's exact change, and each commit by when it was written and its title, with its own lines file by file. */
export interface Elsewhere { held: Set<string>; exact: Set<string>; landed: Map<string, Map<string, Set<string>>>; notes?: string[] }

/**
 * Its change landed under another hash, file by file: each file's change is there exactly, or, when the commit
 * itself is (written in the same second, with the same title), with the same lines added and removed in the same
 * order, and only what stands around them different. One line more, less or other is another change.
 */
function landedAgain(repo: RepoScan, sha: string, e: Elsewhere): boolean {
  const parts = repo.parts.get(sha)
  if (!parts?.length || parts.length < (repo.files.get(sha)?.length ?? Infinity)) return false
  const same = (p: Part) => e.exact.has(p.exact)
  if (parts.every(same)) return true
  return [...landedAs(repo, sha, e)?.values() ?? []].some((own) => parts.every((p) => same(p) || own.has(p.own))) && !alike(repo, sha)
}
const landedAs = (repo: RepoScan, sha: string, e: Elsewhere) => { const w = repo.written.get(sha); return w ? e.landed.get(w) : undefined }

/** The others here written in the same second with the same title. */
const writtenWith = (repo: RepoScan, sha: string) => { const w = repo.written.get(sha); return [...repo.written].filter(([s, x]) => s !== sha && x === w).map(([s]) => s) }
/** One of them with the same lines too, or whose lines were not read: a change in two places, or over two texts, of which one may have landed. */
function alike(repo: RepoScan, sha: string): boolean {
  const own = (s: string) => repo.parts.get(s)?.map((p) => p.own).join()
  return writtenWith(repo, sha).some((s) => (own(s) ?? own(sha)) === own(sha))
}

/**
 * The commits of a repository that are nowhere else as far as is known, walking from its branches:
 * a held commit holds everything below it, a landed twin only itself. `unknown`: the list ended
 * before the walk did.
 */
export function onlyHere(repo: RepoScan, e: Elsewhere): { shas: string[]; unknown: boolean } {
  const byId = new Map(repo.commits.map((c) => [c.sha, c]))
  const seen = new Set<string>()
  const todo = [...repo.tips]
  const shas: string[] = []
  let unknown = false
  while (todo.length) {
    const sha = todo.pop()!
    if (seen.has(sha) || e.held.has(sha)) continue
    seen.add(sha)
    const c = byId.get(sha)
    if (!c) { unknown = true; continue }
    if (!landedAgain(repo, sha, e)) shas.push(sha)
    todo.push(...c.parents)
  }
  return { shas, unknown }
}

export function closeVerdict(scan: PodScan, elsewhere: Elsewhere, saved: SaveResult | null): { ok: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (!scan.done || !scan.home) reasons.push('the look at its disk did not finish')
  reasons.push(...scan.bad)
  for (const r of scan.repos) {
    const name = r.path.startsWith(`${scan.home}/`) ? `~/${r.path.slice(scan.home.length + 1)}` : r.path
    if (!r.ended) reasons.push(`${name} was not read whole`)
    for (const p of r.problems) reasons.push(`${name} ${p}`)
    const { shas, unknown } = onlyHere(r, elsewhere)
    if (shas.length) {
      const as = (sha: string) => landedAs(r, sha, elsewhere)?.keys().next().value
      const list = shas.slice(0, 3).map((s) => { const l = as(s); return s.slice(0, 10) + (!l ? '' : alike(r, s) ? ` is like another one here, and ${l.slice(0, 10)} may be either` : ` landed as ${l.slice(0, 10)} with other lines`) }).join(', ')
      reasons.push(`${name} has ${shas.length} ${shas.length === 1 ? 'commit' : 'commits'} found nowhere else (${list}${shas.every(as) ? '' : '; commits joined into one or split as they landed are not recognized'})`)
    } else if (unknown) reasons.push(`not every commit of ${name} could be compared`)
  }
  if (reasons.length && elsewhere.notes?.length) reasons.push(...elsewhere.notes)
  if (!saved) { if (!reasons.length) reasons.push('its conversations and files were not kept here') } else if (!saved.ok) reasons.push(saved.why)
  return { ok: reasons.length === 0, reasons }
}

// ── The world ──

export interface ClosingDeps {
  now(): number
  config(): Promise<Config>
  task(id: string): Promise<Task | null>
  tasks(): Promise<Task[]>
  edit(id: string, edit: (pod: TaskPod, task: Readonly<Task>) => TaskPod | undefined): Promise<TaskPod | null>
  client(b: PodBackendConfig): PodsClient
  ensureAwake(name: string, why: string, deadlineMs: number): Promise<boolean>
  sleep(name: string): Promise<void>
  removeHost(name: string): Promise<void>
  busy(name: string): Promise<string | null>
  /** What runs in it all the same: left behind by its task, it holds nothing (manager.ts). null: it did not say. */
  left(name: string): Promise<string[] | null>
  pause(ms: number): Promise<void>
  /** Every session a record places on the pod. */
  sessionsOn(name: string): Promise<Array<{ id: string; taskId?: string; ran: boolean }>>
  run: ScriptRunner
  relay(host: string, from: string, to: string): Promise<{ sha256: string }>
  /** What these conversations changed, for the Changes page once its checkout is gone (saved-changes.ts). */
  saveChanges(name: string, sessions: string[]): Promise<void>
  notify(n: { title: string; body: string; taskId: string; dedupKey: string }): Promise<void>
}

const real: ClosingDeps = {
  now: () => Date.now(),
  config: async () => (await import('./kept-backends.js')).podsConfig(),
  // null: the store has no such task. A store or a task that could not be read throws, which keeps the pod.
  task: async (id) => {
    const { getTask, taskStoreSnapshot } = await import('../task-manager.js')
    return (await taskStoreSnapshot()).some((t) => t.id === id) ? getTask(id) : null
  },
  tasks: async () => (await (await import('../task-manager.js')).listTasks()).filter((t) => t.pod),
  edit: async (id, edit) => {
    const { updateTaskRaw } = await import('../task-manager.js')
    const box: { pod: TaskPod | null } = { pod: null }
    await updateTaskRaw(id, (cur) => {
      if (!cur.pod) return null
      const next = edit(cur.pod, cur)
      if (!next) return null
      box.pod = next
      return { pod: next }
    }, { emitEvent: true, push: false, source: 'pod-closing' })
    return box.pod
  },
  client: podsClient,
  ensureAwake: async (...a) => (await import('./manager.js')).ensureAwake(...a),
  sleep: async (name) => (await import('./manager.js')).sleepPodQuiet(name),
  removeHost: async (name) => (await import('./manager.js')).removePodHost(name),
  busy: async (name) => (await import('./manager.js')).busyReason(name, false),
  left: async (name) => await (await import('./host.js')).whatRunsIn(name),
  pause: (ms) => new Promise((r) => setTimeout(r, ms)),
  sessionsOn: async (name) => {
    const { listSessionsWhere } = await import('../session-tracker.js')
    return (await listSessionsWhere((s) => s.host === name)).map((s) => ({
      id: s.claudeSessionId, ...(s.taskId ? { taskId: s.taskId } : {}),
      ran: !['awaiting_spawn', 'spawn_outcome_unknown'].includes(s.status_reason ?? ''),
    }))
  },
  saveChanges: async (name, sessions) => (await import('./saved-changes.js')).saveChanges(name, sessions),
  run: async (host, script, args, timeoutMs) => {
    const { runScriptOnHost } = await import('../hosts/host-script.js')
    const r = await runScriptOnHost(host, { script, args, timeoutMs, maxOutputBytes: 8 * 1024 * 1024 })
    if (r.code !== 0 || r.timedOut || r.truncated) throw new Error(r.timedOut ? 'it took too long' : r.truncated ? 'its answer was too long' : `it failed (exit ${r.code}): ${r.stderr.trim().slice(-200)}`)
    return r.stdout
  },
  relay: async (host, from, to) => {
    const { relayFile } = await import('../transfer/daemon-transfer-client.js')
    const t = patienceSignal(patience(RELAY_MS), 'it took too long')
    return withLinkWait(DROP_MS, () => relayFile(host, from, '__local__', to, { signal: t.signal })).finally(() => t.clear())
  },
  notify: async (n) => {
    const { addNotification } = await import('../notifications/store.js')
    await addNotification({ kind: 'cron', severity: 'info', ...n })
  },
}
let deps: ClosingDeps = real
export function setClosingDepsForTest(d: Partial<ClosingDeps> | null): void { deps = d ? { ...real, ...d } : real }

const iso = (ms: number) => new Date(ms).toISOString()
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 240)

/** May this server delete pods at all: the leader itself, on its own home. */
function mayClose(): boolean { return !IS_EPHEMERAL && !isFollower() && !homeWritesStopped() }

// ── Its task is done, or open again ──

function afterDays(config: Pick<Config, 'pods'>): number {
  const d = config.pods?.delete_after_days
  return typeof d === 'number' && Number.isFinite(d) && d >= 0 ? d : DEFAULT_DELETE_AFTER_DAYS
}

export async function onPodTaskCompleted(taskId: string): Promise<void> {
  if (!mayClose()) return
  const config = await deps.config()
  await deps.edit(taskId, (pod, task) => {
    const days = isTestRunTask(task) ? 0 : afterDays(config)
    if (task.phase !== 'COMPLETE' || pod.state === 'closed' || pod.delete_at) return undefined
    const done = Date.parse(task.completed_at ?? '')
    return { ...pod, delete_at: iso((Number.isFinite(done) ? done : deps.now()) + days * DAY_MS) }
  })
}

export async function onPodTaskReopened(taskId: string): Promise<void> {
  if (!mayClose()) return
  await deps.edit(taskId, (pod, task) => {
    if (task.phase === 'COMPLETE' || !(pod.delete_at || pod.kept_reason || pod.next_check || pod.away_since)) return undefined
    const { delete_at: _d, kept_reason: _k, next_check: _n, away_since: _a, ...rest } = pod
    return rest
  })
}

/** Completions and reopens this server did not see. */
export async function catchUpPodClosing(): Promise<void> {
  if (!mayClose()) return
  for (const t of await deps.tasks()) {
    if (!t.pod || t.pod.state === 'closed') continue
    if (t.phase === 'COMPLETE' && !t.pod.delete_at) await onPodTaskCompleted(t.id)
    else if (t.phase !== 'COMPLETE' && t.pod.delete_at) await onPodTaskReopened(t.id)
  }
}

// ── The look, and the delete ──

const words = (t: Task | null) => [t?.note, t?.summary, t?.description].filter((x): x is string => typeof x === 'string').join('\n')

/** Ask the configured sources, then the repositories' own remotes, for what only the pod seems to have. */
async function findElsewhere(pod: string, scan: PodScan, config: Config): Promise<Elsewhere> {
  const e: Elsewhere = { held: new Set(), exact: new Set(), landed: new Map(), notes: [] }
  const all = [...new Set(scan.repos.flatMap((r) => [...r.tips, ...r.commits.map((c) => c.sha)]))]
  if (!all.length) return e
  const answer = async (host: string, script: string, args: string[], ms: number) => {
    const lines = (await deps.run(host, script, args, ms)).split('\n').filter(Boolean)
    if (lines.at(-1) !== 'done') throw new Error(lines.find((l) => l.startsWith('bad\t'))?.slice(4) ?? 'its answer did not finish')
    return lines.map((l) => l.split('\t'))
  }
  type Source = { host: string; path: string; ref: string }
  const ask = async (src: Source, times: string[] = [], paths: string[] = []) => {
    const there: Changes = { parts: new Map(), files: new Map(), written: new Map() }
    for (const [kind, sha, ...rest] of await answer(src.host, SOURCE_SCRIPT, [src.path, src.ref, String(TWIN_DAYS), String(all.length), ...all, String(times.length), ...times, ...paths], 5 * 60_000)) {
      if (kind === 'held') e.held.add(sha)
      else takeChange(there, kind, sha, rest)
    }
    for (const p of [...there.parts.values()].flat()) if (p.exact) e.exact.add(p.exact)
    for (const [sha, w] of there.written) {
      const landed = e.landed.get(w) ?? new Map<string, Set<string>>()
      // By its time it is read whole, by its files only in those.
      if (!landed.has(sha)) landed.set(sha, new Set((there.parts.get(sha) ?? []).map((p) => p.own).filter(Boolean)))
      e.landed.set(w, landed)
    }
  }
  const sources: Source[] = []
  for (const { source: src } of config.pods?.repos ?? []) {
    if (!src?.host || !src.path || !src.ref) continue
    try { await ask(src as Source); sources.push(src as Source) } catch (err) { e.notes!.push(`${src.ref} on ${src.host} could not be read (${errText(err)})`) }
  }
  // What no source holds may have landed there under another hash. A land keeps the second a commit was written in, so that is asked first.
  const missing = () => scan.repos.flatMap((r) => onlyHere(r, e).shas.map((sha) => ({ r, sha })))
  const everywhere = async (...what: [string[], string[]?]) => {
    for (const src of sources) try { await ask(src, ...what) } catch (err) { e.notes!.push(`${src.ref} on ${src.host} could not be read (${errText(err)})`) }
  }
  const times = new Set<string>()
  for (const r of sources.length ? scan.repos : []) {
    const { shas } = onlyHere(r, e)
    if (!shas.length) continue
    try {
      for (const [kind, sha, ...rest] of await answer(pod, CHANGES_SCRIPT, [r.path, ...new Set([...shas, ...shas.flatMap((s) => writtenWith(r, s))])], 9 * 60_000)) takeChange(r, kind, sha, rest)
    } catch (err) { e.notes!.push(`its changes could not be read (${errText(err)})`); r.parts.clear() }
    for (const s of shas) { const t = r.written.get(s)?.split('\t')[0]; if (t && /^[0-9]+$/.test(t)) times.add(t) }
  }
  if (times.size) await everywhere([...times])
  // Else in commits written by others, or anew: every file's change exactly. A name git puts in quotes is asked about by none.
  const paths = new Set(missing().flatMap(({ r, sha }) => r.files.get(sha) ?? []).filter((p) => !p.startsWith('"')))
  if (paths.size > PATHS_MAX) e.notes!.push(`they touch ${paths.size} files, more than are looked for among other commits`)
  else if (paths.size) await everywhere([], [...paths])
  for (const r of scan.repos) {
    const { shas, unknown } = onlyHere(r, e)
    if (!shas.length && !unknown) continue
    const ask = [...new Set([...r.tips, ...r.commits.map((c) => c.sha)])]
    try {
      const lines = (await deps.run(pod, REMOTE_SCRIPT, [r.path, ...ask], 9 * 60_000)).split('\n').filter(Boolean)
      if (lines.at(-1) !== 'done') throw new Error('its answer did not finish')
      if (!lines.some((l) => l.startsWith('fetched\t'))) continue
      const left = new Set(lines.filter((l) => l.startsWith('left\t')).map((l) => l.slice(5)))
      for (const s of ask) if (!left.has(s)) e.held.add(s)
    } catch (err) { e.notes!.push(`its remotes could not be asked (${errText(err)})`) }
  }
  return e
}

export type CloseOutcome = 'closed' | 'kept' | 'skipped'
const closing = new Map<string, Promise<CloseOutcome>>()

/**
 * The pod of a test run's task (core/test-run.ts): Walnut deletes such a task and its conversation by
 * itself, so nothing on the pod is anybody's to keep. It goes with no look at its disk, which would wake
 * each of a hundred, and before its task does: with the task gone nothing would ever delete it. False: it
 * is in use, on its way, or its cluster did not delete it.
 */
export async function closeTestRunPod(taskId: string): Promise<boolean> {
  const running = closing.get(taskId)
  if (running) return await running === 'closed'
  const job = closeTestRunNow(taskId).then((gone): CloseOutcome => (gone ? 'closed' : 'skipped')).finally(() => { closing.delete(taskId) })
  closing.set(taskId, job)
  return await job === 'closed'
}

async function closeTestRunNow(taskId: string): Promise<boolean> {
  if (!mayClose()) return false
  const task = await deps.task(taskId)
  const pod = task?.pod
  if (!task || !pod || pod.state === 'closed') return true
  if (!isTestRunTask(task)) throw new Error(`${taskId} is no test run's`)
  if (pod.wants) return false
  for (const s of await deps.sessionsOn(pod.name)) {
    const other = s.taskId && s.taskId !== taskId ? await deps.task(s.taskId) : null
    if (other && !isTestRunTask(other)) return false
  }
  const b = podBackend(await deps.config(), pod.backend)
  // One that never opened, or whose cluster is no longer set up here: there is nothing to ask for.
  let there = false
  try { there = !!b && (await deps.client(b).status()).pods.some((p) => p.name === pod.name) } catch { return false }
  if (pod.state === 'awake' && await deps.busy(pod.name)) return false
  if (!await deps.edit(taskId, (p) => (p.wants || p.state === 'closed' ? undefined : { ...p, state: 'closing', at: iso(deps.now()) }))) return false
  try { if (b && there) { await deps.client(b).close(pod.name); forgetPolled(b.id) } } catch (err) {
    await deps.edit(taskId, (p) => ({ ...p, state: pod.state, at: iso(deps.now()) }))
    log.session.warn('pods: a test run\'s pod was not deleted; tried again', { taskId, pod: pod.name, error: errText(err) })
    return false
  }
  await deps.removeHost(pod.name).catch((err: unknown) => log.session.warn('pods: the host of a closed pod could not be removed', { taskId, pod: pod.name, error: errText(err) }))
  await deps.edit(taskId, (p) => {
    const { delete_at: _d, kept_reason: _k, next_check: _n, away_since: _a, ...rest } = p
    return { ...rest, state: 'closed', at: iso(deps.now()), message: 'Deleted with its disk: its task was a test run\'s.' }
  })
  log.session.info('pods: a test run\'s pod and its disk are deleted', { taskId, pod: pod.name })
  return true
}

/** A look at that task's pod runs now: its state is that look's to write. */
export function beingClosed(taskId: string): boolean { return closing.has(taskId) }

/** Look at one pod whose time has come; delete it when nothing would be lost. */
export function closePodIfSafe(taskId: string): Promise<CloseOutcome> {
  const running = closing.get(taskId)
  if (running) return running
  const job = closeNow(taskId).finally(() => { closing.delete(taskId) })
  closing.set(taskId, job)
  return job
}

function due(task: Task | null, now: number): task is Task & { pod: TaskPod } {
  const at = Date.parse(task?.pod?.delete_at ?? '')
  const next = Date.parse(task?.pod?.next_check ?? '')
  return !!task?.pod && task.phase === 'COMPLETE' && task.pod.state !== 'closed' && task.pod.wants !== 'open' && Number.isFinite(at) && (at <= now || isTestRunTask(task)) && !(next > now)
}

async function closeNow(taskId: string): Promise<CloseOutcome> {
  if (!mayClose()) return 'skipped'
  const config = await deps.config()
  const task = await deps.task(taskId)
  // Also with pods turned off: one that is there costs money until it goes.
  if (!podBackends(config).length || !due(task, deps.now())) return 'skipped'
  if (isTestRunTask(task)) return await closeTestRunNow(taskId) ? 'closed' : 'skipped'
  const name = task.pod.name

  const keep = async (why: string, err?: unknown, busy = false): Promise<CloseOutcome> => {
    const reason = why.slice(0, 600)
    const away = busy || err instanceof ControllerAwayError || linkIsDown(err)
    const since = away ? (await deps.task(taskId))?.pod?.away_since ?? iso(deps.now()) : undefined
    // A connection that went, or a program that runs right now, says nothing of what is on the pod: no word to the user, and it is looked at again soon.
    // One that stays away is told like any other reason: its disk goes on costing money.
    if (since && !patience(AWAY_TOLD_MS, Date.parse(since)).over()) {
      await deps.edit(taskId, (pod, t) => (t.phase === 'COMPLETE' && pod.state !== 'closed' ? { ...pod, away_since: since, next_check: iso(deps.now() + AWAY_AGAIN_MS) } : undefined))
      log.session.info('pods: a done task\'s pod could not be looked at now; it is looked at again soon', { taskId, pod: name, why: reason })
      return 'kept'
    }
    const was = (await deps.task(taskId))?.pod
    const kept = await deps.edit(taskId, (pod, t) => (t.phase === 'COMPLETE' && pod.state !== 'closed' ? { ...pod, kept_reason: reason, away_since: since, next_check: iso(deps.now() + CHECK_EVERY_MS) } : undefined))
    log.session.info('pods: a done task\'s pod is kept', { taskId, pod: name, why: reason })
    if (kept && !was?.kept_reason) {
      await deps.notify({
        taskId, title: `Pod kept: ${task.title}`, dedupKey: `pod-kept:${taskId}:${kept.opened_at ?? name}`,
        body: `This task is done, but its pod and disk were not deleted: ${clause(reason)}. Walnut looks again every 6 hours. Its disk costs money while it is kept.`,
      }).catch((err: unknown) => log.session.warn('pods: the notice of a kept pod was not sent', { taskId, error: errText(err) }))
    }
    return 'kept'
  }
  const gone = async (message: string): Promise<CloseOutcome> => {
    // Asked to open again meanwhile (an automated message to a done task): that open owns it now.
    if ((await deps.task(taskId))?.pod?.wants === 'open') return 'skipped'
    await deps.removeHost(name).catch((err: unknown) => log.session.warn('pods: the host of a closed pod could not be removed', { taskId, pod: name, error: errText(err) }))
    await deps.edit(taskId, (pod) => {
      const { delete_at: _d, kept_reason: _k, next_check: _n, away_since: _a, wants: _w, ...rest } = pod
      return { ...rest, state: 'closed', at: iso(deps.now()), message }
    })
    return 'closed'
  }

  const b = podBackend(config, task.pod.backend)
  if (!b) return keep(`its cluster (${task.pod.backend}) is no longer set up`)
  const client = deps.client(b)
  let state: string | undefined
  try { state = (await client.status()).pods.find((p) => p.name === name)?.state } catch (err) { return keep(`the cluster did not answer (${errText(err)})`, err) }
  if (!state) return gone(task.pod.state === 'closing' ? DELETED : 'Its pod is gone from the cluster, and its disk with it.')

  /** Who still needs it, asked first and once more right before the delete. */
  const needed = async (): Promise<string | null> => {
    for (const s of await deps.sessionsOn(name)) {
      if (!s.taskId || s.taskId === taskId) continue
      // Deleted on this leader: nobody goes on with it, and its conversation is kept with the rest.
      const other = await deps.task(s.taskId)
      if (other && other.phase !== 'COMPLETE') return `"${other.title}", which is not done, has its session on it`
    }
    return null
  }
  let why = await needed()
  if (why) return keep(why)

  const slept = state !== 'awake'
  try {
    if (!await deps.ensureAwake(name, 'its task is done: Walnut checks what is on it before deleting it', WAKE_MS)) {
      // Not left asked for: nobody waits for this wake, and the next look asks again.
      if (slept) await deps.edit(taskId, (pod) => { if (pod.wants !== 'wake') return undefined; const { wants: _w, message: _m, ...rest } = pod; return { ...rest, state: 'asleep', at: iso(deps.now()) } })
      return await keep('it could not be woken to be checked')
    }
    why = await deps.busy(name)
    for (let looks = SETTLE_LOOKS; why && slept && looks > 0; looks--) { await deps.pause(SETTLE_LOOK_MS); why = await deps.busy(name) }
    if (why) return await keep(why, undefined, true)
    const look = async (): Promise<{ ok: boolean; reasons: string[]; saved: SaveResult | null }> => {
      const scan = parseScan(await deps.run(name, SCAN_SCRIPT, [String(COMMITS_MAX), String(REPOS_MAX)], 9 * 60_000))
      const elsewhere = await findElsewhere(name, scan, config)
      const sessions = await deps.sessionsOn(name)
      const tasks = await Promise.all([...new Set([taskId, ...sessions.flatMap((s) => (s.taskId ? [s.taskId] : []))])].map((id) => deps.task(id)))
      // Kept here even when its repositories hold it back: the conversations are safe from then on.
      const kept = scan.home ? await savePod(name, taskId, scan.home, { sessions: sessions.filter((s) => s.ran).map((s) => s.id), words: tasks.map(words).join('\n') }, { run: deps.run, relay: deps.relay }) : null
      return { ...closeVerdict(scan, elsewhere, kept), saved: kept }
    }
    let verdict: Awaited<ReturnType<typeof look>>
    try {
      verdict = await look()
      if (verdict.ok) {
        await deps.saveChanges(name, (await deps.sessionsOn(name)).filter((s) => s.ran).map((s) => s.id))
        const left = await deps.left(name)
        if (left?.length) log.session.info('pods: a done task left programs running in its pod', { taskId, pod: name, left: left.slice(0, 5) })
        // Anything may have been written or committed while the copies were made: everything once more, now that it takes seconds.
        verdict = await look()
      }
    } catch (err) { return await keep(`it could not be checked (${errText(err)})`, err) }
    if (!verdict.ok) return await keep(verdict.reasons.slice(0, 4).join('; '))
    const { saved } = verdict

    why = await deps.busy(name)
    if (why) return await keep(why, undefined, true)
    why = await needed()
    if (why) return await keep(why)
    // The look took minutes: another machine may lead by now.
    if (!mayClose()) return 'skipped'
    // One locked write decides against a reopen that came meanwhile.
    const mine = await deps.edit(taskId, (pod, t) => (t.phase === 'COMPLETE' && pod.name === name && !pod.wants && due(t as Task, deps.now())
      ? { ...pod, state: 'closing', at: iso(deps.now()), ...(saved?.ok ? { saved: { at: iso(deps.now()), sessions: saved.sessions, files: saved.files, bytes: saved.bytes } } : {}) } : undefined))
    if (!mine) return 'skipped'
    // From here a message for its session is held, not delivered (manager.ts wakeForHost). One that came just before keeps the pod.
    why = await deps.busy(name)
    if (why) {
      await deps.edit(taskId, (pod) => ({ ...pod, state: 'awake', at: iso(deps.now()) }))
      return await keep(why, undefined, true)
    }
    try { await client.close(name); forgetPolled(b.id) } catch (err) {
      await deps.edit(taskId, (pod) => ({ ...pod, state: 'awake', at: iso(deps.now()) }))
      return await keep(`the cluster did not delete it (${errText(err)})`, err)
    }
    log.session.info('pods: closed, its disk deleted', { taskId, pod: name, saved })
    return await gone(DELETED)
  } finally {
    const now = (await deps.task(taskId))?.pod
    if (slept && now && now.name === name && now.state === 'awake') {
      await deps.busy(name).then((w) => (w ? undefined : deps.sleep(name))).catch((err: unknown) => log.session.info('pods: a checked pod was not put back to sleep; the idle sweep does it', { pod: name, error: errText(err) }))
    }
  }
}

/**
 * Drop a pod no session ever ran in: one that failed to open, or never joined. Anything that could
 * hold work throws. At once, with no look at its disk: nothing was ever put on it.
 */
export async function dropUnusedPod(b: PodBackendConfig, name: string): Promise<void> {
  if (!mayClose()) throw new Error('This server closes no pods')
  const task = (await deps.tasks()).find((t) => t.pod?.name === name && t.pod.state !== 'closed')
  const pod = task?.pod
  if (!pod || pod.backend !== b.id) throw new Error(`${name} is no task's pod there`)
  if (pod.ready_at) throw new Error(`${name} was ready before: it may hold work`)
  if (pod.wants !== 'open' && pod.state !== 'failed') throw new Error(`${name} is neither opening nor failed`)
  // One opened again holds only copies of what is kept here until it is ready; its sessions ran in the pod before it.
  if (!pod.again && (await deps.sessionsOn(name)).length) throw new Error(`${name} had a session: it may hold work`)
  await deps.client(b).close(name)
  forgetPolled(b.id)
  log.session.info('pods: a pod nothing ran in was dropped', { taskId: task.id, pod: name })
  await deps.removeHost(name)
}

/**
 * The pod an open left in a cluster it failed in, once its task went on elsewhere (`pod.tried`, manager.ts):
 * it was never ready, so nothing ran in it. The task's own pod has the same name: its host row is not touched.
 */
export async function dropTriedPod(b: PodBackendConfig, taskId: string): Promise<void> {
  if (!mayClose()) throw new Error('This server closes no pods')
  const pod = (await deps.task(taskId))?.pod
  if (!pod?.tried?.some((t) => t.backend === b.id && t.left)) throw new Error(`the task left no pod in ${b.id}`)
  if (pod.backend === b.id && pod.ready_at) throw new Error(`${pod.name} was ready there: it may hold work`)
  await deps.client(b).close(pod.name)
  forgetPolled(b.id)
  log.session.info('pods: a pod left by an open that failed was dropped', { taskId, pod: pod.name, backend: b.id })
}

/** What the cluster still lists of a pod it says is lost for good (`lost`): nothing of it was kept there. */
export async function dropLostPod(b: PodBackendConfig, name: string): Promise<void> {
  if (!mayClose()) throw new Error('This server closes no pods')
  const view = (await deps.client(b).status()).pods.find((p) => p.name === name)
  if (view && !view.lost) throw new Error(`${name} is not lost`)
  if (view) await deps.client(b).close(name)
  forgetPolled(b.id)
}

/**
 * One that was lost with an older snapshot than its copy (bucket.ts newerOf): it goes, and its cluster keeps
 * that snapshot for a week. False: still under way after five minutes. It throws when it could not be done.
 */
export async function setAsideOlderPod(b: PodBackendConfig, name: string): Promise<boolean> {
  if (!mayClose()) throw new Error('This server closes no pods')
  const until = deps.now() + 5 * 60_000
  let view: PodView | undefined = await deps.client(b).setAside(name)
  while (view?.state === 'closing') {
    if (deps.now() > until) return false
    await new Promise((r) => setTimeout(r, 2_000))
    view = (await deps.client(b).status()).pods.find((p) => p.name === name)
  }
  forgetPolled(b.id)
  if (view) throw new Error(view.message ?? `${name} could not be set aside`)
  return true
}

/** A test pod's delete (test-pods.ts dropTestPod, which knows it for one). */
export async function closeTestPod(b: PodBackendConfig, name: string): Promise<void> {
  if (!mayClose()) throw new Error('This server closes no pods')
  if (!isTestPod(name)) throw new Error(`${name} is no test pod`)
  await deps.client(b).close(name)
  forgetPolled(b.id)
}

// ── The clock ──

export async function sweepPodClosing(ctx?: { overBudget(): boolean }): Promise<number> {
  if (!mayClose() || !podBackends(await deps.config()).length) return 0
  await catchUpPodClosing()
  const now = deps.now()
  let looked = 0
  for (const t of (await deps.tasks()).filter((x) => due(x, now)).sort((a, z) => (a.pod?.delete_at ?? '').localeCompare(z.pod?.delete_at ?? ''))) {
    if (ctx?.overBudget()) break
    try { if (await closePodIfSafe(t.id) !== 'skipped') looked++ } catch (err) { log.session.warn('pods: a done task\'s pod could not be looked at', { taskId: t.id, error: errText(err) }) }
  }
  return looked
}

function onEvent(event: BusEvent): void {
  if (event.name !== EventNames.TASK_PHASE_CHANGED) return
  const d = event.data as { task?: Task; newPhase?: string; oldPhase?: string } | undefined
  if (!d?.task?.id || d.newPhase === d.oldPhase) return
  const id = d.task.id
  const fail = (err: unknown) => log.session.warn('pods: a task\'s change of phase was not taken in; the sweep does it', { taskId: id, error: errText(err) })
  // The event's copy of the task may be from before its pod: the row is read under the write's lock.
  if (d.newPhase === 'COMPLETE') void onPodTaskCompleted(id).catch(fail)
  else if (d.oldPhase === 'COMPLETE') void onPodTaskReopened(id).catch(fail)
}

let clock: PeriodicHandle | null = null
let kick: ReturnType<typeof setTimeout> | null = null

/** At boot, on the leader (web/server.ts, beside the workspaces' watch). */
export function startPodClosing(): void {
  if (clock || !mayClose()) return
  bus.subscribe(SUBSCRIBER, onEvent, { global: true, interest: [EventNames.TASK_PHASE_CHANGED] })
  clock = runPeriodic('pod-closing', SWEEP_MS, SWEEP_BUDGET_MS, async (ctx) => {
    if (homeWritesStopped()) return
    const looked = await sweepPodClosing(ctx)
    if (looked) log.session.info('pods: closing pass', { looked })
  })
  kick = setTimeout(() => clock?.kick(), FIRST_SWEEP_MS)
  kick.unref?.()
}

export function stopPodClosing(): void {
  bus.unsubscribe(SUBSCRIBER)
  clock?.stop()
  clock = null
  if (kick) clearTimeout(kick)
  kick = null
}
