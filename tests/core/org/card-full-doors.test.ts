/**
 * Class guard (src/core/org/card-full.ts): every door through which a session's own summary reaches
 * his sight runs the read of the card it wrote. Enumerated from the source: the store's thread doors
 * a card's author calls (`author: true`), and the one write of status and card lines
 * (threads-store.ts writeOwnThreads). A new door fails here until it goes through the read or says
 * why it puts no summary in his sight. Walnut's own writes (no `author`) are never read.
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
  while (depth && i < s.length) { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++ }
  return s.slice(at, i - 1)
}
const calls = (s: string, re: RegExp) => [...s.matchAll(re)].filter((m) => !/import\s*\{[^}]*$/.test(s.slice(Math.max(0, m.index! - 200), m.index!)))

describe('every door a session\'s summary reaches his sight through is read', () => {
  it('the store\'s doors called by a card\'s author: each answered write is read, or the door hands him only decisions', () => {
    const AUTHOR: Record<string, string> = {
      'web/routes/org-threads-v1.ts': 'thread_create and thread_update: opCardRead after each write, its answer carries what is unsaid',
      'core/org/reply-card-decision.ts': 'a decision line (needs): read as a card that asks him (card-whole.ts with the stricter rules)',
    }
    const found: Record<string, number> = {}
    for (const { f, s } of all.filter((a) => a.f !== 'core/org/threads-store.ts')) {
      for (const m of calls(s, /(?<!function )\b(?:patchThread|openNodeThread|openNodeThreadChecks)\(/g)) {
        if (/\bauthor: true\b/.test(argsAt(s, m.index! + m[0].length))) found[f] = (found[f] ?? 0) + 1
      }
    }
    expect(Object.keys(found).sort(), 'a new author door: read the card it writes with card-full.ts and name it here').toEqual(Object.keys(AUTHOR).sort())
    // The ops route: one read per author write (a merge removes the thread, so its answer has none).
    const route = src('web/routes/org-threads-v1.ts')
    expect(calls(route, /\bopCardRead\(/g).length).toBe(2)
    expect(calls(route, /\bcardRead\(/g).length, 'each thread_update write is read').toBeGreaterThanOrEqual(2)
    expect(route).toMatch(/openNodeThread\(task\.id, \{[\s\S]*?\}, by, source, \{ sameSubject: true, author: true \}\)[\s\S]{0,800}opCardRead\(\{ taskId: task\.id, by, before: undefined, after: thread, door: 'thread_create' \}\)/)
    expect(route).toMatch(/const was = [^\n]*readThreads\(there\?\.node \?\? task\.id\)/)
    // A decision line writes needs only: its card is read at a door of card-whole.ts.
    const decision = src('core/org/reply-card-decision.ts')
    for (const m of calls(decision, /(?<!function )\b(?:patchThread|openNodeThread|openNodeThreadChecks)\(/g)) {
      const args = argsAt(decision, m.index! + m[0].length)
      if (/\bauthor: true\b/.test(args)) expect(decision.slice(Math.max(0, m.index! - 1_500), m.index!), 'an author write of a decision line').toMatch(/needs/)
    }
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
