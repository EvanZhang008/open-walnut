/**
 * `p`, or `fallback` once `ms` passed with no answer (or when `p` fails). A leaf module: the
 * agent loop's reads (agent.ts) and every page injection Walnut makes for its own bookkeeping
 * around a step (agent-popups.ts, agent-passkey.ts) use it, so a page that does not answer, or
 * a machine too loaded to run its script soon, never holds the step past its share of the time
 * (2026-12-21: with the Mac at load 270, steps spent 5 to 20 s of their 30 s setting up before
 * they acted, and timed out; tests/core/browser-control/extension-step-prepare.test.ts).
 */
export function within<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p.catch(() => fallback), new Promise<F>((r) => { timer = setTimeout(() => r(fallback), ms) })]).finally(() => clearTimeout(timer))
}
