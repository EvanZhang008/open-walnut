/**
 * Guard: a node's join refused only because its target waits on his decision is remembered and made
 * once the decision is over (experiment threads_join_later, src/core/org/thread-join-due.ts). The
 * class is enumerated from the source, call site by call site, so one more anywhere fails here until
 * it says how its refusal is kept:
 *   - every refusal of a join for that reason: the callers of joinRefusal, and every file whose words
 *     refuse a join so ("do not join it");
 *   - every call of mergeThreads (the one merge that refuses it) and every call of the store's
 *     mergeThread (the write most refusals reach), each classified with the behaviour test that proves
 *     its class: it reaches the store's write uncaught (kept there), it is a trial on a copy, it is
 *     Walnut's own merge (by agent: no mark, the thread check reads the pair again), or it is the status
 *     answer's, which merges no word of his (a proposal to the chat: nothing to keep).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
function srcFiles(dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...srcFiles(rel))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel)
  }
  return out
}
/** The calls of `fn` in a file, outside comments and its own definition. */
function callsIn(src: string, fn: string): number {
  return src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l) && !l.includes(`function ${fn}(`)).reduce((n, l) => n + (l.match(new RegExp(`\\b${fn}\\(`, 'g'))?.length ?? 0), 0)
}

const UNIT = 'tests/core/org/thread-join-later.test.ts'
const STORE = 'tests/core/org/thread-join-later-store.test.ts'
const E2E = 'tests/e2e/thread-join-later.test.ts'
type Way = 'write' | 'trial' | 'walnut' | 'deferred' | 'proposed'
/** The behaviour test that proves each class. */
const PROOF: Record<Way, [file: string, name: string]> = {
  write: [STORE, 'refused and kept, then made by the write of his answer, with one merged change'],
  trial: [STORE, 'a trial on a copy, refused, keeps nothing on the stored thread'],
  walnut: [UNIT, 'Walnut\'s own merge (by agent) leaves no mark and keeps today\'s words; his own is never refused'],
  deferred: [UNIT, 'the kept card reads exactly as the reply\'s own join made on the same threads'],
  proposed: [UNIT, 'the status answer\'s merge line of his thread into his waiting decision is neither made nor kept for later'],
}

