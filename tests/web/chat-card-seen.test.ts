/**
 * A chat's seen marks as the page holds them (web/src/components/sessions/chat-card-seen.ts): a read that
 * answers while his Undo is on its way leaves the card as his Undo left it (review r2 L1); a press whose
 * write fails after he took it back says nothing (L2); his press and Undo never touch a session's mark of
 * the card; the store's start (`since`) is read with the marks. Invented garden data only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred = { promise: Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void }
const defer = (): Deferred => { let resolve!: (v: unknown) => void; let reject!: (e: unknown) => void; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const net = vi.hoisted(() => ({ get: [] as Array<() => Promise<unknown>>, post: [] as Array<() => Promise<unknown>>, del: [] as Array<() => Promise<unknown>> }))
vi.mock('@/api/client', () => ({
  apiGet: () => net.get.shift()!(),
  apiPost: () => net.post.shift()!(),
  apiDelete: () => net.del.shift()!(),
}))

import { _cardSeenMarksForTesting, _loadCardSeenForTesting, _resetCardSeenForTesting, markCardSeenHere, unmarkCardSeenHere } from '../../web/src/components/sessions/chat-card-seen'
import { HUMAN_BY, seenMarkOf } from '../../src/core/org/card-seen'

const CHAT = 'task-herb-bed'
const CARD = { thread: 'th-00000000cd01', row: 'msg-basil-1' }
const AT = '2026-12-15T09:00:00.000Z'
const his = { ...CARD, how: 'acknowledged', at: AT, by: HUMAN_BY }
const its = { ...CARD, how: 'acknowledged', at: AT, by: 'task:herb-lead' }
const marks = () => _cardSeenMarksForTesting(CHAT)
const failed = () => Object.assign(new Error('Service unavailable'), { status: 503 })

describe('chat card seen marks', () => {
  beforeEach(() => { _resetCardSeenForTesting(); net.get = []; net.post = []; net.del = [] })

  it('a read served before his Undo landed never paints the mark back (L1)', async () => {
    net.get.push(() => Promise.reject(failed()))
    await _loadCardSeenForTesting(CHAT)
    net.post.push(async () => ({ mark: his }))
    await markCardSeenHere(CHAT, CARD)
    const read = defer()
    net.get.push(() => read.promise)
    const loading = _loadCardSeenForTesting(CHAT)
    const del = defer()
    net.del.push(() => del.promise)
    const undo = unmarkCardSeenHere(CHAT, CARD)
    read.resolve({ marks: [his], since: AT })
    await loading
    expect(seenMarkOf(marks(), CARD)).toBeNull()
    del.resolve({})
    await undo
    expect(seenMarkOf(marks(), CARD)).toBeNull()
  })

  it('a press whose write fails after his Undo says nothing and leaves no mark (L2)', async () => {
    const post = defer()
    net.post.push(() => post.promise)
    net.del.push(async () => { throw Object.assign(new Error('no mark'), { status: 404 }) })
    const press = markCardSeenHere(CHAT, CARD)
    const undo = unmarkCardSeenHere(CHAT, CARD)
    post.reject(failed())
    await expect(press).resolves.toBeUndefined()
    await expect(undo).resolves.toBeUndefined()
    expect(seenMarkOf(marks(), CARD)).toBeNull()
  })

  it('his press and his Undo change only his own mark; a session\'s mark of the card stays as read, and the start is read', async () => {
    net.get.push(async () => ({ marks: [its], since: AT }))
    await _loadCardSeenForTesting(CHAT)
    net.post.push(async () => ({ mark: his }))
    await markCardSeenHere(CHAT, CARD)
    expect(seenMarkOf(marks(), CARD)?.by).toBe(HUMAN_BY)
    net.del.push(async () => ({}))
    await unmarkCardSeenHere(CHAT, CARD)
    expect(marks()).toEqual([its])
  })
})
