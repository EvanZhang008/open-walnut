/** The Threads page drawn anew keeps what waits for the agent behind one closed group: it is opened, and each of `ids` whose card is a line there, as he would. */
import { type Locator } from '@playwright/test'

export async function openWaiting(pane: Locator, ids: readonly string[]): Promise<void> {
  // Clicked, not counted first: the list may not be drawn yet.
  await pane.getByRole('button', { name: /^WIP|WIP and Done/, expanded: false }).first().click()
  for (const id of ids) {
    const card = pane.locator(`[data-thread-id="${id}"]`).first()
    await card.waitFor()
    const show = card.getByRole('button', { name: 'Show', exact: true })
    if (await show.count()) await show.click()
  }
}
