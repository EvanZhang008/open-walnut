import { parseTestRunLabel, testRunMarkingEnabled, withTestRun } from '../../core/test-run.js'

/**
 * A test window says its test run on each call that carries words, as its HTTP requests do with the
 * header (web/src/api/test-run.ts withSendTestRun): the call runs in that test run's scope while it is
 * handled, so its words are an agent's (core/sessions/stand-in-client.ts) and it writes nothing of the
 * person's (the Recent list, recent-task-touch.ts). A throwaway server ignores it.
 */
export function inSendTestRun<T>(handler: (payload: unknown) => Promise<T>): (payload: unknown) => Promise<T> {
  return async (payload) => {
    const raw = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>).testRun : undefined
    const label = raw !== undefined && await testRunMarkingEnabled() ? parseTestRunLabel(raw) : undefined
    if (!label) return handler(payload)
    let open = true
    try { return await withTestRun(label, () => handler(payload), () => open) } finally { open = false }
  }
}
