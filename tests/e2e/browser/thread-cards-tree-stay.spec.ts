/**
 * The Tree of a Threads list is drawn alone (experiments threads_cards_tree, threads_close_motion,
 * threads_ack_stays; web/src/components/org/OrgThreads.tsx, useLeaveMotion.ts). The close motion
 * keeps nodes React removed in the page (a card that stays as its line, a greyed card, the group
 * around one): none of them may outlive the view they were drawn in. Measured before the fix: a card
 * closed by another kept its line in the List, and the switch to the Tree then put the whole removed
 * group back around that line, so the Tree started 14,615 px down, under the old list, for as long
 * as the line stayed.
 *
 * Each kind of stay is walked into the Tree and back:
 *  - a card closed by someone else (the API), which stays as its "Closed" line;
 *  - a card he acknowledged whole himself, which greys in place under its label.
 * On the Tree: its top is where it stands with no stay (right under the bar row), and no card,
 * group or copy of the List is in the list's root. Back on the List: the list as React draws it
 * then, no thread drawn twice, no copy left; the line of the card another closed is gone (it said
 * "Closed" and carried no Undo), and his own greyed card is still greyed, on the same clock (that
 * stay is the list's own state, drawn by React with its label and the label's keys, his Undo among them).
 * Made-up threads only (thread-look-helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, cardSel, copyOf } from './thread-leave-stay-helpers'
import { send } from './thread-reply-card-helpers'
import { T, cleanLook, listKey, note, openLook, openTreeGroups, rowOf, seedLook, tree, treeKey, type Look } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let look: Look | undefined

test.setTimeout(300_000)
test.beforeAll(async ({ request }) => { look = await seedLook(request, 'Tree stay', STAMP) })
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

/** A window short enough that the list and the Tree both scroll. */
const SHORT = { width: 1280, height: 560, theme: 'light' as const }
const GROUPS = `${RAIL} [data-testid="org-thread-groups"]`

interface Drawn {
  /** The Tree's top under the bar row's bottom (px); null: no Tree. */
  treeUnderBar: number | null
  /** How far the list's root is scrolled under the box's top (px). */
  scrolled: number
  /** Elements the close motion keeps in the list's root. */
  copies: number
  /** Cards, groups and lists of the List in the list's root, the kept ones too. */
  ofList: number
  /** Thread ids drawn as a live card more than once. */
  twice: string[]
}

/** What the list's root draws now, in the terms above. */
const drawn = (page: Page): Promise<Drawn> => page.evaluate((rail) => {
  const root = document.querySelector<HTMLElement>(`${rail} [data-testid="org-threads"]`)!
  const box = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const bar = document.querySelector<HTMLElement>(`${rail} [data-thread-list-bar]`)!.getBoundingClientRect()
  const treeEl = root.querySelector<HTMLElement>('[data-testid="org-threads-tree"]')
  const live = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy])')).filter((c) => !c.closest('[data-leaving]')).map((c) => c.dataset.threadId!)
  return {
    treeUnderBar: treeEl ? Math.round(treeEl.getBoundingClientRect().top - bar.bottom) : null,
    scrolled: Math.round(box.getBoundingClientRect().top - root.getBoundingClientRect().top),
    copies: root.querySelectorAll('[data-leaving], [data-testid="thread-leaving"], [data-testid="thread-entry-leaving"]').length,
    // The Tree is made of the list's own groups and rows: only what stands outside it is the List's.
    ofList: Array.from(root.querySelectorAll('[data-testid="org-thread"], [data-testid="org-thread-groups"], .org-thread-list, section[data-group], [data-ack-stay]')).filter((el) => !el.closest('[data-testid="org-threads-tree"]')).length,
    twice: live.filter((id, i) => live.indexOf(id) !== i),
  }
}, RAIL)

