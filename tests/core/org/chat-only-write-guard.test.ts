/**
 * Guard: a chat-only thread that any write changes is a card from then on, so no
 * turn end removes it (src/core/org/thread-chat-only-write.ts, run in the store's one write path,
 * threads-store.ts mutateThreads). Review 2026-12-17, F1: a node's thread_update put a decision on a
 * chat-only thread (state, ask, options) and the turn end removed the thread, its decision and its task
 * link with it, as the "still chat" check read a hand-picked list of fields.
 *
 * The rule takes the mark off on every write but those that say `keepsChatOnly`: his own message's
 * filing and Walnut's own bookkeeping. Every function of the store that writes threads is listed here
 * as one that takes the mark off or one that keeps it, with why; a new one fails until it is listed,
 * and one that keeps the mark without being listed so fails too. The same for every other source file
 * that passes `keepsChatOnly` to writeThreadsFor.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { chatOnlyAfterWrite } from '../../../src/core/org/thread-chat-only-write.js'
import { emptyThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** The code without comment lines (a word in a comment changes nothing). */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')
const STORE = 'src/core/org/threads-store.ts'

/** The store's writes that keep the mark, and why each is no word of the node's (or his) on the thread. */
const KEEPS: Record<string, string> = {
  fileThreadMessage: 'his own message\'s filing: it opens the chat-only thread, or adds his words to one',
  markNeedsBuzzed: 'the phone push\'s own mark',
  markAskRead: 'the mark that his ask was read',
  markFullTold: 'the mark of what the session was told in full',
  setRequestReadable: 'the readable version of his request, made by Walnut',
  updateReplyDeliveries: 'the delivery state of his message to the session',
  noteSentToSession: 'the session his message was sent to',
  noteWordsTakenBack: 'his own words taken back unread: his act on them, never the node tracking the thread',
  noteClosesTold: 'the mark that a close was told',
  noteThreadsRechecked: 'the status check\'s recheck marks',
  noteSnoozesEnded: 'the mark that a snooze\'s time came and was dealt with',
  putDefaultWaits: 'the time of a wait nobody chose: no word of the node\'s on the thread',
  noteThreadsWipTold: 'the mark that the node was told of a wip nobody works on',
  setThreadAnswers: 'the chat\'s own reply kept under his message (thread-answers.ts); the line\'s words are written by the line\'s own write',
}
/** The store's writes that take the mark off: each is a word of the node's or his on the thread. */
const CLEARS: Record<string, string> = {
  noteHandQuoted: 'a hand-off of the node\'s quoting his words',
  holdHandedAnswers: 'a hand-off\'s answers held',
  takeHandQuoted: 'a hand-off\'s settle',
  branchOutFiled: 'his Branch out',
  openNodeThread: 'the node opens a thread',
  patchThread: 'the node\'s thread_update (state, ask, options, title, tasks, snooze, ...); Walnut\'s own patch keeps it (WALNUT_KEEPS)',
  undoAckPress: 'his Undo',
  mergeThread: 'a merge into it, or of it',
  markMergedThere: 'a merge across nodes',
  keepMergedIdsOn: 'a merge across nodes',
  splitThread: 'a split',
  splitApartOut: 'a line\'s apart split',
  moveThreadNow: 'a move',
  writeOwnThreads: 'the node\'s own threads written',
  placeTaskAsk: 'the task\'s decision placed on it',
  endAnsweredThere: 'his answer on a card of another task, which ends the question this one asked him',
  reopenAnsweredThere: 'that answer taken back: the question this one asked waits on him again',
  sweepClosedThreads: 'a closed thread swept',
  writeThreadsFor: 'Walnut\'s own write: takes the mark off unless its caller keeps it (listed below)',
}
/** The store's writes that keep the mark only when Walnut itself writes (`by === 'agent'`): its own write never makes his held chat a card (review 2026-12-20 C14). */
const WALNUT_KEEPS = new Set(['patchThread'])
/** Other source files that pass keepsChatOnly to writeThreadsFor, and why. */
const KEEPS_ELSEWHERE: Record<string, string> = {
  'src/core/org/turn-wrote.ts': 'the turn\'s marks (markTurnLines)',
  'src/core/org/thread-entry-read.ts': 'entry stamps (settleEntries)',
  'src/core/org/request-titles.ts': 'the title of a Request: no word of the node\'s on the thread',
}

