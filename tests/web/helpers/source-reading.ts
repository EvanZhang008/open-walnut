/**
 * Reading TypeScript source roughly, for the ratchets that judge what a callback does
 * (tests/web/resize-observer-writes-ratchet.test.ts, tests/web/background-pass-waits-ratchet.test.ts):
 * the files of a tree, a bracketed span, a same-file function's source by its name, a call's
 * arguments, and a callback with the same-file functions it calls.
 */
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** A file's code without its comments (roughly: a `//` after a quote or a colon is kept). */
export function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** Every TypeScript file under `dir` (no declaration files). */
export function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p)
  }
  return out
}

/** The text from `start` to the bracket that closes the one at `open` (skipping strings and comments roughly). */
export function balanced(src: string, open: number): string {
  const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' }
  const stack: string[] = []
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); if (i < 0) break; i++; continue }
    if (pairs[c]) stack.push(pairs[c])
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return src.slice(open, i + 1) }
  }
  return src.slice(open)
}

/** The nearest match of `re` before `before` (a hook's own `apply`, not another hook's), else the first. */
export function nearest(re: RegExp, src: string, before: number): RegExpExecArray | null {
  const g = new RegExp(re.source, 'g')
  let best: RegExpExecArray | null = null
  let first: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = g.exec(src))) {
    first ??= m
    if (m.index < before) best = m
  }
  return best ?? first
}

/** The source of the function a callback names, defined in the same file (the one nearest before `before`). */
export function definition(src: string, name: string, before = src.length): string | null {
  const decl = nearest(new RegExp(`function\\s+${name}\\s*\\(`), src, before)
  const bound = nearest(new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:async\\s+)?`), src, before)
  // Of the two kinds of definition, the one nearest before the observer; else the earlier one.
  const rank = (m: RegExpExecArray | null) => (m ? (m.index < before ? m.index : -1 - (src.length - m.index)) : -Infinity)
  if (decl && rank(decl) > rank(bound)) {
    const params = balanced(src, decl.index + decl[0].length - 1)
    const open = src.indexOf('{', decl.index + decl[0].length - 1 + params.length)
    return open < 0 ? null : src.slice(decl.index, open) + balanced(src, open)
  }
  const m = bound
  if (!m) return null
  let at = m.index + m[0].length
  if (src[at] === '(') {
    // An arrow's parameters, then its body; or a call (`frameLater(apply)`, `useCallback(...)`).
    const params = balanced(src, at)
    const arrow = /^\s*(?::[^=]*?)?=>\s*/.exec(src.slice(at + params.length))
    if (!arrow) return src.slice(m.index, at) + params
    at += params.length + arrow[0].length
  } else {
    const ident = /^[A-Za-z_$][\w$.]*\s*/.exec(src.slice(at))
    if (!ident) return null
    at += ident[0].length
    const arrow = /^=>\s*/.exec(src.slice(at))
    if (arrow) at += arrow[0].length
    else if (src[at] === '(') return src.slice(m.index, at) + balanced(src, at)
    else return null
  }
  if (src[at] === '{' || src[at] === '(') return src.slice(m.index, at) + balanced(src, at)
  const stop = src.indexOf('\n', at)
  return src.slice(m.index, stop < 0 ? undefined : stop)
}

/** The arguments of a call, split at its top-level commas (`args` without its parentheses). */
export function topLevelArgs(args: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < args.length; i++) {
    const c = args[i]
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < args.length && args[i] !== c; i++) if (args[i] === '\\') i++
      continue
    }
    if (c === '/' && args[i + 1] === '/') { while (i < args.length && args[i] !== '\n') i++; continue }
    if (c === '/' && args[i + 1] === '*') { i = args.indexOf('*/', i + 2); if (i < 0) break; i++; continue }
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === ',' && depth === 0) { out.push(args.slice(from, i)); from = i + 1 }
  }
  const last = args.slice(from)
  if (last.trim()) out.push(last)
  return out
}

/**
 * `body` with the same-file functions it calls by name, `depth` calls deep; `own` takes from each
 * body what counts before its calls are read (by default all of it).
 */
export function withSameFileCalls(src: string, body: string, before: number, depth = 2, own: (body: string) => string = (b) => b): string {
  const mine = own(body)
  if (depth === 0) return mine
  let out = mine
  const seen = new Set<string>()
  // A call by name, spread too (`...readVitals()`), never a method (`a.b()`).
  for (const m of mine.matchAll(/(?:(?<=\.\.\.)|(?<![\w$.]))([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1]!
    if (seen.has(name) || /^(if|for|while|switch|return|function|catch|typeof|new)$/.test(name)) continue
    seen.add(name)
    const def = definition(src, name, before)
    if (def && !mine.includes(def)) out += '\n' + withSameFileCalls(src, def, before, depth - 1, own)
  }
  return out
}
