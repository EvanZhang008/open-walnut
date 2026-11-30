/**
 * Guard: every way a pair is nominated, every outcome and every reason Walnut leaves a pair as two
 * cards has words in ONE table (src/core/org/thread-dup-words.ts), and the record's API and the
 * notes to the node read that table (2026-11-29: he could not see which two cards were judged one
 * matter, what was done, or why not). Enumerated from the source: a new nomination source, outcome
 * or reason fails here until the table has its words, and a word with no member in the source fails
 * too.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DUP_HOWS, DUP_REASONS, DUP_SOURCES, DUP_VERDICTS, DUP_WORDS } from '../../../src/core/org/thread-dup-words.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** The files that nominate pairs, settle what came of them, and tell why. */
const FILES = ['src/core/org/thread-audit-rules.ts', 'src/core/org/thread-audit-meaning.ts', 'src/core/org/thread-audit-merge.ts', 'src/core/org/thread-dup-record.ts', 'src/core/org/thread-audit.ts', 'src/core/org/thread-one-matter-check.ts']
const code = (f: string) => read(f).split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
const all = (re: RegExp, src: string) => [...src.matchAll(re)].map((m) => m[1])

function bodyOf(src: string, fn: string): string {
  const at = src.indexOf(`function ${fn}(`)
  expect(at, fn).toBeGreaterThan(-1)
  const next = src.slice(at + 1).search(/\n(?:export |async |function |const |\/\*\*)/)
  return next < 0 ? src.slice(at) : src.slice(at, at + 1 + next)
}

describe('every duplicate pair has words for what nominated it and what came of it', () => {
  it('every nomination source in the source is in the table, and every source of the table is made somewhere', () => {
    // A pair nominated by the rules (`add(mine, other, 'x', ...)`), or by a constant source (`const X: DupSource = 'x'`: checked when the card was made).
    const made = new Set(FILES.flatMap((f) => [...all(/\badd\(mine, other, '([a-z_]+)'/g, code(f)), ...all(/: DupSource = '([a-z_]+)'/g, code(f))]))
    expect([...made].sort()).toEqual([...DUP_SOURCES].sort())
  })

  it('every outcome and reason in the source is in the table, and every one of the table is made somewhere', () => {
    const src = FILES.map(code).join('\n')
    const hows = new Set(all(/\bhow:\s*'([a-z_]+)'/g, src).concat(all(/\bhow: DupHow = [^;]*?'([a-z_]+)'/g, src)))
    const reasons = new Set([
      ...all(/\b(?:code|refused)\s*:\s*'([a-z_]+)'/g, src),
      // A reason picked by a condition: `const code: DupReason = x ? 'a' : 'b'` (its branches, not its condition).
      ...[...src.matchAll(/: DupReason = [^;]*?\? '([a-z_]+)' : '([a-z_]+)';/g)].flatMap((m) => [m[1], m[2]]),
      // The predicate's own refusals.
      ...all(/return '([a-z_]+)';/g, bodyOf(code('src/core/org/thread-audit-merge.ts'), 'cardRefusal')),
      ...all(/return '([a-z_]+)';/g, bodyOf(code('src/core/org/thread-audit-merge.ts'), 'sightRefusal')),
      // A default reason: `h?.code ?? 'x'`.
      ...all(/\?\? '([a-z_]+)'/g, src).filter((x) => x.includes('_')),
    ])
    for (const h of hows) expect(DUP_HOWS, `outcome ${h}`).toContain(h)
    for (const r of reasons) expect(DUP_REASONS, `reason ${r}`).toContain(r)
    expect([...hows].sort()).toEqual([...DUP_HOWS].sort())
    expect([...reasons].sort()).toEqual([...DUP_REASONS].sort())
  })

  it('every verdict the judge gives is in the table', () => {
    const m = code('src/core/org/thread-audit-rules.ts').match(/export type PairVerdict = ([^;]+);/)
    expect(m).not.toBeNull()
    expect(all(/'([a-z_]+)'/g, m![1]).sort()).toEqual([...DUP_VERDICTS].sort())
  })

  it('each has words a person reads', () => {
    expect(DUP_WORDS.judge.length).toBeGreaterThan(5)
    for (const v of DUP_VERDICTS) expect(DUP_WORDS.verdicts[v].length, v).toBeGreaterThan(10)
    for (const s of DUP_SOURCES) expect(DUP_WORDS.sources[s].length, s).toBeGreaterThan(10)
    for (const h of DUP_HOWS) expect(DUP_WORDS.how[h].length, h).toBeGreaterThan(5)
    for (const r of DUP_REASONS) expect(DUP_WORDS.reasons[r].length, r).toBeGreaterThan(10)
    // Each reason as the node reads it too, never in the user's second person.
    for (const r of DUP_REASONS) expect(DUP_WORDS.nodeReasons[r].length, r).toBeGreaterThan(10)
    for (const r of DUP_REASONS) expect(DUP_WORDS.nodeReasons[r], r).not.toMatch(/\byour answer\b/)
  })

  it('the record\'s API and the notes to the node read the table', () => {
    expect(read('src/core/org/thread-dup-record.ts')).toMatch(/import \{[^}]*\bDUP_WORDS\b[^}]*\breasonWords\b[^}]*\} from '\.\/thread-dup-words\.js'/)
    // What he reads in the record: the user's table (no node flag).
    expect(code('src/core/org/thread-dup-record.ts')).toMatch(/why: reasonWords\(o\.code, o\.detail\)/)
    // The repeat a node is told carries why Walnut left it, in the node's table (`your` there is the agent).
    expect(code('src/core/org/thread-audit.ts')).toMatch(/held: reasonWords\(h\.code, h\.detail, true\)/)
    expect(code('src/core/org/thread-dup-words.ts')).toMatch(/\(node \? DUP_WORDS\.nodeReasons : DUP_WORDS\.reasons\)\[code\]/)
    expect(read('src/web/routes/thread-audit-v1.ts')).toContain("import('../../core/org/thread-dup-record.js')")
  })
})
