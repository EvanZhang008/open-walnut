/**
 * The lines of a source file a source guard looks for, each with its enclosing top-level declaration
 * (`<rel>#<function>`, a route `<rel>#<verb> <path>`) and that declaration's body. Comment lines are
 * never sites. Read by tests/core/org/ask-id-words-guard.test.ts (writers of a card's decision id)
 * and tests/core/org/ask-id-readers-guard.test.ts (its readers). Pure.
 */
import { readdirSync } from 'node:fs'
import path from 'node:path'

const DECL = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+(\w+)|^(?:export\s+)?(?:const|let)\s+(\w+)|^\w+\.(get|post|put|patch|delete)\(\s*'([^']+)'/

export interface Site { key: string; line: number; text: string; body: string }

/** The sites in one file's source whose code line `hit` accepts. Pure. */
export function sitesIn(rel: string, source: string, hit: (code: string, line: string) => boolean): Site[] {
  const lines = source.split('\n')
  const out: Array<Site & { from: number }> = []
  let decl = '<top>'
  let start = 0
  const starts: Array<{ name: string; at: number }> = []
  lines.forEach((l, i) => {
    const d = DECL.exec(l)
    if (d) { decl = d[1] ?? d[2] ?? `${d[3]} ${d[4]}`; start = i; starts.push({ name: decl, at: i }) }
    const code = l.trim()
    if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) return
    if (!hit(code, l)) return
    out.push({ key: `${rel}#${decl}`, line: i + 1, text: code.slice(0, 140), body: '', from: start })
  })
  // Each site's body: its declaration's lines, to the next top-level declaration.
  return out.map(({ from, ...s }) => {
    const next = starts.find((x) => x.at > from)?.at ?? lines.length
    return { ...s, body: lines.slice(from, next).join('\n') }
  })
}

/** Every .ts and .tsx file under `dir` but declaration files. */
export function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : []
  })
}
