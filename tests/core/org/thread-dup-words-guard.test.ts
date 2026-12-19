/**
 * Guard: every way a pair is nominated, every outcome and every reason Walnut leaves a pair as two
 * cards has words in ONE table (src/core/org/thread-dup-words.ts), and the Organize key's refusal
 * reads that table (2026-11-29: he could not see which two cards were judged one matter, what was
 * done, or why not). Enumerated from the source: a new nomination source, outcome or reason fails
 * here until the table has its words, and a member with no maker in the source fails too, unless
 * it is listed in OLDER_ROWS (written only by a removed maker, kept so its rows still read).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DUP_HOWS, DUP_REASONS, DUP_SOURCES, DUP_WORDS } from '../../../src/core/org/thread-dup-words.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** The files that nominate pairs, settle what came of them, and tell why. */
const FILES = ['src/core/org/thread-audit-rules.ts', 'src/core/org/thread-audit-meaning.ts', 'src/core/org/thread-audit-merge.ts', 'src/core/org/thread-dup-record.ts', 'src/core/org/thread-one-matter-check.ts', 'src/core/org/organize/merge.action.ts']
/**
 * Members only a removed maker wrote: org/thread-audit.json may still hold them, so they stay readable.
 * The removed thread check wrote most; his_question was the merge's refusal of a card that was his
 * own question's thread (isQuestionThread, removed 2026-12-19 with each question's own thread).
 */
const OLDER_ROWS = new Set(['merged', 'told', 'judged_different', 'judged_unsure', 'not_told', 'second_keep', 'second_unread', 'across_tasks', 'refused', 'his_words', 'his_question'])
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
      // A reason the Organize key names by itself: `reasonWords('x')`.
      ...all(/\breasonWords\('([a-z_]+)'/g, src),
      // A default reason: `h?.code ?? 'x'`.
      ...all(/\?\? '([a-z_]+)'/g, src).filter((x) => x.includes('_')),
    ])
    for (const h of hows) expect(DUP_HOWS, `outcome ${h}`).toContain(h)
    for (const r of reasons) expect(DUP_REASONS, `reason ${r}`).toContain(r)
    expect([...hows].sort()).toEqual(DUP_HOWS.filter((h) => !OLDER_ROWS.has(h)).sort())
    expect([...reasons].sort()).toEqual(DUP_REASONS.filter((r) => !OLDER_ROWS.has(r)).sort())
  })

  it('each has words a person reads', () => {
    for (const r of DUP_REASONS) expect(DUP_WORDS.reasons[r].length, r).toBeGreaterThan(10)
  })

  it('the Organize key\'s refusal reads the table', () => {
    expect(read('src/core/org/organize/merge.action.ts')).toMatch(/import \{[^}]*\breasonWords\b[^}]*\} from '\.\.\/thread-dup-words\.js'/)
    expect(code('src/core/org/thread-dup-words.ts')).toMatch(/const base = DUP_WORDS\.reasons\[code\]/)
  })
})
