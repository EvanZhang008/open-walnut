/**
 * One card of the Card view never takes the others with it (web/src/components/org/OneCardGuard.tsx). Real server, real keys,
 * invented garden threads.
 *
 *  1. Every shape a record of his threads can have is drawn, in both ways: an answer kept on his message itself, as an older
 *     Walnut wrote it, and a question put in other words later were news at every draw once, and the view was drawn without end.
 *  2. A card that throws is left out: the next one is there, a line names it, the keys go on, and the words he had begun on it
 *     are in its field when he tries it again.
 *
 * Stills: LOOK_SHOTS (thread-look-helpers.ts).
 */
import { expect, test } from '@playwright/test'
import { nameOn, openBrokenCards, seedBrokenCards, thing, type BrokenCards } from './one-card-broken-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { shot } from './thread-look-helpers'
import { at } from './thread-time-helpers'

const WIDTHS = [1440, 390] as const
const BEGUN = 'only half of what'
let cards: BrokenCards | undefined
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  cards = await seedBrokenCards(request, WIDTHS)
})
test.afterAll(async ({ request }) => { await cards?.clear(request) })

for (const w of WIDTHS) test.describe.serial(`${w}`, () => {
  test('every shape of a record is drawn, in both ways, and the line goes round', async ({ page }) => {
    const errors: string[] = []
    page.on('console', (m) => { if (m.type() === 'error' && /could not be drawn|crashed/.test(m.text())) errors.push(m.text()) })
    await openBrokenCards(page, cards!, w)
    for (const way of ['request', 'thread']) {
      await at(page, `org-threads-card-${way}`).click()
      await framesDrawn(page, 20)
      const first = await nameOn(page), of = Number((await at(page, 'one-card-pos').innerText()).split('/')[1]), met = new Set([first])
      expect(of, 'more than the decision is his').toBeGreaterThan(4)
      for (let i = 1; i < of; i++) {
        const was = await nameOn(page)
        await at(page, 'one-card-next').click()
        await expect(thing(page)).not.toHaveAttribute('data-thing', was)
        met.add(await nameOn(page))
      }
      expect(met.size).toBe(of)
      await expect(at(page, 'one-card-skipped')).toHaveCount(0)
    }
    expect(errors).toEqual([])
  })

  test('a card that cannot be drawn is left out, and his words on it are kept', async ({ page }) => {
    await openBrokenCards(page, cards!, w)
    await at(page, 'org-threads-card-request').click()
    await expect(thing(page)).toContainText('The gate')
    const bad = await nameOn(page), field = thing(page).locator('textarea:visible').last(), line = at(page, 'one-card-skipped')
    await at(page, 'one-card-body').focus()
    await page.keyboard.press('0')
    await expect(field).toBeFocused()
    await page.keyboard.type(BEGUN)
    // A key pressed as it goes was meant for it: none reaches the one that comes in its place.
    await page.evaluate((key) => {
      return new Promise<void>((done) => {
        const mo = new MutationObserver(() => {
          const on = document.querySelector('[data-testid="one-card-list"]')?.getAttribute('data-thing')
          if (!on || on === key) return
          mo.disconnect()
          ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
          done()
        })
        mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-thing'] })
        window.dispatchEvent(new CustomEvent('walnut:test-crash', { detail: { region: 'one-card', key } }))
      })
    }, bad)
    await expect(thing(page), 'the next one is there').not.toHaveAttribute('data-thing', bad)
    await framesDrawn(page, 20)
    await expect(thing(page).getByRole('button', { name: 'Acknowledge' }).first(), 'and it was not answered').toBeVisible()
    await expect(line).toContainText('The gate')
    await framesDrawn(page, 20)
    await shot(page, at(page, 'org-threads').first(), `${w}-broken`)
    const second = await nameOn(page)
    await at(page, 'one-card-next').click()
    await expect(thing(page)).not.toHaveAttribute('data-thing', second)
    await line.getByRole('button', { name: 'Try again' }).click()
    await expect(thing(page)).toHaveAttribute('data-thing', bad)
    await expect(field, 'nothing he wrote is lost').toHaveValue(BEGUN)
    await expect(line).toHaveCount(0)
  })
})
