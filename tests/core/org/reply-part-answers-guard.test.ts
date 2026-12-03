/**
 * Guard, the class (threads_reply_is_card, phase 2): every place that files an answer under a message
 * of his goes through the one rule that keeps a reply's part (threads-model.ts setAnswers: a part
 * takes the place of a whole reply filed first, nothing that is not a part takes the place of a
 * part). The user's complaint: a whole reply that spoke for two threads sat under a message of each,
 * labelled "one reply to this and another thread", with words about the other thread's matter.
 *
 * Read from the source: who calls setAnswers and the store's setThreadAnswers, every place in the
 * model that makes a message's answer, every message elsewhere given a new answer, and the rule.
 * A new way to file an answer must be listed here, and must reach the store through setAnswers.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = new Map<string, string>()
const code = (f: string): string => {
  let s = read.get(f)
  if (s === undefined) read.set(f, (s = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '')))
  return s
}
function tsFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? tsFiles(rel) : e.name.endsWith('.ts') ? [rel] : []
  })
}
const SRC = tsFiles('src')

function fnAt(src: string, at: number): string {
  const all = [...src.slice(0, at).matchAll(/\n(?:export )?(?:async )?function (\w+)[(<]/g)]
  return all.length ? all[all.length - 1][1] : '<top>'
}
/** `file fn` for each match of `re` in the source, the definition itself left out. */
function sites(re: RegExp, def?: RegExp): string[] {
  const out = new Set<string>()
  for (const f of SRC) {
    const src = code(f)
    for (const m of src.matchAll(re)) {
      if (def && def.test(src.slice(Math.max(0, m.index! - 40), m.index! + m[0].length))) continue
      out.add(`${f} ${fnAt(src, m.index!)}`)
    }
  }
  return [...out].sort()
}

/** Who files answers into the model, and what each is. */
const SET_ANSWERS: Record<string, string> = {
  'src/core/org/threads-store.ts setThreadAnswers': 'the store\'s one write of answers (the chat\'s read, a line\'s part)',
  'src/core/org/thread-answered-check.ts answerOne': 'the answered check (replace): never over a part',
}
/** Who files answers through the store. */
const SET_THREAD_ANSWERS: Record<string, string> = {
  'src/core/org/thread-answers.ts resolveOnce': 'the whole reply read from the node\'s chat',
  'src/core/org/reply-card.ts filePartAnswers': 'a line\'s part, at the turn\'s end (reply-part-answers.ts)',
}
/** Who files one answer under one message: the rule itself (fileAnswer). */
const FILE_ANSWER: Record<string, string> = {
  'src/core/org/threads-model.ts setAnswers': 'every answer by message id',
  'src/core/org/threads-model.ts updateThread': 'a summary that answers the thread, under the messages a holding part answered',
}
/** A message given another answer object anywhere: none of them files a new answer but the rule. */
const MESSAGE_ANSWERS: Record<string, string> = {
  'src/core/org/threads-model.ts fileAnswer': 'the one rule',
  'src/core/org/thread-answer-refs.ts storedMessages': 'the database\'s reference to an earlier copy, read back whole',
  'src/web/routes/org-threads-v1.ts clipAnswers': 'a read cut for the phone, never stored; it keeps the part mark',
}

describe('every answer filed under a message goes through the rule that keeps a part', () => {
  it('setAnswers is called only by the listed writers', () => {
    expect(sites(/\bsetAnswers\(/g, /function setAnswers\(/)).toEqual(Object.keys(SET_ANSWERS).sort())
  })

  it('setThreadAnswers is called only by the listed writers', () => {
    expect(sites(/\bsetThreadAnswers\(/g, /function setThreadAnswers\(/)).toEqual(Object.keys(SET_THREAD_ANSWERS).sort())
  })

  it('fileAnswer, the rule for one message, is called only by the listed writers', () => {
    expect(sites(/\bfileAnswer\(/g, /function fileAnswer\(/)).toEqual(Object.keys(FILE_ANSWER).sort())
  })

  it('a message is given another answer object only in the listed places', () => {
    expect(sites(/\.\.\.\w+, answer: \{/g)).toEqual(Object.keys(MESSAGE_ANSWERS).sort())
    // In the model: the answer is made in fileAnswer, and only normalized (its source checked) on a read.
    const model = code('src/core/org/threads-model.ts')
    const made = [...model.matchAll(/\banswer:\s*\{|\.answer\s*=(?!=)/g)].map((m) => fnAt(model, m.index!))
    expect([...new Set(made)].sort()).toEqual(['fileAnswer', 'normalizeMessage'])
  })

  it('the rule: a part goes over a whole reply, a real part is never replaced, a holding one gives way to a part or a replace only; the read cut keeps the marks', () => {
    const model = code('src/core/org/threads-model.ts')
    expect(model).toMatch(/const over = !was \? false : was\.part \? !!was\.interim && \(!!a\.part \|\| !!opts\.replace\) : !!opts\.replace \|\| !!a\.part;/)
    // A summary that answers the thread goes under the holding answers only, through the rule.
    expect(model).toMatch(/next\.messages = next\.messages\.map\(\(m\) => \(holdingAnswer\(m\) \? fileAnswer\(m, said, \{ replace: true \}\) : m\)\);/)
    // The answered check reads a holding answer as still waiting, and never goes over a real part.
    expect(code('src/core/org/thread-answered-check.ts')).toMatch(/\(!m\.answer \|\| holdingAnswer\(m\) \|\| \(!m\.answer\.part && !followed\(m\.answer\)\)\)/)
    // The turn's end files a part under the messages a holding part answered too.
    expect(code('src/core/org/reply-part-answers.ts')).toMatch(/now\.has\(m\.id\) \|\| \(m\.via !== 'letter' && holdingAnswer\(m\)\)/)
    expect(code('src/web/routes/org-threads-v1.ts')).toMatch(/\{ \.\.\.m, answer: \{ \.\.\.m\.answer, /)
  })

  it('a part is never "shared with another thread" where the shared notion is read outside the view', () => {
    // The view's sharedAnswers (thread-view.ts) is the other reader; the settle rule and the answered check ask the same.
    expect(code('src/core/org/thread-settle.ts')).toMatch(/answerShareable\(m\.answer\) && open\.some\(\(a\) => answerShareable\(a\) && sameAnswer\(a, m\.answer!\)\)/)
    expect(code('src/core/org/thread-answered-check.ts')).toMatch(/const carried = [^\n]*answerShareable\(m\.answer\)/)
  })
})
