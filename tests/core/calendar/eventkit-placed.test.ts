/**
 * Calendar placed on a Mac that never led (the experiment plugin_backend_on_host, own sign-in): that Mac runs a replica
 * server, but the placed plugin is the one runner of Calendar there, so its macOS calendars are reachable (review round 4, S2).
 * A replica that does not run Calendar as the placed runner still says they are not.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ follower: true, placed: false }))
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => state.follower, followerName: () => 'The Walnut server on home-mac' }))
vi.mock('../../../src/core/plugins/placed-here.js', () => ({ runsAsPlacedBackend: (id: string) => state.placed && id === 'calendar' }))

import { createEventKitSource } from '../../../src/core/calendar/sources/eventkit.js'

const realPlatform = process.platform
afterEach(() => { Object.defineProperty(process, 'platform', { value: realPlatform }) })

describe('EventKit on a replica server', () => {
  it('is reachable when Calendar runs there as the placed backend, and not otherwise', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    state.placed = false
    expect(createEventKitSource().available()).toMatchObject({ ok: false, reason: 'cloud' })
    state.placed = true
    expect(createEventKitSource().available()).toEqual({ ok: true })
    state.follower = false
    state.placed = false
    expect(createEventKitSource().available()).toEqual({ ok: true })
    state.follower = true
  })
})
