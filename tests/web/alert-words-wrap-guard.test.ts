/**
 * An alert's words stay inside its line, however long a word is.
 *
 * An alert line (`role="alert"`) mostly shows words the page did not write: a server's reason, a
 * tool's error, a path, an address. Drawn alone in a 320 px box with a made-up word of 178
 * letters, 100 of the 133 alert lines of the web app let it run past the box (the browser's
 * default wrapping breaks only between words); 25 already broke it with a rule of their own. One
 * rule in the global sheet now says it for all of them: `[role="alert"] { overflow-wrap: anywhere }`.
 *
 * What this reads: that rule in globals.css; every stylesheet of web/src for a rule that takes it
 * back, either on `[role="alert"]` itself or on the class of an alert line (the classes are read
 * from the elements that carry the role in the .tsx files). What it cannot see: an error shown in
 * an element with no `role="alert"`, a class built at run time, and a line its own rule keeps on
 * one row (`white-space: nowrap`), which cuts or is another defect.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { blankComments } from '../helpers/source-literals'

const ROOT = join(__dirname, '..', '..')
const ALERT = /\[role=["']?alert["']?\]/

/** The class names of the elements that carry `role="alert"` with a class written as plain text. */
export function alertClasses(source: string): string[] {
  const out = new Set<string>()
  for (const tag of blankComments(source).matchAll(/<[a-z][a-z0-9]*\b[^<>]*\brole="alert"[^<>]*>/g)) {
    const cls = /className="([\w -]+)"/.exec(tag[0])
    if (cls) for (const c of cls[1].split(' ')) if (c) out.add(c)
  }
  return [...out]
}

/** Does this sheet say, at its top level, that an alert breaks words anywhere? */
export function saysAlertsBreak(decls: readonly Decl[]): boolean {
  return decls.some((d) => d.prop === 'overflow-wrap' && d.value === 'anywhere' && d.atRules.length === 0 && d.selectors.some((s) => s.replace(/'/g, '"') === '[role="alert"]'))
}

/** The rules that take the breaking back from an alert: `file:line: selector`. */
export function takesItBack(decls: readonly Decl[], classes: ReadonlySet<string>): string[] {
  const hits: string[] = []
  for (const d of decls) {
    const undoes = (d.prop === 'overflow-wrap' && d.value === 'normal') || (d.prop === 'word-break' && d.value === 'keep-all')
    if (!undoes) continue
    for (const s of d.selectors) {
      const last = s.split(/[\s>+~]+/).pop() ?? ''
      const named = [...last.matchAll(/\.([\w-]+)/g)].some((m) => classes.has(m[1]))
      if (ALERT.test(s) || named) hits.push(`${d.file}:${d.line}: ${s}`)
    }
  }
  return hits
}

describe('an alert breaks a long word instead of letting it leave the line', () => {
  it('reads made-up elements and sheets', () => {
    const page = `
      {/* <p className="in-a-comment" role="alert"> is not an element */}
      <p className="made-up-error is-wide" role="alert">{why}</p>
      <div role="alert" className={'built-' + kind}>{why}</div>
      <span className="made-up-note">{note}</span>`
    expect(alertClasses(page)).toEqual(['made-up-error', 'is-wide'])
    const sheet = scanCss('a.css', `
      [role='alert'] { overflow-wrap: anywhere; }
      .made-up-error { overflow-wrap: normal; }
      .made-up-card .made-up-note { overflow-wrap: normal; }
      .made-up-box [role="alert"] { word-break: keep-all; }`)
    expect(saysAlertsBreak(sheet)).toBe(true)
    expect(saysAlertsBreak(scanCss('b.css', '@media (max-width: 500px) { [role="alert"] { overflow-wrap: anywhere; } }'))).toBe(false)
    expect(takesItBack(sheet, new Set(['made-up-error']))).toEqual(['a.css:3: .made-up-error', 'a.css:5: .made-up-box [role="alert"]'])
  })

  it('the global sheet says it, and no sheet takes it back from an alert line', () => {
    const sheets = walk(join(ROOT, 'web', 'src'), ['.css'])
    const pages = walk(join(ROOT, 'web', 'src'), ['.tsx'])
    expect(sheets.length).toBeGreaterThan(200)
    const classes = new Set(pages.flatMap((f) => alertClasses(readFileSync(f, 'utf8'))))
    expect(classes.size).toBeGreaterThan(80)
    const decls = sheets.flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
    expect(saysAlertsBreak(decls.filter((d) => d.file === 'web/src/styles/globals.css')), 'web/src/styles/globals.css must hold, outside any at-rule: [role="alert"] { overflow-wrap: anywhere; }').toBe(true)
    expect(takesItBack(decls, classes), 'these rules stop an alert line from breaking a long word: leave overflow-wrap to the global rule, or cut the line on one row with an ellipsis').toEqual([])
  })
})
