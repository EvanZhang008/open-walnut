/**
 * The class guard for raw quote scanners in tests.
 *
 * A test that pulls string literals out of source text with a regular expression like
 * `/'([^']+)'/g` skips no comment, so an ordinary apostrophe in a comment pairs with the next
 * quote and the test reads prose as data. It broke tests three times: 2026-09-01 (an entry's
 * comment "one op's parameters" in the daemon's hashed file list), 2026-11-25 (a comment holding
 * ")" ended a list early) and 2026-11-29 (342 made-up paths from "a service set's processes").
 * Such a test reads its literals with tests/helpers/source-literals.ts (quotedStrings,
 * sourceLiterals), or imports the value when the module exports it. This guard fails, naming
 * file:line, on any regular expression in tests/ that scans single-quoted strings: one that opens
 * with a quote and a capture, excludes the quote (`[^'`), and matches globally (`matchAll`, or the
 * `.match(.../g)` form). A pattern anchored by code before the quote (`kind: '([^']+)'`) and one
 * that only blanks strings out (`'(?:...)'`) are other kinds and pass. A scanner of a narrow class
 * (`'([a-z_]+)'`) is not flagged: it cannot pair across prose, though it still reads a word quoted
 * in a comment.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { sourceLiterals } from '../helpers/source-literals'

const ROOT = path.resolve(import.meta.dirname, '../..')
const TESTS = path.join(ROOT, 'tests')
const HELPER = 'tests/helpers/source-literals.ts'
const SOURCE = /\.(?:[cm]?[jt]s|tsx|jsx)$/

/** A regular expression that scans single-quoted strings: `/'([^']+)'/g`, `/'(src\/[^']+\.ts)'/g`, ... */
function scansQuotes(body: string, flags: string): boolean {
  return /^\\?'\((?!\?)/.test(body) && /\[\^\\?'/.test(body) && flags.includes('g')
}

/** The raw quote scanners of one file's text: `line: /pattern/flags`. */
function rawScanners(text: string): string[] {
  if (!text.includes("'(")) return []
  return sourceLiterals(text)
    .filter((l) => l.quote === '/' && scansQuotes(l.body, l.flags ?? ''))
    .map((l) => `${text.slice(0, l.start).split('\n').length}: /${l.body}/${l.flags}`)
}

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) files(p, out)
    else if (SOURCE.test(e.name)) out.push(p)
  }
  return out
}

describe('tests read source literals with the shared walker, never a raw quote scanner', () => {
  it('no file under tests/ scans single-quoted strings with a regular expression', () => {
    const found: string[] = []
    for (const file of files(TESTS)) {
      const rel = path.relative(ROOT, file)
      if (rel === HELPER) continue
      for (const hit of rawScanners(fs.readFileSync(file, 'utf8'))) found.push(`${rel}:${hit}`)
    }
    expect(found, 'read the literals with quotedStrings or sourceLiterals (tests/helpers/source-literals.ts), or import the value').toEqual([])
  })

  it('catches every form of the scanner, and only code', () => {
    const planted = [
      "const a = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1])",
      "const b = text.match(/'([^']+)'/g)!.map((k) => k.slice(1, -1))",
      "const c = [...ts.matchAll(/'(src\\/[^']+\\.ts)'/g)].map((m) => m[1])",
      "for (const m of body.matchAll(/'([^'\\n]*)'|\"([^\"\\n]*)\"/g)) out.push(m[1])",
      "const e = [...s.matchAll(/\\'([^\\']+)\\'/g)].map((m) => m[1])",
    ].join('\n')
    expect(rawScanners(planted).map((h) => h.split(':')[0])).toEqual(['1', '2', '3', '4', '5'])
    const other = [
      "// a comment naming /'([^']+)'/g is no scanner",
      "const s = \"matchAll(/'([^']+)'/g)\"",
      "const blank = code.replace(/'(?:[^'\\\\]|\\\\.)*'/g, \"''\")",
      "const kinds = [...src.matchAll(/kind: '([^']+)'/g)]",
      "const one = /'([^']+)'/.exec(script)",
    ].join('\n')
    expect(rawScanners(other)).toEqual([])
  })
})
