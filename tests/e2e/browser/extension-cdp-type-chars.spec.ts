/**
 * The extension's real typing (packages/browser-extension/src/cdp.ts cdpType and cdpPress, the
 * debugger keys `walnut browser type` sends by default) into a real Chromium: every character
 * arrives as typed, in a textarea, a text input and a contenteditable box.
 *
 * 2026-12-17: a reply typed into a site's comment box was saved with every apostrophe and full stop
 * gone. "'" went as key code 39 (ArrowRight) and "." as 46 (Delete): Chrome ran them as editing
 * commands and dropped the characters, with no error. This walks every printable ASCII character
 * (a new member of that class fails here by name) and text beyond ASCII.
 *
 * Its page is a fixture of its own (setContent), no Walnut UI.
 */
import { expect, test, type Page } from '@playwright/test'
import { cdpPress, cdpType, type Send } from '../../../packages/browser-extension/src/cdp'

const ASCII = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)).join('')
// The sentence that lost its punctuation, and text no US key types (accents, CJK, an emoji, a no-break space).
const SENTENCE = "The bakery doesn't open before noon. Its sign says (and it's true): \"50% off\" & more!"
const BEYOND = 'caf\u00e9 \u00fcber \u4e2d\u6587 \u{1F44D} a\u00a0b \u2014 \u2019'

async function sender(page: Page): Promise<Send> {
  const client = await page.context().newCDPSession(page)
  return (method, params) => client.send(method as any, params as any)
}

async function fixture(page: Page): Promise<void> {
  await page.setContent(`<!doctype html><meta charset="utf-8">
    <textarea id="ta" rows="6" cols="80"></textarea>
    <input id="in" size="80">
    <div id="ce" contenteditable="true" style="min-height:40px;border:1px solid #888"></div>`)
}

const valueOf = (page: Page, sel: string) => page.$eval(sel, (el) => (el as HTMLInputElement).value ?? '')
const textOf = (page: Page, sel: string) => page.$eval(sel, (el) => (el as HTMLElement).innerText)

for (const [name, text] of [['every printable ASCII character', ASCII], ['the sentence that lost its punctuation', SENTENCE], ['text beyond ASCII', BEYOND]] as const) {
  test(`type: ${name} arrives as typed in a textarea, an input and a contenteditable`, async ({ page }) => {
    await fixture(page)
    const send = await sender(page)
    await page.locator('#ta').click()
    await cdpType(send, text)
    expect(await valueOf(page, '#ta')).toBe(text)
    await page.locator('#in').click()
    await cdpType(send, text)
    expect(await valueOf(page, '#in')).toBe(text)
    await page.locator('#ce').click()
    await cdpType(send, text)
    // A rich editor keeps a space where HTML would fold it as a no-break space (its own way of
    // storing it), and reads either back as a space: the spaces compare as spaces, every other character exactly.
    const spaces = (s: string) => s.replace(/\u00a0/g, ' ')
    expect(spaces(await textOf(page, '#ce'))).toBe(spaces(text))
  })
}

test('type: a new line in a textarea is one Enter (\\n, \\r\\n or \\r), the rest of the line follows', async ({ page }) => {
  await fixture(page)
  const send = await sender(page)
  await page.locator('#ta').click()
  await cdpType(send, "one.\ntwo's")
  expect(await valueOf(page, '#ta')).toBe("one.\ntwo's")
  // Pasted text ends its lines with \r\n (or an old \r): each is one Enter, never two.
  await cdpType(send, '\r\nthree\rfour')
  expect(await valueOf(page, '#ta')).toBe("one.\ntwo's\nthree\nfour")
})

test('press: each punctuation key types its character, never runs an edit or a move', async ({ page }) => {
  await fixture(page)
  const send = await sender(page)
  await page.locator('#in').click()
  const punct = ASCII.replace(/[A-Za-z0-9 ]/g, '')
  // A key that ran as Delete or an arrow would also move or eat the text already there.
  await cdpType(send, 'ab')
  for (const ch of punct) await cdpPress(send, ch)
  expect(await valueOf(page, '#in')).toBe(`ab${punct}`)
})
