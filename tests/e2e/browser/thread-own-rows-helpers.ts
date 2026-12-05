/**
 * What his own acknowledge makes a Threads list draw while the copy of what he acknowledged holds its
 * room (experiment threads_close_motion; web/src/components/org/leave-own-rows.ts): his press with
 * every frame read, the check that nothing below the copy moved until it left the flow, and that no
 * two rows' words were drawn over each other after it. Shared by thread-close-motion-own-rows.spec.ts
 * and thread-card-boxes-close-motion.spec.ts.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { afterRest, stopFrames, untilGone, watchFrames, type Rec } from './thread-close-motion-helpers'
import { crossingsAfterOut, stopBoxes, watchBoxes } from './thread-close-motion-boxes'

/**
 * Frames up to the one the copy left the flow in: every tracked row below `fromTop` stood still (0 px,
 * whole-pixel reads within 0.5), and a row not drawn at the click was not drawn yet. Returns what each
 * moved before and the frame it left the flow.
 */
export function stillUntilOut(r: Rec, fromTop: number, changes: string[] = []): { out: number; outAt: number; moved: Record<string, number>; appeared: string[] } {
  const out = r.frames.findIndex((f) => f.cards['~out'] !== null)
  expect(out, 'the copy left the flow').toBeGreaterThan(0)
  // From the last frame drawn before his press: what the list drew before it is no motion's.
  const from = Math.max(0, r.frames.filter((f) => f.at <= r.t0).length - 1)
  const first = r.frames[from]!
  const moved: Record<string, number> = {}
  const appeared: string[] = []
  for (const name of Object.keys(first.cards)) {
    // The copies themselves (out of the flow, or followed on their way out) are what moves.
    if (name.startsWith('~')) continue
    const top0 = first.cards[name]
    const before = r.frames.slice(from, out)
    if (top0 === null) {
      expect(before.every((f) => f.cards[name] === null), `${name}: not drawn at his click, drawn only as the copy leaves the flow`).toBe(true)
      if (r.frames.slice(out).some((f) => f.cards[name] !== null)) appeared.push(name)
      continue
    }
    if (top0 <= fromTop) continue
    moved[name] = Math.max(0, ...before.map((f) => Math.abs((f.cards[name] ?? top0) - top0)))
    // Where it moved, with every row's place in that frame and the one before, to tell what pushed it.
    const k = before.findIndex((f) => Math.abs((f.cards[name] ?? top0) - top0) >= 0.5)
    const at = k < 0 ? '' : ` at ${Math.round(before[k]!.at - r.t0)} ms: ${JSON.stringify(before[k - 1]?.cards)} then ${JSON.stringify(before[k]!.cards)}`
    expect(moved[name], `${name}: below the copy, it stood still until the copy left the flow${at}; what the list changed meanwhile: ${changes.slice(0, 40).join('; ')}`).toBeLessThan(0.5)
  }
  return { out: r.frames[out]!.at - r.t0, outAt: r.frames[out]!.at, moved, appeared }
}

/**
 * His press on `control` in the list under `root`, every frame read (`tracks`, watchFrames) and the words'
 * boxes (watchBoxes) until the copy (`copy`, its test id) is gone and the page rests, with what the list
 * changed in its first second, the close motion's report rows and where the copy's own clock started.
 */
export async function pressAndRecord(page: Page, root: string, control: Locator, tracks: Record<string, string>, copy: string, fromTop: number) {
  // The list drawn whole first: each card's Follow up box comes with the node's task (2026-12-05: in a
  // run after other specs it came 150 ms before the press, 78 px a card).
  await expect(page.locator(`${root} [data-testid="org-thread"][data-thread-id]:not([data-copy]):not([data-user-folded]) .org-thread-actions`).first().getByTestId('org-thread-follow')).toBeVisible({ timeout: 15_000 })
  const rows: Array<Record<string, unknown>> = []
  page.on('console', (m) => { if (/card left with the close motion|card he took away: left/.test(m.text())) void m.args()[1]?.jsonValue().then((v) => rows.push(v as Record<string, unknown>), () => {}) })
  await control.scrollIntoViewIfNeeded()
  await control.hover()
  await watchFrames(page, tracks)
  await watchBoxes(page, root, fromTop - 1, copy)
  // What the list changes in its first second (a node in or out, a class or a test id), for a failure's message.
  await page.evaluate((root) => {
    const box = document.querySelector(root)!
    const at0 = performance.now()
    const name = (n: Node) => (n instanceof HTMLElement ? n.dataset.testid ?? `${n.tagName.toLowerCase()}.${n.className}` : n.nodeName)
    const out: string[] = ((window as unknown as { __rowsChanged: string[] }).__rowsChanged = [])
    const mo = new MutationObserver((recs) => {
      const t = Math.round(performance.now() - at0)
      for (const r of recs) {
        const where = name(r.target)
        if (r.type === 'attributes') out.push(`${t} ${where} ${r.attributeName}`)
        else for (const [how, list] of [['+', r.addedNodes], ['-', r.removedNodes]] as const) list.forEach((n) => out.push(`${t} ${how}${name(n)} in ${where}`))
      }
    })
    mo.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'data-testid', 'style', 'data-folded', 'data-user-folded'] })
    setTimeout(() => mo.disconnect(), 1_000) // fixed-sleep-ok: the page's own record of its first second, never a wait of the test
  }, root)
  await control.click()
  await page.locator(`[data-testid="${copy}"]`).waitFor({ timeout: 5_000 })
  // Where the copy's own close clock starts (its box's fade), on the page's clock: his click, or later.
  const copyStart = await page.locator(`[data-testid="${copy}"]`).first().evaluate((el) => {
    const box = el.getAnimations().find((a) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length > 0)
    return box?.startTime === null || box?.startTime === undefined ? null : Number(box.startTime)
  })
  await untilGone(page, 12_000, copy)
  await afterRest(page, 12)
  const changes = await page.evaluate(() => (window as unknown as { __rowsChanged: string[] }).__rowsChanged)
  const boxes = crossingsAfterOut(await stopBoxes(page))
  return { r: await stopFrames(page), rows, changes, boxes, copyStart }
}

/** No two rows' words drawn over each other from the frame the copy left the flow until the page is at rest. */
export function noCrossing(boxes: ReturnType<typeof crossingsAfterOut>): void {
  expect(boxes.judged, 'frames read from the one the copy left the flow').toBeGreaterThan(5)
  expect(boxes.frames, `frames with two rows' words over each other (worst ${JSON.stringify(boxes.worst)}, first ${JSON.stringify(boxes.first)})`).toBe(0)
}
