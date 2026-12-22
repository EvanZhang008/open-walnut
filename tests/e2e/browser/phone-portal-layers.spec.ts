/**
 * Three layers portalled out of the app shell with a root of their own are phone layers on a phone:
 * the Home board's sheet, the Org chart's sheet and a letter in its reader.
 *
 * 2026-12-22, the UI audit at 393 px: none carried `is-phone-layer`, so the shell's phone rules
 * missed them. The board's close key and its search's clear key took a 28 px tap and its cards'
 * keys 17 to 20 px; the chart's cards and rows 22 to 38 px; a letter's close, attach, dictation
 * and send keys 28 px and its option rows lay their targets on each other.
 *
 * The static twin is tests/web/portal-root-phone-layer.test.ts.
 */
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { PHONE, findSmallTargets, menuButton, openDrawer } from './phone-helpers'

test.use({ viewport: PHONE.viewport, screen: PHONE.screen, deviceScaleFactor: PHONE.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent })

async function boot(page: Page) {
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage is off */ } })
  await page.goto('/')
  await expect(menuButton(page)).toBeVisible({ timeout: 60_000 })
}

const settled = (page: Page, root: string) => page.locator(root).evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))).then(() => undefined))

/** No tap under 44 px in `root`, and none whose centre a neighbour's target takes. */
async function expectFingerTargets(page: Page, root: string, where: string) {
  await settled(page, root)
  const small = await findSmallTargets(page, root, undefined, { covered: true })
  expect(small, `${where}: ${JSON.stringify(small)}`).toEqual([])
}

const BOARD = '[data-testid="home-board"]'

test('the hit test tells a neighbour in the same dialog from a layer above the page', async ({ page }) => {
  // A MADE-UP page. In the dialog, First's target reaches over Second's centre: a stolen tap.
  // Third's target reaches over the centre of Under, a key of the page the dialog is drawn over:
  // another layer, no defect of the page.
  await page.setContent(`<style>
    body { margin: 0 }
    button { all: unset; display: block; box-sizing: border-box; width: 120px; background: #ccc }
    [role=dialog] { position: fixed; left: 0; top: 0; width: 300px; height: 200px; background: #fff }
    #first { position: relative; height: 20px; margin: 30px 0 2px 20px }
    #first::before { content: ''; position: absolute; left: 0; right: 0; top: -12px; height: 44px }
    #second { height: 16px; margin-left: 20px }
    #third { position: absolute; left: 160px; top: 60px; height: 20px }
    #third::before { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 70px }
    #under { position: absolute; left: 160px; top: 100px; height: 44px }
  </style>
  <button id="under">Under</button>
  <div role="dialog"><button id="first">First</button><button id="second">Second</button><button id="third">Third</button></div>`)
  const found = await findSmallTargets(page, 'body', undefined, { covered: true })
  const said = found.map((t) => `${t.tag} "${t.label}"`)
  expect(said, 'a neighbour in the same dialog takes the tap').toContain('button covered by button "Second" by "First"')
  expect(said.filter((s) => s.includes('"Under')), 'a dialog over the page is a layer above it').toEqual([])
})

