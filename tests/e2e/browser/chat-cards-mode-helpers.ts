/**
 * Picking a Threads mode in a session chat's + menu (web/src/components/sessions/session-threads-model.ts
 * threadsModeChoice): "On, as cards" draws the parts of a reply that answer threads as their cards
 * (experiment threads_chat_cards). Shared by the chat card specs, which all start from a chat whose
 * task keeps Threads On and reads plain until the mode is picked.
 */
import { expect, type Locator, type Page } from '@playwright/test'

/** The + menu's Threads flyout, opened (the + menu first). */
export async function threadsFlyout(page: Page, panel: Locator): Promise<Locator> {
  const flyout = page.getByRole('menu', { name: 'Threads' })
  if (await flyout.isVisible().catch(() => false)) return flyout
  const menu = panel.locator('.session-panel-input .chat-plus-group > .chat-plus-menu')
  if (!(await menu.isVisible().catch(() => false))) await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await menu.getByTestId('plus-choice-threads').click()
  await expect(flyout).toBeVisible()
  return flyout
}

/** The Threads row's value as the + menu says it (Off, On, Cards, Only). */
export const threadsValue = (panel: Locator) => panel.getByTestId('plus-choice-threads').locator('.chat-plus-menu-control-value')

/** Close the flyout and the + menu. */
export async function closeMenus(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu', { name: 'Threads' })).toHaveCount(0)
}

/** Pick a Threads mode in the + menu ('cards' is "On, as cards"), the flyout left open with it picked. */
export async function pickMode(page: Page, panel: Locator, id: 'on' | 'cards'): Promise<Locator> {
  const flyout = await threadsFlyout(page, panel)
  const option = flyout.locator(`[data-option-id="${id}"]`)
  if ((await option.getAttribute('aria-checked')) !== 'true') await option.click()
  await expect(option).toHaveAttribute('aria-checked', 'true')
  await expect(threadsValue(panel)).toHaveText(id === 'cards' ? 'Cards' : 'On')
  return flyout
}

/** "On, as cards" picked in the + menu, the menus closed again. The choice is kept per task (and synced), so an earlier test's pick may stand. */
export async function pickCards(page: Page, panel: Locator): Promise<void> {
  await pickMode(page, panel, 'cards')
  await closeMenus(page)
}

/**
 * Whether a press of his moves a card: its top is read in the page as the press lands (the pointer
 * going down, in capture: before any handler of the app, a focus or pointer one too), then again when asked. A top read by the test before the click is of
 * another place: bringing a key into view from a test is no scroll of his (hooks/scroll-jump.ts), so
 * the chat's scroll keeper may put the list back where it held it, and the click scrolls once more.
 */
export async function markTopAtPress(card: Locator): Promise<void> {
  await card.evaluate((el) => {
    el.addEventListener('pointerdown', () => { (el as HTMLElement).dataset.topAtPress = String(el.getBoundingClientRect().top) }, { capture: true, once: true })
  })
}

/**
 * What the page sends on its own a moment after what came before the click, never a card's or a
 * thread's: its view choices (a mode picked before it, api/ui-prefs) and its page use (a chat panel
 * shown, api/page-visits, sent in a batch).
 */
const NOT_CARD_WRITES = new Set(['/api/ui-prefs', '/api/page-visits'])
/** Every write the page sends from now on (any request to /api/ but a GET, less NOT_CARD_WRITES), as "METHOD url": a click that only opens must leave it empty. */
export function writesFrom(page: Page): string[] {
  const writes: string[] = []
  page.on('request', (r) => {
    const at = new URL(r.url()).pathname
    if (r.method() !== 'GET' && at.startsWith('/api/') && !NOT_CARD_WRITES.has(at)) writes.push(`${r.method()} ${r.url()}`)
  })
  return writes
}

/** How far the card's top is now from where it was when his press landed (markTopAtPress); NaN when no press landed. */
export async function movedSincePress(card: Locator): Promise<number> {
  return card.evaluate((el) => Math.abs(el.getBoundingClientRect().top - Number((el as HTMLElement).dataset.topAtPress ?? Number.NaN)))
}
