/**
 * How the Tree of a Threads list looks and where it stands (experiment threads_cards_tree;
 * web/src/components/org/thread-cards-tree.tsx, web/src/styles/org-requests.css). A review of the
 * real list found these, each held here as its class:
 *
 *  - nothing of the Tree is covered by the bar row kept at the list's top: not its first row when the
 *    Tree first opens over a scrolled list, and no row the Tab key walks to, at any scroll position;
 *  - List and Tree are drawn in one scroll box and each keeps its own place: the place is saved when he
 *    leaves a view (by a row or by the switch) and taken again when he comes back by the switch, on
 *    the second round trip as on the first; the List he comes to from a row is placed by that card;
 *  - the last row he went to a card from is marked as the list's selected row, in both themes, and a
 *    round trip by the switch neither clears nor moves the mark; a reload starts fresh;
 *  - what can be pressed looks pressable and what cannot looks like a heading: every title drawn in
 *    the link colour is inside a key, every key's title is in the link colour, and a task's name
 *    over its threads (no key) is neither;
 *  - the List / Tree switch's picked side is told from the other in both themes (stills).
 * Made-up threads only (thread-look-helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, cardSel } from './thread-leave-stay-helpers'
import { send } from './thread-reply-card-helpers'
import { PARENT, barBottom, cleanLook, listKey, note, openLook, paintOf, rowOf, scroller, seedLook, setScroll, shot, tree, treeKey, type Look } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let look: Look | undefined

test.setTimeout(300_000)
test.beforeAll(async ({ request }) => { look = await seedLook(request, 'Tree look', STAMP) })
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

/** A place deeper than two views of the short window, in the List and in the Tree alike. */
const DEEP = 1238
/** The list's box at a few of the next 70 frames: its scroll, its range and the room kept at its bottom. */
const boxTrace = (page: Page) => page.evaluate((rail) => new Promise<Array<{ frame: number; top: number; max: number; room: string }>>((done) => {
  const box = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const out: Array<{ frame: number; top: number; max: number; room: string }> = []
  let n = 0
  const tick = () => {
    if ([0, 1, 2, 5, 10, 30, 70].includes(n)) out.push({ frame: n, top: Math.round(box.scrollTop), max: box.scrollHeight - box.clientHeight, room: getComputedStyle(box).paddingBottom })
    if (n++ >= 70) done(out); else requestAnimationFrame(tick)
  }
  tick()
}), RAIL)
/** Every write of the box's scroll from now on is kept: what was asked, what the box took, its range then, and who wrote. */
const watchBoxWrites = (page: Page) => page.evaluate((rail) => {
  const box = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
  const writes: unknown[] = []
  ;(window as unknown as { __boxWrites: unknown[] }).__boxWrites = writes
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get() { return own.get!.call(this) as number },
    set(v: number) {
      const max = (this as HTMLElement).scrollHeight - (this as HTMLElement).clientHeight
      own.set!.call(this, v)
      writes.push({ asked: Math.round(v), took: Math.round(own.get!.call(this) as number), max, by: (new Error().stack ?? '').split('\n').slice(2, 5).map((l) => l.trim().slice(0, 100)) })
    },
  })
}, RAIL)
/** The writes kept since watchBoxWrites, and the box's own scroll back as it was. */
const boxWrites = (page: Page) => page.evaluate((rail) => {
  delete (document.querySelector(`${rail} .org-rail-body`) as unknown as { scrollTop?: number }).scrollTop
  return (window as unknown as { __boxWrites: unknown[] }).__boxWrites
}, RAIL)
/** A row of the Tree whole in the view, well below the bar row: its thread id. */
const rowInView = (page: Page) => page.evaluate((rail) => {
  const bar = document.querySelector(`${rail} [data-thread-list-bar]`)!.getBoundingClientRect().bottom
  const end = document.querySelector(`${rail} .org-rail-body`)!.getBoundingClientRect().bottom
  const row = Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-testid="org-threads-tree"] [data-testid="org-request-tree-row"]`)).find((r) => { const b = r.querySelector('button')!.getBoundingClientRect(); return b.top >= bar + 40 && b.bottom <= end - 8 })
  return row?.getAttribute('data-thread-id') ?? ''
}, RAIL)
/** A window short enough that the list and the Tree both scroll. */
const SHORT = { width: 1280, height: 560 }
const top = (page: Page) => scroller(page).evaluate((el) => el.scrollTop)
const paintOfFill = (page: Page, name: string) => page.evaluate((name) => {
  const probe = document.createElement('span')
  probe.style.backgroundColor = `var(${name})`
  document.body.append(probe)
  const c = getComputedStyle(probe).backgroundColor
  probe.remove()
  return c
}, name)
/** What of the Tree the bar row covers: each drawn row, hint and heading whose top is above the bar's bottom while its bottom is below the bar's top. */
const covered = (page: Page) => page.evaluate((rail) => {
  const bar = document.querySelector(`${rail} [data-thread-list-bar]`)?.getBoundingClientRect()
  if (!bar) return []
  return Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-testid="org-threads-tree"] :is(.org-request-tree-open, .org-request-note, .org-threads-tree-task-name)`))
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.height > 0 && r.top < bar.bottom - 0.5 && r.bottom > bar.top + 0.5)
    .map(({ el, r }) => `${(el.textContent ?? '').slice(0, 40)} (${Math.round(bar.bottom - r.top)} px under the bar)`)
}, RAIL)

