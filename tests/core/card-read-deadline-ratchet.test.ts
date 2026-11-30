/**
 * Ratchet: a route whose write waits on a model read runs under its caller's deadline
 * (src/lib/answer-by.ts withCallerAnswerBy), so the read lets go before the caller stops waiting
 * (src/core/fast-model-call.ts fitToCaller). 2026-11-30: three thread_create calls in a row were
 * given up by their caller at 10 s while the same-ask meaning read and the whole-card read ran to
 * their own caps inside them.
 *
 * Enumerated from the source: every route file under src/web/ that imports one of the doors of a
 * card that asks the user (DOORS) is listed in WRAPPED, with the code that proves its handlers run
 * under the scope, or in EXEMPT with why it needs none. A new route file importing a door fails here.
 *
 * What it cannot see: a route that reaches a door through another module (an import chain longer
 * than one step), and a handler of a listed file that its wrapper does not cover. A read made
 * outside any scope (a turn-end check, a background job) has no caller to outlast, so it is not
 * checked here; the one read built to outlive its request says so (`outlivesCaller`).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Code without comments, so a mention in a doc line is no call. */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** The modules a card that asks the user goes through, each waiting on a model read before its write. */
const DOORS = [
  'core/org/threads-store', // thread_create, thread_update: the same-ask meaning read and the whole-card read
  'core/sessions/report-set', // task_report_set: the report's ask
  'core/human-inbox/letter-ops', // a decision letter (user-kind-letter.ts)
  'core/human-inbox/user-kind-letter',
  'core/boards/choice-same-ask', // a new Board choice
  'core/same-ask-tree', // refuseSameAsk, which makes the meaning read
  'core/same-ask-meaning',
  'core/org/card-whole',
]
const doorImport = new RegExp(`(?:\\.\\./)+(?:${DOORS.map((d) => d.replace(/[/-]/g, (c) => `\\${c}`)).join('|')})\\.js`)

/** Route files whose handlers run under the scope, and the code that shows it. */
const WRAPPED: Record<string, RegExp> = {
  'src/web/routes/org-threads-v1.ts': /function route\(fn[^\n]*\) \{\s*return \(req: Request, res: Response\) => \{\s*withCallerAnswerBy\(req\.headers, \(\) => fn\(req, res\)\)/,
  'src/web/routes/board-v1.ts': /export function route\(fn: Handler\) \{[\s\S]{0,200}?await withCallerAnswerBy\(req\.headers, \(\) => fn\(req, res\)\)/,
  'src/web/routes/human-inbox-v1.ts': /async function guard\(\s*req: Request,[\s\S]*?withCallerAnswerBy\(req\.headers, fn\)/,
  'src/web/routes/task-v1.ts': /withCallerAnswerBy\(req\.headers, \(\) => setTaskReport\(/,
}
/** Route files that import a door's module for something that waits on no read, and why. */
const EXEMPT: Record<string, string> = {
  'src/web/routes/human-inbox-takeover.ts': 'buildLetterDeliveryText only formats a letter for delivery; no model read',
}

function routeFiles(dir = 'src/web'): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? routeFiles(rel) : /\.tsx?$/.test(e.name) ? [rel] : []
  })
}

describe('a route that waits on a card read runs under its caller\'s deadline', () => {
  it('every route file importing a door is wrapped, or listed with why it needs no scope', () => {
    const found = routeFiles().filter((f) => doorImport.test(code(f))).sort()
    expect(found, 'a new route reaches a card read: run its handler in withCallerAnswerBy (lib/answer-by.ts) and list it in WRAPPED, or say in EXEMPT why it waits on no read')
      .toEqual([...Object.keys(WRAPPED), ...Object.keys(EXEMPT)].sort())
    for (const [f, proof] of Object.entries(WRAPPED)) expect(code(f), f).toMatch(proof)
  })

  it('the executor sends its own deadline on every call, and the reads honour it', () => {
    expect(code('src/ops/executor.ts')).toMatch(/\.\.\.answerByHeader\(Date\.now\(\) \+ timeoutMs\)/)
    const fast = code('src/core/fast-model-call.ts')
    expect(fast).toMatch(/const budget = c\.outlivesCaller \? channel : fitToCaller\(channel\);\s*if \(budget === null\) throw new FastCallTimeoutError\(\);/)
    expect(code('src/core/org/thread-audit-call.ts')).toMatch(/const cap = fitToCaller\(c\.capMs \?\? Infinity\);\s*if \(cap === null\)/)
  })

  it('only the Done check\'s read outlives its caller', () => {
    const outlives = routeFiles('src').filter((f) => /\boutlivesCaller: true\b/.test(code(f)))
    expect(outlives, 'a read that ignores its caller\'s deadline: say here why it is built to outlive its request').toEqual(['src/core/org/done-has-result.ts'])
  })
})
