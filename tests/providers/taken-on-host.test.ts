/**
 * The Mac is back with a relayed phone message still to hand on, and the companion gave it to the
 * session's machine meanwhile: that machine is asked, and what it has is not written again.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import type { QueuedMessage } from '../../src/core/session-queue-store.js'

const h = vi.hoisted(() => ({ conn: null as null | { hasCapability: () => boolean; send: (c: string, p: { ids: string[] }) => Promise<Record<string, unknown>> }, asked: [] as string[][] }))
vi.mock('../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: () => h.conn }))

import { forgetRelayedHandOut, noteRelayedHandOut } from '../../src/core/relay-fates.js'
import { mayBeOnHost, takenOnHost } from '../../src/providers/taken-on-host.js'

/** A row as the queue hands it out. */
const row = (id: string, relayedAt?: number): QueuedMessage => {
  const m: QueuedMessage = { id, sessionId: 's', message: 'words', status: 'processing', enqueuedAt: new Date().toISOString(), ...(relayedAt === undefined ? {} : { relayedAt }) }
  noteRelayedHandOut([m])
  return m
}
const has = (...ids: string[]) => ({ hasCapability: () => true, send: async (_c: string, p: { ids: string[] }) => { h.asked.push(p.ids); return { ok: true, found: p.ids.filter((id) => ids.includes(id)) } } })

beforeEach(() => { forgetRelayedHandOut(['late', 'just-now', 'not-told']); h.asked.length = 0; h.conn = has('late') })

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
  h.conn = null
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
