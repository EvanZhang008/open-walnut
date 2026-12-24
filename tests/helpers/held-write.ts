/**
 * One write kept running inside a real server until the test lets it go: startServer's `beforeRoutes`
 * stops a request that carries `x-test-hold` before its route runs.
 */
import type { RequestHandler } from 'express'

export function heldWrite() {
  let arrived!: () => void
  let go!: () => void
  const reached = new Promise<void>((r) => { arrived = r })
  const released = new Promise<void>((r) => { go = r })
  const beforeRoutes: RequestHandler = (req, _res, next) => {
    if (!req.headers['x-test-hold']) { next(); return }
    arrived()
    void released.then(() => next())
  }
  return { beforeRoutes, reached, release: () => go() }
}

/** `fetch` with a JSON answer. */
export async function answerOf(url: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, any> }> {
  const r = await fetch(url, init)
  return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, any> }
}
