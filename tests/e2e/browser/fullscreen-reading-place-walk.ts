/**
 * A seeded random walk over full screen on the heavy Home: the reader's line is where they left it
 * after every enter and every exit, or the chat is at its end when they were at it. The seed is fixed
 * (SEED) and printed with every step, so a red step is the same step on the next run.
 *
 * From the end or from 300 to 6000 px above it; then six clicks (enter, exit, and so on), each after a
 * random wheel where the chat is then (in the column or in full screen): up or down 100 to 1500 px, or
 * to the end. Before each click the page notes the character that starts the top line of the box (the
 * first line more than half below the box's visible top, as useLineAnchor.ts reads it, by a hit test
 * at that line) and its distance from the visible top; after the click, once the page is quiet, it
 * measures the same character again.
 *
 * Why (2026-12-19, both engines): the review column opens with full screen, in the commit that widens
 * the box, and its reach back read the box before the line anchor had put the line back; after one
 * round the chat stood 944 px from its end, from the end and from 2400 px above it alike
 * (fullscreen-reading-place.ts has that case fixed; this walks the places between).
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { REAL_PANEL } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { idle, openHeavyHome } from './home-to-org-commit-reads'
import { PASS_WAIT_MS, QUIET_MS, SLACK, gapOf } from './fullscreen-reading-place'

export const SEED = 0x2026_1219
const CLICKS = 6
/** A box this close to its end is at it (useLineAnchor's offEnd). */
const AT_END = 2

/** mulberry32: the same steps for the same seed. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Where the reader is: at the end, or a character and its line's distance from the box's visible top. */
type Place = { end: true } | { end: false; dy: number; text: string }
/** The noted character measured again: its line's distance from the visible top, and the box's scroll then. */
type Again = { dy: number; text: string; scrollTop: number; scrollHeight: number; clientHeight: number }
/**
 * The steps that may take the held-at-the-end branch (below) at most: a quarter of them. More, and the
 * branch is swallowing the walk, which then checks little.
 */
const HELD_AT_END_MOST = 1 / 4

/**
 * In the page: note the reader's place (kept on the window, by its node and by its row and offset in
 * the row's text, for a row drawn again), or measure the noted one again.
 */
const place = (history: Locator, note: boolean) => history.evaluate((h, [noting, atEnd]) => {
  type Kept = { node: Text; offset: number; row: string | null; rowOffset: number }
  const w = window as unknown as { __walkKept?: Kept | null }
  const visibleTop = () => {
    const box = h.getBoundingClientRect()
    const header = h.closest('.session-panel')?.querySelector<HTMLElement>(':scope > .session-panel-header')
    if (!header) return box.top
    const r = header.getBoundingClientRect()
    return r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right ? Math.min(r.bottom, box.bottom) : box.top
  }
  const lineTop = (node: Text, offset: number) => {
    const range = document.createRange()
    range.setStart(node, offset)
    range.setEnd(node, Math.min(node.data.length, offset + 1))
    const r = Array.from(range.getClientRects()).find((x) => x.height > 0)
    return r ? r.top : null
  }
  const textOf = (node: Text, offset: number) => node.data.slice(offset, offset + 24)
  const rowOf = (n: Node) => (n.parentElement?.closest<HTMLElement>('[data-message-id]') ?? null)
  const rowText = (row: HTMLElement) => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    const out: Text[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text)
    return out
  }
  const atEndNow = h.scrollHeight - h.clientHeight - h.scrollTop <= atEnd
  if (noting && atEndNow) {
    w.__walkKept = null
    return { end: true as const }
  }
  const edge = visibleTop()
  if (noting) {
    const box = h.getBoundingClientRect()
    let kept: Kept | null = null
    // The first line more than half below the edge: hit test down from it, across the box.
    for (let y = edge + 2; y < edge + 120 && !kept; y += 4) {
      for (const f of [0.15, 0.3, 0.5, 0.7]) {
        const hit = (document as unknown as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(box.left + box.width * f, y)
        const node = hit?.startContainer
        if (!node || node.nodeType !== Node.TEXT_NODE || !h.contains(node) || !(node as Text).data.trim()) continue
        const top = lineTop(node as Text, hit!.startOffset)
        const r = top === null ? null : document.createRange()
        if (r) { r.setStart(node, hit!.startOffset); r.setEnd(node, Math.min((node as Text).data.length, hit!.startOffset + 1)) }
        const rect = r ? Array.from(r.getClientRects()).find((x) => x.height > 0) : undefined
        if (!rect || (rect.top + rect.bottom) / 2 <= edge) continue
        const row = rowOf(node)
        let rowOffset = 0
        if (row) for (const t of rowText(row)) { if (t === node) break; rowOffset += t.data.length }
        kept = { node: node as Text, offset: hit!.startOffset, row: row?.getAttribute('data-message-id') ?? null, rowOffset: rowOffset + hit!.startOffset }
        break
      }
    }
    w.__walkKept = kept
    if (!kept) return null
    return { end: false as const, dy: Math.round(lineTop(kept.node, kept.offset)! - edge), text: textOf(kept.node, kept.offset) }
  }
  const kept = w.__walkKept
  if (!kept) return null
  let node = kept.node
  let offset = kept.offset
  if (!node.isConnected || !h.contains(node)) {
    const row = kept.row ? h.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(kept.row)}"]`) : null
    if (!row) return null
    let at = 0
    let found = false
    for (const t of rowText(row)) {
      if (kept.rowOffset < at + t.data.length) { node = t; offset = kept.rowOffset - at; found = true; break }
      at += t.data.length
    }
    if (!found) return null
  }
  const top = lineTop(node, offset)
  return top === null ? null : { dy: Math.round(top - edge), text: textOf(node, offset), scrollTop: h.scrollTop, scrollHeight: h.scrollHeight, clientHeight: h.clientHeight }
}, [note, AT_END] as const) as Promise<Place | Again | null>

