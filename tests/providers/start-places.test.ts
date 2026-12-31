/** The places of a machine's live session limit (start-places.ts): one count of what runs and what is starting. */
import { describe, expect, it } from 'vitest'
import { createStartPlaces } from '../../src/providers/start-places.js'
import { claimLiveLimit } from '../../src/providers/wait-hand-core.js'

describe('the places of a machine', () => {
  it('counts live processes and starts under way, each session once', () => {
    const live = new Set(['a', 'b'])
    const places = createStartPlaces(() => live)
    const first = places.hold('c')
    const again = places.hold('c')
    expect(places.taken()).toBe(3)
    // Its process is up before its start ended: still one place.
    live.add('c')
    expect(places.taken()).toBe(3)
    expect(places.taken('c')).toBe(2)
    live.delete('c')
    first(); first()
    expect(places.taken()).toBe(3)
    again()
    expect(places.taken()).toBe(2)
  })

  it('takes a limit only from the claim of the machine\'s own server', () => {
    expect(claimLiveLimit({ ownServer: true, liveLimit: 2 })).toBe(2)
    expect(claimLiveLimit({ ownServer: true, liveLimit: 0 })).toBe(0)
    expect(claimLiveLimit({ ownServer: true })).toBeUndefined()
    expect(claimLiveLimit({ liveLimit: 2 })).toBeUndefined()
    for (const bad of [-1, 1.5, '2', null, Infinity]) expect(claimLiveLimit({ ownServer: true, liveLimit: bad })).toBeUndefined()
  })
})
