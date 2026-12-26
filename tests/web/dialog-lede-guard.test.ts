/**
 * The sentence under a dialog's title that says what the dialog is for is one look, the family's
 * `wn-dialog-lede`: 13 px (`--font-size-md`), line 1.5, `--fg-secondary`, the look of a confirm's
 * message (`app-modal-message`). A dialog's own class beside it keeps only where it stands
 * (standard.md, "Overlays", the dialog panel's row).
 *
 * 2026-12-26, the UI audit, measured at 1280 px on the fixture server: four dialogs drew that
 * sentence under a class of their own, three of them muted with the page's line height (the
 * transfer dialog, the Org chart, its node form) and one in `--fg-secondary` at 1.5 (a project's
 * scripts), beside the confirm's message at `--fg-secondary` and 1.5.
 *
 * What this reads (web/src; key-row-scan.ts): the element that follows a `wn-dialog-head` or a
 * dialog's title (`app-modal-title`), and a `<p>` inside a head. When it is a `<p>`, `<div>` or
 * `<span>` that holds no element and four words or more of written text, it is the sentence, and
 * must be `wn-dialog-lede` or `app-modal-message`. And the style sheets: the family rule's three
 * values, and that no class listed as a place sets type or colour.
 *
 * What it cannot see: a sentence that comes from an expression alone (a name, a prop), and one
 * that stands further down the dialog (a field's hint, a note above the foot).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { className, elements, has, type El } from './key-row-scan'
import { walk, scanCss, type Decl } from './css-scan'
import { stripComments } from './source-text-scan'

const ROOT = join(__dirname, '..', '..')
const WEB = join(ROOT, 'web', 'src')

/** The classes that only place a lede in their dialog. */
const PLACES = ['.xfer-intro', '.project-scripts-lede', '.org-sheet-hint', '.oc-form-lede', '.topic-dialog-lede']
/** `<file>:<class>`: a sentence under a title that keeps a look of its own, and why. The list only gets shorter. */
const OWN_LOOK: Record<string, string> = {
  'web/src/components/org/ThreadOrganizePrompt.tsx:org-organize-prompt-owner': 'a status line more than a lede: it says whose prompt this is and when it changed (data-own), 12 px',
}

const SENTENCE_TAGS = new Set(['p', 'div', 'span'])
/** The written words of an element: its text with every `{...}` and tag taken out. */
function written(src: string, el: El): string {
  let s = src.slice(el.innerStart, el.innerEnd < 0 ? el.innerStart : el.innerEnd)
  for (let n = 0; n < 6 && /\{[^{}]*\}/.test(s); n++) s = s.replace(/\{[^{}]*\}/g, ' ')
  return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}
const isSentence = (src: string, el: El) => SENTENCE_TAGS.has(el.name) && el.kids.length === 0 && written(src, el).split(' ').filter((w) => /[A-Za-z]{2,}/.test(w)).length >= 4
const isFamily = (el: El) => { const c = className(el.attrs); return has(c, 'wn-dialog-lede') || has(c, 'app-modal-message') }

