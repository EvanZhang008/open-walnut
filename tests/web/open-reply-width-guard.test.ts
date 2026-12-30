/**
 * The reply field that stands open in a row of keys (web/src/styles/open-reply.css) takes the row's free width on every page and at
 * every width. It carries the class of the Reply key it stands in for, and its row end the class of every row of keys, and rules give
 * those their own width (a key's `flex: none`, a row end's `0 1 auto`). Where such a rule weighs as much as the field's own, the sheet
 * loaded last wins, which differs by page: in the Card view at 390 px the field was a strip 54 px wide and its send key stood outside
 * the card (2026-12-30). So every rule that keeps a key or a row end from growing weighs less than the field's rules, whatever the order.
 * A rule for a place that never holds the open field says why in its selector (`.is-key`, `.is-room`, a decision's own row, the label
 * of a press). Pure CSS reading; no page.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const STYLES = path.resolve(__dirname, '../../web/src/styles')
type Weight = [number, number, number]

/** The top-level parts of a selector list, or of the arguments of :is(), :not(), :has(). */
function split(list: string): string[] {
  const out: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < list.length; i++) {
    const c = list[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === ',' && depth === 0) { out.push(list.slice(from, i).trim()); from = i + 1 }
  }
  out.push(list.slice(from).trim())
  return out.filter(Boolean)
}
const more = (a: Weight, b: Weight): boolean => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]
const add = (a: Weight, b: Weight): Weight => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
/** The weight of one selector, as the browser counts it: ids, then classes, attributes and pseudo-classes, then elements. */
export function weightOf(sel: string): Weight {
  let w: Weight = [0, 0, 0], i = 0
  const ident = () => { const m = /^-?[\w-]+/.exec(sel.slice(i)); i += m ? m[0].length : 0; return m?.[0] ?? '' }
  const args = (): string => { let depth = 0; const at = i; for (; i < sel.length; i++) { if (sel[i] === '(') depth++; else if (sel[i] === ')' && --depth === 0) { i++; break } } return sel.slice(at + 1, i - 1) }
  while (i < sel.length) {
    const c = sel[i]!
    if (c === '#') { i++; ident(); w = add(w, [1, 0, 0]) }
    else if (c === '.') { i++; ident(); w = add(w, [0, 1, 0]) }
    else if (c === '[') { i = sel.indexOf(']', i) + 1; w = add(w, [0, 1, 0]) }
    else if (sel.startsWith('::', i)) { i += 2; ident(); w = add(w, [0, 0, 1]) }
    else if (c === ':') {
      i++
      const name = ident()
      const inner = sel[i] === '(' ? args() : null
      if (name === 'where') continue
      if (inner !== null && ['is', 'not', 'has'].includes(name)) w = add(w, split(inner).map(weightOf).reduce((a, b) => (more(b, a) ? b : a), [0, 0, 0] as Weight))
      else w = add(w, [0, 1, 0])
    } else if (/[a-z]/i.test(c)) { ident(); w = add(w, [0, 0, 1]) }
    else i++
  }
  return w
}

/** Every rule of the sheets: its file, one selector of its list, and what it says. Comments out, rules inside @media and @container too. */
function rules(): Array<{ file: string; sel: string; body: string }> {
  const out: Array<{ file: string; sel: string; body: string }> = []
  for (const file of fs.readdirSync(STYLES).filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(STYLES, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) for (const sel of split(m[1]!.trim())) out.push({ file, sel, body: m[2]! })
  }
  return out
}
/** The last compound of a selector, what it styles, with what :has() and :not() ask of it left out (that is no class of its own). */
function subjectOf(sel: string): string {
  let depth = 0, at = 0
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && /[\s>+~]/.test(c!)) at = i + 1
  }
  let s = sel.slice(at)
  while (/:(has|not)\([^()]*(\([^()]*\))*[^()]*\)/.test(s)) s = s.replace(/:(has|not)\([^()]*(\([^()]*\))*[^()]*\)/g, '')
  return s
}
const has = (subject: string, cls: readonly string[]) => cls.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(subject))
/** It keeps what it styles from growing. */
const holds = (body: string): boolean => { const m = /(?:^|;|\s)flex\s*:\s*([^;!]+)/.exec(body); return !!m && (/^\s*none/.test(m[1]!) || /^\s*0(\s|$)/.test(m[1]!)) }

const FIELD = ['reply-open', 'org-thread-box-reply-key'] as const
const ROW = ['org-thread-box-end', 'org-request-foot-end', 'chat-thread-card-seat-keys', 'org-thread-box-card-key'] as const
/** Places that never hold the open field: its quiet key, the room of a key, a decision's own row (its Reply opens under the box), a press's label, a row end that holds none. */
const NEVER = /\.is-key|\.is-room|\.is-decision\s*>|:has\(>\s*\.thread-ack-stay-label|:not\(:has\(>\s*\.reply-open/

describe('the open reply field takes its row\'s free width, whatever order the sheets load in', () => {
  const all = rules(), own = all.filter((r) => r.file === 'open-reply.css' && /flex\s*:\s*1\s+1/.test(r.body))
  const field = own.find((r) => /^\.reply-open(?![\w-])/.test(subjectOf(r.sel)) && !r.sel.includes('.reply-open.is-key'))
  const row = own.find((r) => r.sel.includes(':has(> .reply-open:not(.is-key))'))

  it('counts weights as a browser does', () => {
    expect(weightOf('.a')).toEqual([0, 1, 0])
    expect(weightOf('.a:not(.b)')).toEqual([0, 2, 0])
    expect(weightOf(':is(.a.a, .b):has(> .c:not(.d))')).toEqual([0, 4, 0])
    expect(weightOf('.t[data-x="y"] :is(.a, #b)')).toEqual([1, 2, 0])
    expect(weightOf('div:where(.a) > p::before')).toEqual([0, 0, 3])
  })
  it('has its own rules', () => {
    expect(field?.sel).toBeTruthy()
    expect(row?.sel).toBeTruthy()
  })
  it('outweighs every rule that keeps a key or a row end from growing', () => {
    const wrong = all.flatMap(({ file, sel, body }) => {
      const subject = subjectOf(sel)
      if (file === 'open-reply.css' || !holds(body) || NEVER.test(sel)) return []
      const mine = has(subject, FIELD) ? field! : has(subject, ROW) ? row! : null
      return mine && !more(weightOf(mine.sel), weightOf(sel)) ? [`${file}: ${sel} (${weightOf(sel).join(',')}) is not lighter than ${mine.sel} (${weightOf(mine.sel).join(',')})`] : []
    })
    expect(wrong).toEqual([])
  })
})
