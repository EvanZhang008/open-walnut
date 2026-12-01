/**
 * Guard: the thread line under his message ("replied in <thread>", src/core/org/reply-thread.ts)
 * comes only from a send that named the thread itself: a card's box or option, a Follow up, a reply
 * on a task's card. Words he only typed in a chat are filed for the node but read as a plain message
 * (2026-11-20, the user: "why it show, repy to taht thread always even if I am not, i am just
 * tlaiing in main chat").
 *
 * The line is read off the `threads` hint (sentOnThread: its heads "his reply in thread" and "a
 * follow-up in thread"). So:
 *  - every state threadHintText can word is listed here, and only the explicit ones read sent-on;
 *  - in thread-capture.ts every hint with `followUp: true` (or a move, which carries the explicit
 *    head) is built in a branch guarded by a value read from `input.threadId`, the thread the send
 *    named. A new hint builder that sets it from anything else fails here with its line.
 * The client half (which controls may name a thread) is tests/web/thread-send-explicit-guard.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { sentOnThread } from '../../../src/core/org/reply-thread.js'

const base: ThreadHintState = { threadId: 'th-0a1b2c3d4e5f', title: 'Garden fence', created: false, followUp: false, duplicate: false, open: [], closed: [] }

describe('only an explicit send reads as sent on a thread', () => {
  it('every state of threadHintText: sent-on exactly when the send named the thread', () => {
    let n = 0
    for (const followUp of [false, true]) for (const duplicate of [false, true]) for (const created of [false, true])
      for (const joined of [undefined, 'reopened', 'recent', 'reaction'] as const) for (const move of ['none', 'moved', 'popped'] as const)
        for (const card of [false, true]) for (const question of [false, true]) for (const switched of [undefined, 'off', 'on'] as const) {
          const state: ThreadHintState = {
            ...base, followUp, duplicate, created, card, question,
            open: [{ id: 'th-111111111111', title: 'Seeds', state: 'needs' }],
            ...(joined ? { joined } : {}),
            ...(move !== 'none' ? { movedTo: { task: 'task-below-1', title: 'Fence builder' } } : {}),
            ...(move === 'popped' ? { popped: true } : {}),
            ...(switched ? { switched } : {}),
          }
          const explicit = !switched && (move !== 'none' || (followUp && !duplicate))
          expect(sentOnThread(threadHintText(state)), JSON.stringify({ followUp, duplicate, created, joined, move, card, question, switched })).toBe(explicit)
          n++
        }
    expect(n).toBe(2 * 2 * 2 * 4 * 3 * 2 * 2 * 3)
  })

  it('thread-capture.ts sets followUp only from the thread the send named', () => {
    const FILE = 'src/core/org/thread-capture.ts'
    const code = fs.readFileSync(FILE, 'utf8').split('\n').map((l) => l.replace(/^\s*(\/\/|\*|\/\*\*).*$/, '').replace(/(?<=[\s;,{}()])\/\/ .*$/, ''))
    const at = (i: number) => `${FILE}:${i + 1}`
    const sets = code.flatMap((l, i) => [...l.matchAll(/\bfollowUp: ([^,}]+)/g)].map((m) => ({ i, value: m[1]!.trim().replace(/;$/, '') })))
    expect(sets.length, 'the hint builders were found').toBeGreaterThanOrEqual(4)
    const wrong: string[] = []
    for (const { i, value } of sets) {
      // The field's type in ThreadHintState, a plain no, or the send's own thread.
      if (value === 'boolean' || value === 'false' || /\binput\.threadId\b/.test(value)) continue
      if (value !== 'true') { wrong.push(`${at(i)}: followUp: ${value}`); continue }
      // `followUp: true` only inside `if (<name>...)` where <name> was read from input.threadId.
      let j = i
      while (j >= 0 && !/^\s*if \((\w+)/.test(code[j]!)) j--
      const name = j >= 0 ? /^\s*if \((\w+)/.exec(code[j]!)![1] : ''
      const def = code.findIndex((l) => new RegExp(`\\bconst ${name} = `).test(l))
      if (!name || def < 0 || def > j || !/\binput\.threadId\b/.test(code[def]!)) wrong.push(`${at(i)}: followUp: true under if (${name})`)
    }
    expect(wrong, 'a hint reads as his answer on a thread only when his send named it (input.threadId)').toEqual([])
  })
})