/** Every call of mergeThreads, by file, in source order, with its class and why. */
const MERGE_THREADS: Record<string, Array<[Way, string]>> = {
  'src/core/org/threads-store.ts': [['write', 'mergeThread: uncaught inside mutateThreads']],
  'src/core/org/threads-model.ts': [
    ['trial', 'carryHisWords: a side step of another write, caught; the file stays as it was'],
    ['trial', 'the try of the merge the other way inside mergeThreads (thread-merge-way.ts): caught, only its words reach the refusal'],
    ['trial', 'the try of the stated merge inside mergeThreads before the join refusal names it: caught, it only decides whether the call is named'],
    ['write', 'splitMessageInto: uncaught in the split write; its moving thread exists only there, so nothing is kept and today\'s words stand'],
  ],
  'src/core/org/thread-join-check.ts': [['write', 'splitWhereItIs: uncaught in the split write, kept on the thread holding his message']],
  'src/core/org/thread-join-due.ts': [['deferred', 'the deferred join itself, by the merge\'s own rules']],
  'src/core/org/thread-tree-merge.ts': [['trial', 'a trial on a copy of another task\'s Threads: the target is on another node, so nothing is kept and today\'s words stand']],
  'src/core/org/thread-merge-left.ts': [['trial', 'leftUnsaidRefusal: a dry run that only asks whether the merge goes, before the session is asked what it leaves open; the write after it keeps the join']],
  'src/core/org/thread-audit-merge.ts': [['trial', 'losesNothing: a dry run on a two-card copy, merges nothing']],
  'src/core/org/thread-change-undo.ts': [['write', 'unsplit: the Undo of a split, uncaught in its one write; a refusal is said to him on the card (joined), so nothing is kept for later']],
  'src/core/org/organize/merge.action.ts': [['trial', 'applyMerge: a dry run inside the store\'s merge write, read by the three rules (guardWrite) and dropped; a pair that waits on his decision was refused before it (mergeRefusal), so no join is kept']],
  'src/core/org/thread-audit-rules.ts': [['trial', 'mergeTakes: a dry run that only asks whether the merge takes a pair']],
  // thread_create {from:"chat"}: into's dry run of every join before any is written (its refusal goes back to the session, nothing
  // written, nothing kept), and the open's join of every held message it takes onto its new thread (never a decision card).
  'src/core/org/thread-explicit-open.ts': [
    ['trial', 'attachChat: the dry run of every join before any is written; a refusal answers the session and writes nothing'],
    ['write', 'openChatThread: uncaught inside the open\'s write; the thread it joins is the one it opens, waiting on no decision of his'],
  ],
  // 2026-12-16: a thread of his words is only proposed to the chat; one holding none is never join-refused (joinRefusal needs his message), so nothing is kept.
  'src/core/sessions/status-thread-title.ts': [['proposed', 'the status answer\'s merge line: only a thread holding no word of his, caught; nothing is kept for later']],
}
/** Every call of the store's mergeThread, by file, with its class and why. */
const MERGE_THREAD: Record<string, Array<[Way, string]>> = {
  'src/web/routes/org-threads-v1.ts': [['write', 'thread_update merge_into: the caller\'s merge (a node\'s is kept; his is never refused)']],
  'src/core/org/reply-card-merged.ts': [['write', 'the reply\'s merge line at the turn end (writeMerges)']],
  'src/core/org/card-line-below.ts': [['write', 'a reply\'s merge line on a thread another node holds, at the turn end (linesForBelow)']],
  'src/core/org/thread-elsewhere.ts': [['write', 'thread_update merge_into on a thread another node holds, merged where both live (mergeElsewhere)']],
  'src/core/org/thread-tree-merge.ts': [['write', 'the merge after the move, on the node holding the target']],
  'src/core/org/organize/merge.action.ts': [['write', 'his Apply of a merge the Organize key proposed: the store\'s merge, uncaught here; a pair with a card waiting on his decision is refused before it (mergeRefusal in the write\'s `when`), whoever asks, and nothing is kept for later']],
  // His chat-only message: its when refuses a target waiting on his decision inside the lock (ThreadChangedError, never a join refusal), so nothing is kept; the message stays chat.
  'src/core/org/thread-chat-first.ts': [['write', 'the turn end joins his chat-only message to the one thread the node\'s lines wrote (joinTurn), by the node\'s writer']],
  'src/core/org/thread-explicit-open.ts': [['write', 'thread_create {from:"chat", into}: his chat-only messages of this turn go on the open thread the session named (attachChat), by the session\'s writer, through the store\'s write as thread_update merge_into does; its when skips one a turn end placed meanwhile (ThreadChangedError), any other refusal goes back to the call']],
  'src/core/org/thread-followup-joins.ts': [['write', 'threads_followup_joins: the store\'s merge, uncaught here; a branch of his message\'s thread read as the merge it means; its target is never one waiting on his decision (joinCandidates), and each caller writes the branch as asked when it is refused']],
}

describe('a node\'s join refused for his waiting decision is kept, wherever it is refused', () => {
  it('joinRefusal is called only in mergeThreads, and no other words refuse a join for that reason', () => {
    const callers = srcFiles().filter((f) => f !== 'src/core/org/thread-one-matter.ts' && /\bjoinRefusal\(/.test(code(f)))
    expect(callers, 'a new caller of joinRefusal: throw its refusal with carryJoin so the write can keep it').toEqual(['src/core/org/threads-model.ts'])
    const words = srcFiles().filter((f) => /do not join it/.test(code(f))).sort()
    expect(words, 'a new refusal of a join onto a decision waiting on him: build it with joinRefusal so it carries its join').toEqual(['src/core/org/thread-join-later.ts', 'src/core/org/thread-one-matter.ts'])
  })

  for (const [fn, table] of [['mergeThreads', MERGE_THREADS], ['mergeThread', MERGE_THREAD]] as const) {
    it(`every call of ${fn} is classified, call by call, with the test of its class`, () => {
      const found: Record<string, number> = {}
      for (const f of srcFiles()) {
        if (fn === 'mergeThread' && f === 'src/core/org/threads-store.ts') continue
        const n = callsIn(read(f), fn)
        if (n) found[f] = n
      }
      expect(found, `a new call of ${fn}: classify it here (reaches the store's write, a trial copy, Walnut's own, or a proposal)`).toEqual(
        Object.fromEntries(Object.entries(table).map(([f, calls]) => [f, calls.length])),
      )
      for (const calls of Object.values(table)) for (const [way] of calls) {
        const [file, name] = PROOF[way]
        expect(read(file).includes(`it('${name.replace(/'/g, "\\'")}'`), `${way}: no test "${name}" in ${file}`).toBe(true)
      }
    })
  }

  it('the real reply path is proved end to end', () => {
    expect(read(E2E)).toContain('is kept, then made by his answer: one thread holds his remark, and its id reads as the kept thread')
  })
})
