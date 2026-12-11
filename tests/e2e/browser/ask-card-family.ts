/**
 * The one look of a card's answer (.claude/skills/walnut-ui-requirements/standard.md, "The button
 * family"), measured on the page: at most one solid blue key (the main action; a question's
 * recommended option is blue beside it), every key and the
 * box one height (34 px), every option a row of its own, and the keys above the box.
 *
 * 2026-11-21, the user, after cards shipped with different buttons from the design he had seen:
 * "the UI is so ugly ... can we have 10 design ... and actually implement it that way" (he picked
 * "2 is good"). Specs call this on every card kind they draw, so a card that drifts fails.
 */
import { expect, type Locator } from '@playwright/test'
import { NOT_OWN_KEY, OWN_KEY_DEPTH } from './ask-card-break'

export interface FamilyLook { keys: number; blue: number; heights: number[]; box: number | null; optionRows: boolean; keysAboveBox: boolean; narrow: boolean; boxOwnLine: boolean; toolsUnderBox: boolean | null; breakMismatch: string | null; deepestOwnKey: number }

export { OWN_KEY_DEPTH } from './ask-card-break'
/** What the break was before WebKit's constraint: a key not inside one of NOT_OWN_KEY, at any depth. */
const BREAK_INTENT = `:has(:is(.btn, .approval-actions):not(:is(${NOT_OWN_KEY.join(', ')}) *)):has(.org-answer-words)`

/** Measures the card's answer row; the parts a prompt's own card or the composer draw are not its keys. */
export async function familyLook(card: Locator): Promise<FamilyLook> {
  return card.evaluate((el, { intent, notOwn }) => {
    const row = el.querySelector('.ask-card-answer')
    if (!row) return { keys: 0, blue: 0, heights: [], box: null, optionRows: true, keysAboveBox: true, narrow: false, boxOwnLine: true, toolsUnderBox: null, breakMismatch: null, deepestOwnKey: 0 }
    // The break after the row's own keys is drawn exactly where its definition says, on every row.
    let breakMismatch: string | null = null
    let deepestOwnKey = 0
    for (const r of el.querySelectorAll('.ask-card-answer')) {
      const after = getComputedStyle(r, '::before')
      const drawn = after.content !== 'none' && after.order === '2'
      if (drawn !== r.matches(`.ask-card-answer${intent}`)) breakMismatch ??= `${drawn ? 'drawn' : 'missing'}: ${r.outerHTML.slice(0, 300)}`
      for (const k of r.querySelectorAll('.btn, .approval-actions')) {
        if (k.closest(notOwn)) continue
        let depth = 0
        for (let x: Element | null = k; x && x !== r; x = x.parentElement) depth++
        deepestOwnKey = Math.max(deepestOwnKey, depth)
      }
    }
    // The main action's blue: the button family's primary fill, set on .btn (styles/buttons.css), and
    // the same fill a key outside the family takes from its surface (an approval's Approve): one colour.
    const blues = new Set(['var(--btn-primary-fill)', 'var(--accent-fill)'].map((color) => {
      const probe = document.createElement('span')
      probe.className = 'btn'
      probe.style.cssText = `position:absolute;visibility:hidden;color:${color}`
      row.appendChild(probe)
      const c = getComputedStyle(probe).color
      probe.remove()
      return c
    }))
    const own = (b: Element) => !b.closest('.org-answer-words, .kanban-prompt, .permission-request-card, .ask-card-tools')
    const keys = [...row.querySelectorAll('button, .org-answer-check')].filter(own).filter((b) => (b as HTMLElement).offsetParent !== null)
    const box = row.querySelector('.org-answer-words .chat-input-box')
    const boxRect = box?.getBoundingClientRect()
    const rowWidth = row.getBoundingClientRect().width
    const card = (el.closest('.ask-card') ?? el) as HTMLElement
    const pad = getComputedStyle(card)
    const inner = card.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight)
    const words = row.querySelector('.org-answer-words')?.getBoundingClientRect()
    const tools = row.querySelector('.ask-card-tools')?.getBoundingClientRect()
    const options = [...row.querySelectorAll('.org-answer-options .btn, .org-answer-check')].filter(own)
    return {
      keys: keys.length,
      // A question's recommended option is in the accent beside its Submit (the user's rule,
      // 2026-11-26: the main action and the recommended option both stand out): not a second main key.
      blue: keys.filter((b) => !(b as HTMLElement).matches('.nfc-answer-opt[data-recommended]') && blues.has(getComputedStyle(b).backgroundColor)).length,
      heights: keys.map((b) => Math.round(b.getBoundingClientRect().height)),
      box: boxRect ? Math.round(boxRect.height) : null,
      optionRows: options.every((o) => o.getBoundingClientRect().width >= rowWidth - 2),
      keysAboveBox: !boxRect || keys.every((b) => b.getBoundingClientRect().bottom <= boxRect.top + 1),
      narrow: inner <= 460,
      boxOwnLine: !words || words.width >= rowWidth - 2,
      toolsUnderBox: words && tools && tools.width > 0 ? tools.top >= words.bottom - 1 : null,
      breakMismatch,
      deepestOwnKey,
    }
  }, { intent: BREAK_INTENT, notOwn: NOT_OWN_KEY.join(', ') })
}

export async function expectFamily(card: Locator, what: string): Promise<FamilyLook> {
  await expect(card.locator('.ask-card-answer').first(), what).toBeVisible({ timeout: 30_000 })
  const look = await familyLook(card)
  expect(look.blue, `${what}: at most one blue key`).toBeLessThanOrEqual(1)
  for (const h of look.heights) expect(Math.abs(h - 34), `${what}: a key is ${h} px, not 34`).toBeLessThanOrEqual(1)
  if (look.box !== null) expect(Math.abs(look.box - 34), `${what}: the box is ${look.box} px, not 34`).toBeLessThanOrEqual(1)
  expect(look.optionRows, `${what}: every option is a row of its own`).toBe(true)
  expect(look.keysAboveBox, `${what}: the keys come before the box`).toBe(true)
  expect(look.breakMismatch, `${what}: the line break after the row's own keys follows its definition`).toBeNull()
  expect(look.deepestOwnKey, `${what}: the row's own keys sit at most ${OWN_KEY_DEPTH} levels under it (ask-card.css finds them no deeper)`).toBeLessThanOrEqual(OWN_KEY_DEPTH)
  // A narrow card (content under 460 px, the container query's width) gives the box its own line and puts Snooze under it.
  if (look.narrow) {
    expect(look.boxOwnLine, `${what}: a narrow card's box takes a line of its own`).toBe(true)
    if (look.toolsUnderBox !== null) expect(look.toolsUnderBox, `${what}: a narrow card's Snooze sits under its box`).toBe(true)
  }
  return look
}
