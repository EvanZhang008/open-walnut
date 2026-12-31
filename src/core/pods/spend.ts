/**
 * What every cluster together may cost in a month: a controller knows only its own (src/pods/controller.ts),
 * so the sum is taken here, before a pod opens. Pods of tasks and pods that run tests each have a line of
 * their own, so a night of tests never keeps a task from its pod. Safety lines of this Walnut's own, not of
 * any cluster, all under `pods`: `month_stop_usd` (both together), `tasks_month_stop_usd`,
 * `tests_month_stop_usd` and `month_tell_usd` change them.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../logging/index.js'
import { isTestPod, spentOf, type PodsStatus } from '../../pods/protocol.js'
import type { PodsConfig, PodsMonth } from './types.js'

export const DEFAULT_MONTH_STOP_USD = 5_000
/** The parts of it each kind has where the settings name none: 2,000 and 3,000 of 5,000. With no test pods, tasks have all of it. */
export const TASKS_SHARE = 0.4
export const TESTS_SHARE = 0.6
export const DEFAULT_MONTH_TELL_USD = 1_500

/** Each backend's month as last read, kept in a file: one that does not answer still counts, after a restart too. */
const last = new Map<string, PodsStatus['month']>()
export function noteMonth(backend: string, month: PodsStatus['month']): void { last.set(backend, month) }

/**
 * What a cluster says of its month. An older controller does not say what tests cost: the test pods it lists
 * now do, and never less than was read before, for one deleted since is on no list and was no task's.
 */
export function monthOf(backend: string, s: PodsStatus): PodsStatus['month'] {
  if (s.month.testsUsd !== undefined) return s.month
  const listed = s.pods.reduce((n, p) => (isTestPod(p.name) ? n + (p.monthUsd ?? 0) : n), 0)
  const before = last.get(backend)
  return { ...s.month, testsUsd: Math.min(s.month.usd, Math.max(listed, before?.month === s.month.month ? before.testsUsd ?? 0 : 0)) }
}

/** The last month the user was told about, with the amount. */
let told = ''
let kept = ''
let loaded = false
async function file(): Promise<string> { return path.join((await import('../../constants.js')).WALNUT_HOME, 'local', 'pods', 'month.json') }
/** Once, before the first sum: what the run before had read. */
export async function loadMonths(): Promise<void> {
  if (loaded) return
  loaded = true
  try {
    const raw = JSON.parse(await fs.readFile(await file(), 'utf8')) as { months?: Record<string, PodsStatus['month']>; told?: string }
    for (const [id, m] of Object.entries(raw.months ?? {})) if (!last.has(id) && typeof m?.month === 'string' && Number.isFinite(m.usd)) last.set(id, m)
    told = raw.told ?? ''
  } catch { /* the first run, or nothing readable: the next reads fill it */ }
}
/** With the minute's pass. */
export async function keepMonths(): Promise<void> {
  const text = JSON.stringify({ months: Object.fromEntries(last), told })
  if (text === kept) return
  const { writeJsonFile } = await import('../../utils/fs.js')
  await writeJsonFile(await file(), JSON.parse(text))
  kept = text
}

const amount = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback)

/** The month over all `backends`. Pure over what was read. */
export function monthTogether(pods: PodsConfig | undefined, backends: string[], now = Date.now()): PodsMonth {
  const month = new Date(now).toISOString().slice(0, 7)
  const read = backends.flatMap((id) => { const m = last.get(id); return m?.month === month ? [m] : [] })
  const cents = (of: (m: PodsStatus['month']) => number) => Math.round(read.reduce((sum, m) => sum + of(m), 0) * 100) / 100
  const stop = amount(pods?.month_stop_usd, DEFAULT_MONTH_STOP_USD)
  const tests = cents((m) => spentOf(m, true))
  return {
    month, usd: cents((m) => m.usd), tests_usd: tests, stop_usd: stop,
    tasks_stop_usd: amount(pods?.tasks_month_stop_usd, tests || pods?.test_pods ? stop * TASKS_SHARE : stop),
    tests_stop_usd: amount(pods?.tests_month_stop_usd, stop * TESTS_SHARE),
    tell_usd: amount(pods?.month_tell_usd, DEFAULT_MONTH_TELL_USD),
  }
}

/**
 * Why no pod of a task opens in any cluster this month, or with `tests` none that runs tests opens or wakes;
 * null: they may. What tests cost beyond their own line (a running one is never cut off) is not held against tasks.
 */
export function monthReached(m: PodsMonth, tests = false): string | null {
  const set = (usd: number, who = '') => `pods ${who}reached the $${usd} a month this Walnut is set to allow`
  const tasks = spentOf({ usd: m.usd, testsUsd: m.tests_usd }, false)
  if (tests) return m.tests_usd >= m.tests_stop_usd ? set(m.tests_stop_usd, 'that run tests ') : m.usd >= m.stop_usd ? set(m.stop_usd) : null
  return tasks >= m.tasks_stop_usd ? set(m.tasks_stop_usd, 'of coding tasks ') : tasks + Math.min(m.tests_usd, m.tests_stop_usd) >= m.stop_usd ? set(m.stop_usd) : null
}

/** The user is told once a month, the first time the sum passes `month_tell_usd`. Nothing stops there. */
export async function tellMonth(m: PodsMonth): Promise<void> {
  const key = `${m.month}:${m.tell_usd}`
  if (!m.tell_usd || m.usd < m.tell_usd || told === key) return
  told = key
  const { addNotification } = await import('../notifications/store.js')
  await addNotification({
    kind: 'cron', severity: 'info', dedupKey: `pods-month:${key}`,
    title: `Pods cost about $${Math.round(m.usd)} this month`,
    body: `Pods passed $${m.tell_usd} this month (estimate), $${Math.round(m.tests_usd)} of it for tests. They go on. No new pod opens for a coding task once those cost $${m.tasks_stop_usd}, none opens or wakes for tests once those cost $${m.tests_stop_usd}, and $${m.stop_usd} is the stop for both together. All are settings of this Walnut (month_tell_usd, tasks_month_stop_usd, tests_month_stop_usd and month_stop_usd under pods).`,
  }).catch((err: unknown) => log.session.warn('pods: the notice of the month was not sent', { error: String(err) }))
}

export function resetMonthForTest(): void { last.clear(); told = ''; kept = ''; loaded = true }
