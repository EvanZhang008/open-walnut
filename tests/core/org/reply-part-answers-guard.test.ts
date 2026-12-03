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
  'src/core/org/thread-answer-write.ts setAnswers': 'every answer by message id',
  'src/core/org/threads-model.ts updateThread': 'a summary that answers the thread, under the messages a holding part answered',
}
/**
 * A message given an answer, found by what the write does (review round 2, S6): an object built with
 * an `answer` key (or shorthand) beside a spread of another object, or an assignment to `.answer`, in
 * the code that keeps threads. A destructuring that takes the answer off is not a write.
 */
const MESSAGE_ANSWERS: Record<string, string> = {
  'src/core/org/thread-answer-write.ts fileAnswer': 'the one rule',
  'src/core/org/thread-answer-refs.ts storedMessages': 'the database\'s reference to an earlier copy, read back whole',
  'src/core/org/thread-answer-off.ts carryAnswer': 'one message from two copies of a thread: the answer either copy holds, never a new one',
  'src/core/org/threads-model.ts normalizeMessage': 'reads the stored answer back with its source checked',
  'src/core/org/reflection/candidates.ts languageStep': 'a reflection signal quotes the answer; it is never stored on a message',
  'src/web/routes/org-threads-v1.ts clipAnswers': 'a read cut for the phone, never stored; it keeps the part mark',
}
/** The code that keeps threads and their messages. */
const THREAD_CODE = /^src\/(core\/org\/|ops\/org-|web\/routes\/org-)/

