/**
 * A job told whether the server is ephemeral must be started where an ephemeral server comes.
 *
 * 2026-12-17: Compact by itself (core/org/thread-compact-auto.ts) runs on an ephemeral server only
 * when WALNUT_THREAD_COMPACT_AUTO=1 asks, and its start was given `ephemeral: IS_EPHEMERAL`. But
 * the start sat inside the server's `if (!IS_EPHEMERAL) {` block, so on an ephemeral server it was
 * never called at all: the opt-in was dead, and a 50 minute walk on an ephemeral server saw no run.
 *
 * The class: inside a block that runs only when IS_EPHEMERAL is false, any reading of IS_EPHEMERAL
 * other than the block's own test is always false there, so what it decides for an ephemeral server
 * never happens. This scans every source file for such blocks and fails on any such reading.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(import.meta.dirname, '../../src')

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return sourceFiles(p)
    return /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : []
  })
}

/** The text with comments and string contents blanked (same length, line breaks kept), so braces and names are read as code only. */
export function codeOnly(src: string): string {
  let out = ''
  let i = 0
  // Template literals nest through `${`: the stack holds the brace depth each `${` opened at.
  const tpl: number[] = []
  let depth = 0
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  while (i < src.length) {
    const c = src[i]!, n = src[i + 1]
    if (c === '/' && n === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; out += blank(src.slice(i, end)); i = end; continue }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; out += blank(src.slice(i, end)); i = end; continue }
    if (c === '\'' || c === '"') {
      let j = i + 1
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      out += c + blank(src.slice(i + 1, j)) + (src[j] ?? ''); i = j + 1; continue
    }
    if (c === '`' || (c === '}' && tpl.length && tpl[tpl.length - 1] === depth)) {
      if (c === '}') tpl.pop()
      let j = i + 1
      while (j < src.length && src[j] !== '`' && !(src[j] === '$' && src[j + 1] === '{')) j += src[j] === '\\' ? 2 : 1
      out += c + blank(src.slice(i + 1, j))
      if (src[j] === '$') { tpl.push(depth); out += '${'; i = j + 2 } else { out += src[j] ?? ''; i = j + 1 }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    out += c; i++
  }
  return out
}

/** The index just past the bracket closing the one at `open` in code (comments and strings blanked), or -1. */
function closing(code: string, open: number, o: string, c: string): number {
  let d = 0
  for (let j = open; j < code.length; j++) {
    if (code[j] === o) d++
    else if (code[j] === c && --d === 0) return j + 1
  }
  return -1
}

/** A condition's top-level `&&` terms; null when it has a top-level `||` (an ephemeral server may pass it). */
function andTerms(cond: string): string[] | null {
  const terms: string[] = []
  let d = 0, from = 0
  for (let j = 0; j < cond.length; j++) {
    const ch = cond[j]!
    if (ch === '(' || ch === '[' || ch === '{') d++
    else if (ch === ')' || ch === ']' || ch === '}') d--
    else if (d === 0 && cond.startsWith('||', j)) return null
    else if (d === 0 && cond.startsWith('&&', j)) { terms.push(cond.slice(from, j).trim()); from = j + 2; j++ }
  }
  terms.push(cond.slice(from).trim())
  return terms
}

/**
 * Each reading of IS_EPHEMERAL inside the braced body of an `if` whose condition requires
 * `!IS_EPHEMERAL` (one of its top-level `&&` terms is exactly that): always false there. Line numbers
 * are 1-based.
 */
export function deadEphemeralReads(src: string): number[] {
  const code = codeOnly(src)
  const hits: number[] = []
  const ifs = /\bif\s*\(/g
  for (let m = ifs.exec(code); m; m = ifs.exec(code)) {
    const open = m.index + m[0].length - 1
    const shut = closing(code, open, '(', ')')
    if (shut < 0) continue
    const terms = andTerms(code.slice(open + 1, shut - 1))
    if (!terms?.some((t) => /^!\s*IS_EPHEMERAL$/.test(t))) continue
    // Only a braced body: `if (!IS_EPHEMERAL) return x` guards nothing after it.
    const brace = /^\s*\{/.exec(code.slice(shut))
    if (!brace) continue
    const start = shut + brace[0].length - 1
    const end = closing(code, start, '{', '}')
    if (end < 0) continue
    const body = code.slice(start + 1, end - 1)
    for (const r of body.matchAll(/\bIS_EPHEMERAL\b/g)) hits.push(code.slice(0, start + 1 + r.index!).split('\n').length)
  }
  return hits
}

describe('a job told whether the server is ephemeral is started where an ephemeral server comes', () => {
  it('finds a dead reading in a made-up block, and none outside it', () => {
    const made = [
      'if (!IS_EPHEMERAL) {',
      '  const s = "{ not a brace"',
      '  startA({ ephemeral: IS_EPHEMERAL }) // IS_EPHEMERAL in a comment',
      '  if (x) { y(`${z}`) }',
      '}',
      'startB({ ephemeral: IS_EPHEMERAL })',
      'if (!IS_EPHEMERAL || asked) { startC({ ephemeral: IS_EPHEMERAL }) }',
      'if (on && !IS_EPHEMERAL && (a || b)) {',
      '  startD({ ephemeral: IS_EPHEMERAL })',
      '}',
      'if (!IS_EPHEMERAL) return []',
      'for (const x of xs) { startE({ ephemeral: IS_EPHEMERAL }) }',
      'if ((!IS_EPHEMERAL || asked) && on) { startF({ ephemeral: IS_EPHEMERAL }) }',
    ].join('\n')
    expect(deadEphemeralReads(made)).toEqual([3, 9])
  })

  it('no source file reads IS_EPHEMERAL inside a block only a non-ephemeral server enters', () => {
    const found = sourceFiles(SRC).flatMap((f) => deadEphemeralReads(fs.readFileSync(f, 'utf8')).map((line) => `${path.relative(SRC, f)}:${line}`))
    expect(found, 'move the start out of the `if (!IS_EPHEMERAL)` block (an ephemeral server never runs it), and let the job decide with its `ephemeral`').toEqual([])
  })
})
