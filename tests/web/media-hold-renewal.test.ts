/**
 * The page's media hold is renewed for as long as its microphone is open, also where the
 * music setting is off (web/src/api/media-hold.ts).
 *
 * The hold says two things to the server: keep the music off, and a microphone is open on this
 * machine (src/core/stt/open-mics.ts), which a voice conversation in another window stands aside
 * for. Until 2026-12-28 a page that heard "the setting is off" stopped renewing, so the server
 * forgot its microphone after one TTL (90 s) of a dictation still going on. Only "this is
 * another device" ends the renewals: such a hold is never kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { acquireMediaHold, isOwnMediaHold } from '../../web/src/api/media-hold'

const RENEW_MS = 15_000

interface Post { id: string; action: string; source: string }
let posts: Post[] = []
let reply: Record<string, unknown> = {}

beforeEach(() => {
  vi.useFakeTimers()
  posts = []
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    posts.push(JSON.parse(init.body) as Post)
    return { ok: true, json: async () => reply }
  }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("the page's media hold", () => {
  it.each([
    ['the setting is on', { enabled: true, active: true }],
    ['the setting is off', { enabled: false, active: false }],
  ])('is renewed every 15 s until its release: %s', async (_name, answer) => {
    reply = answer
    const hold = acquireMediaHold('mic')
    await vi.advanceTimersByTimeAsync(RENEW_MS * 8 + 100)
    expect(posts.map((p) => p.action)).toEqual(Array(9).fill('hold'))
    expect(new Set(posts.map((p) => p.id)).size).toBe(1)
    hold.release()
    await vi.advanceTimersByTimeAsync(RENEW_MS * 3)
    expect(posts.map((p) => p.action)).toEqual([...Array(9).fill('hold'), 'release'])
  })

  it('on another device it asks once and renews nothing', async () => {
    reply = { enabled: true, active: false, otherDevice: true }
    const hold = acquireMediaHold('mic')
    await vi.advanceTimersByTimeAsync(RENEW_MS * 4)
    expect(posts.map((p) => p.action)).toEqual(['hold'])
    hold.release()
    await vi.advanceTimersByTimeAsync(100)
  })

  it('knows its own holds by their id, also after their release', async () => {
    reply = { enabled: true, active: true }
    const hold = acquireMediaHold('mic')
    await vi.advanceTimersByTimeAsync(100)
    const id = posts[0].id
    expect(isOwnMediaHold(id)).toBe(true)
    expect(isOwnMediaHold('mac-dictation-0123456789abcdef')).toBe(false)
    hold.release()
    await vi.advanceTimersByTimeAsync(100)
    // An event the server sent before the release landed still names it: it stays this page's own.
    expect(isOwnMediaHold(id)).toBe(true)
  })
})
