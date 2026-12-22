/**
 * Wrapped rows of chips sit a finger apart on a phone, wherever the chips are drawn.
 *
 * On a phone each Chip's finger target is 44px tall over its drawn 24px (choice-controls.css), so
 * rows of chips must sit 20px apart or a chip's target covers the row above. 2026-11-25: the workers
 * line under a lead's chat stacked its 13 chips with no gap; at 390px the first chip's target
 * covered the "13 subtasks are working…" toggle, and a tap meant to fold the list opened that worker.
 *
 * The phone rule gives the gap to a ChipGroup and to any row a chip sits in directly. This scan
 * finds, by the syntax tree, every element in web/src that holds a Chip and fails when
 *  - a chip sits in a wrapper of its own whose row neither rule reaches (a new shape), or
 *  - a stylesheet sets a row gap on one of those rows with a selector as strong as the phone rule's,
 *    which would win over it on a phone.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { scanCss } from './css-scan'

const WEB = path.resolve(__dirname, '../../web/src')
const walk = (dir: string, ext: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? walk(p, ext) : e.name.endsWith(ext) ? [p] : []
})

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement
const openingOf = (n: ts.Node): Opening | undefined =>
  ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : undefined
const enclosing = (n: ts.Node): ts.Node | undefined => {
  let p = n.parent
  while (p && !ts.isSourceFile(p) && !openingOf(p)) p = p.parent
  return p && openingOf(p) ? p : undefined
}
/** Whether a .map call draws this element (it sits in a .map callback below its enclosing element). */
const mappedBetween = (n: ts.Node): boolean => {
  for (let p = n.parent; p && !ts.isSourceFile(p) && !openingOf(p); p = p.parent) {
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && p.expression.name.text === 'map') return true
  }
  return false
}
const classTokens = (o: Opening): string[] => {
  const a = o.attributes.properties.find((x) => ts.isJsxAttribute(x) && x.name.getText() === 'className')
  const init = a && ts.isJsxAttribute(a) ? a.initializer : undefined
  return init ? [...init.getText().matchAll(/[a-z][a-z0-9]*(?:-[a-z0-9]+)+|[a-z]{3,}/g)].map((m) => m[0]) : []
}

/** A chip in a wrapper of its own, in a row neither phone rule reaches, with why that is fine. */
const WRAPPED_OK: Record<string, string> = {
  'session-server-chip': 'the servers strip is one line that hides what does not fit (SessionServerList.tsx), it never wraps',
  'ext-chip-page': 'the browser extension popout, outside the app shell the phone rule is for',
}