for (const theme of ['light', 'dark'] as const) {
  test(`the Tree is never under the bar row, and stands where he left it with his row marked (${theme})`, async ({ page }) => {
    await openLook(page, look!, { ...SHORT, theme })
    await shot(page, listKey(page).locator('xpath=..'), `B4-${theme}-list`, 12)

    // The Tree opens over a list scrolled down: its first row is whole below the bar.
    await setScroll(page, DEEP)
    const listLeft = await top(page)
    expect(listLeft, 'the List is deeper than two views').toBeGreaterThan(DEEP - 2)
    await treeKey(page).click()
    await expect(tree(page)).toBeVisible()
    await framesDrawn(page, 8)
    const first = tree(page).getByTestId('org-request-tree-open').first()
    const opened = { bar: await barBottom(page), hint: (await tree(page).getByTestId('org-threads-tree-hint').boundingBox())!.y, row: (await first.boundingBox())!.y, scrollTop: await top(page), covered: await covered(page) }
    note(`B2 the Tree opened over a scrolled list (${theme})`, opened)
    await shot(page, page.locator(RAIL), `B2-${theme}-opened`, 0)
    await shot(page, treeKey(page).locator('xpath=..'), `B4-${theme}-tree`, 12)
    expect.soft(opened.covered, 'parts of the Tree under the bar row when it opens').toEqual([])
    expect.soft(opened.row, 'the first row starts below the bar row').toBeGreaterThanOrEqual(opened.bar - 0.5)

    // The Tab key from the Tree's last key back to its first: no key it lands on is under the bar.
    await setScroll(page, 100_000)
    const keys = tree(page).locator('button')
    const n = await keys.count()
    await keys.last().focus()
    const under: string[] = []
    for (let i = 0; i < n + 2; i++) {
      await page.keyboard.press('Shift+Tab')
      await framesDrawn(page, 2)
      const at = await page.evaluate((rail) => {
        const a = document.activeElement
        const bar = document.querySelector(`${rail} [data-thread-list-bar]`)?.getBoundingClientRect()
        if (!a || !bar || !a.closest('[data-testid="org-threads-tree"]')) return null
        return { text: (a.textContent ?? '').slice(0, 40), short: Math.round(bar.bottom - a.getBoundingClientRect().top) }
      }, RAIL)
      if (!at) break
      if (at.short > 0) under.push(`${at.text} (${at.short} px under the bar)`)
    }
    note(`B2 keys the Tab key left under the bar (${theme})`, { keys: n, under })
    expect.soft(under, 'keys the Tab key landed on under the bar row').toEqual([])

    // Each view keeps its own place: the List he left at 300 is there again, and the Tree where he leaves it now.
    await setScroll(page, DEEP)
    const treeEnd = await top(page)
    expect(treeEnd, 'the Tree is deeper than two views').toBeGreaterThan(DEEP - 2)
    await listKey(page).click()
    await expect(page.locator(`${RAIL} [data-testid="org-thread-groups"]`)).toBeVisible()
    await expect.poll(() => top(page), { timeout: 5_000, message: 'the List is where he left it' }).toBeGreaterThan(listLeft - 1.5)
    const listBack = await top(page)
    await watchBoxWrites(page)
    await treeKey(page).click()
    await expect(tree(page)).toBeVisible()
    // The box over the next 70 frames, and every write of its scroll: a place that is taken and then lost shows here.
    note(`B1 the box after the switch back to the Tree (${theme})`, { frames: await boxTrace(page), writes: await boxWrites(page) })
    note(`B1 a round trip by the switch (${theme})`, { listLeft, listBack, treeEnd, treeBack: await top(page) })
    expect.soft(Math.abs(listBack - listLeft), 'the List stands where he left it (px off)').toBeLessThanOrEqual(1)
    expect.soft(Math.abs((await top(page)) - treeEnd), 'the Tree stands where he left it (px off)').toBeLessThanOrEqual(1)

    // A row takes him to its card; back in the Tree it stands where he left it, his row marked.
    await setScroll(page, 180)
    const left = await top(page)
    expect(left, 'the Tree scrolls in this window').toBeGreaterThan(100)
    const id = await rowInView(page)
    expect(id, 'a row is whole in the view').not.toBe('')
    const picked = rowOf(page, id).getByTestId('org-request-tree-open')
    const was = (await picked.boundingBox())!
    await picked.click()
    await expect(page.locator(cardSel(id))).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => page.evaluate((sel) => { const c = document.querySelector(sel); return !!c && c.contains(document.activeElement) }, cardSel(id)), { timeout: 10_000 }).toBe(true)
    await framesDrawn(page, 12)
    // Where the card's own jump put the List: the List's place when he leaves it again.
    const listAtCard = await top(page)
    await treeKey(page).click()
    await expect(tree(page)).toBeVisible()
    await framesDrawn(page, 8)
    const marked = () => tree(page).locator('[aria-current="true"]').evaluateAll((all) => all.map((el) => el.closest('[data-thread-id]')?.getAttribute('data-thread-id')))
    const back = { left, top: await top(page), rowWas: Math.round(was.y), row: Math.round((await picked.boundingBox())!.y), current: await picked.getAttribute('aria-current'), fill: await picked.evaluate((el) => getComputedStyle(el.parentElement!).backgroundColor), selectedFill: await paintOfFill(page, '--accent-subtle'), marked: await marked() }
    note(`B1 back in the Tree (${theme})`, back)
    await shot(page, page.locator(RAIL), `B1-${theme}`, 0)
    expect.soft(Math.abs(back.top - back.left), 'the Tree stands where he left it (px off)').toBeLessThanOrEqual(1)
    expect.soft(back.row, 'his row is where it was').toBe(back.rowWas)
    expect.soft(back.marked, 'his row alone is marked as the one he came from').toEqual([id])
    expect.soft(back.fill, 'his row has the selected row\'s fill').toBe(back.selectedFill)

    // The second round trip, by the switch: the Tree is where he leaves it NOW, never at the place a row's press saved; the mark stays.
    await setScroll(page, 40)
    const second = await top(page)
    expect(Math.abs(second - left), 'the second place is another one').toBeGreaterThan(50)
    await listKey(page).click()
    await expect(page.locator(`${RAIL} [data-testid="org-thread-groups"]`)).toBeVisible()
    await expect.poll(async () => Math.abs((await top(page)) - listAtCard), { timeout: 5_000, message: 'the List is where the card put it' }).toBeLessThanOrEqual(1)
    await treeKey(page).click()
    await expect(tree(page)).toBeVisible()
    await framesDrawn(page, 8)
    const again = { second, top: await top(page), listAtCard, marked: await marked() }
    note(`B1 the second round trip (${theme})`, again)
    expect.soft(Math.abs(again.top - second), 'the Tree stands where he left it the second time (px off)').toBeLessThanOrEqual(1)
    expect.soft(again.marked, 'the mark is still on the row he came from').toEqual([id])
    // The mark is of this visit: a reload starts fresh.
    await page.reload()
    await expect(tree(page)).toBeVisible({ timeout: 30_000 })
    await expect(tree(page).getByTestId('org-request-tree-open').first()).toBeVisible({ timeout: 30_000 })
    expect.soft(await tree(page).locator('[aria-current="true"]').count(), 'rows marked after a reload').toBe(0)
  })
}

