/**
 * A card that holds an open decision never closes without saying why (2026-12-26, after a card of 2026-12-24: Walnut closed
 * the question of a task with no reason, so it was gone and nobody told him). Every place in the code that writes a close is
 * found here by what it writes: it gives a reason (`why`: thread-node-close.ts closeWhyOf, ask-decision.ts ASK_OVER), or it
 * is listed with why no open decision is lost there without one.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOTS = ['src/core', 'src/web', 'src/ops']
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
})
/** The object that opens at `from` in `s`, to its closing brace. */
function objectAt(s: string, from: number): string {
  let depth = 0
  for (let i = from; i < s.length; i++) { if (s[i] === '{') depth++; else if (s[i] === '}' && --depth === 0) return s.slice(from, i + 1) }
  return s.slice(from)
}
/** Each close of a thread a text writes: an object with how it closed, given to `closed` or typed as one. */
function closesIn(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return [...code.matchAll(/\bclosed(?::\s*ThreadClosed)?\s*[:=]\s*(?=\{)/g)].map((m) => objectAt(code, m.index! + m[0].length)).filter((o) => /\bhow\b\s*(?::\s*(?!string|Thread)|[,}])/.test(o))
}
const saysWhy = (o: string): boolean => /[{,]\s*why\b/.test(o)

/** file: how many closes there give no reason, and why no open decision goes with one unsaid. */
const NO_REASON: Record<string, [number, string]> = {
  'src/core/org/thread-ack.ts': [1, 'placed after his own Acknowledge of the card: no decision waits on one he acknowledged'],
  'src/core/org/thread-acked-since.ts': [1, 'his own Acknowledge, read again as the close it was'],
  'src/core/org/thread-settle.ts': [1, 'never a card in needs or with choices (settleVerdict); the row says which rule by `settled`'],
  'src/core/org/thread-ended.ts': [1, 'never a card that holds an ask, a letter or a choice, or anything he has to decide (holdsHim, holdsForHim)'],
  'src/core/org/thread-merged-record.ts': [2, 'the question went into the card it was merged with, which `mergedInto` names'],
  'src/core/human-inbox/sign-in-card.ts': [2, 'Walnut\'s own sign-in card: his own press, or its last words say the sign-in is over'],
  'src/core/org/thread-layers.ts': [1, 'a parent made to group cards, closed as it is made: it never asked anything'],
  'src/core/org/threads-model.ts': [3, 'his reaction\'s own card; a move (`movedTo` names where it went); and updateThread\'s own close, his or one its checks refuse while a decision waits'],
}

describe('a close says why', () => {
  it('every place that closes a card gives a reason, or is listed with why nothing he was asked goes unsaid', () => {
    const found = Object.fromEntries(ROOTS.flatMap(files).map((f) => [f, closesIn(fs.readFileSync(f, 'utf8')).filter((o) => !saysWhy(o)).length] as const).filter(([, n]) => n))
    expect(found, 'a close with no `why`: give one (closeWhyOf, ASK_OVER), or say here why no open decision is lost without it').toEqual(Object.fromEntries(Object.entries(NO_REASON).map(([f, [n]]) => [f, n])))
  })

  it('finds a new one, however it is written, and not a type or a read', () => {
    for (const bad of ["return { ...t, closed: { how: 'dropped', at, by: 'agent' } }", "next.closed = { how: 'acked' as const, at, by }", "const closed: ThreadClosed = {\n  how,\n  at, by,\n}"]) expect(closesIn(bad).filter((o) => !saysWhy(o)), bad).toHaveLength(1)
    expect(closesIn("closed: { how: 'dropped', at, by, why: ASK_OVER.replaced }").filter((o) => !saysWhy(o))).toEqual([])
    for (const fine of ['closed?: { how: string; at: string }', 'const { closed, ...rest } = t', "// closed: { how: 'dropped' }", 'closed: { count: 3 }']) expect(closesIn(fine), fine).toEqual([])
  })
})
