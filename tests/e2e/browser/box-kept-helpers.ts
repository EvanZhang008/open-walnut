/**
 * Boxes kept across a change of layout: what was on the page with a box, is still on the page and
 * is still drawn by its style, still has a box.
 *
 * 2026-12-19: with a view opened beside a session's chat, an older Chromium left the composer's
 * send group with no layout box at all. Its style still said it draws (not `display: none`, nothing
 * above it hidden), it had no client rect, and nothing could press it. The shape: a wrapper goes
 * from `display: contents` to a box above a query container (`container-type`), something under the
 * container has its style worked out again in the same pass, and the container's other children are
 * left out of the layout until the container's own boxes are built again. Nothing in a page's
 * styles shows it, so a test has to count the boxes.
 *
 * `noteBoxes` before the change, `boxesLost` after it. Elements that never had a box (a part folded
 * shut) are not counted, so the answer is the same in every engine; what the change itself hides
 * (`display: none`, `display: contents`), empties (an inline with nothing in it) or takes off the
 * page is not counted either. `kept` says how many noted elements the answer stands on: a change
 * that draws the page anew keeps none, and then the answer says nothing.
 */
import type { Locator } from '@playwright/test'

export interface BoxesLost {
  /** The noted elements still on the page. */
  kept: number
  /** Of those, the query containers. */
  containersKept: number
  /** The noted elements still on the page and drawn by their style that have no box now (the first 40, by tag and class). */
  lost: string[]
  lostCount: number
}

/** Notes every element under `root` that has a box now. One note per page: a second call replaces the first. */
export async function noteBoxes(root: Locator): Promise<{ boxed: number; containers: number }> {
  return root.evaluate((el) => {
    const boxed = new Set<Element>()
    const containers = new Set<Element>()
    for (const x of [el, ...Array.from(el.querySelectorAll('*'))]) {
      if (x.getClientRects().length === 0) continue
      boxed.add(x)
      const type = getComputedStyle(x).getPropertyValue('container-type')
      if (type && type !== 'normal') containers.add(x)
    }
    ;(window as unknown as { __boxesNoted?: { boxed: Set<Element>; containers: Set<Element> } }).__boxesNoted = { boxed, containers }
    return { boxed: boxed.size, containers: containers.size }
  })
}

/** Of the elements `noteBoxes` noted on this page: how many are still here, and which of them their style draws with no box. */
export async function boxesLost(root: Locator): Promise<BoxesLost> {
  return root.evaluate(() => {
    const noted = (window as unknown as { __boxesNoted?: { boxed: Set<Element>; containers: Set<Element> } }).__boxesNoted
    if (!noted) return { kept: 0, containersKept: 0, lost: [], lostCount: 0 }
    const draws = (x: Element): boolean => {
      if (getComputedStyle(x).display === 'contents') return false
      for (let up: Element | null = x; up; up = up.parentElement) if (getComputedStyle(up).display === 'none') return false
      return true
    }
    // An inline with nothing in it draws no box in any state: one the change emptied is not a lost box.
    const emptyInline = (x: Element): boolean => getComputedStyle(x).display === 'inline' && (x.textContent ?? '') === '' && x.querySelector('img, svg, input, button, video, canvas') === null
    // By tag and its first classes, read from the attribute: an SVG element's `className` is an object, not the words.
    const name = (x: Element): string => [x.tagName.toLowerCase(), ...(x.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 3)].join('.')
    const here = Array.from(noted.boxed).filter((x) => x.isConnected)
    const lost = here.filter((x) => x.getClientRects().length === 0 && draws(x) && !emptyInline(x))
    return { kept: here.length, containersKept: Array.from(noted.containers).filter((x) => x.isConnected).length, lost: lost.slice(0, 40).map(name), lostCount: lost.length }
  })
}
