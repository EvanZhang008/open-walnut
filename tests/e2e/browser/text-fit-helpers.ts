/**
 * Measures the one truncation rule on a live page (standard.md, "Text that does not fit"; the
 * shared utilities are web/src/styles/text-fit.css). A title, name, subject or summary is cut when
 * an ellipsis or a line clamp hides part of it; metadata may cut, a title never.
 *
 * 2026-11-21, the UI audit on the user's own data: task titles, Org names and notification titles
 * lost the words that tell items apart while the icons and times beside them kept their room.
 */
import type { Page } from '@playwright/test'

/** Same pattern as tests/web/ui-standard-scan.ts TITLE_CLASS. */
export const TITLE_CLASS_SOURCE = '(^|-)(title|name|subject|summary|heading|headline)$'

export interface CutTitle {
  scope: string
  className: string
  text: string
  /** Share of the text's width (or height, for a clamp) that is hidden, 0..1. */
  hidden: number
  /** A metadata sibling in the same row is shown in full while the title is cut. */
  metaKeptRoom: boolean
}

/**
 * Every visible element inside `scopes` whose own class names a title and whose text is cut.
 * Elements inside `[data-text-fit="skip"]` (or matching `skip`) are left out.
 */
export async function findCutTitles(page: Page, scopes: string[], skip: string[] = []): Promise<CutTitle[]> {
  return page.evaluate(({ scopes, skip, source }) => {
    const re = new RegExp(source)
    const out: CutTitle[] = []
    const seen = new Set<Element>()
    const isTitle = (el: Element) => [...el.classList].some((c) => re.test(c))
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) return false
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false
      const s = getComputedStyle(el)
      return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0
    }
    const cutOf = (el: HTMLElement) => {
      const s = getComputedStyle(el)
      const clamp = s.getPropertyValue('-webkit-line-clamp')
      if (clamp && clamp !== 'none' && el.scrollHeight > el.clientHeight + 2) return 1 - el.clientHeight / el.scrollHeight
      if (s.textOverflow === 'ellipsis' && s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) return 1 - el.clientWidth / el.scrollWidth
      return 0
    }
    for (const scopeSel of scopes) {
      for (const scope of document.querySelectorAll(scopeSel)) {
        for (const el of scope.querySelectorAll<HTMLElement>('[class]')) {
          if (seen.has(el) || !isTitle(el) || !visible(el)) continue
          if (el.closest('[data-text-fit="skip"], [data-peek-open], [data-peek-placeholder]')) continue
          if (skip.some((s) => el.matches(s) || el.closest(s))) continue
          seen.add(el)
          // A title is cut by itself or by the box that holds only its text.
          let hidden = cutOf(el)
          const parent = el.parentElement
          if (!hidden && parent && parent.childElementCount === 1 && !isTitle(parent)) hidden = cutOf(parent)
          // Or by an ancestor that clips sideways: the text's box runs past the clipping box.
          if (!hidden) {
            const r = el.getBoundingClientRect()
            for (let a = el.parentElement; a && a !== scope.parentElement; a = a.parentElement) {
              const s = getComputedStyle(a)
              if (s.overflowX === 'visible') continue
              const b = a.getBoundingClientRect()
              const over = Math.max(0, r.right - b.right) + Math.max(0, b.left - r.left)
              if (over > 1) { hidden = over / r.width; break }
            }
          }
          if (!hidden) continue
          const row = el.closest('[data-peek-row]') ?? parent
          const metaKeptRoom = !!row && [...row.querySelectorAll<HTMLElement>('*')].some((m) => m !== el && !el.contains(m) && !m.contains(el) && !isTitle(m) && (m.textContent ?? '').trim().length > 2 && m.childElementCount === 0 && visible(m) && cutOf(m) === 0)
          out.push({ scope: scopeSel, className: el.className, text: (el.textContent ?? '').trim().slice(0, 120), hidden: Math.round(hidden * 100) / 100, metaKeptRoom })
        }
      }
    }
    return out
  }, { scopes, skip, source: TITLE_CLASS_SOURCE })
}

export interface SpilledTitle {
  scope: string
  className: string
  /** The first class of the row the title leaves. */
  row: string
  /** How far the title's box runs past the row's, in px. */
  spill: number
}

/**
 * Every visible title inside `scopes` that is drawn outside a box it stands in: the row did not
 * grow with its wrapped title (a floor height in a column flex box that ran out of room, or a
 * fixed height), so its other lines are drawn over the next row.
 *
 * 2026-12-13: Home's Recent tab in a narrow panel. Its list is a column flex box that scrolls;
 * each card has a 27 px floor and could shrink, so every card went back to 27 px and titles on
 * two or three lines were drawn over the rows under them.
 *
 * Two ways a title shows it. Its box runs past a box it stands in (a row that centres its parts
 * keeps the title's box whole): the walk goes up from the title and stops at the first box that
 * clips or scrolls (a title scrolled out of view is not spilled) or that is taken out of the flow.
 * Or its words run past its own box (a row that stretches its parts cuts the title's box to the
 * row's height and the words hang out of it). Half a line (6 px) is the least that counts: a tight
 * line-height lets a glyph box pass its line by a pixel or two.
 */
export async function findSpilledTitles(page: Page, scopes: string[], skip: string[] = []): Promise<SpilledTitle[]> {
  return page.evaluate(({ scopes, skip, source }) => {
    const re = new RegExp(source)
    const out: SpilledTitle[] = []
    const seen = new Set<Element>()
    const isTitle = (el: Element) => [...el.classList].some((c) => re.test(c))
    for (const scopeSel of scopes) {
      for (const scope of document.querySelectorAll(scopeSel)) {
        for (const el of scope.querySelectorAll<HTMLElement>('[class]')) {
          if (seen.has(el) || !isTitle(el)) continue
          const r = el.getBoundingClientRect()
          if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue
          const own = getComputedStyle(el)
          if (own.visibility === 'hidden' || own.position === 'absolute' || own.position === 'fixed') continue
          if (el.closest('[data-text-fit="skip"], [data-peek-open], [data-peek-placeholder]')) continue
          if (skip.some((s) => el.matches(s) || el.closest(s))) continue
          seen.add(el)
          const row = (a: Element | null) => a?.className.split(' ')[0] || a?.tagName.toLowerCase() || ''
          // Its words past its own box: a box (an inline has no height of its own) that does not clip.
          const hang = el.clientHeight > 0 && own.overflowY === 'visible' ? el.scrollHeight - el.clientHeight : 0
          if (hang > 6) { out.push({ scope: scopeSel, className: el.className, row: row(el.parentElement), spill: Math.round(hang) }); continue }
          for (let a = el.parentElement; a && a !== scope.parentElement; a = a.parentElement) {
            const s = getComputedStyle(a)
            if (s.overflowY !== 'visible' || s.position === 'absolute' || s.position === 'fixed') break
            if (s.display === 'inline' || s.display === 'contents') continue
            const b = a.getBoundingClientRect()
            const spill = Math.max(0, r.bottom - b.bottom) + Math.max(0, b.top - r.top)
            if (spill > 6) { out.push({ scope: scopeSel, className: el.className, row: row(a), spill: Math.round(spill) }); break }
          }
        }
      }
    }
    return out
  }, { scopes, skip, source: TITLE_CLASS_SOURCE })
}

/** The failing ones: cut while a metadata sibling kept its room, or any part of it hidden. */
export function violations(found: CutTitle[], maxHidden = 0): CutTitle[] {
  return found.filter((f) => f.metaKeptRoom || f.hidden > maxHidden)
}