/** Each top-level function of `src` that calls mutateThreads, with whether it keeps the mark. */
function storeWrites(src: string): Map<string, boolean> {
  const out = new Map<string, boolean>()
  const starts = [...src.matchAll(/\n(?:export )?(?:async )?function (\w+)\s*[<(]/g)]
  starts.forEach((m, i) => {
    const name = m[1]!
    if (name === 'mutateThreads') return
    const body = src.slice(m.index!, starts[i + 1]?.index ?? src.length)
    if (!/\bmutateThreads\(/.test(body)) return
    // Kept only on Walnut's own write: the node's and his still take the mark off.
    const walnutOnly = /by === 'agent' \? \{ keepsChatOnly: true as const \} : \{\}/.test(body)
    out.set(name, !walnutOnly && /\bkeepsChatOnly: true\b/.test(body))
    if (walnutOnly && !WALNUT_KEEPS.has(name)) out.set(`${name} keeps the mark on Walnut's write and is not in WALNUT_KEEPS`, true)
  })
  return out
}

/** What a source of the store fails of the guard: an unlisted write, a write listed on the wrong side. */
function faults(src: string): string[] {
  const out: string[] = []
  for (const [name, keeps] of storeWrites(src)) {
    if (name === 'writeThreadsFor') { if (!(name in CLEARS)) out.push(name); continue }
    if (keeps && !(name in KEEPS)) out.push(`${name} keeps the chat-only mark and is not listed in KEEPS`)
    if (!keeps && !(name in CLEARS)) out.push(`${name} writes threads and is not listed in CLEARS (or keeps the mark without saying so)`)
  }
  for (const name of [...Object.keys(KEEPS), ...Object.keys(CLEARS)]) if (!storeWrites(src).has(name)) out.push(`${name} is listed and writes no threads`)
  return out
}

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`
    return e.isDirectory() ? walk(p) : /\.ts$/.test(e.name) ? [p] : []
  })
}

describe('every write that changes a chat-only thread takes its mark off, but his filing and Walnut\'s bookkeeping', () => {
  const src = code(read(STORE))

  it('the store\'s one write path runs the rule on every write that does not keep the mark', () => {
    const body = src.slice(src.indexOf('async function mutateThreads<R>('), src.indexOf('\n}\n', src.indexOf('async function mutateThreads<R>(')))
    expect(body).toMatch(/if \(!opts\.keepsChatOnly\) \{\n\s*const followed = mutate;\n\s*mutate = \(cur\) => \{ const r = followed\(cur\); return \{ \.\.\.r, file: chatOnlyAfterWrite\(cur, r\.file\) \}; \};\n\s*\}/)
    // writeThreadsFor passes its caller's word through, and nothing else sets it.
    expect(src).toMatch(/\.\.\.\(opts\.keepsChatOnly \? \{ keepsChatOnly: true as const \} : \{\}\)/)
  })

  it('every function of the store that writes threads is listed, on the side its source says', () => {
    expect(faults(src)).toEqual([])
    for (const [name, keeps] of storeWrites(src)) if (name !== 'writeThreadsFor') expect(keeps, name).toBe(name in KEEPS)
  })

  it('every other source file that keeps the mark is listed', () => {
    const found = walk('src').filter((f) => f !== STORE && /\bkeepsChatOnly: true\b/.test(code(read(f))))
    expect(found.sort()).toEqual(Object.keys(KEEPS_ELSEWHERE).sort())
  })

  it('the guard catches a new write that is not listed, and a write that keeps the mark unlisted', () => {
    const added = src.replace('\nexport async function patchThread(', '\nexport async function snoozeThread(taskId: string) {\n  await mutateThreads(taskId, (cur) => ({ file: cur, out: null }));\n}\nexport async function patchThread(')
    expect(added).not.toBe(src)
    expect(faults(added)).toEqual(['snoozeThread writes threads and is not listed in CLEARS (or keeps the mark without saying so)'])
    const kept = src.replace('\nexport async function patchThread(', '\nexport async function snoozeThread(taskId: string) {\n  await mutateThreads(taskId, (cur) => ({ file: cur, out: null }), { keepsChatOnly: true });\n}\nexport async function patchThread(')
    expect(faults(kept)).toEqual(['snoozeThread keeps the chat-only mark and is not listed in KEEPS'])
  })
})

describe('chatOnlyAfterWrite', () => {
  const p: OrgThread = { id: 'th-p', title: 'also the compost lid', state: 'new', createdAt: '2026-12-16T09:40:00.000Z', updatedAt: '2026-12-16T09:40:00.000Z', messages: [{ id: 'm1', text: 'also the compost lid', at: '2026-12-16T09:40:00.000Z', via: 'chat', by: 'human' }], forNow: '2026-12-16T09:40:00.000Z', chatOnly: '2026-12-16T09:40:00.000Z' } as unknown as OrgThread
  const other = { ...p, id: 'th-c', title: 'Compost', state: 'answered', forNow: undefined, chatOnly: undefined } as unknown as OrgThread
  const file = (...threads: OrgThread[]): ThreadsFile => ({ ...emptyThreads('garden'), threads })

  it('a write that changed it (any field) takes the mark off and leaves forNow', () => {
    for (const change of [{ state: 'needs', ask: 'Venue A or B?', options: ['A', 'B'] }, { title: 'Compost lid' }, { tasks: ['task-acme'] }, { snoozed: { until: '2026-12-20T00:00:00.000Z' } }]) {
      const made = chatOnlyAfterWrite(file(p, other), file({ ...p, ...change } as OrgThread, other))
      const t = made.threads.find((x) => x.id === 'th-p')!
      expect(t.chatOnly, JSON.stringify(change)).toBeUndefined()
      expect(t.forNow).toBe(p.forNow)
    }
  })

  it('a write that left it as it was, rebuilt or not, keeps it; a thread the write made keeps its own', () => {
    const same = file(other, { ...p })
    expect(chatOnlyAfterWrite(file(p, other), same)).toBe(same)
    const made = file(p, other)
    expect(chatOnlyAfterWrite(file(other), made)).toBe(made)
    // Another thread's change moves nothing on it.
    const changedOther = chatOnlyAfterWrite(file(p, other), file(p, { ...other, state: 'working' } as OrgThread))
    expect(changedOther.threads.find((x) => x.id === 'th-p')!.chatOnly).toBe(p.chatOnly)
  })
})
