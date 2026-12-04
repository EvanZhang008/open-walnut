/**
 * Class guard (src/core/org/card-full.ts): every write through which a session's words, or Walnut's
 * filing of them, can put a summary in his sight runs the read of the card it wrote. Found from the
 * source by what a write does, not by a marker: each call of the store's thread writes
 * (patchThread, openNodeThread, openNodeThreadChecks, writeThreadsFor, writeOwnThreads, setThreadAnswers) whose patch,
 * input or mutation can set a summary (`reply`) or the answered state, or is a variable that can.
 * Each is named below: read (a read site of its own in the same top-level declaration, a helper's
 * definition never counting as one), or why it puts no session summary in his sight.
 * A new one fails here until it is read or says why (2026-12-02 review: a routine letter filed as an
 * answered card, and a decision line's `since` words, were written unread and the old guard, which
 * listed only `author: true` calls, could not see them).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '../../../src')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
})
const all = files(SRC).map((f) => ({ f: path.relative(SRC, f), s: fs.readFileSync(f, 'utf8') }))
const src = (f: string) => all.find((a) => a.f === f)!.s
/** A call's arguments, to its closing parenthesis. */
const argsAt = (s: string, at: number): string => {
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
const calls = (s: string, re: RegExp) => [...s.matchAll(re)].filter((m) => !/import\s*\{[^}]*$/.test(s.slice(Math.max(0, m.index! - 200), m.index!)))
/** What a key shows of the argument: a mutation as `(cur) => ...`, anything else its first 60 characters. */
const short = (t: string) => (/^\(\w*\)\s*=>/.test(t) ? `${/^\(\w*\)/.exec(t)![0]} => ...` : t.replace(/\s+/g, ' ').slice(0, 60))

const WRITES = /(?<![\w.]function |function )\b(patchThread|openNodeThread|openNodeThreadChecks|writeThreadsFor|writeOwnThreads|setThreadAnswers)\(/g
/** Which argument carries what the write sets: the patch, the input, or the mutation. */
const CARRIES: Record<string, number> = { patchThread: 2, openNodeThread: 1, openNodeThreadChecks: 1, writeThreadsFor: 1, writeOwnThreads: 1, setThreadAnswers: 1 }
const READ = /\b(?:opCardRead|readLinesLater|readThreadLater|readFiledLater)\(/
/** It can set a summary or the answered state: it says so, or it is a variable that may. */
const canShow = (write: string, arg: string) => write === 'writeOwnThreads' || /\breply\b|answered/i.test(arg) || /^[\w.]+$/.test(arg)

type Source = { f: string; s: string }
type Write = { key: string; f: string; at: number; result?: string }

/** Every write that can put a summary in his sight, by file, the write and what it carries. */
function showingWrites(sources: readonly Source[]): Write[] {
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
function regionOf(s: string, at: number): { start: number; end: number } {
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
function readSites(region: string): number {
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
function unreadWrites(sources: readonly Source[], mustRead: ReadonlySet<string>): string[] {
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

describe('every write that can put a session\'s summary in his sight is read', () => {
  it('found from the source by what it writes: each is bound to a read of its own, or says why it shows him no session summary', () => {
    const READ_HERE = 'read'
    const NEEDS = 'a decision line (needs): read as a card that asks him, at the doors of card-whole.ts'
    const DOORS: Array<[string, string]> = [
      ['core/human-inbox/letter-to-thread.ts: openNodeThread({ title: subject, text: str(input.markdown) || str(input.tex)', READ_HERE],
      ['core/human-inbox/letter-to-thread.ts: patchThread({ reply })', READ_HERE],
      ['core/human-inbox/letter-to-thread.ts: patchThread({ reply, ...(hit.state === \'needs\' ? { decision: \'same\' as c)', READ_HERE],
      ['core/org/reply-card-decision.ts: openNodeThread(input)', NEEDS],
      ['core/org/reply-card-decision.ts: openNodeThreadChecks(input)', NEEDS],
      ['core/org/reply-card-decision.ts: patchThread(patch)', NEEDS],
      ['core/org/reply-card-decision.ts: patchThread({ close: \'acked\', user_words: card.words, ...(card.summary?.)', 'closes the card on his own words: out of his sight'],
      ['core/org/reply-card-decision.ts: patchThread({ state: \'answered\', reply: card.since ?? \'\' })', READ_HERE],
      ['core/org/thread-answered-check.ts: writeThreadsFor((cur) => ...)', 'Walnut files the chat reply he read in the chat under his message (by agent): no summary of the session\'s'],
      // 2026-12-02 review round 2: the session's chat reply kept as the answer under his message, the same class as thread-answered-check.
      ['core/org/thread-answers.ts: setThreadAnswers(found)', 'Walnut keeps the chat reply he read in the chat as the answer under his message: no summary of the session\'s'],
      ['core/org/thread-supersede.ts: patchThread({ state: \'pending\', reply: line })', 'a held card set pending with Walnut\'s own line: not answered, out of his sight'],
      ['core/sessions/status-threads.ts: writeOwnThreads((cur) => ...)', READ_HERE],
      ['web/routes/org-threads-v1.ts: openNodeThread({ title: str(b, \'title\') ?? \'\', text: str(b, \'text\') ?? \'\', )', READ_HERE],
      ['web/routes/org-threads-v1.ts: patchThread(patch)', READ_HERE],
      ['web/routes/org-threads-v1.ts: patchThread(patch)', READ_HERE],
    ]
    const found = showingWrites(all)
    expect(found.map((w) => w.key).sort(), 'a new write that can put a summary in his sight: read it (card-full.ts) or say why here').toEqual(DOORS.map(([k]) => k).sort())
    const mustRead = new Set(DOORS.filter(([, how]) => how === READ_HERE).map(([k]) => k))
    expect(unreadWrites(all, mustRead), 'no read bound to these').toEqual([])

    // Proof the guard binds each read: take out each read site of each door, one at a time, in a
    // copy of its source text, and the guard names that door.
    const files = [...new Set(found.filter((w) => mustRead.has(w.key)).map((w) => w.f))]
    const removed: string[] = []
    const seen = new Set<string>()
    for (const f of files) {
      const s = src(f)
      for (const w of found.filter((x) => x.f === f && mustRead.has(x.key))) {
        const r = regionOf(s, w.at)
        if (seen.has(`${f}@${r.start}`)) continue
        seen.add(`${f}@${r.start}`)
        const region = s.slice(r.start, r.end)
        // Every call of a read (inside a helper's definition too) and every call of a read helper.
        const helpers = [...region.matchAll(/const (\w+) = (?:async )?\([^)]*\)(?:: [^=]+)? => /g)].map((m) => m[1]!)
          .filter((h) => readSites(region) > readSites(region.replace(new RegExp(`\\b${h}\\(`, 'g'), 'removedRead(')))
        const sites = [...region.matchAll(/\b(\w+)\(/g)].filter((m) => READ.test(`${m[1]}(`) || helpers.includes(m[1]!))
        for (const m of sites) {
          const at = r.start + m.index!
          const mutated = s.slice(0, at) + 'removedRead' + s.slice(at + m[1]!.length)
          const unread = unreadWrites(all.map((a) => (a.f === f ? { f, s: mutated } : a)), mustRead)
          expect(unread.filter((k) => k.startsWith(`${f}: `)), `${f}: the read at ${m[1]}( taken out`).not.toEqual([])
          removed.push(`${f}: ${m[1]}`)
        }
      }
    }
    // Each read site of each door was taken out once, and each time the guard named its door.
    expect(removed.sort()).toEqual([
      'core/human-inbox/letter-to-thread.ts: done', 'core/human-inbox/letter-to-thread.ts: done', 'core/human-inbox/letter-to-thread.ts: opCardRead',
      'core/org/reply-card-decision.ts: readThreadLater',
      'core/sessions/status-threads.ts: readLinesLater',
      'web/routes/org-threads-v1.ts: cardRead', 'web/routes/org-threads-v1.ts: cardRead', 'web/routes/org-threads-v1.ts: opCardRead', 'web/routes/org-threads-v1.ts: opCardRead',
    ])
  })

  it('status lines and card lines: their one write hands the threads it changed to the read', () => {
    const writers = all.filter(({ f, s }) => f !== 'core/org/threads-store.ts' && calls(s, /(?<!function )\bwriteOwnThreads\(/g).length).map((a) => a.f)
    expect(writers, 'a new writer of status or card lines: hand what it changed to readLinesLater').toEqual(['core/sessions/status-threads.ts'])
    const st = src('core/sessions/status-threads.ts')
    const body = st.slice(st.indexOf('export async function applyThreadLines('), st.indexOf('\n}\n', st.indexOf('export async function applyThreadLines(')))
    expect(body).toMatch(/const changed = await writeOwnThreads\(taskId, \(cur\) => \{\s*before = cur;/)
    // Of what it changed, what its own lines wrote or opened (2026-12-04: a close the card refused, back in sight on old words, was read).
    expect(body).toMatch(/planned = p\.writes;/)
    expect(body).toMatch(/readLinesLater\(\{ taskId, \.\.\.\(sid \? \{ sessionId: sid \} : \{\}\), before, changed: full\.linesToRead\(changed, planned, had\), door: from \? 'card_line' : 'status_line' \}\)/)
    // Both doors write through it: a reply's card lines and the status question's answer.
    const callers = all.filter(({ f, s }) => f !== 'core/sessions/status-threads.ts' && calls(s, /\bapplyThreadLines\(/g).length).map((a) => a.f).sort()
    expect(callers).toEqual(['core/org/reply-card.ts', 'core/sessions/status-question.ts'])
  })

  it('a line\'s summary is cut at 240 only through the switch\'s own length (lineSummaryMax), never by a bare cap', () => {
    // Each use of the 240 cap, by file: a new one cuts a summary without a word (2026-12-02).
    const uses = all.flatMap(({ f, s }) => [...s.matchAll(/^.*\bPROGRESS_MAX\b.*$/gm)].map((m) => ({ f, line: m[0].trim() })))
      .filter((u) => /[(=]/.test(u.line) && !u.line.startsWith('export const PROGRESS_MAX'))
      .map((u) => `${u.f}: ${u.line}`)
    expect(uses.sort()).toEqual([
      'core/org/reply-card.ts: const progress = part ? part.progress ?? \'\' : c.summary ? cut(c.summary, max ?? PROGRESS_MAX) : \'\';',
      // threads_reply_is_card: a line's words through partWords (reply-part.ts), with the same length; its cut is told.
      // A part in the turn that handed his request on keeps only its latest line (thread-handed-on.ts handedThisTurn).
      'core/org/reply-card.ts: const words = replyIsCardNow() ? partWords(c, hisInTurn(t, turn, (m) => sawMessage(t, m, saw)), max ?? PROGRESS_MAX) : null;',
      'core/org/reply-card.ts: if (part?.cut) refused.push(refusal.cut(t.id, part.cut, part.part ? REPLY_PART_MAX : max ?? PROGRESS_MAX, t.id, part.part ? \'part\' : \'summary\'));',
      'core/sessions/status-threads.ts: const max = opts.max ?? PROGRESS_MAX;',
      // Not a summary: what a waiting thread waits on, on its status row.
      'core/sessions/status-threads.ts: return { ...asState(report, \'waiting\'), waiting_kind: \'outside\', waiting_on: on.slice(0, cutEnd(on, PROGRESS_MAX)) };',
    ])
    // Both doors pass it, and tell what goes over it.
    expect(src('core/org/reply-card.ts')).toMatch(/cardLines\([^\n]*await \(await import\('\.\/card-full\.js'\)\)\.lineSummaryMax\(\)(?:, x\.turn)?\)/)
    expect(src('core/org/reply-card.ts')).toMatch(/if \((?:!part && )?max && c\.summary && progress\.length < c\.summary\.length\) refused\.push\(refusal\.cut\(/)
    const q = src('core/sessions/status-question.ts')
    expect(q).toMatch(/readThreadLines\(answer, threads\.refs, \{ \.\.\.\(max \? \{ max, cuts \} : \{\}\) \}\)/)
    expect(q).toMatch(/if \(max && cuts\.length\) await full\.tellLineCuts\(/)
  })

  it('the read is the stricter rule of card-full.ts on what his card shows, under the switch', () => {
    const full = src('core/org/card-full.ts')
    expect(full).toMatch(/if \(!\(await cardFullOn\(\)\)\) return \{ note: null, verdict: 'off' \}/)
    // The card before the write goes with it: only a note of words it held is read apart (splitEarlier).
    expect(full).toMatch(/const face = answeredFace\(after, input\.before \?\? null, await relatedTitles\(taskId, after\)\);/)
    expect(full).toMatch(/judgeCardWhole\(face, taskId, now, \{ rules: FULL_ANSWERED_RULES/)
    expect(full).toMatch(/const card = cardView\(t, undefined, reply \? \{ reply: true \} : undefined\)/)
    // A card that asks him: its doors read it by the stricter rules while the switch is on.
    expect(src('core/org/card-whole.ts')).toMatch(/askReadNow\(\)[\s\S]{0,200}judgeCardWhole\(face, taskId, now, \{ handIn: key, \.\.\.\(full \?\? \{\}\) \}\)/)
  })
})