interface Found { rows: Set<string>; chips: Set<string>; wrappedNew: string[] }
function scan(): Found {
  const rows = new Set<string>()
  /** The class names a Chip is given where it is drawn (`<Chip className="sps-host-tab">`). */
  const chips = new Set<string>()
  const wrappedNew: string[] = []
  for (const file of walk(WEB, '.tsx')) {
    const src = fs.readFileSync(file, 'utf-8')
    if (!src.includes('<Chip')) continue
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (n: ts.Node) => {
      const o = openingOf(n)
      if (o && o.tagName.getText() === 'Chip') {
        classTokens(o).filter((t) => t.includes('-') && !/^(is|wn)-/.test(t)).forEach((t) => chips.add(t))
        const parent = enclosing(n)
        const po = parent && openingOf(parent)
        if (po) {
          const tag = po.tagName.getText()
          // A wrapper of its own (a span holding the chip and its ×, drawn once per item by a .map):
          // its row must be a ChipGroup or hold a chip directly.
          const wrapper = /^[a-z]/.test(tag) && !!parent && mappedBetween(parent)
          // The row the chip sits in directly: a ChipGroup, or a plain element (`:has(> .wn-chip)`).
          if (!wrapper && (tag === 'ChipGroup' || /^[a-z]/.test(tag))) classTokens(po).forEach((t) => rows.add(t))
          if (wrapper && parent) {
            const row = enclosing(parent)
            const ro = row && openingOf(row)
            const reached = ro && (ro.tagName.getText() === 'ChipGroup'
              || (row && ts.isJsxElement(row) && row.children.some((c) => openingOf(c)?.tagName.getText() === 'Chip')))
            const own = classTokens(po)
            // A row that holds its chips through a wrapper (a worker and its unlink icon) is a row of
            // chips all the same: a strong gap rule on it would undo the phone rule there too.
            if (reached && ro) classTokens(ro).forEach((t) => rows.add(t))
            if (!reached && !own.some((t) => WRAPPED_OK[t])) {
              wrappedNew.push(`${path.relative(WEB, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} <${tag} class="${own.join(' ')}">`)
            }
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { rows, chips, wrappedNew }
}

/** Rules that set a row gap on a row of chips with two or more classes in their selector, outside a min-width query. */
function strongGapRules(rows: Set<string>): string[] {
  const out: string[] = []
  for (const file of walk(WEB, '.css')) {
    const css = fs.readFileSync(file, 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '')
    // Each rule with the at-rules it sits in, by brace depth.
    const rules: Array<{ selector: string; body: string; inMinWidth: boolean }> = []
    const open: string[] = []
    let start = 0
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '{') {
        const prelude = css.slice(start, i).trim()
        const end = css.indexOf('}', i)
        const inner = css.indexOf('{', i + 1)
        if (prelude.startsWith('@') || (inner !== -1 && inner < end)) { open.push(prelude); start = i + 1; continue }
        rules.push({ selector: prelude, body: css.slice(i + 1, end), inMinWidth: open.some((a) => /^@media[^{]*min-width/.test(a)) })
        i = end
        start = end + 1
      } else if (css[i] === '}') { open.pop(); start = i + 1 }
    }
    for (const { selector, body, inMinWidth } of rules) {
      if (!/(^|;)\s*(row-gap|gap)\s*:/.test(body)) continue
      if (inMinWidth) continue
      for (const sel of selector.split(',').map((s) => s.trim())) {
        const last = sel.split(/\s+|>|\+|~/).filter(Boolean).pop() ?? ''
        const hit = [...rows].find((t) => new RegExp(`\\.${t}(?![\\w-])`).test(last))
        if (!hit || hit === 'wn-chips') continue
        if ((sel.match(/\.[\w-]+|:(?!:)[\w-]+/g) ?? []).length < 2) continue
        if (file.endsWith('choice-controls.css')) continue // the phone rule itself
        const gap = body.match(/(?:^|;)\s*(row-gap|gap)\s*:\s*([^;]+)/)!
        const rowGap = parseFloat(gap[2])
        if (!(rowGap >= 20)) out.push(`${path.relative(WEB, file)}: ${sel} { ${gap[1]}: ${gap[2].trim()} }`)
      }
    }
  }
  return out
}

describe('wrapped rows of chips sit a finger apart on a phone', () => {
  const found = scan()
  const allCss = () => walk(WEB, '.css').flatMap((file) => scanCss(path.relative(WEB, file), fs.readFileSync(file, 'utf-8')))
  type Decls = ReturnType<typeof allCss>
  const onPhone = (d: Decls[number]) => d.atRules.some((a) => /max-width:\s*768px/.test(a))
  const lastCompound = (sel: string) => sel.split(/\s+|>|\+|~/).filter(Boolean).pop() ?? ''
  /** The names of `names` that a rule of `list` ends on. */
  const endOn = (names: Set<string>, list: Decls) => new Set(list
    .flatMap((d) => d.selectors.map((sel) => [...names].find((t) => new RegExp(`\\.${t}(?![\\w-])`).test(lastCompound(sel)))))
    .filter((t): t is string => !!t))

  it('the phone rule reaches a ChipGroup and any row a chip sits in directly', () => {
    const css = fs.readFileSync(path.join(WEB, 'styles/choice-controls.css'), 'utf-8')
    expect(css).toMatch(/:is\(\.app-shell-navigation, \.is-phone-layer\) \.wn-chips,\s*:is\(\.app-shell-navigation, \.is-phone-layer\) :has\(> \.wn-chip\) \{\s*row-gap: 20px;/)
    // The scan sees the rows: the workers line is one of them.
    expect(found.rows.has('session-working-row')).toBe(true)
  })

  it('every chip in a wrapper of its own sits in a row the phone rule reaches', () => {
    expect(found.wrappedNew, 'put the row in a <ChipGroup> (web/src/components/controls/Chip.tsx), or say in WRAPPED_OK why it never wraps').toEqual([])
  })

  // 2026-12-22: the mail account dialog's service chips sit in a scroller of their own. It clipped
  // the 10 px a chip's target reaches past its box: the first row took a 34 px tap, and the last
  // row's target made the list scroll by 10 px.
  it('a row of chips that clips keeps the room of a chip target inside it on a phone', () => {
    const all = allCss()
    const clips = endOn(found.rows, all.filter((d) => /^overflow(-y)?$/.test(d.prop) && /auto|scroll|hidden|clip/.test(d.value)))
    const roomy = endOn(found.rows, all.filter((d) => onPhone(d) && /^padding(-block)?$/.test(d.prop) && parseFloat(d.value) >= 10))
    expect(clips.has('mail-setup-options'), 'the scan sees the mail account dialog\'s chips').toBe(true)
    // What may clip as it is, with why. The list only shrinks.
    const CLIPS_AS_IS: Record<string, string> = {
      'todo-filter-footer': 'one line that scrolls sideways: its chips are 44 px tall there themselves (phone-pages.css)',
      'ext-chips': 'the extension panel\'s composer row: no phone scope reaches it, so its chips draw no target',
      'side-thread-chips': 'the side question\'s threads: not measured on a phone yet',
      'side-thread-archived': 'the side question\'s archived shelf: not measured on a phone yet',
    }
    const missing = [...clips].filter((t) => !roomy.has(t))
    expect(missing.filter((t) => !(t in CLIPS_AS_IS)), 'give the row padding-block: 10px under the phone query').toEqual([])
    expect(Object.keys(CLIPS_AS_IS).filter((t) => !missing.includes(t)), 'it has its room now: drop it from the list').toEqual([])
  })

  // 2026-12-22: the folder picker's host tabs set `min-width: 0` on their chips with two classes in
  // the selector, so the phone rule's 44 px lost to it: "All" was 31 px wide in a phone layer.
  it('a rule that narrows a chip gives it its 44 px back on a phone', () => {
    const all = allCss()
    const names = new Set([...found.chips, 'wn-chip'])
    // Classes, attributes and states in the selector. Two or more: the rule ties with the phone
    // rule (choice-controls.css, two classes) or wins over it.
    const strength = (sel: string) => (sel.match(/\.[a-zA-Z_][\w-]*|\[[^\]]+\]|(?<!:):(?!is\(|where\(|not\(|has\()[a-z-]+/g) ?? []).length
    // A chip's own name, or the whole selector of a rule that ends on the family's `.wn-chip`.
    const keyOf = (sel: string) => {
      const name = [...names].find((t) => new RegExp(`\\.${t}(?![\\w-])`).test(lastCompound(sel)))
      return name === 'wn-chip' ? sel.replace(/\s+/g, ' ').trim() : name
    }
    /** Each chip the rules of `list` end on, with the strongest such rule's strength. */
    const keys = (list: Decls) => {
      const out = new Map<string, number>()
      for (const d of list) for (const sel of d.selectors) {
        const key = keyOf(sel)
        if (key) out.set(key, Math.max(out.get(key) ?? 0, strength(sel)))
      }
      return out
    }
    // Narrow: any min-width that is not 44 px or more (0, a small length, `auto`, a variable).
    const narrow = new Map([...keys(all.filter((d) => d.prop === 'min-width' && !(parseFloat(d.value) >= 44) && !onPhone(d)))].filter(([, s]) => s >= 2))
    const wide = keys(all.filter((d) => d.prop === 'min-width' && parseFloat(d.value) >= 44 && onPhone(d)))
    /** The phone rule that gives the chip its width back, at least as strong as the one that narrowed it. */
    const givenBack = (t: string, s: number) => [...wide].some(([w, ws]) => ws >= s && (w === t || w.endsWith(` ${t}`)))
    expect(narrow.has('sps-host-tab'), 'the scan sees the folder picker\'s host tabs').toBe(true)
    // What may stay narrow, with why. The list only shrinks.
    const NARROW_AS_IS: Record<string, string> = {
      '.ext-chip-page > .wn-chip': 'the browser extension popout, outside the phone scopes',
      '.session-worker-item > .wn-chip': 'a worker under a lead\'s chat shrinks to cut its name: not measured on a phone yet',
      'session-server-chip-open': 'the servers strip is one line whose chips shrink to fit: not measured on a phone yet',
      '.org-threads-origin .wn-chip': 'a thread\'s origin chip shrinks to cut its title: not measured on a phone yet',
    }
    const missing = [...narrow].filter(([t, s]) => !givenBack(t, s)).map(([t]) => t)
    expect(missing.filter((t) => !(t in NARROW_AS_IS)), 'give the chip min-width: 44px under the phone query, in a rule as strong as the one that narrows it').toEqual([])
    expect(Object.keys(NARROW_AS_IS).filter((t) => !missing.includes(t)), 'it is 44 px wide now: drop it from the list').toEqual([])
  })

  it('no stylesheet sets a row gap on a row of chips that would win over the phone rule', () => {
    expect(strongGapRules(found.rows), 'leave the row gap to ChipGroup and the phone rule (choice-controls.css)').toEqual([])
  })
})
