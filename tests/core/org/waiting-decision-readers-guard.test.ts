/**
 * "What does this card ask him" has one answer, src/core/org/kept-served.ts (2026-12-27: a card kept a decision while its
 * agent answered something else there, and a task that waited on it, and the card's own Needs you, said that answer as the
 * question). So a file that takes the question off a card itself fails here:
 *  - it reads the card's stored words as a question (threadAskText), or falls from the card's `ask` to its `reply` or title;
 *  - outside src/core/org, it reads a card's `ask`, `options` or `needsAt` at all.
 * Read from the source. A listed file does not say what waits on him: the reason stands beside it.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { sitesIn, sourceFiles } from '../../helpers/source-sites.js'
import { asStored } from '../../helpers/as-stored.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const CARD = String.raw`(?<![\w$.])(?:t|th|thread|card|row|asking|top|cur|\w+\.(?:thread|card|t))[?!]?\.`
const WORDS = /\bthreadAskText\b/
const FALLS = new RegExp(`${CARD}ask\\b[^;,]*(?:\\|\\||\\?\\?)[^;,]*\\.(?:reply|title)\\b`)
const FIELD = new RegExp(`${CARD}(?:ask|options|needsAt)\\b(?!\\s*=[^=])`)

export function questionReads(rel: string, source: string): number {
  if (!/OrgThread|ThreadLike|ReflectionThread/.test(source)) return 0
  return sitesIn(rel, asStored(source), (code) => !code.startsWith('import ') && (WORDS.test(code) || FALLS.test(code) || (!rel.startsWith('src/core/org/') && FIELD.test(code)))).length
}

const LISTED: Readonly<Record<string, readonly [number, string]>> = {
  'src/core/org/kept-served.ts': [1, 'the one answer'],
  'src/core/org/thread-view.ts': [1, 'threadAskText itself: the words of a card as stored'],
  // Each question as its card asks it (askingCard, decisionsAsked), compared or keyed.
  'src/core/org/ask-alike.ts': [1, 'one question compared with another'],
  'src/core/org/asked-answer.ts': [2, 'every question a card asks, each apart, to end the one his chat words answer; read only while the card itself asks'],
  'src/core/org/card-answer-thread.ts': [1, 'every question a card asks, against the one his words quote'],
  'src/core/org/card-pointer.ts': [1, 'the words of one question of a card, waiting or over'],
  'src/core/sessions/standing-follow.ts': [1, 'the card as it asks (askingCard)'],
  // Two questions of one card, or one his reply ended.
  'src/core/org/asked-answer.ts': [2, 'every decision that waits on one card, named to the agent by its id'],
  'src/core/org/card-decision.ts': [2, 'each question a card asks, and those his reply ended'],
  'src/core/org/thread-popup-rules.ts': [1, 'the question before a write, against the one after'],
  'src/core/org/thread-task-ask.ts': [2, 'a card in needs, against what a task it names asks'],
  // A card in needs, or the item it holds.
  'src/core/org/held-over.ts': [1, 'whether a write called new changed what the card asks'],
  'src/core/org/thread-merge-way.ts': [1, 'the question of a card in needs, for a merge'],
  // No question is said.
  'src/core/ask-repeat.ts': [2, 'a card he answered, named by a question that repeats it: whether his answer is newer than its question, and what he answered'],
  'src/core/org/threads-model.ts': [1, 'whether a write words the card anew'],
  'src/core/sessions/card-answered.ts': [1, 'a time alone'],
  'src/core/sessions/settled-asks.ts': [1, 'what done looks like on a card an agent titled, beside its title on the line of an older message'],
  'src/ops/org-answer-shapes.ts': [3, 'the question asked in another task, the one his unanswered words came on (ask_replied), and the card\'s own choices beside waitingDecision'],
}

it('only the listed files read a card\'s stored words as a question', () => {
  const found = new Map<string, number>()
  for (const p of sourceFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, p), n = questionReads(rel, readFileSync(p, 'utf8'))
    if (n) found.set(rel, n)
  }
  const off = [...new Set([...found.keys(), ...Object.keys(LISTED)])].filter((rel) => (found.get(rel) ?? 0) !== (LISTED[rel]?.[0] ?? 0))
    .map((rel) => `${rel}: ${found.get(rel) ?? 0} reads, ${LISTED[rel]?.[0] ?? 0} listed. What a card asks him is waitingDecision or askingCard (src/core/org/kept-served.ts)`)
  expect(off).toEqual([])
})

it('a planted reader is seen', () => {
  const file = (body: string) => `import type { OrgThread } from '../org/threads-model.js'\nexport function says(t: OrgThread) {\n  ${body}\n}\n`
  for (const body of ['return threadAskText(t)', 'return t.ask ?? t.reply', 'return t.ask?.trim() || t.title']) expect(questionReads('src/core/org/planted.ts', file(body)), body).toBe(1)
  for (const body of ['return t.ask', 'return t.options?.length', 'return t.needsAt']) expect(questionReads('src/core/sessions/planted.ts', file(body)), body).toBe(1)
  expect(questionReads('src/core/sessions/planted.ts', file('return waitingDecision(t)?.ask'))).toBe(0)
})
