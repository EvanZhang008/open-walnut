/**
 * A test on the reply-card flow (tests/helpers/reply-card-flow.ts) that attaches an answer when his
 * Threads are read and then asserts his reaction to it (a seen claim, known, a close on his
 * reaction, a read mark) waits the answer's read time first, with the flow's own `readTime`.
 *
 * The leader stamps an answer when it files it (ThreadAnswer.filedAt) and a later message of his
 * counts as having read it only its read time after that stamp (thread-view.ts readAfter). On an
 * isolated server the attach happens on the read, moments before his next message, so a test with
 * no wait reads that message as no reaction (2026-12-05: thread-seen-check was red on main; three
 * tests of the same shape had been given the wait and this one, outside the land's set, had not).
 * A test of the flow is one that starts it (`startFlow(`): a test on a server of its own that borrows
 * one of the flow's helpers waits its read time its own way.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '../../e2e')
const ATTACHES = /answer\?\.text/
const REACTS = /seen="yes"|threads_seen|\.known\)\.toBeTruthy|known: ?'all'|how\)\.toBe\('acked'\)|(?:readAt|\.acted)\)\.toBe(Truthy|Defined)/
const WAITS = /\bawait readTime\(/
const ON_FLOW = /\bstartFlow\(/
/** A test file that runs on the flow's server (importing one of its helpers alone is not enough). */
const onFlow = (text: string): boolean => text.includes('helpers/reply-card-flow') && ON_FLOW.test(text)

/** A test file of the flow that attaches an answer on a read and asserts his reaction, with no read time waited. */
function missesReadTime(text: string): boolean {
  return onFlow(text) && ATTACHES.test(text) && REACTS.test(text) && !WAITS.test(text)
}

describe('his reaction to an answer attached on a read is asserted only after its read time', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.test.ts')).map((f) => ({ file: f, text: fs.readFileSync(path.join(DIR, f), 'utf8') }))

  it('finds the tests of this shape (the scan still matches)', () => {
    const shaped = files.filter(({ text }) => onFlow(text) && ATTACHES.test(text) && REACTS.test(text)).map(({ file }) => file)
    expect(shaped).toEqual(expect.arrayContaining(['reply-card-real-flow.test.ts', 'settle-seen-reaction.test.ts', 'reply-card-follow-up-read.test.ts']))
  })

  it('each of them waits with readTime', () => {
    expect(files.filter(({ text }) => missesReadTime(text)).map(({ file }) => file)).toEqual([])
  })

  it('no test of the flow keeps a read wait of its own beside the helper', () => {
    const own = files.filter(({ text }) => onFlow(text) && /const readTime\s*=/.test(text)).map(({ file }) => file)
    expect(own).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const head = "import { say, startFlow } from '../helpers/reply-card-flow.js'\nawait startFlow({ sid: SID })\n"
    const attach = "expect(threads.find((t) => t.id === id)?.messages[0].answer?.text).toBe(reply)\n"
    const claim = 'await turnEnds(rows, `Ok.\\n\\n<walnut-card thread="${id}" state="done" seen="yes"/>`)\n'
    expect(missesReadTime(head + attach + claim)).toBe(true)
    expect(missesReadTime(head + attach + '  await readTime(reply)\n' + claim)).toBe(false)
    expect(missesReadTime(head + attach)).toBe(false)
    // A test on its own server that borrows a helper of the flow is not one of them.
    const borrows = "import { filedUnderNow } from '../helpers/reply-card-flow.js'\n"
    expect(missesReadTime(borrows + attach + claim)).toBe(false)
  })
})
