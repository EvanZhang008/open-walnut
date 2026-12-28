/**
 * The card that says voice is on stands over every cover (web/src/styles/overlay-family.css,
 * "Covers under the card that says voice is on").
 *
 * A microphone is open while that card is up, and the card holds the key that turns it off, so no
 * mask may dim it or take its presses. 2026-12-27: a dialog's mask dimmed it, and the picture
 * viewer and a mail attachment opened in Walnut painted over it; the day before, the Scratchpad
 * and the composer's Draw had each been given a layer of their own to get under it. One rule now
 * covers the kind: while the card's slot is in the notice stack, every cover (a dialog's scrim,
 * `wn-scrim`; a viewer or a sheet with a ground of its own, `wn-cover`) stands one layer under
 * the stack, and menus, pickers and tooltips still open over the card.
 *
 * This fails when a new viewer or sheet takes a layer at or over the card's without joining the
 * kind: it would paint over the card again. Seen in a real page by
 * tests/e2e/browser/voice-elsewhere-covers.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { className, elements, has } from './key-row-scan'

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'web/src')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const family = read('web/src/styles/overlay-family.css')
/** A layer token of the family (`--z-<name>: <number>;`); NaN for a name the family does not hold. */
const token = (name: string) => Number(new RegExp(`--z-${name}:\\s*(\\d+);`).exec(family)?.[1])

const CARD = token('notice-over-covers')
const UNDER = token('cover-under-notice')

/** The number a z-index comes to: a literal, a family token, or a token and a step. null for anything else. */
function layerOf(value: string): number | null {
  const v = value.replace(/\s*!important$/, '').trim()
  if (/^-?\d+$/.test(v)) return Number(v)
  const named = /^var\(--z-([\w-]+)\)$/.exec(v)
  const stepped = /^calc\(var\(--z-([\w-]+)\) ([+-]) (\d+)\)$/.exec(v)
  const n = named ? token(named[1]!) : stepped ? token(stepped[1]!) + (stepped[2] === '+' ? 1 : -1) * Number(stepped[3]) : NaN
  return Number.isNaN(n) ? null : n
}

/** The classes of the last compound of a selector (`html .a .b.c` -> `b`, `c`). */
const subjectClasses = (selector: string) => (selector.trim().split(/[\s>+~]+/).at(-1)!.match(/\.[\w-]+/g) ?? []).map((c) => c.slice(1))

/** The rule that steps the covers down, as written. */
const WHILE_CARD_UP = "body:where(:has(> .corner-stack.keeps-voice > .corner-slot-voice)):where(:not(:has(> .qb-layer[data-open='true'])))"
const STEPS_DOWN = `${WHILE_CARD_UP} :is(.wn-scrim, .wn-cover, .dialog-resize-layer) {\n  z-index: var(--z-cover-under-notice);\n}`

/** Every class an element marked `wn-cover` in the source also carries: the viewers and sheets of the kind. */
const coverClasses = new Set(walk(SRC, ['.tsx']).map((file) => fs.readFileSync(file, 'utf8')).filter((src) => src.includes('wn-cover')).flatMap((src) =>
  elements(src).map((el) => className(el.attrs)).filter((cls) => has(cls, 'wn-cover')).flatMap((cls) => cls.match(/[a-z][\w]*(?:-[\w-]+)+/g) ?? [])))

/** A layer at or over the card's that is neither a menu, a tooltip nor a cover, and why it may stand there. */
const OVER_THE_CARD: Record<string, string> = {
  '.corner-stack.keeps-voice': 'the stack itself, while the card is up',
  '.qb-layer': 'the quick bar: a palette opened by a key and typed into for a moment. It and a picture opened from it stand over everything, the card too (the rule stands down while it is open)',
  '.page-find': 'the find bar: a small bar the person opens by a key, over whatever they search in',
  '.cal-drag-cursor-chip': 'the chip under the pointer while a calendar event is dragged: it takes no press',
  '.excalidraw-modal-container': "the drawing editor's own modals: the editor appends them to the body, so their layer and their place there are the library's",
  '.file-content-view.fv-fullscreen': "globals.css's older layer of a file's own full screen: fullscreen-tab.css puts it on its sheet layer, under the card (checked below)",
}

