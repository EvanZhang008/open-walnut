/**
 * Tier inline-add ("+ Add to Focus/Satellite/Wait…") — placement + it actually works.
 *
 * Two regressions, both reported together after the panel moved to horizontal
 * section tabs:
 *
 *  1. PLACEMENT. In a solo (single-tab) tier the drop zone was `flex: 1 1 auto`, so
 *     as a flex CHILD of the scroller it got squashed to the scroller's height while
 *     its cards still needed the full stack height. The overflow spilled out of the
 *     zone's box and the sibling "Add to …" row rendered ON TOP of the last cards
 *     instead of below them — the "weird placed" report.
 *
 *  2. IT SILENTLY DID NOTHING. Quick capture routes to the configured default
 *     project — unset means Inbox (''), which is structurally local-only. The old
 *     model reserved a NAMED category for local while the store still had it
 *     registered to a sync plugin from an old sync: source resolution said the
 *     plugin, validation said local-only → permanent 409, the optimistic card rolled
 *     back, and the task "disappeared". Inbox now can't hold a claim at all, so the
 *     conflict is unrepresentable; this spec still guards the capture path end-to-end.
 *
 * The assertions are geometric + behavioral, not stylistic: the add row must sit
 * BELOW every card, and a typed title must end up as a real task in the tier.
 *
 * A tier that holds tasks no longer draws a standing "+ Add to <Tier>…" row
 * (2026-10-29); the tier's "+" → New task opens the same row in place, so every
 * test here opens it that way (an empty tier still shows the row; the "+" works there too).
 */

import { test, expect } from './shortcut-test-fixture'
import { type Page } from '@playwright/test'
import { selectSection, selectProject } from './todo-panel-helpers'
import { openTierInlineAdd } from './status-section-helpers'

// Pin membership is GLOBAL server state on one shared fixture dataset: the geometry
// test seeds 40 cards into Satellite while the per-tier tests add and then look for
// exactly one card in a tier. Run in parallel they race (a 40-card seed lands mid-
// assertion and buries / re-sorts the row under test). Serialize within this file.
test.describe.configure({ mode: 'serial' })

const TIERS = [
  { tab: 'Focus' as const, zone: 'focus-drop-zone' },
  { tab: 'Satellite' as const, zone: 'satellite-drop-zone' },
]

/** The solo tier view's heading, which carries the tier's "+". */
const tierBar = (page: Page) => page.getByTestId('tier-view-bar')

/** Seed enough pinned cards in `tier` to overflow the panel — the overlap only
 *  appeared once the card stack was taller than the scroller.
 *
 *  Creates are issued CONCURRENTLY: tasks.json writes serialize behind a write lock,
 *  so 3 sequential round-trips per card blew the 30s test budget on a loaded machine
 *  (the seed, not the product, was the slow part). */
async function seedTier(page: Page, tier: 'focus' | 'satellite', n: number, stamp: number) {
  const ids = await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      const res = await page.request.post('/api/tasks', {
        data: { title: `inline-add probe ${tier} ${i} ${stamp}`, source: 'local', project: 'Work' },
      })
      if (!res.ok()) throw new Error(`seed create failed: ${res.status()} ${await res.text()}`)
      const id = ((await res.json()) as { task?: { id?: string } }).task?.id
      if (!id) throw new Error('seed create returned no task id')
      return id
    }),
  )
  await Promise.all(ids.map(async (id) => {
    const pin = await page.request.post(`/api/focus/tasks/${id}`)
    if (!pin.ok()) throw new Error(`seed pin failed: ${pin.status()}`)
  }))
  if (tier !== 'focus') {
    await Promise.all(ids.map(async (id) => {
      const move = await page.request.put(`/api/focus/tasks/${id}/tier`, { data: { tier } })
      if (!move.ok()) throw new Error(`seed tier move failed: ${move.status()}`)
    }))
  }
}

