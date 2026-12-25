/**
 * Guard, the class "his reading time of a summary judged on other words than the card's"
 * (2026-12-07: the clients were sent the summary with its earlier note apart and timed his reading on
 * the summary alone; src/core/org/thread-view.ts summaryReadText is the one rule for both shapes. The
 * review of the same day: the settle verdict judged the summary unread on those words, then looked for
 * his message after it with `reply`, a note cut to about 400 characters, and closed the card).
 *
 * Read from the source (tests/helpers/send-call-scan.ts, literals read by source-literals.ts): the
 * reading-time functions are readMsFor and every function that only passes its own parameter on to
 * one of them as the words timed (readAfter, thread-reacted.ts reactedSince, and any new one), found from
 * the source, not named here. Every call of them in the view, the server's org code and the web is
 * listed by the function it is written in, with what it times; one that times a summary passes
 * summaryReadText's words, never `reply` or a text of its own. A new caller fails until it is listed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { propOf, sendCalls, topLevel, type SendCall } from '../../helpers/send-call-scan.js'
import { blankComments } from '../../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}

/** The parameter names of `function name(...)` in `src`, in order; none when it is not declared there. */
function paramsOf(src: string, name: string): string[] {
  const s = blankComments(src)
  const m = new RegExp(`function\\s+${name}\\s*(?:<[^>]*>)?\\s*\\(`).exec(s)
  if (!m) return []
  const open = m.index + m[0].length - 1
  let depth = 0
  let end = open
  for (; end < s.length; end++) { if (s[end] === '(') depth++; else if (s[end] === ')' && --depth === 0) break }
  return topLevel(s.slice(open + 1, end)).map((p) => p.match(/^(?:\.\.\.)?\s*(\w+)/)?.[1] ?? '')
}

/** The words a call times: its words argument, or that argument's `text` when it is an object. */
const wordsOf = (c: SendCall, at: number): string => { const a = c.args[at] ?? ''; return propOf(a, 'text') ?? a.trim() }

/**
 * Every reading-time function, by the index of the argument whose words it times: readMsFor, then each
 * function whose call of one of them times words that are its own parameter (`p` or `p.text`), to
 * no new one. Their calls in `files`, each with whether it is such a pass-through.
 */
function readingCalls(files: ReadonlyArray<{ file: string; src: string }>): { names: Map<string, number>; calls: Array<SendCall & { name: string; words: string; passes: boolean }> } {
  const names = new Map<string, number>([['readMsFor', 0]])
  let grew = true
  while (grew) {
    grew = false
    for (const { file, src } of files) for (const [name, at] of [...names]) for (const c of sendCalls(file, src, name)) {
      if (!c.inside || names.has(c.inside)) continue
      const p = paramsOf(src, c.inside).findIndex((x) => !!x && new RegExp(`^${x}(?:\\.text)?$`).test(wordsOf(c, at)))
      if (p >= 0) { names.set(c.inside, p); grew = true }
    }
  }
  const calls = files.flatMap(({ file, src }) => [...names].flatMap(([name, at]) => sendCalls(file, src, name).map((c) => {
    const words = wordsOf(c, at)
    const own = c.inside && names.has(c.inside) ? paramsOf(src, c.inside) : []
    return { ...c, name, words, passes: own.some((x) => !!x && new RegExp(`^${x}(?:\\.text)?$`).test(words)) }
  })))
  return { names, calls }
}

