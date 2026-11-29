/**
 * Finds the calls of a send function in TypeScript source by parsing each call, for the
 * dictation-ids guard (tests/web/dictation-ids-send-guard.test.ts): comments are blanked (strings
 * kept), a call is the name followed by `(` however it is reached (`x.name(`,
 * `(await import('...')).name(`, a destructured name), and its arguments are split at the top
 * level. A function's own declaration is no call. Strings, templates and patterns are read by the
 * shared walker (tests/helpers/source-literals.ts).
 */

import { blankComments, literalEnd } from './source-literals'

export interface SendCall {
  file: string
  line: number
  /** The call's whole text, `name(` to its closing paren. */
  text: string
  /** Its arguments, split at the top level. */
  args: string[]
  /** The function the call is written in (nearest declaration before it), when one is named. */
  inside?: string
}

/** The index of the bracket that closes the one at `open`, literals skipped. */
function closing(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const lit = literalEnd(src, i)
    if (lit > 0) { i = lit - 1; continue }
    const c = src[i]!
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (--depth === 0) return i }
  }
  return src.length
}

/** Split `s` at its top-level commas (inside no bracket and no literal). */
export function topLevel(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < s.length; i++) {
    const lit = literalEnd(s, i)
    if (lit > 0) { i = lit - 1; continue }
    const c = s[i]!
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) { out.push(s.slice(start, i).trim()); start = i + 1 }
  }
  const last = s.slice(start).trim()
  if (last) out.push(last)
  return out
}

const DECL = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*[(<]/g

const blanked = new Map<string, string>()

export function sendCalls(file: string, source: string, name: string): SendCall[] {
  // Read only where the name is written at all.
  if (!source.includes(name.replace(/\\/g, ''))) return []
  let src = blanked.get(source)
  if (src === undefined) { src = blankComments(source); blanked.set(source, src) }
  const decls = [...src.matchAll(DECL)].map((m) => ({ at: m.index!, name: m[1]! }))
  const out: SendCall[] = []
  for (const m of src.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
    // Its own declaration (`function name(`, `async name(` as a method) is no call.
    if (/(?:function\s*\*?|async)\s*$/.test(src.slice(Math.max(0, m.index! - 20), m.index!))) continue
    const open = m.index! + m[0].length - 1
    const end = closing(src, open)
    const inside = decls.filter((d) => d.at < m.index!).at(-1)?.name
    out.push({
      file, line: src.slice(0, m.index!).split('\n').length, text: src.slice(m.index!, end + 1),
      args: topLevel(src.slice(open + 1, end)), ...(inside ? { inside } : {}),
    })
  }
  return out
}

/** The value of a top-level property `key` of an object literal `obj` (shorthand: the key itself); undefined when absent. */
export function propOf(obj: string, key: string): string | undefined {
  const t = obj.trim()
  if (!t.startsWith('{')) return undefined
  for (const entry of topLevel(t.slice(1, t.lastIndexOf('}')))) {
    if (entry === key) return key
    const m = entry.match(new RegExp(`^${key}\\s*:\\s*([\\s\\S]+)$`))
    if (m) return m[1]!.trim()
  }
  return undefined
}

/** Does the object literal spread another value in (which may hold any property)? */
export function spreads(obj: string): boolean {
  const t = obj.trim()
  return t.startsWith('{') && topLevel(t.slice(1, t.lastIndexOf('}'))).some((e) => e.startsWith('...'))
}
