/**
 * Guard, the class: with threads_reply_is_card on, every place that writes a card's description
 * from a session's line or status answer goes through the reply-part rule (src/core/org/reply-part.ts):
 * a card line's words are its part of the reply (partWords), a status answer's words are the latest
 * line (statusLineWords), and a decision line's description is its part (needsPatch). Seen on
 * 2026-12-02: a card showed a separately written summary that did not match the reply in the chat.
 * The description must be the reply's own text, both in Threads on and in Threads only.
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
  'src/core/org/reply-card-lines.ts cardLines': 'a card line: its words come from partWords with the switch on (checked below)',
  'src/core/sessions/status-threads.ts readThreadLines': 'a status answer\'s line: planned as one (side), so statusLineWords makes its words the latest line',
  'src/core/sessions/status-thread-split.ts readSplitLines': 'a status answer\'s split line: its words reach planThreadWrites as a status answer\'s line, through statusLineWords',
  'src/core/sessions/status-thread-split.ts linesAfterSplits': 'the same split line once its message is its own thread: planned as a status answer\'s line, through statusLineWords',
}
/** Words that never become a description, with why. */
const NOT_A_DESCRIPTION: Record<string, string> = {
  'src/core/sessions/status-threads.ts readThreadLines#new': 'a new subject\'s words open its thread as the node\'s first post (no card held a description to keep)',
  'src/core/sessions/status-thread-line.ts stateOnlyLine': 'takes a status answer\'s words off before it is planned: they become nothing',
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

/**
 * Each place in the line modules that writes a card's description (`reply:` in a patch), however the
 * line's field it comes from is named (a summary, a part, since, the words of a close), by `file fn`,
 * with the rule it goes through (review round 1, S7: the first guard saw only `progress`).
 */
const DESCRIPTIONS: Record<string, string> = {
  'src/core/org/reply-card-decision.ts needsPatch': 'a decision line: an older-rule line\'s summary, else its part marked as the reply (the part from partWords\' caller, or the turn\'s words: reply-card-earlier.ts), else the decisions',
  'src/core/org/reply-card-decision.ts standingNews': 'a line that asks the decision standing there again: that decision\'s own description, with the line\'s part (or its older-rule summary) after it, marked as the reply',
  'src/core/org/reply-card-decision.ts askedAgainWhole': 'a decision he wrote on, asked again by a line that names it: the line\'s part alone, marked as the reply; the older words stay in the message before',
  'src/core/org/reply-card-decision.ts closeReply': 'a close on his words: an older-rule line\'s own summary, or, on a line that also held an answer of the reply (CardTag close files), its part marked as the reply; the words above a close alone are the chat about it, never its description',
  'src/core/org/reply-card-decision.ts openNewDecision': 'the new decision takes the patch needsPatch made; the one it leaves takes since="..." (what you did about his message), the line\'s own words for it',
  'src/core/sessions/status-thread-line.ts closes': 'a done line\'s words on the card it closes: written as given',
  'src/core/sessions/status-thread-line.ts linePatch': 'a status line\'s words: written as given',
  'src/core/sessions/status-thread-line.ts lineSummary': 'a status line\'s words as the summary',
  'src/core/sessions/status-thread-line.ts overResult': 'a status line\'s words over a result he has not read (never a part)',
  'src/core/sessions/status-thread-line.ts readablePlan': 'an answered or done line\'s own words on a card with nothing to read (thread-answered-readable.ts): written as given',
  'src/core/sessions/status-thread-line.ts planThreadWrites': 'a status answer\'s lines after statusLineWords: a part marked as the reply, a close\'s words, any other through lineSummary',
}

/** Every `reply:` written into a patch in the line modules, by `file fn` (option bags such as `{ reply: true }` and a turn's input are not descriptions). */
function descriptionsSet(): string[] {
  const out = new Set<string>()
  for (const file of lineModules()) {
    const src = read(file)
    // A key of an object (after `{` or `,`): never the word in a sentence ("the card lines of your reply:").
    // The key with a value, or the shorthand `{ reply }` (review round 2, S5: the first scan missed it).
    for (const m of src.matchAll(/(?<=[{,]\s*)reply(?:\s*:(?!\s*string\b)\s*([^,}\n]+)|(?=\s*[,}]))/g)) {
      const lineStart = src.lastIndexOf('\n', m.index!) + 1
      const text = src.slice(lineStart, src.indexOf('\n', m.index!))
      if (/^\s*(\*|\/\/)/.test(text)) continue
      if (m[1] !== undefined && /^(?:true|false|undefined|replyIsCard\w*(?:\(\))?|input\.|input\.settledOnly)/.test(m[1].trim())) continue
      out.add(`${file} ${fnAt(src, m.index!)}`)
    }
  }
  return [...out]
}

/**
 * The ops and routes that write a card's description (`reply`) from a caller's words: a session's own
 * thread_update and thread_create, the page's edit. With threads_reply_is_card in force a session's
 * own thread_update in the turn of a line with the reply's part is kept as the short line, the part
 * stays the description (reply-card.ts cardLines, opSummaryAsLatest; review round 2, S5). Found by
 * the field read from a body or an input (a key list, `reply:` or the shorthand), by file.
 */
