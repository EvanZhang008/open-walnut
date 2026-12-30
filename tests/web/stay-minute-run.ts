/** A list's greyed cards once every minute of `m` is over (web/src/components/org/stay-minute.ts), with no page around them. `tillInput`: a Threads list. */
import { vi } from 'vitest'
import type { AckStays } from '../../web/src/components/org/ack-stay'
import { stayMinutes } from '../../web/src/components/org/stay-minute'

export function pastMinute(m: AckStays, tillInput = true): AckStays {
  const latest = { current: m }
  vi.useFakeTimers({ now: (m.deadline ?? 0) + 1 })
  const clock = stayMinutes({ latest, set: (f) => { latest.current = f(latest.current) }, tillInput: () => tillInput })
  try { clock.follow(); vi.advanceTimersByTime(0) } finally { clock.stop(); vi.useRealTimers() }
  return latest.current
}
