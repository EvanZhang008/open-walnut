/**
 * A chat card finds a part whose stored words the store cut short by replaying that cut
 * (src/core/org/thread-answer-max.ts isCutShortOf): clipTo at every cap of STORE_CUT_CAPS. So the
 * list must hold every cap the store cuts with. Read from the source: every call of the store's cut
 * (clipTo, or a file's `clip` that is clipTo) under src/core/org, its cap resolved to its number,
 * must be in the list; and no file there writes its own copy of the cut beside clipTo, unless it is
 * listed below with why (2026-12-12 review: a copy's cap would be one the replay never tries).
 * Then the replay itself, on invented garden words.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CUT_MARK, EARLIER_MAX, STORE_CUT_CAPS, THREAD_REPLY_MAX, clipTo, cutFormsOf, isCutShortOf } from '../../../src/core/org/thread-answer-max.js'

const ORG = path.resolve(__dirname, '../../../src/core/org')

function filesOf(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? filesOf(p) : e.name.endsWith('.ts') ? [p] : []
  })
}
const FILES = filesOf(ORG).map((p) => ({ rel: path.relative(ORG, p), src: fs.readFileSync(p, 'utf8') }))

/** Every `const NAME = <number>` of a source: what a cap's name stands for. */
function numbersOf(src: string): Map<string, number> {
  return new Map([...src.matchAll(/\bconst ([A-Z][A-Z0-9_]*) = (\d[\d_]*)\b/g)].map((m) => [m[1], Number(m[2].replace(/_/g, ''))]))
}
/** A name the file does not define itself: the one value it has under src/core/org (several: unresolved). */
const SHARED = new Map<string, number[]>()
for (const { src } of FILES) for (const [k, v] of numbersOf(src)) SHARED.set(k, [...new Set([...(SHARED.get(k) ?? []), v])])

/** The arguments of the call whose `(` is at `open`, split at their top-level commas. */
function argsAt(src: string, open: number): string[] {
  const out: string[] = []
  let depth = 0, start = open + 1, quote = ''
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue }
    if (c === '\'' || c === '"' || c === '`') { quote = c; continue }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) { out.push(src.slice(start, i).trim()); return out } }
    else if (c === ',' && depth === 1) { out.push(src.slice(start, i).trim()); start = i + 1 }
  }
  throw new Error('unclosed call')
}

/** The numbers a cap expression can be: a name or a literal, or either side of a ternary. */
function capsOf(expr: string, own: Map<string, number>): Array<number | string> {
  const sides = expr.includes('?') ? expr.slice(expr.indexOf('?') + 1).split(':') : [expr]
  const shared = (s: string) => { const v = SHARED.get(s); return v?.length === 1 ? v[0] : undefined }
  return sides.map((s) => s.trim()).map((s) => (/^\d[\d_]*$/.test(s) ? Number(s.replace(/_/g, '')) : own.get(s) ?? shared(s) ?? `unresolved cap: ${s}`))
}

