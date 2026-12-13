/**
 * Every way fileMessage (src/core/org/threads-model.ts) files his chat message, listed with what
 * threads_matter_home does there (src/core/org/thread-matter-home.ts). Read from the source: the
 * homes a message without a named thread can take (the `target` line), and each `return` of the
 * function. A new branch fails here until it is listed with what the switch does to it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8')

/** fileMessage's body, from its head to the first closing brace at the start of a line. */
function body(): string {
  const start = SRC.indexOf('export function fileMessage(')
  expect(start).toBeGreaterThan(0)
  const end = SRC.indexOf('\n}\n', start)
  return SRC.slice(start, end)
}

/** The homes, in the order they are tried, and what the switch does to each. */
const HOMES: Record<string, string> = {
  named: 'he named the thread (Follow up, letter, card answer): unchanged',
  recent: 'right after his previous message: a question too (no own question), never a question to a card waiting on his decision; marked home recent',
  reaction: 'a bare reaction or act on the newest answer: unchanged, no home',
  homed: 'switch only: his quote of the node\'s words (quote) or right after its answer (answered)',
}

/** Each return, by its words, and what the switch does there. */
const RETURNS: Array<[snippet: string, does: string]> = [
  ['return { file, thread: t, message: seen, created: false, duplicate: true };', 'the same send again: unchanged'],
  ['return { file: replace(file, next, next.updatedAt), thread: next, message, created: false, duplicate: false };', 'late on a named closed thread: unchanged'],
  ['...(joined ? { joined } : {}), ...(joined === \'recent\' && home ? { home } : {}) };', 'late on its home: the join mark carries the home'],
  ['joined: \'reaction\' };', 'a bare reaction: unchanged'],
  ['message: acted, created: false, duplicate: false };', 'his act on the named card: unchanged'],
  ['joined: \'recent\', ...(home ? { home } : {}) };', 'recent, not his request: home recent with the switch, the card keeps its state'],
  ['joined: \'recent\', home };', 'his request (a quote, right after an answer, or a question by any rule): switch only, the node\'s turn again'],
  ['duplicate: false, ...(joined ? { joined } : {}) };', 'the general path (his plain answer to a decision by a recent message): unchanged, no home'],
  ['created: true, duplicate: false };', 'a new thread: titled never by his quote with the switch (quotedTitle, fallbackTitle quoteOff)'],
]

/** Each `return` statement of a body, from the keyword to its end (the next `;` at the end of a line). */
function returns(b: string): string[] {
  return [...b.matchAll(/\breturn\b[\s\S]*?;(?=[ \t]*(?:\n|$))/g)].map((m) => m[0])
}

describe('fileMessage: every chat home is listed with what threads_matter_home does', () => {
  it('the homes his message can take, in order', () => {
    const line = /const target = ([^;]+);/.exec(body())
    expect(line, 'fileMessage has one target line').not.toBeNull()
    expect(line![1]!.split('??').map((s) => s.trim())).toEqual(Object.keys(HOMES))
  })

  it('each return is listed, once', () => {
    const b = body()
    // Every return statement, whatever it returns (an object, a helper's result, a variable): review step 2a r1, m2.
    const found = returns(b)
    expect(found.length, 'a return was added or removed in fileMessage: list it in RETURNS with what the switch does').toBe(RETURNS.length)
    for (const [snippet, does] of RETURNS) {
      // Exactly one return holds each snippet: a copied branch does not pass as the one listed.
      expect(found.filter((r) => r.includes(snippet)).length, `${does}: ${snippet}`).toBe(1)
    }
  })

  it('the return count sees a return of a helper\'s result too', () => {
    const b = 'function f() {\n  if (a) return { x: 1 };\n  if (b) return other(file, input);\n  return { y: 2 };\n}\n'
    expect(returns(b)).toHaveLength(3)
  })

  it('the question rule steps aside only with the switch', () => {
    expect(body()).toContain('const ownQuestion = !homeOn && ')
  })
})
