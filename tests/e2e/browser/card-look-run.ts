/** How a spec reads and works the lighter card in a run on it (light-run.ts). */
import { expect, type Locator, type Page } from '@playwright/test'
import { LIGHT_RUN } from './light-run'
import { framesDrawn } from './thread-close-motion-helpers'

export { LIGHT_RUN }

/** What his bubble on a chat card says: his words, and on the lighter card when. */
export const withTime = (words: string): string | RegExp => (LIGHT_RUN ? new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*.*\\d{1,2}:\\d{2} [AP]M$`) : words)

/** The word a card says once he is through with it: how, on today's card; the lighter one has one word for all of it. */
export const throughWord = (todays: string, lighter = LIGHT_RUN): string => (lighter ? 'Acknowledged' : todays)

/** Where a card he is through with says so: in its last row, or, folded since and opened again, in the lighter one's own row over it. */
export const saysThrough = (card: Locator): Locator => (LIGHT_RUN
  ? card.getByTestId('chat-thread-card-says').or(card.getByTestId('chat-thread-card-fold-key'))
  : card.getByTestId('thread-ack-stay-label'))
/** That it says so, and how. */
export async function throughSaid(card: Locator, todays: string, timeout = 20_000): Promise<void> {
  await expect(saysThrough(card)).toHaveText(throughWord(todays), { timeout })
}

/** That a card asks him: the words "Needs you", or the lighter one's dot. */
export async function asksHim(card: Locator, asks: boolean, lighter = LIGHT_RUN, timeout = 20_000): Promise<void> {
  if (lighter) await expect(card.getByTestId('chat-thread-card-dot')).toHaveCount(asks ? 1 : 0, { timeout })
  else if (asks) await expect(card).toContainText('Needs you', { timeout })
  else await expect.poll(() => card.evaluate((e) => (e as HTMLElement).innerText), { timeout }).not.toContain('Needs you')
}

/** What the card says he chose: today's in words at its head, the lighter one by the marked option alone. */
export async function choseOn(card: Locator, pick: string, lighter = LIGHT_RUN, timeout = 20_000): Promise<void> {
  if (lighter) await expect(card.locator('[data-chosen="true"]').filter({ visible: true })).toContainText(pick, { timeout })
  else await expect(card).toContainText(`Chose ${pick}`, { timeout })
}

/** The cards among these that say he chose `pick`. */
export const cardsWithChoice = (cards: Locator, pick: string): Locator => (LIGHT_RUN
  ? cards.filter({ has: cards.page().locator('[data-chosen="true"]', { hasText: pick }) })
  : cards.filter({ hasText: `Chose ${pick}` })).filter({ visible: true })

/** A card he is through with, whole again: the lighter one is one row after a reload, which he opens. `card` may be found by words the row does not say. */
export async function wholeAgain(card: Locator, lighter = LIGHT_RUN, timeout = 60_000): Promise<void> {
  if (!lighter) { await expect(card).toBeVisible({ timeout }); return }
  const row = card.page().locator('.session-history [data-testid="chat-thread-card"][data-handled="shut"]').getByTestId('chat-thread-card-fold-key')
  await expect(async () => {
    while (await row.count()) await row.first().click({ timeout: 2_000 })
    // Its field comes with its thread, and only then it folds or stays whole.
    await expect(card.getByTestId('chat-thread-card-reply')).toBeVisible({ timeout: 1_000 })
    // The cards of a chat learn where they stand one after the other.
    await framesDrawn(card.page(), 45)
    await expect(row).toHaveCount(0, { timeout: 100 })
  }).toPass({ timeout })
}
/** How tall the card itself is, without the row that opens it. */
export const cardHeight = (card: Locator): Promise<number> => card.evaluate((e) => (e.querySelector(':scope > .chat-lighter') ?? e).clientHeight)
/** How tall a card is beside the words of his that stand on it, and the space round them. */
export const heightBesideHis = (card: Locator): Promise<number> => card.evaluate((e) => {
  const tall = (x: Element | null) => x?.getBoundingClientRect().height ?? 0
  const answer = e.querySelector('.chat-lighter-answer'), said = e.querySelector('[data-testid="chat-thread-card-sent"]')
  const own = answer ? tall(answer) + tall(e.querySelector('.chat-lighter-write')) : tall(e) - (said ? tall(said) + (parseFloat(getComputedStyle(e).rowGap) || 0) : 0)
  return Math.round(own * 10) / 10
})
/** On the lighter card what comes while he looks waits behind the bar's "New": he goes to it. Without the switch it stands on the card as it comes. */
export async function bringNew(page: Page): Promise<void> {
  if (LIGHT_RUN) await page.getByTestId('thread-light-new').filter({ visible: true }).click({ timeout: 60_000 })
}
/** Time by thread or by conversation: two keys, or, on a phone's lighter bar, one key with both. */
export async function timeBy(pane: Locator, way: 'thread' | 'conversation'): Promise<void> {
  const both = pane.getByTestId('thread-time-way').filter({ visible: true }).first(), its = pane.getByTestId(`org-threads-time-${way}`).filter({ visible: true }).first()
  await expect(both.or(its).first()).toBeVisible()
  if (!(await both.count())) { await its.click(); return }
  await both.click()
  await pane.page().getByTestId('thread-time-way-menu').getByText(way === 'thread' ? 'By thread' : 'By conversation').click()
}
