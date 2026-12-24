import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// A menu row drawn by the button family has no fill of its own, so the keyboard's row is lit only by
// the shared rule in buttons.css (2026-11-24: the button family removed the Ask choice's own fill and
// its focused row showed nothing). Every family key that is a menu row must be the quiet full-width
// key that rule covers, and the rule must stay.
const ROOT = join(__dirname, '..', '..', 'web', 'src')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return path.endsWith('.tsx') ? [path] : []
  })
}

// An opening JSX tag: attributes, with arrow functions and one level of braces inside.
const TAG = /<(?:button|a|div|li)\b(?:[^<>]|=>|\{[^{}]*\})*?>/gs

/**
 * A family key with role=menuitem that is NOT a row of its menu: an inline link key (btn-link
 * btn-link-inline) or the family's icon key (btn-icon) standing beside a row, reached by the menu's
 * arrow keys. A row's fill under it reads as a second row, so it keeps its own look and is found by
 * its focus ring, which its sheet must draw. `class: where its ring is, and why it is no row`.
 */
const LINK_STOPS: Record<string, { sheet: string; why: string }> = {
  'org-organize-prompt-key': { sheet: 'styles/thread-organize.css', why: 'View prompt at the end of an Organize row opens a dialog: the family\'s icon key beside the row\'s action, not a row' },
  'org-organize-undo-key': { sheet: 'styles/thread-organize.css', why: 'Undo at the end of Organize\'s Clear all row, beside the row\'s action: it takes that act back' },
}

describe('menu rows drawn by the button family', () => {
  it('are quiet full-width keys, so the shared focus fill reaches them', () => {
    const bad: string[] = []
    const links = new Set<string>()
    let seen = 0
    for (const file of files(ROOT)) {
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(TAG)) {
        const tag = m[0]
        if (!/role=["'{`]*menuitem/.test(tag)) continue
        const cls = /className=(?:"([^"]*)"|\{`([^`]*)`\}|'([^']*)')/.exec(tag)
        const names = (cls?.[1] ?? cls?.[2] ?? cls?.[3] ?? '').split(/\s+/)
        if (!names.includes('btn')) continue
        // A link key that is a stop of a menu and no row of it: registered below with its reason and its ring.
        const stop = names.find((n) => n in LINK_STOPS)
        if (stop && ((names.includes('btn-link') && names.includes('btn-link-inline')) || names.includes('btn-icon'))) { links.add(stop); continue }
        seen += 1
        if (!names.includes('btn-block') || !names.includes('btn-ghost')) {
          bad.push(`${file.slice(ROOT.length + 1)}:${src.slice(0, m.index).split('\n').length}`)
        }
      }
    }
    expect(seen, 'the scan still finds the Ask choice rows').toBeGreaterThan(0)
    expect(bad).toEqual([])
    expect([...links].sort(), 'a registered link stop no longer in the source').toEqual(Object.keys(LINK_STOPS).sort())
  })

  it('a link key that is a stop of a menu shows the focus ring where the keyboard is', () => {
    for (const [name, stop] of Object.entries(LINK_STOPS)) {
      const css = readFileSync(join(ROOT, stop.sheet), 'utf8')
      const ring = new RegExp(`\\.${name}:focus-visible[^{]*\\{[^}]*outline:\\s*2px solid var\\(--accent\\)`)
      expect(css, `${name}: ${stop.why}`).toMatch(ring)
    }
  })

  it('keep the shared keyboard fill in buttons.css', () => {
    const css = readFileSync(join(ROOT, 'styles', 'buttons.css'), 'utf8')
    expect(css).toMatch(/\.btn-block\.btn-ghost:is\(\[role='menuitem'\][^{]*:is\(:focus, :hover\)[^{]*\{\s*background: var\(--bg-hover\);/)
  })
})
