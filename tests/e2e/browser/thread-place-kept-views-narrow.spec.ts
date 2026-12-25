/**
 * He types half a reply in a card far down Time, looks at another view of the same Threads list and
 * comes back: the card stands where it stood and his words are in its field, on a phone as on a wide
 * window (web/src/components/org/thread-list-bar-model.ts barStays).
 *
 * On a phone the list's bar row with the older cards' line in it was too tall to stay at the top, and
 * the keys of the views left with it: he had to go up to the list's start to press one, so the place
 * kept was that start, thousands of px from the card he was typing in. The keys stay now, and only the
 * lines there is no room for scroll away.
 *
 * Made-up threads (thread-place-helpers.ts) with three cards unread from before the sweep, a task shown
 * as its Threads only. At 390 x 844, 390 x 700 (no room for By thread / By conversation either, so that
 * way out is not walked there) and 1440 x 900, by List, by Tree and by By conversation:
 *  1. scrolled to the middle, the key he presses is in his view and under his pointer: no scroll before the press;
 *  2. back in Time by thread the card is within 1 px of where it stood, his words in its field;
 *  3. at the list's start every line of the row shows whole, and scrolled down the older cards' line is
 *     under the lines that stay; at 390 the keyboard still reaches its key, which brings the start back.
 *
 * VIEWS_SHOTS=<dir>: pictures of the row at the start and scrolled.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { setPanelMode } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdPanelCountLock } from './panel-count-lock'
import { framesDrawn } from './thread-close-motion-helpers'
import { ALL_FLAGS, LIMIT_PX, PHONE, TEST_PORT, WIDE, back, cleanPlaces, openOnly, pick, read, seedPlaces, toMiddle, type Scope, type Seeded, type View } from './thread-place-helpers'
import { cardBefore, holdSweepMoment } from './thread-sweep-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.VIEWS_SHOTS ?? ''
const FLAGS = [...ALL_FLAGS, 'threads_keys_below']
const WORDS = 'Half a reply that is not sent yet, about the rows'
const OLDER = '[data-testid="thread-sweep-older"]'
/** Each way out of Time by thread: the key he presses, and the one that brings him back. */
const WAYS: ReadonlyArray<{ to: View; key: string; home: string }> = [
  { to: 'list', key: 'org-threads-view-list', home: 'org-threads-view-time' },
  { to: 'tree', key: 'org-threads-view-tree', home: 'org-threads-view-time' },
  { to: 'time-conversation', key: 'org-threads-time-conversation', home: 'org-threads-time-thread' },
]
const SIZES = [
  { size: PHONE, ways: WAYS },
  { size: { ...PHONE, height: 700 }, ways: WAYS.filter((w) => w.to !== 'time-conversation') },
  { size: WIDE, ways: WAYS },
]

let s: Seeded | undefined
let releaseMoment: Awaited<ReturnType<typeof holdSweepMoment>> | undefined

test.setTimeout(10 * 60_000)
test.use({ actionTimeout: 20_000, deviceScaleFactor: 1 })
// The panel count is one value the whole fixture shares: hold it while each test here runs.
holdPanelCountLock('test')

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  s = await seedPlaces(request, STAMP, { only: true })
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseMoment = await holdSweepMoment(request, walnutHome)
  // Three cards unread from before the sweep: the older cards' line in the bar row.
  const file = `${walnutHome}/org/threads/${s.pane.task}.json`
  const was = JSON.parse(fs.readFileSync(file, 'utf8')) as { threads: unknown[] }
  const threads = [...was.threads, ...[1, 2, 3].map((n) => cardBefore(STAMP, `th-0d${n}`.padEnd(15, '0'), `Old bed ${n}`))]
  fs.writeFileSync(file, JSON.stringify({ ...was, threads }))
  await expect.poll(async () => (((await (await request.get(`/api/v1/tasks/${s!.pane.task}/threads`)).json()) as { threads?: unknown[] }).threads ?? []).length, { timeout: 60_000 }).toBe(threads.length)
})
test.afterAll(async ({ request }) => { await releaseMoment?.(request); await cleanPlaces(request, s) })

/** `el` is whole in the list's box and is what his pointer meets at its middle. */
const atHand = (el: Locator, box: string): Promise<boolean> => el.evaluate((el, box) => {
  const r = el.getBoundingClientRect(), b = document.querySelector(box)!.getBoundingClientRect()
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  return r.height > 0 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 && !!hit && (el.contains(hit) || hit.contains(el))
}, box)

