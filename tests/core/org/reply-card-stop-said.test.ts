/**
 * The Stop check's brake on a line's place for its reply (experiment threads_reply_said, slice 3c;
 * src/core/org/reply-card-stop.ts placeRefusedAtStop, the turn end's own check through
 * thread-requests-said.ts saidRefusedNow): a continues or replaces the turn end's write would refuse
 * is found before the turn ends, and only with threads_reply_said in force and threads_requests on;
 * off, the Stop check reads and holds exactly as before. A decision line is never held for its place
 * (its ask stays under his newest request). The flow with the hook on a server is
 * tests/e2e/reply-said-place.test.ts (C4 with the hook). Invented garden data.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { CARD_STOP_LINES, placeRefusedAtStop } from '../../../src/core/org/reply-card-stop.js'
import { setReplySaid, forgetReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { setReplyIsCard, forgetReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setThreadsRequests, forgetThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import type { CardTag } from '../../../src/lib/card-tag.js'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'

const T = 'th-eeeeee000021'
const OTHER = 'th-eeeeee000022'
const at = (min: number) => new Date(Date.parse('2026-12-08T08:00:00.000Z') + min * 60_000).toISOString()
const msg = (id: string, min: number, text: string, req: number): ThreadMessage => ({ id, at: at(min), text, via: 'chat', req, round: 'A' } as ThreadMessage)
const thread = (id: string, messages: ThreadMessage[]): OrgThread => ({ id, title: `Bed ${id}`, state: 'working', messages, tno: 1, createdAt: at(1), updatedAt: at(1) } as OrgThread)
/** His bulb question #1 and compost question #3 on T, his mulch question #2 on another thread. */
const FILE: ThreadsFile = { version: 1, taskId: 'node-garden', threads: [
  thread(T, [msg('tm-f00021', 1, 'How deep do the tulip bulbs go?', 1), msg('tm-f00023', 3, 'And should the bed get compost first?', 3)]),
  thread(OTHER, [msg('tm-f00022', 2, 'Is the mulch too thick?', 2)]),
] }

function inForce(said: boolean, requests: boolean): void {
  setReplyTag(true); setOneMatter(true); setReplyIsCard(true)
  setReplySaid(said); setThreadsRequests(requests)
}
afterEach(() => { forgetReplySaid(); forgetReplyIsCard(); forgetThreadsRequests(); setReplyTag(false); setOneMatter(false) })

describe('a place the turn end would refuse, found at the Stop hook', () => {
  it('C4: continues="#9" is refused with the thread\'s numbers, in the Stop check\'s own words', () => {
    inForce(true, true)
    const refused = placeRefusedAtStop(FILE, { thread: T, state: 'answered', continues: [9] } as CardTag)
    expect(refused.map((r) => [r.what, r.code, r.why])).toEqual([['continues', 'unknown', `#9 is no request of ${T}; its requests: #1, #3`]])
    expect(CARD_STOP_LINES.said(refused[0]!)).toBe(`the line for ${T} names a place for its reply that Walnut cannot take: continues="#9" (#9 is no request of ${T}; its requests: #1, #3). Its line again with continues="..." naming one that holds, or without continues for Walnut to place the reply itself.`)
  })

  it('C5: a number on another thread never moves the line there (2026-12-24): it is held, naming that thread, a mix of here and there and a close on his words too', () => {
    inForce(true, true)
    expect(placeRefusedAtStop(FILE, { thread: T, state: 'done', words: 'close it', continues: [2] } as CardTag).map((r) => r.code)).toEqual(['elsewhere'])
    expect(placeRefusedAtStop(FILE, { thread: T, state: 'done', words: 'close it', continues: [1, 2] } as CardTag).map((r) => r.why)).toEqual([`#2 is on ${OTHER}: say it in ${OTHER}'s line`])
  })

  it('both attributes refused: each is named', () => {
    inForce(true, true)
    expect(placeRefusedAtStop(FILE, { thread: T, state: 'answered', continues: [9], replaces: { req: 3 } } as CardTag).map((r) => r.what)).toEqual(['continues', 'replaces'])
  })

  it('a place that holds, a line with none, and a decision line: nothing held', () => {
    inForce(true, true)
    expect(placeRefusedAtStop(FILE, { thread: T, state: 'answered', continues: [1] } as CardTag)).toEqual([])
    expect(placeRefusedAtStop(FILE, { thread: T, state: 'answered' } as CardTag)).toEqual([])
    expect(placeRefusedAtStop(FILE, { thread: T, state: 'needs', ask: 'Compost now?', continues: [9] } as CardTag)).toEqual([])
  })

  it('off: threads_reply_said out of force, or threads_requests off, holds nothing (the check as before)', () => {
    const line = { thread: T, state: 'answered', continues: [9] } as CardTag
    inForce(false, true)
    expect(placeRefusedAtStop(FILE, line)).toEqual([])
    inForce(true, false)
    expect(placeRefusedAtStop(FILE, line)).toEqual([])
    // In force needs the reply as the card.
    inForce(true, true); setReplyIsCard(false)
    expect(placeRefusedAtStop(FILE, line)).toEqual([])
  })
})
