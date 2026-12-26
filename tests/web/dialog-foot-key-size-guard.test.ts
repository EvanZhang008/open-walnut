/**
 * The keys of words in a dialog's foot are the family's key at its own size (`.btn`, 34 px), never
 * the small key of rows, toolbars and popovers (`.btn-sm`, 28 px), and every foot is the family's
 * (`wn-dialog-foot`): standard.md, "Overlays", the dialog panel's row.
 *
 * 2026-12-26, the UI audit, measured at 1280 px on the fixture server: 18 dialog foots drew their
 * keys 34 px tall (the shared confirm, the transfer dialog, the first-run dialog, a topic's form),
 * and four drew them 28 px: the Org chart's node form and its question, the inbox's "Choose a
 * task" and the passwords import. Two foots were the family's row by their own rule only
 * (`oc-confirm-actions`, `app-modal-actions`).
 *
 * What this reads (web/src; key-row-scan.ts): every element whose class names `wn-dialog-foot` or
 * `app-modal-actions`, and each element under it whose class names `btn`. A small key of words
 * there is a hit; an icon key (`btn-icon`) is not read. An `app-modal-actions` row with no
 * `wn-dialog-foot` is a hit too.
 *
 * What it cannot see: a foot under a name of its own (a popover's or a card's confirm row is not a
 * dialog's foot and keeps the small key), and a class built in an expression the scan cannot read.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { className, elements, has, under } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')

/** `<file>: <why>` for a foot that keeps a small key. The list only gets shorter. */
const SMALL_KEY_STAYS: Record<string, string> = {}

export function footFaults(src: string): { line: number; what: string }[] {
  const out: { line: number; what: string }[] = []
  for (const el of elements(src)) {
    const cls = className(el.attrs)
    const family = has(cls, 'wn-dialog-foot')
    if (!family && !has(cls, 'app-modal-actions')) continue
    if (!family) out.push({ line: el.line, what: 'a dialog foot that is not wn-dialog-foot' })
    for (const k of under(el)) {
      const c = className(k.attrs)
      if (has(c, 'btn') && has(c, 'btn-sm') && !has(c, 'btn-icon')) out.push({ line: k.line, what: 'a small key in a dialog foot' })
    }
  }
  return out
}

describe("a dialog's foot keys are the family's key at its own size", () => {
  it('the scan catches what it guards and passes what it does not', () => {
    expect(footFaults('<div className="app-modal-actions wn-dialog-foot"><button className="btn btn-ghost">Cancel</button><button className="btn btn-primary">Save</button></div>')).toEqual([])
    expect(footFaults('<footer className="wn-dialog-foot"><button className="btn btn-sm btn-ghost">Cancel</button><button className="btn btn-sm btn-primary">Save</button></footer>').map((f) => f.what))
      .toEqual(['a small key in a dialog foot', 'a small key in a dialog foot'])
    expect(footFaults('<div className={`pw-modal-actions wn-dialog-foot${wide ? " is-wide" : ""}`}><span><button className="btn btn-sm">Back</button></span></div>').map((f) => f.what))
      .toEqual(['a small key in a dialog foot'])
    expect(footFaults('<div className="app-modal-actions"><button className="btn btn-primary">Save</button></div>').map((f) => f.what)).toEqual(['a dialog foot that is not wn-dialog-foot'])
    // An icon key keeps its own size, and a popover's confirm row is not a dialog's foot.
    expect(footFaults('<div className="wn-dialog-foot"><button className="btn btn-icon btn-sm" aria-label="Copy" /><button className="btn btn-primary">Done</button></div>')).toEqual([])
    expect(footFaults('<div className="agent-confirm-actions"><button className="btn btn-sm btn-ghost">Cancel</button></div>')).toEqual([])
  })

  it('no dialog foot in web/src holds a small key of words, and each is the family foot', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f) && relative(ROOT, f).startsWith('web/src/'))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const hits: string[] = []
    const used = new Set<string>()
    let foots = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (!/wn-dialog-foot|app-modal-actions/.test(src)) continue
      foots += elements(src).filter((el) => has(className(el.attrs), 'wn-dialog-foot')).length
      const name = relative(ROOT, f)
      for (const h of footFaults(src)) {
        if (name in SMALL_KEY_STAYS && h.what === 'a small key in a dialog foot') used.add(name)
        else hits.push(`${name}:${h.line}: ${h.what}`)
      }
    }
    expect(foots, 'the scan sees the foots it guards').toBeGreaterThan(20)
    expect(hits, "a dialog's foot is wn-dialog-foot and its keys of words are .btn, never .btn-sm (standard.md, Overlays)").toEqual([])
    expect(Object.keys(SMALL_KEY_STAYS).filter((k) => !used.has(k)), 'an entry that no longer matches goes').toEqual([])
  })
})
