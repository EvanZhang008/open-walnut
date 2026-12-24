/**
 * Guard: every prompt that lists numbered pairs of cards for the fast model builds its rows in one
 * place (thread-audit-rules.ts pairRows), which keeps a card that comes back in several pairs on its
 * side (2026-12-02: the open-time card check moved its new card from B to A at the first card of a
 * task below, and the model read that pair as the same matter: thread-judge-sides.test.ts). Fails
 * when a file writes pair rows of its own, or a new shared read reaches the model
 * without saying which prompt builder it uses.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const SRC = path.join(ROOT, 'src')
/** Each read of the shared reads (thread-audit-call.ts auditRead) and the builder of its input: pair reads take judgeInput. */
const READS: Record<string, string> = {
  matter: 'judgeInput',
  propose: 'meaningInput', whole: 'wholeInput', words: 'wholeInput', confirm: 'confirmInput', ask: 'askInput',
  // Compact's words for one thread's unread replies (thread-compact-run.ts): one card, no pair.
  compact: 'compactInput',
  // A thread's description (thread-describe.ts) and whether its matter was finished (thread-unfinished.ts): one thread each, no pair.
  describe: 'describeInput', unfinished: 'unfinishedInput',
}
const PAIR_BUILDERS = new Set(['judgeInput'])

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
}
const files = walk(SRC).map((f) => ({ rel: path.relative(ROOT, f), text: fs.readFileSync(f, 'utf8') }))

/**
 * The reads whose input was built a few lines above (`const input = <builder>(...)`, then `{ system, input, ... }`),
 * each with that builder; one built in another function, or by no named builder, is not seen, and so fails below.
 */
function builtAbove(text: string): Array<{ read: string; builder: string }> {
  return [...text.matchAll(/\bauditRead\('(\w+)',\s*\{(?:[^}]*?,)?\s*input,/g)].flatMap((m) => {
    const above = text.slice(text.lastIndexOf('\n}\n', m.index) + 1, m.index)
    const builder = [...above.matchAll(/\bconst input = ([^\n]*)/g)].at(-1)?.[1]
    const name = builder && /^(\w+)\(/.exec(builder)?.[1]
    return name ? [{ read: m[1]!, builder: name }] : []
  })
}

describe('pair prompts keep each card on its side', () => {
  it('only pairRows writes the "<n>. A: ... B: ..." rows', () => {
    const own = files.filter((f) => f.rel !== 'src/core/org/thread-audit-rules.ts' && /\.\s*A: \$\{[\s\S]{0,200}?\bB: \$\{/.test(f.text)).map((f) => f.rel)
    expect(own, 'build the rows with pairRows (src/core/org/thread-audit-rules.ts)').toEqual([])
  })
  it('the two pair builders use pairRows', () => {
    const rules = files.find((f) => f.rel === 'src/core/org/thread-audit-rules.ts')!.text
    const merge = files.find((f) => f.rel === 'src/core/org/organize/merge.action.ts')!.text
    const body = (text: string, name: string) => { const i = text.indexOf(`export function ${name}(`); return i < 0 ? '' : text.slice(i, text.indexOf('\n}\n', i)) }
    expect(body(rules, 'judgeInput')).toContain('pairRows(')
    expect(body(merge, 'mergeInput')).toContain('pairRows(')
  })
  it('every shared read is listed with its builder, and a pair read takes a pair builder', () => {
    const calls = files.flatMap((f) => [
      ...[...f.text.matchAll(/auditRead\('(\w+)',\s*\{[^}]*?input:\s*(\w+)\(/g)].map((m) => ({ read: m[1]!, builder: m[2]! })),
      ...builtAbove(f.text),
    ].map((c) => ({ file: f.rel, ...c })))
    const all = files.flatMap((f) => [...f.text.matchAll(/\bauditRead\('(\w+)'/g)].map((m) => `${f.rel} ${m[1]}`))
    // Every call site was read (an input the pattern above cannot see is a new shape: name it here).
    expect(calls.map((c) => `${c.file} ${c.read}`).sort()).toEqual(all.sort())
    for (const c of calls) {
      expect(READS[c.read], `${c.file}: a new shared read '${c.read}': list it in READS with its prompt builder`).toBeDefined()
      expect(c.builder, `${c.file}: read '${c.read}'`).toBe(READS[c.read])
      if (PAIR_BUILDERS.has(READS[c.read]!)) expect(PAIR_BUILDERS.has(c.builder)).toBe(true)
    }
    expect(new Set(calls.map((c) => c.read))).toEqual(new Set(Object.keys(READS)))
  })
})