test.describe('tier inline add', () => {
  test('the add row sits below every card in a full solo tier', async ({ page }) => {
    // Seeding 40 pinned cards + two reloads doesn't fit the 30s default on a loaded box.
    test.slow()
    const stamp = Date.now()
    await page.goto('/')
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 20_000 })
    // 40 cards comfortably overflows the panel at any test viewport.
    await seedTier(page, 'satellite', 40, stamp)
    await page.reload()
    await expect(page.locator('.todo-section-tabs')).toBeVisible({ timeout: 20_000 })
    await selectProject(page, 'All')

    await selectSection(page, 'Satellite')
    const zone = page.locator('[data-drop-zone="satellite-drop-zone"]')
    await expect(zone).toBeVisible()
    // A full tier draws no standing add row; its "+" → New task opens it in place.
    await expect(page.locator('.focus-inline-add-trigger', { hasText: 'Add to Satellite…' })).toHaveCount(0)
    await openTierInlineAdd(page, tierBar(page))
    const addRow = page.locator('.focus-inline-add')
    await expect(addRow).toBeVisible()
    // The row's mic is a circle, as every key in a field (until 2026-12-13 the small mic's side
    // padding made it a 26 x 22 oval in this compact field).
    const micBox = await addRow.locator('.mic-btn').boundingBox()
    expect(micBox, 'the add row has a mic').not.toBeNull()
    expect(Math.abs(micBox!.width - micBox!.height), `the mic is ${micBox!.width} x ${micBox!.height}`).toBeLessThanOrEqual(1)

    // The contract: the add row starts at or below the bottom of the LAST card, and
    // overlaps no card at all. Before the fix the row cut across the last card.
    const geometry = await page.evaluate(() => {
      const z = document.querySelector('[data-drop-zone="satellite-drop-zone"]')!
      const add = document.querySelector('.focus-inline-add')!
      const a = add.getBoundingClientRect()
      const cards = [...z.querySelectorAll('[data-task-id]')]
      const lastBottom = Math.max(...cards.map((c) => c.getBoundingClientRect().bottom))
      const overlapping = cards.filter((c) => {
        const r = c.getBoundingClientRect()
        return r.top < a.bottom - 1 && r.bottom > a.top + 1
      }).length
      return { cardCount: cards.length, addTop: a.top, lastBottom, overlapping }
    })
    expect(geometry.cardCount).toBeGreaterThan(20)
    expect(geometry.overlapping).toBe(0)
    // 1px slack for sub-pixel rounding.
    expect(geometry.addTop).toBeGreaterThanOrEqual(geometry.lastBottom - 1)
  })

  for (const { tab } of TIERS) {
    test(`adding a task to ${tab} keeps it (no silent 409 rollback)`, async ({ page }) => {
      const title = `inline add ${tab} ${Date.now()}`
      await page.goto('/')
      await expect(page.locator('.todo-section-tabs')).toBeVisible({ timeout: 20_000 })
      await selectProject(page, 'All')
      await selectSection(page, tab)

      const input = await openTierInlineAdd(page, tierBar(page))
      await input.fill(title)
      await input.press('Enter')

      // The card must still be there after the server round-trip settles. A failed
      // create rolls the optimistic row back, so a card that survives here proves
      // the task was really persisted.
      const card = page.locator(`.todo-pinned-wrapper [data-task-id]`, { hasText: title })
      await expect(card).toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(1_500)
      await expect(card).toBeVisible()

      // Server-side truth: the task exists AND is pinned in the right tier.
      const tiers = (await (await page.request.get('/api/focus/tasks')).json()) as {
        focus_tasks: string[]; satellite_tasks: string[]
      }
      const created = ((await (await page.request.get('/api/tasks?fields=list')).json()) as
        { tasks: { id: string; title: string }[] }).tasks.find((t) => t.title === title)
      expect(created, 'created task must exist server-side').toBeTruthy()
      const inTier = {
        Focus: tiers.focus_tasks, Satellite: tiers.satellite_tasks,
      }[tab]
      expect(inTier).toContain(created!.id)

      // The row survives a reload — rules out "only ever an optimistic ghost".
      await page.reload()
      await expect(page.locator('.todo-section-tabs')).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('.todo-pinned-wrapper [data-task-id]', { hasText: title }))
        .toBeVisible({ timeout: 15_000 })
    })
  }

  test('quick capture lands in Inbox as a local task', async ({ page }) => {
    // Guards the actual root cause of the disappearing task: the fixture sets no
    // defaults.project, so capture targets Inbox ('') — which no provider can claim
    // — and the create must resolve to source=local instead of 409'ing.
    const title = `capture source probe ${Date.now()}`
    await page.goto('/')
    await expect(page.locator('.todo-section-tabs')).toBeVisible({ timeout: 20_000 })
    await selectProject(page, 'All')
    await selectSection(page, 'Focus')

    const input = await openTierInlineAdd(page, tierBar(page))
    await input.fill(title)
    await input.press('Enter')
    await expect(page.locator('.todo-pinned-wrapper [data-task-id]', { hasText: title }))
      .toBeVisible({ timeout: 15_000 })

    const readCreated = async () => {
      const response = await page.request.get('/api/tasks?fields=list')
      expect(response.ok()).toBe(true)
      return ((await response.json()) as { tasks: { title: string; source: string; project: string }[] }).tasks.find(t => t.title === title)
    }
    await expect.poll(readCreated).toBeTruthy()
    const created = await readCreated()
    expect(created!.source).toBe('local')
    // No project typed: the Inbox, a real project named Inbox (src/core/inbox-project.ts).
    expect(created!.project).toBe('Inbox')

    // And no "Action failed" toast fired.
    await expect(page.locator('.notification-toast', { hasText: 'Action failed' })).toHaveCount(0)
  })
})