/** The store's cut calls: every file that imports clipTo, its `clipTo(` and its `clip(` (a local name for it). */
const CALLS = FILES.filter(({ src }) => /import \{[^}]*\bclipTo\b[^}]*\} from '\.\.?\/(?:\.\.\/)*thread-answer-max\.js'/.test(src)).flatMap(({ rel, src }) =>
  [...src.matchAll(/(?<![\w.])(clip|clipTo)\(/g)]
    .map((m) => ({ rel, own: numbersOf(src), cap: argsAt(src, m.index! + m[0].length - 1).at(-1) ?? '' })))

/** Files under src/core/org that cut with the store's shape themselves, and why that is no store cut the replay misses. */
const OWN_CUTS: Record<string, string> = {
  'organize/stale.action.ts': 'a task\'s title as a name in the Organize preview\'s answer (whoTitle, WHO_TITLE_MAX): said in a confirm and never written on a thread, so no stored words carry this cut',
  'reply-earlier-of.ts': 'the earlier note cut at EARLIER_MAX from the flattened words, by code points: replayed by cutFormsOf on the flattened part',
  'threads-held.ts': 'a title or task name cut for a session hint about held threads: never stored on a card',
  'thread-related.ts': 'a related thread\'s title cut for a hint line: never a box\'s words',
  'recent-work.ts': 'a line of recent work cut for the node\'s prompt: never a box\'s words',
  'team-news.ts': 'a title cut for a team news line (shortTitle): never a box\'s words',
  'thread-view.ts': 'the summary\'s stand-in headline (STAND_IN_MAX), drawn only where a card has no summary: markup stripped, so never a part\'s words',
  'thread-ack.ts': 'why an Acknowledge was placed and what it read, short fields of the ack record: never a box\'s words',
  'ask-thread-open.ts': 'the ask\'s detail line (ask_more) of a thread opened for an ask: never a box\'s words',
  'thread-node-close.ts': 'why the node closed a thread, one line: never a box\'s words',
  'thread-owed.ts': 'his question\'s first words quoted in a close\'s refusal to the node: never a box\'s words',
  'organize/guards.ts': 'a thread\'s title cut for the sentence of a refusal (titleSaid): never stored on a card',
  'thread-one-matter.ts': 'the earlier note cut to the room left under a summary (at most EARLIER_MAX): a length no cap fixes, so never a part\'s whole box',
}
const OWN_CUT = /\.slice\(0, *[\w.]+ *- *1\)(?:\.join\(''\))?\.trimEnd\(\)\}(?:\u2026|\\u2026)/

describe('the caps the store cuts with (STORE_CUT_CAPS)', () => {
  it('every call of the store\'s cut under src/core/org cuts with a listed cap', () => {
    expect(CALLS.length).toBeGreaterThan(10)
    for (const { rel, cap, own } of CALLS) {
      for (const n of capsOf(cap, own)) expect(STORE_CUT_CAPS, `${rel}: clip(..., ${cap})`).toContain(n)
    }
  })

  it('the three threads that kept their own copy of the cut call the store\'s', () => {
    for (const f of ['held-thread-model.ts', 'choice-thread-model.ts', 'letter-thread-model.ts']) expect(CALLS.some((c) => c.rel === f), f).toBe(true)
  })

  it('no other file writes its own copy of the cut', () => {
    const copies = FILES.filter(({ src }) => OWN_CUT.test(src)).map(({ rel }) => rel)
    expect(copies.filter((rel) => !OWN_CUTS[rel]), 'these cut like the store: call clipTo, or list each with why').toEqual([])
    for (const rel of Object.keys(OWN_CUTS)) expect(copies, rel).toContain(rel)
  })
})

describe('the replay of the store\'s cut (isCutShortOf)', () => {
  const WORDS = 'The pea vines climbed the trellis overnight, the lettuce bolted in the heat, and the hose by the shed leaks again at the tap. '
  const LONG = WORDS.repeat(Math.ceil(THREAD_REPLY_MAX / WORDS.length) + 1).trim()

  it('the stored text the store cut from the whole: yes, at the summary\'s cap and the earlier note\'s', () => {
    expect(isCutShortOf(clipTo(LONG, THREAD_REPLY_MAX), LONG, 80)).toBe(true)
    expect(isCutShortOf(clipTo(LONG, EARLIER_MAX), LONG, 80)).toBe(true)
    // Spaces flattened on both sides: the stored words broken over lines.
    expect(isCutShortOf(clipTo(LONG, THREAD_REPLY_MAX).replace(/, /g, ',\n'), LONG, 80)).toBe(true)
  })

  it('words that end in a real ellipsis and start the part, at no cap the store cuts with: no', () => {
    // Holding words of 99 characters, then an answer that opens with them (review 1, can-follow 1).
    const holding = `I am checking the rain gauge by the beds and will say which of the three gauges reads low${CUT_MARK}`
    const answer = `${holding.slice(0, -CUT_MARK.length)} and why: the north one is cracked, so it leaks the rain out.`
    expect(holding.length).toBeLessThan(120)
    expect(isCutShortOf(holding, answer, 80)).toBe(false)
  })

  it('a cut that keeps fewer than `min` characters before the mark: no', () => {
    expect(cutFormsOf(LONG, 80).has(clipTo(LONG, 80))).toBe(false)
    expect(isCutShortOf(clipTo(LONG, 80), LONG, 80)).toBe(false)
  })
})
