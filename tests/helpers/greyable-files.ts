/**
 * The files that draw a thread card or box greyed in place, read from the source with comments left
 * out (source-literals.ts). Shared by the guards of what stays live on a greyed card:
 * tests/web/stay-live-words-guard.test.ts (its words) and tests/web/stay-live-nav-guard.test.ts (its
 * keys that only go somewhere).
 */
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from './source-literals'

export const codeOf = (f: string): string => blankComments(fs.readFileSync(f, 'utf8'))

/** Each JSX opening tag of `name` (any name when `name` is a pattern), whole to its closing `>` at depth 0. */
export function openingTags(code: string, name: string): Array<{ at: number; text: string }> {
  const out: Array<{ at: number; text: string }> = []
  const re = new RegExp(`<(?:${name})\\b`, 'g')
  for (let m = re.exec(code); m; m = re.exec(code)) {
    let depth = 0
    let i = m.index + 1
    for (; i < code.length; i++) {
      const c = code[i]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0 && code[i - 1] !== '=') break
    }
    out.push({ at: m.index, text: code.slice(m.index, i + 1) })
  }
  return out
}

/** The local .tsx/.ts files `file` imports (`@/` and relative), resolved. */
export function importsOf(file: string): string[] {
  const out: string[] = []
  for (const m of codeOf(file).matchAll(/\bfrom\s+'((?:@\/|\.\.?\/)[^']+)'/g)) {
    const spec = m[1]!
    const base = spec.startsWith('@/') ? path.join('web/src', spec.slice(2)) : path.join(path.dirname(file), spec)
    for (const ext of ['.tsx', '.ts', '/index.tsx', '/index.ts']) {
      const p = `${base}${ext}`.split(path.sep).join('/')
      if (fs.existsSync(p)) { out.push(p); break }
    }
  }
  return out
}

/**
 * Every file that draws a greyable card or box: the org folder's components, and each chat file that
 * greys a card in place (it draws a StayLabel or marks a greyed box) with the chat files it imports.
 */
export function greyableFiles(): string[] {
  const org = fs.readdirSync('web/src/components/org').filter((f) => f.endsWith('.tsx')).map((f) => `web/src/components/org/${f}`)
  const sessions = fs.readdirSync('web/src/components/sessions').filter((f) => f.endsWith('.tsx')).map((f) => `web/src/components/sessions/${f}`)
  const greys = sessions.filter((f) => /<StayLabel\b|'data-ack-stay-box'/.test(codeOf(f)))
  const own = greys.flatMap((f) => importsOf(f).filter((p) => p.startsWith('web/src/components/sessions/') && p.endsWith('.tsx')))
  return [...new Set([...org, ...greys, ...own])].sort()
}
