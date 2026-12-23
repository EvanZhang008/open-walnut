/**
 * Why a window loaded a whole page: one line in desktop.log for each (`page_load`), whoever asked.
 * A console that stays open should have none, so every one of them has a name.
 */
import type { WebContents } from 'electron'
import { log } from './shell-state'

const reasons = new WeakMap<WebContents, string>()

/** Said right before the load. The first word stands: what comes of a page that ended is not the reason. */
export function because(wc: WebContents, why: string): void {
  if (!reasons.has(wc)) reasons.set(wc, why)
}

export function noteLoads(wc: WebContents, window: string): void {
  let loads = 0
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return
    // `page`: a link in it, or its own reload (the page's log says which: stale-assets, sign-in, a crash card).
    log('page_load', { window, why: reasons.get(wc) ?? 'page', nth: ++loads })
    reasons.delete(wc)
  })
}
