/**
 * Guard: a node's join refused only because its target waits on his decision is remembered and made
 * once the decision is over (experiment threads_join_later, src/core/org/thread-join-due.ts). The
 * class is enumerated from the source, call site by call site, so one more anywhere fails here until
 * it says how its refusal is kept:
 *   - every refusal of a join for that reason: the callers of joinRefusal, and every file whose words
 *     refuse a join so ("do not join it");
 *   - every call of mergeThreads (the one merge that refuses it) and every call of the store's
 *     mergeThread (the write most refusals reach), each classified with the behaviour test that proves
 *     its class: it reaches the store's write uncaught (kept there), it is caught and marked in its own
 *     write, it is a trial on a copy, or it is Walnut's own merge (by agent: no mark, the thread check
 *     reads the pair again).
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
type Way = 'write' | 'marked' | 'trial' | 'walnut' | 'deferred'
/** The behaviour test that proves each class. */
const PROOF: Record<Way, [file: string, name: string]> = {
  write: [STORE, 'refused and kept, then made by the write of his answer, with one merged change'],
  marked: [UNIT, 'the status answer\'s merge line refused for his waiting decision is kept in its own write'],
  trial: [STORE, 'a refusal met outside a write (the Stop check\'s trial on a copy) is kept too; switch off, it is not'],
  walnut: [UNIT, 'Walnut\'s own merge (by agent) leaves no mark and keeps today\'s words; his own is never refused'],
  deferred: [UNIT, 'the deferred join keeps his question its own: one still waiting for its answer is not merged'],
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
  'src/core/org/reply-card-stop.ts': [['trial', 'the Stop check\'s trial on a copy: kept with rememberRefusedJoin']],
  'src/core/org/thread-tree-merge.ts': [['trial', 'a trial on a copy of another task\'s Threads: the target is on another node, so nothing is kept and today\'s words stand']],
  'src/core/org/thread-audit-merge.ts': [['trial', 'losesNothing: a dry run on a two-card copy, merges nothing']],
  'src/core/org/thread-audit-rules.ts': [['trial', 'mergeTakes: a dry run that only asks whether the merge takes a pair']],
  'src/core/org/thread-one-reply.ts': [['walnut', 'Walnut\'s grouping of threads one reply answered (by agent)']],
  'src/core/org/thread-answered-check.ts': [['walnut', 'Walnut\'s grouping of questions one answer covers (by agent)']],
  'src/core/sessions/status-thread-title.ts': [['marked', 'the status answer\'s merge line (the node\'s, task:<id>): caught, marked in the same write']],
}
/** Every call of the store's mergeThread, by file, with its class and why. */
const MERGE_THREAD: Record<string, Array<[Way, string]>> = {
  'src/web/routes/org-threads-v1.ts': [['write', 'thread_update merge_into: the caller\'s merge (a node\'s is kept; his is never refused)']],
  'src/core/org/reply-card-merged.ts': [['write', 'the reply\'s merge line at the turn end (writeMerges)']],
  'src/core/org/thread-tree-merge.ts': [['write', 'the merge after the move, on the node holding the target']],
  'src/core/org/thread-audit-merge.ts': [['walnut', 'the thread check\'s merge (by agent)'], ['walnut', 'the thread check\'s merge across tasks (by agent)']],
  'src/core/org/thread-for-now.ts': [['walnut', 'the turn end\'s judge (by agent)']],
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
      expect(found, `a new call of ${fn}: classify it here (reaches the store's write, caught and marked, a trial copy, or Walnut's own)`).toEqual(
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