test('what can be pressed in the Tree looks pressable, and a task\'s name over its threads looks like a heading', async ({ page }) => {
  await openLook(page, look!, { width: 1280, height: 900, theme: 'light' })
  await treeKey(page).click()
  await expect(tree(page).getByTestId('org-threads-tree-task')).toBeVisible({ timeout: 20_000 })
  await framesDrawn(page, 6)
  await shot(page, tree(page), 'B3')
  const link = await paintOf(page, '--accent-text')
  const words = await tree(page).evaluate((root) => Array.from(root.querySelectorAll<HTMLElement>('.org-request-tree-title, .org-request-tree-name, .org-request-note:not(.org-request-counts), .org-threads-tree-task-name')).map((el) => {
    const cs = getComputedStyle(el)
    return { text: (el.textContent ?? '').slice(0, 40), key: !!el.closest('button'), colour: cs.color, weight: cs.fontWeight, size: cs.fontSize }
  }))
  const task = words.find((w) => w.text.startsWith('Fruit cage'))
  // A named parent's name is a key (it opens its first sub-thread's card): the fixture draws one.
  const parent = words.find((w) => w.text === PARENT.name)
  expect(parent?.key, 'the Tree draws a named parent, inside its key').toBe(true)
  note('B3 the Tree\'s words', { link, task, parent, thread: words.find((w) => w.key), heading: words.find((w) => w.text === 'From tasks below') })
  expect(words.some((w) => w.key) && !!task, 'the Tree draws thread keys and a task\'s name').toBe(true)
  for (const w of words) expect.soft(w.colour === link, `"${w.text}" is in the link colour exactly when it is a key`).toBe(w.key)
  // The task's name is a heading of the tree: the quiet colour and size of its other headings, never a row's size.
  const heading = words.find((w) => w.text === 'From tasks below')!
  const thread = words.find((w) => w.key)!
  expect.soft(task!.key, 'a task\'s name is no key').toBe(false)
  expect.soft(task!.colour, 'a task\'s name is drawn as the tree\'s headings are').toBe(heading.colour)
  expect.soft(parseFloat(task!.size), 'a task\'s name is smaller than a row\'s title').toBeLessThan(parseFloat(thread.size))
})

