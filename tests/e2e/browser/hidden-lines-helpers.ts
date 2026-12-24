/**
 * The developer switch "Show lines Walnut hides" (`ui.show_hidden_lines`, web/src/hooks/useShowHiddenLines.ts)
 * pinned for one page: its config read says the switch is `on` (undefined: unset) and, when given,
 * the server's `installDir`; its config writes go nowhere, so the shared fixture server's setting
 * never changes. Used by session-hidden-lines.spec.ts and hidden-card-lines.spec.ts.
 *
 * serveRawReplies: the chat's raw read (`raw=1`, experiment chat_hidden_parts) for one page, used by
 * chat-hidden-parts.spec.ts and chat-card-lines-never-drawn.spec.ts.
 */
import type { Page } from '@playwright/test'
import { MOCK_SESSION_ID } from './mock-session-harness'

export async function pinHiddenLines(page: Page, on: boolean | undefined, installDir?: string | null): Promise<void> {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
      return
    }
    // A read still out when the test ends: the page is gone, nothing to answer (as page-flags.ts).
    const res = await route.fetch().catch(() => null)
    if (!res) return
    const body = await res.json().catch(() => ({ config: {} })) as { config: { ui?: Record<string, unknown> }; installDir?: string | null }
    const ui = { ...(body.config.ui ?? {}) }
    if (on === undefined) delete ui.show_hidden_lines; else ui.show_hidden_lines = on
    body.config.ui = ui
    if (installDir !== undefined) body.installDir = installDir
    await route.fulfill({ response: res, json: body }).catch(() => {})
  })
}

/**
 * The raw read of the mocked session: the same rows, each reply whole in `rawText` where `written`
 * holds it, and a row's `asides`, as src/web/routes/raw-text-json.ts serves them. `hold.wait`: a read
 * waits for it. The chat's saved first screen answers at once and as it was saved before hidden parts came on (no
 * lines): the chat shows its rows from it while the whole read, which brings the replies as written, is out.
 * Gives the raw reads' query strings, in order, that screen's not among them. `newest`: the whole read reaches
 * only that many rows from the end (a long transcript); the page before them holds the rest.
 */
export async function serveRawReplies(page: Page, rows: readonly unknown[], written: Record<string, string>, hold: { wait?: Promise<void> } = {}, asides: Record<string, unknown[]> = {}, newest?: number): Promise<string[]> {
  const rawReads: string[] = []
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    const raw = url.searchParams.get('raw') === '1' && url.searchParams.get('source') !== 'streams'
    const older = url.searchParams.get('before') !== null
    const since = url.searchParams.get('since')
    if (newest !== undefined && since !== null) return route.fulfill({ json: { messages: [], cursor: Number(since), delta: true } })
    const cut = newest === undefined ? undefined : rows.length - newest
    if (!raw && cut === undefined) return route.fallback()
    const part = cut === undefined ? rows : older ? rows.slice(0, cut) : rows.slice(cut)
    const more = cut === undefined ? {} : older ? { reachedStart: true } : { windowed: true }
    if (!raw) return route.fulfill({ json: { messages: part, cursor: part.length, delta: false, ...more } })
    rawReads.push(url.search)
    await hold.wait
    const tail = Number(url.searchParams.get('tail') ?? rows.length)
    const messages = (part as { msgId?: string }[]).slice(older ? 0 : -tail).map((r) => ({
      ...r,
      ...(r.msgId && written[r.msgId] ? { rawText: written[r.msgId] } : {}),
      ...(r.msgId && asides[r.msgId] ? { asides: asides[r.msgId] } : {}),
    }))
    await route.fulfill({ json: { messages, cursor: part.length, delta: false, ...more } })
  })
  return rawReads
}