/** The Tree is drawn alone where it stands with no stay, within 2 s of the press. */
async function treeAlone(page: Page, rest: Drawn, what: string): Promise<void> {
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  // Alone: no copy of a card that left, nothing of the List beside it, no thread twice. Where it stands
  // is the row he went from (thread-cards-tree-model.ts restoredTop): a card that left for another group
  // took its row there, so the place is read by `rest` only as the place kept, never as a fixed scroll.
  const alone = (d: Drawn) => ({ tree: d.treeUnderBar !== null, copies: d.copies, ofList: d.ofList, twice: d.twice })
  const want = { tree: true, copies: 0, ofList: 0, twice: [] }
  let last: Drawn | null = null
  await expect.poll(async () => alone((last = await drawn(page))), { timeout: 2_000, message: `the Tree alone (${what})` }).toEqual(want).catch((e: unknown) => { note(`the Tree after ${what}`, { ...last }); throw e })
  // It stays so: nothing is put back a moment later, and it does not move by itself.
  const stood = (await drawn(page)).scrolled
  await framesDrawn(page, 20)
  const later = await drawn(page)
  expect(alone(later), `the Tree alone a moment later (${what})`).toEqual(want)
  expect(Math.abs(later.scrolled - stood), `the Tree stands still (${what})`).toBeLessThanOrEqual(1)
  note(`the Tree after ${what}`, { ...last, leftAt: rest.scrolled })
}

/** A thread of the node's own whose row stands whole in the Tree's view, so his press scrolls nothing: its id. */
const rowInView = (page: Page, ids: readonly string[]) => page.evaluate(({ rail, ids }) => {
  const bar = document.querySelector(`${rail} [data-thread-list-bar]`)!.getBoundingClientRect().bottom
  const end = document.querySelector(`${rail} .org-rail-body`)!.getBoundingClientRect().bottom
  const row = Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-testid="org-threads-tree"] li[data-thread-id]`)).find((r) => {
    const b = r.querySelector('button')?.getBoundingClientRect()
    return !!b && ids.includes(r.dataset.threadId ?? '') && b.top >= bar + 8 && b.bottom <= end - 8
  })
  return row?.dataset.threadId ?? ''
}, { rail: RAIL, ids })

/**
 * The Tree with no stay in the list, then the List by a row, that thread's card drawn: where the
 * Tree stood at his press, and the thread. No `want`: a row in the view at the Tree's top; `want`:
 * that thread's row, brought into the view first (a place deep in the Tree).
 */
async function restThenCard(page: Page, want?: string): Promise<{ rest: Drawn; id: string }> {
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  await expect(tree(page).getByTestId('org-thread-show').first()).toBeVisible({ timeout: 20_000 })
  await framesDrawn(page, 8)
  // The Tree folds what the List folds: every group open, so the thread asked for has its row.
  if (want) { await openTreeGroups(page); await rowOf(page, want).getByTestId('org-thread-show').first().scrollIntoViewIfNeeded(); await framesDrawn(page, 8) }
  const id = want ?? await rowInView(page, T.beds)
  expect(id, 'a row of the node\'s own threads is whole in the view').not.toBe('')
  const rest = await drawn(page)
  expect(rest, 'the Tree at rest is drawn alone').toMatchObject({ copies: 0, ofList: 0 })
  if (!want) expect(rest.scrolled, 'the Tree is at its top').toBe(0)
  await rowOf(page, id).getByTestId('org-thread-show').first().click()
  await expect(page.locator(cardSel(id))).toBeVisible({ timeout: 20_000 })
  await framesDrawn(page, 12)
  return { rest, id }
}

test('a card another closed stays as its line in the List, and the Tree is still drawn alone', async ({ page, request }) => {
  await openLook(page, look!, SHORT)
  const { rest, id } = await restThenCard(page)

  // Someone else closes another thread while he looks at it in the List: its card stays as its line. Cards out of his sight are drawn after
  // the ones he sees (cards-soon.tsx), and one not drawn yet, or far from his view, leaves none: so he goes to it first.
  const barrel = page.locator(cardSel(T.barrel))
  await barrel.scrollIntoViewIfNeeded()
  await expect(barrel, 'in his view as it is closed').toBeInViewport()
  await framesDrawn(page, 8)
  await send(request, 'patch', `/api/v1/tasks/${look!.lead}/threads/${T.barrel}`, { close: 'acked' })
  const line = copyOf(page, T.barrel)
  await expect(line, 'the closed card stays as a line').toHaveCount(1, { timeout: 30_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-leaving"][data-ack-stay]`), 'the line is a stay, with its end').toHaveCount(1, { timeout: 10_000 })
  await framesDrawn(page, 12)
  note('the line before the Tree', { ...(await drawn(page)), line: await line.first().evaluate((el) => ({ cls: el.className, height: Math.round(el.getBoundingClientRect().height), until: (el as HTMLElement).dataset.ackUntil ?? null })) })

  await treeAlone(page, rest, 'a card another closed')

  // Back on the List: as React draws it now. The line went with the view it was drawn in (it had no Undo).
  await listKey(page).click()
  await expect(page.locator(GROUPS)).toBeVisible()
  await expect(page.locator(cardSel(id))).toBeVisible({ timeout: 20_000 })
  await framesDrawn(page, 12)
  const back = await drawn(page)
  note('the List after a card another closed', { ...back })
  expect(back.treeUnderBar, 'no Tree on the List').toBeNull()
  expect(back.copies, 'copies of the close motion on the List he came back to').toBe(0)
  expect(back.twice, 'threads drawn twice on the List').toEqual([])
  // The closed thread is where the list draws a closed one (its fold), never as an open card again.
  await expect(page.locator(`${GROUPS} section:not([data-group="closed"]) [data-testid="org-thread"][data-thread-id="${T.barrel}"]`), 'the closed card among the open ones').toHaveCount(0)

  // The Tree again, with no stay left: the same.
  await treeAlone(page, rest, 'the List he came back to')
})

