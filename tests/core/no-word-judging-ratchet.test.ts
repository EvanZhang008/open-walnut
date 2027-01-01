/**
 * Ratchet: no new code judges what a person or an AI meant from its words (AGENTS.md, "What takes
 * judgement is said to the AI in a prompt, never judged for it"). A list of words is never complete, holds
 * for one language, and misfires on the next case; a floor of N characters and two texts folded and
 * compared are the same guess. Such a rule becomes a field the AI writes (an id, a state, ask=, same_as),
 * a check of records (an id, a state, a count, a time), or goes.
 *
 * tests/setup/word-judges.json names every place that has one of the three shapes today, by reason:
 *   safety   secrets, privacy, consent, deletes, stopping processes, sending outward: stays
 *   format   a defined format, a program's output, a markup, a language's grammar of dates; an id, a path, a name or a
 *            count that has the shape: no meaning is judged
 *   search   search, ranking, typeahead, dedupe of an index
 *   shown    how a text is cut or laid out on screen; nothing is hidden, refused or filed by it
 *   same     one stored value compared with itself after a write or a resend (never "do these say the same?"); and a question with no
 *            id on one side, asked again in its very words (same-ask.ts askedInWords): anything else is two questions, and both show;
 *            and which message the words of a card stored before they named it are (src/core/org/which-message-words.ts): the old rule in one
 *            file, asked once by the write or the start that names them, never by a reader (tests/core/org/which-message-guard.test.ts)
 *   goes     a rule that judges meaning and is still here: it is being removed, and the list only gets shorter
 * Nothing new may go under `goes`. Who calls a comparison from another file is no-word-judging-calls-ratchet's.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { wordJudgesIn } from '../helpers/word-judge-scan.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const LIST = path.join(ROOT, 'tests/setup/word-judges.json')
const REASONS = ['safety', 'format', 'search', 'shown', 'same', 'goes'] as const
type Reason = typeof REASONS[number]
const listed = JSON.parse(fs.readFileSync(LIST, 'utf8')) as Record<Reason, string[]>
/** How many rules that judge meaning are left. It only goes down: lower it with each one removed. */
const GOES_MAX = 96

const found = new Map<string, string>()
let read = 0
for (const file of execFileSync('git', ['ls-files', 'src', 'web/src'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')) {
  if (!/\.tsx?$/.test(file) || /\.test\.|\.d\.ts$/.test(file)) continue
  const full = path.join(ROOT, file)
  if (!fs.existsSync(full)) continue
  // The scan is half a minute of one process: the event loop gets a turn, or the runner takes the worker for hung.
  if (++read % 200 === 0) await new Promise((done) => setImmediate(done))
  for (const hit of wordJudgesIn(file, fs.readFileSync(full, 'utf8'))) {
    const key = `${file}#${hit.owner} ${hit.kind}`
    if (!found.has(key)) found.set(key, `${key} (line ${hit.line}): ${hit.code}`)
  }
}

describe('code never judges meaning from words', () => {
  const all = REASONS.flatMap((r) => listed[r])

  it('no new word list, length floor or likeness test', () => {
    const fresh = [...found].filter(([key]) => !all.includes(key)).map(([, said]) => said)
    expect(fresh, 'These look like a rule that judges what someone meant from the words. Let the AI write it in a field, '
      + 'check a record (an id, a state, a count) or drop the rule. A format, a search index, a safety gate: name it in '
      + 'tests/setup/word-judges.json under its reason.').toEqual([])
  })

  it('a rule that is gone leaves the list', () => {
    expect(all.filter((key) => !found.has(key))).toEqual([])
  })

  it('each place has one reason, and the rules still to go only get fewer', () => {
    expect(all.filter((key, i) => all.indexOf(key) !== i)).toEqual([])
    expect(listed.goes.length).toBeLessThanOrEqual(GOES_MAX)
  })

  // The Threads code reads what he wrote from records (a Request, its marks, what the agent said of it), never from a list of
  // his words: a thanks, an ok or a done is words like any others. A list of words under src/core/org that judges meaning (`goes`)
  // fails here. A format or a safety gate stays under its own reason.
  it('no code of Threads judges meaning by a list of words', () => {
    expect(listed.goes.filter((key) => key.startsWith('src/core/org/') && key.endsWith(' words'))).toEqual([])
  })

  it('the scan sees each shape, in any language, and leaves plain code alone', () => {
    const kinds = (code: string): string[] => wordJudgesIn('x.ts', code).map((h) => `${h.owner} ${h.kind}`)
    expect(kinds('const YES = /^(?:yes|ok|please)$/i')).toEqual(['YES words'])
    expect(kinds('const DONE = new Set(["\\u597d\\u7684", "\\u884c"])')).toEqual(['DONE words'])
    expect(kinds('const RE = new RegExp("\\\\u8c22\\\\u8c22")')).toEqual(['RE words'])
    expect(kinds('export function isAck(text: string) { return text.trim().length < 120 }')).toEqual(['isAck floor'])
    expect(kinds('const MIN = 10\nfunction ok(reason: string) { return reason.length >= MIN }')).toEqual(['ok floor'])
    expect(kinds('const again = (a: string, b: string) => norm(a) === norm(b)')).toEqual(['again same'])
    expect(kinds('const CUT_MIN = 40\nconst long = (w: string) => w.length >= CUT_MIN')).toEqual(['long floor'])
    // A folded text looked up in another is the same guess as two compared whole.
    expect(kinds('const says = (a: string, b: string) => flat(a).includes(flat(b))')).toEqual(['says same'])
    expect(kinds('const told = (a: string) => said.has(norm(a)) || norm(a) === last')).toEqual(['told same', 'told same'])
    // Under a name of its own in the file, too.
    expect(kinds('const said = (t: string) => flat(ownPart(t))\nconst held = (a: string, b: string) => said(a) === said(b)')).toEqual(['held same'])
    // A list over several lines, one written as a string, and one in an array.
    expect(kinds('const STOP = new Set([\n  "the",\n  "please",\n])')).toEqual(['STOP words'])
    expect(kinds('const STOP = new Set("the and please".split(" "))')).toEqual(['STOP words'])
    expect(kinds('const FILLER = [\n  "to me", // a comment\n  "that",\n]')).toEqual(['FILLER words'])
    // No meaning: a host, a literal of the code, a buffer filled to its cap, an error code with its flag.
    expect(kinds('const same = normalizeHost(a) === normalizeHost(b); const none = norm(a) === ""; if (body.length < 400) body += more; const GONE = /ENOENT|no such file/i')).toEqual([])
    expect(kinds('const PHASES = new Set(["todo", "working", "done"]); const cut = (text: string) => text.length > 400; const eq = a.id === b.id')).toEqual([])
  })
})
