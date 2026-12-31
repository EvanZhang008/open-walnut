/**
 * A name or a title is never kept on one line with no way to give: a rule that sets
 * `white-space: nowrap` on it, forbids it to shrink (`flex-shrink: 0`, `flex: none`) and neither
 * cuts nor scrolls it leaves a long name one place to go, past its row.
 *
 * In Settings > Remote Hosts the name and the alias of a machine were written that way: at 390 px
 * a name of 46 letters ran 227 px past its row, with its alias, address and tag outside the group,
 * and at 900 px they were drawn over the row's key. The standard (standard.md, text fit): the words
 * that tell one item from another wrap onto as many lines as they need.
 *
 * What this reads (every stylesheet of web/src, comments removed): each style rule whose subject,
 * the last part of a selector, carries a class ending in `name` or `title`. What it cannot see: a
 * name kept on one line by two rules of different selectors, one for the wrap and one for the
 * shrink, and a name whose class says neither word.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const NAME_CLASS = /\.[\w-]*(?:name|title)(?![\w-])/

/** The last part of a selector, what the rule styles, with `:not(...)` taken out: it names what the subject is not. */
function subject(selector: string): string {
  let s = selector
  for (let at = s.indexOf(':not('); at >= 0; at = s.indexOf(':not(')) {
    let depth = 0
    let end = at + 4
    for (; end < s.length; end++) {
      if (s[end] === '(') depth++
      else if (s[end] === ')' && --depth === 0) break
    }
    s = s.slice(0, at) + s.slice(end + 1)
  }
  let depth = 0
  let from = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')') depth--
    else if (depth === 0 && /[\s>+~]/.test(s[i]!)) from = i + 1
  }
  return s.slice(from)
}

/** Rules of one sheet that hold a name on one line with no shrink, no cut and no scroll: `line: selector`. */
export function rigidNames(file: string, css: string): { held: string[]; oneLine: number } {
  const rules = new Map<string, { line: number; selectors: string[]; props: Map<string, string> }>()
  for (const d of scanCss(file, css)) {
    const key = `${d.atRules.join('|')}\n${d.selectors.join(', ')}`
    const rule = rules.get(key) ?? { line: d.line, selectors: d.selectors, props: new Map<string, string>() }
    rule.props.set(d.prop, d.value)
    rules.set(key, rule)
  }
  const held: string[] = []
  let oneLine = 0
  for (const r of rules.values()) {
    const names = r.selectors.filter((s) => NAME_CLASS.test(subject(s)))
    if (!names.length || r.props.get('white-space') !== 'nowrap') continue
    oneLine++
    const flex = r.props.get('flex') ?? ''
    const rigid = r.props.get('flex-shrink') === '0' || flex === 'none' || /^0 0(\s|$)/.test(flex)
    const gives = r.props.has('text-overflow') || /^(hidden|clip|auto|scroll)/.test(r.props.get('overflow') ?? r.props.get('overflow-x') ?? '')
    if (rigid && !gives) for (const s of names) held.push(`${r.line}: ${s}`)
  }
  return { held, oneLine }
}

describe('a name stays in its row', () => {
  it('the scan catches a name held on one line and passes one that can give', () => {
    expect(rigidNames('a.css', '.x-host-name, .x-host-alias { flex-shrink: 0; white-space: nowrap; }').held).toEqual(['1: .x-host-name'])
    expect(rigidNames('a.css', '.row > .x-title { flex: none; white-space: nowrap; }').held).toEqual(['1: .row > .x-title'])
    // A cut, a scroll, a name that may shrink, and a rule about what is not the title are left alone.
    expect(rigidNames('a.css', '.x-name { flex-shrink: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }').held).toEqual([])
    expect(rigidNames('a.css', '.x-name { flex: 0 0 auto; white-space: nowrap; overflow-x: auto; }').held).toEqual([])
    expect(rigidNames('a.css', '.x-name { white-space: nowrap; }')).toEqual({ held: [], oneLine: 1 })
    expect(rigidNames('a.css', '.card > :not(.x-icon, .x-title) { flex: none; white-space: nowrap; }').held).toEqual([])
    expect(rigidNames('a.css', '.x-title .x-count { flex: none; white-space: nowrap; }').held).toEqual([])
  })

  it('no stylesheet of web/src holds a name or a title on one line with no way to give', () => {
    const files = walk(join(ROOT, 'web', 'src'), ['.css'])
    expect(files.length, 'the scan sees the stylesheets it guards').toBeGreaterThan(200)
    let seen = 0
    const hits: string[] = []
    for (const f of files) {
      const rel = relative(ROOT, f)
      const { held, oneLine } = rigidNames(rel, readFileSync(f, 'utf8'))
      seen += oneLine
      for (const h of held) hits.push(`${rel}:${h}`)
    }
    expect(seen, 'the scan sees one-line names').toBeGreaterThan(10)
    expect(hits).toEqual([])
  })
})
