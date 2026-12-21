/**
 * The type a dialog's title is drawn in.
 *
 * 2026-12-20, measured on every dialog head: eleven dialogs drew their title at 15 px and 600, and
 * seven more at a size or weight of their own (14 px bold, 16 px, 17 px bold). A dialog named by
 * words wears `app-modal-title` (web/src/styles/globals.css) now;
 * tests/web/dialog-title-guard.test.ts keeps a dialog from setting a type of its own. This
 * measures the title a spec has open.
 *
 * 2026-12-21, measured on sixteen heads: where the title had a line of words under it the close
 * key stood 10 px below the title's line (centred against both lines), and in three heads it stood
 * 2 and 8 px nearer the dialog's edge than the title. So the head a title stands in is measured
 * too: the key level with the title's first line, and as far from the dialog's right edge as the
 * head's first part is from its left (tests/web/dialog-head-guard.test.ts keeps the style sheets).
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
  const head = title.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " wn-dialog-head ")][1]')
  if (await head.count()) await expectDialogHeadLine(head, what)
}

/**
 * `head` is a dialog's head (`wn-dialog-head`). With a title and a close key in it: the key's
 * centre is on the title's first line, and the key ends as far from the dialog's right edge as
 * the head's first part (its first words or its first picture) starts from the dialog's left.
 * The dialog's edges are its own, inside its border and any scrollbar it draws. A head with no
 * title or no key shown is passed over, unless the caller says it `must` have both.
 */
export async function expectDialogHeadLine(head: Locator, what: string, must = false): Promise<void> {
  const at = await head.evaluate((el) => {
    const r = (n: number) => Math.round(n * 10) / 10
    const shown = (e: Element) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 }
    const close = el.querySelector('.wn-dialog-close')
    const title = el.querySelector('.app-modal-title, [data-fit-title]')
    if (!close || !title || !shown(close)) return null
    // The first box of the first words under `root`, or of the first picture before them.
    const firstPart = (root: Element, pictures: boolean): DOMRect | undefined => {
      const walker = document.createTreeWalker(root, pictures ? NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT : NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          if (/^(?:svg|img|canvas|input)$/i.test((n as Element).tagName) && shown(n as Element)) return (n as Element).getBoundingClientRect()
          continue
        }
        if (!(n.textContent ?? '').trim()) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        const box = [...range.getClientRects()].find((x) => x.width > 0 && x.height > 0)
        if (box) return box
      }
      return undefined
    }
    const line = firstPart(title, false)
    const first = firstPart(el, true)
    if (!line || !first) return null
    const dialog = el.closest('.wn-dialog') ?? el
    const left = dialog.getBoundingClientRect().left + dialog.clientLeft
    const key = close.getBoundingClientRect()
    return { titleLine: r(line.top + line.height / 2), keyLine: r(key.top + key.height / 2), left: r(first.left - left), right: r(left + dialog.clientWidth - key.right) }
  })
  if (must) expect(at, `${what}: the head shows a title and a close key`).not.toBeNull()
  if (!at) return
  expect(Math.abs(at.titleLine - at.keyLine), `${what}: the close key (centre ${at.keyLine}) is level with the title's first line (centre ${at.titleLine})`).toBeLessThanOrEqual(1)
  expect(Math.abs(at.left - at.right), `${what}: the close key ends ${at.right} px from the dialog's right edge, the head's first part starts ${at.left} px from its left`).toBeLessThanOrEqual(0.5)
}

/**
 * A dialog with no head hangs its close key at the corner: as far from the dialog's right edge as
 * `line` (the dialog's first line, a block as wide as the dialog's content) starts from its left, its
 * centre on that line's centre, and the line's words end 8 px or more before the key.
 * 2026-12-21: the approval dialog's key stood 12 px from the edge beside words at 22, and 5 px
 * above the first line (tests/web/dialog-head-guard.test.ts ties the rule to the dialog's padding).
 */
export async function expectDialogCornerKey(dialog: Locator, line: Locator, what: string): Promise<void> {
  await expect(line, `${what}: its first line shows`).toBeVisible()
  const first = await line.elementHandle()
  const at = first && await dialog.evaluate((el, row) => {
    const r = (n: number) => Math.round(n * 10) / 10
    const key = el.querySelector('.wn-dialog-close')?.getBoundingClientRect()
    if (!key || !el.contains(row)) return null
    const left = el.getBoundingClientRect().left + el.clientLeft
    const box = row.getBoundingClientRect()
    // The words of the line that stand beside the key (a line that wraps goes on under it).
    const words: DOMRect[] = []
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!(n.textContent ?? '').trim()) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      words.push(...[...range.getClientRects()].filter((x) => x.width > 0 && x.bottom > key.top && x.top < key.bottom))
    }
    return {
      keyLine: r(key.top + key.height / 2), rowLine: r(box.top + box.height / 2), left: r(box.left - left), right: r(left + el.clientWidth - key.right),
      room: words.length ? r(key.left - Math.max(...words.map((x) => x.right))) : null,
    }
  }, first)
  expect(at, `${what}: its first line stands in the dialog, which has a close key`).not.toBeNull()
  expect(Math.abs(at!.keyLine - at!.rowLine), `${what}: the close key (centre ${at!.keyLine}) is level with the first line (centre ${at!.rowLine})`).toBeLessThanOrEqual(1)
  expect(Math.abs(at!.left - at!.right), `${what}: the close key ends ${at!.right} px from the dialog's right edge, its first line starts ${at!.left} px from the left`).toBeLessThanOrEqual(0.5)
  if (at!.room !== null) expect(at!.room, `${what}: the first line's words end 8 px or more before the close key`).toBeGreaterThanOrEqual(7.5)
}

