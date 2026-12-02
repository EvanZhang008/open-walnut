/**
 * Guard, the class: with threads_reply_is_card on, every place that writes a card's description
 * from a session's line or status answer goes through the reply-part rule (src/core/org/reply-part.ts):
 * a card line's words are its part of the reply (partWords), a status answer's words are the latest
 * line (statusLineWords), and a decision line's description is its part (needsPatch). 2026-12-02,
 * the user, paraphrased: the card showed a summary written apart that differed from the reply he
 * had just read; the reply itself is the description, in Threads on and Threads only alike.
 *
 * Read from the source, not listed by hand: every place in the line modules (src/core/org/reply-card*.ts,
 * src/core/sessions/status-thread*.ts, status-threads.ts) that puts a line's words into a line
 * (`progress`), by file and function. A new one fails here until it is named below with the rule it
 * goes through, or why it is no description. The rule's own gates are checked too: cardLines takes
 * its words from partWords, planThreadWrites reads a status answer's lines through statusLineWords
 * before it plans them, applyThreadLines plans a status answer's lines as one (`side`), and a part
 * written as a description is marked as the reply (reply_is) so the store keeps it whole.
 * Its behaviour is tests/core/org/reply-part.test.ts and tests/e2e/reply-is-card.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8')
const ORG = 'src/core/org'
const SESSIONS = 'src/core/sessions'
const lineModules = (): string[] => [
  ...fs.readdirSync(ORG).filter((f) => /^reply-card.*\.ts$/.test(f)).map((f) => `${ORG}/${f}`),
  ...fs.readdirSync(SESSIONS).filter((f) => /^status-thread(s|-.*)?\.ts$/.test(f)).map((f) => `${SESSIONS}/${f}`),
]

function fnAt(src: string, at: number): string {
  const all = [...src.slice(0, at).matchAll(/\n(?:export )?(?:async )?function (\w+)\(/g)]
  return all.length ? all[all.length - 1][1] : '<top>'
}
function body(src: string, name: string): string {
  const at = src.search(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\(`))
  expect(at, name).toBeGreaterThanOrEqual(0)
  const next = src.slice(at + 1).search(/\n(?:export |function |async function |const |\/\*\*)/)
  return src.slice(at, next < 0 ? undefined : at + 1 + next)
}

/** Each place a line's words become a line's `progress`, `file fn`, with the rule that holds it. */
const WORDS: Record<string, string> = {
  'src/core/org/reply-card.ts cardLines': 'a card line: its words come from partWords with the switch on (checked below)',
  'src/core/sessions/status-threads.ts readThreadLines': 'a status answer\'s line: planned as one (side), so statusLineWords makes its words the latest line',
  'src/core/sessions/status-threads.ts applyThreadLines': 'a new subject that is an open thread\'s line (sortByMatter own): planned with the status answer\'s lines, through statusLineWords',
  'src/core/sessions/status-thread-split.ts readSplitLines': 'a status answer\'s split line: its words reach planThreadWrites as a status answer\'s line, through statusLineWords',
  'src/core/sessions/status-thread-split.ts linesAfterSplits': 'the same split line once its message is its own thread: planned as a status answer\'s line, through statusLineWords',
}
/** Words that never become a description, with why. */
const NOT_A_DESCRIPTION: Record<string, string> = {
  'src/core/sessions/status-threads.ts readThreadLines#new': 'a new subject\'s words open its thread as the node\'s first post (no card held a description to keep)',
}

function wordsSet(): string[] {
  const out = new Set<string>()
  for (const file of lineModules()) {
    const src = read(file)
    for (const m of src.matchAll(/(?<![.\w'])progress\s*:(?!\s*string\b)\s*[^,}\n]+|[{,]\s*progress\s*(?=[,}])/g)) {
      const lineStart = src.lastIndexOf('\n', m.index!) + 1
      const text = src.slice(lineStart, src.indexOf('\n', m.index!))
      if (/^\s*(\*|\/\/)/.test(text) || /progressMax|progress: \(raw/.test(m[0])) continue
      // A new subject's first post (opened, not a line of an open thread).
      const opened = /opened\.push\(/.test(text)
      out.add(`${file} ${fnAt(src, m.index!)}${opened ? '#new' : ''}`)
    }
  }
  return [...out]
}

describe('class guard: a line\'s words become a description only through the reply-part rule', () => {
  it('every place a line\'s words go into a line is named, and none named is gone', () => {
    const found = wordsSet()
    expect(found.length).toBeGreaterThan(3)
    expect(found.filter((k) => !WORDS[k] && !NOT_A_DESCRIPTION[k]), 'a new place that writes a line\'s words: send it through reply-part.ts and name it here').toEqual([])
    expect([...Object.keys(WORDS), ...Object.keys(NOT_A_DESCRIPTION)].filter((k) => !found.includes(k)), 'named, and no longer there').toEqual([])
  })

  it('the rule\'s gates: cardLines reads partWords, planThreadWrites reads statusLineWords first, a status answer is planned as one', () => {
    const card = body(read(`${ORG}/reply-card.ts`), 'cardLines')
    expect(card).toMatch(/replyIsCardNow\(\) \? partWords\(c, hisInTurn\(/)
    expect(card).toMatch(/const progress = part \? part\.progress/)
    const plan = body(read(`${SESSIONS}/status-thread-line.ts`), 'planThreadWrites')
    expect(plan).toMatch(/replyIsCard && side && found \? statusLineWords\(found, given\)/)
    expect(plan.indexOf('statusLineWords(')).toBeLessThan(plan.indexOf('lineOutcome('))
    // The chat reply itself is never judged as a summary nor composed above a result.
    expect(plan).toMatch(/!line\.part && asksHimNow\(line\.progress\)/)
    const patch = body(read(`${SESSIONS}/status-thread-line.ts`), 'linePatch')
    expect(patch).toMatch(/line\.part \? line\.progress : lineWords\(t, line\.progress\)/)
    expect(patch).toMatch(/!line\.part && keepsCardWords\(/)
    expect(body(read(`${SESSIONS}/status-threads.ts`), 'applyThreadLines')).toMatch(/planThreadWrites\(cur, a\.lines, opened, a\.marks, !from,/)
  })

  it('a part written as a description is marked as the reply, so the store keeps it whole; a decision\'s part too', () => {
    const line = read(`${SESSIONS}/status-thread-line.ts`)
    expect(body(line, 'withReplyMarks')).toMatch(/line\.part && plan\.patch\.reply \? \{ reply_is: 'reply' as const \}/)
    expect(body(line, 'planThreadWrites')).toMatch(/line\.part \? \{ patch: \{ reply: words, reply_is: 'reply' as const \} \}/)
    expect(body(read(`${ORG}/reply-card-decision.ts`), 'needsPatch')).toMatch(/part \? \{ reply: part, reply_is: 'reply' as const \}/)
    // The store keeps a reply whole only when it is marked so; every other write of the summary drops the mark.
    const model = read(`${ORG}/threads-model.ts`)
    expect(model).toMatch(/clip\(patch\.reply, whole \? THREAD_ANSWER_MAX : THREAD_REPLY_MAX\)/)
    expect(body(model, 'setReply')).toMatch(/delete next\.replyIs/)
    // No route or op passes the mark: only Walnut's own writes from a reply give it.
    for (const f of ['src/web/routes/org-threads-v1.ts', 'src/ops/org-threads.ts']) expect(read(f), f).not.toMatch(/\breply_is\b(?!_card)/)
  })
})
