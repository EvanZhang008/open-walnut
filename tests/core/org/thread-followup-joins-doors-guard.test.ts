/**
 * Guard: only the node's own word joins his message's thread into another (src/core/org/thread-followup-joins.ts).
 * 2026-12-15: two of Walnut's own reads (the turn end's judge reading BRANCH, the file read of a new
 * thread) also made the join (2026-12-16: and the judge's SAME merged on its own; it proposes now); one merged his question into an unrelated open thread before the node's
 * line placed it apart, and nothing took it back. Fails when a new path calls the join outside the
 * session's two doors (joinLines: a card line's under=; branchOfJoin: thread_update branch_of), names a
 * door other than the session's, or passes a writer that is not the node's own task.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
const OWN = 'src/core/org/thread-followup-joins.ts'
const JOIN_CALLS = /\b(joinFollowUp|followUpJoinTarget|sessionBranchJoins)\s*\(/

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join('/')

describe('only the session\'s own word joins his message\'s thread', () => {
  it('no file but the rule\'s own calls the join or its target reader', () => {
    const callers = files(SRC).filter((f) => rel(f) !== OWN && JOIN_CALLS.test(fs.readFileSync(f, 'utf8'))).map(rel)
    expect(callers).toEqual([])
  })

  it('every join the rule makes names the session\'s door and the node\'s own writer', () => {
    const own = fs.readFileSync(path.join(ROOT, OWN), 'utf8')
    expect(own).toMatch(/export type JoinDoor = 'session';/)
    const calls = [...own.matchAll(/await joinFollowUp\(\{([^\n]*)\}\)/g)].map((m) => m[1]!)
    expect(calls.length).toBe(2)
    for (const c of calls) {
      expect(c).toContain("door: 'session'")
      // `by` is the node's own task writer, checked by sessionBranchJoins in the `when` of the same call.
      expect(c).toMatch(/when: \(cur\) => sessionBranchJoins\(cur, ask\)/)
    }
  })

  // Every merge or move written as Walnut's own writer ('agent', WALNUT_WRITER), read from the source:
  // each is listed with the word it rests on. A new one fails here until it is listed with its reason
  // (2026-12-16 review: the class is "Walnut merges his thread with no word of the node's", not one function).
  // `apart`: how each keeps off what the node kept apart (review 2026-12-16: two of them merged with no look
  // at the node's `apart`). `before`: the check stands right before every such call in the file; else
  // `in` (default the file itself) holds it. Null only with the reason no thread of his is merged.
  type ApartCheck = { check: RegExp; before?: true; in?: string } | { none: string }
  const WALNUT_MERGES: Record<string, { calls: number; why: string; apart: ApartCheck }> = {
    'src/core/org/thread-audit-merge.ts': { calls: 4, why: 'threads_auto_merge: a pair the thread check read as one matter twice, his questions answered, never a decision (one call is a pure trial)', apart: { check: /if \(keptApartPair\(a\.thread, b\.thread\)\) return;/, in: 'src/core/org/thread-audit-rules.ts' } },
    'src/core/org/thread-one-reply.ts': { calls: 1, why: 'the node\'s own reply says one answer for several cards: they become the one card it answered', apart: { check: /walnutMayMerge\(/, before: true } },
    'src/core/org/thread-answered-check.ts': { calls: 1, why: 'the node\'s own answer covers several of his messages: one thread under that answer', apart: { check: /walnutMayMerge\(/, before: true } },
    'src/core/org/thread-join-check.ts': { calls: 1, why: 'moveRemark: a remark of his that asks nothing, joined by timing, moves to the thread the remark judge reads it as about; never a question', apart: { none: 'moves one remark a timing join put there, never a thread: no thread\'s apart is crossed' } },
  }
  it('every merge or move Walnut writes as its own writer is listed with the word it rests on', () => {
    const CALL = /\b(mergeThreads?|joinFollowUp|mergeAcrossTree|moveThread|splitMessageInto)\s*\(/g
    const found: Record<string, number> = {}
    const unchecked: string[] = []
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8')
      for (const m of text.matchAll(CALL)) {
        // The call's own arguments, to its closing parenthesis.
        let depth = 0
        let end = m.index! + m[0].length - 1
        for (; end < text.length; end++) {
          if (text[end] === '(') depth++
          else if (text[end] === ')' && --depth === 0) break
        }
        const args = text.slice(m.index! + m[0].length, end)
        if (!/'agent'|WALNUT_WRITER/.test(args)) continue
        found[rel(f)] = (found[rel(f)] ?? 0) + 1
        // The apart check right before the call (its own loop step), when the entry says so.
        const a = WALNUT_MERGES[rel(f)]?.apart
        if (a && 'check' in a && a.before && !a.check.test(text.slice(Math.max(0, m.index! - 200), m.index!))) unchecked.push(`${rel(f)}@${m.index}`)
      }
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(WALNUT_MERGES).map(([f, v]) => [f, v.calls])))
    expect(unchecked, 'a Walnut merge with no walnutMayMerge check right before it').toEqual([])
    for (const [f, { apart }] of Object.entries(WALNUT_MERGES)) {
      if ('none' in apart) { expect(apart.none.length, f).toBeGreaterThan(20); continue }
      expect(fs.readFileSync(path.join(ROOT, apart.in ?? f), 'utf8'), `${f}: its apart check`).toMatch(apart.check)
    }
  })

  // 2026-12-16, a walk with a real session: the status side question's FOR_USER_THREAD_MERGE merged three
  // new questions of his into one open thread with no line of the chat's, under the node's writer, so the
  // list above (Walnut's writer only) never saw it. The class is every write that leaves a merged record,
  // whoever's writer it carries: found from the source (who builds a `mergedInto`, who calls those
  // builders, who calls the merge), each call listed with the word it rests on. A new one fails here.
  const MERGE_CALL = /\b(mergeThreads?|joinFollowUp|mergeAcrossTree|markMergedThere|mergedRecord|threadsAfterMerge)\s*\(/g
  const callsIn = (text: string, re: RegExp) => [...text.matchAll(re)].filter((m) => !/function\s*\*?\s*$/.test(text.slice(Math.max(0, m.index! - 20), m.index!)))
  it('only the merge itself builds a merged record, and only the merge calls the builders', () => {
    // A thread's `mergedInto` given a value (an optional field's type is written `mergedInto?:`).
    const MAKES = /\bmergedInto\s*:\s*[{a-z_$]|\b(?:const|let)\s+mergedInto\s*=|[{,]\s*mergedInto\s*[},]/g
    const makers: Record<string, number> = {}
    for (const f of files(SRC)) {
      const n = [...fs.readFileSync(f, 'utf8').matchAll(MAKES)].length
      if (n) makers[rel(f)] = n
    }
    expect(makers, 'a new place that writes a thread\'s mergedInto: make it go through mergeThreads').toEqual({
      // mergedRecord (the merge's own record) and normalizeMergedRecord (read from disk).
      'src/core/org/thread-merged-record.ts': 2,
      // The title cleaner keeps the pointer's title in step with the thread's (no new pointer).
      'src/core/org/threads-model.ts': 1,
      // markMergedThere (the pointer a merge across the tree leaves, after its mergeThread), and a split's answer naming the thread it went into.
      'src/core/org/threads-store.ts': 4,
      // A task merged into another task (TaskMergedInto): no thread.
      'src/core/task-manager.ts': 1,
    })
    const callers = (name: string) => files(SRC).flatMap((f) => callsIn(fs.readFileSync(f, 'utf8'), new RegExp(`\\b${name}\\s*\\(`, 'g')).map(() => rel(f)))
    expect(callers('mergedRecord')).toEqual(['src/core/org/thread-merged-record.ts'])
    expect(callers('threadsAfterMerge')).toEqual(['src/core/org/threads-model.ts'])
    expect(callers('markMergedThere')).toEqual(['src/core/org/thread-tree-merge.ts'])
  })

  // Every call of the merge, by file, with the word it rests on. `before`: the check that stands in the
  // 900 characters before each call of the file.
  const EVERY_MERGE: Record<string, { calls: number; word: string; before?: RegExp }> = {
    'src/web/routes/org-threads-v1.ts': { calls: 2, word: 'thread_update merge_into: the caller\'s own writer (a session\'s op, or his press)' },
    'src/core/org/reply-card-merged.ts': { calls: 2, word: 'the session\'s own card line merge="..."' },
    'src/core/org/reply-card-stop.ts': { calls: 1, word: 'a trial, on a copy, of the session\'s merge line at its Stop check' },
    'src/core/org/thread-followup-joins.ts': { calls: 3, word: 'the session\'s two doors (its under= line, thread_update branch_of), checked above' },
    'src/core/org/thread-join-due.ts': { calls: 1, word: 'a join the node itself asked that waited on his decision (markJoinLater keeps a task writer\'s only)' },
    'src/core/org/thread-join-check.ts': { calls: 1, word: 'a node\'s own split with merge_into, of a message already alone where the check put it' },
    'src/core/org/thread-one-reply.ts': { calls: 1, word: 'Walnut, on the node\'s one reply for several cards (listed above with its apart check)' },
    'src/core/org/thread-answered-check.ts': { calls: 1, word: 'Walnut, on the node\'s answer covering several messages (listed above with its apart check)' },
    'src/core/org/thread-audit-merge.ts': { calls: 4, word: 'Walnut, threads_auto_merge (listed above with its apart check)' },
    'src/core/org/thread-audit-rules.ts': { calls: 1, word: 'a pure trial (mergeTakes) on a copy: nothing written' },
    'src/core/org/threads-model.ts': { calls: 5, word: 'the merge\'s own machinery: two trials, its record, a split\'s carry, and carryHisWords on the node\'s merge or close quoting his words' },
    'src/core/org/threads-store.ts': { calls: 1, word: 'the store\'s locked mergeThread, every caller\'s writer passed through' },
    'src/core/org/thread-tree-merge.ts': { calls: 3, word: 'a merge across the tree: a trial, the store\'s merge and its pointer, the caller\'s writer passed through' },
    'src/core/org/thread-merged-record.ts': { calls: 1, word: 'threadsAfterMerge builds the record' },
    // The status side question is no line of the chat's: it merges only a thread holding no message of his, never a pair kept apart.
    'src/core/sessions/status-thread-title.ts': { calls: 1, word: 'the status answer: a node-only thread; one of his is proposed (thread-for-now.ts proposeRead)', before: /if \(hasHisMessage\(t\)\) \{[\s\S]*walnutMayMerge\(t, into\)/ },
  }
  it('every merge call in the source is listed with the word it rests on, whoever\'s writer it passes', () => {
    const found: Record<string, number> = {}
    const unchecked: string[] = []
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8')
      for (const m of callsIn(text, MERGE_CALL)) {
        found[rel(f)] = (found[rel(f)] ?? 0) + 1
        const before = EVERY_MERGE[rel(f)]?.before
        if (before && !before.test(text.slice(Math.max(0, m.index! - 900), m.index!))) unchecked.push(`${rel(f)}@${m.index}`)
      }
    }
    expect(found, 'a new merge call: list it here with the word it rests on (the chat\'s own line, his press, or a Walnut read that only proposes)').toEqual(Object.fromEntries(Object.entries(EVERY_MERGE).map(([f, v]) => [f, v.calls])))
    expect(unchecked).toEqual([])
    for (const [f, v] of Object.entries(EVERY_MERGE)) expect(v.word.length, f).toBeGreaterThan(20)
  })

  it('the status answer\'s merge of a thread of his is a proposal, the judge\'s own way', () => {
    const status = fs.readFileSync(path.join(ROOT, 'src/core/sessions/status-threads.ts'), 'utf8')
    expect(status).toMatch(/did\.proposed\.length && sid\) await \(await import\('\.\.\/org\/thread-for-now\.js'\)\)\.proposeRead\(/)
    const forNow = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-for-now.ts'), 'utf8')
    expect(forNow).toMatch(/export async function proposeRead[\s\S]{0,900}proposable\(file, t, p\.into\)[\s\S]{0,200}proposeJoin\(/)
  })

  // 2026-12-16: the turn-end judge's clear SAME merged his new question into another open thread on
  // Walnut's read alone; it is a proposal to the node now (thread-for-now-propose.ts). No merge of any
  // writer comes back to the judge's file, nor a split that undoes one.
  it('the turn-end judge merges nothing: its SAME is a proposal the node answers', () => {
    const forNow = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-for-now.ts'), 'utf8')
    expect(forNow).not.toMatch(/\b(mergeThreads?|mergeAcrossTree|moveThread|splitMessageInto|joinFollowUp)\s*\(/)
    expect(forNow).not.toMatch(/splitBackWords/)
    expect(forNow).toMatch(/v\.kind === 'same'[\s\S]{0,1500}proposeJoin\(/)
  })

  it('the judge and Walnut\'s file read make no join (they import nothing of the rule that joins)', () => {
    for (const f of ['src/core/org/thread-for-now.ts', 'src/core/org/thread-layers-auto.ts']) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).not.toMatch(/thread-followup-joins\.js/)
    }
  })
})
