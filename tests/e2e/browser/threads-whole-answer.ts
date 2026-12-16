/**
 * The real server's whole Threads list for a page route that rewrites it (adds, changes or drops threads).
 *
 * The page sends `?known=<digest>` of the list it holds, and the server answers `{ unchanged: true }` when
 * its own list has the same bytes (src/web/routes/threads-known-digest.ts); the page then draws the list
 * it holds. A route that rewrites the answer changes what the page holds but not what the server holds,
 * so a rewrite that changes over the test (a press filed, a thread closed) was never drawn: the server's
 * part had not changed (2026-12-16: an old card's Choose never left once its stay ended). Fetched without
 * `known`, the server answers whole every time, and the route's rewrite is what the page reads.
 * Guard: tests/web/threads-route-whole-answer-guard.test.ts.
 */
import type { APIResponse, Route } from '@playwright/test'

export function fetchWholeThreads(route: Route): Promise<APIResponse> {
  const url = new URL(route.request().url())
  url.searchParams.delete('known')
  return route.fetch({ url: url.toString() })
}
