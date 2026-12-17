/**
 * Fuzz guard for the one rule every writer of a node's own MEMORY.md follows (src/core/sessions/agent-memory.ts
 * fitAgentMemory). 2026-12-17 audit: turn-end rewrites a little past their room were refused whole, and the
 * user's words written as plain quotes left the file. Seeded random runs of chained writes at a real size
 * (about 6,000 characters), each the way a node writes: a turn-end rewrite (trim), another writer's append,
 * an agent's own replace. After every write the user's words are all still there (in the file or moved word
 * for word), no line of the file leaves disk, the file stays within its limit, and a write is refused only
 * with the coded refusal and only when it was really past its room.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-agent-memory-fuzz'))

import {
  AgentMemoryTooLongError, agentMemorySizes, fitAgentMemory, TRIM_MAX_CHARS,
} from '../../../src/core/sessions/agent-memory.js'
import { AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_ROOM } from '../../../src/core/sessions/agent-memory-limits.js'
import { guardOf } from '../../../src/core/sessions/agent-memory-keep.js'

/** mulberry32: the same runs on every machine. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rand = ReturnType<typeof rng>
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
const int = (r: Rand, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))

const WORDS = ['fence', 'gate', 'north', 'bed', 'compost', 'tomato', 'beans', 'shed', 'mower', 'supplier', 'forecast', 'water',
  'timer', 'digest', 'board', 'review', 'rain', 'spring', 'paint', 'blue', 'roses', 'seedlings', 'week', 'trigger']
// Chinese words (garden, gate, watering, tomato, compost, rain, spring), as test data.
const CJK = ['\u82b1\u56ed', '\u5927\u95e8', '\u6d47\u6c34', '\u756a\u8304', '\u5806\u80a5', '\u4e0b\u96e8', '\u6625\u5929']
function words(r: Rand, n: number): string {
  return Array.from({ length: n }, () => (r() < 0.12 ? pick(r, CJK) : pick(r, WORDS))).join(' ')
}
const date = (r: Rand) => `${String(int(r, 1, 12)).padStart(2, '0')}-${String(int(r, 1, 28)).padStart(2, '0')}`

/** Every shape a node writes the user's words in (the 12-17 audit's shapes and the older ones). */
function hisWords(r: Rand, id: number): string {
  const q = `${words(r, int(r, 4, 12))} w${id}`
  return pick(r, [
    () => `- ${pick(r, WORDS)} (${date(r)}): "${q}"`,
    () => `- ${date(r)}: "${q}"`,
    () => `- ${pick(r, WORDS)} (2026-${date(r)}): \u201c${q}\u201d`,
    () => `- \u8bf4\u660e (${date(r)})\uff1a\u300c${q}\u300d`,
    () => `- "${q}"; sent on`,
    () => `- ${words(r, 5)} ("${q}"); done`,
    () => `- His words: "${q}".`,
    () => `- The user said ${q}.`,
    // A short quote first: the gap after it is no quote of his.
    () => `- He said "no" to "${q}"`,
  ])()
}
/** An agent's own line: a status, a fact, a table row, sometimes a quoted token that is not his words. */
function ownLine(r: Rand, id: number): string {
  return pick(r, [
    () => `- ${words(r, int(r, 6, 24))} o${id}.`,
    () => `- ${pick(r, WORDS)}: ${words(r, int(r, 8, 30))} o${id}`,
    () => `  - ${words(r, int(r, 5, 15))}; a "Rate exceeded" body o${id}`,
    () => `| ${pick(r, WORDS)} | ${words(r, 3)} o${id} |`,
  ])()
}
const ANOTHER = { tag: '(by the Walnut VP)' }

/** A file of real size: headings, own lines and his words, `share` of the lines his. */
function file(r: Rand, chars: number, share: number, ids: { n: number }): string {
  const out = ['# Garden lead memory', '## Open']
  while (out.join('\n').length < chars) {
    if (r() < 0.05) out.push(`## ${pick(r, WORDS)}`)
    out.push(r() < share ? hisWords(r, ids.n++) : ownLine(r, ids.n++))
  }
  return out.join('\n')
}