test('the Home board is a phone layer: its keys, its field and its cards take a finger', async ({ page }) => {
  await boot(page)
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Open task board', exact: true }).first().click()
  const board = page.locator(BOARD)
  await expect(board).toBeVisible()
  await expect(board).toHaveClass(/is-phone-layer/)
  await expectFingerTargets(page, BOARD, 'the board at rest')

  // The search at phone sizes: its words are 16 px (a phone zooms into smaller ones) and the clear key takes a finger.
  const search = board.locator('.home-board-search input')
  await expect(search).toHaveCSS('font-size', '16px')
  await search.fill('zz')
  await expect(board.locator('.home-board-search .wn-field-key')).toBeVisible()
  await expectFingerTargets(page, BOARD, 'the board with words in its search')
  await search.fill('')

  // By status every open task has a card: its title, Snooze and Done.
  await board.getByText('By status', { exact: true }).tap()
  await expect(board).toHaveAttribute('data-mode', 'status')
  await expect(board.locator('.home-board-card').first()).toBeVisible()
  await expectFingerTargets(page, BOARD, 'the cards by status')
  // A card's keys stand on a line of their own under its state, and a card with no keys gains no room for them.
  const card = board.locator('.home-board-card', { has: page.locator('.home-board-actions') }).first()
  const lines = await card.evaluate((el) => ({ state: el.querySelector('.home-board-state')!.getBoundingClientRect().bottom, keys: el.querySelector('.home-board-actions')!.getBoundingClientRect().top }))
  expect(lines.keys, 'the keys under the state line').toBeGreaterThanOrEqual(lines.state)
  // In a column wide enough for both (a short state, a phone on its side) the keys keep their own line too.
  await expect(card.locator('.home-board-actions')).toHaveCSS('flex-basis', '100%')
  // A card's small words read 12 px.
  expect(await board.locator('.home-board-card .home-board-actions > button').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(12)

  // On its side the head is one row: the cards with their grip, and the search's words whole.
  await page.setViewportSize({ width: 844, height: 390 })
  await board.getByText('By pin', { exact: true }).tap()
  await expect(board).toHaveAttribute('data-mode', 'pin')
  await expect(board.locator('.home-board-card .home-board-drag').first()).toBeVisible()
  await expectFingerTargets(page, BOARD, 'the cards by pin, the phone on its side')
  for (const [width, height] of [[844, 390], [768, 800], [701, 800]] as const) {
    await page.setViewportSize({ width, height })
    await expect.poll(() => search.evaluate((input: HTMLInputElement) => {
      const cs = getComputedStyle(input)
      const probe = document.createElement('span')
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};letter-spacing:${cs.letterSpacing}`
      probe.textContent = input.placeholder
      document.body.append(probe)
      const words = probe.getBoundingClientRect().width
      probe.remove()
      return input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - words
    }), `${width} px: the search keeps room for "Search tasks"`).toBeGreaterThanOrEqual(0)
  }
  // The field stands its mic beside the words: no rule of a phone layer pads the box for a mic laid over it.
  await expect(search).toHaveCSS('padding-right', '0px')
})

test('the Org chart is a phone layer: its cards, its rows and the role name take a finger', async ({ page }) => {
  await boot(page)
  await openDrawer(page)
  await page.getByTestId('sidebar-org').click()
  await page.getByTestId('org-open-chart').click()
  const chart = page.getByTestId('org-chart')
  await expect(chart).toBeVisible()
  await expect(chart).toHaveClass(/is-phone-layer/)
  await expectFingerTargets(page, '[data-testid="org-chart"]', 'the chart')
  // A project unfolded: its task rows.
  await chart.locator('.oc-project-btn').first().tap()
  await expect(chart.locator('.oc-task').first()).toBeVisible()
  await expectFingerTargets(page, '[data-testid="org-chart"]', 'the chart with a project open')
  // The role's name keeps its line: the Founder card is no taller for its 44 px target.
  const name = chart.locator('.oc-founder .org-name-edit')
  const card = chart.locator('.oc-founder')
  const nameBox = (await name.boundingBox())!
  const cardBox = (await card.boundingBox())!
  expect(nameBox.height).toBeGreaterThanOrEqual(44)
  expect(cardBox.height).toBeLessThan(64)
  expect(nameBox.y, 'its box stays inside the card').toBeGreaterThanOrEqual(cardBox.y)
  expect(nameBox.y + nameBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height)
  // A short name of the user's own ("CEO") is a finger wide too: the box no longer shrinks to its words.
  await expect(name).toHaveCSS('min-width', '44px')
  await page.setViewportSize({ width: 320, height: 568 })
  await expectFingerTargets(page, '[data-testid="org-chart"]', 'the chart at 320 px')
})

test('a letter in its reader is a phone layer: its tools, its option rows and its boxes take a finger', async ({ page }) => {
  // A MADE-UP letter, answered by this tab's routes only: nothing is written anywhere.
  const letter = {
    id: 'pwn-layer-letter-1', subject: 'Pick the bed order', type: 'action_required', bodyFormat: 'markdown',
    textPreview: 'Two options for the spring beds.', createdAt: Date.now() - 30 * 60_000, read: false, pinned: false, archived: false,
    sender: { sessionId: 'pwn-layer-session', sessionTitle: 'Bed planning', taskTitle: 'Plan the spring beds', project: 'Garden', host: 'local' },
    actions: [{ id: 'a', label: 'North first' }, { id: 'b', label: 'South first' }],
  }
  await page.route('**/api/v1/human-inbox**', (route) => route.request().method() === 'GET' ? route.fulfill({ json: [letter] }) : route.fulfill({ json: { ok: true } }))
  await page.route(`**/api/v1/human-inbox/${letter.id}`, (route) => route.request().method() === 'GET' ? route.fulfill({ json: { ...letter, body: 'Pick which bed to prepare first.', thread: [] } }) : route.fulfill({ json: { ok: true } }))
  await boot(page)
  await page.locator('.phone-topbar').getByTestId('phone-bell').tap()
  const center = page.locator('.notification-panel')
  await expect(center).toBeVisible()
  await center.getByRole('button', { name: /^Inbox/ }).tap()
  await center.locator('.hib-list').first().getByRole('button', { name: letter.subject, exact: true }).tap()
  const reader = page.locator('.hib-reader-overlay')
  await expect(reader).toBeVisible()
  await expect(reader).toHaveClass(/is-phone-layer/)
  await expectFingerTargets(page, '.hib-reader-overlay', 'the reader')
  // The reply box's keys are drawn as on a page: a 44 px tap, a 36 px circle 4 px clear of the box.
  const reply = reader.getByPlaceholder('Reply to this letter…')
  await reply.fill('zz')
  const send = reader.locator('.wn-input-send').first()
  await expect(send).toBeEnabled()
  await expect(send).toHaveCSS('padding-top', '4px')
  expect((await send.boundingBox())!.width).toBeGreaterThanOrEqual(44)
  await expectFingerTargets(page, '.hib-reader-overlay', 'the reader with words in its reply')
  await reply.fill('')
  // At a phone's usual width the head still shows Pin and Archive beside the close key.
  await expect(reader.getByRole('button', { name: 'Pin', exact: true })).toBeVisible()
  await expect(reader.getByRole('button', { name: 'Archive', exact: true })).toBeVisible()
  // Its option rows are a finger tall, so one's target never lies on the next.
  for (const row of await reader.locator('.hib-action-btn').all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // A narrow head folds Pin and Archive into More: More and the close key stand a target apart.
  await page.setViewportSize({ width: 320, height: 568 })
  const more = reader.getByTestId('letter-reader-more')
  await expect(more).toBeVisible()
  await expectFingerTargets(page, '.hib-reader-overlay', 'the reader at 320 px')
  const gap = await reader.evaluate((el) => {
    const a = el.querySelector('[data-testid="letter-reader-more"]')!.getBoundingClientRect()
    const b = el.querySelector('.hib-reader-close')!.getBoundingClientRect()
    return b.left - a.right
  })
  expect(gap, 'two 28 px keys with 44 px targets: 16 px between them').toBeGreaterThanOrEqual(16)
  // The note under the option rows, scrolled to the middle of the body: its keys and the reply bar's stay apart.
  await reader.getByPlaceholder('Optional note to send with your choice').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expectFingerTargets(page, '.hib-reader-overlay', 'the reader at 320 px, the note in sight')
})

test('a chip in a phone layer takes a finger: the mail account dialog and its scroller of services', async ({ page }) => {
  await boot(page)
  await openDrawer(page)
  await page.getByTestId('sidebar-core-app-mail').click()
  // The dialog is opened and closed: nothing is typed, nothing is added.
  await page.getByTestId('mail-add-account').first().click()
  const dialog = page.getByTestId('mail-add-dialog')
  await expect(dialog).toBeVisible()
  await expect(page.locator('.app-modal-overlay.is-phone-layer')).toBeVisible()
  await expect(dialog.locator('.mail-setup-options .wn-chip').first()).toBeVisible()
  await expectFingerTargets(page, '[data-testid="mail-add-dialog"]', 'the dialog')
  // The services' scroller holds its rows whole: a chip's target makes nothing to scroll.
  expect(await dialog.locator('.mail-setup-options').evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  await page.setViewportSize({ width: 320, height: 568 })
  await expectFingerTargets(page, '[data-testid="mail-add-dialog"]', 'the dialog at 320 px')
  await page.keyboard.press('Escape')
})
