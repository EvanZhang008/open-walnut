/**
 * What a module of the web app reaches through its imports, for the ratchets that hold what may run
 * under a part of the page (tests/web/route-location-readers-ratchet.test.ts: the chat history's
 * router readers; tests/web/home-away-kept-scrollers.test.ts: hidden Home's hit tests). Paths are
 * relative to web/src, with `/`.
 */
import fs from 'node:fs'
import path from 'node:path'

export const WEB = path.resolve(__dirname, '../../web/src')

// `import type` is left out: it is erased when the page is built, so the file it names is never loaded by it.
export const IMPORT = /(?:(?:import|export)\s(?!type\s)[^'"]*?from\s+|import\(\s*)['"]([^'"]+)['"]/g

/** The file under web/src that `spec`, imported by `from`, names; null for a package. */
export function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)) : null
  if (base === null) return null
  for (const c of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (fs.existsSync(path.join(WEB, c))) return c
  return null
}

/** Every file under web/src a file reaches by its imports (static and lazy), at any depth, itself
 *  included; the walk goes no further into the files `stop` names. */
export function reached(start: string, stop: ReadonlySet<string> = new Set()): string[] {
  const seen = new Set<string>()
  const todo = [start]
  while (todo.length) {
    const rel = todo.pop()!
    if (seen.has(rel)) continue
    seen.add(rel)
    if (stop.has(rel)) continue
    for (const m of fs.readFileSync(path.join(WEB, rel), 'utf-8').matchAll(IMPORT)) {
      const next = resolveImport(rel, m[1]!)
      if (next && !seen.has(next)) todo.push(next)
    }
  }
  return [...seen]
}
