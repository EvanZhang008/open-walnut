/**
 * Which microphones are open for dictation on this machine (src/core/stt/open-mics.ts), as the
 * media hold keeps them (src/core/stt/media-hold.ts).
 *
 * 2026-12-28: a sentence dictated with voice mode on was also sent by voice mode. A voice
 * conversation in a window stands aside while a dictation has a microphone, and for the ones that
 * are not that window's (the Mac app's dictation key, the quick bar panel, another window) the
 * server is who knows. Contract under test:
 *   - every voice input that holds counts, whatever the music setting says;
 *   - a voice conversation's own microphone never counts as a dictation;
 *   - the windows are told when the list changes, and not on a renewal;
 *   - one that stops renewing ends after its TTL, and the windows are told then;
 *   - a renewal that lands after its release opens nothing;
 *   - the cap on how long the music stays off is the music's: a dictation that goes on past it
 *     stays in the list for as long as it renews;
 *   - it says how long it has listened, since a restart forgets every microphone.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('stt-open-mics-test'))

import { MediaHold, HOLD_MAX_MS, HOLD_TTL_MS, MEDIA_HOLD_RENEW_MS } from '../../src/core/stt/media-hold.js'
import { VOICE_CONVERSATION_SOURCE, type OpenMic } from '../../src/core/stt/open-mics.js'

const MAC = 'mac-dictation-0123456789abcdef'
const PAGE = 'web-0123456789abcdef'
const VOICE = 'web-voice0123456789'

let made: MediaHold[] = []

/** A media hold on the fake clock, with the music setting on or off, and every list it told the windows. */
function make(enabled: boolean) {
  const told: OpenMic[][] = []
  const hold = new MediaHold({
    controller: () => null,
    enabled: async () => enabled,
    emitMics: (mics) => told.push(mics),
    file: null,
    now: () => Date.now(),
  })
  made.push(hold)
  return { hold, told }
}

beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }) })
afterEach(() => {
  for (const h of made) h.dispose()
  made = []
  vi.useRealTimers()
})

describe.each([['on', true], ['off', false]] as const)('the microphones open for dictation, the music setting %s', (_name, enabled) => {
  it('a dictation counts from its hold to its release, and the windows are told both', async () => {
    const { hold, told } = make(enabled)
    expect(hold.dictationMics()).toEqual([])
    await hold.hold(MAC, 'mac-dictation')
    expect(hold.dictationMics()).toEqual([{ id: MAC, source: 'mac-dictation' }])
    expect(told).toEqual([[{ id: MAC, source: 'mac-dictation' }]])
    await hold.release(MAC)
    expect(hold.dictationMics()).toEqual([])
    expect(told).toEqual([[{ id: MAC, source: 'mac-dictation' }], []])
  })

  it("a voice conversation's own microphone is not a dictation, and tells the windows nothing", async () => {
    const { hold, told } = make(enabled)
    await hold.hold(VOICE, VOICE_CONVERSATION_SOURCE)
    expect(hold.listening()).toBe(true)
    expect(hold.dictationMics()).toEqual([])
    await hold.release(VOICE)
    expect(told).toEqual([])
  })

  it('renewed, it stays open past its first TTL, and the windows are told once', async () => {
    const { hold, told } = make(enabled)
    await hold.hold(MAC, 'mac-dictation')
    for (let t = 0; t < HOLD_TTL_MS * 3; t += MEDIA_HOLD_RENEW_MS) {
      await vi.advanceTimersByTimeAsync(MEDIA_HOLD_RENEW_MS)
      await hold.hold(MAC, 'mac-dictation')
    }
    expect(hold.dictationMics()).toEqual([{ id: MAC, source: 'mac-dictation' }])
    expect(told).toHaveLength(1)
  })

  it('one that stops renewing ends after its TTL, and the windows are told then', async () => {
    const { hold, told } = make(enabled)
    await hold.hold(MAC, 'mac-dictation')
    await vi.advanceTimersByTimeAsync(HOLD_TTL_MS - 1_000)
    expect(told).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(told).toEqual([[{ id: MAC, source: 'mac-dictation' }], []])
    expect(hold.dictationMics()).toEqual([])
  })

  it('two at once: the list holds both, and the last release empties it', async () => {
    const { hold, told } = make(enabled)
    await hold.hold(MAC, 'mac-dictation')
    await hold.hold(VOICE, VOICE_CONVERSATION_SOURCE)
    await hold.hold(PAGE, 'mic')
    expect(hold.dictationMics().map((m) => m.source)).toEqual(['mac-dictation', 'mic'])
    await hold.release(MAC)
    expect(hold.dictationMics()).toEqual([{ id: PAGE, source: 'mic' }])
    await hold.release(PAGE)
    expect(told.map((mics) => mics.map((m) => m.id))).toEqual([[MAC], [MAC, PAGE], [PAGE], []])
  })

  it('a renewal that lands after its release opens nothing', async () => {
    const { hold, told } = make(enabled)
    await hold.hold(MAC, 'mac-dictation')
    await hold.release(MAC)
    await hold.hold(MAC, 'mac-dictation')
    expect(hold.dictationMics()).toEqual([])
    expect(told).toHaveLength(2)
  })

  it('a dictation longer than the cap on the music stays in the list while it renews, and its release still ends it', async () => {
    const { hold, told } = make(enabled)
    await hold.hold(MAC, 'mac-dictation')
    for (let t = 0; t < HOLD_MAX_MS + 10 * 60_000; t += MEDIA_HOLD_RENEW_MS) {
      await vi.advanceTimersByTimeAsync(MEDIA_HOLD_RENEW_MS)
      await hold.hold(MAC, 'mac-dictation')
      expect(hold.dictationMics(), `open ${Math.round((t + MEDIA_HOLD_RENEW_MS) / 60_000)} min in`).toEqual([{ id: MAC, source: 'mac-dictation' }])
    }
    // The music's cap did end the music's hold (the setting on): only the microphone goes on.
    if (enabled) expect((await hold.status()).active).toBe(false)
    expect(told).toHaveLength(1)
    await hold.release(MAC)
    expect(hold.dictationMics()).toEqual([])
    // A renewal that was on its way when the release landed opens nothing, past the cap too.
    await hold.hold(MAC, 'mac-dictation')
    expect(hold.dictationMics()).toEqual([])
    expect(told).toEqual([[{ id: MAC, source: 'mac-dictation' }], []])
  })

  it('says how long it has listened for microphones', async () => {
    const { hold } = make(enabled)
    expect(hold.micsKnownMs()).toBe(0)
    await vi.advanceTimersByTimeAsync(7_500)
    expect(hold.micsKnownMs()).toBe(7_500)
  })
})
