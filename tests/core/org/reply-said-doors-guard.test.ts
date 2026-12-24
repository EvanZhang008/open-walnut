/**
 * Class guard (experiment threads_reply_said; src/core/org/reply-said.ts): every write a card line
 * makes hands the store the line's word on its reply (WriteOpts.said), so no door files a line's words
 * by the length guess while another files them by the line (plan risk c: a door that does not pass
 * it). Read from the source: each store call and each door into the store in the files that write a
 * turn's lines (reply-card.ts, reply-card-decision.ts, reply-part-answers.ts) passes `said`, or is a
 * read, or an exception below with its reason. A new call with neither fails this test; so does an
 * exception no file calls any more. Each call that hands the word also hands `saidOut`, the list the
 * store puts the places it refused in, and so does each call of a line's decision or close door
 * (reply-card.ts, reply-card-stop.ts): a refused place is always told (review of stage 3b, M2: the
 * Stop check's own writes told none).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ORG = path.join(process.cwd(), 'src', 'core', 'org')
const FILES = ['reply-card.ts', 'reply-card-merged.ts', 'reply-card-decision.ts', 'reply-part-answers.ts', 'card-line-below.ts'] as const

/** Store calls that write nothing. */
const READS = new Set(['readThreads'])
/** Calls that need no word, and why. */
const EXEMPT: Readonly<Record<string, string>> = {
  mergeThread: 'a merge is a move write (WriteOpts.move): the requests layer files no reply in it',
  openNodeThread: 'opens a new decision as its own thread: a decision is always the rule\'s kind (reply-said.ts kindSaid)',
  openNodeThreadChecks: 'the checks of that open: it writes nothing',
}
/** How a call hands the word: the lines' words (reply-card.ts), a line's own ({ said }), the caller's (x.said). Never a bare `said`: reply-card.ts names its line outcomes so. */
const HANDS_SAID = /\bsaidLines\b|\{\s*said\s*[,}]|\bx\.said\b/
/** How a call hands the list its refused places go to. */
const HANDS_OUT = /\bsaidOut\b/
/** A line's own doors, which build its word themselves, and the files that call them. */
const LINE_DOORS = ['applyNeedsCard', 'applyCloseCard'] as const
const LINE_DOOR_FILES = ['reply-card.ts', 'reply-card-stop.ts', 'reply-held-decision.ts'] as const
/** A door whose out object carries the list (its line outcomes and refused places in one), by how the file builds that object. */
const OUT_IN_OBJECT: Readonly<Record<string, RegExp>> = { applyThreadLines: /const said: [^\n]*= \{ said: saidOut \};/ }
/** Doors into the store that are no `store.` call. */
const DOORS = ['applyThreadLines', 'filePartAnswers', 'setThreadAnswers', 'writeOwnThreads', 'patchThread'] as const

/** The argument text of the call whose "(" is at `open`. */
function argsAt(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  throw new Error(`unclosed call at ${open}`)
}

interface Call { file: string; name: string; args: string }
function calls(): Call[] {
  const out: Call[] = []
  for (const file of FILES) {
    const src = fs.readFileSync(path.join(ORG, file), 'utf8')
    const pattern = new RegExp(`(?:\\bstore\\.(\\w+)|[.\\s(](${DOORS.join('|')}))\\(`, 'g')
    for (const m of src.matchAll(pattern)) {
      const name = m[1] ?? m[2]!
      // A declaration or a type position, never a call.
      const before = src.slice(Math.max(0, m.index - 20), m.index + 1)
      if (/function\s*$|typeof\s+import\(.*$/.test(before) || src.slice(m.index - 30, m.index).includes('typeof import(')) continue
      out.push({ file, name, args: argsAt(src, m.index + m[0].length - 1) })
    }
  }
  return out
}

describe('every write a card line makes hands the store its word', () => {
  const all = calls()

  it('finds the doors (the scan reads what it should)', () => {
    const names = new Set(all.map((c) => `${c.file}:${c.name}`))
    for (const want of ['reply-card.ts:applyThreadLines', 'reply-card.ts:filePartAnswers', 'reply-card.ts:patchThread', 'reply-card-decision.ts:patchThread', 'reply-part-answers.ts:setThreadAnswers']) expect(names, want).toContain(want)
  })

  it.each(FILES)('%s: each call passes said, is a read, or is an exception with its reason', (file) => {
    const bad = all.filter((c) => c.file === file && !READS.has(c.name) && !(c.name in EXEMPT) && !HANDS_SAID.test(c.args))
    expect(bad.map((c) => `${c.name}(${c.args.replace(/\s+/g, ' ').slice(0, 120)})`)).toEqual([])
  })

  it.each(FILES)('%s: each call that hands the word hands the list of its refused places too', (file) => {
    const src = fs.readFileSync(path.join(ORG, file), 'utf8')
    const bad = all.filter((c) => c.file === file && HANDS_SAID.test(c.args) && !HANDS_OUT.test(c.args) && !OUT_IN_OBJECT[c.name]?.test(src))
    expect(bad.map((c) => `${c.name}(${c.args.replace(/\s+/g, ' ').slice(0, 120)})`)).toEqual([])
  })

  it.each(LINE_DOOR_FILES)('%s: each call of a line\'s decision or close door hands the list of its refused places', (file) => {
    const src = fs.readFileSync(path.join(ORG, file), 'utf8')
    const found = [...src.matchAll(new RegExp(`\\b(${LINE_DOORS.join('|')})\\(`, 'g'))].filter((m) => !/function\s*$/.test(src.slice(Math.max(0, m.index - 20), m.index)))
    expect(found.length, file).toBeGreaterThan(0)
    const bad = found.map((m) => `${m[1]}(${argsAt(src, m.index + m[0].length - 1)})`).filter((c) => !HANDS_OUT.test(c))
    expect(bad).toEqual([])
  })

  it('every exception is still called somewhere', () => {
    for (const name of Object.keys(EXEMPT)) expect(all.some((c) => c.name === name), name).toBe(true)
  })
})
