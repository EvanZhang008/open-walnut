/**
 * A fold he presses takes its cards at once, whatever the close motion keeps in that group
 * (experiments threads_close_motion, threads_ack_stays; web/src/components/org/leave-motion.ts,
 * OrgThreadsByState.tsx). The motion puts back nodes React removed so a card can fade or stay where
 * it stood; a group React removes around such a copy is put back with it. Measured before the fix: a
 * card closed by another stayed as its line, he folded the group that line stood in, and the whole
 * removed list was put back around the line: the folded group kept 14,838 px of room for as long
 * as the line stayed.
 *
 * Each kind of stay is walked through a fold of its group and the fold opened again:
 *  - a card closed by someone else (the API), which stays as its "Closed" line: a copy of the motion;
 *  - a card he acknowledged whole himself, which greys in place under its label: the list's own state.
 * Folded: within 2 s the group is its head alone, no list and no card of it is drawn, and nothing the
 * motion keeps is left in the list's root. Opened again: the list as React draws it, no thread drawn
 * twice and no copy; his own greyed card is greyed again on the same clock with the keys its label
 * carried before the fold (that stay is state: his Undo is one of them when his press can be undone),
 * and the line of the card another closed went with the fold (it was the motion's copy, it said
 * "Closed" and carried no Undo; the thread is in the Closed group).
 * Made-up threads only (thread-look-helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, cardSel, copyOf } from './thread-leave-stay-helpers'
import { send } from './thread-reply-card-helpers'
import { T, cleanLook, note, openLook, openTreeGroups, rowOf, seedLook, tree, treeKey, type Look } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let look: Look | undefined

test.setTimeout(300_000)
test.beforeAll(async ({ request }) => { look = await seedLook(request, 'Fold stay', STAMP) })
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

const SHORT = { width: 1280, height: 560, theme: 'light' as const }
/** The thread whose card he acknowledges. */
const HIS = T.beds[2]!
const sectionSel = (group: string) => `${RAIL} section[data-group="${group}"]`
const headOf = (page: Page, group: string) => page.locator(`${sectionSel(group)} button[aria-expanded]`).first()

interface Folded {
  /** The head says the group is open. */
  expanded: string | null
  /** The room the group takes beyond its head (px). */
  beyondHead: number
  /** Lists, cards and lines of the group that take room. */
  drawn: number
  /** Elements the close motion keeps anywhere in the list's root. */
  copies: number
  /** Thread ids drawn as a live card more than once in the list's root. */
  twice: string[]
}

/** What the group draws now, and what the motion keeps in the list's root. */
const read = (page: Page, group: string): Promise<Folded> => page.evaluate(({ rail, group }) => {
  const root = document.querySelector<HTMLElement>(`${rail} [data-testid="org-threads"]`)!
  const sec = root.querySelector<HTMLElement>(`section[data-group="${group}"]`)!
  const head = sec.querySelector<HTMLElement>('button[aria-expanded]')!
  // The head's own row: the section's first child holds it.
  const headRow = sec.firstElementChild as HTMLElement
  const live = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy])')).filter((c) => !c.closest('[data-leaving]')).map((c) => c.dataset.threadId!)
  return {
    expanded: head.getAttribute('aria-expanded'),
    beyondHead: Math.round(sec.getBoundingClientRect().height - headRow.getBoundingClientRect().height),
    drawn: Array.from(sec.querySelectorAll<HTMLElement>('ul, li, [data-ack-stay]')).filter((el) => el.getBoundingClientRect().height > 0).length,
    copies: root.querySelectorAll('[data-leaving], [data-testid="thread-leaving"], [data-testid="thread-entry-leaving"]').length,
    twice: live.filter((id, i) => live.indexOf(id) !== i),
  }
}, { rail: RAIL, group })

/** He folds `group`: within 2 s it is its head alone and the motion keeps nothing in the list. It stays so. */
async function foldedAlone(page: Page, group: string, what: string): Promise<void> {
  const before = await read(page, group)
  note(`before the fold (${what})`, { group, ...before })
  expect(before.expanded, 'the group is open').toBe('true')
  expect(before.drawn, 'the group draws its cards').toBeGreaterThan(0)
  await headOf(page, group).click()
  const want = { expanded: 'false', drawn: 0, copies: 0, twice: [] }
  let last: Folded | null = null
  await expect.poll(async () => { last = await read(page, group); return { expanded: last.expanded, drawn: last.drawn, copies: last.copies, twice: last.twice } }, { timeout: 2_000, message: `the folded group is its head alone (${what})` }).toEqual(want)
    .catch((e: unknown) => { note(`the fold after ${what}`, { ...last }); throw e })
  // The head's row may carry the section's own padding, never a card's height.
  expect(last!.beyondHead, `room the folded group takes beyond its head (${what})`).toBeLessThanOrEqual(12)
  // It stays so: nothing is put back a moment later.
  await framesDrawn(page, 30)
  const later = await read(page, group)
  note(`the fold after ${what}`, { ...later })
  expect({ expanded: later.expanded, drawn: later.drawn, copies: later.copies, twice: later.twice }, `the folded group a moment later (${what})`).toEqual(want)
  expect(later.beyondHead, `room a moment later (${what})`).toBeLessThanOrEqual(12)
}

