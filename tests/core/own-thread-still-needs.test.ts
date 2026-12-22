/**
 * A step after the derive that takes a task's own ask off Needs you never hides its thread card that
 * still waits on the user (src/core/user-status-sync.ts ownThreadStillNeeds; 2026-12-22: a held
 * sign-in ask took a card asking another decision off his Needs you with it). The pure rule, and a
 * guard that the status every task shows goes through it after every such step.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ownThreadStillNeeds } from '../../src/core/user-status-sync.js'
import type { UserStatus, UserStatusInput } from '../../src/core/user-status.js'

const CARD = { shown: 1, needs: 1, id: 'th-card', title: 'Nudge the vendor', ask: 'Nudge the vendor in the original channel?' }
const input = (extra: Partial<UserStatusInput> = {}) => ({ threads: CARD, ...extra }) as unknown as UserStatusInput
const sessionAsk: UserStatus = { state: 'needs', source: 'session', ask: 'Sign in again on the Mac' }

describe('a held, folded or answered own ask leaves its waiting card shown', () => {
  it('a sign-in held as a wait: the card is its Needs you, its subtasks\' asks beside it', () => {
    const held: UserStatus = { state: 'waiting', kind: 'task', waitingOn: 'its next step: sign-in works', asks: [{ id: 'sub-1', title: 'Sub', ask: 'Pick a date' }] } as UserStatus
    const out = ownThreadStillNeeds(held, sessionAsk, input())
    expect(out).toMatchObject({ state: 'needs', source: 'thread', ask: CARD.ask, threads: { id: 'th-card' } })
    expect(out.asks).toEqual(held.asks)
  })

  it('folded under another task\'s same ask, or answered from above: the card still shows, the fold and the answer kept', () => {
    const folded = { state: 'waiting', kind: 'task', waitingOn: 'the same ask of another task', sameAsk: { id: 'other', title: 'Other', answered: true } } as unknown as UserStatus
    const out = ownThreadStillNeeds(folded, sessionAsk, input())
    expect(out.source).toBe('thread')
    expect(out.sameAsk).toEqual(folded.sameAsk)
    const answered = { state: 'waiting', kind: 'task', waitingOn: 'answered above', answeredFor: { by: 'lead-1', byTitle: 'Lead', ask: 'Sign in again on the Mac' } } as unknown as UserStatus
    expect(ownThreadStillNeeds(answered, sessionAsk, input()).answeredFor).toEqual((answered as { answeredFor: unknown }).answeredFor)
  })

  it('his snooze of its ask item: the card still shows, with the items as they were; a due date and its category ride on it', () => {
    const snoozed = { state: 'waiting', kind: 'time', waitingOn: 'snoozed', actions: [{ kind: 'ask', id: 'ask-1', summary: 'Sign in again on the Mac', snoozedUntil: '2099-01-01T00:00:00Z' }] } as unknown as UserStatus
    const out = ownThreadStillNeeds(snoozed, sessionAsk, input({ dueDate: '2000-01-01' } as never), Date.parse('2026-12-22T00:00:00Z'))
    expect(out).toMatchObject({ state: 'needs', source: 'thread', category: 'decide' })
    expect(out.actions).toEqual(snoozed.actions)
    expect(out.due).toBeTruthy()
  })

  it('a card asking the very ask the steps took off is that ask: not raised again', () => {
    const held: UserStatus = { state: 'waiting', kind: 'task', waitingOn: 'its next step: sign-in works' }
    expect(ownThreadStillNeeds(held, sessionAsk, input({ threads: { ...CARD, ask: 'Sign in again on the Mac' } } as never))).toBe(held)
  })

  it('nothing else changes: no card, its own ask still shown, a card the steps folded, an Org node', () => {
    const held: UserStatus = { state: 'waiting', kind: 'task', waitingOn: 'its next step: sign-in works' }
    expect(ownThreadStillNeeds(held, sessionAsk, input({ threads: null } as never))).toBe(held)
    expect(ownThreadStillNeeds(sessionAsk, sessionAsk, input())).toBe(sessionAsk)
    const fromCard: UserStatus = { state: 'needs', source: 'thread', ask: CARD.ask }
    expect(ownThreadStillNeeds(held, fromCard, input())).toBe(held)
    expect(ownThreadStillNeeds(held, sessionAsk, input({ isLead: true } as never))).toBe(held)
  })
})

describe('every task\'s shown status goes through it', () => {
  it('statusOf wraps the steps that take an own ask off (answeredAbove, signInHeld), and its items\' snooze, in ownThreadStillNeeds', () => {
    const body = fs.readFileSync(path.resolve(__dirname, '../../src/core/user-status-sync.ts'), 'utf8')
    const fn = body.slice(body.indexOf('export function statusOf('), body.indexOf('export function actionItemsOf('))
    expect(fn).toMatch(/const own = ownThreadStillNeeds\(signInHeld\(answeredAbove\(/)
    // Every status it returns has gone through withActions inside shown(): none is returned bare.
    const returns = [...fn.matchAll(/return \{ input, status: ([^\n]+)/g)].map((m) => m[1]!)
    expect(returns.length).toBeGreaterThan(0)
    for (const r of returns) expect(r, r).toMatch(/^shown\(withActions\(/)
  })
})
