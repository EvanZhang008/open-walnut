/**
 * One hand-in of a card is read by meaning once (src/core/org/card-whole.ts, threads-store.ts
 * openNodeThreadChecks `whole`). 2026-12-01: a card line's new decision ran the open's checks, then
 * the open, which ran them again; the whole-card read was not passed on, so the model was asked twice
 * (up to 16 s), and the second answer could refuse a card the first let through after the old thread
 * was already answered. The model is stubbed (the thread check's read seam `whole`): it answers
 * nothing it could read, as a timeout does, so no verdict is kept and every read is a call.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-whole-read-once'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask } from '../../../src/core/task-manager.js'
import { openNodeThread, openNodeThreadChecks, readThreads } from '../../../src/core/org/threads-store.js'
import { applyNeedsCard } from '../../../src/core/org/reply-card-decision.js'
import { clearWholeVerdicts } from '../../../src/core/org/card-whole.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

const KIND = { user_kind: 'spending' as const, user_kind_why: 'the dearer choice costs twice the budget he set' }
const SUMMARY = 'Both were priced this week: the first costs less, the second lasts twice as long. Once you pick, I order it today.'

let reads = 0
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: true } }))
})
afterEach(() => { clearWholeVerdicts(); reads = 0 })
afterAll(async () => {
  setAuditReadOverride('whole', null)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The model's stand-in: counted, and no answer it could read (a timeout reads the same). */
function noAnswer(): void {
  setAuditReadOverride('whole', async () => { reads += 1; return '' })
}

const input = (title: string, ask: string) => ({ title, text: ask, reply: SUMMARY, from: 'node' as const, state: 'needs' as const, ask, options: [{ label: 'Clay pot', recommended: true }, { label: 'Wooden box' }], ...KIND })

describe('the open\'s checks read a card once', () => {
  it('a signature an earlier run read for the same card is not read again; another card is', async () => {
    noAnswer()
    const taskId = (await addTask({ title: 'Herb garden helper', project: 'Herbs' })).task.id
    const by = `task:${taskId}` as const
    const card = input('Mint planter', 'Clay pot or wooden box for the mint?')
    const first = await openNodeThreadChecks(taskId, card, by, undefined, { author: true })
    expect(reads).toBe(1)
    expect(first.judged?.sig).toMatch(/^[0-9a-f]{32}$/)
    // The model gave no answer: the card goes, owed a read later (card-owed.ts).
    expect(first.judged?.read).toEqual({ refusal: null, owed: 'unreadable' })
    // The same card, with what the first run read: no second call.
    const again = await openNodeThreadChecks(taskId, card, by, undefined, { author: true, whole: first.judged })
    expect(reads).toBe(1)
    expect(again.judged).toBe(first.judged)
    // A signature of another card: this one is read.
    await openNodeThreadChecks(taskId, card, by, undefined, { author: true, whole: { sig: '0'.repeat(32), read: { refusal: null } } })
    expect(reads).toBe(2)
    // A card that differs from the one read: read too.
    await openNodeThreadChecks(taskId, input('Mint planter', 'Clay pot or wooden crate for the mint?'), by, undefined, { author: true, whole: first.judged })
    expect(reads).toBe(3)
  })

  it('a card line\'s new decision: one read when the first answers nothing, and the new thread opens', async () => {
    const taskId = (await addTask({ title: 'Balcony herbs helper', project: 'Herbs' })).task.id
    const by = `task:${taskId}` as const
    // A decision already waits on him (Walnut asks no model for this one: not its author's door).
    const old = await openNodeThread(taskId, input('Basil pot', 'One big pot or three small ones for the basil?'), by)
    noAnswer()
    const line = { thread: old.id, state: 'needs', title: 'Basil soil', ask: 'Potting mix or garden soil for the basil?', summary: SUMMARY, options: ['Potting mix', 'Garden soil'], kind: KIND.user_kind, why: KIND.user_kind_why, decision: 'new' } as CardTag
    const r = await applyNeedsCard(taskId, 'sess-herbs-1', line)
    expect(reads).toBe(1)
    expect(r.opened).toMatch(/^th-/)
    const opened = (await readThreads(taskId)).threads.find((t) => t.id === r.opened)!
    expect(opened).toMatchObject({ title: 'Basil soil', state: 'needs', ask: 'Potting mix or garden soil for the basil?' })
  })
})
