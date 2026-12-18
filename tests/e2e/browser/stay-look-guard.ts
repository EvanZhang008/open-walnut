/**
 * The guard over every greyed card a walk draws (the 2026-12-11 03:10Z amendment): installed in the page
 * before it loads, it reads ten times a second each card greyed whole ([data-ack-stay]) and each greyed box
 * ([data-ack-stay-box]) and notes a fault when
 *  - a key in sight in it looks pressable: its ground or words are not the family's off look (a key of
 *    the same classes, aria-disabled, drawn outside any card: buttons.css), or it is not marked off;
 *  - it leaves an empty gap: the card's box runs on more than GAP_PX below the last thing drawn in it;
 *  - a greyed box of any kind (an entry, a decision, an approval: [data-ack-stay-box], or a box [data-entry] or
 *    an approval held in a card greyed whole) holding the stay's label, in its flow or drawn at his press over
 *    it, runs on more than BOX_GAP_PX below the last thing drawn in it, where a hidden key counts as drawn only
 *    where the label stands over it (QA 1215e item 4: an approval's hidden "Approve, and stop asking me" left
 *    37 px under "Approved", which the card's foot never showed);
 *  - a label of a list that keeps the stay's keys in sight stands in no root that holds a slot for it
 *    (`data-stay-rootless`: drawn at his press it would have nowhere to go);
 *  - once its stay ended (the card let go, or live again) and no copy is leaving, its list shows no
 *    card for LIST_BLANK_MS while scrolled off its start, or is scrolled past the end of its content
 *    (2026-12-11, r15: at 390 px, 7 s after his Follow up's stay let the card go, the list showed only
 *    the room kept below it). Read for STAY_END_WATCH_MS after each stay's end.
 * The stay's own keys (.thread-ack-stay-key: Undo, Reopen, Clear all), the "Moved to" link of a copy and a key marked live ([data-stay-live])
 * are the keys that work, and are left out. A spec calls armStayLookGuard in its beforeEach and
 * expectNoStayLookFaults in its afterEach, so every press it walks is read. The text a greyed card shows
 * is the live row's: the spec's own cases hold that (news during a stay drawn into the card).
 */
import { expect, type Page } from '@playwright/test'

/** More empty room than this below the last drawn thing of a greyed card is a gap. */
export const GAP_PX = 24
/** More empty room than this inside a greyed box, below the last drawn thing, its label's included: a blank under the label. */
export const BOX_GAP_PX = 12
/** A list after a stay's end showing no card this long (or scrolled past its content) is blank. */
export const LIST_BLANK_MS = 1_000
/** How long after a stay's end its list is read for a blank view. */
export const STAY_END_WATCH_MS = 12_000

/**
 * The rows a list's blank check counts as a card in view: every row a Threads screen draws, the Threads
 * list's (a card, a card still coming, a folded row, a move note) and the new Threads screen's (a thread in
 * its group, holding its request cards: OrgRequestView.tsx). A row kind left out reads a list that shows it
 * as blank (2026-12-17: once the new screen's root clipped instead of scrolling, its pane's scroller was the
 * list read, and its request cards in view counted as none). tests/web/stay-look-guard-rows.test.ts holds
 * this list to every row the product reads a list's place by (threads-search-place.ts LIST_PLACE_ROWS).
 */
export const LIST_ROWS = '[data-testid="org-thread"], [data-testid="org-thread-soon"], [data-testid="org-thread-folded"], [data-testid="org-thread-move-note"], [data-testid="org-request-thread"]'
/** The groups whose foot ends a list's content: the Threads list's and the new screen's. */
export const LIST_GROUPS = '[data-testid="org-thread-group"], [data-testid="org-request-group"]'

export async function armStayLookGuard(page: Page): Promise<void> {
  await page.addInitScript(guardOver, GUARD_ARGS)
}

/** The guard over a page already drawn (its own check: a still page of invented cards, no load to arm it before). */
export async function armStayLookGuardNow(page: Page): Promise<void> {
  await page.evaluate(guardOver, GUARD_ARGS)
}

const GUARD_ARGS = { gap: GAP_PX, boxGap: BOX_GAP_PX, blankMs: LIST_BLANK_MS, watchMs: STAY_END_WATCH_MS, rows: LIST_ROWS, groups: LIST_GROUPS }

