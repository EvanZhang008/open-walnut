/**
 * The change watcher: keeps the status of each open task's change links (model.ts) on the task
 * (Task.change_status) and wakes its session on news. Off unless the experiment `change_status` is on.
 *
 *   read    a look every 30 seconds reads what is due (cadence.ts: from what each change waits on),
 *           once per URL however many tasks link it, one link per provider call, at most 3 calls in
 *           flight per provider, each under its own deadline. A link a task has no snapshot of is due
 *           at once; one a provider left out of its answer comes back with the failed reads. After a
 *           restart, and after a wake, the reads already due are spread over two minutes. A change
 *           link added to a task is read within seconds (task-news.ts); the card's Refresh reads one
 *           task's now.
 *   store   written only when the snapshot changed (its read time and next read aside), so a quiet
 *           change costs no task write and no event; the last answer and next read are kept in memory
 *           and answered by GET /api/tasks/:id/changes, the next reads also in a file a restart
 *           starts from (due-file.ts). A link the task no longer holds loses its snapshot.
 *   wake    news (cadence.ts) goes to the task's session (task-news.ts). Never Main or a lead, never
 *           with `pr_wake: false` on the task or `pull_requests.wake_agent: false`; a pull request the
 *           pull request watch already follows leaves its review news to that watch.
 *
 * Runs on the leader only (boot-policy 'change-watch'). Stage details: stage-detail.ts.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import type { Task, TaskRawPatch } from '../types.js'
import type { FrozenTask } from '../task-cache-rows.js'
import { linkLabel } from '../link-tags.js'
import { watchablePrUrls } from '../pull-requests/model.js'
import { followTaskLinks, sendTaskNews, taskNewsTarget } from '../task-news.js'
import { changeSettled, taskChangeLinks, type ChangeLink, type ChangeSnapshot } from './model.js'
import { changeProviderFor, type ChangeReadResult, type RegisteredChangeProvider } from './registry.js'
import { CHANGE_ERROR_EVERY_MS, CHANGE_MAX_NEXT_MS, changeNews, changeWakeLines, nextReadAt, type ChangeNews } from './cadence.js'
import { toldAfter, untoldNews } from './told.js'
import { endsAfter, setEnds } from './ends.js'
import { ensureCoreChangeProviders } from './github.js'
import { abortableDeadline, DEADLINE_MESSAGE } from './deadline.js'
import { changeDueFile, type ChangeDueFile } from './due-file.js'
import { lastWakeLivedThrough } from '../background-turns.js'

export const CHANGE_WATCH_SOURCE = 'change-watch'
export const CHANGE_WATCH_TICK_MS = 30_000
const MAX_OPEN_TASKS = 5000
/** A closed task's changes are followed while they still deploy, for at most this long after the
 *  close: a pull request that merges completes its task, and its deploy is what the person wants
 *  to see next. */
export const CLOSED_FOLLOW_MS = 7 * 24 * 60 * 60_000

/** A link of a COMPLETE task still followed: read once after the close (the merge may have closed
 *  it), then while its change deploys, until it reaches the end, a stage fails, or the week ends. */
export function followsAfterClose(task: Pick<Task, 'completed_at' | 'change_status'>, url: string, now: number): boolean {
  const closed = Date.parse(task.completed_at ?? '')
  if (!Number.isFinite(closed) || now - closed > CLOSED_FOLLOW_MS) return false
  const snap = task.change_status?.[url]
  const read = Date.parse(snap?.checkedAt ?? '')
  if (!snap || !Number.isFinite(read) || read < closed) return true
  if (changeSettled(snap) || snap.deploy?.stages.some((s) => s.status === 'failed')) return false
  return snap.review?.state === 'merged' || !!snap.deploy
}
const READS_IN_FLIGHT = 3
/** A news send that failed is tried again this soon. */
const RETELL_MS = 2 * 60_000
/** After a restart, stored reads already due are spread over this long; after a wake, the reads
 *  that came due while the machine slept (2026-12-12: 55 links two hours overdue read in one tick). */
const STAGGER_MS = 2 * 60_000
const deadlines = { readMs: 90_000 }

