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
  recent: 'right after his previous message: a question too (no own question), marked home recent',
  reaction: 'a bare reaction or act on the newest answer: unchanged, no home',
  homed: 'switch only: his quote of the node\'s words (quote) or right after its answer (answered)',
}

/** Each return, by its words, and what the switch does there. */
const RETURNS: Array<[snippet: string, does: string]> = [
  ['return { file, thread: t, message: seen, created: false, duplicate: true };', 'the same send again: unchanged'],
  ['return { file: replace(file, next, next.updatedAt), thread: next, message, created: false, duplicate: false };', 'late on a named closed thread: unchanged'],
  ['...(joined ? { joined } : {}), ...(joined === \'recent\' && home ? { home } : {}) };\n    }', 'late on its home: the join mark carries the home'],
  ['joined: \'reaction\' };', 'a bare reaction: unchanged'],
  ['message: acted, created: false, duplicate: false };', 'his act on the named card: unchanged'],
  ['joined: \'recent\', ...(home ? { home } : {}) };', 'recent: home recent with the switch'],
  ['joined: \'recent\', home };', 'quote or answered: switch only, the node\'s turn again'],
  ['...(joined === \'recent\' && home ? { home } : {}) };\n  }', 'the general path (a decision answered by a recent message): the join mark carries the home'],
  ['created: true, duplicate: false };', 'a new thread: titled never by his quote with the switch (quotedTitle, fallbackTitle quoteOff)'],
]

describe('fileMessage: every chat home is listed with what threads_matter_home does', () => {
  it('the homes his message can take, in order', () => {
    const line = /const target = ([^;]+);/.exec(body())
    expect(line, 'fileMessage has one target line').not.toBeNull()
    expect(line![1]!.split('??').map((s) => s.trim())).toEqual(Object.keys(HOMES))
  })

  it('each return is listed', () => {
    const b = body()
    const found = b.split('\n').filter((l) => /\breturn \{/.test(l)).length
    expect(found, 'a return was added or removed in fileMessage: list it in RETURNS with what the switch does').toBe(RETURNS.length)
    for (const [snippet, does] of RETURNS) expect(b.includes(snippet), `${does}: ${snippet}`).toBe(true)
  })

  it('the question rule steps aside only with the switch', () => {
    expect(body()).toContain('const ownQuestion = !homeOn && ')
  })
})
