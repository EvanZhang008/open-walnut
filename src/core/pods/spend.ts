/**
 * What every cluster together may cost in a month: a controller knows only its own (src/pods/controller.ts),
 * so the sum is taken here, before a pod opens. Safety lines of this Walnut's own, not of any cluster:
 * `pods.month_stop_usd` and `pods.month_tell_usd` change them.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../logging/index.js'
import type { PodsStatus } from '../../pods/protocol.js'
import type { PodsConfig, PodsMonth } from './types.js'

export const DEFAULT_MONTH_STOP_USD = 5_000
export const DEFAULT_MONTH_TELL_USD = 1_500

/** Each backend's month as last read, kept in a file: one that does not answer still counts, after a restart too. */
const last = new Map<string, PodsStatus['month']>()
export function noteMonth(backend: string, month: PodsStatus['month']): void { last.set(backend, month) }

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
  const usd = backends.reduce((sum, id) => { const m = last.get(id); return m?.month === month ? sum + m.usd : sum }, 0)
  return { month, usd: Math.round(usd * 100) / 100, stop_usd: amount(pods?.month_stop_usd, DEFAULT_MONTH_STOP_USD), tell_usd: amount(pods?.month_tell_usd, DEFAULT_MONTH_TELL_USD) }
}

/** Why no pod opens in any cluster this month, or null. */
export function monthReached(m: PodsMonth): string | null {
  return m.usd >= m.stop_usd ? `pods reached the $${m.stop_usd} a month this Walnut is set to allow` : null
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
    body: `The pods of your coding tasks passed $${m.tell_usd} this month (estimate). They go on; no new one opens from $${m.stop_usd}. Both are settings of this Walnut (pods.month_tell_usd, pods.month_stop_usd).`,
  }).catch((err: unknown) => log.session.warn('pods: the notice of the month was not sent', { error: String(err) }))
}

export function resetMonthForTest(): void { last.clear(); told = ''; kept = ''; loaded = true }