test('a card he acknowledged greys in place in the List, the Tree is drawn alone, and the List has it greyed again', async ({ page }) => {
  await openLook(page, look!, SHORT)
  // A thread with one answer for him, so its Acknowledge reads the whole card, deep in the Tree.
  const { rest, id } = await restThenCard(page, T.beds[2]!)

  // His own Acknowledge of the whole card: it greys where it stands, with the stay's label.
  const card = page.locator(cardSel(id))
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await card.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await answered
  const greyed = page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${id}"][data-ack-stay]`)
  await expect(greyed, 'his card greys in place').toHaveCount(1, { timeout: 10_000 })
  await expect(greyed.getByTestId('thread-ack-stay-label'), 'with its label').toBeVisible()
  const until = await greyed.getAttribute('data-ack-until')
  await framesDrawn(page, 12)

  await treeAlone(page, rest, 'a card he acknowledged')

  // Back on the List: his stay is the list's own (React draws it, with its label and the keys the label
  // carries), so the card is greyed once, on the same clock.
  await listKey(page).click()
  await expect(page.locator(GROUPS)).toBeVisible()
  await expect(greyed, 'his card is greyed again, once').toHaveCount(1, { timeout: 20_000 })
  await expect(greyed.getByTestId('thread-ack-stay-label'), 'its label is there again').toBeVisible()
  expect(await greyed.getAttribute('data-ack-until'), 'its stay ends when it did').toBe(until)
  await framesDrawn(page, 12)
  const back = await drawn(page)
  note('the List after a card he acknowledged', { ...back })
  expect(back.copies, 'copies of the close motion on the List he came back to').toBe(0)
  expect(back.twice, 'threads drawn twice on the List').toEqual([])

  // And the Tree again, the greyed card still in the List behind it.
  await treeAlone(page, rest, 'the List with his greyed card')
})
