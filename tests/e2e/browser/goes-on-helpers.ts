/**
 * His next words after a send, by each way words reach the box that holds the focus: keys, an input method that composes
 * its first letter, and words put into it with no key at all (a voice tool, a paste). A key alone never told whether the
 * focus was in a box: the page can catch it and send it on.
 */
import type { Page } from '@playwright/test'

export const WAYS = ['keys', 'composed', 'put in'] as const
export type Way = (typeof WAYS)[number]
/** What the input method makes of "ni" ("you"). */
const COMPOSED = '\u4f60'
/** What the box holds once `words` came by `way`. */
export const wordsBy = (way: Way, words: string) => (way === 'composed' ? COMPOSED : '') + words

export async function goesOn(page: Page, way: Way, words: string): Promise<void> {
  if (way === 'keys') return page.keyboard.type(words, { delay: 30 })
  if (way === 'put in') return page.keyboard.insertText(words)
  const cdp = await page.context().newCDPSession(page)
  for (const text of ['n', 'ni']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  await cdp.send('Input.insertText', { text: COMPOSED })
  await cdp.send('Input.insertText', { text: words })
  await cdp.detach()
}

/** Where every line of words in sight in `roots` stands, read again on each frame from now on (moved). */
export const readsPlaces = (page: Page, roots: string): Promise<void> => page.evaluate((q) => {
  const w = window as unknown as { places?: { stop: boolean; far: Map<string, number>; last: Map<string, number> } }
  if (w.places) w.places.stop = true
  const says = (e: Element) => [...e.childNodes].some((n) => n.nodeType === 3 && !!n.textContent!.trim())
  const seen = (e: Element) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) }
  const all = [...document.querySelectorAll(q)].flatMap((r) => [...r.querySelectorAll('*')]).filter((e) => says(e) && seen(e) && !e.closest('textarea')).map((e, i) => ({ e, name: `${i} ${e.textContent!.trim().slice(0, 40)}`, top: e.getBoundingClientRect().top }))
  const now = { stop: false, far: new Map<string, number>(), last: new Map<string, number>() }
  w.places = now
  const read = () => {
    if (now.stop) return
    for (const { e, name, top } of all) {
      // Out of sight by now: where it last stood says nothing of where it is.
      if (!e.isConnected || !seen(e)) { now.last.delete(name); continue }
      const by = e.getBoundingClientRect().top - top
      now.last.set(name, by)
      if (Math.abs(by) > Math.abs(now.far.get(name) ?? 0)) now.far.set(name, by)
    }
    requestAnimationFrame(read)
  }
  read()
}, roots)
/** What moved more than a pixel since readsPlaces, and how far at most; `rests`: how far each of its lines stands from its place now. */
export const moved = (page: Page, rests = false): Promise<string[]> => page.evaluate((r) => {
  const { far, last } = (window as unknown as { places: { far: Map<string, number>; last: Map<string, number> } }).places
  return [...(r ? last : far)].filter(([, by]) => r || Math.abs(by) > 1).map(([name, by]) => `${name}: ${by.toFixed(1)}`)
}, rests)
/** What lies over the box that holds the focus, at its corners and its middle; out of the window: 'nothing'. */
export const covered = (page: Page): Promise<string[]> => page.evaluate(() => {
  const box = document.activeElement!.closest('.wn-input') ?? document.activeElement!, r = box.getBoundingClientRect()
  const at = [[r.left + 14, r.top + 3], [r.right - 14, r.top + 3], [r.left + 14, r.bottom - 3], [r.right - 14, r.bottom - 3], [(r.left + r.right) / 2, (r.top + r.bottom) / 2]] as const
  return at.map(([x, y]) => document.elementFromPoint(x, y)).filter((e) => !e || !box.contains(e)).map((e) => (e ? `${e.className} ${e.textContent!.trim().slice(0, 40)}` : 'nothing'))
})
