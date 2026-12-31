/**
 * The field at the end of a thread card. A card has one there: the Reply of its last Request, a plain box till it is pressed
 * (web/src/components/org/open-reply.tsx), or, with that Request folded to a line or his words waiting in it, the card's own
 * (card-foot-field.ts). Both write to the same message.
 */
import { expect, type Locator } from '@playwright/test'

const OWN = ':is([data-testid="org-thread-follow-input"], [data-testid="org-thread-popped-input"])'

/** Opened as he does it, with a press where it is a plain box; its textarea. */
export async function openEndField(card: Locator): Promise<Locator> {
  const own = card.locator(`textarea${OWN}, ${OWN} textarea`), reply = card.getByTestId('org-thread-box-reply').last()
  await expect(own.or(reply).first(), 'the card has a field at its end').toBeVisible()
  if (await own.count()) return own.first()
  const plain = reply.locator('.reply-open-plain')
  if (await plain.count()) await plain.click()
  await expect(reply.locator('textarea')).toBeVisible()
  return reply.locator('textarea')
}