const OP_WRITERS: Record<string, string> = {
  'src/web/routes/org-threads-v1.ts': 'PATCH and POST read `reply` from the body: thread_update and thread_create, the phone and the page',
  'src/ops/org-threads.ts': 'thread_update and thread_create offer `reply` and pass it to the route; the turn-end line keeps it as the short line beside a part',
}
const opFiles = (): string[] => [
  ...fs.readdirSync('src/ops').filter((f) => /^org-.*\.ts$/.test(f) && f !== 'org-answer-shapes.ts').map((f) => `src/ops/${f}`),
  ...fs.readdirSync('src/web/routes').filter((f) => /^org-thread.*\.ts$/.test(f)).map((f) => `src/web/routes/${f}`),
]
function opWritersSet(): string[] {
  return opFiles().filter((f) => {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    return /'reply'(?=[^\n]*as const)|^\s*reply:\s*z\./m.test(src)
  }).sort()
}

describe('class guard: a line\'s words become a description only through the reply-part rule', () => {
  it('every place a line module writes a description is named, and none named is gone', () => {
    const found = descriptionsSet()
    expect(found.filter((k) => !DESCRIPTIONS[k]), 'a new description written from a line: send it through reply-part.ts and name it here').toEqual([])
    expect(Object.keys(DESCRIPTIONS).filter((k) => !found.includes(k)), 'named, and no longer there').toEqual([])
  })

  it('every op and route that writes a description from a caller is named', () => {
    expect(opWritersSet()).toEqual(Object.keys(OP_WRITERS).sort())
    expect(body(read(`${ORG}/reply-card-lines.ts`), 'cardLines')).toMatch(/const opLatest = opWrote && part\.part \? opSummaryAsLatest\(t\) : undefined;/)
  })

  it('every place a line\'s words go into a line is named, and none named is gone', () => {
    const found = wordsSet()
    expect(found.length).toBeGreaterThan(3)
    expect(found.filter((k) => !WORDS[k] && !NOT_A_DESCRIPTION[k]), 'a new place that writes a line\'s words: send it through reply-part.ts and name it here').toEqual([])
    expect([...Object.keys(WORDS), ...Object.keys(NOT_A_DESCRIPTION)].filter((k) => !found.includes(k)), 'named, and no longer there').toEqual([])
  })

  it('the rule\'s gates: cardLines reads partWords, planThreadWrites reads statusLineWords first, a status answer is planned as one', () => {
    const card = body(read(`${ORG}/reply-card-lines.ts`), 'cardLines')
    // The turn's one read of his messages there (hisInTurn), read once and handed to partWords (it also marks answeredNone).
    expect(card).toMatch(/const his = hisInTurn\(t, turn, /)
    expect(card).toMatch(/const read = partWords\(c, his, /)
    expect(card).toMatch(/const progress = part\.progress/)
    const plan = body(read(`${SESSIONS}/status-thread-line.ts`), 'planThreadWrites')
    expect(plan).toMatch(/side && found \? statusLineWords\(given\)/)
    expect(plan.indexOf('statusLineWords(')).toBeLessThan(plan.indexOf('lineOutcome('))
    const patch = body(read(`${SESSIONS}/status-thread-line.ts`), 'linePatch')
    // The chat reply itself is never composed above a result.
    expect(patch).toMatch(/!line\.part && keepsCardWords\(/)
    expect(body(read(`${SESSIONS}/status-threads.ts`), 'applyThreadLines')).toMatch(/planThreadWrites\(cur, a\.lines, \[\], a\.marks, !from,/)
  })

  it('a part written as a description is marked as the reply, never as a summary written apart; a decision\'s part too', () => {
    const line = read(`${SESSIONS}/status-thread-line.ts`)
    expect(body(line, 'withReplyMarks')).toMatch(/line\.part && plan\.patch\.reply \? \{ reply_is: 'reply' as const \}/)
    expect(body(line, 'planThreadWrites')).toMatch(/line\.part \? \{ patch: \{ reply: words, reply_is: 'reply' as const \} \}/)
    expect(body(read(`${ORG}/reply-card-decision.ts`), 'needsPatch')).toMatch(/part \? \{ reply: part, reply_is: 'reply' as const \}/)
    // The store keeps any summary whole up to an answer's cap (2026-12-24); only a marked one is the chat reply itself, and every other write drops the mark.
    const model = read(`${ORG}/threads-model.ts`)
    expect(model).toMatch(/clip\(patch\.reply, THREAD_ANSWER_MAX\)/)
    expect(body(model, 'setReply')).toMatch(/delete next\.replyIs/)
    // No route or op passes the mark: only Walnut's own writes from a reply give it.
    for (const f of ['src/web/routes/org-threads-v1.ts', 'src/ops/org-threads.ts']) expect(read(f), f).not.toMatch(/\breply_is\b(?!_card)/)
  })
})
