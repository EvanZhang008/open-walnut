/**
 * A session stream says what its replay is of (`replay {through, gap?}`, src/web/sse-channels.ts): the phone's voice
 * mode must not read a turn aloud by what it knew before frames were lost, nor start to read what happened while
 * it was away. The ring keeps one turn at most, so a client that comes back after a turn's start has missed the
 * line that began it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Request, Response } from 'express'
import { _deleteSseChannelForTesting, attachSse, closeAllSseChannels, emitSse, noteSseGap } from '../../src/web/sse-channels.js'

/** One connection: what it was sent, as `event data` lines. */
function connect(key: string, lastEventId?: string) {
  const got: Array<{ id?: number; event: string; data: Record<string, unknown> }> = []
  let close = () => {}
  const req = { header: () => lastEventId, query: {}, method: 'GET', originalUrl: `/${key}`, on: (_: string, f: () => void) => { close = f } } as unknown as Request
  const res = {
    status: () => res, setHeader: () => {}, write: (chunk: string) => {
      const event = /^event: (.*)$/m.exec(chunk)?.[1]
      const id = /^id: (.*)$/m.exec(chunk)?.[1]
      if (event) got.push({ ...(id ? { id: Number(id) } : {}), event, data: JSON.parse(/^data: (.*)$/m.exec(chunk)![1]!) as Record<string, unknown> })
      return true
    },
  } as unknown as Response
  attachSse(key, req, res, { saysReplay: true, onAttach: (write) => write('bridge-online', {}) })
  return { got, close: () => close(), replay: () => got.find((f) => f.event === 'replay')!.data, last: () => String(got.filter((f) => f.id).at(-1)!.id) }
}

afterEach(() => closeAllSseChannels())

describe('what a replay is of', () => {
  it('comes after the attach frame and before the replay, and names the last event before the connection', () => {
    emitSse('r1', 'line-taken', { messageIds: ['q1'] })
    const c = connect('r1')
    emitSse('r1', 'text-delta', { delta: 'a' })
    expect(c.got.map((f) => f.event)).toEqual(['bridge-online', 'replay', 'line-taken', 'text-delta'])
    const through = c.replay().through as number
    expect(c.got[2]!.id).toBeLessThanOrEqual(through)
    expect(c.got[3]!.id).toBeGreaterThan(through)
    expect(c.replay().gap).toBeUndefined()
  })

  it('no gap when the ring still holds all that was missed', () => {
    const c = connect('r2')
    emitSse('r2', 'turn-start', {}, { reset: true })
    emitSse('r2', 'text-delta', { delta: 'a' })
    c.close()
    emitSse('r2', 'turn-end', {})
    expect(connect('r2', c.last()).replay().gap).toBeUndefined()
  })

  it('a gap once a new turn dropped the line that began it, and once the ring is full', () => {
    const c = connect('r3')
    emitSse('r3', 'text-delta', { delta: 'a' })
    c.close()
    emitSse('r3', 'line-taken', { messageIds: ['q2'] })
    emitSse('r3', 'turn-start', {}, { reset: true })
    expect(connect('r3', c.last()).replay().gap).toBe(true)
    const d = connect('r4')
    emitSse('r4', 'text-delta', { delta: 'a' })
    d.close()
    for (let i = 0; i < 600; i++) emitSse('r4', 'text-delta', { delta: 'b' })
    expect(connect('r4', d.last()).replay().gap).toBe(true)
  })

  it('a gap when the channel, or the process, is newer than the client', () => {
    const c = connect('r5')
    emitSse('r5', 'text-delta', { delta: 'a' })
    c.close()
    _deleteSseChannelForTesting('r5')
    emitSse('other', 'text-delta', { delta: 'x' })
    expect(connect('r5', c.last()).replay().gap).toBe(true)
    expect(connect('r5', '99999999').replay().gap).toBe(true)
  })

  it('a gap of the source is told to who listens and to who comes back', () => {
    const c = connect('r6')
    emitSse('r6', 'text-delta', { delta: 'a' })
    const last = c.last()
    noteSseGap('r6')
    expect(c.got.at(-1)).toMatchObject({ event: 'replay', data: { gap: true } })
    c.close()
    expect(connect('r6', last).replay().gap).toBe(true)
  })
})