/** `file > function`: how many reading-time calls, and what each times. */
const LISTED: Record<string, [number, string]> = {
  'src/core/org/thread-view.ts > readAfter': [1, 'the pass-through itself: the reading time of the words it is given'],
  'src/core/org/thread-view.ts > exchangesOfNow': [3, 'the first post and an answer, each its own words, against his reaction or a message after them'],
  'src/core/org/thread-view.ts > summaryUnreadNow': [1, 'the summary: summaryReadText'],
  'src/core/org/thread-view.ts > joinedNoteUnread': [1, 'a result a merge put under the summary, its own words, since the merge'],
  'src/core/org/thread-settle.ts > answerUnseen': [1, 'the summary: summaryReadText'],
  'src/core/org/thread-settle.ts > settleVerdict': [1, 'the summary: summaryReadText'],
  'src/core/org/thread-goes-on.ts > goesOnFrom': [2, 'the box his chat words go on from, its own words; the summary: summaryReadText'],
  'src/core/org/thread-reacted.ts > reactedSince': [1, 'the pass-through: a word of the node its caller gives, against his last reaction'],
  'src/core/org/thread-capture.ts > threadsTidyOf': [1, 'an answer or a first post waiting on him'],
  'src/core/org/thread-agent-files.ts > reactionHomeClear': [1, 'the node\'s newest word on a card (a first post, an answer, or the summary through summaryReadText), against his last reaction'],
  'src/core/org/threads-model.ts > recordReaction': [1, 'answers his reaction read'],
  'src/core/org/threads-model.ts > checkClose': [3, 'the node\'s word before his plain reaction (an answer or a first post), and the first post and last answer a close needs read'],
  'src/core/org/threads-model.ts > knownThrough': [1, 'each answer a known mark covers'],
  'src/core/org/threads-model.ts > updateThread': [2, 'answers a known mark reads, and the answers an acknowledge covers'],
  'src/core/org/threads-store.ts > barredFor': [1, 'one stored reply by its own words, which carry no earlier note (thread-requests-replies.ts withoutNote)'],
  'web/src/components/org/thread-box-seen.ts > useBoxSeen': [1, 'holding words seen on screen, not the summary: a box of the card and one time he asked in a Request'],
}

/** A call that times a summary on words of its own: the reply, its note, a "summary", but not summaryReadText's. */
const timesItsOwn = (c: { text: string; words: string; passes: boolean }) =>
  !c.passes && /\breply\b|replyEarlier|summary/i.test(c.text) && !/^summaryReadText\(/.test(c.words)
  && !/^(?:o|answer|word|before|m\.answer|seen\?\.text|word\.text)$/.test(c.words)

describe('his reading time of a summary goes through summaryReadText', () => {
  const files = [...walk('src/core/org'), ...walk('src/web'), ...walk('web/src')]
    .filter((f) => !/browser-v1\.ts$|host-exec\.ts$/.test(f))
    .map((file) => ({ file, src: fs.readFileSync(path.join(ROOT, file), 'utf8') }))
  const { names, calls } = readingCalls(files)

  it('the reading-time functions are found from the source: readMsFor and every pass-through to it', () => {
    expect(Object.fromEntries(names)).toEqual({ readMsFor: 0, readAfter: 0, reactedSince: 1 })
  })

  it('every reading-time call is listed by where it is written', () => {
    const found: Record<string, number> = {}
    for (const c of calls) {
      const key = `${c.file} > ${c.inside ?? '<top>'}`
      found[key] = (found[key] ?? 0) + 1
    }
    expect(found, 'a new reading-time call: list it with what it times; a summary\'s goes through summaryReadText').toEqual(Object.fromEntries(Object.entries(LISTED).map(([k, [n]]) => [k, n])))
  })

  it('the scan finds a new pass-through and catches a summary timed on its reply through it', () => {
    const src = [
      'function readMsFor(text) { return text.length }',
      'function timeIt(word, his) { return readMsFor(word.text) < his }',
      'function wroteSince(his, sid, word) { return his.find((h) => timeIt(word, h.at)) }',
      'function judge(t) { return wroteSince(his, sid, { at: s, text: t.reply }) && wroteSince(his, sid, { at: s, text: summaryReadText(t) }) }',
    ].join('\n')
    const r = readingCalls([{ file: 'x.ts', src }])
    expect(Object.fromEntries(r.names)).toEqual({ readMsFor: 0, timeIt: 0, wroteSince: 2 })
    expect(r.calls.filter((c) => c.inside === 'judge').map(timesItsOwn)).toEqual([true, false])
    expect(r.calls.filter((c) => c.passes).map((c) => c.inside)).toEqual(['timeIt', 'wroteSince'])
  })

  it('a call that times a summary names summaryReadText, never the reply or words of its own', () => {
    const bad = calls.filter(timesItsOwn).map((c) => `${c.file}:${c.line} ${c.words}`)
    expect(bad).toEqual([])
    expect(calls.filter((c) => /^summaryReadText\(/.test(c.words)).length).toBe(4)
  })
})
