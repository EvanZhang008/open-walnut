/**
 * Class guard (src/core/org/card-full.ts): every write through which a session's words, or Walnut's
 * filing of them, can put a summary in his sight runs the read of the card it wrote. Found from the
 * source by what a write does, not by a marker: each call of the store's thread writes
 * (patchThread, openNodeThread, openNodeThreadChecks, writeThreadsFor, writeOwnThreads) whose patch,
 * input or mutation can set a summary (`reply`) or the answered state, or is a variable that can.
 * Each is named below: read (a read call beside it), or why it puts no session summary in his sight.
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

const WRITES = /(?<![\w.]function |function )\b(patchThread|openNodeThread|openNodeThreadChecks|writeThreadsFor|writeOwnThreads)\(/g
/** Which argument carries what the write sets: the patch, the input, or the mutation. */
const CARRIES: Record<string, number> = { patchThread: 2, openNodeThread: 1, openNodeThreadChecks: 1, writeThreadsFor: 1, writeOwnThreads: 1 }
const READ = /\b(?:opCardRead|readLinesLater|readThreadLater|readFiledLater)\(/
/** It can set a summary or the answered state: it says so, or it is a variable that may. */
const canShow = (write: string, arg: string) => write === 'writeOwnThreads' || /\breply\b|answered/i.test(arg) || /^[\w.]+$/.test(arg)

/** Every write that can put a summary in his sight, by file, the write and what it carries. */
function showingWrites(): Array<{ key: string; near: string }> {
  const out: Array<{ key: string; near: string }> = []
  for (const { f, s } of all.filter((a) => a.f !== 'core/org/threads-store.ts' && a.f !== 'core/org/threads-model.ts')) {
    for (const m of calls(s, WRITES)) {
      const arg = splitArgs(argsAt(s, m.index! + m[0].length))[CARRIES[m[1]!]!] ?? ''
      if (canShow(m[1]!, arg)) out.push({ key: `${f}: ${m[1]}(${short(arg)})`, near: s.slice(Math.max(0, m.index! - 2_000), m.index! + 2_000) })
    }
  }
  return out
}

describe('every write that can put a session\'s summary in his sight is read', () => {
  it('found from the source by what it writes: each is read beside it, or says why it shows him no session summary', () => {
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
      ['core/org/thread-supersede.ts: patchThread({ state: \'pending\', reply: line })', 'a held card set pending with Walnut\'s own line: not answered, out of his sight'],
      ['core/sessions/status-threads.ts: writeOwnThreads((cur) => ...)', READ_HERE],
      ['web/routes/org-threads-v1.ts: openNodeThread({ title: str(b, \'title\') ?? \'\', text: str(b, \'text\') ?? \'\', )', READ_HERE],
      ['web/routes/org-threads-v1.ts: patchThread(patch)', READ_HERE],
      ['web/routes/org-threads-v1.ts: patchThread(patch)', READ_HERE],
    ]
    const found = showingWrites()
    expect(found.map((w) => w.key).sort(), 'a new write that can put a summary in his sight: read it (card-full.ts) or say why here').toEqual(DOORS.map(([k]) => k).sort())
    const how = new Map(DOORS)
    expect(found.filter((w) => how.get(w.key) === READ_HERE && !READ.test(w.near)).map((w) => w.key), 'no read beside these').toEqual([])
  })

  it('status lines and card lines: their one write hands the threads it changed to the read', () => {
    const writers = all.filter(({ f, s }) => f !== 'core/org/threads-store.ts' && calls(s, /(?<!function )\bwriteOwnThreads\(/g).length).map((a) => a.f)
    expect(writers, 'a new writer of status or card lines: hand what it changed to readLinesLater').toEqual(['core/sessions/status-threads.ts'])
    const st = src('core/sessions/status-threads.ts')
    const body = st.slice(st.indexOf('export async function applyThreadLines('), st.indexOf('\n}\n', st.indexOf('export async function applyThreadLines(')))
    expect(body).toMatch(/const changed = await writeOwnThreads\(taskId, \(cur\) => \{\s*before = cur;/)
    expect(body).toMatch(/readLinesLater\(\{ taskId, \.\.\.\(sid \? \{ sessionId: sid \} : \{\}\), before, changed, door: from \? 'card_line' : 'status_line' \}\)/)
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
      'core/org/reply-card.ts: const progress = c.summary ? cut(c.summary, max ?? PROGRESS_MAX) : \'\';',
      'core/sessions/status-threads.ts: const max = opts.max ?? PROGRESS_MAX;',
      // Not a summary: what a waiting thread waits on, on its status row.
      'core/sessions/status-threads.ts: return { ...asState(report, \'waiting\'), waiting_kind: \'outside\', waiting_on: on.slice(0, cutEnd(on, PROGRESS_MAX)) };',
    ])
    // Both doors pass it, and tell what goes over it.
    expect(src('core/org/reply-card.ts')).toMatch(/cardLines\([^\n]*await \(await import\('\.\/card-full\.js'\)\)\.lineSummaryMax\(\)\)/)
    expect(src('core/org/reply-card.ts')).toMatch(/if \(max && c\.summary && progress\.length < c\.summary\.length\) refused\.push\(refusal\.cut\(/)
    const q = src('core/sessions/status-question.ts')
    expect(q).toMatch(/readThreadLines\(answer, threads\.refs, \{ \.\.\.\(max \? \{ max, cuts \} : \{\}\) \}\)/)
    expect(q).toMatch(/if \(max && cuts\.length\) await full\.tellLineCuts\(/)
  })

  it('the read is the stricter rule of card-full.ts on what his card shows, under the switch', () => {
    const full = src('core/org/card-full.ts')
    expect(full).toMatch(/if \(!\(await cardFullOn\(\)\)\) return \{ note: null, verdict: 'off' \}/)
    expect(full).toMatch(/judgeCardWhole\(answeredFace\(after\), taskId, now, \{ rules: FULL_ANSWERED_RULES/)
    expect(full).toMatch(/const card = cardView\(t\)/)
    // A card that asks him: its doors read it by the stricter rules while the switch is on.
    expect(src('core/org/card-whole.ts')).toMatch(/askReadNow\(\)[\s\S]{0,200}judgeCardWhole\(face, taskId, now, \{ handIn: key, \.\.\.\(full \?\? \{\}\) \}\)/)
  })
})