/** Strings blanked too, so a word in a message or a prompt is never read as code. */
const bare = (f: string): string => code(f).replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (m) => m.replace(/[^\n]/g, ' '))
/** The braces around `at`, or null. */
function enclosing(src: string, at: number): [number, number] | null {
  let d = 0
  for (let i = at; i >= 0; i--) {
    if (src[i] === '}') d++
    else if (src[i] === '{') {
      if (d-- > 0) continue
      let e = 0
      for (let j = i; j < src.length; j++) if (src[j] === '{') e++; else if (src[j] === '}' && --e === 0) return [i, j]
      return null
    }
  }
  return null
}
const topLevel = (body: string): string => { let d = 0, out = ''; for (const c of body) { if ('{[('.includes(c)) d++; if (d === 0) out += c; if ('}])'.includes(c)) d-- } return out }
function answerWrites(): string[] {
  const out = new Set<string>()
  for (const f of SRC.filter((x) => THREAD_CODE.test(x))) {
    const src = bare(f)
    for (const m of src.matchAll(/(?<=[{,]\s*)answer\??(?=\s*[:,}])/g)) {
      const r = enclosing(src, m.index!)
      if (!r || !/\.\.\.\s*[\w(]/.test(topLevel(src.slice(r[0] + 1, r[1])))) continue
      if (/^\s*=(?![=>])/.test(src.slice(r[1] + 1))) continue // a destructuring takes it off
      out.add(`${f} ${fnAt(src, m.index!)}`)
    }
    for (const m of src.matchAll(/\.answer\s*=(?![=>])/g)) out.add(`${f} ${fnAt(src, m.index!)}`)
  }
  return [...out].sort()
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

  it('a message is given another answer only in the listed places, found by what the write does', () => {
    expect(answerWrites()).toEqual(Object.keys(MESSAGE_ANSWERS).sort())
  })

  it('the scan finds a write however it is spelled', () => {
    const probe = (body: string): boolean => {
      const src = `\nfunction probe() {\n${body}\n}\n`
      const at = src.search(/answer/)
      const r = enclosing(src, at)
      return /\.answer\s*=(?![=>])/.test(src) || (!!r && /\.\.\.\s*[\w(]/.test(topLevel(src.slice(r[0] + 1, r[1]))) && !/^\s*=(?![=>])/.test(src.slice(r[1] + 1)))
    }
    expect(probe('return { ...m, answer: a };')).toBe(true)
    expect(probe('return { ...m, answer };')).toBe(true)
    expect(probe('return { ...m,\n  answer:\n  { text, at } };')).toBe(true)
    expect(probe('m.answer = a;')).toBe(true)
    expect(probe('const { answer: _gone, ...rest } = m;')).toBe(false)
  })

  /**
   * Every `fillsHeld` an object gives, however it is spelled: a key with a value, the shorthand, or a
   * key whose value is a variable built elsewhere (review round 3, S7). Each must ask mayFillHeld
   * right there, so no write fills a holding answer from a set or a flag the rule never saw.
   */
  const fillsHeldIn = (src: string): string[] => [...src.matchAll(/(?<=[{,]\s*)fillsHeld\b\s*(:\s*([^,}]*))?(?=[,}\s])/g)].map((m) => (m[2] ?? '<shorthand>').trim())
  it('every write that may fill a holding answer asks mayFillHeld there, the one rule (M1)', () => {
    // Read with strings kept: a template literal in a long file can blank the code after it in bare().
    const fills = SRC.flatMap((f) => fillsHeldIn(code(f)).map((v) => ({ f, v })))
    expect([...new Set(fills.map((x) => x.f))].sort()).toEqual(['src/core/org/thread-answer-write.ts', 'src/core/org/threads-model.ts'])
    for (const x of fills) expect(`${x.f}: ${x.v}`).toMatch(/mayFillHeld\(/)
    // A holding answer gives way only to a write that may fill it.
    expect(code('src/core/org/thread-answer-write.ts')).toMatch(/was\.interim \? !!opts\.fillsHeld && /)
    // The two selectors that take a held message as a target ask it too.
    expect(code('src/core/org/reply-part-answers.ts')).toMatch(/isInterim\(m\) && mayFillHeld\(t, m\)/)
    expect(code('src/core/org/thread-answered-check.ts')).toMatch(/heldOpen\(t, m\) && mayFillHeld\(t, m\)/)
  })

  it('the scan sees a fillsHeld however it is written', () => {
    expect(fillsHeldIn('f(m, a, { replace: true, fillsHeld: mayFillHeld(t, m) })')).toEqual([expect.stringMatching(/^mayFillHeld\(/)])
    expect(fillsHeldIn('f(m, a, { fillsHeld })')).toEqual(['<shorthand>'])
    expect(fillsHeldIn('f(m, a, { ...opts, fillsHeld: may })')).toEqual(['may'])
    expect(fillsHeldIn('f(m, a, {\n  fillsHeld,\n  replace: true })')).toEqual(['<shorthand>'])
  })

  it('mayFillHeld reads the thread itself: two arguments at every call, none a set a caller builds (round 3, M1)', () => {
    expect(code('src/core/org/thread-answer-facts.ts')).toMatch(/export function mayFillHeld\(t: [^,]+, held: HisMessage\): boolean/)
    const calls = SRC.flatMap((f) => [...code(f).matchAll(/\bmayFillHeld\(([^()]*)\)/g)].map((m) => ({ f, args: m[1] })))
      .filter((c) => !/^t: /.test(c.args))
    expect(calls.length).toBeGreaterThanOrEqual(4)
    for (const c of calls) expect(`${c.f}: ${c.args}`).toMatch(/: \w+, \w+$/)
  })

  it('the rule: a part goes over a whole reply, a real part is never replaced, a holding one gives way to a part or a replace only; the read cut keeps the marks', () => {
    expect(code('src/core/org/thread-answer-write.ts')).toMatch(/const over = !was \? false : was\.interim \? !!opts\.fillsHeld && \(!!a\.part \|\| !!opts\.replace\) : was\.part \? false : !!opts\.replace \|\| !!a\.part;/)
    // A summary that answers the thread goes under the holding answers only, through the rule.
    expect(code('src/core/org/threads-model.ts')).toMatch(/next\.messages = next\.messages\.map\(\(m\) => \(isInterim\(m\) \? fileAnswer\(m, said, \{ replace: true, fillsHeld: mayFillHeld\(/)
    // The answered check reads a holding answer as still waiting, and never goes over a real part.
    expect(code('src/core/org/thread-answered-check.ts')).toMatch(/\(!m\.answer \|\| \(heldOpen\(t, m\) && mayFillHeld\(t, m\)\) \|\| \(!m\.answer\.part && !followed\(m\.answer\)\)\)/)
    // The turn's end files a part under the messages a holding part answered too.
    expect(code('src/core/org/reply-part-answers.ts')).toMatch(/now\.has\(m\.id\) \|\| \(m\.via !== 'letter' && isInterim\(m\) && mayFillHeld\(t, m\)\)/)
    expect(code('src/web/routes/org-threads-v1.ts')).toMatch(/\{ \.\.\.m, answer: \{ \.\.\.m\.answer, /)
  })

  /**
   * A reply that only handed his request on is holding words, not his answer (thread-handed-on.ts):
   * decided in one place, handOffHold, which setAnswers asks for every answer before the rule files
   * it. Every other way an answer lands is above: through setAnswers, or the summary that answers
   * the thread (a result state, never a hand-off). A new door that files without setAnswers fails
   * the lists above; one that calls handOffHold elsewhere, or files before it, fails here.
   */
  it('every answer setAnswers files goes through handOffHold first, the one place that decides a hand-off', () => {
    expect(sites(/\bhandOffHold\(/g, /function handOffHold\(/)).toEqual(['src/core/org/thread-answer-write.ts setAnswers'])
    const write = code('src/core/org/thread-answer-write.ts')
    const body = write.slice(write.indexOf('export function setAnswers('), write.indexOf('export function fileAnswer('))
    expect(body).toMatch(/const a = given \? handOffHold\(file\.taskId, t, m, given\) : undefined;\s*const next = a \? fileAnswer\(m, a, /)
    expect(body.match(/fileAnswer\(/g)).toHaveLength(1)
    // The summary that answers the thread files only in a result state, and a status line fills a hand-off only from a later turn.
    const model = code('src/core/org/threads-model.ts')
    expect(model).toMatch(/\(next\.state === 'answered' \|\| next\.state === 'needs'\) && next\.messages\.some\(isInterim\)/)
    expect(model).toMatch(/const lineMayFill = \(m: ThreadMessage\) => !\(opts\.line && m\.answer\?\.handedTo && !\(patch\.line_since && patch\.line_since > handedOnAt\(file\.taskId, cur\.id, m\)\)\);/)
    // The status answer gives its turn's start to the lines it writes.
    expect(code('src/core/sessions/status-threads.ts')).toMatch(/const since = !from && op\?\.since && replyIsCardNow\(\) \? \{ line_since: op\.since \} : null;/)
    // The answered check marks nothing a hand-off turn filed as holding words.
    expect(code('src/core/org/thread-answered-check.ts')).toMatch(/if \(filed\.length && filed\.every\(\(m\) => m\.answer\?\.handedTo !== undefined\)\) return null;/)
  })

  /** Where a hand-off is noted: a new way to give a thread's work to a task must note it too. */
  const HANDED_ON: Record<string, string> = {
    'src/core/org/thread-follow.ts handOffThread': 'task_create, task_send and task_start naming the thread, or listing it by itself',
    'src/core/org/threads-store.ts patchThread': 'a node\'s write that added a task to the thread (thread_update add_tasks or tasks, ask_owner, a letter\'s tasks)',
  }
  it('a hand-off is noted only in the listed places, and every task route that hands work on goes through handOffThread', () => {
    expect(sites(/\bnoteHandedOn\(/g, /function noteHandedOn\(/)).toEqual(Object.keys(HANDED_ON).sort())
    // By file: the routes are one long handler each (task_create, task_send, task_start).
    expect([...new Set(sites(/\bhandOffThread\(/g, /function handOffThread\(/).map((x) => x.split(' ')[0]))]).toEqual(['src/web/routes/api-v1.ts', 'src/web/routes/messages-v1.ts', 'src/web/routes/task-v1.ts'])
    // A thread's task list grows only through updateThread's patch (tasks, add_tasks), which patchThread notes.
    expect(sites(/\.tasks = taskList\(/g)).toEqual(['src/core/org/threads-model.ts updateThread'])
  })

  it('a part is never "shared with another thread" where the shared notion is read outside the view', () => {
    // The view's sharedAnswers (thread-view.ts) is the other reader; the settle rule and the answered check ask the same.
    expect(code('src/core/org/thread-settle.ts')).toMatch(/answerShareable\(m\.answer\) && open\.some\(\(a\) => answerShareable\(a\) && sameAnswer\(a, m\.answer!\)\)/)
    expect(code('src/core/org/thread-answered-check.ts')).toMatch(/const carried = [^\n]*answerShareable\(m\.answer\)/)
  })
})