test('a card another closed stays as its line, and a fold of its group takes the group at once', async ({ page, request }) => {
  await openLook(page, look!, SHORT)
  await expect(page.locator(cardSel(T.barrel))).toBeVisible({ timeout: 20_000 })
  await page.locator(cardSel(T.pond)).hover()

  // Someone else closes a thread while he looks at the List: its card stays as its line.
  await send(request, 'patch', `/api/v1/tasks/${look!.lead}/threads/${T.barrel}`, { close: 'acked' })
  const line = copyOf(page, T.barrel)
  await expect(line, 'the closed card stays as a line').toHaveCount(1, { timeout: 30_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-leaving"][data-ack-stay]`), 'the line is a stay, with its end').toHaveCount(1, { timeout: 10_000 })
  await framesDrawn(page, 12)
  const group = await line.first().evaluate((el) => el.closest<HTMLElement>('section[data-group]')?.dataset.group ?? '')
  expect(group, 'the line stands in a group').not.toBe('')

  await foldedAlone(page, group, 'a card another closed')

  // Opened again: the list as React draws it. The line was the motion's copy and went with the fold.
  await headOf(page, group).click()
  await expect(page.locator(cardSel(T.pond))).toBeVisible({ timeout: 20_000 })
  await framesDrawn(page, 12)
  const back = await read(page, group)
  note('the group opened again after a card another closed', { ...back })
  expect(back.copies, 'copies of the close motion in the group opened again').toBe(0)
  expect(back.twice, 'threads drawn twice').toEqual([])
  await expect(page.locator(`${sectionSel(group)} [data-testid="org-thread"][data-thread-id="${T.barrel}"]`), 'the closed card in the group it left').toHaveCount(0)

  // A second fold, with no stay left: the same.
  await foldedAlone(page, group, 'the group opened again')
})

test('a card he acknowledged greys in place, a fold of its group takes it, and the group opened again has it greyed with its keys', async ({ page }) => {
  await openLook(page, look!, SHORT)
  // A thread with one answer for him: its Acknowledge reads the whole card.
  // The List draws it once he opens it from its row of the Tree (as thread-cards-tree-stay.spec.ts does).
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  // The Tree folds what the List folds: every group open, so the thread has its row.
  await openTreeGroups(page)
  await rowOf(page, HIS).getByTestId('org-thread-show').first().scrollIntoViewIfNeeded()
  await framesDrawn(page, 8)
  await rowOf(page, HIS).getByTestId('org-thread-show').first().click()
  const card = page.locator(cardSel(HIS))
  await expect(card).toBeVisible({ timeout: 20_000 })
  await framesDrawn(page, 12)
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(HIS), { timeout: 30_000 })
  await card.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await answered
  const greyed = page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${HIS}"][data-ack-stay]`)
  await expect(greyed, 'his card greys in place').toHaveCount(1, { timeout: 10_000 })
  await expect(greyed.getByTestId('thread-ack-stay-label'), 'with its label').toBeVisible()
  const until = await greyed.getAttribute('data-ack-until')
  // The keys its label carries (his Undo when his press can be undone, Clear all), by their test ids.
  const keysOf = () => greyed.locator('[data-testid="thread-ack-stay-slot"] button').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.testid ?? el.textContent ?? '').sort())
  const keys = await keysOf()
  note('the keys of his greyed card before the fold', { keys })
  expect(keys.length, 'the label carries a key').toBeGreaterThan(0)
  await framesDrawn(page, 12)
  const group = await greyed.evaluate((el) => el.closest<HTMLElement>('section[data-group]')?.dataset.group ?? '')
  expect(group, 'the greyed card stands in a group').not.toBe('')

  await foldedAlone(page, group, 'a card he acknowledged')

  // Opened again: his stay is the list's own state, so the card is greyed once, on the same clock, with its keys.
  await headOf(page, group).click()
  await expect(greyed, 'his card is greyed again, once').toHaveCount(1, { timeout: 20_000 })
  await expect(greyed.getByTestId('thread-ack-stay-label'), 'its label is there again').toBeVisible()
  expect(await keysOf(), 'with the keys its label carried before the fold').toEqual(keys)
  expect(await greyed.getAttribute('data-ack-until'), 'its stay ends when it did').toBe(until)
  await framesDrawn(page, 12)
  const back = await read(page, group)
  note('the group opened again after a card he acknowledged', { ...back })
  expect(back.copies, 'copies of the close motion in the group opened again').toBe(0)
  expect(back.twice, 'threads drawn twice').toEqual([])

  // And folded again with the greyed card in it: the same.
  await foldedAlone(page, group, 'the group with his greyed card')
})
