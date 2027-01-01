/**
 * The Mac is back with a relayed phone message still to hand on, and the companion gave it to the
 * session's machine meanwhile: that machine is asked, and what it has is not written again.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import type { QueuedMessage } from '../../src/core/session-queue-store.js'

const h = vi.hoisted(() => ({ conn: null as null | { hasCapability: () => boolean; send: (c: string, p: { ids: string[] }) => Promise<Record<string, unknown>> }, asked: [] as string[][], dial: null as unknown, dials: 0 }))
vi.mock('../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: () => h.conn }))
vi.mock('../../src/core/hosts/link-within.js', () => ({ linkWithin: async () => { h.dials++; if (h.dial instanceof Error) throw h.dial; return h.dial } }))

import { asOffered, forgetRelayedHandOut, noteRelayedHandOut, offeredNow, relayMarksOf } from '../../src/core/relay-fates.js'
import { DoorOnlyHostError } from '../../src/core/hosts/host-transports.js'
import { ASK_AGAIN_MS, askAgainLater, mayBeOnHost, takenOnHost } from '../../src/providers/taken-on-host.js'
import { markLinkFailure } from '../../src/providers/link-failure.js'

/** A row as the queue hands it out. */
const row = (id: string, relayedAt?: number, offered?: true): QueuedMessage => {
  const m: QueuedMessage = { id, sessionId: 's', message: 'words', status: 'processing', enqueuedAt: new Date().toISOString(), ...(relayedAt === undefined ? {} : { relayedAt }), ...(offered ? { offered } : {}) }
  noteRelayedHandOut([m])
  return m
}
const has = (...ids: string[]) => ({ hasCapability: () => true, send: async (_c: string, p: { ids: string[] }) => { h.asked.push(p.ids); return { ok: true, found: p.ids.filter((id) => ids.includes(id)) } } })

const away = () => markLinkFailure(new Error('no route'), 'no-link')
const mute = { hasCapability: () => true, send: async () => { throw new Error('timed out') } }

beforeEach(() => { forgetRelayedHandOut(['late', 'just-now', 'not-told']); h.asked.length = 0; h.conn = has('late'); h.dials = 0; h.dial = away() })

it('asks only about relayed rows that did not go out at once', async () => {
  const rows = [row('typed-on-the-mac'), row('just-now', Date.now()), row('late', Date.now() - 60_000), row('not-told', 0)]
  expect(mayBeOnHost(rows).map((m) => m.id)).toEqual(['late', 'not-told'])
  expect(await takenOnHost('s', 'box', rows)).toEqual(['late'])
  expect(h.asked).toEqual([['late', 'not-told']])
})

it('a session on the Mac itself, or rows sent moments ago, cost no question', async () => {
  expect(await takenOnHost('s', null, [row('late', 1)])).toEqual([])
  expect(await takenOnHost('s', 'box', [row('just-now', Date.now())])).toEqual([])
  expect(h.asked).toEqual([])
})

it('a machine that does not say is asked again before anything is written, and not for ever', async () => {
  h.conn = mute
  for (let i = 1; i < 24; i++) expect(await takenOnHost('s2', 'box', [row('late', 1)])).toBeNull()
  expect(await takenOnHost('s2', 'box', [row('late', 1)])).toEqual([])
})

it('a row this server may have written already is never asked about: the marker on the host can be its own', async () => {
  const m = row('late', 1)
  expect(await takenOnHost('s', 'box', [m])).toEqual(['late'])
  forgetRelayedHandOut(['late'])
  h.asked.length = 0
  expect(m.relayedAt, 'the row on disk says nothing either').toBeUndefined()
  expect(await takenOnHost('s', 'box', [m])).toEqual([])
  expect(h.asked).toEqual([])
})

it('a held send its host offered to the companion is asked about on any machine, this one included', async () => {
  expect(await takenOnHost('s', null, [row('late', 0, true), row('not-told', 0)])).toEqual(['late'])
  expect(h.asked).toEqual([['late']])
  // Given back unwritten, the row says it again.
  expect(relayMarksOf('late')).toEqual({ relayedAt: 0, offered: true })
  expect(relayMarksOf('not-told')).toEqual({ relayedAt: 0 })
})

it('a send is marked so only while the drain replays that one record', async () => {
  let during = [false, false]
  await asOffered('late', async () => { during = [offeredNow('late'), offeredNow('other')] })
  expect([...during, offeredNow('late')]).toEqual([true, false, false])
  await expect(asOffered('late', async () => { throw new Error('refused') })).rejects.toThrow('refused')
  expect(offeredNow('late')).toBe(false)
})

it('a machine with no link is asked nothing, and that is no try: the rows wait for the link, however long', async () => {
  h.conn = null
  for (let i = 0; i < 60; i++) expect(await takenOnHost('s3', 'box', [row('late', 1)])).toBeNull()
  expect(h.dials).toBe(60)
  h.dial = has('late')
  expect(await takenOnHost('s3', 'box', [row('late', 1)])).toEqual(['late'])
})

it('one Walnut never has such a link to keeps no row for ever', async () => {
  h.conn = null
  for (const refusal of [new DoorOnlyHostError('box'), new Error('not a host of this Walnut')]) {
    h.dial = refusal
    for (let i = 1; i < 24; i++) expect(await takenOnHost('s4', 'box', [row('late', 1)])).toBeNull()
    expect(await takenOnHost('s4', 'box', [row('late', 1)])).toEqual([])
  }
})

it('the rows go out again once the link is up, one wait for a session, or when none waits any more', async () => {
  vi.useFakeTimers()
  try {
    h.conn = null
    let waits = true
    const went: string[] = []
    for (let i = 0; i < 3; i++) askAgainLater('s5', 'box', async () => waits, () => went.push('s5'))
    await vi.advanceTimersByTimeAsync(40 * ASK_AGAIN_MS)
    expect(went).toEqual([])
    h.conn = has('late')
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS)
    expect(went).toEqual(['s5'])
    h.conn = null
    askAgainLater('s6', 'box', async () => waits, () => went.push('s6'))
    waits = false
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS)
    expect(went).toEqual(['s5', 's6'])
  } finally { vi.useRealTimers() }
})
