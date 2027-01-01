/**
 * What the walks of a page that moves itself to a newer build share (hidden-page-moves-itself.spec.ts,
 * grey-opens-fold-after-reload.spec.ts): a page hidden on demand over a fake clock, a server that names another
 * build, the switch, and the ten minutes the page waits for (web/src/utils/self-move.ts). Call `hidesOnDemand` before the first load.
 */
import { expect, type Page } from '@playwright/test'

export const MIN = 60_000

/** What a page said of moving itself, for the words of a walk that fails. */
const said = new WeakMap<Page, string[]>()

/** The clock is the walk's, and the page is hidden as `setHidden` says, on every load of this tab. */
export async function hidesOnDemand(page: Page): Promise<void> {
  const own: string[] = []
  said.set(page, own)
  page.on('console', (m) => { if (/newer build|build served/.test(m.text())) own.push(m.text()) })
  await page.clock.install()
  await page.addInitScript(() => {
    // A page that is being left is hidden to its own last listeners, as the browser has it.
    let left = false
    window.addEventListener('pagehide', () => { left = true }, { capture: true })
    window.addEventListener('pageshow', () => { left = false }, { capture: true })
    const hidden = () => { try { return left || sessionStorage.getItem('pw-hidden') === '1' } catch { return left } }
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (hidden() ? 'hidden' : 'visible') })
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: hidden })
    // A hidden tab draws nothing: its frames and what its observers saw wait until it is shown.
    let waiting: Array<() => void> = []
    ;(window as unknown as { pwShown?: () => void }).pwShown = () => { for (const run of waiting.splice(0)) run() }
    const frame = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window)
    const held = new Map<number, FrameRequestCallback>()
    let next = -1
    window.requestAnimationFrame = (cb) => {
      if (!hidden()) return frame(cb)
      const id = next--
      held.set(id, cb)
      waiting.push(() => { const run = held.get(id); if (held.delete(id)) frame(run!) })
      return id
    }
    window.cancelAnimationFrame = (id) => { if (!held.delete(id)) cancel(id) }
    const later = <C extends (...args: never[]) => void>(cb: C) => ((...args: Parameters<C>) => { if (hidden()) waiting.push(() => cb(...args)); else cb(...args) }) as C
    const Resize = window.ResizeObserver, Sight = window.IntersectionObserver
    window.ResizeObserver = class extends Resize { constructor(cb: ResizeObserverCallback) { super(later(cb)) } }
    window.IntersectionObserver = class extends Sight { constructor(cb: IntersectionObserverCallback, o?: IntersectionObserverInit) { super(later(cb), o) } }
  })
}

/**
 * The server names another build than the page runs, and the one the returned function is given from then on. After preparePage: of two routes for the config the later one answers, so this one carries the page's flags too.
 * The switch in the same answer (src/web/self-move-switch.ts) is on for this page alone, or with `switchAt: 'server'` the server's own, which is every walk's.
 */
export async function serveAnotherBuild(page: Page, flags: Record<string, boolean>, { switchAt = 'page' }: { switchAt?: 'page' | 'server' } = {}): Promise<(bundle: string) => void> {
  let bundle = 'another-build'
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    try {
      const response = await route.fetch()
      const body = await response.json() as { config?: { experimental?: Record<string, boolean> } }
      await route.fulfill({ response, json: { ...body, config: { ...body.config, experimental: { ...body.config?.experimental, ...flags } }, webAssets: { bundle }, ...(switchAt === 'page' ? { selfMove: 'on' } : {}) } })
    } catch (e) { if (!/closed|disposed/.test(String(e))) throw e }
  })
  return (next) => { bundle = next }
}

/** Time goes by on a machine that is awake: minute by minute. A clock that jumps is one that slept, and what a page waited until then begins again. */
export async function timePasses(page: Page, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= MIN) await page.clock.fastForward(Math.min(MIN, left))
}

export const setHidden = (page: Page, hidden: boolean): Promise<void> => page.evaluate((h) => {
  if (h) sessionStorage.setItem('pw-hidden', '1'); else sessionStorage.removeItem('pw-hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  if (!h) (window as unknown as { pwShown: () => void }).pwShown()
}, hidden)

/** This load of the page is the one the walk began on. */
export const markFirstPage = (page: Page): Promise<void> => page.evaluate(() => { (window as unknown as { firstPage?: boolean }).firstPage = true })
export const isFirstPage = (page: Page): Promise<boolean> => page.evaluate(() => (window as unknown as { firstPage?: boolean }).firstPage === true).catch(() => false)

/** The page finds the other build by its own ten minute check, in view. `lines`: what its console said. */
export async function findsTheBuild(page: Page, lines: readonly string[]): Promise<void> {
  await page.clock.fastForward(10 * MIN)
  await expect.poll(() => lines.some((l) => l.includes('server serves a newer build than this tab runs')), { timeout: 20_000 }).toBe(true)
}

export async function movesItself(page: Page): Promise<void> {
  await setHidden(page, true)
  await timePasses(page, 10 * MIN + 1_000)
  await expect.poll(async () => ((await isFirstPage(page)) ? said.get(page)!.slice(-3).join(' | ') || 'it said nothing' : 'moved'), { timeout: 30_000, message: 'the hidden page moved itself' }).toBe('moved')
  await page.waitForLoadState('load')
  // Longer than any hold of the list or the chat: they end before he is back.
  await page.clock.runFor(30_000)
}