describe('the voice card over every cover', () => {
  it('the card stands over the sheets and the covers, under the menus and tooltips', () => {
    expect(read('web/src/styles/corner-stack.css')).toMatch(/\n\.corner-stack\.keeps-voice \{ z-index: var\(--z-notice-over-covers\); \}/)
    expect(UNDER).toBeLessThan(CARD)
    // Dialogs and menus share one layer (the one opened last is on top): the card is under it, so
    // a menu opens over the card, and the covers step under the card instead.
    expect(token('menu')).toBe(token('modal'))
    expect(CARD).toBeLessThan(token('menu'))
    expect(token('menu')).toBeLessThan(token('tooltip'))
    // The full-screen sheets, which take no step: a session's, a file's own, a drawing's.
    const fileSheet = Number(/html \.file-content-view\.fv-fullscreen \{[^}]*z-index:\s*(\d+);/.exec(read('web/src/styles/fullscreen-tab.css'))?.[1])
    const drawing = Number(/export const FULLSCREEN_Z = (\d+);/.exec(read('web/src/components/drawing/drawing-overlay.ts'))?.[1])
    for (const sheet of [token('sheet'), fileSheet, drawing]) {
      expect(sheet).toBeGreaterThan(0)
      expect(sheet).toBeLessThan(UNDER)
    }
  })

  it('one rule steps every cover down while the card is up, at the weight of the scrim\'s own rule', () => {
    expect(family).toContain(STEPS_DOWN)
    // After the family's scrim rule, which it ties with (one class): the later one wins.
    expect(family.indexOf(STEPS_DOWN)).toBeGreaterThan(family.search(/\nhtml \.wn-scrim \{[^}]*z-index: var\(--z-modal\);/))
    // A menu left open under a cover that opened after it goes down with it: the family's order holds.
    expect(family).toContain(`${WHILE_CARD_UP} > .wn-overlay:where(:has(~ :is(.wn-scrim, .wn-cover))) {\n  z-index: var(--z-cover-under-notice) !important;\n}`)
    // Told by the card's own slot, so the step ends the moment the card goes, whatever the stack's class says.
    expect(read('web/src/components/sessions/VoiceElsewhereCard.tsx')).toContain('<CornerSlot order={CORNER_ORDER.voice} className="corner-slot-voice">')
    expect(read('web/src/components/quickbar/QuickBarHost.tsx')).toContain("<div className=\"qb-layer\" data-open={open ? 'true' : 'false'}>")
  })

  it('the viewers and sheets with a ground of their own are marked as covers', () => {
    for (const cls of ['lightbox-overlay', 'mail-attachment-viewer', 'phone-confirm-sheet-root']) expect([...coverClasses], cls).toContain(cls)
    // No cover keeps a layer patch of its own (2026-12-26: the Scratchpad and the composer's Draw each had one).
    const own = walk(SRC, ['.css', '.ts', '.tsx']).filter((file) => /--z-sheet-dialog|is-over-page/.test(fs.readFileSync(file, 'utf8')))
    expect(own.map((file) => path.relative(ROOT, file))).toEqual([])
  })

  it('every layer at or over the card\'s is a menu, a tooltip, a cover of the kind, or named here with why', () => {
    const steppedDown = new Set(['wn-scrim', 'wn-cover', 'dialog-resize-layer', ...coverClasses])
    const seen = new Set<string>()
    const loose: string[] = []
    for (const file of walk(SRC, ['.css'])) {
      for (const d of scanCss(path.relative(ROOT, file), fs.readFileSync(file, 'utf8'))) {
        if (d.prop !== 'z-index') continue
        const layer = layerOf(d.value)
        if (layer === null || layer < CARD) continue
        if (/^var\(--z-(menu|tooltip)\)/.test(d.value)) continue
        for (const selector of d.selectors) {
          const named = Object.keys(OVER_THE_CARD).find((key) => selector.endsWith(key))
          if (named) { seen.add(named); continue }
          if (subjectClasses(selector).some((c) => steppedDown.has(c))) continue
          loose.push(`${d.file}:${d.line} ${selector} { z-index: ${d.value} }`)
        }
      }
    }
    expect(loose, 'a cover takes wn-scrim or wn-cover (overlay-family.css), never a layer of its own over the voice card').toEqual([])
    // No stale entry: each named layer is still there.
    expect(Object.keys(OVER_THE_CARD).filter((key) => !seen.has(key))).toEqual([])
    // A layer set from script: none at or over the card's.
    const inline = walk(SRC, ['.ts', '.tsx']).flatMap((file) =>
      [...fs.readFileSync(file, 'utf8').matchAll(/zIndex:\s*(\d{4,})\b/g)].filter((m) => Number(m[1]) >= CARD).map((m) => `${path.relative(ROOT, file)} ${m[0]}`))
    expect(inline).toEqual([])
  })

  it('the card keeps one ground over a page, a mask or a dark viewer: the glass\'s tint on the page\'s ground, nothing showing through', () => {
    // 2026-12-27: over the picture viewer's dark ground the card's glass went dark with it, and its words were hard to read.
    expect(read('web/src/styles/voice-conversation.css')).toMatch(/\nhtml \.wn-notice\.wn-notice\.voice-elsewhere \{\s*background: linear-gradient\(var\(--glass-frost-bg\), var\(--glass-frost-bg\)\) var\(--bg\);\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;\s*\}/)
    // Heavier than the glass's own rule (two classes), lighter than the greyed card's (four), which keeps its grey ground.
    expect(read('web/src/styles/overlay-glass.css')).toMatch(/\n {2}html \.wn-glass-frost\.wn-glass-frost \{\s*background: var\(--glass-frost-bg\);/)
    expect(read('web/src/styles/thread-ack-stay.css')).toContain('html .wn-notice.wn-notice.is-stay.is-stay { background: var(--ack-stay-ground);')
    expect(read('web/src/components/sessions/VoiceElsewhereCard.tsx')).toContain('className="voice-elsewhere"')
  })

  it('the scan tells a layer over the card from one under it', () => {
    expect(layerOf('var(--z-modal)')).toBe(token('modal'))
    expect(layerOf('calc(var(--z-sheet) + 2)')).toBe(token('sheet') + 2)
    expect(layerOf('10040 !important')).toBe(10040)
    expect(layerOf('var(--over-words, 2)')).toBeNull()
    expect(subjectClasses('html body .notification-panel.nfc-panel-wide')).toEqual(['notification-panel', 'nfc-panel-wide'])
    expect(subjectClasses('.a > .b ~ .c')).toEqual(['c'])
  })
})
