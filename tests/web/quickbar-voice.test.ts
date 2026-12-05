/**
 * The quick bar's mic switch and its keys (web/src/components/quickbar/quickbar-voice.ts,
 * quickbar-native.ts): Cmd-K and Cmd-Shift-K are two keys that never answer for each other, and
 * the switch reads off until it is turned on, then as it was last left.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isQuickBarKey, isQuickBarSearchKey, isQuickBarVoiceKey, quickBarVoiceKeyLabel } from '../../web/src/components/quickbar/quickbar-native'
import { rememberVoice, voiceLeftOn } from '../../web/src/components/quickbar/quickbar-voice'

type Press = { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }
const press = (p: Press) => ({ code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...p }) as KeyboardEvent

const on = (platform: string) => vi.stubGlobal('navigator', { platform, userAgent: platform })
afterEach(() => vi.unstubAllGlobals())

describe('the quick bar keys', () => {
  it('on a Mac: Cmd-K opens, Cmd-Shift-K is the mic, and Control-K stays the text field\'s own key', () => {
    on('MacIntel')
    expect(isQuickBarSearchKey(press({ key: 'k', metaKey: true }))).toBe(true)
    expect(isQuickBarVoiceKey(press({ key: 'k', metaKey: true }))).toBe(false)
    // Shift makes the letter a capital.
    expect(isQuickBarVoiceKey(press({ key: 'K', metaKey: true, shiftKey: true }))).toBe(true)
    expect(isQuickBarSearchKey(press({ key: 'K', metaKey: true, shiftKey: true }))).toBe(false)
    expect(isQuickBarSearchKey(press({ key: 'k', ctrlKey: true }))).toBe(false)
    expect(isQuickBarVoiceKey(press({ key: 'K', ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(quickBarVoiceKeyLabel()).toBe('⇧⌘K')
  })

  it('off a Mac: Control does what Command does', () => {
    on('Linux x86_64')
    expect(isQuickBarSearchKey(press({ key: 'k', ctrlKey: true }))).toBe(true)
    expect(isQuickBarVoiceKey(press({ key: 'K', ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(isQuickBarVoiceKey(press({ key: 'k', ctrlKey: true }))).toBe(false)
    expect(quickBarVoiceKeyLabel()).toBe('Ctrl+Shift+K')
  })

  it('on a layout with no Latin letters the key in K\'s place answers', () => {
    on('MacIntel')
    // A Russian layout: the K key types \u043b.
    expect(isQuickBarSearchKey(press({ key: '\u043b', code: 'KeyK', metaKey: true }))).toBe(true)
    expect(isQuickBarVoiceKey(press({ key: '\u041b', code: 'KeyK', metaKey: true, shiftKey: true }))).toBe(true)
    // A Latin layout that moved its letters (Dvorak): the letter typed decides, not the place.
    expect(isQuickBarSearchKey(press({ key: 't', code: 'KeyK', metaKey: true }))).toBe(false)
    expect(isQuickBarSearchKey(press({ key: 'k', code: 'KeyV', metaKey: true }))).toBe(true)
  })

  it('Option with them is another key, and neither is the bar\'s own key', () => {
    on('MacIntel')
    expect(isQuickBarSearchKey(press({ key: 'k', metaKey: true, altKey: true }))).toBe(false)
    expect(isQuickBarVoiceKey(press({ key: 'K', metaKey: true, altKey: true, shiftKey: true }))).toBe(false)
    expect(isQuickBarKey(press({ key: 'K', code: 'KeyK', metaKey: true, shiftKey: true }))).toBe(false)
    expect(isQuickBarVoiceKey(press({ key: ' ', code: 'Space', metaKey: true, ctrlKey: true, altKey: true }))).toBe(false)
  })
})

describe('the mic as it was left', () => {
  let store: Map<string, string>
  let refuse = false
  beforeEach(() => {
    store = new Map()
    refuse = false
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { if (refuse) throw new Error('quota'); store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })
  })

  it('is off until it is turned on, then as it was last left', () => {
    expect(voiceLeftOn()).toBe(false)
    rememberVoice(true)
    expect(voiceLeftOn()).toBe(true)
    rememberVoice(false)
    expect(voiceLeftOn()).toBe(false)
  })

  it('is kept as a page view, which the server mirrors and another device takes on', () => {
    rememberVoice(true)
    expect(store.get('open-walnut-view:quickbar.voice')).toBe('true')
  })

  it('reads what the other surface (the Mac app\'s panel, another window) wrote since', () => {
    rememberVoice(true)
    store.set('open-walnut-view:quickbar.voice', 'false')
    expect(voiceLeftOn()).toBe(false)
  })

  it('reads off from anything that is not a yes or no (an older build, a hand edit)', () => {
    for (const text of ['"on"', '1', '{', 'null']) {
      store.set('open-walnut-view:quickbar.voice', text)
      expect(voiceLeftOn()).toBe(false)
    }
  })

  it('still holds for this load when storage refuses the write', () => {
    refuse = true
    rememberVoice(true)
    expect(voiceLeftOn()).toBe(true)
    refuse = false
    rememberVoice(false)
    expect(voiceLeftOn()).toBe(false)
  })
})