export interface ChangeWatchDeps {
  /** The store's cached task objects themselves (listOpenTaskViews): frozen, read only. */
  openTasks(): Promise<ReadonlyArray<FrozenTask>>
  /** Read-modify-write of one task's change_status; null from the function writes nothing. */
  writeTask(id: string, patch: (current: Readonly<Task>) => TaskRawPatch | null): Promise<void>
  deliveryTarget(taskId: string): Promise<{ sessionId: string; running: boolean } | null>
  /** `newsKey` is the same for the same news: one still queued is not queued twice (task-news.ts sendTaskNews). */
  send(sessionId: string, text: string, taskId: string, newsKey: string): Promise<void>
  /** The experiment `change_status`. */
  enabled(): Promise<boolean>
  /** The pull request settings: `wake_agent: false` silences this watcher's wakes too. */
  config(): Promise<{ wake_agent?: boolean } | undefined>
  now(): number
  /** When this machine last woke while this server ran (background-turns.ts lastWakeLivedThrough), on the `now` clock; tests leave it out. */
  lastWokeAt?(): number | undefined
  /** Where the next reads outlive a restart (the server's own wiring; tests leave it out). */
  dueFile?: ChangeDueFile
}

/** Per URL: the last good answer (ms) and the next read (ms, null = never). */
const lastGood = new Map<string, number>()
const nextDue = new Map<string, number | null>()
/** A URL its provider left out of an answer: not asked again before this (ms). */
const retryAt = new Map<string, number>()
/** When the watcher started: a stored read already due waits a share of STAGGER_MS after it. */
let startedAt: number | null = null
/** nextDue moved since the last save. */
let dueMoved = false

function placeholder(link: ChangeLink, provider: string): ChangeSnapshot {
  return { provider, url: link.url, label: linkLabel(link.url), checkedAt: '' }
}

function staggerOf(url: string): number {
  let h = 0
  for (let i = 0; i < url.length; i++) h = (h * 31 + url.charCodeAt(i)) >>> 0
  return h % STAGGER_MS
}

/** When a task's link is due (ms), or null when it is read no more. A link this task has no
 *  snapshot of is due at once, whatever another task's read of the same URL said. */
function dueAt(snap: ChangeSnapshot | undefined, url: string, now: number, wokeAt?: number): number | null {
  const at = plannedAt(snap, url, now)
  // A read that came due while the machine slept waits its share of the stagger after the wake
  // (only a wake this watcher lived through: one before its start is the restart's stagger above).
  // A link never read (0) stays due at once.
  if (at === null || at === 0 || wokeAt === undefined || startedAt === null || wokeAt <= startedAt || at > wokeAt) return at
  return Math.max(at, wokeAt + staggerOf(url))
}

function plannedAt(snap: ChangeSnapshot | undefined, url: string, now: number): number | null {
  const retry = retryAt.get(url)
  if (retry !== undefined && retry > now) return retry
  if (!snap) return 0
  if (nextDue.has(url)) return nextDue.get(url)!
  // No next read: finished, or past the follow cap. A snapshot an older rule stopped that the
  // current one does not call finished (a deploy read done with stages still ahead) is read again.
  if (!snap.nextAt) return !snap.checkedAt ? 0 : nextReadAt(snap, now) === undefined ? null : startedAt === null ? now : Math.max(now, startedAt + staggerOf(url))
  const stored = Date.parse(snap.nextAt) || 0
  return startedAt === null ? stored : Math.max(stored, startedAt + staggerOf(url))
}

/** The snapshot as stored for comparison: its read time aside, and of its next read only whether there is one. */
function sameSnapshot(a: ChangeSnapshot | undefined, b: ChangeSnapshot | undefined): boolean {
  if (!a || !b) return a === b
  const strip = ({ checkedAt: _c, nextAt, ...rest }: ChangeSnapshot) => JSON.stringify({ ...rest, next: !!nextAt })
  return strip(a) === strip(b)
}

function setTold(snap: ChangeSnapshot, told: Record<string, string[]> | undefined): void {
  if (told) snap.told = told
  else delete snap.told
}

/** The next snapshot from a read's answer (or the previous one when the link was not read). */
function plan(prev: ChangeSnapshot | undefined, link: ChangeLink, providerId: string, result: ChangeReadResult | undefined, now: number): ChangeSnapshot {
  if (!result) return prev ?? placeholder(link, providerId)
  const nowIso = new Date(now).toISOString()
  const followedSince = prev?.followedSince ?? nowIso
  let next: ChangeSnapshot
  if (!result.ok) {
    const { nextAt: _n, ...base } = prev ?? placeholder(link, providerId)
    next = { ...base, provider: providerId, followedSince, error: { code: result.code, message: result.message } }
  } else {
    next = { provider: providerId, url: link.url, ...result.snapshot, checkedAt: nowIso, followedSince }
    // When it ended, stamped in the snapshot that holds the state change (ends.ts): no write of its own.
    setEnds(next, endsAfter(prev, next, nowIso))
  }
  const at = nextReadAt(next, now, result.ok ? result.nextInMs : undefined)
  if (at !== undefined) next.nextAt = new Date(at).toISOString()
  return next
}

