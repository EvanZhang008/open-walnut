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
}
/** Who files answers through the store. */
const SET_THREAD_ANSWERS: Record<string, string> = {
  'src/core/org/thread-answers.ts resolveOnce': 'the whole reply read from the node\'s chat',
  'src/core/org/reply-part-answers.ts filePartAnswers': 'a line\'s part at the turn\'s end (reply-card.ts writeCards), and a pair\'s words its thread read as still queued (heldBackAnswers)',
  'src/core/org/thread-handed-settle.ts settleHandedHolds': 'the result already standing on the card, filed again under a handed question whose requests were all settled before it',
}
/** Who files one answer under one message: the rule itself (fileAnswer). */
const FILE_ANSWER: Record<string, string> = {
  'src/core/org/thread-chat-answers.ts chatAnswers': 'the step chat_answers, by hand: the chat\'s own answer, only on a message that has none',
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
  'src/core/org/thread-answer-write.ts beforeOwnReply': 'takes this turn\'s own whole reply off a view its end reads its lines against, never written back: no other answer is given',
  'src/core/org/act-reply-read.ts readActReplies': 'marks the whole reply under his act nothing new for him (forAct) after the Done check read it as no result, only while the card still holds that very answer: the same answer, its words and source kept',
  'src/core/org/thread-answer-refs.ts storedMessages': 'the database\'s reference to an earlier copy, read back whole',
  'src/core/org/thread-handed-settle.ts withSettles': 'a hand-off row gains the requests found for it and their settle time: its words and marks are kept as they are',
  'src/core/org/thread-answer-off.ts carryAnswer': 'one message from two copies of a thread: the answer either copy holds, never a new one',
  'src/core/org/thread-handed-on.ts heldAfterHandOff': 'a reply filed under his quoted message before a quoted hand-off settled, held as its words: handOffHold\'s rule and fields, never a judged answer',
  'src/core/org/thread-one-wording.ts answersNow': 'reads the kept answer with the words its own reply says now, never one stored',
  'src/core/org/threads-model.ts normalizeMessage': 'reads the stored answer back with its source checked',
  'src/core/org/thread-open-tags.ts cleanMessage': 'a read of a stored thread takes a raw opening tag off its words (before the readers took inline openings); nothing is written back',
  'src/core/org/thread-requests-replies.ts placedUnder': 'the step `placed`, asked for by hand from a list: a reply filed under the wrong Request goes under the message it answers, and the copy of its words with it, only where that message has none',
  'src/core/org/thread-reworded-list.ts reworded': 'the step `reword`, asked for by hand from a list: a few named words of an answer already there, where its message is given the same (its time and mark of being filed go with it)',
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
   * Replacing a stored answer's words (review 2026-12-05, M2 round 1, part 2): of every write above
   * that puts an answer on a message, only the one rule may put new words over an answer already
   * kept, and it asks one decision, replacesAnswer, which asks earlierTurnAnswer (a later turn's part
   * never goes over an earlier turn's answer). Each other write says why it never replaces one. Every
   * write that asks for a replace (`replace: true`) is listed with what it may replace.
   */
  const REPLACES: Record<string, string> = {
    'src/core/org/thread-answer-write.ts fileAnswer': 'the one rule: its `replaces` is replacesAnswer\'s, and nothing else',
    'src/core/org/thread-answer-refs.ts storedMessages': 'reads a stored copy back whole: the answer it already held',
    'src/core/org/act-reply-read.ts readActReplies': 'adds forAct to the stored answer it read, only while the card still holds it: never new words',
    'src/core/org/thread-answer-off.ts carryAnswer': 'keeps the answer one of two copies of the same message holds, never new words',
    'src/core/org/thread-answer-write.ts beforeOwnReply': 'takes an answer off a view for reading, never one stored',
    'src/core/org/thread-handed-on.ts heldAfterHandOff': 'reshapes the answer being filed before the rule files it (handOffHold), never one stored',
    'src/core/org/thread-handed-settle.ts withSettles': 'adds the requests found and their settle time to a stored hand-off row, its words kept',
    'src/core/org/threads-model.ts normalizeMessage': 'reads the stored answer back, its source checked',
    'src/core/org/thread-one-wording.ts answersNow': 'reads the kept answer with the words its own reply says now, never one stored',
    'src/core/org/thread-open-tags.ts cleanMessage': 'takes a raw opening tag off the stored words as it reads them, never new words and nothing written back',
    'src/core/org/thread-requests-replies.ts placedUnder': 'moves the copy of a moved reply\'s words to the message it answers, never onto one that has an answer',
    'src/core/org/thread-reworded-list.ts reworded': 'puts a few named words of the stored answer otherwise, asked for by hand from a list, as in the message it is a copy of: never another answer',
    'src/core/org/reflection/candidates.ts languageStep': 'quotes the answer in a signal, never stored',
    'src/web/routes/org-threads-v1.ts clipAnswers': 'a read cut for the phone, never stored',
  }
  const ASKS_REPLACE: Record<string, string> = {
    'src/core/org/threads-model.ts updateThread': 'a summary that answers the thread, only under holding answers (isInterim), which words may fill',
    'src/core/org/thread-answer-write.ts setAnswers': 'passes the caller\'s own replace on to the rule',
  }
  it('every write that can replace a stored answer\'s words goes through the one decision', () => {
    expect(Object.keys(REPLACES).sort()).toEqual(Object.keys(MESSAGE_ANSWERS).sort())
    expect(sites(/\breplacesAnswer\(/g, /function replacesAnswer\(/)).toEqual(['src/core/org/thread-answer-write.ts fileAnswer'])
    const write = code('src/core/org/thread-answer-write.ts')
    const rule = write.slice(write.indexOf('export function fileAnswer('))
    expect(rule).toMatch(/const replaces = !!was && replacesAnswer\(m, was, a, opts\);/)
    expect(rule.match(/\breplaces\s*=/g)).toHaveLength(1)
    // The part's own pick of messages, the view its turn's end reads (beforeOwnReply) and the rule ask the same question.
    expect(sites(/\bearlierTurnAnswer\(/g, /function earlierTurnAnswer\(/)).toEqual(['src/core/org/reply-part-answers.ts partAnswers', 'src/core/org/thread-answer-write.ts beforeOwnReply', 'src/core/org/thread-answer-write.ts replacesAnswer'])
    // A call of an answer writer (setAnswers, setThreadAnswers, fileAnswer) that hands a `replace`, on one line.
    expect(sites(/\b(?:setAnswers|setThreadAnswers|fileAnswer)\([^\n]*\breplace:/g)).toEqual(Object.keys(ASKS_REPLACE).sort())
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
    // The part's selector is one rule, the live card's too (reply-part.ts partMessageIds; 2026-12-10 review 2, F2).
    expect(code('src/core/org/reply-part.ts')).toMatch(/isInterim\(m\) && mayFillHeld\(t, m\)/)
    expect(code('src/core/org/reply-part-answers.ts')).toMatch(/= partMessageIds\(t, turn, /)
    expect(code('web/src/components/org/card-live-thread.ts')).toMatch(/partMessageIds\(/)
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

  it('the rule: a part goes over a whole reply, a real part is never replaced but by its own turn\'s other words, a holding one gives way to a part or a replace only; the read cut keeps the marks', () => {
    // The one exception for a real part: a part of the same turn, filed when an earlier end of it read it (`again`, its time).
    expect(code('src/core/org/thread-answer-write.ts')).toMatch(/const sameTurn = !!was\.part && !!a\.part && !!opts\.again && was\.at === opts\.again;/)
    // A part goes over a whole reply only of its own turn (earlierTurnAnswer; review M2 round 1, part 2).
    expect(code('src/core/org/thread-answer-write.ts')).toMatch(/const over = sameTurn \|\| \(was\.interim \? !!opts\.fillsHeld && \(!!a\.part \|\| !!opts\.replace\) : was\.part \? false : !!opts\.replace \|\| \(!!a\.part && !earlierTurnAnswer\(was, opts\.own, opts\.again\)\)\);/)
    // A summary that answers the thread goes under the holding answers still open only, through the rule.
    expect(code('src/core/org/threads-model.ts')).toMatch(/next\.messages = next\.messages\.map\(\(m\) => \(heldOpen\(cur, m\) \? fileAnswer\(m, said, \{ replace: true, fillsHeld: \(\(its\.has\(m\.id\) && mayFillHeld\(t0, m\)\) \|\| resultOfHandOff\(m\.answer, said\)\) && lineMayFill\(m\) \}\) : m\)\);/)
    // The turn's end files a part under the messages a holding part answered too, unless the words are another thread's answer
    // (`held` false: reply-part.ts heldFills).
    expect(code('src/core/org/reply-part.ts')).toMatch(/const fills = \(m: ThreadMessage\): boolean => held && m\.via !== 'letter' && isInterim\(m\) && mayFillHeld\(t, m\) && !\(gaveNews\(m\) && m\.at < answered\);[\s\S]{0,80}now\.has\(m\.id\) \|\| !!also\?\.\(m\) \|\| fills\(m\)/)
    expect(code('src/web/routes/org-threads-v1.ts')).toMatch(/\{ \.\.\.m, answer: \{ \.\.\.m\.answer, /)
  })

  /**
   * A reply that only handed his request on is holding words, not his answer (thread-handed-on.ts):
   * decided in one place, handOffHold, which setAnswers asks for every answer before the rule files
   * it. Every other way an answer lands is above: through setAnswers, or the summary that answers
   * the thread. What each door does with a hand-off is the behaviour tests'
   * (tests/core/org/handed-on-answer.test.ts, tests/e2e/reply-handed-on.test.ts); here only that no
   * new door files around it.
   */
  it('every answer setAnswers files goes through handOffHold first, the one place that decides a hand-off', () => {
    expect(sites(/\bhandOffHold\(/g, /function handOffHold\(/)).toEqual(['src/core/org/thread-answer-write.ts setAnswers'])
    const write = code('src/core/org/thread-answer-write.ts')
    const body = write.slice(write.indexOf('export function setAnswers('), write.indexOf('export function fileAnswer('))
    expect(body.indexOf('handOffHold(')).toBeGreaterThan(-1)
    expect(body.indexOf('handOffHold(')).toBeLessThan(body.indexOf('fileAnswer('))
    expect(body.match(/fileAnswer\(/g)).toHaveLength(1)
  })

  /**
   * Where a hand-off is noted (review round 1, S2): only where the node gave the work away on
   * purpose. Never the guessed link of a send that named no thread (thread-handoff-run.ts linkAwaiting),
   * a letter's tasks (letter-to-thread.ts) or Walnut's own writes: they write through patchThread,
   * which notes nothing. A new door that gives a thread's work away must be listed here.
   */
  const HANDED_ON: Record<string, string> = {
    'src/core/org/thread-handoff-run.ts holdForHandOff': 'every hand-off of a thread (handOne): task_create, task_send and task_start naming it, hands_on for the threads listing the task, a quoted hand-off settled',
    'src/web/routes/org-threads-v1.ts noteNodeHandOff': 'the node\'s own thread_update that adds or names a task, or sets the thread pending',
  }
  it('a hand-off is noted only in the listed places, and every task route that hands work on goes through handOffThread', () => {
    expect(sites(/\bnoteHandedOn\(/g, /function noteHandedOn\(/)).toEqual(Object.keys(HANDED_ON).sort())
    // By file: the routes are one long handler each (task_create, task_send, task_start).
    // And the drain's door for a send its host delivered by itself (thread-handoff-run.ts handOffOfHostDelivery, HOST_HANDOFF_PATHS).
    expect([...new Set(sites(/\bhandOffThread\(/g, /function handOffThread\(/).map((x) => x.split(' ')[0]))]).toEqual(['src/core/org/thread-handoff-run.ts', 'src/web/routes/api-v1.ts', 'src/web/routes/messages-v1.ts', 'src/web/routes/task-v1.ts'])
    expect(sites(/\bhandOffThread\(/g, /function handOffThread\(/).filter((x) => x.startsWith('src/core/org/thread-handoff-run.ts'))).toEqual(['src/core/org/thread-handoff-run.ts handOffOfHostDelivery'])
  })

  /**
   * Every write of a thread's task list, found by what it writes (review round 1, S6): an assignment
   * to `.tasks`, or a `tasks` key or shorthand in an object literal, in the code that keeps threads
   * (types left out). Each is a hand-off noted at its door, or no hand-off, as said. A new one must
   * be listed and say which; a route's handler is named by its file (it has no function name).
   */
  const TASK_LIST_WRITES: Record<string, string> = {
    'src/core/org/threads-model.ts updateThread': 'the patch\'s tasks and add_tasks: noted at the node\'s door (HANDED_ON), never for his, Walnut\'s or a letter\'s write',
    'src/core/org/threads-model.ts mergeThreads': 'the union of two threads\' lists: nothing handed on (the messages keep their notes)',
    'src/core/org/threads-model.ts mergeMovedCopy': 'a moved copy meeting the one left behind: the lists as they were',
    'src/core/org/threads-model.ts addMovedMessages': 'the same, for the messages added to a moved copy',
    'src/core/org/threads-model.ts openThread': 'a thread opened with tasks: no message of his waits on it yet',
    'src/core/org/choice-thread-model.ts openChoiceThread': 'a Board choice\'s thread, listing its task: no message of his yet',
    'src/core/org/organize/close.action.ts closeContext': 'the Organize close\'s options (tasks by id)',
    'src/core/org/organize/close.action.ts closeStay': 'the options waitsOnHim reads (tasks by id): not a thread\'s list',
    'src/core/org/organize/guards.ts decisionHold': 'the options waitsOnHim reads (tasks by id): not a thread\'s list',
    'src/core/org/own-card-asks.ts ownCardsBeside': 'a card\'s own list, read for whether its words may be told (mayRead): stored nowhere',
    'src/core/org/reflection/inputs.ts threadsFromRecords': 'a read copy for reflection, never stored',
    'src/core/org/thread-ack-outcome.ts ackOutcome': 'what an acknowledged card waits on: not a thread\'s list',
    'src/core/org/thread-ack.ts settleKnown': 'the steps a Known card takes: not a thread\'s list',
    'src/core/org/thread-ack.ts withAwaits': 'the waits a read shows: not a thread\'s list',
    'src/core/org/thread-benchmark.ts runBenchmarkPass': 'the benchmark\'s options (all tasks)',
    'src/core/org/thread-settle-run.ts closeDoneDays': 'the settle\'s options (tasks by id)',
    'src/core/org/thread-complete-close-run.ts closeOne': 'the completed-task close\'s options (tasks by id)',
    'src/core/org/thread-settle-run.ts settleNode': 'the settle\'s options (tasks by id)',
    'src/core/org/thread-handed-on.ts noteHandedOn': 'the hand-off record itself',
    'src/core/org/node-view-compute.ts pointersOf': 'a card\'s own list handed to the pointer rule (thread-task-ask.ts) as it is, stored nowhere',
    'src/core/org/node-view-compute.ts computeNodeView': 'the quiet tasks a view read his word to (its inputs): not a thread\'s list',
    'src/core/org/node-view.ts takeRows': 'the same quiet tasks, their new rows taken into a kept view\'s inputs: not a thread\'s list',
    'src/core/org/thread-popup.ts poppedIndex': 'the task list handed to the shared view (node-view.ts): not a thread\'s list',
    'src/core/org/thread-merged-ids.ts keepOldMergedIds': 'a count, not a list',
    'src/core/org/thread-one-shape-run.ts alone': 'how many tasks a repair run left out: a count, not a list',
    'src/ops/org-answer-shapes.ts threadRead': 'a read shape for a session, never stored',
    'src/ops/org-answer-shapes.ts threadRow': 'a read shape for a session, never stored',
    'src/ops/org-threads.ts': 'thread_update\'s input schema (the route checks and the door notes it)',
    'src/web/routes/org-threads-v1.ts': 'the thread_update and thread_create routes read tasks off the body into the patch',
  }
  function taskListWrites(): string[] {
    const out = new Set<string>()
    const re = /\.tasks\s*=(?![=>])|(?<=[{,]\s*)tasks(?=\s*:(?!\s*(?:readonly\b|string\b|number\b|boolean\b|[A-Z])))|(?<=\{\s*)tasks(?=\s*[,}])|(?<=\.\.\.[\w.]+,\s*)tasks(?=\s*[,}])/g
    for (const f of SRC.filter((x) => THREAD_CODE.test(x))) {
      const src = bare(f)
      for (const m of src.matchAll(re)) out.add(/^src\/(web\/routes|ops)\//.test(f) && !/^src\/ops\/org-answer-shapes/.test(f) ? f : `${f} ${fnAt(src, m.index!)}`)
    }
    return [...out].sort()
  }
  it('every write of a thread\'s task list is listed, and says whether it hands work on', () => {
    expect(taskListWrites()).toEqual(Object.keys(TASK_LIST_WRITES).sort())
  })
})