/** The first card whose top stands well inside the view, below the bar row and what it covers. */
const cardInView = (page: Page, scope: Scope): Promise<string | null> => page.evaluate((scope) => {
  const top = document.querySelector(scope.box)!.getBoundingClientRect().top + 130
  const card = Array.from(document.querySelectorAll<HTMLElement>(`${scope.root} li.org-thread[data-thread-id]:not([data-copy])`)).find((el) => el.getBoundingClientRect().top > top)
  return card?.dataset.threadId ?? null
}, scope)

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

for (const { size, ways } of SIZES) {
  const at = `${size.width} x ${size.height}`
  test(`half a reply typed far down Time, ${at}: another view and back leaves the card where it stood`, async ({ page }) => {
    const scope = await openOnly(page, { width: 1256, height: 775, theme: size.theme }, [s!.pane], async () => { await pinPageFlags(page, FLAGS); await setPanelMode(page, '1') })
    await page.setViewportSize({ width: size.width, height: size.height })
    const inList = (testId: string) => page.locator(`${scope.root} [data-testid="${testId}"]`)
    const older = page.locator(`${scope.root} ${OLDER}`)
    await expect(older).toBeVisible({ timeout: 30_000 })
    await pick(page, scope, 'time-thread')
    await page.locator(scope.box).evaluate((el) => { el.scrollTop = 0 })
    await framesDrawn(page, 20)
    for (const [name, el] of [['the older cards\' line', older], ['List', inList('org-threads-view-list')], ['By conversation', inList('org-threads-time-conversation')]] as const) {
      expect(await atHand(el, scope.box), `at the list's start ${name} shows whole`).toBe(true)
    }
    await shot(page, `${size.width}x${size.height}-start`)
    // As he scrolls down from the start, a line that goes slides under the keys: at every step they are whole and nothing is over them.
    for (let top = 8; top <= 160; top += 8) {
      await page.locator(scope.box).evaluate((el, top) => { el.scrollTop = top }, top)
      expect(await atHand(inList('org-threads-view-list'), scope.box), `scrolled ${top} px, List shows whole`).toBe(true)
      if (top === 48) await shot(page, `${size.width}x${size.height}-sliding`)
    }

    for (const { to, key, home } of ways) {
      const what = `${at}, by ${to}`
      await pick(page, scope, 'time-thread')
      expect(await toMiddle(page, scope, 'time-thread'), `${what}: the list scrolls`).toBe(true)
      const id = await cardInView(page, scope)
      expect(id, `${what}: a card starts in his view`).not.toBeNull()
      const field = page.locator(`${scope.root} li.org-thread[data-thread-id="${id}"]:not([data-copy]) textarea`).last()
      await field.click()
      await field.fill('')
      await page.keyboard.type(WORDS, { delay: 10 })
      await framesDrawn(page, 40)
      const was = await read(page, scope, 'time-thread', id)
      expect(was.top, `${what}: he is far down`).toBeGreaterThan(2000)
      await shot(page, `${size.width}x${size.height}-${to}-typed`)
      // The key is where he is: nothing scrolls to reach it. (Soft: a build without that says how far the card went too.)
      expect.soft(await atHand(inList(key), scope.box), `${what}: the key of the view is in his view`).toBe(true)
      if (size.width < 640) expect(await atHand(older, scope.box), `${what}: the older cards' line is not over his cards`).toBe(false)
      await inList(key).click()
      await expect.poll(async () => (await read(page, scope, to)).view, { message: `${what}: the other view shows` }).toBe(to)
      await framesDrawn(page, 45)
      await inList(home).click()
      const { now, diff } = await back(page, scope, 'time-thread', was)
      console.log(`[views] ${JSON.stringify({ what, card: id, before: was.offset, after: now.offset, diff, scrollBefore: was.top, scrollAfter: now.top, focus: await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName) })}`)
      expect(diff, `${what}: the card he types in is drawn`).not.toBeNull()
      expect(diff!, `${what}: the card he types in is where it stood`).toBeLessThanOrEqual(LIMIT_PX)
      await expect(field, `${what}: his words are in its field`).toHaveValue(WORDS)
      await shot(page, `${size.width}x${size.height}-${to}-back`)
    }

    if (size.width > 640) return
    // The keyboard: the key of a line that scrolled away brings the list's start back, never the focus where he cannot see it.
    const olderKey = inList('thread-sweep-older-ack')
    await inList('org-threads-view-time').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(olderKey).toBeFocused()
    await expect.poll(() => atHand(olderKey, scope.box), { message: `${at}: the key he tabbed to is in his view` }).toBe(true)
  })
}