export function ledeFaults(source: string): { line: number; cls: string }[] {
  // The scan's offsets are those of the source with its comments blanked: read the same text.
  const src = stripComments(source)
  const out = new Map<El, { line: number; cls: string }>()
  const check = (el: El | undefined) => {
    if (el && isSentence(src, el) && !isFamily(el)) out.set(el, { line: el.line, cls: className(el.attrs).replace(/["'`{}]/g, '').trim().split(/\s+/)[0] ?? '' })
  }
  for (const el of elements(src)) {
    const cls = className(el.attrs)
    const head = has(cls, 'wn-dialog-head')
    if (!head && !has(cls, 'app-modal-title')) continue
    const sibs = el.parent?.kids ?? []
    check(sibs[sibs.indexOf(el) + 1])
    if (head) for (const k of el.kids.flatMap(function all(e: El): El[] { return [e, ...e.kids.flatMap(all)] })) if (k.name === 'p') check(k)
  }
  return [...out.values()]
}

const decls: Decl[] = walk(WEB, ['.css']).flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
function declared(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const d of decls) if (d.atRules.length === 0 && d.selectors.includes(selector)) out[d.prop] = d.value
  return out
}

describe("the sentence under a dialog's title is the family's lede", () => {
  it('the scan catches what it guards and passes what it does not', () => {
    const head = '<div className="wn-dialog-head"><div className="app-modal-title">Move it</div><button className="btn btn-icon wn-dialog-close" /></div>'
    expect(ledeFaults(`<div>${head}<div className="my-intro">Same task, same conversation: only where it runs changes.</div></div>`).map((f) => f.cls)).toEqual(['my-intro'])
    expect(ledeFaults(`<div>${head}<div className="my-intro wn-dialog-lede">Same task, same conversation: only where it runs changes.</div></div>`)).toEqual([])
    expect(ledeFaults(`<div>${head}<div className="app-modal-message">This removes the note and every draft of it.</div></div>`)).toEqual([])
    // A title with no head, the sentence behind a condition.
    expect(ledeFaults('<form><h3 className="app-modal-title">New VP</h3>{fresh && <p className="my-hint">Drag projects onto it once it is made.</p>}</form>').map((f) => f.cls)).toEqual(['my-hint'])
    // A sentence inside the head, under the title.
    expect(ledeFaults('<header className="wn-dialog-head"><div><h2 className="pane-title">Chart</h2><p className="my-hint">Nothing changes until you confirm it.</p></div></header>').map((f) => f.cls)).toEqual(['my-hint'])
    // A name from an expression is a subject line, a body is not a sentence, a field's hint stands further down.
    expect(ledeFaults(`<div>${head}<p className="my-sub">{title}</p></div>`)).toEqual([])
    expect(ledeFaults(`<div>${head}<div className="my-body"><label>Name of the new project here</label></div></div>`)).toEqual([])
    expect(ledeFaults(`<div>${head}<div className="my-body">{body}</div><p className="my-hint">Empty means the default applies here.</p></div>`)).toEqual([])
  })

  it('no dialog in web/src draws that sentence under a look of its own', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f) && relative(ROOT, f).startsWith('web/src/'))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const hits: string[] = []
    const used = new Set<string>()
    let ledes = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (!/wn-dialog-head|app-modal-title/.test(src)) continue
      ledes += elements(src).filter((el) => has(className(el.attrs), 'wn-dialog-lede')).length
      const name = relative(ROOT, f)
      for (const h of ledeFaults(src)) {
        const key = `${name}:${h.cls}`
        if (key in OWN_LOOK) used.add(key)
        else hits.push(`${name}:${h.line}: <${h.cls}> is the sentence under a dialog's title`)
      }
    }
    expect(ledes, 'the scan sees the ledes it guards').toBeGreaterThanOrEqual(4)
    expect(hits, "the sentence under a dialog's title is wn-dialog-lede (standard.md, Overlays)").toEqual([])
    expect(Object.keys(OWN_LOOK).filter((k) => !used.has(k)), 'an entry that no longer matches goes').toEqual([])
  })

  it("the family rule is the confirm message's look", () => {
    const lede = declared('.wn-dialog-lede')
    const message = declared('.app-modal-message')
    expect(lede['font-size']).toBe('var(--font-size-md)')
    expect(lede['line-height']).toBe('1.5')
    expect(lede.color).toBe('var(--fg-secondary)')
    for (const prop of ['font-size', 'line-height', 'color']) expect(message[prop], `.app-modal-message ${prop}`).toBe(lede[prop])
  })

  it.each(PLACES)('%s only places its sentence', (place) => {
    const own = declared(place)
    expect(Object.keys(own).length, `${place} is declared`).toBeGreaterThan(0)
    expect(Object.keys(own).filter((p) => /^(font|color$|line-height$|letter-spacing$)/.test(p)), `${place} sets no type or colour`).toEqual([])
  })
})
