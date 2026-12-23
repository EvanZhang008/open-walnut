/**
 * A Threads list comes back at the card he read (web/src/components/org/thread-cards-tree.tsx,
 * thread-cards-tree-model.ts placesOf). The list leaves the page whenever he looks at another tab
 * of the rail or at another node; its place was the list's own and went with it. Measured before the
 * fix (2026-12-23): the list scrolled about 5,000 px down, a look at Tasks and back, and the list
 * stood at 0; the same after a look at another node.
 *
 * One walk on a list of made-up threads (thread-look-helpers.ts), in the rail beside a chat: the list
 * is scrolled far down, then he looks at Tasks and comes back, then at another node and comes back.
 * Each time the card he read stands where it stood (within 2 px), and it stays there once every card
 * of the list is drawn (the cards above it draw after it: cards-soon.tsx).
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL } from './thread-leave-stay-helpers'
import { T, cleanLook, note, openLook, seedLook, setScroll, type Look } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.LOOK_SHOTS ?? ''
let look: Look | undefined
let other: Look | undefined

test.setTimeout(300_000)
test.beforeAll(async ({ request }) => {
  look = await seedLook(request, 'Place kept', STAMP)
  other = await seedLook(request, 'Place other', STAMP)
})
test.afterAll(async ({ request }) => { await cleanLook(request, look); await cleanLook(request, other) })

/** A window short enough that the list scrolls a long way. */
const SHORT = { width: 1280, height: 620, theme: 'light' as const }
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

interface Read {
  /** The box's scroll position (px). */
  top: number
  /** The card he reads: the first that shows below the bar row. */
  id: string | null
  /** How far that card's top stands from the box's top (px). */
  offset: number | null
  /** Cards of the list still drawn as their title only. */
  soon: number
}

/** What he reads in the list now; `id`: that card's place, whichever card is first now. */
const read = (page: Page, id?: string): Promise<Read> => page.evaluate(({ rail, id }) => {
  const box = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)
  const root = document.querySelector<HTMLElement>(`${rail} [data-testid="org-threads"]`)
  if (!box || !root) return { top: -1, id: null, offset: null, soon: -1 }
  const edge = box.getBoundingClientRect().top
  const below = document.querySelector<HTMLElement>(`${rail} [data-thread-list-bar]`)?.getBoundingClientRect().bottom ?? edge
  const rows = Array.from(root.querySelectorAll<HTMLElement>('li.org-thread[data-thread-id]:not([data-copy]):not(.is-merged), li.org-thread-folded[data-thread-id]:not([data-copy])'))
  const at = id ? rows.find((el) => el.dataset.threadId === id) : rows.find((el) => el.getBoundingClientRect().bottom > below + 1)
  return { top: Math.round(box.scrollTop), id: at?.dataset.threadId ?? null, offset: at ? Math.round((at.getBoundingClientRect().top - edge) * 10) / 10 : null, soon: root.querySelectorAll('.is-soon').length }
}, { rail: RAIL, id })

/** The card `was.id` stands where it stood, and still does once every card is drawn and the frames after. */
async function standsAt(page: Page, was: Read, what: string): Promise<Read> {
  const off = async () => { const now = await read(page, was.id!); return now.offset === null ? 9999 : Math.abs(now.offset - was.offset!) }
  await expect.poll(off, { message: `${what}: the card he read is back where it stood`, timeout: 15_000 }).toBeLessThanOrEqual(2)
  await expect.poll(async () => (await read(page)).soon, { message: `${what}: every card is drawn`, timeout: 30_000 }).toBe(0)
  await framesDrawn(page, 30)
  const now = await read(page, was.id!)
  expect(Math.abs(now.offset! - was.offset!), `${what}: no jump after the cards above it drew`).toBeLessThanOrEqual(2)
  note(what, { card: now.id, offset: now.offset, was: was.offset, scrollTop: now.top, wasScrollTop: was.top })
  return now
}

async function still(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.locator(RAIL).screenshot({ path: `${SHOTS}/place-${name}.png` })
}

test('a look at Tasks, or at another node, and back: the list is at the card he read', async ({ page }) => {
  const rail = await openLook(page, look!, SHORT)
  const detail = page.getByTestId('org-detail')
  await setScroll(page, 5000)
  await expect.poll(async () => (await read(page)).soon, { timeout: 30_000 }).toBe(0)
  await framesDrawn(page, 12)
  const was = await read(page)
  expect(was.top, 'the list is scrolled far down').toBeGreaterThan(1500)
  expect(was.id).not.toBeNull()
  note('before', { card: was.id, offset: was.offset, scrollTop: was.top })
  await still(page, '1-before')

  // A look at Tasks: the list leaves the page.
  await rail.getByTestId('org-top-task').click()
  await expect(rail.getByTestId('org-task-view')).toBeVisible()
  await expect(rail.getByTestId('org-threads')).toHaveCount(0)
  await rail.getByTestId('org-top-threads').click()
  await expect(rail.getByTestId('org-threads')).toBeVisible()
  await standsAt(page, was, 'after Tasks and back')
  await still(page, '2-after-tasks')

  // A look at another node: its own list starts at its top, and this one comes back where it was.
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(other!.project)}"]`).click()
  await expect(detail).toHaveAttribute('data-key', rowKey(other!.project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${T.pond}"]`).first()).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await read(page)).top, { message: 'another node\'s list is at its own top' }).toBe(0)
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(look!.project)}"]`).click()
  await expect(detail).toHaveAttribute('data-key', rowKey(look!.project))
  await expect(page.locator(`${RAIL} [data-testid="org-threads"]`)).toBeVisible({ timeout: 30_000 })
  await standsAt(page, was, 'after another node and back')
  await still(page, '3-after-other-node')
})
