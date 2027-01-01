/**
 * A turn says how far it is and then the answer it owes, and both are filed with one time (src/core/org/reply-card-earlier.ts). On every view of
 * the Threads list they stand as the thread keeps them, the progress over the answer (web/src/components/org/RequestCard.tsx bySaid): in the card's
 * look and the lighter one, at a desk's and a phone's width, before and after a reload. Real server, invented garden threads.
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view']
const ID = 'th-0e9a10000000', FIRST = 'The well is measured, the pump is next.', THEN = 'The pump lifts forty litres a minute.'
const VIEWS: Record<string, (page: Page) => Promise<void>> = {
  List: async () => {},
  'By conversation': async (page) => {
    await at(page, 'org-threads-view-time').click()
    // A narrow list keeps the two ways of Time in a menu.
    const way = at(page, 'thread-time-way'), wide = at(page, 'org-threads-time-conversation')
    await expect(way.or(wide).filter({ visible: true }).first()).toBeVisible()
    if (await wide.isVisible()) await wide.click()
    else { await way.click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() }
  },
  Card: async (page) => { await at(page, 'org-threads-view-card').click() },
}
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString(), once = ago(20), req = 'tm-0e9a00000001'
  const said = (n: number, text: string, more: object = {}) => ({ name: `A${n}`, id: `rp-0e9a0000000${n}`, at: once, filedAt: once, kind: 'update', said: true, from: 'answer', placed: true, text, in: req, n: n + 1, ...more })
  look = await seedLook(request, 'Equal times', STAMP, ({ thread }) => [
    { ...thread(ID, 'The garden well', [{ id: req, at: ago(60), text: 'how much does the pump move', via: 'chat', by: 'human', readsNothing: true, req: 1, n: 1, in: req, round: 'A', asks: 'How much does the pump move?',
      answer: { text: THEN, at: once, part: true, interim: true }, replies: [said(1, FIRST, { noAnswer: true }), said(2, THEN)] }], 20), state: 'working', reqs: [{ id: req, n: 1, said: 'wip' }] },
  ])
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

/** Where each of the two stands, from the top of the page; the card of the Card view is brought up first. */
async function tops(page: Page, view: string): Promise<[number, number]> {
  const words = (text: string) => at(page, 'org-threads').first().getByText(text, { exact: true }).filter({ visible: true }).first()
  for (let i = 0; view === 'Card' && i < 60 && !(await words(THEN).count()); i++) { await at(page, 'one-card-next').click(); await framesDrawn(page, 6) }
  await words(THEN).scrollIntoViewIfNeeded()
  const top = async (text: string) => { await expect(words(text)).toBeVisible(); return (await words(text).boundingBox())!.y }
  return [await top(FIRST), await top(THEN)]
}

for (const width of [1568, 390]) for (const [lookName, lighter] of [['the card', false], ['the lighter card', true]] as const) for (const [view, go] of Object.entries(VIEWS)) {
  test(`${width}, ${lookName}, ${view}: the progress stands over the answer said with it, also after a reload`, async ({ page }) => {
    const size = async (w: number) => page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 })
    await preparePage(page, { width: 1568, height: 900, theme: 'light' }, lighter ? [...FLAGS, 'threads_light_card'] : FLAGS, lighter ? [] : ['threads_light_card'])
    await openLead(page, look!.project, T.beds[38]!)
    await size(width)
    await go(page)
    await framesDrawn(page, 8)
    const [first, then] = await tops(page, view)
    await shot(page, at(page, 'org-threads').first(), `${width}-${lighter ? 'light' : 'card'}-${view.replace(' ', '-')}`)
    expect(first, 'on the page as it opened').toBeLessThan(then)
    await size(1568)
    await page.reload()
    await expect(at(page, 'org-threads').first()).toBeVisible({ timeout: 60_000 })
    await size(width)
    await framesDrawn(page, 8)
    const [firstAgain, thenAgain] = await tops(page, view)
    expect(firstAgain, 'after a reload').toBeLessThan(thenAgain)
  })
}