test('a row that moved while he was away is where it was when he comes back to the Tree', async ({ page, request }) => {
  await openLook(page, look!, { ...SHORT, theme: 'light' })
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  await setScroll(page, DEEP)
  const left = await top(page)
  const id = await rowInView(page)
  expect(id, 'a row is whole in the view').not.toBe('')
  // A thread of the Tree's first rows with no sub-thread, above the row he picks: closed while he is away, its row goes into the Closed fold.
  const gone = await tree(page).locator('[data-testid="org-request-tree"]').first().evaluate((list, picked) => {
    const row = Array.from(list.children).find((r) => (r.getAttribute('data-thread-id') ?? '').startsWith('th-') && r.getAttribute('data-thread-id') !== picked && !r.querySelector('.org-request-tree-branches'))!
    const next = row.nextElementSibling!
    return { id: row.getAttribute('data-thread-id')!, moved: next.getBoundingClientRect().top - row.getBoundingClientRect().top }
  }, id)
  expect(gone.moved, 'the row that goes takes its height and its gap').toBeGreaterThan(20)
  const picked = rowOf(page, id).getByTestId('org-request-tree-open')
  const was = (await picked.boundingBox())!
  await picked.click()
  await expect(page.locator(cardSel(id))).toBeVisible({ timeout: 20_000 })
  // The page reads the list again with the thread closed, while he is on the List.
  const reread = page.waitForResponse(async (r) => {
    if (r.request().method() !== 'GET' || !r.url().includes(`/api/v1/tasks/${look!.lead}/threads`)) return false
    const body = await r.json().catch(() => null) as { threads?: Array<{ id: string; closed?: unknown }> } | null
    return !!body?.threads?.some((t) => t.id === gone.id && !!t.closed)
  }, { timeout: 30_000 })
  await send(request, 'patch', `/api/v1/tasks/${look!.lead}/threads/${gone.id}`, { close: 'acked' })
  await reread
  await framesDrawn(page, 12)
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  await framesDrawn(page, 12)
  await expect(rowOf(page, gone.id), 'the closed thread\'s row left the open rows').toHaveCount(0)
  const back = { left, top: await top(page), moved: gone.moved, rowWas: Math.round(was.y), row: Math.round((await picked.boundingBox())!.y) }
  note('B1 a row that moved while he was away', back)
  expect.soft(Math.abs(back.row - back.rowWas), 'his row is where it was (px off)').toBeLessThanOrEqual(1)
  expect.soft(Math.abs(back.left - back.top - back.moved), 'the box scrolled by what left above his row, not to the old scroll position (px off)').toBeLessThanOrEqual(2)
})
