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
