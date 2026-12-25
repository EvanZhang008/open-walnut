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
 *
 * The other half: only a read something waits on is cut to its caller. Such a read carries a cap
 * (`capMs`); a read with none is background work that keeps its budget whichever request started
 * it (2026-11-30 review: a thread check started beside a write was cut to the caller's last
 * seconds, and that work was lost). Every file that makes a read is listed as WAITED_ON (each of
 * its reads carries a cap) or BACKGROUND (none does, with what bounds it): a new read fails here
 * until it is put in one. What this half cannot see: whether a BACKGROUND read is in fact awaited
 * by a write (its line says what bounds it; a reviewer checks that), and a read made through
 * another name.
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
  // A few lines may come first (the answer's own shaping: card-full-told.ts withoutFullTold), as in board-v1.ts.
  // A GET's handler runs in its read scope too (core/read-scope.ts), inside the deadline's.
  // The whole handler is `answer`, what shapes the answer included, and only `run` (that handler) is run.
  'src/web/routes/org-threads-v1.ts': /function route\(fn[^\n]*\) \{\s*return \(req: Request, res: Response\) => \{\s*const answer = async \(\) => \{(?:(?!\n {4}\})[\s\S])*?\n\s*await fn\(req, res\)\n\s*\}\n\s*const run = req\.method === 'GET' \? \(\) => withReadScope\(answer\) : answer\n\s*withCallerAnswerBy\(req\.headers, run\)/,
  'src/web/routes/board-v1.ts': /export function route\(fn: Handler\) \{[\s\S]{0,200}?await withCallerAnswerBy\(req\.headers, \(\) => fn\(req, res\)\)/,
  'src/web/routes/human-inbox-v1.ts': /async function guard\(\s*req: Request,[\s\S]*?withCallerAnswerBy\(req\.headers, fn, routeDeadlineMs\)/,
  'src/web/routes/task-v1.ts': /withCallerAnswerBy\(req\.headers, \(\) => setTaskReport\(/,
  // Every handler of the sweep's routes is wrapped by org-threads-v1.ts `route` (above): none is registered bare.
  'src/web/routes/org-threads-sweep-v1.ts': /import \{[^}]*\broute\b[^}]*\} from '\.\/org-threads-v1\.js'(?:(?!orgThreadsSweepV1Router\.\w+\('[^']+', (?!route\())[\s\S])*$/,
  // Compact: both handlers run in the threads routes' own `route` (its proof is the first entry above).
  // Organize: every handler runs in the threads routes' own `route`.
  // Message fields by id (threads_requests): its one handler runs in the threads routes' own `route`.
  'src/web/routes/thread-items-v1.ts': /import \{ callerOf, nodeTask, route \} from '\.\/org-threads-v1\.js'[\s\S]*\.post\('\/org\/thread-items', route\(async/,
  'src/web/routes/org-organize-v1.ts': /import \{ callerOf, nodeTask, route \} from '\.\/org-threads-v1\.js'[\s\S]*\.post\('\/org\/organize\/run', route\(async[\s\S]*\.post\('\/org\/organize\/merges\/apply', route\(async/,
  'src/web/routes/org-threads-compact-v1.ts': /import \{ callerOf, nodeTask, route \} from '\.\/org-threads-v1\.js'[\s\S]*\.post\('\/org\/threads-compact\/run', route\(async[\s\S]*\.post\('\/org\/threads-compact\/undo', route\(async/,
}
/** Route files that import a door's module for something that waits on no read, and why. */
const EXEMPT: Record<string, string> = {
  'src/web/routes/thread-refs-v1.ts': 'readThreads only, for where a thread id lives now, under its own 3 s deadline; it writes nothing and makes no model read',
  'src/web/routes/human-inbox-takeover.ts': 'buildLetterDeliveryText only formats a letter for delivery; no model read',
  'src/web/routes/card-seen-v1.ts': 'readThreads only, for the node\'s threads (a card\'s thread is the node\'s, and the thread a mark names now); it writes no thread and makes no model read (its handlers still run under org-threads-v1.ts route(), the caller\'s deadline)',
}

/** The helpers every read goes through: they pass a cap on, they make no read of their own. */
const READ_HELPERS = ['src/core/fast-model-call.ts', 'src/core/org/thread-audit-call.ts']
/** Files whose reads a write or an answer waits on: each carries a cap, so its caller's deadline cuts it. */
const WAITED_ON = [
  'src/core/org/card-whole.ts', // the whole-card read, before a card that asks him is written
  'src/core/org/card-kind-read.ts', // whether the step a card asks for sends his own words, beside the whole-card read and on its cap
  'src/core/org/card-full-confirm.ts', // the confirm of a gap the whole-card read named, in what is left of that read's cap
  'src/core/org/card-ask.ts', // the ask read beside an answered card's read (threads_ask_is_needs), on its own cap (ASK_CAP_MS), outside the write's deadline
  'src/core/org/done-has-result.ts', // the Done check's read (it opts out: outlivesCaller)
  'src/core/org/thread-compact-run.ts', // the combined words of a compact: the route's answer waits on it, and its own run by itself keeps the same cap
  'src/core/org/organize/close.action.ts', // the Organize close's read of the threads the rule may close: the route's answer waits on it
  'src/core/org/organize/merge.action.ts', // the Organize merge's read of the pairs it proposes: the route's answer waits on it
  'src/core/org/thread-layers-auto.ts', // Walnut's own grouping, a while after a thread opened: its cap is its deadline, and a node's open threads are read again as a set by the sweep
  'src/core/org/thread-one-matter-check.ts', // the matter read, before a card is made (thread_create, a status answer)
  'src/core/same-ask-meaning.ts', // the same-ask read, before a card that asks him is written
]
/** Files whose reads nothing waits on past their own bound, and what that bound is. */
const BACKGROUND: Record<string, string> = {
  'src/core/org/thread-describe.ts': 'READ_MS a read, at most 8 at once: the run goes on after its call answered (startDescribe)',
  'src/core/org/thread-audit-meaning.ts': 'the meaning pass of the Organize key\'s merge pairs, run on its own run',
  'src/core/org/thread-unfinished.ts': 'the count of threads merged or closed unfinished: one background run its route starts and never waits on; each call has its directMs',
  'src/core/org/thread-readable-write.ts': 'a request\'s readable version, started 20 s after his last line by its own timer, never awaited by a write; each call has its directMs',
  'src/core/sessions/step-translate.ts': 'progress-line translations: a read waits on them only by racing its own timer (waitMs), its own call budget (directMs) bounds each',
}

/**
 * Every read a file makes, each as the whole text of its call (to the bracket that closes it; text
 * in quotes is skipped, so a bracket in a prompt ends nothing). It finds a call written as
 * `callFastModel({`, `auditRead('<read>'` or `unanimousRead('<read>'`: one made through another name or with its arguments in
 * a variable is not seen here.
 */
function calls(rel: string): string[] {
  const src = code(rel)
  const out: string[] = []
  for (const m of src.matchAll(/\b(?:callFastModel\(\{|(?:auditRead|unanimousRead)\(')/g)) {
    let depth = 0
    let quote = ''
    for (let i = m.index + m[0].indexOf('('); i < src.length; i += 1) {
      const ch = src[i]!
      if (quote) {
        if (ch === '\\') i += 1
        else if (ch === quote) quote = ''
      } else if (ch === '\'' || ch === '"' || ch === '`') quote = ch
      else if (ch === '(') depth += 1
      else if (ch === ')' && (depth -= 1) === 0) { out.push(src.slice(m.index, i + 1)); break }
    }
  }
  return out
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

  // 2026-12-24: the inbox route answered 504 at its own 12 s while three reads of 6 s ran on behind it, and the letter it called failed was sent.
  it('a route that gives up at a limit of its own tells its reads that limit', () => {
    const limited = Object.keys(WRAPPED).filter((f) => /\b(?:ROUTE_DEADLINE_MS|routeDeadlineMs)\b|route deadline exceeded/.test(code(f)))
    expect(limited).toContain('src/web/routes/human-inbox-v1.ts')
    for (const f of limited) {
      const calls = [...code(f).matchAll(/withCallerAnswerBy\(req\.headers, [^\n]*/g)].map((m) => m[0])
      expect(calls.length, f).toBeGreaterThan(0)
      for (const c of calls) expect(c, `${f}: pass the route's own limit as the third argument of withCallerAnswerBy`).toMatch(/, \w*deadline\w*\)/i)
    }
    // A letter sent through a replica is written here for it, inside the replica route's same limit.
    const sends = [...code('src/core/human-inbox/relay.ts').matchAll(/[^\n]*\bsendLetterAsCallerOnce\([^\n]*/g)].map((m) => m[0])
    expect(sends.length).toBeGreaterThan(0)
    for (const s of sends) expect(s).toMatch(/withAnswerBy\(Date\.now\(\) \+ RELAY_SEND_MS, \(\) => sendLetterAsCallerOnce\(/)
  })

  it('the executor sends its own deadline on every call, and the reads honour it', () => {
    expect(code('src/ops/executor.ts')).toMatch(/\.\.\.answerByHeader\(Date\.now\(\) \+ Math\.min\(timeoutMs, CLIENT_HOLD_MAX_MS\)\)/)
    const fast = code('src/core/fast-model-call.ts')
    expect(fast).toMatch(/const budget = c\.capMs && !c\.outlivesCaller \? fitToCaller\(channel\) : channel;\s*if \(budget === null\) throw new FastCallTimeoutError\(\);/)
    expect(code('src/core/org/thread-audit-call.ts')).toMatch(/const cap = c\.capMs \? fitToCaller\(c\.capMs\) : Infinity;\s*if \(cap === null\)/)
  })

  it('every read is one something waits on (capped) or background work (no cap), never a mix', () => {
    const makers = routeFiles('src').filter((f) => !READ_HELPERS.includes(f) && calls(f).length > 0).sort()
    expect(calls('src/core/org/card-whole.ts')[0], 'the whole of a call is read, to its closing bracket').toMatch(/^auditRead\('whole', \{[\s\S]*\}\)$/)
    expect(makers, 'a new model read: give it a capMs and list its file in WAITED_ON when a write or an answer waits on it, else list it in BACKGROUND with what bounds it')
      .toEqual([...WAITED_ON, ...Object.keys(BACKGROUND)].sort())
    for (const f of WAITED_ON) for (const c of calls(f)) expect(c, `${f}: a read something waits on carries a cap`).toMatch(/\bcapMs\b/)
    for (const f of Object.keys(BACKGROUND)) for (const c of calls(f)) expect(c, `${f}: a capped read is cut to its caller; move the file to WAITED_ON`).not.toMatch(/\bcapMs\b/)
  })

  it('only the Done check\'s read outlives its caller', () => {
    const outlives = routeFiles('src').filter((f) => /\boutlivesCaller: true\b/.test(code(f)))
    expect(outlives, 'a read that ignores its caller\'s deadline: say here why it is built to outlive its request').toEqual(['src/core/org/done-has-result.ts'])
  })
})
