/**
 * View > Reduce Transparency (toggleReduceGlass in desktop/main.swift): the page without its blur.
 * A sheet put over whatever the page loads, so it works on any version of the console; here it
 * takes effect at once, with no new page process.
 */
import type { WebContents } from 'electron'
import { readState } from './shell-state'

// The page's own origin: Electron cannot take a sheet of the user's origin out again. `:not(#_)` counts as an id.
const CSS = ['', '::before', '::after'].map((part) => `*:not(#_)${part}`).join() + ' { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }'
const sheets = new WeakMap<WebContents, Promise<string>>()

/** A new page has none of the sheets of the one before it. */
export function dressPage(wc: WebContents): void {
  sheets.delete(wc)
  if (readState().reduceGlass) setGlass(wc, true)
}

export function setGlass(wc: WebContents, reduce: boolean): void {
  const there = sheets.get(wc)
  if (reduce && !there) {
    const put = wc.insertCSS(CSS)
    sheets.set(wc, put)
    put.catch(() => { if (sheets.get(wc) === put) sheets.delete(wc) })
  } else if (!reduce && there) {
    sheets.delete(wc)
    void there.then((key) => wc.removeInsertedCSS(key)).catch(() => {})
  }
}
