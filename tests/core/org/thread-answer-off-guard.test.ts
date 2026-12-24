/**
 * Every writer that puts an answer under a message of his asks one predicate first
 * (src/core/org/thread-answer-off.ts answerMayAttach), so a reply the node took off (thread_update
 * `answer_off`) never goes back. 2026-11-30: the answers job reads every unanswered message again
 * for 14 days and would have put the same reply back on its next pass.
 *
 * The writers are found in the source, not listed by hand: every line in src/ that sets a message's
 * `answer` (`{ ...m, answer: ... }`, `{ answer: x.answer }`, `{ ...m, answer }`, `m.answer = ...`) in a
 * file that knows the threads model. Each lies in a function named here as a writer, whose body asks
 * answerMayAttach, or as no attach at all (with why). A new line anywhere else fails this test.
 * The ones that only choose an answer for those writers (the answers job's reading of the chat, the
 * answered check's choice of messages) ask it too, so they write nothing for a refused reply.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')

/** A line that sets a message's answer. */
const ATTACH = /\{\s*\.\.\.[\w.]+,[^\n]*?\banswer:\s|[{,]\s*answer:\s*[\w?.]+\.answer\b|\.answer\s*=(?!=)|\{\s*\.\.\.[\w.]+,\s*answer\s*[,}]/

/** The writers: each must ask answerMayAttach in its body. */
const WRITERS: Record<string, string> = {
  'src/core/org/thread-answer-write.ts:fileAnswer': 'the answers job, the turn end\'s filing (setThreadAnswers), the answered check (answerOne) and a summary over a holding part (updateThread) all keep answers here',
  'src/core/org/thread-answer-off.ts:carryAnswer': 'a move run again, or its messages added back (threads-model.ts mergeMovedCopy)',
}

/** Lines that set `answer` but attach none: they keep, clip or encode the answer the message already holds. */
const NOT_ATTACH: Record<string, string> = {
  'src/core/org/threads-model.ts:normalizeMessage': 'reads the stored answer back with its source checked',
  'src/core/org/act-reply-read.ts:readActReplies': 'threads_settle_seen_own: marks the whole reply under his act nothing new for him (forAct) after the Done check read it as no result, only while the card still holds that very answer: the same answer, its words and source kept',
  'src/core/org/thread-handed-settle.ts:withSettles': 'a hand-off row already on the message gains the requests found for it and their settle time: the same answer, its words and marks kept',
  'src/core/org/thread-open-tags.ts:cleanMessage': 'a read of a stored thread takes a raw opening tag off its words (before the readers took inline openings); nothing is written back: the same answer, its words only',
  'src/core/org/thread-one-record.ts:readByReply': 'a list of its own of the answers he replied from (time, id, answer), to compare their words with the replies his Reply marked read: no message is built from it',
  'src/core/org/thread-answer-refs.ts:storedMessages': 'stores a duplicate answer as a reference to its first copy (expandAnswerRefs reads it back)',
  'src/core/org/thread-handed-on.ts:heldAfterHandOff': 'marks the reply a message already holds as words handed on (interim, handedTo), its text unchanged: a quoted hand-off that moves the thread',
  'src/web/routes/org-threads-v1.ts:clipAnswers': 'clips the held answer for one response, never stored',
}

/** The ones that choose answers for the writers: they ask the predicate too, so a refused reply writes nothing. */
const CHOOSERS: Array<[string, string]> = [
  ['src/core/org/thread-answer-rows.ts', 'answersFromRows'],
]

const FN = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? tsFiles(p) : e.name.endsWith('.ts') ? [p] : []
  })
}

/** Each top-level function's body, by name. */
function bodies(src: string): Map<string, string> {
  const lines = src.split('\n')
  const out = new Map<string, string>()
  let name: string | null = null
  let start = 0
  for (let i = 0; i <= lines.length; i++) {
    const m = i < lines.length ? FN.exec(lines[i]) : null
    if (i === lines.length || m) {
      if (name) out.set(name, lines.slice(start, i).join('\n'))
      if (m) { name = m[1]; start = i }
    }
  }
  return out
}

/** Every attach line in src/, as `file:function`. */
function attachSites(): Array<{ site: string; line: string }> {
  const out: Array<{ site: string; line: string }> = []
  for (const file of tsFiles(SRC)) {
    const src = fs.readFileSync(file, 'utf8')
    const rel = path.relative(ROOT, file)
    if (!/threads-model(\.js)?'|thread-answer-off(\.js)?'/.test(src) && !rel.endsWith('threads-model.ts') && !rel.endsWith('thread-answer-off.ts')) continue
    let fn = '(top level)'
    for (const line of src.split('\n')) {
      const m = FN.exec(line)
      if (m) fn = m[1]
      if (/^\s*(\*|\/\/)/.test(line)) continue
      if (ATTACH.test(line)) out.push({ site: `${rel}:${fn}`, line: line.trim() })
    }
  }
  return out
}

describe('every writer of a message\'s answer asks answerMayAttach', () => {
  it('the pattern catches each way of writing an answer', () => {
    for (const line of [
      'return { ...m, answer: { ...a, text } };',
      'return { ...m, ...(!m.answer && theirs?.answer ? { answer: theirs.answer } : {}) };',
      'return { ...rest, answer } as M;',
      'm.answer = picked;',
    ]) expect(ATTACH.test(line), line).toBe(true)
    for (const line of ['if (m.answer === a) return m;', 'answer: { kind: \'receipt\' },', 'const { answer: _gone, ...rest } = m;']) expect(ATTACH.test(line), line).toBe(false)
  })

  it('every attach line in src/ is a named writer or a named non-attach', () => {
    const sites = attachSites()
    const unknown = sites.filter((s) => !(s.site in WRITERS) && !(s.site in NOT_ATTACH))
    expect(unknown, `a new line sets a message's answer: route it through answerMayAttach (src/core/org/thread-answer-off.ts) and name its function in WRITERS, or in NOT_ATTACH with why\n${unknown.map((s) => `${s.site}: ${s.line}`).join('\n')}`).toEqual([])
    // Each named site still exists (a stale entry hides nothing).
    for (const site of [...Object.keys(WRITERS), ...Object.keys(NOT_ATTACH)]) expect(sites.some((s) => s.site === site), site).toBe(true)
  })

  it('each writer and each chooser asks answerMayAttach in its own body', () => {
    const asks = (file: string, fn: string) => {
      const body = bodies(fs.readFileSync(path.join(ROOT, file), 'utf8')).get(fn)
      expect(body, `${file}: no function ${fn}`).toBeTruthy()
      return /\banswerMayAttach\(/.test(body!)
    }
    for (const site of Object.keys(WRITERS)) {
      const [file, fn] = site.split(':')
      expect(asks(file, fn), `${site} attaches an answer without answerMayAttach`).toBe(true)
    }
    for (const [file, fn] of CHOOSERS) expect(asks(file, fn), `${file}:${fn} chooses answers without answerMayAttach`).toBe(true)
  })

  it('a move\'s merge of two copies goes through carryAnswer', () => {
    const body = bodies(fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8')).get('mergeMovedCopy')
    expect(body).toMatch(/\bcarryAnswer\(/)
  })
})
