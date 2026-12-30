import { createClockSchedule } from '../../providers/clock-schedule-core.js'
import { bus, eventData, EventNames } from '../event-bus.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const schedule = createClockSchedule()

/** How long before an expiry by day the warning goes out, and the latest it ever goes out. */
export const WARN_AHEAD_MS = 90 * MINUTE
/** Right after a sign-in a request for the next one reads as if it had failed: this long must pass first. */
const AFTER_SIGN_IN_MS = 2.5 * HOUR
/** How long before its expiry a sign-in was done, when nobody knows when it was. */
const USUAL_LIFE_MS = 12 * HOUR

export interface SignInTime {
  /** When it runs out (epoch ms). */
  expiresAt: number
  /** When that sign-in was done, when known; else USUAL_LIFE_MS before the expiry. */
  signedAt?: number
  timeZone?: string
}

/** 20:00 on the evening before an expiry between 22:00 and 08:00; undefined for one by day. */
function eveningBefore(expiresAt: number, timeZone: string): number | undefined {
  const hour = Number(new Intl.DateTimeFormat('en-US', {
    timeZone, hour: 'numeric', hourCycle: 'h23',
  }).format(expiresAt))
  if (hour >= 8 && hour < 22) return undefined
  // Real wall-clock slots, not a fixed UTC offset: DST can change during the night.
  const next = (after: number) => schedule.nextRunAtMs({ kind: 'cron', expr: '0 20 * * *', tz: timeZone }, after)
  const first = next(expiresAt - 26 * HOUR)
  if (first == null || first >= expiresAt) return undefined
  const second = next(first + 1)
  return second != null && second < expiresAt ? second : first
}

/**
 * When the user is asked to sign in again for what runs out at `expiresAt`: the ONE rule, for Walnut's own
 * letter and, through GET /api/hosts/sign-in-reminder-time, for every script that sends such a letter.
 *   - By day: WARN_AHEAD_MS before it.
 *   - Between 22:00 and 08:00: at 20:00 the evening before, or later that evening once AFTER_SIGN_IN_MS
 *     have passed since the sign-in, at 22:00 at the latest; never closer than WARN_AHEAD_MS.
 */
export function signInReminderAt({ expiresAt, signedAt, timeZone }: SignInTime): number {
  const signed = signedAt !== undefined && signedAt < expiresAt ? signedAt : undefined
  // One that lasts less than twice WARN_AHEAD_MS is asked halfway, not the moment it was renewed.
  const latest = expiresAt - Math.min(WARN_AHEAD_MS, signed === undefined ? Infinity : (expiresAt - signed) / 2)
  const evening = eveningBefore(expiresAt, timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  if (evening === undefined) return latest
  const bedtime = evening + 2 * HOUR
  // Signed in after bedtime already: that evening's reminder has passed.
  if (signed !== undefined && signed >= bedtime) return latest
  return Math.min(latest, Math.max(evening, Math.min((signed ?? expiresAt - USUAL_LIFE_MS) + AFTER_SIGN_IN_MS, bedtime)))
}

/** Until the next check: the reminder's time exactly, when it comes before `maxMs`. */
export function signInReminderCheckMs(at: number, now: number, maxMs: number): number {
  return at > now ? Math.max(1, Math.min(maxMs, at - now)) : maxMs
}

/** The user is at the machine: look now, so a sign-in just done is seen within a minute. Existing attention events only. */
export function watchCertificatePresence(onOnline: () => void, now: () => number = Date.now): { stop: () => void } {
  let seen = 0
  let wakeAt = 0
  const subscriber = 'ssh-certificate-presence'
  const note = (at: number) => {
    if (!Number.isFinite(at)) return
    seen = Math.max(seen, Math.min(at, now()))
    if (now() - seen < 5 * 60_000 && (!wakeAt || now() - wakeAt >= 60_000)) {
      wakeAt = now()
      onOnline()
    }
  }
  bus.subscribe(subscriber, (event) => {
    if (event.name === EventNames.TIME_BANKED) {
      const data = eventData<typeof EventNames.TIME_BANKED>(event)
      for (const record of data?.records ?? []) {
        if (record.kind === 'agent' || !(record.durationMs > 0)) continue
        note(Date.parse(record.ts) + record.durationMs)
      }
    } else {
      const data = eventData<typeof EventNames.TIME_OUTSIDE>(event)
      if (data && data.durationMs > 0 && (data.idleSecs === undefined || data.idleSecs < 60)) {
        note(Date.parse(data.ts) + data.durationMs)
      }
    }
  }, { global: true, interest: [EventNames.TIME_BANKED, EventNames.TIME_OUTSIDE] })
  return { stop: () => bus.unsubscribe(subscriber) }
}
