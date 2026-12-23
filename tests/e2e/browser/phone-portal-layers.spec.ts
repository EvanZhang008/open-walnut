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
import { expect, test, type Locator, type Page } from '@playwright/test'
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

/** A new draft on the phone's session page: the folder picker and the model picker open from it. */
async function openDraft(page: Page) {
  await boot(page)
  await page.locator('.new-launcher-btn').first().click()
  const draft = page.locator('.main-page-session-column.is-mobile-active .draft-session-panel')
  await expect(draft).toBeVisible({ timeout: 15_000 })
  return draft
}

// 2026-12-22, measured at 393 px: popped out to the body, a draft's two pickers stood off the phone
// layer. The folder list showed two 30 px rows in the 257 px above its pill, its host chips and
// its path key had no target; the model picker's engine keys were 40 px wide.
test('a draft\'s folder picker is a phone layer: its rows, chips and path key take a finger, and it shows its list', async ({ page }) => {
  const draft = await openDraft(page)
  // Opened, a path typed and cleared: nothing is started and no folder is made.
  await draft.locator('.draft-composer-bar .session-action-chip').first().click()
  const picker = page.locator('.session-path-selector.is-phone-layer')
  await expect(picker).toBeVisible()
  await expectFingerTargets(page, '.session-path-selector', 'the folder picker')
  // Taller than the room above its pill, inside the window: its list holds four rows at least.
  const box = (await picker.boundingBox())!
  expect(box.y + box.height, 'its foot is inside the window').toBeLessThanOrEqual(PHONE.viewport.height - 11)
  expect(box.height, 'the height its phone rule gives it, not the room above its pill').toBeGreaterThanOrEqual(440)
  expect((await picker.locator('.sps-path-list').boundingBox())!.height, 'room for four rows').toBeGreaterThanOrEqual(176)
  const tabs = await picker.locator('.sps-host-tab').evaluateAll((all) => all.map((t) => Math.round(t.getBoundingClientRect().width)))
  expect(tabs.length, 'the host tabs').toBeGreaterThan(0)
  expect(tabs.filter((w) => w < 44), `each host tab is a finger wide: ${tabs.join(' ')}`).toEqual([])

  // The pointer rests on the box, not where the pill was: a row under a resting pointer becomes
  // the active one, and the completion's ghost is the first row's.
  await picker.locator('input').first().hover()
  await picker.locator('input').first().fill('/tm')
  await expect(picker.locator('.sps-status-btn')).toBeVisible()
  await expect(picker.locator('.sps-path-item').first()).toBeVisible()
  const rows = await picker.locator('.sps-path-item').evaluateAll((all) => all.map((r) => Math.round(r.getBoundingClientRect().height)))
  expect(rows.filter((h) => h < 44), `each row is a finger tall: ${rows.join(' ')}`).toEqual([])
  await expectFingerTargets(page, '.session-path-selector', 'the folder picker with a path typed')
  // The completion's ghost lies on the typed words: the same type size, the same line, the same start.
  await expect(picker.locator('.sps-ghost-overlay')).toBeVisible()
  const ghost = await picker.evaluate((el) => {
    const input = el.querySelector('input')!
    const typed = el.querySelector('.sps-ghost-typed')!
    const i = input.getBoundingClientRect()
    const t = typed.getBoundingClientRect()
    const ci = getComputedStyle(input)
    return {
      type: [ci.fontSize, getComputedStyle(typed).fontSize],
      line: Math.abs(i.top + i.height / 2 - (t.top + t.height / 2)),
      start: Math.abs(i.left + parseFloat(ci.borderLeftWidth) + parseFloat(ci.paddingLeft) - t.left),
    }
  })
  expect(ghost.type[1], 'the ghost\'s type size').toBe(ghost.type[0])
  expect(ghost.line, 'the ghost\'s line against the box\'s middle').toBeLessThanOrEqual(1.5)
  expect(ghost.start, 'where the ghost\'s words start').toBeLessThanOrEqual(1)
  await picker.locator('input').first().fill('')
  await page.setViewportSize({ width: 320, height: 568 })
  await expectFingerTargets(page, '.session-path-selector', 'the folder picker at 320 px')
  // It covers the pill it opened from: its own close key leaves it.
  await picker.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(picker).toBeHidden()
})

