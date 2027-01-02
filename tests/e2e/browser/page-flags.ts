/**
 * Experimental flags pinned on one page, never set on the shared test server.
 *
 * The flags are the server's own config, and specs in other workers set and put back their own
 * meanwhile: a spec that turned ack_means_known on for its whole run made thread-groups-folds'
 * Closed card land in Acknowledged (2026-11-25), and one putting the groups back took them off
 * another's rail. A flag that only chooses what the page draws is pinned on the page's config reads
 * instead; only a flag the server itself acts on is set there (server-flags.ts holdServerFlags).
 *
 * A spec that turns a pinned flag over while its page is open (`set`) tells only that page, the way
 * the server tells every page when Settings changes one: a `config:changed` on the page's own socket,
 * so it reads its flags again. A server write to do that turned the switch for every other spec's page
 * too (2026-12-02: thread-layers-auto turned threads_layers_auto off and on, and at its end
 * threads_layers and brief_off off, under thread-layers' 800-wide walk, whose rows went away mid-test).
 */
import type { BrowserContext, Page } from '@playwright/test'
import { LIGHT_RUN_FLAGS } from './light-run'
import { THREADS_BY_RUN } from '../../../src/core/experimental'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'

export interface PageFlags {
  /** Turns these flags over on this page only (each page of a pinned context), at once: it reads its flags again. */
  set(flags: Record<string, boolean>): Promise<void>
}

/**
 * The switches of daily use for one page, `more` on beside them. The test server marks its own Threads (THREADS_BY_RUN),
 * and a page that reads the mark draws the cards of a Walnut nobody has: with it gone the whole Threads set is on
 * (2026-12-29: a card with nothing to press above a chat, in daily use alone, passed every spec of that card).
 */
export const dailyPageFlags = (more: readonly string[] = []): Record<string, boolean> => ({ ...LIVE_THREADS_FLAGS, [THREADS_BY_RUN]: false, ...Object.fromEntries(more.map((f) => [f, true])) })

/**
 * Pins `flags` (names pinned on, or each flag's value) and `off` off on the page, whatever the server's config says (every_experiment included). Register BEFORE the first load.
 * `ui`: settings of the page's own `config.ui` pinned in the same read (one route answers the config: a
 * second one registered beside it, hidden-lines-helpers.ts, is never asked once this one answers).
 * A context instead of a page pins every page of it: a pop-out the page opens is a page of its
 * context, and a page's own route never answers for it.
 */
export async function pinPageFlags(page: Page | BrowserContext, flags: readonly string[] | Record<string, boolean>, off: readonly string[] = [], ui: Record<string, unknown> = {}): Promise<PageFlags> {
  const pinned: Record<string, boolean> = { ...LIGHT_RUN_FLAGS, ...(Array.isArray(flags) ? Object.fromEntries(flags.map((f) => [f, true])) : flags), ...Object.fromEntries(off.map((f) => [f, false])) }
  // The page's own socket, for `set` (the app opens one at /ws).
  await page.addInitScript(() => {
    const Original = window.WebSocket
    if ((Original as unknown as { pinnedFlags?: boolean }).pinnedFlags) return
    const Tracked = class extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), location.href).pathname === '/ws') (window as unknown as { __pinnedFlagsWs?: WebSocket }).__pinnedFlagsWs = this
      }
    } as typeof WebSocket
    for (const key of Object.getOwnPropertyNames(Original)) {
      if (!['prototype', 'length', 'name'].includes(key)) {
        try { (Tracked as unknown as Record<string, unknown>)[key] = (Original as unknown as Record<string, unknown>)[key] } catch { /* a read-only static */ }
      }
    }
    ;(Tracked as unknown as { pinnedFlags?: boolean }).pinnedFlags = true
    window.WebSocket = Tracked
  })
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {})
    // A read still out when the test ends (one `set` started, say): the page is gone, nothing to answer.
    const res = await route.fetch().catch(() => null)
    if (!res) return
    const body = await res.json().catch(() => ({})) as { config?: { experimental?: Record<string, boolean>; ui?: Record<string, unknown> } }
    body.config = { ...body.config, experimental: { ...body.config?.experimental, ...pinned }, ...(Object.keys(ui).length ? { ui: { ...body.config?.ui, ...ui } } : {}) }
    await route.fulfill({ response: res, json: body }).catch(() => {})
  })
  return {
    async set(next) {
      Object.assign(pinned, next)
      for (const one of 'pages' in page ? page.pages() : [page]) {
        await one.waitForFunction(() => (window as unknown as { __pinnedFlagsWs?: WebSocket }).__pinnedFlagsWs?.readyState === WebSocket.OPEN)
        await one.evaluate(() => {
          const socket = (window as unknown as { __pinnedFlagsWs: WebSocket }).__pinnedFlagsWs
          socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'config:changed', data: { key: 'experimental' }, seq: Date.now() }) }))
        })
      }
    },
  }
}
