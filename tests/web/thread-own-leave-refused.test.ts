/**
 * Only an accepted write makes a card's leave his (web/src/components/org/useLeaveCard.ts patchCard,
 * leave-motion-parts.ts noteOwnLeave / noteOwnEntryAcks). 2026-12-07, a production log: his three
 * presses on a box's Acknowledge were refused; the node moved the card a few seconds later and its
 * leave was logged and drawn as his own (`kind: "his"`), because each press was noted as his before
 * its write and never taken back. A refused press now takes its note back; an accepted one keeps it;
 * a newer press of his on the same card is never undone by an older refusal.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { patchCard } from '../../web/src/components/org/useLeaveCard'
import { readNothing } from '../../web/src/components/org/org-threads-state'
import { ANSWERED_MS, answersLeftByHimAt, entryLeftByHimAt, leftByHimAt, noteOwnLeave } from '../../web/src/components/org/leave-motion-parts'
import type { OrgThreadsState } from '../../web/src/components/org/useOrgThreads'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.UTC(2026, 11, 7, 9, min)).toISOString()
const row = (id: string): OrgThread => ({
  id, title: 'The pea sticks', titled: true, state: 'answered', createdAt: at(0), updatedAt: at(9), reply: 'The sticks are cut.', replyAt: at(9),
  messages: [{ id: `tm-${id.slice(3)}01`, at: at(2), text: 'Are the peas up?', via: 'chat', answer: { text: 'Yes, an inch tall.', at: at(4) } }],
} as unknown as OrgThread)

function stateOf(t: OrgThread, ok: boolean): OrgThreadsState {
  return { threads: [t], error: null, update: async () => ok, split: async () => true, heard: () => {} }
}

describe('a press noted as his is taken back when its write is refused', () => {
  it('a box\'s Acknowledge refused: the box is not his any more', async () => {
    const t = row('th-00000000aa01')
    expect(await patchCard(stateOf(t, false), t.id, { ack_answers: [{ id: 'description', at: at(9) }] }, true)).toBe(false)
    expect(entryLeftByHimAt(t.id, 'description')).toBeNull()
  })

  it('a box\'s Acknowledge accepted: it stays his', async () => {
    const t = row('th-00000000aa02')
    expect(await patchCard(stateOf(t, true), t.id, { ack_answers: [{ id: 'description', at: at(9) }] }, true)).toBe(true)
    expect(entryLeftByHimAt(t.id, 'description')).not.toBeNull()
  })

  it('the card\'s Acknowledge refused: its leave is not his', async () => {
    const t = row('th-00000000aa03')
    expect(await patchCard(stateOf(t, false), t.id, { close: 'acked' }, true)).toBe(false)
    expect(leftByHimAt([t.id])).toBeNull()
  })

  // 2026-12-26 review: a box with 1003 replies named the 3 it had no room for, and the press read as one that read nothing.
  it.each([
    ['th-00000000aa05', 'the replies past what one press reads', ['too_many', 'too_many', 'too_many'], false],
    ['th-00000000aa06', 'its entry, filed anew since he saw it', ['thread_changed'], true],
    ['th-00000000aa07', 'both', ['too_many', 'thread_changed'], true],
  ])('%s: the server skipped %s', async (id, _what, codes, nothing) => {
    const t = row(id), skipped = codes.map((code, i) => ({ id: `#1 A${i + 1}`, code }))
    expect(readNothing(skipped, 1)).toBe(nothing)
    const state: OrgThreadsState = { ...stateOf(t, true), update: async (_id, _patch, _card, opts) => { opts?.skipped?.(skipped); return true } }
    await patchCard(state, t.id, { ack_answers: [{ id: 'description', at: at(9) }] }, true)
    expect(entryLeftByHimAt(t.id, 'description') === null).toBe(nothing)
  })

  it('one count says a press read nothing, wherever it is asked', () => {
    expect([readNothing(undefined, 1), readNothing([], 1), readNothing([{ id: 'a', code: 'already_read' }], 2)]).toEqual([false, false, false])
    for (const f of ['useOrgThreads.ts', 'useAckStay.tsx', 'useLeaveCard.ts']) {
      const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org', f), 'utf8')
      expect(src, f).toMatch(/\breadNothing\(s(kipped)?, /)
      expect(src, f).not.toMatch(/\bs(kipped)?\.length >=/)
    }
  })

  it('a newer press of his on the card is never undone by an older refusal', async () => {
    const t = row('th-00000000aa04')
    let refuse: (ok: boolean) => void = () => {}
    const state: OrgThreadsState = { ...stateOf(t, false), update: () => new Promise<boolean>((r) => { refuse = r }) }
    const first = patchCard(state, t.id, { close: 'acked' }, true)
    // His second press, while the first is out (a stamp of its own).
    await new Promise((r) => setTimeout(r, 5))
    noteOwnLeave(t.id, true)
    const second = leftByHimAt([t.id])
    refuse(false)
    await first
    expect(leftByHimAt([t.id])).toBe(second)
  })
})

// 2026-12-07: the node moved a card to Needs you seconds after his accepted press on one of its boxes;
// the card's leave was read as his, so it never stayed in place to say where it went.
describe('a card that leaves long after his accepted press on one of its answers is not his', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('his box press taken: the card is his to take at once, the node\'s once ANSWERED_MS passed', async () => {
    const t = row('th-00000000aa05')
    let now = 1_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    expect(await patchCard(stateOf(t, true), t.id, { ack_answers: [{ id: 'description', at: at(9) }] }, true)).toBe(true)
    // The read his write starts takes the card: his.
    now += 200
    expect(answersLeftByHimAt([t.id])).not.toBeNull()
    // The node moves it a few seconds later: not his. The box's own leave stays his.
    now += ANSWERED_MS + 1
    expect(answersLeftByHimAt([t.id])).toBeNull()
    expect(entryLeftByHimAt(t.id, 'description')).not.toBeNull()
  })
})
