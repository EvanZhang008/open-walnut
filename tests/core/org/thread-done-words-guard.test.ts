/**
 * Guard: every text that tells a node what its line's states mean says the two finished kinds with
 * threads_close_settled on (src/core/org/thread-done-kind.ts withDoneKinds): `answered` when the
 * result is in and he has something to read or verify, `done` when it is finished and nothing is
 * for him to look at. A done line counts for nothing and closes a day later, so a node that did not
 * hear the new meaning would hide a result from him (2026-11-30 review). Off, every text is byte for
 * byte as before.
 *
 * The texts are enumerated from the source: every file under src/ that defines the done state to a
 * node ("done: finished" or "done (finished") must be one whose texts reach the node through
 * withDoneKinds, and each definition in it must be one withDoneKinds rewrites. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { STATUS_LINE_WORDS } from '../../../src/lib/card-line-words.js'
import { DONE_KINDS_CLAUSE, withDoneKinds } from '../../../src/core/org/thread-done-kind.js'
import { THREADS_RULE_VARIANTS, THREADS_RULE_VARIANTS_KINDS } from '../../../src/core/sessions/session-context.js'
import { listForQuestion, threadQuestionBlock } from '../../../src/core/sessions/status-threads.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setSettle } from '../../../src/core/org/thread-settle.js'
import { emptyThreads, fileMessage, type OrgThread } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')
// A definition of the done state as a node reads it, and the files whose texts go through withDoneKinds.
const DEFINES_DONE = /done(?::| \()\s*finished/g
const ROUTED = ['src/core/org/thread-rules.ts', 'src/core/sessions/status-threads.ts', 'src/core/org/thread-done-kind.ts']
// Words for the user, never a node's prompt: the switch's own description in Settings.
const FOR_HIM = ['src/core/experimental.ts']
const OLD = /done: finished\)|done \(finished\)|answered: the result he asked for is in;|answered \(the result he asked for is in\)/

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? sources(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}

/** The node-facing strings of a file as one text: its literals joined the way `+` joins them. */
const literals = (src: string): string => src.replace(/'\s*\+\s*'|'\s*\+\s*`|`\s*\+\s*'|`\s*\+\s*`/g, '')

const two = (text: string) => text.includes(`answered: ${DONE_KINDS_CLAUSE.answered}`) || text.includes(`answered (${DONE_KINDS_CLAUSE.answered})`)
const both = (text: string) => two(text) && text.includes(DONE_KINDS_CLAUSE.done)

afterEach(() => { setSettle(false); setThreadsKept(false) })

describe('a text naming the done state to a node says the two kinds with the switch on', () => {
  it('every file that defines done to a node is routed through withDoneKinds, and each definition is one it rewrites', () => {
    const unrouted: string[] = []
    const unrewritten: string[] = []
    for (const file of sources(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file)
      const text = literals(fs.readFileSync(file, 'utf8'))
      if (!text.match(DEFINES_DONE) || FOR_HIM.includes(rel)) continue
      if (!ROUTED.includes(rel)) { unrouted.push(rel); continue }
      if (rel.endsWith('thread-done-kind.ts')) continue
      // Each definition reads as the two kinds once rewritten.
      const left = withDoneKinds(text, true).match(new RegExp(`${DEFINES_DONE.source}(?! ${DONE_KINDS_CLAUSE.done.replace(/^finished /, '')})`, 'g'))
      if (left) unrewritten.push(`${rel}: ${left.length} left`)
    }
    expect(unrouted, 'a text that tells a node what done means: build it through withDoneKinds and list its file here').toEqual([])
    expect(unrewritten, 'a definition of done withDoneKinds does not rewrite: add it to DONE_DEFINITIONS').toEqual([])
  })

  it('every Threads rule variant says both kinds with the switch on, and is unchanged with it off', () => {
    for (const who of ['org', 'task'] as const) {
      for (const [mode, kinds] of Object.entries(THREADS_RULE_VARIANTS_KINDS[who])) {
        for (const [kind, text] of Object.entries(kinds as Record<string, string>)) {
          const off = (THREADS_RULE_VARIANTS[who] as Record<string, Record<string, string>>)[mode][kind]
          if (!off.match(DEFINES_DONE)) { expect(text, `${who}.${mode}.${kind}`).toBe(off); continue }
          expect(both(text), `${who}.${mode}.${kind}`).toBe(true)
          expect(text, `${who}.${mode}.${kind}`).not.toMatch(OLD)
          // Off: the earlier words, byte for byte.
          expect(withDoneKinds(off, false)).toBe(off)
          expect(off).toMatch(OLD)
        }
      }
    }
  })

  it('the status question says both kinds, in the words of the card line', () => {
    setThreadsKept(true)
    const one = fileMessage(emptyThreads('garden-lead'), { text: 'When do the tulips go in?', via: 'chat', at: '2026-11-30T08:00:00.000Z' })
    const t: OrgThread = { ...one.thread, state: 'working' }
    const file = { ...one.file, threads: [t] }
    const listed = listForQuestion(file, file.threads).listed
    const text = threadQuestionBlock(listed).block
    expect(text).toContain(`<${STATUS_LINE_WORDS}>`)
    expect(text).toContain(`done: ${DONE_KINDS_CLAUSE.answered}; done, nothing for him: ${DONE_KINDS_CLAUSE.nothing}`)
    expect(text).not.toMatch(/working|waiting|answered:/)
  })
})
