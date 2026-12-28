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
import { specificityOf } from '../../web/css-subject-keys'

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
const WHILE_CARD_UP = 'body:where(.voice-card-up):where(:not(.quick-bar-open))'
const STEPS_DOWN = `${WHILE_CARD_UP} :is(.wn-scrim, .wn-cover, .dialog-resize-layer) {\n  z-index: var(--z-cover-under-notice);\n}`

/** Heavier than the rule that steps the covers down: `a` wins over it whatever the order of the sheets. */
const STEP_WEIGHT = specificityOf(`${WHILE_CARD_UP} :is(.wn-scrim, .wn-cover, .dialog-resize-layer)`)!
/** Over 0: heavier than the step down. A selector the scan cannot weigh counts as heavier. */
const heavier = (selector: string) => {
  const w = specificityOf(selector)
  return w ? w[0] - STEP_WEIGHT[0] || w[1] - STEP_WEIGHT[1] || w[2] - STEP_WEIGHT[2] : 1
}

/** Where a script may name a layer itself, and why none of them reaches the card's. */
const SCRIPT_LAYERS: Record<string, string> = {
  'web/src/components/org/leave-motion-run.ts': 'a leaving row\'s copy inside its own list: 1 or -1',
  'web/src/components/drawing/drawing-overlay.ts': 'the boxes around a drawing shown full screen, raised to its sheet layer (FULLSCREEN_Z, under the card: checked above)',
}

/** Every class an element marked `wn-cover` (or `wn-scrim`, below) in the source also carries: the viewers and sheets of the kind. */
const marked = (mark: string) => new Set(walk(SRC, ['.tsx']).map((file) => fs.readFileSync(file, 'utf8')).filter((src) => src.includes(mark)).flatMap((src) =>
  elements(src).map((el) => className(el.attrs)).filter((cls) => has(cls, mark)).flatMap((cls) => cls.match(/[a-z][\w]*(?:-[\w-]+)+/g) ?? [])))
const scrimClasses = marked('wn-scrim')
const coverClasses = marked('wn-cover')

/**
 * What the room under the phone's row caps, as the rule names it: a family dialog, or a part that
 * says so. Each a class of its own, in place of the `> *` it was until 2026-12-28
 * (css-whole-subtree-names-ratchet.test.ts: with `> *` a change of wn-scrim or wn-cover on an
 * element styled everything under it again; css-subject-keys.test.ts: a subject with no class is
 * tried on every element of the page).
 */
const PARTS = ['.wn-dialog', '.wn-cover-part']
/** An element right under a cover that the room does not cap, and why. */
const NOT_CAPPED: Record<string, string> = {
  'phone-confirm-sheet-backdrop': 'a sheet\'s dimming key: it covers the whole cover, the border too, by the rule of its own (read below)',
}
/** A component written right under a cover that draws no box there: one that returns nothing (the cover's Escape), and why for the rest. */
const DRAWS_NOTHING = ['PlanModalEscape', 'TerminalModalEscape', 'PaletteModal']
/** One that draws its box as a child of <body> (a portal), never under the cover it is written in: its file. */
const DRAWS_ELSEWHERE: Record<string, string> = {
  ConfirmDialog: 'web/src/components/common/ConfirmDialog.tsx',
  ContextMenu: 'web/src/components/common/ContextMenu.tsx',
}

