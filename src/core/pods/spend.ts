/**
 * What every cluster together may cost in a month: a controller knows only its own (src/pods/controller.ts),
 * so the sum is taken here, before a pod opens. Safety lines of this Walnut's own, not of any cluster:
 * `pods.month_stop_usd` and `pods.month_tell_usd` change them.
 */
import { log } from '../../logging/index.js'
import type { PodsStatus } from '../../pods/protocol.js'
import type { PodsConfig, PodsMonth } from './types.js'

export const DEFAULT_MONTH_STOP_USD = 5_000
export const DEFAULT_MONTH_TELL_USD = 1_500

/** Each backend's month as last read: one that does not answer still counts. */
const last = new Map<string, PodsStatus['month']>()
export function noteMonth(backend: string, month: PodsStatus['month']): void { last.set(backend, month) }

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
  if (!m.tell_usd || m.usd < m.tell_usd) return
  const { addNotification } = await import('../notifications/store.js')
  await addNotification({
    kind: 'cron', severity: 'info', dedupKey: `pods-month:${m.month}:${m.tell_usd}`,
    title: `Pods cost about $${Math.round(m.usd)} this month`,
    body: `The pods of your coding tasks passed $${m.tell_usd} this month (estimate). They go on; no new one opens from $${m.stop_usd}. Both are settings of this Walnut (pods.month_tell_usd, pods.month_stop_usd).`,
  }).catch((err: unknown) => log.session.warn('pods: the notice of the month was not sent', { error: String(err) }))
}

export function resetMonthForTest(): void { last.clear() }
