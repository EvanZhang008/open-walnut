/**
 * Guard, the class (review round 1b): the latest line follows the state at every door. The rule
 * lives in one place (thread-latest-write.ts latestFollowsState) and runs where every write of a
 * node's threads passes (threads-store.ts mutateThreads, the file and the database alike). Before,
 * it was in updateThread only, and his message filed in a thread (fileMessage) and a moved copy
 * meeting his words (mergeMovedCopy) moved the state and kept a "Needs you" line on a working card.
 *
 * Read from the source: every function of threads-model.ts that writes a thread's `state` is listed
 * with what it is; the store's write step runs the rule on what each mutation made; and the
 * threads are written nowhere but in that step.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '')

function fnAt(src: string, at: number): string {
  const all = [...src.slice(0, at).matchAll(/\n(?:export )?(?:async )?function (\w+)\(/g)]
  return all.length ? all[all.length - 1][1] : '<top>'
}

/** Each function of the model that writes a thread's state, and what it is. All reach the store through mutateThreads. */
const STATE_WRITERS: Record<string, string> = {
  '<top>': 'a message of his opening a new thread (its first state)',
  hisMessageThread: 'a new thread for his message',
  normalizeThread: 'reading a stored thread back (an unknown state reads new): no move',
  fileMessage: 'his message filed in a thread turns it working',
  updateThread: 'a patch (its state, an answer taken off, a summary out of his sight, a reopen)',
  moveThreadOut: 'the tombstone a move leaves keeps the state',
  moveThreadIn: 'a moved copy arriving keeps a closed one\'s state',
  mergeMovedCopy: 'a moved copy meeting his words in the source turns working',
  addMovedMessages: 'a copy he closed here keeps its state',
  boxActOn: 'his act in the last unread box of a card still owing him a question takes the state his Acknowledge gives (ackOwedState: working or pending, never answered)',
  openThread: 'a thread a node opens (its first state)',
  mergeThreads: 'a merge that puts a moving unread result on top brings the card in his sight (thread-merge-carry.ts raises)',
}

describe('the latest line follows the state at every door', () => {
  it('every function of the model that writes a state is listed', () => {
    const src = code('src/core/org/threads-model.ts')
    const found = new Set<string>()
    for (const m of src.matchAll(/\.state\s*=(?![=>])|(?<=[{,]\s*)state\s*:\s*(?!ThreadState\b|string\b|'[a-z]+' \|)/g)) found.add(fnAt(src, m.index!))
    expect([...found].sort(), 'a new place that writes a thread\'s state: it must reach the store through mutateThreads, where latestFollowsState runs; list it here').toEqual(Object.keys(STATE_WRITERS).sort())
  })

  it('the store\'s write step runs the rule on what each mutation made, and nothing else writes the threads', () => {
    const store = code('src/core/org/threads-store.ts')
    // The last wrapper of the mutation, so the joins and folds the wrappers make are under it too; the step then runs it.
    expect(store).toMatch(/const made = mutate;\s*mutate = \(cur\) => \{ const r = made\(cur\); return \{ \.\.\.r, file: latestFollowsState\(cur, r\.file\) \}; \};[\s\S]*?const step = \(read: ThreadsFile\): ThreadsFile => \{[\s\S]*?const res = mutate\(cur\);/)
    const body = store.slice(store.indexOf('async function mutateThreads<R>('), store.indexOf('\nfunction reportJoinsDue('))
    for (const call of [/\bupdateJsonFile(?:<[^>]*>)?\(/g, /\bdbMutateThreads\(/g]) {
      const n = (t: string) => t.match(call)?.length ?? 0
      expect(n(store), String(call)).toBe(n(body))
      expect(n(body), String(call)).toBe(1)
    }
    // The database's write (threads-sync.ts) is called only from that step.
    const callers = ['src/core/org', 'src/core', 'src/web', 'src/ops'].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.ts')).map((f) => `${d}/${f}`))
      .filter((f) => f !== 'src/core/org/threads-sync.ts' && /\bdbMutateThreads\(/.test(code(f)))
    expect(callers).toEqual(['src/core/org/threads-store.ts'])
    // The model's own patch keeps a line given with a move (stamped with it), so the rule keeps it.
    expect(code('src/core/org/threads-model.ts')).toMatch(/if \(patch\.latest !== undefined && next\.latest && next\.state !== cur\.state\) next\.latest_at = at;/)
  })
})
