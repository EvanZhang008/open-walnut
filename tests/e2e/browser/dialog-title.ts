/**
 * The type a dialog's title is drawn in.
 *
 * 2026-12-20, measured on every dialog head: eleven dialogs drew their title at 15 px and 600, and
 * seven more at a size or weight of their own (14 px bold, 16 px, 17 px bold). A dialog named by
 * words wears `app-modal-title` (web/src/styles/globals.css) now;
 * tests/web/dialog-title-guard.test.ts keeps a dialog from setting a type of its own. This
 * measures the title a spec has open.
 */
import { expect, type Locator } from '@playwright/test'

/** `title` is the title element of a dialog: in its head (`wn-dialog-head`), or at its top when it has none. */
export async function expectDialogTitleType(title: Locator, what: string): Promise<void> {
  await expect(title, `${what}: the dialog shows its title`).toBeVisible()
  const type = await title.evaluate((el) => {
    const s = getComputedStyle(el)
    return { size: s.fontSize, weight: s.fontWeight, line: Math.round(parseFloat(s.lineHeight) * 10) / 10 }
  })
  expect(type, `${what}: a dialog's title is 15 px, weight 600, on a line of 21`).toEqual({ size: '15px', weight: '600', line: 21 })
}