type ReadLink = ChangeLink & { prev?: ChangeSnapshot; pr?: unknown }

/** Read one provider's due links, one per call so a slow one costs only itself, READS_IN_FLIGHT at a
 *  time. A link it leaves out is not in the answer (the caller sets it back). */
async function readProvider(provider: RegisteredChangeProvider, links: ReadLink[]): Promise<Map<string, ChangeReadResult>> {
  const out = new Map<string, ChangeReadResult>()
  let at = 0
  const worker = async () => {
    for (let link = links[at++]; link; link = links[at++]) {
      try {
        const answer = await abortableDeadline(deadlines.readMs, (signal) => provider.read([link!], { signal }))
        const r = answer?.get(link.url)
        if (r) out.set(link.url, r)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        log.task.warn('change-watch: provider read failed', { provider: provider.id, url: link.url, error: message })
        out.set(link.url, message === DEADLINE_MESSAGE ? { ok: false, code: 'unreachable', message: 'The read timed out.' } : { ok: false, code: 'failed', message })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(READS_IN_FLIGHT, links.length) }, worker))
  return out
}

export interface ChangeTickReport { tasks: number; read: number; written: number; woken: number }

export interface ChangeTickOptions {
  taskIds?: readonly string[]
  /** Read every link of the chosen tasks, due or not, settled ones included. */
  force?: boolean
  /** Read these URLs now. */
  forceUrls?: ReadonlySet<string>
  /** Called when the pass starts (it may wait behind another). */
  onStart?: () => void
}

let chain: Promise<unknown> = Promise.resolve()

/** One pass. Passes never overlap (a Refresh during a tick waits for it). */
export function changeWatchTick(deps: ChangeWatchDeps, opts: ChangeTickOptions = {}): Promise<ChangeTickReport> {
  const run = chain.then(() => { opts.onStart?.(); return tickOnce(deps, opts) })
  chain = run.catch(() => undefined)
  return run
}

