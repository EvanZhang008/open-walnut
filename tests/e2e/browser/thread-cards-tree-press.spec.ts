/**
 * A Tree row's press shows its card at once, on a list of the size he has (experiment
 * threads_cards_tree; web/src/components/org/thread-cards-tree.tsx, cards-soon.tsx `reopen`).
 *
 * 2026-12-22, on a list of about 90 threads with long cards: the card he pressed a row for was
 * marked 0.4 to 3.6 s after the press (median about 1.4 s) and the focus came a second later. The
 * list had left the page while its Tree stood there, and coming back drew every card it had once
 * drawn in the one commit of his press, before anything showed.
 *
 * Held here, for a row of a card near the top, in the middle and at the end of the list, in the side
 * pane and at a phone's width, by what each frame shows (never by a clock: this runs on loaded machines):
 *  - the first frame that shows the List shows the card he asked for as a real card (not its title
 *    standing in), marked and in view;
 *  - that frame draws a part of the list, never every card of it (the cost that made him wait);
 *  - from that frame until the whole list is drawn, the card stands where it stood: the cards drawn
 *    above it afterwards never push it;
 *  - the focus is in the card within two frames of it.
 * Made-up threads only (thread-look-helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL } from './thread-leave-stay-helpers'
import { cleanLook, note, openLook, rowOf, scroller, seedLook, tree, treeKey, type Look, type SeedParts } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let look: Look | undefined

/** A card as long as his: several follow-ups, each answered with a list, a paragraph and a table. */
const words = (i: number, k: number) => [
  `Plot ${i + 1}, round ${k + 1}: the soil test came back and here is where it stands.`,
  '',
  `- **pH** is 6.${(i + k) % 9}, inside the range for brassicas and beans`,
  '- nitrogen is low at the north end: add blood, fish and bone before planting',
  '- the drip line is laid, `2 l/h` emitters every 30 cm, one end still open',
  '',
  'The slugs took a third of the first sowing, so the second went under fleece. If the frost holds off past the weekend the plan is to plant out on Tuesday, water in, then mulch with the leaf mould from the back bin. The netting goes on the same day; the hoops are cut and stacked by the shed.',
  '',
  '| row | crop | sown |',
  '|---|---|---|',
  '| 1 | kale | yes |',
  '| 2 | leeks | no |',
].join('\n')
const plot = (i: number) => `th-0f9${i.toString(16).padStart(2, '0')}`.padEnd(15, '0')
/** 48 long cards after the fixture's 45: a list of about 90, as his. */
const plots = ({ q, thread }: SeedParts) => Array.from({ length: 48 }, (_, i) => thread(plot(i), `Plot ${i + 1}: soil test and the planting plan`,
  Array.from({ length: 2 + (i % 4) }, (_, k) => q(190 - i - k, `What about plot ${i + 1}, part ${k + 1}? Please check the soil and say what is left.`, words(i, k))), 20 + i))

test.setTimeout(600_000)
test.beforeAll(async ({ request }) => { look = await seedLook(request, 'Tree press', STAMP, plots) })
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

const LIST = `${RAIL} [data-testid="org-threads"]`
const CARDS = '[data-testid="org-thread"]:not([data-copy])'

/** What one frame showed, read right after it was painted. */
interface Shown { at: number; tree: boolean; cards: number; soon: number; real: boolean; marked: boolean; top: number | null; inView: boolean; focusIn: boolean }

/** From the press of a Tree row on: what every frame shows of the card `id`. */
async function watchPress(page: Page, id: string): Promise<void> {
  await page.evaluate(({ rail, list, cards, id }) => {
    const rec = { t0: 0, frames: [] as unknown[], stop: false }
    ;(window as unknown as { __press: typeof rec }).__press = rec
    const box = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
    const read = () => {
      const root = document.querySelector(list)
      const card = root?.querySelector<HTMLElement>(`li[data-thread-id="${id}"]:not([data-copy]):not([data-testid="org-request-tree-row"])`) ?? null
      const b = box.getBoundingClientRect()
      const r = card?.getBoundingClientRect()
      rec.frames.push({
        at: Math.round(performance.now() - rec.t0), tree: !!root?.querySelector('[data-testid="org-threads-tree"]'),
        cards: root?.querySelectorAll(cards).length ?? 0, soon: root?.querySelectorAll('.is-soon').length ?? 0,
        real: !!card && !card.classList.contains('is-soon'), marked: card?.getAttribute('data-focused') === 'true',
        top: r ? Math.round(r.top - b.top) : null, inView: !!r && r.top >= b.top - 1 && r.top < b.bottom - 24,
        focusIn: !!card && card.contains(document.activeElement),
      })
    }
    // Read in the task after each frame's callbacks, layout and observers: what that frame painted.
    const after = new MessageChannel()
    after.port1.onmessage = () => { if (!rec.stop) { read(); requestAnimationFrame(frame) } }
    const frame = () => after.port2.postMessage(0)
    document.addEventListener('click', (e) => {
      if (rec.t0 || !(e.target as Element).closest?.('[data-testid="org-request-tree-open"]')) return
      rec.t0 = performance.now()
      requestAnimationFrame(frame)
    }, true)
  }, { rail: RAIL, list: LIST, cards: CARDS, id })
}