/** The guard itself, run in the page. */
function guardOver({ gap, boxGap, blankMs, watchMs, rows, groups }: typeof GUARD_ARGS): void {
  const w = window as unknown as { __stayFaults?: string[] }
  w.__stayFaults = []
  const seen = new Set<string>()
  const note = (s: string) => { if (seen.has(s) || seen.size > 200) return; seen.add(s); w.__stayFaults!.push(s) }
  const probes = new Map<string, { bg: string; color: string }>()
  let box: HTMLElement | null = null
  const offLook = (cls: string): { bg: string; color: string } => {
    const had = probes.get(cls)
    if (had) return had
    if (!box) { box = document.createElement('div'); box.setAttribute('aria-hidden', 'true'); box.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden'; document.body.append(box) }
    const b = document.createElement('button')
    b.type = 'button'
    b.className = cls
    b.setAttribute('aria-disabled', 'true')
    b.textContent = 'Probe'
    box.append(b)
    const cs = getComputedStyle(b)
    const look = { bg: cs.backgroundColor, color: cs.color }
    b.remove()
    probes.set(cls, look)
    return look
  }
  const shown = (el: Element): boolean => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && (!('checkVisibility' in el) || (el as HTMLElement).checkVisibility({ visibilityProperty: true, opacityProperty: false } as never))
  }
  const nameOf = (card: Element): string => card.closest('[data-thread-id]')?.getAttribute('data-thread-id') ?? card.querySelector('[data-thread-id]')?.getAttribute('data-thread-id') ?? card.getAttribute('data-testid') ?? 'card'
  // The list each greyed card stands in (its scroll box), read after its stay ends.
  const scrollBoxOf = (el: Element): HTMLElement | null => {
    for (let s = el.parentElement; s; s = s.parentElement) if (/auto|scroll/.test(getComputedStyle(s).overflowY)) return s
    return null
  }
  // A greyed box holding the stay's label (in it, or the card's drawn at his press over it): the room under its last
  // drawn thing. A hidden part counts as drawn only where the label stands over it (its rows overlap the label's).
  const readBox = (b: HTMLElement) => {
    const r = b.getBoundingClientRect()
    if (r.height <= 0 || r.width <= 0) return
    const labels = Array.from(b.querySelectorAll<HTMLElement>('.thread-ack-stay-label'))
    const host = b.parentElement?.closest('[data-ack-stay]')
    const pressed = host?.querySelector<HTMLElement>(':scope > .thread-ack-stay-label[data-at-press]')
    if (pressed) { const p = pressed.getBoundingClientRect(); if (p.height > 0 && p.top >= r.top - 0.5 && p.bottom <= r.bottom + 0.5) labels.push(pressed) }
    const drawn = labels.map((l) => l.getBoundingClientRect()).filter((l) => l.height > 0 && l.width > 0)
    if (!drawn.length) return
    const top = Math.min(...drawn.map((l) => l.top))
    let bottom = Math.max(...drawn.map((l) => l.bottom))
    for (const el of Array.from(b.querySelectorAll('*'))) {
      if (el.closest('.thread-ack-stay-label')) continue
      const er = el.getBoundingClientRect()
      if (er.height <= 0 || er.width <= 0) continue
      if (getComputedStyle(el).visibility === 'hidden' && !(er.bottom > top + 0.5 && er.top < bottom - 0.5)) continue
      bottom = Math.max(bottom, er.bottom)
    }
    const cs = getComputedStyle(b)
    const empty = r.bottom - (parseFloat(cs.borderBottomWidth) || 0) - (parseFloat(cs.paddingBottom) || 0) - bottom
    if (empty > boxGap) note(`empty gap of ${Math.round(empty)} px under the last thing drawn in a greyed box (${b.getAttribute('data-testid') ?? b.className}) of card ${nameOf(b)}`)
  }
  let stays = new Map<Element, HTMLElement | null>()
  const ended = new Map<HTMLElement, { at: number; blank: number | null }>()
  const readEnded = (now: number) => {
    for (const [list, w] of ended) {
      if (now - w.at > watchMs || !list.isConnected) { ended.delete(list); continue }
      if (list.clientHeight <= 0 || list.querySelector('[data-leaving]')) { w.blank = null; continue }
      const v = list.getBoundingClientRect()
      const drawnRows = Array.from(list.querySelectorAll(rows)).map((r) => r.getBoundingClientRect()).filter((r) => r.height > 0 && r.width > 0)
      if (!drawnRows.length) { w.blank = null; continue }
      const end = Math.max(...drawnRows.map((r) => r.bottom), ...Array.from(list.querySelectorAll(groups)).map((g) => g.getBoundingClientRect().bottom))
      const inView = drawnRows.some((r) => Math.min(r.bottom, v.bottom) - Math.max(r.top, v.top) >= Math.min(12, r.height))
      const past = end <= v.top + 1
      const bad = past || (!inView && list.scrollTop > 0)
      if (!bad) { w.blank = null; continue }
      w.blank ??= now
      if (now - w.blank < blankMs) continue
      const pad = parseFloat(getComputedStyle(list).paddingBottom) || 0
      note(`list ${past ? 'scrolled past its content' : 'shows no card'} ${Math.round(w.blank - w.at)} ms after a stay ended (its copy gone): scrollTop ${Math.round(list.scrollTop)}, range ${list.scrollHeight - list.clientHeight}, view ${list.clientHeight}, padding below ${Math.round(pad)}, content end ${Math.round(end - v.top)} px from the view's top`)
      ended.delete(list)
    }
  }
  const scan = () => {
    const now = performance.now()
    const nowStays = new Map<Element, HTMLElement | null>()
    for (const host of Array.from(document.querySelectorAll('[data-ack-stay]'))) nowStays.set(host, stays.get(host) ?? scrollBoxOf(host))
    for (const [host, list] of stays) if (!nowStays.has(host) && list) ended.set(list, { at: now, blank: null })
    stays = nowStays
    readEnded(now)
    // A label of a list that keeps the stay's keys in sight with no root slot around it: drawn at his press it
    // would have nowhere to go (stay-label.tsx StayLabel `data-stay-rootless`; review ov6 r2 m4, the decision box).
    for (const el of Array.from(document.querySelectorAll('[data-stay-rootless]'))) note(`a stay label with no root slot in card ${nameOf(el)}`)
    for (const b of Array.from(document.querySelectorAll<HTMLElement>('[data-ack-stay-box], [data-ack-stay] :is([data-entry], [data-approval-held])'))) readBox(b)
    for (const host of Array.from(document.querySelectorAll('[data-ack-stay], [data-ack-stay-box]'))) {
      for (const k of Array.from(host.querySelectorAll<HTMLElement>('.btn'))) {
        if (k.closest('.thread-ack-stay-key, .thread-stay-went-link, [data-stay-live], [data-testid="thread-stay-reopen"]')) continue
        if (!shown(k)) continue
        const cs = getComputedStyle(k)
        const off = offLook(k.className)
        const why = k.getAttribute('aria-disabled') !== 'true' && !(k as HTMLButtonElement).disabled ? 'not marked off'
          : cs.backgroundColor !== off.bg ? `ground ${cs.backgroundColor}, off ${off.bg}`
          : cs.color !== off.color ? `words ${cs.color}, off ${off.color}` : ''
        if (why) note(`key looks pressable on a greyed ${host.hasAttribute('data-ack-stay') ? 'card' : 'box'} ${nameOf(host)}: "${(k.textContent ?? '').trim().slice(0, 40)}" (${k.className}): ${why}`)
      }
      if (!host.hasAttribute('data-ack-stay') || !host.classList.contains('org-thread')) continue
      const r = host.getBoundingClientRect()
      if (r.height <= 0) continue
      let bottom = r.top
      // A label drawn at his press (stay-label.tsx, the old cards: the owner's decision 2026-12-14) leaves the room of
      // the keys it stood over kept, hidden, so nothing moves: those keys count as drawn, as when the label stood over them.
      const atPress = !!host.querySelector(':scope > .thread-ack-stay-label[data-at-press]')
      for (const el of Array.from(host.querySelectorAll('*'))) {
        const er = el.getBoundingClientRect()
        if (er.height <= 0 || er.width <= 0) continue
        if (getComputedStyle(el).visibility === 'hidden' && !el.querySelector('.thread-ack-stay-label') && !(atPress && el.matches('button, input, textarea'))) continue
        bottom = Math.max(bottom, er.bottom)
      }
      const pad = parseFloat(getComputedStyle(host).paddingBottom) || 0
      const empty = r.bottom - pad - bottom
      if (empty > gap) note(`empty gap of ${Math.round(empty)} px in greyed card ${nameOf(host)}`)
    }
  }
  // Read ten times a second (each read lays the page out once): a look that lasts is caught, the walk's own frame watchers undisturbed.
  setInterval(() => { try { scan() } catch (e) { note(`guard error: ${String(e)}`) } }, 100)
}

/** The faults the guard noted on `page` so far (none when the page never loaded). */
export const stayLookFaults = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __stayFaults?: string[] }).__stayFaults ?? []).catch(() => [])

export async function expectNoStayLookFaults(page: Page): Promise<void> {
  expect(await stayLookFaults(page), 'no greyed card shows a pressable-looking key or an empty gap, and no list is blank after a stay').toEqual([])
}