async function tickOnce(deps: ChangeWatchDeps, opts: ChangeTickOptions): Promise<ChangeTickReport> {
  const report: ChangeTickReport = { tasks: 0, read: 0, written: 0, woken: 0 }
  if (!(await deps.enabled().catch(() => false))) return report
  ensureCoreChangeProviders()
  const now = deps.now()
  const wokeAt = deps.lastWokeAt?.()
  const wanted = opts.taskIds ? new Set(opts.taskIds) : null
  // Frozen (FrozenTask). Read here through the change helpers, whose snapshot types are mutable:
  // the pass never writes into them, and tests/core/frozen-task-writes-ratchet.test.ts keeps it so.
  const all = await deps.openTasks() as ReadonlyArray<Readonly<Task>>
  const closedFollows = (t: Readonly<Task>) => taskChangeLinks(t.tags).some((l) => followsAfterClose(t, l.url, now))
  const tasks = all.filter((t) => (!wanted || wanted.has(t.id))
    && (t.phase !== 'COMPLETE' || (opts.force && wanted) || closedFollows(t)))

  const due = new Map<RegisteredChangeProvider, Map<string, ReadLink>>()
  const perTask: Array<{ task: Readonly<Task>; links: Array<{ link: ChangeLink; provider?: RegisteredChangeProvider }> }> = []
  for (const task of tasks) {
    const links = taskChangeLinks(task.tags).map((link) => ({ link, provider: changeProviderFor(link) }))
    const stale = Object.keys(task.change_status ?? {}).some((url) => !links.some((l) => l.link.url === url))
    if (!links.some((l) => l.provider) && !stale) continue
    perTask.push({ task, links })
    for (const { link, provider } of links) {
      if (!provider) continue
      if (task.phase === 'COMPLETE' && !opts.force && !followsAfterClose(task, link.url, now)) continue
      const snap = task.change_status?.[link.url]
      // Read before the close: the close may have been its merge, so it is read again at once.
      const readBeforeClose = task.phase === 'COMPLETE' && !!snap && !(Date.parse(snap.checkedAt) >= Date.parse(task.completed_at ?? ''))
      const at = readBeforeClose && !retryAt.has(link.url) ? 0 : dueAt(snap, link.url, now, wokeAt)
      if (!(opts.force || opts.forceUrls?.has(link.url) || (at !== null && at <= now))) continue
      let set = due.get(provider)
      if (!set) { set = new Map(); due.set(provider, set) }
      // The pull request watch keys its snapshot by the canonical URL; any task that has one lends it.
      const pr = task.pr_status?.[link.url] ?? task.pr_status?.[watchablePrUrls([`pr:${link.url}`])[0] ?? '']
      const held = set.get(link.url)
      if (!held || (pr && !held.pr)) set.set(link.url, { ...link, ...(snap ? { prev: snap } : {}), ...(pr ? { pr } : {}) })
    }
  }

  const results = new Map<string, ChangeReadResult>()
  await Promise.all([...due].map(async ([provider, links]) => {
    const answers = await readProvider(provider, [...links.values()])
    for (const url of links.keys()) {
      const r = answers.get(url)
      if (r) { results.set(url, r); retryAt.delete(url) }
      // Left out of the answer: asked again with the failed reads, not on every look.
      else retryAt.set(url, now + CHANGE_ERROR_EVERY_MS)
    }
  }))
  report.read = results.size

  const config = (await deps.config().catch(() => undefined)) ?? {}
  for (const { task, links } of perTask) {
    report.tasks++
    try {
      // A closed task's session is not woken: its card shows the deploy, and a wake would reopen it.
      await settleTask(deps, task, links, results, now, config.wake_agent !== false && task.phase !== 'COMPLETE', report)
    } catch (err) {
      log.task.warn('change-watch: task pass failed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  if (!wanted) {
    // Forget what no followed task links any more.
    const held = new Set(tasks.flatMap((t) => taskChangeLinks(t.tags).map((l) => l.url)))
    for (const map of [lastGood, nextDue, retryAt]) for (const url of map.keys()) if (!held.has(url)) { map.delete(url); if (map === nextDue) dueMoved = true }
  }
  if (dueMoved && deps.dueFile) { dueMoved = false; deps.dueFile.save(() => nextDue) }
  if (report.read || report.written || report.woken) log.task.info('change-watch tick', { ...report })
  return report
}

async function settleTask(
  deps: ChangeWatchDeps,
  task: Readonly<Task>,
  links: Array<{ link: ChangeLink; provider?: RegisteredChangeProvider }>,
  results: Map<string, ChangeReadResult>,
  now: number,
  wakeAgent: boolean,
  report: ChangeTickReport,
): Promise<void> {
  const prevStatus = task.change_status ?? {}
  const planned: Array<{ url: string; next: ChangeSnapshot; news: ChangeNews[]; settledNow: boolean }> = []
  for (const { link, provider } of links) {
    const prev = prevStatus[link.url]
    if (!provider) { if (prev) planned.push({ url: link.url, next: prev, news: [], settledNow: false }); continue }
    const result = results.get(link.url)
    // Not answered and never read: nothing to store yet.
    if (!result && !prev) continue
    const next = plan(prev, link, provider.id, result, now)
    if (result) {
      if (result.ok) lastGood.set(link.url, now)
      nextDue.set(link.url, next.nextAt ? Date.parse(next.nextAt) : null)
      dueMoved = true
    }
    // Only what the session was not told yet; what it was told and still stands rides the snapshot.
    const news = result ? untoldNews(prev, next, changeNews(prev, next, { skipReview: !!task.pr_status?.[link.url] })) : []
    if (result) setTold(next, toldAfter(prev, next, []))
    planned.push({ url: link.url, next, news, settledNow: !!prev && !changeSettled(prev) && changeSettled(next) })
  }

  const told = planned.filter((p) => p.news.length > 0)
  const wakeOn = wakeAgent && task.pr_wake !== false && task.org_role !== 'main' && task.org_role !== 'lead'
  if (told.length && wakeOn) {
    const target = await deps.deliveryTarget(task.id).catch(() => null)
    if (target) {
      const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js')
      const body = told.map((p) => changeWakeLines(p.next, p.news, p.settledNow)).join('\n')
      const text = buildWalnutMessage({
        kind: 'trigger',
        attrs: { from: 'Walnut: change watch', about: told.map((p) => p.next.label).join(', '), note: 'news on a change linked to this task' },
        body,
      })
      const newsKey = `change-watch-${createHash('sha1').update(`${task.id}\n${body}`).digest('hex').slice(0, 16)}`
      try {
        await deps.send(target.sessionId, text, task.id, newsKey)
        report.woken++
        for (const p of told) setTold(p.next, toldAfter(p.next, p.next, p.news))
        log.task.info('change-watch: session woken', { taskId: task.id, sessionId: target.sessionId, changes: told.map((p) => p.url), why: told.flatMap((p) => p.news.map((n) => n.kind)) })
      } catch (err) {
        // Keep what the session last heard, so the next read finds the same news and tells it again.
        log.task.warn('change-watch: wake failed, told again soon', { taskId: task.id, error: err instanceof Error ? err.message : String(err) })
        for (const p of told) {
          const prev = prevStatus[p.url]
          if (prev) p.next = prev
          nextDue.set(p.url, now + RETELL_MS)
          dueMoved = true
        }
      }
    }
  }

  const nextStatus: Record<string, ChangeSnapshot> = {}
  for (const p of planned) nextStatus[p.url] = p.next
  const changed = Object.keys(prevStatus).length !== planned.length || planned.some((p) => !sameSnapshot(prevStatus[p.url], p.next))
  if (!changed) return
  await deps.writeTask(task.id, (current) => {
    // A link removed while this read ran is not written back.
    const held = new Set(taskChangeLinks(current.tags).map((l) => l.url))
    const keep: Record<string, ChangeSnapshot> = {}
    for (const [url, snap] of Object.entries(nextStatus)) if (held.has(url)) keep[url] = snap
    // null is updateTaskRaw's clear: an undefined field is "not in the patch", which left the
    // snapshot on the task and wrote again every pass (stale-snapshot-clear.test.ts).
    return Object.keys(keep).length ? { change_status: keep } : { change_status: null }
  })
  report.written++
}

/** The task's change links a provider reads, in tag order, with their last answer and next read. */
export async function taskChangeView(task: Pick<Task, 'tags' | 'change_status'>, deps: Pick<ChangeWatchDeps, 'enabled'> = defaultChangeWatchDeps()): Promise<{ enabled: boolean; changes: ChangeSnapshot[] }> {
  ensureCoreChangeProviders()
  const enabled = await deps.enabled().catch(() => false)
  const changes: ChangeSnapshot[] = []
  for (const link of taskChangeLinks(task.tags)) {
    const provider = changeProviderFor(link)
    if (!provider) continue
    const snap = task.change_status?.[link.url] ?? placeholder(link, provider.id)
    const good = lastGood.get(link.url)
    // What its session was told, and when it ended, are the watcher's own bookkeeping, not part of the card.
    const { nextAt: storedNext, told: _told, ends: _ends, ...rest } = snap
    const next = snap.checkedAt && nextDue.has(link.url) ? nextDue.get(link.url) : storedNext ? Date.parse(storedNext) : null
    changes.push({
      ...rest,
      ...(good && snap.checkedAt ? { checkedAt: new Date(good).toISOString() } : {}),
      ...(next ? { nextAt: new Date(next).toISOString() } : {}),
    })
  }
  return { enabled, changes }
}

/** For tests. */
export function _resetChangeWatchForTesting(): void {
  lastGood.clear()
  nextDue.clear()
  retryAt.clear()
  queuedRefresh.clear()
  startedAt = null
  dueMoved = false
  chain = Promise.resolve()
  deadlines.readMs = 90_000
}

/** For tests: a shorter read deadline. */
export function _setChangeDeadlinesForTesting(next: Partial<typeof deadlines>): void {
  Object.assign(deadlines, next)
}

/** For tests: what the watcher holds in memory per URL. */
export function _changeWatchMemoryForTesting(): { lastGood: string[]; nextDue: string[]; retryAt: string[] } {
  return { lastGood: [...lastGood.keys()], nextDue: [...nextDue.keys()], retryAt: [...retryAt.keys()] }
}

// ── Real wiring ──

export async function changeStatusEnabled(): Promise<boolean> {
  const { getConfig } = await import('../config-manager.js')
  const { experimentalEnabled } = await import('../experimental.js')
  return experimentalEnabled((await getConfig().catch(() => undefined))?.experimental, 'change_status')
}

export function defaultChangeWatchDeps(): ChangeWatchDeps {
  return {
    async openTasks() {
      const { listOpenTaskViews } = await import('../task-manager.js')
      return listOpenTaskViews(MAX_OPEN_TASKS, { completedSince: new Date(Date.now() - CLOSED_FOLLOW_MS).toISOString() })
    },
    async writeTask(id, patch) {
      const { updateTaskRaw } = await import('../task-manager.js')
      await updateTaskRaw(id, patch, { emitEvent: true, source: CHANGE_WATCH_SOURCE })
    },
    deliveryTarget: taskNewsTarget,
    send: (sessionId, text, taskId, newsKey) => sendTaskNews(CHANGE_WATCH_SOURCE, sessionId, text, taskId, newsKey),
    enabled: changeStatusEnabled,
    async config() {
      const { getConfig } = await import('../config-manager.js')
      return (await getConfig()).pull_requests
    },
    now: () => Date.now(),
    lastWokeAt: lastWakeLivedThrough,
    dueFile: changeDueFile(path.join(WALNUT_HOME, 'cache', 'change-watch-due.json')),
  }
}

let started: { stop(): Promise<void>; kick(opts: ChangeTickOptions): Promise<ChangeTickReport> } | null = null
/** A Refresh's forced read per task, while it has not started: a second Refresh joins it. */
const queuedRefresh = new Map<string, Promise<ChangeTickReport>>()

/** Start the watcher (idempotent): the periodic look, and a read of a task soon after it gains a change link. */
export async function startChangeWatch(deps: ChangeWatchDeps = defaultChangeWatchDeps()): Promise<NonNullable<typeof started>> {
  if (started) return started
  ensureCoreChangeProviders()
  startedAt = deps.now()
  // The next reads the last run had planned: a read already due still waits its share of the
  // stagger, and none waits longer than any read is ever planned (a file written by a clock that ran
  // ahead must not hold a change back for days).
  for (const [url, at] of (await deps.dueFile?.load()) ?? []) {
    if (nextDue.has(url)) continue
    nextDue.set(url, at === null ? null : Math.min(Math.max(at, startedAt + staggerOf(url)), startedAt + CHANGE_MAX_NEXT_MS))
  }
  const { runPeriodic } = await import('../periodic-task.js')
  const { PR_WATCH_SOURCE } = await import('../pull-requests/pr-watch.js')
  const handle = runPeriodic('change-watch', CHANGE_WATCH_TICK_MS, 90_000, async () => {
    await changeWatchTick(deps).catch((err) => log.task.warn('change-watch tick failed', { error: err instanceof Error ? err.message : String(err) }))
  })
  const unfollow = await followTaskLinks(CHANGE_WATCH_SOURCE, (task, eventSource) => {
    const links = taskChangeLinks(task.tags).filter((l) => changeProviderFor(l))
    const known = task.change_status ?? {}
    // A new change link (read now, whatever another task's read of it said), a removed one whose
    // snapshot should go, or a pull request the pull request watch just read again (its review is
    // this card's review too).
    const fresh = links.filter((l) => !known[l.url]).map((l) => l.url)
    const removed = Object.keys(known).some((url) => !links.some((l) => l.url === url))
    const prMoved = eventSource === PR_WATCH_SOURCE ? links.filter((l) => task.pr_status?.[l.url]).map((l) => l.url) : []
    return fresh.length || removed || prMoved.length ? [...fresh, ...prMoved] : null
  }, (taskIds, forceUrls) => { void changeWatchTick(deps, { taskIds, forceUrls }).catch(() => undefined) })
  started = {
    /** Resolves once the last next-read times are on disk. */
    async stop() { handle.stop(); unfollow(); started = null; startedAt = null; await deps.dueFile?.flush() },
    kick: (opts) => changeWatchTick(deps, opts),
  }
  return started
}

/** Stop the watcher where it runs (server shutdown), with its next reads written. */
export async function stopChangeWatch(): Promise<void> {
  await started?.stop()
}

export function changeWatchRunning(): boolean {
  return started !== null
}

/** Read one task's changes now (the card's Refresh), only where the watcher runs. A Refresh while
 *  another for the same task still waits its turn joins it. */
export function refreshTaskChanges(taskId: string): Promise<ChangeTickReport | null> {
  if (!started) return Promise.resolve(null)
  const queued = queuedRefresh.get(taskId)
  if (queued) return queued
  const run = started.kick({ taskIds: [taskId], force: true, onStart: () => { if (queuedRefresh.get(taskId) === run) queuedRefresh.delete(taskId) } })
  queuedRefresh.set(taskId, run)
  run.catch(() => undefined).finally(() => { if (queuedRefresh.get(taskId) === run) queuedRefresh.delete(taskId) })
  return run
}