/**
 * A dialog's words and keys stand one distance from its two sides, `--dialog-inset`: the head's
 * first part (the title, in a dialog with no head) from the left, the close key and the foot's
 * last key from the right. A first part that is a key or a field counts by its own box. `dialog`
 * is the panel (`wn-dialog`) or an element around it; it shows a title or a head, and a close key
 * or a foot (`wn-dialog-foot`).
 * 2026-12-21: eleven dialogs padded their sides by a number of their own, 12 to 20 px beside the
 * family's 22 (tests/web/dialog-inset-guard.test.ts reads the rules).
 */
export async function expectDialogInset(dialog: Locator, what: string): Promise<void> {
  const at = await dialog.evaluate((node) => {
    const el = node.matches('.wn-dialog') ? node : node.querySelector('.wn-dialog')
    if (!el) return null
    const r = (n: number) => Math.round(n * 10) / 10
    const shown = (e: Element) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 }
    // The first box of the first words under `root`, or of the first key, field or picture before
    // them (its own box: a key's glyph stands inside it). Words cut down to a dot for a screen
    // reader are not a part.
    const firstPart = (root: Element): DOMRect | undefined => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          if ((n as Element).matches('button, a[href], input, select, textarea, [role="button"], svg, img, canvas') && shown(n as Element)) return (n as Element).getBoundingClientRect()
          continue
        }
        if (!(n.textContent ?? '').trim()) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        const box = [...range.getClientRects()].find((x) => x.width > 1 && x.height > 1)
        if (box) return box
      }
      return undefined
    }
    const left = el.getBoundingClientRect().left + el.clientLeft
    const right = left + el.clientWidth
    const lead = el.querySelector('.wn-dialog-head') ?? el.querySelector('.app-modal-title, [data-fit-title]')
    const first = lead && shown(lead) ? firstPart(lead) : undefined
    const close = [...el.querySelectorAll('.wn-dialog-close')].find(shown)?.getBoundingClientRect()
    const keys = [...el.querySelectorAll('.wn-dialog-foot .btn')].filter(shown).map((k) => k.getBoundingClientRect().right)
    return {
      inset: parseFloat(getComputedStyle(el).getPropertyValue('--dialog-inset')),
      first: first ? r(first.left - left) : null,
      close: close ? r(right - close.right) : null,
      foot: keys.length > 0 ? r(right - Math.max(...keys)) : null,
    }
  })
  expect(at, `${what}: it is a dialog (wn-dialog)`).not.toBeNull()
  expect(at!.inset, `${what}: --dialog-inset is set`).toBeGreaterThan(0)
  const measured = ([['its first part starts', at!.first], ['its close key ends', at!.close], ['the last key of its foot ends', at!.foot]] as const)
    .filter((m): m is readonly [typeof m[0], number] => m[1] !== null)
  expect(at!.first, `${what}: it shows a head or a title, to measure its left side`).not.toBeNull()
  expect(at!.close ?? at!.foot, `${what}: it shows a close key or a foot, to measure its right side`).not.toBeNull()
  for (const [name, px] of measured) expect(Math.abs(px - at!.inset), `${what}: ${name} ${px} px from the dialog's side, the inset is ${at!.inset}`).toBeLessThanOrEqual(0.5)
}

/**
 * The keys in a dialog's foot (`wn-dialog-foot`) are the button family's: each is a family key,
 * the keys of words (not a link key, not an icon key) have a key's sides and one height, and the
 * main one has the family's main fill. 2026-12-21: the Unsubscribe dialog's four keys wore a class
 * no style sheet names and showed as bare words (tests/web/undrawn-key-guard.test.ts keeps the
 * class). Call it with the pointer off the foot: a key under the pointer has its hover fill.
 */
export async function expectDialogFootKeys(dialog: Locator, what: string): Promise<void> {
  const keys = await dialog.locator('.wn-dialog-foot button:visible').evaluateAll((els) => {
    // The family's main fill as it resolves on a key here (buttons.css declares it on `.btn`).
    const probe = document.createElement('i')
    probe.className = 'btn'
    probe.style.cssText = 'position:absolute;visibility:hidden;background:var(--btn-primary-fill)'
    els[0]?.parentElement?.appendChild(probe)
    const mainFill = getComputedStyle(probe).backgroundColor
    probe.remove()
    return els.map((el) => {
      const s = getComputedStyle(el)
      const c = el.classList
      return {
        family: c.contains('btn'), main: c.contains('btn-primary') && !c.contains('btn-danger'), words: !c.contains('btn-link') && !c.contains('btn-icon'),
        off: (el as HTMLButtonElement).disabled, h: Math.round(el.getBoundingClientRect().height * 10) / 10, fill: s.backgroundColor, mainFill, side: parseFloat(s.paddingLeft),
      }
    })
  })
  expect(keys.length, `${what}: its foot shows its keys`).toBeGreaterThan(0)
  for (const k of keys) expect(k.family, `${what}: a key of the foot is a family key`).toBe(true)
  const words = keys.filter((k) => k.words)
  for (const k of words) expect(k.side, `${what}: a key of words in the foot has a key's side padding`).toBeGreaterThan(0)
  expect([...new Set(words.map((k) => k.h))].length, `${what}: the foot's keys of words are one height (${words.map((k) => k.h).join(', ')})`).toBeLessThanOrEqual(1)
  for (const k of keys.filter((x) => x.main && !x.off)) expect(k.fill, `${what}: the main key has the family's main fill`).toBe(k.mainFill)
}
