/**
 * A person's send says where its time went: one step clock per send (lib/step-clock.ts), and one
 * log line when it took SEND_STEPS_MS or more (a warning from SLOW_SEND_MS). Every way a person's
 * words go into a session uses it (guard: tests/core/sessions/send-steps-guard.test.ts), so a slow
 * send of any of them names the step that held it.
 *
 * 2026-12-05: real use judged the quick bar's and the iOS share's POST /api/v1/quick/send at a p95
 * of 26 s while the chat composer's sends logged which step held them; the quick send logged none,
 * so nobody could tell which part waited.
 */
import { stepClock, type StepClock } from '../../lib/step-clock.js'
import { log } from '../../logging/index.js'

/** A send this long logs its steps (info). */
export const SEND_STEPS_MS = 100
/** A send this long logs them as slow (warn). */
export const SLOW_SEND_MS = 1000

export interface SendSteps extends StepClock {
  /** Log the steps once, when the send was slow enough; later calls do nothing. */
  done(meta?: Record<string, unknown>): void
}

/**
 * Run one send under its own step clock and log its steps when it ends, failed or not (a send
 * that was slow and then failed is the one most worth reading). `meta` is read at the end.
 */
export async function withSendSteps<T>(name: string, fn: (clock: SendSteps) => Promise<T>, meta?: () => Record<string, unknown>, opts: SendStepsOptions = {}): Promise<T> {
  const clock = sendSteps(name, opts)
  let failed = false
  try {
    return await fn(clock)
  } catch (err) {
    failed = true
    throw err
  } finally {
    clock.done({ ...(meta?.() ?? {}), ...(failed ? { failed: true } : {}) })
  }
}

export interface SendStepsOptions {
  /** The log the line goes to: the send's own subsystem (default web, a route's). */
  log?: 'web' | 'session' | 'task'
}

/** The step clock of one send, logged as `<name> steps` / `<name> slow` (e.g. `quick:send`). */
export function sendSteps(name: string, opts: SendStepsOptions = {}): SendSteps {
  const logger = log[opts.log ?? 'web']
  const clock = stepClock()
  let logged = false
  return {
    mark: (step) => clock.mark(step),
    slow: (ms) => clock.slow(ms),
    done(meta = {}) {
      if (logged) return
      logged = true
      const slow = clock.slow(SEND_STEPS_MS)
      if (!slow) return
      if (slow.totalMs >= SLOW_SEND_MS) logger.warn(`${name} slow`, { ...meta, ...slow })
      else logger.info(`${name} steps`, { ...meta, ...slow })
    },
  }
}
