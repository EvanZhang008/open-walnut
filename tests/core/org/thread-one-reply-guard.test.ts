/**
 * The class of the 2026-11-26 report (two of his questions, one reply, both marked answered with
 * no summary: neither had a card for 84 minutes): every write that lands an answer of the node on
 * his message, or turns a thread answered, leaves cards that say one reply as ONE thread
 * (src/core/org/thread-one-reply.ts).
 *
 * Enumerated from the source, so a new way to write an answer or an answered state fails here
 * until it is listed with how it keeps one reply on one card.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const STORE = 'src/core/org/threads-store.ts'

function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    return e.isDirectory() ? srcFiles(rel) : e.name.endsWith('.ts') ? [rel] : []
  })
}
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
const calls = (src: string, fn: string) => code(src).split('\n').filter((l) => !new RegExp(`function ${fn}\\(`).test(l) && new RegExp(`(^|[^.\\w])${fn}\\(`).test(l)).length

/** Each top-level function of a file, by name, with its body (up to the next top-level declaration). */
function functionsOf(src: string): Map<string, string> {
  const out = new Map<string, string>()
  const starts = [...src.matchAll(/^(?:export )?(?:async )?function (\w+)[(<]/gm)]
  starts.forEach((m, i) => {
    const end = src.slice(m.index! + 1).search(/^(?:export |async function |function |const |let |interface |type |\/\*\*)/m)
    const next = starts[i + 1]?.index ?? src.length
    out.set(m[1], src.slice(m.index!, Math.min(next, end < 0 ? src.length : m.index! + 1 + end + 4000)))
  })
  return out
}

/** Every file that puts an answer on a message of his (the model's setAnswers), and how one reply stays on one card there. */
const ANSWER_WRITERS: Record<string, { calls: number; how: string }> = {
  [STORE]: { calls: 1, how: 'setThreadAnswers: the answers read from the node\'s chat; mergeOneReply in the same locked write' },
  'src/core/org/thread-answered-check.ts': { calls: 1, how: 'answerOne, reached only through markAnsweredGroup: the questions the reply answers merge before the mark, and a reply another thread carries is not written' },
}

/** Every exported write of the store that goes through the model's updateThread (a state may turn answered there). */
const STATE_WRITERS: Record<string, 'merges' | 'apart'> = {
  // The node's lines (a reply's card lines, the status question's): mergeOneReply in the same locked write.
  writeOwnThreads: 'merges',
  // One named thread, by a node's own op or by him, read back by its id: what it leaves apart stays apart
  // (the thread check that joined such cards was removed with threads_audit; with it off they were never joined).
  patchThread: 'apart',
}

/** Every other write of Walnut's own on a node's threads (writeThreadsFor), and why it leaves no two cards saying one reply; whatever one did leave is joined at the thread check. */
const OWN_WRITERS: Record<string, { calls: number; why: string }> = {
  'src/core/org/thread-answered-check.ts': { calls: 1, why: 'markAnsweredGroup: merges the questions the reply answers before it marks' },
  'src/core/org/thread-join-check.ts': { calls: 1, why: 'moves a remark (it asks nothing) or splits a message out, and a split-out thread never joins (splitOut)' },
  'src/core/org/held-threads.ts': { calls: 1, why: 'a thread that holds a letter or a Board choice: such a thread never joins' },
  'src/core/org/thread-report-ask.ts': { calls: 1, why: 'stores a decision id on a thread that asks him: no answer and no state' },
  'src/core/org/thread-ended.ts': { calls: 1, why: 'closes threads whose work ended: a closed thread is no card' },
  'src/core/org/thread-settle-run.ts': { calls: 2, why: 'closes threads with nothing left for him, and done threads a day on (thread-settle.ts): a closed thread is no card' },
  'src/core/org/thread-complete-close-run.ts': { calls: 1, why: 'closes a completed task\'s answered threads into Done (thread-complete-close.ts): a closed thread is no card' },
  'src/core/org/thread-ack.ts': { calls: 1, why: 'settles a thread after his Acknowledge or reaction: one he acknowledged never joins' },
  'src/core/org/thread-supersede.ts': { calls: 2, why: 'sets aside or closes a thread a newer ask replaced: pending or closed, never answered' },
  'src/core/org/thread-explicit-open.ts': { calls: 1, why: 'openChatThread (threads_explicit_open): opens one thread for his chat at the session\'s call, or makes his own chat-only thread that card; it lands no answer and joins no cards' },
  'src/core/org/thread-chat-first.ts': { calls: 1, why: 'leaveAsChat: removes a chat-only thread holding only his chat words, or takes its marks off; lands no answer and changes no state' },
  'src/core/org/thread-for-now.ts': { calls: 2, why: 'writeMarks: takes the filed-for-now mark off a thread and stores why it stays apart; apartOverWalnut: takes a parent Walnut gave off a thread the node keeps apart and stores why; neither lands an answer or changes a state' },
  'src/core/org/thread-parents.ts': { calls: 2, why: 'names or renames a parent over threads (threads_layers): only their branchOf changes; it lands no answer and joins no cards' },
  'src/core/org/thread-handed-settle.ts': { calls: 1, why: 'settleHandedHolds: puts the requests found and their settle time on hand-off rows; it lands no answer (a fill goes through setThreadAnswers, which merges) and changes no state' },
  'src/core/org/thread-entry-read.ts': { calls: 1, why: 'settleEntries: stores the entry a list read served (when the thread entered its group) on threads whose stamp it saw; it lands no answer and changes no state' },
  'src/core/org/organize/merge.action.ts': { calls: 1, why: 'splitBack: a merge of the Organize key undone in one write; the messages the merge brought in go back out with the answers they had, so it lands no new answer and turns no thread answered' },
  'src/core/org/organize/guards.ts': { calls: 1, why: 'guardedWrite: the Organize key\'s close of threads he has seen; it only closes cards, so it lands no answer, turns no thread answered and joins no cards' },
  'src/web/routes/thread-items-v1.ts': { calls: 1, why: 'POST /org/thread-items (threads_requests, thread-message-numbers.ts): sets a reply\'s TL;DR, reply-to or snooze, a message\'s reply-to or the artifacts by id; it lands no answer, changes no state and joins no cards' },
  'src/core/org/thread-audit-merge.ts': { calls: 1, why: 'keepState: gives a card Walnut merged back the state it had, when every message on it has its answer; it lands no answer and joins no cards' },
  'src/core/org/turn-wrote.ts': { calls: 1, why: 'markTurnLines: puts a turn\'s mark on threads its accepted card lines named (turnWrites only); it lands no answer and changes no state' },
  'src/core/org/act-reply-read.ts': { calls: 1, why: 'readActReplies: marks the whole reply already under his act nothing new for him (forAct); it lands no answer, moves no state and joins no cards' },
  'src/web/routes/org-threads-sweep-v1.ts': { calls: 2, why: 'the sweep\'s "Acknowledge all before" and its Undo (thread-sweep-batch.ts): only the read marks of answers and node entries move; it lands no answer, changes no state and joins no cards' },
  'src/core/org/done-turn-end.ts': { calls: 1, why: 'undoLate: puts back the description and state a card held before a line a late Done check verdict read handed, only while the card still holds exactly what that line wrote; it lands no answer and joins no cards' },
  'src/core/org/thread-compact-run.ts': { calls: 4, why: 'compactOne, undoCompact, keepApart and dropSpentUndos: store one thread\'s compact record (the combined words and the parts they stand for), leave it as the memory of his Undo or of a node\'s apart, or take that memory off once none of its replies is unread; the replies stay as stored, so it lands no answer, moves no state and joins no cards' },
}

describe('every write that lands an answer or turns a thread answered keeps one reply on one card', () => {
  it('every write of Walnut\'s own through writeThreadsFor( is listed with why it leaves no such pair', () => {
    const found: Record<string, number> = {}
    for (const f of srcFiles('src')) {
      if (f === STORE) continue
      // Called as a store method too (store.writeThreadsFor).
      const n = code(read(f)).split('\n').filter((l) => /\bwriteThreadsFor\(/.test(l)).length
      if (n) found[f] = n
    }
    expect(found, 'a new write of Walnut\'s own on a node\'s threads: say why it cannot leave two cards saying one reply (or merge there), and list it').toEqual(
      Object.fromEntries(Object.entries(OWN_WRITERS).map(([f, v]) => [f, v.calls])),
    )
    for (const [f, v] of Object.entries(OWN_WRITERS)) expect(v.why.length, f).toBeGreaterThan(20)
  })

  it('a thread a split took out of another is marked, and never joins', () => {
    const model = read('src/core/org/threads-model.ts')
    const split = model.slice(model.indexOf('export function splitThreadMessage('), model.indexOf('export function splitMessageInto('))
    // A split makes its thread through the one builder of a thread from his message, which marks it.
    expect(split).toContain('hisMessageThread(moved,')
    expect(split).toContain('{ split: at }')
    const builder = model.slice(model.indexOf('export function hisMessageThread('), model.indexOf('export function newThreadMessageId('))
    expect(builder).toContain('splitOut: how.split')
    // No other place in a split names a thread id: a second builder of a split-out thread would need the mark too.
    expect(calls(split, 'newThreadId')).toBe(0)
    const one = read('src/core/org/thread-one-reply.ts')
    expect(one.slice(one.indexOf('function saysReply('), one.indexOf('export interface OneReplyMerge'))).toContain('if (t.splitOut) return null')
  })

  it('every caller of the model\'s setAnswers( is listed', () => {
    const found: Record<string, number> = {}
    for (const f of srcFiles('src')) {
      if (f === 'src/core/org/threads-model.ts') continue
      const n = calls(read(f), 'setAnswers')
      if (n) found[f] = n
    }
    expect(found, 'a new place writes an answer onto his message: run mergeOneReply in that write (with the file before it), and list it here').toEqual(
      Object.fromEntries(Object.entries(ANSWER_WRITERS).map(([f, v]) => [f, v.calls])),
    )
  })

  it('every exported store write through updateThread( is listed, and the ones that merge do so against the file before the write', () => {
    const fns = functionsOf(read(STORE))
    const writers = [...fns].filter(([name, body]) => new RegExp(`^export (async )?function ${name}\\b`).test(body) && calls(body, 'updateThread') > 0).map(([name]) => name).sort()
    expect(writers, 'a new store write can turn a thread answered: merge there (mergeOneReply with the file before), or say why it may leave them apart, and list it').toEqual(Object.keys(STATE_WRITERS).sort())
    for (const name of ['setThreadAnswers', 'writeOwnThreads']) {
      const body = code(fns.get(name)!)
      // Three arguments: the file after, the time, the file before (only a card that came to say the reply in this write joins).
      expect(body, name).toMatch(/mergeOneReply\([^(),]+(?:\([^()]*\))?[^(),]*,[^,]+,\s*[\w.]+\)/)
      expect(body, name).toContain('saidOneReply(taskId, joined')
    }
    expect(code(fns.get('patchThread')!)).not.toContain('mergeOneReply(')
  })

  it('the answered check merges before it marks, and never puts one reply under two threads', () => {
    const src = read('src/core/org/thread-answered-check.ts')
    const group = src.slice(src.indexOf('export function markAnsweredGroup('), src.indexOf('export function markAnswered('))
    expect(group.indexOf('mergeThreads(')).toBeGreaterThan(0)
    expect(group.indexOf('answerOne(')).toBeGreaterThan(group.indexOf('mergeThreads('))
    expect(group.indexOf('if (carried) return')).toBeLessThan(group.indexOf('answerOne('))
    // Its write goes through that function, and nothing else in the file calls answerOne.
    expect(calls(src, 'answerOne')).toBe(1)
    expect(src).toMatch(/writeThreadsFor\(taskId, \(cur\) => \{\s*const r = markAnsweredGroup\(/)
    // One title for the kept thread, built in one place.
    expect(src).toContain("import { titledForAll } from './thread-one-reply.js'")
    expect(calls(src, 'function titledForAll')).toBe(0)
  })

  it('mergeOneReply is called only by the store\'s two writes', () => {
    const found: Record<string, number> = {}
    for (const f of srcFiles('src')) {
      if (f === 'src/core/org/thread-one-reply.ts') continue
      const n = calls(read(f), 'mergeOneReply')
      if (n) found[f] = n
    }
    expect(found).toEqual({ [STORE]: 2 })
  })
})