/** A node's rewrite of `before`: most lines kept, some reworded or dropped, new lines added up to `target`. */
function rewrite(r: Rand, before: string, target: number, share: number, ids: { n: number }): string {
  const lines = before.split('\n').filter((l) => !/^\[Walnut/.test(l.trim()) && !/^<!--/.test(l.trim()))
  const out: string[] = []
  for (const l of lines) {
    const x = r()
    if (x < 0.08) continue
    if (x < 0.14 && !guardOf(l)) { out.push(`${l} (${pick(r, WORDS)})`); continue }
    // A line of his said again with its quotes word for word, or its bullet and end mark changed: kept, never doubled.
    if (x < 0.2 && guardOf(l) === 'his_words') { out.push(QUOTE_RE().test(l) ? l.replace(/^- /, '* again ') : l.replace(/^- /, '* ').replace(/\.$/, '')); continue }
    out.push(l)
  }
  while (out.join('\n').length < target) out.push(r() < share ? hisWords(r, ids.n++) : ownLine(r, ids.n++))
  return out.join('\n')
}

// A heading is no line of his (the Kept heading says "his own words"): the file's rule never weighs one either.
const his = (text: string) => text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && guardOf(l) === 'his_words')
const QUOTE_RE = () => /["\u201c\u300c]([^"\u201d\u300d\n]*)["\u201d\u300d]/g
/** A line's quotes, paired left to right, of 4 characters or more. */
const quotesIn = (l: string) => [...l.matchAll(QUOTE_RE())].map((m) => m[1]!.trim()).filter((q) => q.length >= 4)
/** A line of his as the same words: no bullet, date or writer before it, no end mark. */
const key = (l: string) => bare(l.trim().replace(/^[-*]\s+/, '')).replace(/[\s.;,]+$/, '').toLowerCase()
const bare = (s: string) => s.replace(/^\d{4}-\d{2}-\d{2}(?: \(by [^()\n]*\))?:\s*/, '')

interface Scenario { name: string; seed: number; share: number; over: (r: Rand) => number }

function run(s: Scenario, steps: number) {
  const r = rng(s.seed)
  // The size each rewrite aims at, from its own stream.
  const over = rng(s.seed * 31)
  const ids = { n: 0 }
  let text = file(r, int(r, 3_000, 5_400), s.share, ids)
  /** Every line of the user's words ever written, and every line the file ever held: neither leaves disk. */
  const said = new Set(his(text))
  const disk = new Set<string>()
  let refused = 0
  let trimmed = 0
  for (let i = 0; i < steps; i++) {
    const kind = r()
    const now = new Date(Date.UTC(2026, 11, 17, 0, i)).toISOString()
    let fit
    let content = ''
    let mode: 'replace' | 'append' = 'replace'
    let opts: Parameters<typeof fitAgentMemory>[4] = {}
    if (kind < 0.7) {
      // A turn-end rewrite: its size a little or far past the limit, or within it.
      const { kept } = agentMemorySizes(text)
      content = rewrite(r, text, AGENT_MEMORY_ROOM.ownRoom(kept) + kept + s.over(over), s.share, ids)
      opts = { trim: true }
    } else if (kind < 0.85) {
      mode = 'append'
      content = r() < 0.5 ? hisWords(r, ids.n++).replace(/^- /, '') : words(r, int(r, 6, 20))
      opts = ANOTHER
    } else {
      // The tool's own replace: no trim, so past its room it is refused, never cut.
      content = rewrite(r, text, int(r, 3_000, 6_500), s.share, ids)
    }
    try {
      fit = fitAgentMemory(text, content, mode, now, opts)
    } catch (e) {
      // Only the coded refusal, and only a write really past its room: the file is kept as it was.
      expect(e).toBeInstanceOf(AgentMemoryTooLongError)
      const err = e as AgentMemoryTooLongError
      expect(AGENT_MEMORY_ROOM.fits(err.own, err.kept) && err.own + err.kept <= AGENT_MEMORY_MAX_CHARS, `step ${i}: a write that fits was refused`).toBe(false)
      // A turn-end rewrite at most a little past its room always lands (trimOwnTail's bound, with room for one long line).
      if (opts.trim) expect(err.own - AGENT_MEMORY_ROOM.ownRoom(err.kept), `step ${i}: a turn-end rewrite a little past its room was refused`).toBeGreaterThan(TRIM_MAX_CHARS - 400)
      refused++
      continue
    }
    // What this write gave of his words counts from now on (a refused write gave none).
    for (const w of mode === 'replace' ? his(content) : his(fit.text)) said.add(w)
    // Nothing of the file leaves disk: each line the new text does not hold went to left-out.md or moved.
    const held = new Set(fit.text.split('\n').map((l) => l.trim()))
    const out = new Set([...fit.leftOut, ...fit.moved].map((l) => l.trim()))
    for (const l of text.split('\n').map((x) => x.trim()).filter(Boolean)) {
      if (/^\[Walnut|^<!--/.test(l)) continue
      expect(held.has(l) || out.has(l), `step ${i}: a line left with no copy: ${l}`).toBe(true)
    }
    for (const l of fit.moved) disk.add(l.trim())
    // The user's words: in the file or moved word for word, every one ever written.
    const all = new Set([...held, ...disk].map(bare))
    // A quote of his stays a whole quote in a line of his (a merge may join it to another), on disk or in the file;
    // a line telling his words stays as it was, its bullet and end mark aside.
    const hisNow = [...his(fit.text), ...[...disk].filter((d) => guardOf(d))]
    const quotesNow = new Set(hisNow.flatMap(quotesIn))
    const keysNow = new Set(hisNow.map(key))
    for (const w of said) {
      const quotes = quotesIn(w)
      const kept = all.has(bare(w)) || held.has(w) || disk.has(w) || (quotes.length ? quotes.every((q) => quotesNow.has(q)) : keysNow.has(key(w)))
      expect(kept, `step ${i}: his words lost: ${w}`).toBe(true)
    }
    // Said again, never doubled: no quote of his and no line of his twice in the file.
    const inFile = his(fit.text)
    const qs = inFile.flatMap(quotesIn)
    expect(qs.length - new Set(qs).size, `step ${i}: a quote of his twice in the file`).toBe(0)
    const unquoted = inFile.filter((l) => !quotesIn(l).length).map(key)
    expect(unquoted.length - new Set(unquoted).size, `step ${i}: a line of his twice in the file`).toBe(0)
    // Within its limit, or shorter than it was (an older long file coming under).
    const after = agentMemorySizes(fit.text).chars
    expect(after <= AGENT_MEMORY_MAX_CHARS || after < agentMemorySizes(text).chars, `step ${i}: ${after} characters`).toBe(true)
    // A trimmed line is never one of his words, and each is kept in left-out.md unless the file still holds it.
    for (const t of fit.trimmed ?? []) {
      expect(guardOf(t), `step ${i}: trimmed his words: ${t}`).toBeNull()
      expect(held.has(t.trim()) || fit.leftOut.some((l) => l.trim() === t.trim()), `step ${i}: trimmed with no copy: ${t}`).toBe(true)
    }
    if (fit.trimmed?.length) trimmed++
    text = fit.text
  }
  return { refused, trimmed, words: said.size }
}

// `over`: how far past its room each turn-end rewrite comes (below 0: within it).
const SCENARIOS: Scenario[] = [
  { name: 'a little past its room', seed: 1217, share: 0.15, over: (r) => int(r, -200, 900) },
  { name: 'far past its room', seed: 2026, share: 0.15, over: (r) => int(r, 1_500, 4_000) },
  { name: 'all his words', seed: 77, share: 1, over: (r) => int(r, -300, 1_200) },
  { name: 'his words in every shape, mixed', seed: 4242, share: 0.5, over: (r) => int(r, -300, 1_200) },
]

describe('fuzz: chained writes of a real-size MEMORY.md', () => {
  it.each(SCENARIOS.map((s) => [s.name, s] as const))('%s: his words never leave, nothing leaves disk, refusals only past the room', (_n, s) => {
    const res = run(s, 100)
    expect(res.words).toBeGreaterThan(5)
    // The paths the scenario is for really ran.
    if (s.name === 'a little past its room') expect(res.trimmed).toBeGreaterThan(5)
    if (s.name === 'far past its room') expect(res.refused).toBeGreaterThan(5)
  }, 60_000)
})