test('a draft\'s model picker is a phone layer: its engine keys and rows take a finger', async ({ page }) => {
  const draft = await openDraft(page)
  // Opened and looked at: no model is picked.
  await draft.locator('.composer-model-pill').first().click()
  const picker = page.locator('.model-picker.is-phone-layer')
  await expect(picker).toBeVisible()
  await expectFingerTargets(page, '.model-picker', 'the model picker')
  const keys = await picker.locator('.model-picker-rail :is(.wn-tab, .provider-rail-item)').evaluateAll((all) => all.map((k) => Math.round(k.getBoundingClientRect().width)))
  expect(keys.length, 'the engine rail').toBeGreaterThan(0)
  expect(keys.filter((w) => w < 44), `each engine key is a finger wide: ${keys.join(' ')}`).toEqual([])
  const box = (await picker.boundingBox())!
  expect(box.y + box.height, 'its foot is inside the window').toBeLessThanOrEqual(PHONE.viewport.height - 11)
  // Another engine's models come with a filter where it has many: its words fit its column.
  await picker.locator('.model-picker-rail .wn-tab').nth(1).click()
  const filter = picker.locator('.model-picker-filter')
  if (await filter.count()) await expect(filter).toHaveAttribute('placeholder', 'Filter…')
  await page.setViewportSize({ width: 320, height: 568 })
  await expectFingerTargets(page, '.model-picker', 'the model picker at 320 px')
})

