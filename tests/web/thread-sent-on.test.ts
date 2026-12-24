/**
 * A card he sent on himself (web/src/components/org/sent-on.ts), read from the thread and not from the wire his words
 * went by: his Send from a card goes over the chat's socket, the phone's never passes the page (2026-12-24, a card he
 * had answered stayed under Needs you, saying "Working").
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'
import { enteredIn } from '../../web/src/components/org/kept-order'
import { sentOnSince } from '../../web/src/components/org/sent-on'

const AT = new Date().toISOString()
const msg = (id: string, over: Partial<OrgThreadMessage> = {}): OrgThreadMessage => ({ id, at: AT, text: 'Mulch them', via: 'follow-up', ...over })
const row = (over: Partial<OrgThread> = {}): OrgThread => ({ id: 'th-aaaaaa', title: 'Beds', state: 'needs', updatedAt: AT, messages: [msg('m1', { answer: { text: 'Done', at: AT } })], ...over }) as OrgThread
const was = row()
const after = (more: OrgThreadMessage[], over: Partial<OrgThread> = {}) => row({ state: 'pending', messages: [...was.messages, ...more], ...over })

describe('a card he sent on himself (sentOnSince)', () => {
  it('a message of his the row did not hold, not answered yet, by any way it came', () => {
    for (const via of ['follow-up', 'chat', 'letter', 'import'] as const) expect(sentOnSince(was, after([msg('m2', { via })])), via).toBe(true)
    // The task's own line on it meanwhile (a greyed card lets go minutes later) changes nothing.
    expect(sentOnSince(was, after([msg('m2')], { state: 'working', latest: 'Digging' }))).toBe(true)
  })
  it('his Acknowledge since', () => {
    expect(sentOnSince(was, row({ state: 'pending', ackedAt: AT }))).toBe(true)
    expect(sentOnSince(row({ ackedAt: AT }), row({ state: 'working', ackedAt: AT }))).toBe(false)
  })
  it('never what its task did: a decision taken back to work on, a message brought in, one answered since', () => {
    expect(sentOnSince(was, row({ state: 'working' }))).toBe(false)
    expect(sentOnSince(was, after([msg('m2', { mergedFrom: 'th-bbbbbb' })]))).toBe(false)
    expect(sentOnSince(was, after([msg('m2', { via: 'split' })]))).toBe(false)
    expect(sentOnSince(was, after([msg('m2', { answer: { text: 'Yes', at: AT } })]))).toBe(false)
    // Filed here only for its time, not checked yet: not shown on the card, not his word on it.
    expect(sentOnSince(was, after([msg('m2', { joined: 'recent' })]))).toBe(false)
  })
  it('a card that comes back to him is its task\'s doing, his words on it or not', () => {
    for (const state of ['needs', 'answered'] as const) expect(sentOnSince(was, after([msg('m2')], { state })), state).toBe(false)
  })
})

const NONE: ReadonlySet<string> = new Set()
describe('the row a card came into its section with (enteredIn)', () => {
  it('kept while it stays in the section, so his words drawn on it there still count as new; a new one in another section', () => {
    const wrote = after([msg('m2')])
    const first = enteredIn({ needs: [was], working: [] }, new Map(), NONE)
    const second = enteredIn({ needs: [wrote], working: [] }, first, NONE)
    expect(second.get(was.id)?.row).toBe(was)
    expect(enteredIn({ needs: [], working: [wrote] }, second, NONE).get(was.id)).toEqual({ key: 'working', row: wrote, stayed: false })
    expect(enteredIn({ needs: [], working: [] }, second, NONE).size).toBe(0)
  })
  it('a stay that held it in the section is remembered there after it let the card go, and in no other section', () => {
    const greyed = enteredIn({ needs: [was], working: [] }, new Map(), new Set([was.id]))
    const cleared = enteredIn({ needs: [was], working: [] }, greyed, NONE)
    expect(cleared.get(was.id)).toEqual({ key: 'needs', row: was, stayed: true })
    expect(enteredIn({ needs: [], working: [was] }, cleared, NONE).get(was.id)?.stayed).toBe(false)
  })
})