/**
 * Until QUIET_MS went by with no row of `history` marked out or back by a layer release pass and no
 * task over 50 ms, counted from now (PASS_WAIT_MS at most): a pass a width change starts comes 0.4 to
 * 0.5 s after it, inside that time.
 */
const quiet = (history: Locator) => history.evaluate((h, [waitMs, quietMs]) => new Promise<boolean>((done) => {
  const until = performance.now() + waitMs
  let since = performance.now()
  const marks = new MutationObserver(() => { since = performance.now() })
  marks.observe(h, { subtree: true, attributes: true, attributeFilter: ['data-layer-release'] })
  let last = performance.now()
  const tick = () => {
    const now = performance.now()
    if (now - last > 50) since = now
    last = now
    if (now - since >= quietMs || now > until) { marks.disconnect(); done(now - since >= quietMs); return }
    setTimeout(tick, 0)
  }
  setTimeout(tick, 0)
}), [PASS_WAIT_MS, QUIET_MS] as const)

async function settle(page: Page, history: Locator, webkit: boolean): Promise<void> {
  await idle(page)
  if (webkit) await quiet(history)
  await idle(page)
}

/**
 * The walk, defined in the spec file that calls this: fullscreen-reading-place-walk.spec.ts in the
 * engine of the project that runs it (CI's: Chromium), fullscreen-reading-place-walk.webkit.spec.ts in
 * WebKit (the Mac app's engine) wherever it runs.
 */
export function defineReadingPlaceWalk(): void {
  test.use({ viewport: { width: 1312, height: 790 } })
  test.setTimeout(600_000)

  test(`a seeded walk over full screen keeps the reader's line (seed ${SEED})`, async ({ page, browserName }) => {
    const webkit = browserName === 'webkit'
    const random = seeded(SEED)
    const between = (lo: number, hi: number) => Math.round(lo + random() * (hi - lo))
    await openHeavyHome(page)
    const panel = page.locator(`${REAL_PANEL}[data-session-id="${HEAVY_HOME_SESSIONS[0]}"]`)
    const expand = panel.locator('.session-panel-expand')
    await expect(expand).toBeVisible({ timeout: 30_000 })
    const history = panel.locator('.session-history')
    await history.hover()
    await page.mouse.wheel(0, 1e7)
    const start = random() < 0.3 ? 0 : between(300, 6000)
    if (start > 0) { await idle(page); await page.mouse.wheel(0, -start) }
    await settle(page, history, webkit)
    const say = (step: number, what: string) => console.log(`READING-PLACE-WALK ${browserName} seed ${SEED} step ${step}: ${what}`)
    say(0, `start ${start} px above the end, gap ${await gapOf(history)}`)
    let heldAtEndSteps = 0
    for (let step = 1; step <= CLICKS; step++) {
      const full = step % 2 === 0
      const roll = random()
      const by = between(100, 1500)
      const wheel = roll < 0.2 ? 1e7 : roll < 0.6 ? -by : by
      await history.hover()
      await page.mouse.wheel(0, wheel)
      await settle(page, history, webkit)
      const before = await place(history, true) as Place | null
      expect(before, `step ${step}: a line to keep was found at the top of the box`).not.toBeNull()
      await expand.click()
      if (full) await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
      else await expect(panel).toHaveClass(/open-walnut-fullscreen/)
      await settle(page, history, webkit)
      const gap = await gapOf(history)
      const what = full ? 'exit' : 'enter'
      if (before!.end) {
        say(step, `wheel ${wheel === 1e7 ? 'to the end' : wheel}, ${what}: at the end -> gap ${gap}`)
        expect(gap, `step ${step}: at the end before the ${what}, at the end after it`).toBeLessThanOrEqual(AT_END)
      } else {
        const after = await place(history, false) as Again | null
        say(step, `wheel ${wheel === 1e7 ? 'to the end' : wheel}, ${what}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}, gap ${gap}`)
        expect(after, `step ${step}: the line noted before the ${what} is still drawn`).not.toBeNull()
        const moved = after!.dy - before!.dy
        // Wider rows are shorter: a line near the end may have no room to stand as high as it did, and
        // the box stops at its end with the line lower (useLineAnchor keeps it held for the exit, and
        // the walk's next wheel lets it go). Only then may it be lower: the box within 1 px of its end,
        // and the scroll that would bring the line back to its height past the box's furthest scroll.
        // Never higher, never elsewhere.
        const a = after!
        const atEnd = a.scrollHeight - (a.scrollTop + a.clientHeight) <= 1
        const furthest = a.scrollHeight - a.clientHeight
        const heldAtEnd = !full && moved > 0 && atEnd && a.scrollTop + moved > furthest
        if (heldAtEnd) {
          heldAtEndSteps++
          say(step, `held at the end: the line is ${moved} px lower, it would need scrollTop ${Math.round(a.scrollTop + moved)} of at most ${Math.round(furthest)}`)
        } else {
          expect(Math.abs(moved), `step ${step}: px the line "${before!.text}" moved from the box's visible top (${before!.dy} -> ${a.dy})`).toBeLessThanOrEqual(SLACK)
        }
      }
    }
    console.log(`READING-PLACE-WALK ${browserName} seed ${SEED}: held at the end in ${heldAtEndSteps} of ${CLICKS} steps`)
    expect(heldAtEndSteps, `steps that took the held-at-the-end branch, of ${CLICKS}`).toBeLessThanOrEqual(Math.floor(CLICKS * HELD_AT_END_MOST))
  })
}
