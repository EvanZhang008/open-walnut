/**
 * The source walk the card doors guards share (tests/core/org/card-full-doors.test.ts, card-ask-doors.test.ts): every
 * write of the thread store whose patch, input or mutation can put a session's summary in his sight, found from the
 * source by what it writes, and the reads bound to each in its top-level declaration.
 */
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(import.meta.dirname, '../../src')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
})
export const all = files(SRC).map((f) => ({ f: path.relative(SRC, f), s: fs.readFileSync(f, 'utf8') }))
export const src = (f: string) => all.find((a) => a.f === f)!.s
/** A call's arguments, to its closing parenthesis. */
export const argsAt = (s: string, at: number): string => {
  let depth = 1, i = at
  while (depth && i < s.length) { if ('([{'.includes(s[i]!)) depth++; else if (')]}'.includes(s[i]!)) depth--; i++ }
  return s.slice(at, i - 1)
}
/** Top-level arguments of a call, split at commas outside brackets and strings. */
const splitArgs = (args: string): string[] => {
  const out: string[] = []
  let depth = 0, cur = '', q = ''
  for (const ch of args) {
    if (q) { cur += ch; if (ch === q) q = ''; continue }
    if (ch === '\'' || ch === '"' || ch === '`') { q = ch; cur += ch; continue }
    if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}
export const calls = (s: string, re: RegExp) => [...s.matchAll(re)].filter((m) => !/import\s*\{[^}]*$/.test(s.slice(Math.max(0, m.index! - 200), m.index!)))
/** What a key shows of the argument: a mutation as `(cur) => ...`, anything else its first 60 characters. */
const short = (t: string) => (/^\(\w*\)\s*=>/.test(t) ? `${/^\(\w*\)/.exec(t)![0]} => ...` : t.replace(/\s+/g, ' ').slice(0, 60))

const WRITES = /(?<![\w.]function |function )\b(patchThread|openNodeThread|openNodeThreadChecks|writeThreadsFor|writeOwnThreads|setThreadAnswers)\(/g
/** Which argument carries what the write sets: the patch, the input, or the mutation. */
const CARRIES: Record<string, number> = { patchThread: 2, openNodeThread: 1, openNodeThreadChecks: 1, writeThreadsFor: 1, writeOwnThreads: 1, setThreadAnswers: 1 }
export const READ = /\b(?:opCardRead|readLinesLater|readThreadLater|readFiledLater)\(/
/** It can set a summary or the answered state: it says so, or it is a variable that may. */
const canShow = (write: string, arg: string) => write === 'writeOwnThreads' || /\breply\b|answered/i.test(arg) || /^[\w.]+$/.test(arg)

export type Source = { f: string; s: string }
export type Write = { key: string; f: string; at: number; result?: string }

/** Every write that can put a summary in his sight, by file, the write and what it carries. */
export function showingWrites(sources: readonly Source[]): Write[] {
  const out: Write[] = []
  for (const { f, s } of sources.filter((a) => a.f !== 'core/org/threads-store.ts' && a.f !== 'core/org/threads-model.ts')) {
    for (const m of calls(s, WRITES)) {
      const arg = splitArgs(argsAt(s, m.index! + m[0].length))[CARRIES[m[1]!]!] ?? ''
      if (!canShow(m[1]!, arg)) continue
      // The name its result is kept under, if any (`opened = await ...`): a later write of `opened.id` carries its read.
      const result = /(?:const|let)?\s*(\w+)\s*=\s*await\s+[\w.]*$/.exec(s.slice(Math.max(0, m.index! - 80), m.index!))?.[1]
      out.push({ key: `${f}: ${m[1]}(${short(arg)})`, f, at: m.index!, ...(result ? { result } : {}) })
    }
  }
  return out
}

/** The top-level declaration holding `at`: from its first line (at column 0) to the line that closes it. */
export function regionOf(s: string, at: number): { start: number; end: number } {
  let start = s.lastIndexOf('\n', at) + 1
  while (start > 0 && !/^(?:export |async |function |const |let |class |[A-Za-z_$][\w$.]*\()/.test(s.slice(start, start + 40))) start = s.lastIndexOf('\n', start - 2) + 1
  const close = /\n[})][^\n]*/g
  close.lastIndex = at
  const m = close.exec(s)
  return { start, end: m ? m.index + m[0].length : s.length }
}

/**
 * A region's read sites: each call of a read, or of a local helper whose own body holds one; the
 * helper's definition is taken out first, so it never stands for a call (2026-12-02 review: the
 * thread_update route's `cardRead` helper sat within 2,000 characters of both writes).
 */
export function readSites(region: string): number {
  let text = region
  const helpers: string[] = []
  for (const m of [...region.matchAll(/const (\w+) = (?:async )?\([^)]*\)(?:: [^=]+)? => /g)].reverse()) {
    const from = m.index! + m[0].length
    const body = text[from] === '{' ? `{${argsAt(text, from + 1)}}` : text.slice(from, text.indexOf('\n', from))
    if (!READ.test(body)) continue
    helpers.push(m[1]!)
    text = text.slice(0, m.index!) + text.slice(from + body.length)
  }
  const helperCall = helpers.length ? new RegExp(`\\b(?:${helpers.join('|')})\\(`, 'g') : null
  return [...text.matchAll(new RegExp(READ.source, 'g'))].length + (helperCall ? [...text.matchAll(helperCall)].length : 0)
}

/**
 * The writes named `read` that no read is bound to: in each top-level declaration, every such write
 * needs its own read site there, except one whose kept result a later write of the same thread
 * carries on (`opened` then patchThread(opened.id)). Bound by the declaration, never by distance.
 */
export function unreadWrites(sources: readonly Source[], mustRead: ReadonlySet<string>): string[] {
  const writes = showingWrites(sources).filter((w) => mustRead.has(w.key))
  const byRegion = new Map<string, { region: string; writes: Write[] }>()
  for (const w of writes) {
    const s = sources.find((x) => x.f === w.f)!.s
    const r = regionOf(s, w.at)
    const k = `${w.f}@${r.start}`
    const cur = byRegion.get(k) ?? { region: s.slice(r.start, r.end), writes: [] }
    cur.writes.push(w)
    byRegion.set(k, cur)
  }
  const out: string[] = []
  for (const { region, writes: ws } of byRegion.values()) {
    // A write whose kept result is the thread a later write of the same region writes again (its `.id` in that write's arguments).
    const src0 = sources.find((x) => x.f === ws[0]!.f)!.s
    const argsOf = (w: Write) => argsAt(src0, src0.indexOf('(', w.at) + 1)
    const all0 = showingWrites([{ f: ws[0]!.f, s: src0 }]).filter((x) => x.at > (ws[0]?.at ?? 0) - region.length && x.at < (ws[0]?.at ?? 0) + region.length)
    const own = ws.filter((w) => !(w.result && all0.some((x) => x.at > w.at && new RegExp(`\\b${w.result}\\.id\\b`).test(argsOf(x)))))
    if (readSites(region) < own.length) out.push(...own.map((w) => w.key))
  }
  return out
}

/** A top-level declaration's name: its function, or its const. */
const declName = (s: string, start: number): string => /(?:function\s+|const\s+)(\w+)/.exec(s.slice(start, start + 200))?.[1] ?? '?'

/**
 * Every top-level declaration that reads a card that asks him (threads_card_full's stricter ask rules, through
 * askReadNow, or a gap read counted as a door's hand-in, `judgeCardWhole(..., { handIn: ... })`), keyed `<file>: <name>`:
 * whether it is a door (its gap read counts a hand-in) and whether it starts the reasons read (card-reasons.ts
 * reasonsReadNow) and lets it refuse (reasonsAtDoor) in the same declaration.
 */
export function askReadSites(sources: readonly Source[]): Array<{ key: string; door: boolean; reasons: boolean }> {
  const out = new Map<string, { key: string; door: boolean; reasons: boolean }>()
  for (const { f, s } of sources) {
    const sites = [...calls(s, /(?<!function )\baskReadNow\(/g), ...calls(s, /(?<!function )\bjudgeCardWhole\(/g).filter((m) => /\bhandIn\s*:/.test(argsAt(s, m.index! + m[0].length)))]
    for (const m of sites) {
      const r = regionOf(s, m.index!)
      const region = s.slice(r.start, r.end)
      const key = `${f}: ${declName(s, r.start)}`
      const door = calls(region, /(?<!function )\bjudgeCardWhole\(/g).some((c) => /\bhandIn\s*:/.test(argsAt(region, c.index! + c[0].length)))
      out.set(key, { key, door, reasons: /\breasonsReadNow\(/.test(region) && /\breasonsAtDoor\(/.test(region) })
    }
  }
  return [...out.values()].sort((a, b) => a.key.localeCompare(b.key))
}
