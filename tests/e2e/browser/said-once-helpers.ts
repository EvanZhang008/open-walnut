/** How often words stand on one thread's cards in each view of the Threads pane, every folded line opened: a text written to the user shows once. */
import type { Locator, Page } from '@playwright/test'
import { timeBy } from './card-look-run'

export const SAID_VIEWS = ['list', 'thread', 'conversation'] as const
export type SaidView = (typeof SAID_VIEWS)[number]

/** The cards of thread `id` in `view`, its copies in other groups left out. */
export const saidCards = (pane: Locator, id: string, view: SaidView): Locator =>
  pane.locator(`[data-testid="${view === 'conversation' ? 'thread-time-item' : 'org-thread'}"][data-thread-id="${id}"]:not([data-copy])`)

/** How often a message of `card` says "Acknowledged" of itself: the one line of what he is through with is named so (request-folds.tsx AckLine), and is left out. */
export async function saysAcknowledged(card: Locator): Promise<number> {
  const count = (text: string) => text.split('Acknowledged').length - 1
  const lines = await card.getByTestId('org-request-read').filter({ visible: true }).allInnerTexts()
  return count(await card.innerText()) - lines.reduce((n, x) => n + count(x), 0)
}

export async function toView(pane: Locator, view: SaidView): Promise<void> {
  await pane.getByTestId(view === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
  if (view !== 'list') await timeBy(pane, view)
}

/** `[times each of `words` stands there, options he picked, options he can still press]`, with everything folded opened. */
export async function saidThere(page: Page, pane: Locator, id: string, view: SaidView, words: readonly string[], shot?: string): Promise<{ words: number[]; picked: string[]; open: string[] }> {
  await toView(pane, view)
  const cards = saidCards(pane, id, view)
  // What asks nothing of him any more is folded: a group of List (WIP), one line at the end of Time (time-for-him.ts restWords).
  const rest = view === 'list' ? pane.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]') : pane.getByRole('button', { name: /WIP and Done$/, expanded: false })
  await cards.or(rest).first().waitFor({ state: 'visible', timeout: 30_000 })
  if (view !== 'list' || !(await cards.first().isVisible())) for (let i = 0; i < 4 && (await rest.count()); i++) await rest.first().click()
  await cards.first().waitFor({ state: 'visible', timeout: 30_000 })
  // A card that asks nothing is one line of its group.
  const show = cards.first().getByRole('button', { name: /^Show\b/ })
  if (await show.count()) await show.first().click()
  const shut = cards.locator('button[aria-expanded="false"][data-testid$="-line"], [data-folded] button[aria-expanded="false"], [data-testid="org-request-read"] button[aria-expanded="false"], button[data-testid="org-request-read"][aria-expanded="false"]').filter({ visible: true })
  for (let i = 0; i < 12 && (await shut.count()); i++) await shut.first().click()
  const said = (await cards.allInnerTexts()).join(' ').replace(/\s+/g, ' ')
  const options = await cards.getByTestId('org-answer-option').evaluateAll((all) => all.map((e) => ({ label: (e.textContent ?? '').trim(), chosen: e.getAttribute('data-chosen') === 'true', off: (e as HTMLButtonElement).disabled || e.getAttribute('aria-disabled') === 'true' })))
  if (shot) { await cards.first().scrollIntoViewIfNeeded(); await page.screenshot({ path: shot }) }
  return { words: words.map((w) => said.split(w).length - 1), picked: options.filter((o) => o.chosen).map((o) => o.label), open: options.filter((o) => !o.off && !o.chosen).map((o) => o.label) }
}
