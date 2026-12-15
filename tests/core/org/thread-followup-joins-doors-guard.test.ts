/**
 * Guard: only the node's own word joins his message's thread into another (src/core/org/thread-followup-joins.ts).
 * 2026-12-15: two of Walnut's own reads (the turn end's judge reading BRANCH, the file read of a new
 * thread) also made the join; one merged his question into an unrelated open thread before the node's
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
const JOIN_CALLS = /\b(joinFollowUp|followUpJoinTarget|sessionBranchJoins)\s*\(/g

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
    JOIN_CALLS.lastIndex = 0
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

  it('the judge and Walnut\'s file read make no join (they import nothing of the rule that joins)', () => {
    for (const f of ['src/core/org/thread-for-now.ts', 'src/core/org/thread-layers-auto.ts']) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).not.toMatch(/thread-followup-joins\.js/)
    }
  })
})