/** What is in sight and names a key: a cap, a hint, or anything under the keyboard-only mark. Words to type ("@?") are no key. */
const keyNamesInSight = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('kbd, .wn-key-hint, .wn-keyboard-only'))
  .filter((el) => el.getClientRects().length > 0 && !el.closest('.wn-typed-hint'))
  .map((el) => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').split(' ')[0]} "${(el.textContent ?? '').trim().slice(0, 24)}"`))

// 2026-12-22, measured at 393 px on a touch screen: the mention palette and the folder picker each
// ended in two lines of key hints (51 px), the file popup in one, and the host row said "Shift+Tab".
test('a touch screen shows nothing that names a key: the mention palette, the file popup and the folder picker', async ({ page }) => {
  const draft = await openDraft(page)
  // Typed and cleared, opened and closed: nothing is sent, nothing is started.
  const input = draft.locator('.chat-input-textarea').first()
  await input.click()
  await input.pressSequentially('@')
  const palette = page.locator('.mention-palette')
  await expect(palette).toBeVisible()
  // Its foot keeps one hint, the words to type for recent folders: a touch keyboard has those.
  const foot = palette.locator('.wn-menu-foot')
  await expect(foot).toHaveCount(1)
  await expect(foot.locator('.wn-typed-hint')).toHaveText(/recents/)
  await expect(foot.locator('.wn-typed-hint')).toBeVisible()
  expect((await foot.boundingBox())!.height, 'one line, where two lines of keys were').toBeLessThanOrEqual(34)
  // A group still says what a tap on its rows does; the key before the words is gone.
  const verb = palette.locator('.mention-group-verb').first()
  await expect(verb).toBeVisible()
  await expect(verb).toContainText('inserts a')
  await expect(verb.locator('kbd')).toBeHidden()
  expect(await keyNamesInSight(page), 'the mention palette').toEqual([])

  await input.fill('')
  await input.pressSequentially('@?')
  const files = page.locator('.file-mention-popup')
  await expect(files).toBeVisible()
  // Its foot holds keys only here: the whole foot is gone.
  await expect(files.locator('.wn-menu-foot')).toHaveCount(1)
  await expect(files.locator('.wn-menu-foot')).toBeHidden()
  expect(await keyNamesInSight(page), 'the file popup').toEqual([])
  await input.fill('')

  await draft.locator('.draft-composer-bar .session-action-chip').first().click()
  const picker = page.locator('.session-path-selector.is-phone-layer')
  await expect(picker).toBeVisible()
  await expect(picker.locator('.wn-menu-foot')).toHaveCount(1)
  await expect(picker.locator('.sps-host-hint')).toHaveCount(1)
  expect(await keyNamesInSight(page), 'the folder picker').toEqual([])
  // The foot's two lines went to the list.
  expect((await picker.locator('.sps-path-list').boundingBox())!.height, 'the list has the foot\'s room').toBeGreaterThanOrEqual(300)
  await picker.locator('input').first().fill('/tm')
  await expect(picker.locator('.sps-status-btn')).toBeVisible()
  await expect(picker.locator('input').first()).toHaveAttribute('placeholder', 'Type your path…')
  expect(await keyNamesInSight(page), 'the folder picker with a path typed').toEqual([])
  await picker.locator('input').first().fill('')
})

// 2026-12-23, measured at 393 px on a touch screen: the mention palette closed by Esc and went up
// a folder by the left arrow. A finger had neither, and a folder row's Select showed on hover alone.
test('a finger closes the mention palette, goes up a folder and sees each folder row\'s Select', async ({ page }) => {
  /** A key's own box, and whether a point 20 px off its centre each way is still the key. */
  const fingerTakes = (key: Locator) => key.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
    return [[-20, 0], [20, 0], [0, -20], [0, 20]].map(([dx, dy]) => el.contains(document.elementFromPoint(cx + dx, cy + dy)))
  })
  const draft = await openDraft(page)
  // Typed, tapped and cleared: nothing is sent, nothing is started, no row's Select is pressed.
  const input = draft.locator('.chat-input-textarea').first()
  await input.click()
  await input.pressSequentially('@')
  const palette = page.locator('.mention-palette')
  await expect(palette).toBeVisible()
  const close = palette.locator('.mention-close')
  await expect(close).toBeVisible()
  // The close key keeps the head's right end and takes a finger: 20 px off its centre is still it.
  const [closeBox, headBox] = [(await close.boundingBox())!, (await palette.locator('.mention-head').boundingBox())!]
  expect(headBox.x + headBox.width - (closeBox.x + closeBox.width), 'the close key at the right end').toBeLessThanOrEqual(12)
  expect(headBox.height, 'the head is a finger tall').toBeGreaterThanOrEqual(44)
  expect(await fingerTakes(close), 'a 44 px target around the close key').toEqual([true, true, true, true])
  // The line under the head runs under the key too: the head draws it, the tab strip does not.
  expect(await palette.locator('.mention-head').evaluate((el) => [getComputedStyle(el).boxShadow !== 'none', getComputedStyle(el.querySelector('.mention-tabs')!).boxShadow])).toEqual([true, 'none'])
  await close.tap()
  await expect(palette).toBeHidden()
  // The composer keeps its words and its caret: the key closed the palette, nothing else.
  await expect(input).toHaveValue('@')
  await expect(input).toBeFocused()

  await input.fill('')
  await input.pressSequentially('@')
  await expect(palette).toBeVisible()
  // Every folder row shows its Select without a hover; at the start there is no key up.
  const dirs = palette.locator('.mention-row', { has: page.locator('.mention-into') })
  await expect(dirs.first()).toBeVisible({ timeout: 30_000 })
  await expect(palette.locator('.mention-up')).toHaveCount(0)
  const n = await dirs.count()
  expect(n, 'the fixture has folders').toBeGreaterThan(1)
  for (let i = 0; i < n; i++) await expect(dirs.nth(i).locator('.mention-pick-btn')).toBeVisible()
  // Into a folder by its row (the list was scrolled to reach it), then up by the key a finger has
  // for the left arrow: it stands in the head, in sight wherever the list is.
  await dirs.first().scrollIntoViewIfNeeded()
  await dirs.first().locator('.mention-title').tap()
  await expect(input).toHaveValue(/^@.+\/$/)
  const up = palette.locator('.mention-up')
  await expect(up).toBeVisible()
  const [upBox, closeNow, headNow] = [(await up.boundingBox())!, (await close.boundingBox())!, (await palette.locator('.mention-head').boundingBox())!]
  expect(upBox.y >= headNow.y && upBox.y + upBox.height <= headNow.y + headNow.height, 'the key up stands in the head').toBe(true)
  expect(closeNow.x + closeNow.width / 2 - (upBox.x + upBox.width / 2), 'the two keys\' targets meet and do not overlap').toBeGreaterThanOrEqual(44)
  expect(await fingerTakes(up), 'a 44 px target around the key up').toEqual([true, true, true, true])
  await up.tap()
  // Back at the start, however the text spells it (a draft with no folder starts at "~", and the
  // host spells that folder out): the key is gone, so a second tap has nothing to press.
  await expect(up).toHaveCount(0)
  await expect(palette.locator('.mention-group-verb').filter({ hasText: /\u00b7 in / })).toHaveCount(0)
  await expect(palette).toBeVisible()
  // A filter typed inside a folder keeps the key: the text still names the folder.
  await dirs.first().scrollIntoViewIfNeeded()
  await dirs.first().locator('.mention-title').tap()
  await input.pressSequentially('zz')
  await expect(up).toBeVisible()
  await input.fill('')
})

