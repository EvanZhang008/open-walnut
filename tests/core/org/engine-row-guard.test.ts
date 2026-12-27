/**
 * Guard: every place that turns a session's row or a turn's words into something on a thread or a
 * topic asks the one predicate (src/core/sessions/engine-error-row.ts), and so does every read of a
 * stored answer. 2026-12-01: the CLI's error line was filed as the node's answer to his question;
 * the reader that filed it asked nothing.
 *
 * What it proves:
 *   - each VETTED reader's own body asks the predicate (or, for a turn's end, the turn's error mark,
 *     never its text): taking the check out of any of them fails here;
 *   - every file under src/core/org and src/core/topics that reads a session's rows or a turn's
 *     words (READS) names the predicate or a vetted reader (ASKS), so a new reader there that asks
 *     neither fails here.
 * What it does not prove:
 *   - that a file passing the per-file check uses the vetted reader for every row it reads: a file
 *     that calls a vetted reader once and reads other rows by hand passes;
 *   - anything about readers outside those two folders. Checked by hand 2026-12-02:
 *       - the status question's owed answer (sessions/user-asks.ts applyOwedAnswer) records only a
 *         `FOR_USER_OWED:` line of the side question's answer; an engine error has none, so it
 *         records nothing, and it writes no thread answer;
 *       - the card's fallback line from the latest answer (org/thread-view.ts cardView) reads only
 *         stored answers, which both stores read through withoutErrorAnswer (VETTED below);
 *       - a request's notice quoting the replier's last words (sessions/session-request-notify.ts
 *         lastTurnOf) goes to the asking task, not to a thread: quoting the error there tells it
 *         the turn failed. Not changed.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const DIRS = ['src/core/org', 'src/core/topics']
/** Reading a session's rows or a turn's words: the transcript, a history window's answers, a letter's agent turns, a turn's result. */
const READS = /\browsSince\(|\bbuildSessionTranscript\(|\banswerThreads\(|from === 'agent'|\bturnEndedWith\(|\banswersFromRows\(|\bturnReply\(/
/** The predicate, or a reader vetted below that asks it. */
const ASKS = /\bisEngineRow\(|\bisEngineErrorText\(|\bisReplyRow\(|\bturnReply\(|\banswersFromRows\(|\banswerThreads\(|\bturnEndedWith\(/
/** Files that read rows for something that is no thread or topic content, and why. */
const EXEMPT: Record<string, string> = {
  'src/core/org/reflection/context.ts': 'the reflection duty reads a chat for its own report to the node; nothing it reads goes on a thread',
  'src/core/org/thread-elsewhere.ts': 'reads his own rows only (role user, the person\'s words by hisWordsInRow): an engine\'s row is an assistant\'s',
}

/** The vetted readers: each one's own body asks the predicate. */
const VETTED: Array<{ file: string; fn: string; asks: RegExp }> = [
  { file: 'src/core/org/thread-answer-rows.ts', fn: 'isReplyRow', asks: /\bisEngineRow\(/ },
  // The one walk of a reply run, which the answer (answerAfter) and the turn-over count (turnAt) both read.
  { file: 'src/core/org/thread-answer-rows.ts', fn: 'replyRun', asks: /\bisEngineRow\(/ },
  { file: 'src/core/org/thread-answer-rows.ts', fn: 'answerAfter', asks: /\breplyRun\(/ },
  { file: 'src/core/org/thread-answers.ts', fn: 'letterAnswerOf', asks: /\bisEngineErrorText\(/ },
  { file: 'src/core/org/reply-thread.ts', fn: 'answerThreads', asks: /\bisEngineRow\(/ },
  // A turn's end is judged by its own error mark, never its text (a refusal runs past any text cap,
  // and a real reply may begin "API Error: 529 was transient"): derive/session.ts sets `endedOnError`.
  { file: 'src/core/org/reply-card.ts', fn: 'turnEndedWith', asks: /\bturnEndWords\(/ },
  { file: 'src/core/org/turn-end-late.ts', fn: 'turnEndWords', asks: /\bendedOnError\b/ },
  { file: 'src/core/topics/topic-replies.ts', fn: 'replyFromRows', asks: /\bisEngineRow\(/ },
  // Stored answers: both stores read one that is an error line as none.
  { file: 'src/core/org/threads-model.ts', fn: 'normalizeMessage', asks: /\bwithoutErrorAnswer\(/ },
  { file: 'src/core/org/threads-model.ts', fn: 'withoutErrorAnswer', asks: /\bisEngineErrorText\(/ },
  { file: 'src/core/org/threads-db.ts', fn: 'loadNode', asks: /\bwithoutErrorAnswer\b/ },
]

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const files = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = `${dir}/${e.name}`
  return e.isDirectory() ? files(rel) : e.name.endsWith('.ts') ? [rel] : []
})
/** A top-level function's text: from its declaration to the first line that closes it at column 0. */
function body(src: string, fn: string): string {
  const start = src.search(new RegExp(`^(?:export )?(?:async )?function ${fn}\\b`, 'm'))
  if (start < 0) return ''
  const end = src.indexOf('\n}', start)
  return src.slice(start, end < 0 ? undefined : end)
}
/** Code without its comments, so a mention in a comment proves nothing. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('every reader of a session\'s rows into a thread or topic asks the engine-row predicate', () => {
  const readers = DIRS.flatMap(files).filter((f) => READS.test(code(read(f))))

  it('the enumeration finds the known places', () => {
    for (const f of ['src/core/org/thread-answers.ts', 'src/core/org/reply-thread-index.ts', 'src/core/topics/topic-replies.ts']) expect(readers).toContain(f)
  })

  it.each(DIRS.flatMap(files).filter((f) => READS.test(code(read(f)))))('%s', (f) => {
    if (EXEMPT[f]) return
    expect(ASKS.test(code(read(f))), `${f} reads a session's rows or a turn's words into a thread or topic without asking isEngineRow / isEngineErrorText (src/core/sessions/engine-error-row.ts)`).toBe(true)
  })

  it.each(VETTED)('$file $fn asks it', ({ file, fn, asks }) => {
    const b = code(body(read(file), fn))
    expect(b, `${fn} not found in ${file}`).not.toBe('')
    expect(asks.test(b)).toBe(true)
  })

  it('every turn end handed to the card reader carries the turn\'s error mark, which the hook derive sets from the runner\'s cliError line', () => {
    const calls = [...code(read('src/core/session-hooks/builtins.ts')).matchAll(/turnEndedWith\(\{[^\n]*/g)].map((m) => m[0])
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(c).toMatch(/endedOnError/)
    const derive = code(read('src/core/session-hooks/derive/session.ts'))
    expect(derive).toMatch(/data\.cliError === true[^\n]*endedOnError = true/)
  })

  it('every exemption still names a file that exists', () => {
    for (const f of Object.keys(EXEMPT)) expect(fs.existsSync(path.join(ROOT, f))).toBe(true)
  })
})
