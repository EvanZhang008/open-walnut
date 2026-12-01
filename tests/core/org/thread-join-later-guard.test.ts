/**
 * Guard: a join refused only because its target waits on his decision is remembered and made once
 * the decision is over (experiment threads_join_later, src/core/org/thread-join-due.ts). The class is
 * enumerated from the source, so a NEW member fails here until it says how its join is kept:
 *   - every refusal of a join for that reason: the calls of joinRefusal, each throwing its join with
 *     carryJoin, and every file whose words refuse a join so ("do not join it");
 *   - every caller of mergeThreads (the one merge that refuses it), each listed with the way its
 *     refusal reaches a write that keeps the join, or why it is no join the user's node asked;
 *   - the one place that keeps and makes them: the store's locked write (mutateThreads), which every
 *     write passes, and the deferred join goes through mergeThreads itself.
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

type Way = 'write' | 'remembered' | 'none'
/** Each file that calls mergeThreads: how a join it asks, refused for his waiting decision, is kept. */
const CALLERS: Record<string, { way: Way; why: string }> = {
  'src/core/org/threads-store.ts': { way: 'write', why: 'mergeThread runs it inside mutateThreads uncaught: the write keeps the join (the reply\'s merge line, thread_update merge_into, the turn end\'s judge)' },
  'src/core/org/threads-model.ts': { way: 'write', why: 'splitMessageInto (a split into a thread) runs inside the store\'s split write, uncaught; its moving thread exists only in that write, so nothing is kept and today\'s words stand. carryHisWords only tries a side step of another write and leaves the file as it was' },
  'src/core/org/thread-join-check.ts': { way: 'write', why: 'splitWhereItIs runs inside the store\'s split write, uncaught: the write keeps the join on the thread that holds his message' },
  'src/core/org/thread-join-due.ts': { way: 'none', why: 'the deferred join itself, made only once the target no longer waits' },
  'src/core/org/reply-card-stop.ts': { way: 'remembered', why: 'the Stop check\'s trial on a copy: a refusal is kept at once (rememberRefusedJoin) and told as kept' },
  'src/core/org/thread-tree-merge.ts': { way: 'none', why: 'a trial on a copy of another task\'s Threads: the target lives on another node, and a join across nodes would need a move inside the lock; refused in today\'s words, so nothing is promised' },
  'src/core/org/thread-audit-merge.ts': { way: 'none', why: 'losesNothing: a dry run on a two-card copy to compare what he would see; it merges nothing' },
  'src/core/org/thread-audit-rules.ts': { way: 'none', why: 'mergeTakes: a dry run that only asks whether the merge takes a pair' },
  'src/core/org/thread-one-reply.ts': { way: 'none', why: 'Walnut\'s own grouping of threads one reply answered (by agent), never a join a node asked; the thread check reads the pair again' },
  'src/core/org/thread-answered-check.ts': { way: 'none', why: 'Walnut\'s own grouping of questions one answer covers (by agent); a refused one is left as its own, as before' },
  'src/core/sessions/status-thread-title.ts': { way: 'none', why: 'a title the status question names as another thread\'s: Walnut\'s own merge, its refusal leaves the title held and asked again' },
}

describe('a join refused for his waiting decision is kept, wherever it is refused', () => {
  it('joinRefusal is called only in mergeThreads, and the refusal carries its join', () => {
    const callers = srcFiles().filter((f) => f !== 'src/core/org/thread-one-matter.ts' && /\bjoinRefusal\(/.test(code(f)))
    expect(callers, 'a new caller of joinRefusal: throw its refusal with carryJoin and let it reach mutateThreads, or keep it with rememberRefusedJoin').toEqual(['src/core/org/threads-model.ts'])
    expect(code('src/core/org/threads-model.ts')).toMatch(/const apart = joinRefusal\([^\n]*\n\s*if \(apart\) throw carryJoin\(new ThreadError\('bad_input', 409, apart\), \{ from: fromId, into: intoId, by, \.\.\.\(opts\.replyTurn \? \{ turn: opts\.replyTurn \} : \{\}\) \}\);/)
  })

  it('no other words refuse a join for that reason', () => {
    const words = srcFiles().filter((f) => /do not join it/.test(code(f))).sort()
    expect(words, 'a new refusal of a join onto a decision waiting on him: build it with joinRefusal so it carries its join').toEqual(['src/core/org/thread-join-later.ts', 'src/core/org/thread-one-matter.ts'])
  })

  it('every caller of mergeThreads is listed with how a refused join is kept', () => {
    const found = srcFiles().filter((f) => /\bmergeThreads\(/.test(code(f).replace(/export function mergeThreads\(/, ''))).sort()
    expect(found, 'a new caller of mergeThreads: list it here with how a join refused for his waiting decision is kept').toEqual(Object.keys(CALLERS).sort())
    for (const [f, c] of Object.entries(CALLERS)) {
      if (c.way === 'remembered') expect(code(f), f).toMatch(/rememberRefusedJoin\(taskId, err\)/)
    }
  })

  it('the one place: the store\'s locked write keeps refused joins and makes the due ones, through mergeThreads', () => {
    const store = code('src/core/org/threads-store.ts')
    const body = store.slice(store.indexOf('async function mutateThreads<R>('), store.indexOf('function reportJoinsDue('))
    // Every write passes `step`, which runs `mutate`; with the switch on that is withJoinsLater around it, before the first run.
    expect(body).toMatch(/if \(joinLaterNow\(\)\) mutate = withJoinsLater\(mutate, later\);\s*const step = /)
    expect(body).toMatch(/const res = mutate\(cur\);/)
    // The push and the decision ids read the file with the joins made (res.file is the wrapper's).
    expect(body).toMatch(/entered = enteredNeeds\(cur, res\.file\);/)
    expect(body).toMatch(/if \(later\.refused\) throw new ThreadError\(/)
    // No other function of the store keeps or makes them.
    expect(store.match(/\bwithJoinsLater\(/g)).toHaveLength(1)
    expect(store).not.toMatch(/\bjoinsDue\(|\bmutateOrMark\(/)
    const due = code('src/core/org/thread-join-due.ts')
    expect(due).toMatch(/const res = mutateOrMark\(cur, mutate, later\);\s*later\.due = joinsDue\(res\.file, new Date\(\)\.toISOString\(\)\);/)
    expect(due).toMatch(/cur = mergeThreads\(withoutMark\(cur, id\), id, intoId, mark\.by, at, mark\.turn \? \{ replyTurn: mark\.turn \} : \{\}\)\.file;/)
    // Nothing in it waits on I/O: no import of a store, the file system or a model.
    expect(due).not.toMatch(/from '(?:node:fs|\.\/threads-store\.js|\.\.\/fast-model-call\.js)'|\bawait\b/)
  })
})
