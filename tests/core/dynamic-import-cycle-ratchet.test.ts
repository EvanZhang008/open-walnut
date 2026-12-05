/**
 * A module some code imports dynamically is in no static import cycle.
 *
 * Code that imports a module on demand and calls it at once (`import('./x.js').then((m) => m.f())`)
 * expects the whole module. The test module runner hands a module of an import cycle that is still
 * loading to any other import of it half-loaded (patches/vite-node@3.2.4.patch, isCircularImport,
 * which keeps two imports entering one cycle from waiting on each other forever): its functions are
 * there, its constants are not yet. 2026-12-05, tests/web: a dictation saved while
 * src/core/stt/learn-from-sends.ts loaded called noteDictation, which read WINDOW_MS before it
 * existed ("Cannot access 'WINDOW_MS' before initialization"); learn-from-sends.ts and
 * user-terms.ts imported each other. Every file passed, and the run exited 1 on the unhandled error.
 *
 * The graph is the value imports of src/ (`import type` carries no code at run time). KNOWN lists
 * the modules that were in such a cycle when this guard came: it only shrinks, and an entry that
 * left its cycle must go.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const ROOT = join(__dirname, '..', '..')
const SRC = join(ROOT, 'src')

/** Dynamically imported modules in a static cycle on 2026-12-05 (shrink only). */
const KNOWN = new Set([
  'src/core/hosts/host-exec-grant.ts',
  'src/core/hosts/host-exec.ts',
  'src/core/net/net-adopt.ts',
  'src/core/org/thread-ended.ts',
  'src/core/org/thread-layers.ts',
  'src/core/org/threads-model.ts',
  'src/core/send-queue.ts',
  'src/core/sessions/status-thread-question.ts',
  'src/core/sessions/status-threads.ts',
  'src/providers/acp-session.ts',
  'src/providers/host-handover.ts',
  'src/providers/host-judged-send.ts',
  'src/web/background-compaction.ts',
  'src/web/routes/chat-history.ts',
  'src/web/routes/file-content-bridge.ts',
  'src/web/server.ts',
  'src/web/terminal/dtach-provision.ts',
  'src/web/terminal/spawn.ts',
])

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(path)
  }
  return out
}

function target(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const ts = resolve(dirname(from), spec).replace(/\.js$/, '.ts')
  if (existsSync(ts)) return ts
  const index = ts.replace(/\.ts$/, '/index.ts')
  return existsSync(index) ? index : null
}

/** Whether an import clause brings a value (not `type X` alone, nor `{ type A, type B }`). */
function bringsValue(clause: string): boolean {
  const c = clause.trim()
  if (/^type\s/.test(c)) return false
  const braces = c.match(/^\{([^}]*)\}$/)
  if (!braces) return true
  return braces[1]!.split(',').map((n) => n.trim()).filter(Boolean).some((n) => !n.startsWith('type '))
}

/** The value-import graph of src/ and every module imported dynamically somewhere in src/. */
function importGraph(files: string[]) {
  const graph = new Map<string, Set<string>>()
  const dynamic = new Set<string>()
  for (const file of files) {
    const src = readFileSync(file, 'utf8')
    const out = new Set<string>()
    for (const m of src.matchAll(/^\s*import\s+([^'"]*?)\s*from\s*['"]([^'"]+)['"]/gm)) {
      const t = bringsValue(m[1]!) ? target(file, m[2]!) : null
      if (t) out.add(t)
    }
    for (const m of src.matchAll(/^\s*export\s+(?!type\b)[^'"]*?\bfrom\s*['"]([^'"]+)['"]/gm)) {
      const t = target(file, m[1]!)
      if (t) out.add(t)
    }
    graph.set(file, out)
    for (const m of src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const t = target(file, m[1]!)
      if (t) dynamic.add(t)
    }
  }
  return { graph, dynamic }
}

/** The modules that sit in a cycle of `graph` (a strongly connected part of more than one). */
function inCycles(graph: Map<string, Set<string>>): Set<string> {
  let next = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const cyclic = new Set<string>()
  const visit = (v: string) => {
    index.set(v, next); low.set(v, next); next++
    stack.push(v); onStack.add(v)
    for (const w of graph.get(v) ?? []) {
      if (!graph.has(w)) continue
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
    }
    if (low.get(v) !== index.get(v)) return
    const part: string[] = []
    for (;;) { const w = stack.pop()!; onStack.delete(w); part.push(w); if (w === v) break }
    if (part.length > 1) for (const w of part) cyclic.add(w)
  }
  for (const v of graph.keys()) if (!index.has(v)) visit(v)
  return cyclic
}

describe('a module imported on demand is never read half-loaded', () => {
  it('the check finds a cycle, a type-only import makes none, and a leaf is in none', () => {
    const g = new Map([['a', new Set(['b'])], ['b', new Set(['a', 'c'])], ['c', new Set<string>()]])
    expect([...inCycles(g)].sort()).toEqual(['a', 'b'])
    expect(bringsValue('{ type Config }')).toBe(false)
    expect(bringsValue('type { Config }')).toBe(false)
    expect(bringsValue('{ STOP, type X }')).toBe(true)
    expect(bringsValue('{ STOP }')).toBe(true)
  })

  it('no module imported dynamically is in a static import cycle, past the known ones', () => {
    const { graph, dynamic } = importGraph(sources(SRC))
    const cyclic = inCycles(graph)
    const found = [...dynamic].filter((f) => cyclic.has(f)).map((f) => relative(ROOT, f)).sort()
    expect(found).toContain('src/core/org/threads-model.ts')
    expect(found.filter((f) => !KNOWN.has(f)), 'imported on demand and in an import cycle: break the cycle').toEqual([])
    expect([...KNOWN].filter((f) => !found.includes(f)), 'no longer in a cycle: take it off KNOWN').toEqual([])
  })

  it('learn-from-sends.ts and user-terms.ts import no cycle back', () => {
    const { graph } = importGraph(sources(SRC))
    const cyclic = inCycles(graph)
    expect(cyclic.has(join(SRC, 'core/stt/learn-from-sends.ts'))).toBe(false)
    expect(cyclic.has(join(SRC, 'core/stt/user-terms.ts'))).toBe(false)
  })
})