test.describe('a narrow window with a keyboard', () => {
  test.use({ hasTouch: false, isMobile: false })

  // The hints go with the touch screen, not with the width: a pointer that is fine has keys beside it.
  test('keeps its key hints at a phone\'s width', async ({ page }) => {
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'this page has a fine pointer').toBe(false)
    const draft = await openDraft(page)
    const input = draft.locator('.chat-input-textarea').first()
    await input.click()
    await input.pressSequentially('@')
    const palette = page.locator('.mention-palette')
    await expect(palette).toBeVisible()
    await expect(palette.locator('.wn-menu-foot .wn-key-hint').first()).toBeVisible()
    await expect(palette.locator('.mention-group-verb kbd').first()).toBeVisible()
    // The twins a finger gets (a close key, a row up a folder) are not drawn beside the keys.
    await expect(palette.locator('.mention-close')).toHaveCount(1)
    await expect(palette.locator('.mention-close')).toBeHidden()
    await expect(palette.locator('.mention-head')).toBeVisible()
    // The key before a group's words is words: the line's own type, no cap.
    const type = await palette.locator('.mention-group-verb').first().evaluate((el) => {
      const key = getComputedStyle(el.querySelector('kbd')!)
      const line = getComputedStyle(el)
      return { key: [key.fontFamily, key.fontSize, key.fontWeight], line: [line.fontFamily, line.fontSize, line.fontWeight] }
    })
    expect(type.key).toEqual(type.line)
    const dir = palette.locator('.mention-row', { has: page.locator('.mention-into') }).first()
    await expect(dir).toBeVisible({ timeout: 30_000 })
    await dir.locator('.mention-title').click()
    await expect(input).toHaveValue(/^@.+\/$/)
    await expect(palette.locator('.mention-up')).toHaveCount(1)
    await expect(palette.locator('.mention-up')).toBeHidden()
    await input.fill('')
    await draft.locator('.draft-composer-bar .session-action-chip').first().click()
    const picker = page.locator('.session-path-selector')
    await expect(picker).toBeVisible()
    await expect(picker.locator('.wn-menu-foot .wn-key-hint').first()).toBeVisible()
    await expect(picker.locator('.sps-host-hint')).toBeVisible()
  })
})