/** A layer at or over the card's that is neither a menu, a tooltip nor a cover, and why it may stand there. */
const OVER_THE_CARD: Record<string, string> = {
  '.corner-stack.keeps-voice': 'the stack itself, while the card is up',
  '.qb-layer': 'the quick bar: a palette opened by a key and typed into for a moment. It and a picture opened from it stand over everything, the card too (the rule stands down while it is open)',
  '.page-find': 'the find bar: a small bar the person opens by a key, over whatever they search in',
  '.cal-drag-cursor-chip': 'the chip under the pointer while a calendar event is dragged: it takes no press',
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
    // The drawing editor's own dialogs name their layer with !important (our number, 2026-12-28:
    // they stood over the card): they step down by a heavier rule of the same kind.
    expect(read('web/src/components/drawing/drawing-workspace.css')).toContain('\n.excalidraw-modal-container { z-index: 10040 !important; }')
    expect(family).toContain(`${WHILE_CARD_UP} > .excalidraw-modal-container {\n  z-index: var(--z-cover-under-notice) !important;\n}`)
  })

  it('both states are a class on <body> that the app sets, never a :has() over the page', () => {
    // 2026-12-28: `body:where(:has(> .corner-stack.keeps-voice > .corner-slot-voice))` before a
    // cover anywhere below made WebKit walk the document for each cover that came or went
    // (css-has-invalidation-ratchet.test.ts, shape 4). The block's one :has() left stands on the
    // element it styles (a menu before a cover, among <body>'s children).
    const block = family.slice(family.indexOf(STEPS_DOWN), family.indexOf('\nhtml .wn-dialog-head {'))
    const selectors = scanCss('overlay-family.css', block).flatMap((d) => d.selectors)
    expect(selectors.length).toBeGreaterThan(5)
    expect([...new Set(selectors.filter((sel) => sel.includes(':has(')))]).toEqual([`${WHILE_CARD_UP} > .wn-overlay:where(:has(~ :is(.wn-scrim, .wn-cover)))`])
    // Told by the card's own slot, in the stack's one look at the page: on with the card, and off
    // in the task its slot leaves in, so no cover stays a layer down after it.
    const stack = read('web/src/components/common/corner-stack.tsx')
    expect(read('web/src/components/sessions/VoiceElsewhereCard.tsx')).toContain('<CornerSlot order={CORNER_ORDER.voice} className="corner-slot-voice">')
    expect(stack).toContain("const VOICE_CARD_UP_CLASS = 'voice-card-up';")
    expect(stack).toMatch(/const voiceUp = !!stack\.querySelector\('\.corner-slot-voice > \*'\);\n[^\n]*\n(?: *\/\/[^\n]*\n)* *document\.body\.classList\.toggle\(VOICE_CARD_UP_CLASS, voiceUp\);/)
    expect(stack).toContain('useLayoutEffect(() => () => { queueMicrotask(sync); }, []);')
    // The quick bar says it is open in the commit that shows it, and takes it back when it goes.
    const bar = read('web/src/components/quickbar/QuickBarHost.tsx')
    expect(bar).toContain("<div className=\"qb-layer\" data-open={open ? 'true' : 'false'}>")
    expect(bar).toContain("const QUICK_BAR_OPEN_CLASS = 'quick-bar-open';")
    expect(bar).toMatch(/useLayoutEffect\(\(\) => \{\n *document\.body\.classList\.toggle\(QUICK_BAR_OPEN_CLASS, open\);\n *return \(\) => \{ document\.body\.classList\.remove\(QUICK_BAR_OPEN_CLASS\); \};\n *\}, \[open\]\);/)
  })

  it('the viewers and sheets with a ground of their own are marked as covers', () => {
    for (const cls of ['lightbox-overlay', 'mail-attachment-viewer', 'phone-confirm-sheet-root']) expect([...coverClasses], cls).toContain(cls)
    // No cover keeps a layer patch of its own (2026-12-26: the Scratchpad and the composer's Draw each had one).
    const own = walk(SRC, ['.css', '.ts', '.tsx']).filter((file) => /--z-sheet-dialog|is-over-page/.test(fs.readFileSync(file, 'utf8')))
    expect(own.map((file) => path.relative(ROOT, file))).toEqual([])
  })

  it('every layer at or over the card\'s is a menu, a tooltip, a cover of the kind, or named here with why', () => {
    const steppedDown = new Set(['wn-scrim', 'wn-cover', 'dialog-resize-layer', 'excalidraw-modal-container', ...coverClasses])
    const stepsDownLine = family.slice(0, family.indexOf(STEPS_DOWN)).split('\n').length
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
          // A cover of the kind, as long as the rule that steps it down still wins: lighter than
          // that rule, or the family's own scrim rule written before it. A heavier selector or an
          // !important keeps its layer while the card is up (`html .foo.wn-scrim { z-index: 10000 }`).
          // The drawing editor's dialogs alone name theirs with !important: the family's own heavier rule, read above, steps them down.
          const beaten = /!important/.test(d.value)
            ? selector === '.excalidraw-modal-container'
            : heavier(selector) < 0 || (heavier(selector) === 0 && d.file.endsWith('overlay-family.css') && d.line < stepsDownLine)
          if (subjectClasses(selector).some((c) => steppedDown.has(c)) && beaten) continue
          loose.push(`${d.file}:${d.line} ${selector} { z-index: ${d.value} }`)
        }
      }
    }
    expect(loose, 'a cover takes wn-scrim or wn-cover (overlay-family.css), never a layer of its own over the voice card, nor one the step down cannot beat').toEqual([])
    // No stale entry: each named layer is still there.
    expect(Object.keys(OVER_THE_CARD).filter((key) => !seen.has(key))).toEqual([])
  })

  it('no script names a layer at or over the card\'s', () => {
    // An inline layer beats every sheet, the step down too. In a style object: a number under the
    // card's, or the menus' and tooltips' token. Written to an element (`style.zIndex = `, a
    // 'z-index' property): only in the files named here, each with what it writes.
    const inline: string[] = []
    const writes = new Set<string>()
    for (const file of walk(SRC, ['.ts', '.tsx'])) {
      const rel = path.relative(ROOT, file)
      if (/\.test\.tsx?$/.test(rel)) continue
      const src = fs.readFileSync(file, 'utf8')
      for (const m of src.matchAll(/\bzIndex:\s*([^,}\n]+)/g)) {
        const value = m[1]!.trim()
        if (value === 'undefined' || /^'var\(--z-(menu|tooltip)\)'$/.test(value)) continue
        if (/^\d+$/.test(value) && Number(value) < CARD) continue
        inline.push(`${rel} ${m[0]}`)
      }
      if (/\.style\.zIndex\s*=|['"]z-index['"]/.test(src)) writes.add(rel)
    }
    expect(inline).toEqual([])
    expect([...writes].sort()).toEqual(Object.keys(SCRIPT_LAYERS).sort())
  })

  it('on the phone a cover\'s content starts below the card\'s row, is never taller than what is left, and a sheet is dimmed whole', () => {
    // 2026-12-28, a 390px window: a tall dialog's title and close key and a viewer's own bar lay
    // under the card. The cover still lies over the whole window; the bar's and the row's height
    // is a clear border at its top.
    const PHONE = '@media (max-width: 768px), (pointer: coarse) and (max-height: 500px)'
    const UP = 'html body:where(.voice-card-up) :is(.wn-scrim, .wn-cover)'
    const phone = scanCss('overlay-family.css', family).filter((d) => d.atRules.includes(PHONE))
    const of = (selector: string, prop: string) => phone.find((d) => d.prop === prop && d.selectors.length === 1 && d.selectors[0] === selector)?.value
    expect(of(UP, 'border-top')).toBe('var(--phone-topbar-h) solid transparent')
    expect(of(UP, 'background-clip')).toBe('border-box')
    const caps = phone.filter((d) => d.prop === 'max-height' && d.selectors.join() === PARTS.map((part) => `${UP} > ${part}`).join())
    expect(caps.map((d) => d.value)).toEqual(['min(var(--cover-cap, 100%), 100%) !important'])
    // No other !important max-height of the app reaches a part under a cover, so the cap's weight decides nothing.
    const others = walk(SRC, ['.css']).flatMap((file) => scanCss(path.relative(ROOT, file), fs.readFileSync(file, 'utf8')))
      .filter((d) => d.prop === 'max-height' && /!important/.test(d.value) && !d.file.endsWith('overlay-family.css'))
    expect(others.filter((d) => d.selectors.some((sel) => subjectClasses(sel).some((c) => c === 'wn-dialog' || c === 'wn-cover-part' || scrimClasses.has(c) || coverClasses.has(c)))).map((d) => `${d.file}:${d.line}`)).toEqual([])
    // A sheet's dimming child (a key that closes it) covers the whole cover, the border too: the
    // bar and the row stayed bright over a confirm sheet, and a tap there closed nothing.
    expect(read('web/src/styles/phone-layout.css')).toMatch(/\n\.phone-confirm-sheet-backdrop \{\s*position: absolute;\s*inset: 0;/)
    expect(of(`${UP} > .phone-confirm-sheet-backdrop`, 'top')).toBe('calc(-1 * var(--phone-topbar-h))')
    expect(of(`${UP} > .phone-confirm-sheet-backdrop`, 'max-height')).toBe('none !important')
    for (const sheet of ['web/src/components/common/PhoneConfirmSheet.tsx', 'web/src/components/tasks/PhonePhaseSheet.tsx']) {
      const root = elements(read(sheet)).find((el) => has(className(el.attrs), 'wn-cover'))
      expect(root?.kids.map((kid) => className(kid.attrs)).filter((cls) => /backdrop/.test(cls)), sheet).toEqual(['"phone-confirm-sheet-backdrop"'])
    }
    // A mask laid out under the bar by its own rule starts below the card already: it says so, or it would start twice as low.
    const underBar = walk(SRC, ['.css']).flatMap((file) => scanCss(path.relative(ROOT, file), fs.readFileSync(file, 'utf8')))
      .filter((d) => (d.prop === 'top' || d.prop === 'inset') && /--phone-(?:topbar|bar)-h/.test(d.value))
      .filter((d) => d.selectors.some((sel) => subjectClasses(sel).some((c) => scrimClasses.has(c) || coverClasses.has(c))))
    expect(underBar.length).toBeGreaterThan(0)
    const all = walk(SRC, ['.css']).flatMap((file) => scanCss(path.relative(ROOT, file), fs.readFileSync(file, 'utf8')))
    for (const d of underBar) {
      const own = all.find((o) => o.file === d.file && o.prop === 'border-top' && o.selectors.join() === d.selectors.join())
      expect(own?.value, `${d.file}:${d.line} ${d.selectors.join(', ')}`).toBe('0')
    }
  })

  it('on the phone the room left under the row never raises a panel\'s own cap', () => {
    // 2026-12-28: `max-height: 100% !important` on everything under a cover also raised the caps
    // smaller than the room (the notes popup's 80vh, a plan's 85vh). CSS cannot read the cap an
    // element was given, so a panel whose cap can be smaller than the room says it as --cover-cap
    // and the one rule takes the lesser. Read here: every panel the sources put right under a
    // cover, and each max-height of its own.
    const PHONE = '@media (max-width: 768px), (pointer: coarse) and (max-height: 500px)'
    const UP = 'html body:where(.voice-card-up) :is(.wn-scrim, .wn-cover)'
    const up = scanCss('overlay-family.css', family).filter((d) => d.atRules.includes(PHONE) && d.selectors.join() === UP)
    // A cap said by the panel this cover stands in is not this cover's panel's.
    expect(up.find((d) => d.prop === '--cover-cap')?.value).toBe('initial')

    const panels = new Set(walk(SRC, ['.tsx']).map((file) => fs.readFileSync(file, 'utf8')).filter((src) => /wn-scrim|wn-cover/.test(src)).flatMap((src) =>
      elements(src).filter((el) => has(className(el.attrs), 'wn-scrim') || has(className(el.attrs), 'wn-cover'))
        .flatMap((el) => el.kids.flatMap((kid) => className(kid.attrs).match(/[a-z][\w]*(?:-[\w-]+)+/g) ?? []))))
    for (const known of ['lightbox-image', 'notes-popup-container', 'plan-popup-container', 'shortcuts-help', 'am-modal']) expect([...panels], known).toContain(known)
    const all = walk(SRC, ['.css']).flatMap((file) => scanCss(path.relative(ROOT, file), fs.readFileSync(file, 'utf8')))
    const ofPanel = (d: { selectors: string[] }) => d.selectors.some((sel) => subjectClasses(sel).some((c) => panels.has(c)))
    const sameRule = (d: { file: string; selectors: string[]; atRules: string[] }, prop: string) =>
      all.find((o) => o.file === d.file && o.prop === prop && o.selectors.join() === d.selectors.join() && o.atRules.join() === d.atRules.join())?.value
    // The room is the window less the bar (44px) and the row (40px and its 12px of air) at least:
    // a cap of the window less up to that is never under the room, so the room cannot raise it.
    const ROOM_MARGIN_PX = 96
    const loose: string[] = []
    for (const d of all.filter((d) => d.prop === 'max-height' && ofPanel(d) && !d.file.endsWith('overlay-family.css'))) {
      const value = d.value.replace(/\s*!important$/, '')
      const margin = /^calc\(100d?vh - (\d+)px\)$/.exec(value)
      const own = sameRule(d, '--cover-cap')
      const fine = value === 'var(--cover-cap)' ? own !== undefined && own !== 'initial'
        : margin ? Number(margin[1]) <= ROOM_MARGIN_PX
        // A rule that lifts the cap lifts the said one with it; the whole of the cover is the room itself.
        : value === 'none' ? own === 'initial'
        : value === '100%'
      if (!fine) loose.push(`${d.file}:${d.line} ${d.selectors.join(', ')} { max-height: ${d.value} }`)
    }
    expect(loose, 'a panel under a cover says a cap that can be smaller than the room as --cover-cap (max-height: var(--cover-cap)), or the room would raise it while the voice row is up').toEqual([])
    // Each cap said is the one its panel takes, and the ones that showed it are among them.
    const said = all.filter((d) => d.prop === '--cover-cap' && d.value !== 'initial')
    for (const d of said) {
      expect(all.some((o) => o.file === d.file && o.prop === 'max-height' && o.value === 'var(--cover-cap)' && o.selectors.join() === d.selectors.join()), `${d.file}:${d.line}`).toBe(true)
    }
    const saying = new Set(said.flatMap((d) => d.selectors))
    for (const selector of ['.notes-popup-container', '.plan-popup-container', '.lightbox-image']) expect([...saying], selector).toContain(selector)
  })

  it('everything the sources put right under a cover is a family dialog or says wn-cover-part: the room caps it', () => {
    // The rule names what it caps, so a panel with neither class would keep its own height and put
    // its title and close key under the row again. Read: every element written right under an
    // element marked wn-scrim or wn-cover.
    const loose: string[] = []
    const seen = { notCapped: new Set<string>(), nothing: new Set<string>() }
    let covers = 0
    for (const file of walk(SRC, ['.tsx'])) {
      const src = fs.readFileSync(file, 'utf8')
      if (/\.test\.tsx$/.test(file) || !/wn-scrim|wn-cover/.test(src)) continue
      for (const el of elements(src).filter((e) => has(className(e.attrs), 'wn-scrim') || has(className(e.attrs), 'wn-cover'))) {
        covers++
        for (const kid of el.kids) {
          const cls = className(kid.attrs)
          if (/^[A-Z]/.test(kid.name)) {
            if (DRAWS_NOTHING.includes(kid.name) || kid.name in DRAWS_ELSEWHERE) seen.nothing.add(kid.name)
            else loose.push(`${path.relative(ROOT, file)}:${kid.line} <${kid.name}>`)
            continue
          }
          const named = Object.keys(NOT_CAPPED).find((name) => has(cls, name))
          if (named) seen.notCapped.add(named)
          else if (!has(cls, 'wn-dialog') && !has(cls, 'wn-cover-part')) loose.push(`${path.relative(ROOT, file)}:${kid.line} <${kid.name} className=${cls}>`)
        }
      }
    }
    expect(covers).toBeGreaterThan(40)
    expect(loose, 'what stands right under a cover is a family dialog (wn-dialog) or carries wn-cover-part; a component there that draws a box puts the class on that box and is checked here by name').toEqual([])
    // No stale entry.
    expect([...seen.notCapped].sort()).toEqual(Object.keys(NOT_CAPPED).sort())
    expect([...seen.nothing].sort()).toEqual([...DRAWS_NOTHING, ...Object.keys(DRAWS_ELSEWHERE)].sort())
    for (const name of DRAWS_NOTHING) {
      const owner = walk(SRC, ['.tsx']).map((file) => fs.readFileSync(file, 'utf8')).find((src) => src.includes(`function ${name}(`))
      expect(owner, name).toMatch(new RegExp(`function ${name}\\([^\\n]*\\n[^\\n]*\\n {2}return null;\\n\\}`))
    }
    for (const [name, file] of Object.entries(DRAWS_ELSEWHERE)) {
      const src = read(file)
      const body = src.slice(src.indexOf(`export function ${name}(`))
      expect(body.slice(0, body.indexOf('\n}\n')), name).toMatch(/\n {2}return createPortal\(\n/)
      expect(body.slice(0, body.indexOf('\n}\n')), name).toMatch(/\n {4}document\.body,\n {2}\);$/)
    }
    // The two parts written as a value, which the scan above does not see under their cover.
    expect(read('web/src/components/notes/NoteZoom.tsx')).toContain('className={`lightbox-image wn-cover-part${')
    expect(read('web/src/components/sessions/SessionTerminal.tsx')).toContain("className={`session-terminal-panel${embedded ? ' session-terminal-panel-embedded' : ' wn-dialog'}")
  })

  it('the card keeps one ground over a page, a mask or a dark viewer: the glass\'s tint on the page\'s ground, nothing showing through', () => {
    // 2026-12-27: over the picture viewer's dark ground the card's glass went dark with it, and its words were hard to read.
    // A form of the shared card (NoticeCard `opaque`), never a rule of the voice card's own.
    expect(read('web/src/styles/notice-card.css')).toMatch(/\nhtml \.wn-notice\.wn-notice\.is-opaque \{\s*background: linear-gradient\(var\(--glass-frost-bg\), var\(--glass-frost-bg\)\) var\(--bg\);\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;\s*\}/)
    expect(read('web/src/components/common/NoticeCard.tsx')).toContain("p.opaque && 'is-opaque', p.row && 'is-row'")
    expect(read('web/src/components/sessions/VoiceElsewhereCard.tsx')).toMatch(/\n {4}opaque: true,\n {4}row,\n/)
    expect(read('web/src/styles/voice-conversation.css')).not.toMatch(/backdrop-filter|background:[^;]*glass/)
    // Heavier than the glass's own rule (two classes), lighter than the greyed card's (four), which keeps its grey ground.
    expect(read('web/src/styles/overlay-glass.css')).toMatch(/\n {2}html \.wn-glass-frost\.wn-glass-frost \{\s*background: var\(--glass-frost-bg\);/)
    expect(read('web/src/styles/thread-ack-stay.css')).toContain('html .wn-notice.wn-notice.is-stay.is-stay { background: var(--ack-stay-ground);')
    expect(read('web/src/components/sessions/VoiceElsewhereCard.tsx')).toContain('className="voice-elsewhere"')
  })

  it('the scan tells a layer over the card from one under it, and a rule the step down beats from one it does not', () => {
    expect(STEP_WEIGHT).toEqual([0, 1, 1])
    expect(heavier('.lightbox-overlay')).toBeLessThan(0)
    expect(heavier('html .wn-scrim')).toBe(0)
    expect(heavier('html .foo.wn-scrim')).toBeGreaterThan(0)
    expect(heavier('html body .phone-confirm-sheet-root')).toBeGreaterThan(0)
    expect(layerOf('var(--z-modal)')).toBe(token('modal'))
    expect(layerOf('calc(var(--z-sheet) + 2)')).toBe(token('sheet') + 2)
    expect(layerOf('10040 !important')).toBe(10040)
    expect(layerOf('var(--over-words, 2)')).toBeNull()
    expect(subjectClasses('html body .notification-panel.nfc-panel-wide')).toEqual(['notification-panel', 'nfc-panel-wide'])
    expect(subjectClasses('.a > .b ~ .c')).toEqual(['c'])
  })
})