const stopPress = (page: Page) => page.evaluate(() => { const r = (window as unknown as { __press: { stop: boolean; frames: Shown[] } }).__press; r.stop = true; return r.frames })

for (const [name, view, phone] of [['the side pane', { width: 1440, height: 900, theme: 'light' as const }, false], ['a phone', { width: 390, height: 780, theme: 'light' as const }, true]] as const) {
  test(`a Tree row's press shows its card at once, in ${name}: a real card, marked and in view in the first frame of the List, and it stays there`, async ({ page }) => {
    await openLook(page, look!, view, phone)
    const list = page.locator(LIST)
    // The list as he has it: every card drawn.
    await expect(list.locator('.is-soon')).toHaveCount(0, { timeout: 120_000 })
    const order = await list.locator(CARDS).evaluateAll((cs) => cs.map((c) => c.getAttribute('data-thread-id')!))
    expect(order.length, 'a list of his size').toBeGreaterThanOrEqual(85)
    const width = await scroller(page).evaluate((el) => el.clientWidth)
    for (const [where, id] of [['top', order[1]!], ['middle', order[Math.floor(order.length / 2)]!], ['end', order[order.length - 3]!]] as const) {
      await treeKey(page).click()
      await expect(tree(page)).toBeVisible()
      const key = rowOf(page, id).locator('> .org-request-tree-line [data-testid="org-request-tree-open"]')
      await key.scrollIntoViewIfNeeded()
      await framesDrawn(page, 4)
      await watchPress(page, id)
      await key.click()
      // Until the whole list is drawn again, and some frames more.
      await expect(tree(page)).toHaveCount(0)
      await expect(list.locator('.is-soon')).toHaveCount(0, { timeout: 120_000 })
      await framesDrawn(page, 12)
      const frames = await stopPress(page)
      const first = frames.findIndex((f) => !f.tree)
      const f = frames[first]
      const tops = [...new Set(frames.slice(first).map((x) => x.top))]
      const focus = frames.findIndex((x) => x.focusIn)
      // The frames that showed it elsewhere (the first few): which frame, when, and how much of the list was drawn then.
      const moved = frames.map((x, i) => ({ i, at: x.at, top: x.top, cards: x.cards, soon: x.soon })).filter((x) => x.i >= first && (x.top === null || Math.abs(x.top - (f?.top ?? 0)) > 2)).slice(0, 6)
      const facts = JSON.stringify({ view: name, width, where, cards: order.length, frames: frames.length, first, ms: f?.at, shown: f, focus, focusMs: frames[focus]?.at, drawnAt: frames.find((x) => !x.tree && x.soon === 0)?.at, tops, moved })
      note('tree row press', JSON.parse(facts) as Record<string, unknown>)
      expect(first, `the List is drawn: ${facts}`).toBeGreaterThanOrEqual(0)
      expect(f!.real && f!.marked && f!.inView, `the first frame of the List shows the asked card: a real card, marked, in view: ${facts}`).toBe(true)
      // The cost he waited on: every card of the list drawn in the frame of his press.
      expect(f!.cards, `the press draws a part of the list, never every card of it: ${facts}`).toBeLessThan(order.length / 2)
      expect(tops.every((y) => y !== null && Math.abs(y - f!.top!) <= 2), `the card stands where it first stood in every frame after: ${facts}`).toBe(true)
      expect(focus >= 0 && focus <= first + 2, `the focus is in the card within two frames: ${facts}`).toBe(true)
    }
  })
}
