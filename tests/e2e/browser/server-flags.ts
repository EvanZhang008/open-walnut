/**
 * Experimental flags set on the shared test server, and put back exactly as they were.
 *
 * GET /api/config answers `{ config: { experimental } }`, and a PUT of `experimental` merges flag by
 * flag (src/core/config-section-write.ts): a flag is removed only when sent as `null`. A spec that
 * read the flags off the top level of the answer got `{}`, and "put back" `{}`, which changed
 * nothing: threads-turn-end-still left every_experiment on for every spec after it on the fixture
 * (2026-11-26, CI 45784774186: quiet_rail took Routines off the rail, and the trigger-pause and
 * trigger-time-limit specs waited on its rail link until their test timeout).
 *
 * A flag that only chooses what the page draws belongs on the page instead (page-flags.ts).
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { withoutRunMark } from '../../../src/core/experimental'
import { holderId, holdWhenFree, longestHolder, releaseHolds, waitBound, withServerHolds, type Hold } from './server-holds'

/**
 * Production's switches under which his chat message is held as chat until a line of the session's takes
 * it (src/core/org/thread-one-matter.ts chatFirstInForce). Off, as on a bare fixture, each chat message
 * is a card of its own at once: a spec about what his chat does to his cards holds these.
 */
export const HELD_CHAT = { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true } as const

/**
 * The server's experimental flags as stored (a flag never set is absent). The fixture itself turns
 * Threads on where its config chose nothing (test-server.ts WALNUT_EXPERIMENTS_ON), and says so with a
 * mark beside it; that is no stored choice. Put back as one it turned the whole Threads set on for every
 * spec after it on that server (2026-12-24: after thread-send-click-focus, voice-compose-everywhere and
 * threads-pop-up met grouped, boxed cards).
 */
export async function readServerFlags(request: APIRequestContext): Promise<Record<string, boolean>> {
  const res = await request.get('/api/config')
  expect(res.ok(), await res.text()).toBe(true)
  return { ...withoutRunMark(((await res.json()) as { config?: { experimental?: Record<string, boolean> } }).config?.experimental) }
}

/** Puts back the flags a setServerFlags call moved; pass the request of the hook it runs in. */
export type RestoreServerFlags = (request: APIRequestContext) => Promise<void>

/**
 * The flags a spec moves on the server, over any number of writes, each put back after it exactly as
 * it was before the first write that moved it: its old value, or `null` (removed) when it was never set.
 * A "put back" of a map read before cannot do that: config writes merge, so a flag the spec added stays
 * on (2026-11-26: resize-observer-loop.webkit put back the map it read and left every_experiment and
 * chat_glass_edges on for every WebKit spec after it). Pass each call the request of the hook it runs in.
 */
export interface ServerFlags {
  set(request: APIRequestContext, flags: Record<string, boolean>): Promise<void>
  restore(request: APIRequestContext): Promise<void>
}

export function serverFlags(): ServerFlags {
  let was: Record<string, boolean | null> = {}
  return {
    async set(request, flags) {
      const now = await readServerFlags(request)
      for (const k of Object.keys(flags)) if (!(k in was)) was[k] = k in now ? now[k] : null
      const res = await request.put('/api/config', { data: { experimental: flags } })
      expect(res.ok(), await res.text()).toBe(true)
    },
    async restore(request) {
      if (Object.keys(was).length === 0) return
      const put = await request.put('/api/config', { data: { experimental: was } })
      expect(put.ok(), await put.text()).toBe(true)
      was = {}
    },
  }
}

/**
 * Sets `flags` on the server and returns the write that puts each of them back (serverFlags above).
 * The restore takes its own request: a beforeAll's `request` cannot be used again in afterAll.
 */
export async function setServerFlags(request: APIRequestContext, flags: Record<string, boolean>): Promise<RestoreServerFlags> {
  const ledger = serverFlags()
  await ledger.set(request, flags)
  return (later) => ledger.restore(later)
}

/**
 * Flags the server itself acts on that several spec files need set the same way at the same time
 * (the move route's threads_layers gate, say), held rather than set: the first holder sets them and
 * records what each was, the last to let go puts that back. A spec that put back what it set while
 * another still needed it took the other's switch away mid-test (2026-12-02: thread-layers-auto's
 * afterAll turned threads_layers and brief_off off under thread-layers' 800-wide walk). The holders
 * are worker processes on one machine, so the count is a file per fixture server under a lock
 * (server-holds.ts); a holder whose process is gone is dropped.
 *
 * A spec that wants a flag another running spec holds the other way waits for that hold to end, then
 * takes all of its flags at once (server-holds.ts holdWhenFree); it threw at once before, and on CI,
 * where which files overlap is chance, that failed tests that had no defect (2026-12-10: 8 on one run
 * of main). The wait gives up after the longest CI time of a spec file that holds flags, ten minutes at
 * most (holdBound), and lengthens the calling hook's own time by as much, so no caller needs a timeout of
 * its own. Only a file's FIRST hold waits: a worker that already holds flags fails at once on a conflict,
 * as before, so take all of a file's flags in one call.
 */
export async function holdServerFlags(request: APIRequestContext, walnutHome: string, flags: Record<string, boolean>): Promise<RestoreServerFlags> {
  const me = holderId(Math.random().toString(36).slice(2, 10))
  // Each write happens under the lock, so a holder arriving meanwhile never records a value on its way.
  await holdWhenFree<boolean>('flag', walnutHome, me, flags, {
    read: () => readServerFlags(request),
    write: async () => {
      const res = await request.put('/api/config', { data: { experimental: flags } })
      expect(res.ok(), await res.text()).toBe(true)
    },
    bound: holdBound,
    say: (line) => console.log(line),
    willWait: lengthenHook,
  })
  return (later) => withFlagHolds(walnutHome, async (holds) => {
    const back = releaseHolds(holds, Object.keys(flags), me)
    if (!Object.keys(back).length) return
    const put = await later.put('/api/config', { data: { experimental: back } })
    expect(put.ok(), await put.text()).toBe(true)
  })
}

/**
 * How long a call may wait: the longest CI time of a spec file that calls holdServerFlags, capped
 * (server-holds.ts waitBound: ten minutes, and a quarter of the run's global timeout when it has one).
 */
function holdBound(): { ms: number; why: string } {
  const dir = path.dirname(fileURLToPath(import.meta.url))
  let globalTimeout = 0
  try { globalTimeout = test.info().config.globalTimeout } catch { /* not inside a test or hook */ }
  return waitBound(longestHolder(dir, path.join(dir, 'ci-spec-times.json'), /\bholdServerFlags\(/), globalTimeout)
}

/** The hook (or test) that waits gets `ms` more of its own time; outside a test there is none to lengthen. */
function lengthenHook(ms: number): void {
  try {
    const info = test.info()
    if (info.timeout > 0) info.setTimeout(info.timeout + ms)
  } catch { /* not inside a test or hook */ }
}

/** This fixture server's flag holds (server-holds.ts). */
const withFlagHolds = <T>(walnutHome: string, fn: (holds: Record<string, Hold<boolean>>) => Promise<T>): Promise<T> =>
  withServerHolds<boolean, T>('flag', walnutHome, fn)
