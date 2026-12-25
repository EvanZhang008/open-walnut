/**
 * Guard: what `done` and `needs="nothing"` mean on a card line is said to a node in one place for the
 * rules (thread-rules.ts LINE_FACTS) and one for the status question (status-threads.ts, from
 * thread-done-kind.ts DONE_KINDS_CLAUSE). A done line asks him to read and one with needs="nothing"
 * does not, so a node that read another meaning would hide a result from him (2026-11-30 review).
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { STATUS_LINE_WORDS } from '../../../src/lib/card-line-words.js'
import { DONE_KINDS_CLAUSE } from '../../../src/core/org/thread-done-kind.js'
import { LINE_FACTS } from '../../../src/core/org/thread-rules.js'
import { THREADS_RULE_FORMS } from '../../../src/core/sessions/session-context.js'
import { listForQuestion, threadQuestionBlock } from '../../../src/core/sessions/status-threads.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { emptyThreads, fileMessage, type OrgThread } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')
/** The done state defined to a node in the words that hid a result: "done: finished", "done (finished)". */
const OLD_DONE = /done(?::| \()\s*finished/

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? sources(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}

/** The node-facing strings of a file as one text: its literals joined the way `+` joins them. */
const literals = (src: string): string => src.replace(/'\s*\+\s*'|'\s*\+\s*`|`\s*\+\s*'|`\s*\+\s*`/g, '')

afterEach(() => { setThreadsKept(false) })

describe('what done means is said to a node one way', () => {
  it('no file defines it as finished and nothing more', () => {
    const files = sources(path.join(ROOT, 'src'))
    expect(files.length).toBeGreaterThan(100)
    // Words for the user, never a node's prompt: the switch's own description in Settings.
    const said = files.map((f) => path.relative(ROOT, f)).filter((f) => f !== 'src/core/experimental.ts')
    expect(said.filter((f) => OLD_DONE.test(literals(fs.readFileSync(path.join(ROOT, f), 'utf8'))))).toEqual([])
  })

  it('every form of the Threads rules says it once', () => {
    for (const [name, text] of Object.entries(THREADS_RULE_FORMS)) expect(text.split(LINE_FACTS).length, name).toBe(2)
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
