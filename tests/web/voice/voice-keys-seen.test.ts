/**
 * Whether the composer's voice keys are what the person sees (web/src/voice/voice-keys-seen.ts), for
 * the card that says voice is on whenever they are not (voice-elsewhere.ts).
 *
 * "Seen" is a hit test with no knowledge of what covers: a press at the middle of the keys would
 * land on them. Of the corner stack only the voice card itself is passed over: any other notice
 * over the keys is a cover like any other. Before (2026-12-27, review rounds 1 and 2) it was told from the page's class names
 * after a press: a file's own full screen, the drawing editor's and the Scratchpad were missed, and a
 * cover that came with no press was not found until the next one.
 *
 * The document here is a fake (voice-keys-fakes.ts): boxes and what lies at a point are what each
 * test says. A notice of the corner over the keys and the phone's layers are in
 * voice-keys-under.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { quotedStrings } from '../../helpers/source-literals'
import { armed, doc, fullscreen, loadWatcher, notice, onFakePage, pass, phoneLayers, served, slotOf, stackBox, thing, voiceKeys, win } from './voice-keys-fakes'

const { keysInFront, watchVoiceKeys, STEADY_MS } = await loadWatcher()
const watch = (el: HTMLElement | null) => armed(watchVoiceKeys, el)
onFakePage()

describe('the hit test', () => {
  it('seen: the top-most element at the middle of the keys is the keys, or a part of them', () => {
    const { el, orb } = voiceKeys()
    doc.at = [el, thing('composer'), thing('page')]
    expect(keysInFront(el)).toBe(true)
    doc.at = [orb, el, thing('composer')]
    expect(keysInFront(el)).toBe(true)
  })

  it('covered: anything else on top, whatever it is called', () => {
    const { el } = voiceKeys()
    for (const cover of ['another session full screen', 'a file full screen', 'the drawing editor', 'the Scratchpad', 'a focus cover', 'a phone layer', 'the drawer', 'a dialog mask']) {
      doc.at = [thing(cover), el]
      expect(keysInFront(el), cover).toBe(false)
    }
    // Nothing there at all (the keys take no press: under an inert page).
    doc.at = []
    expect(keysInFront(el)).toBe(false)
  })

  it('the voice card over the keys is passed over: the card never keeps itself up', () => {
    const { el } = voiceKeys()
    const voice = slotOf('voice')
    const card = notice('the voice card', voice)
    doc.at = [card, voice, stackBox, el]
    expect(keysInFront(el)).toBe(true)
    // What lies under the card still counts.
    doc.at = [card, thing('a sheet'), el]
    expect(keysInFront(el)).toBe(false)
  })

  it('any other notice of the stack over the keys is a cover: a card that waits for an answer, a toast', () => {
    // 2026-12-27: every element of the stack was passed over, so a card waiting for an answer that
    // lay over the keys brought no voice card, and nothing on the screen said the microphone was open.
    const { el } = voiceKeys()
    for (const kind of ['waiting', 'toasts'] as const) {
      doc.at = [notice(`a notice of ${kind}`, slotOf(kind)), el]
      expect(keysInFront(el), kind).toBe(false)
      // With the voice card over it too.
      doc.at = [notice('the voice card', slotOf('voice')), notice(`a notice of ${kind}`, slotOf(kind)), el]
      expect(keysInFront(el), kind).toBe(false)
    }
    // The stack's and a slot's own boxes draw nothing: where the stack scrolls they take a press, and are passed over.
    doc.at = [slotOf('toasts'), stackBox, el]
    expect(keysInFront(el)).toBe(true)
  })

  it('off the window: the middle of the keys is outside it (a page that is away is moved far out), and nothing is hit-tested', () => {
    for (const box of [
      { left: -100000, top: -100000, width: 120, height: 32 },
      { left: 1440, top: 840, width: 120, height: 32 },
      { left: 1200, top: 900, width: 120, height: 32 },
      { left: -200, top: 840, width: 120, height: 32 },
    ]) {
      const { el } = voiceKeys(box)
      doc.at = [el]
      expect(keysInFront(el), JSON.stringify(box)).toBe(false)
    }
    expect(doc.hitTests).toBe(0)
  })

  it('no box (a chat hidden beside a file view), off the page, or not drawn at all', () => {
    const hidden = voiceKeys({ left: 0, top: 0, width: 0, height: 0 })
    doc.at = [hidden.el]
    expect(keysInFront(hidden.el)).toBe(false)
    const gone = voiceKeys()
    gone.keys.isConnected = false
    doc.at = [gone.el]
    expect(keysInFront(gone.el)).toBe(false)
    expect(gone.keys.reads, 'not even measured').toBe(0)
    expect(keysInFront(null)).toBe(false)
  })
})

describe('steady', () => {
  it('armed, the keys are seen at once, with no read in that task; the first look is after the frame', () => {
    const { el, keys } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    expect(a.said).toEqual([true])
    expect(keys.reads + doc.hitTests, 'the conversation has just opened from them').toBe(0)
    pass(16)
    expect(keys.reads).toBe(1)
    expect(doc.hitTests).toBe(1)
    expect(a.said).toEqual([true])
  })

  it('not seen takes two looks that agree, at least STEADY_MS apart', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    pass(300)
    doc.at = [thing('a sheet'), el]
    win.dispatchEvent(new Event('pointerup'))
    pass(16)
    expect(a.said, 'one look is not enough').toEqual([true])
    pass(STEADY_MS - 20)
    expect(a.said, 'nor a second one too soon').toEqual([true])
    pass(40)
    expect(a.said).toEqual([true, false])
  })

  it('a menu passing over the keys brings no card: gone before the second look', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    pass(300)
    doc.at = [thing('a menu'), el]
    win.dispatchEvent(new Event('pointerup'))
    pass(100)
    doc.at = [el]
    pass(2_000)
    expect(a.said).toEqual([true])
  })

  it('seen is said at once, at the first look that finds them', () => {
    const { el } = voiceKeys()
    doc.at = [thing('a sheet'), el]
    const a = watch(el)
    pass(600)
    expect(a.said).toEqual([true, false])
    doc.at = [el]
    win.dispatchEvent(new Event('keyup'))
    pass(16)
    expect(a.said).toEqual([true, false, true])
  })

  it('a composer drawn again in one commit (its element gone, then another) is not out of sight', () => {
    const first = voiceKeys()
    doc.at = [first.el]
    const a = watch(first.el)
    pass(300)
    const second = voiceKeys()
    a.w.ref(null)
    a.w.ref(second.el)
    doc.at = [second.el]
    pass(2_000)
    expect(a.said).toEqual([true])
    // A composer that draws none (a Tree Mode question page, the Mac away) is, once that has held.
    a.w.ref(null)
    pass(16)
    expect(a.said).toEqual([true])
    pass(STEADY_MS + 30)
    expect(a.said).toEqual([true, false])
  })
})

describe('when it looks', () => {
  it('about once a second with no press at all: voice is hands-free', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    pass(300)
    const before = doc.hitTests
    // A file goes full screen by a link an answer opened, a focus starts by its schedule: no press, no key.
    doc.at = [thing('a cover that came by itself'), el]
    pass(1_000)
    expect(doc.hitTests).toBeGreaterThan(before)
    pass(STEADY_MS + 30)
    expect(a.said).toEqual([true, false])
    // And it is found gone the same way.
    doc.at = [el]
    pass(1_000)
    expect(a.said).toEqual([true, false, true])
  })

  it('after a change of what is full screen or of the phone\'s layers, a window resize, and the document showing again', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    for (const [name, change] of [
      ['full screen', () => fullscreen.changed()],
      ['phone layers', () => phoneLayers.changed()],
      ['resize', () => { win.dispatchEvent(new Event('resize')) }],
      ['visible again', () => { doc.dispatchEvent(new Event('visibilitychange')) }],
    ] as const) {
      // A conversation of its own each time, so the once-a-second look falls outside what is counted.
      const a = watch(el)
      pass(300)
      const before = doc.hitTests
      change()
      expect(doc.hitTests, `${name}: not in the task that changed it`).toBe(before)
      pass(16)
      expect(doc.hitTests, `${name}: after the frame`).toBe(before + 1)
      pass(260)
      expect(doc.hitTests, `${name}: and once its motion ended`).toBe(before + 2)
      a.w.arm(false)
    }
  })

  it('never while a press or a page switch is being served: the look waits its turn', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    watch(el)
    pass(300)
    const before = doc.hitTests
    served.held = true
    win.dispatchEvent(new Event('pointerup'))
    pass(1_500)
    expect(doc.hitTests, 'no layout read while the press is drawn').toBe(before)
    expect(served.asked.every((name) => name === 'voice keys')).toBe(true)
    served.release()
    expect(doc.hitTests).toBe(before + 1)
  })

  it('not while the document is hidden', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    pass(300)
    const before = doc.hitTests
    doc.visibilityState = 'hidden'
    doc.at = []
    pass(5_000)
    expect(doc.hitTests).toBe(before)
    expect(a.said).toEqual([true])
  })

  it('its page shown again: what was seen is forgotten at once, before anyone decides by it, and looked for again', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    pass(300)
    // Away and back: a sheet that was away at the last look now covers the keys.
    doc.at = [thing('a sheet that came back with the page'), el]
    const before = doc.hitTests
    a.w.forget()
    expect(a.said, 'said in the call, with no read').toEqual([true, false])
    expect(doc.hitTests).toBe(before)
    pass(2_000)
    expect(a.said).toEqual([true, false])
    // Back with the keys in front: said at the first look.
    const b = watch(el)
    doc.at = [el]
    b.w.forget()
    expect(b.said).toEqual([true, false])
    pass(16)
    expect(b.said).toEqual([true, false, true])
  })
})

describe('what watching costs', () => {
  it('nothing until a conversation opens, and nothing after it is let go', () => {
    const { el, keys } = voiceKeys()
    doc.at = [el]
    const said: boolean[] = []
    const w = watchVoiceKeys((seen) => { said.push(seen) })
    w.ref(el)
    w.forget()
    win.dispatchEvent(new Event('pointerup'))
    win.dispatchEvent(new Event('resize'))
    fullscreen.changed()
    pass(5_000)
    expect(said).toEqual([])
    expect(keys.reads + doc.hitTests).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(fullscreen.fns.size + phoneLayers.fns.size).toBe(0)

    w.arm(true)
    expect(fullscreen.fns.size + phoneLayers.fns.size).toBe(2)
    pass(3_000)
    const looks = doc.hitTests
    expect(looks, 'a frame, its settling, then one a second').toBeGreaterThanOrEqual(3)
    expect(looks).toBeLessThanOrEqual(6)

    w.arm(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(fullscreen.fns.size + phoneLayers.fns.size).toBe(0)
    win.dispatchEvent(new Event('pointerup'))
    pass(5_000)
    expect(doc.hitTests).toBe(looks)
    // Armed again (voice opened again): it says where the keys stand anew.
    w.arm(true)
    expect(said).toEqual([true, true])
    w.arm(false)
  })

  it('the close key of the keys takes the focus when asked (Back to session)', () => {
    const { el, close } = voiceKeys()
    const a = watch(el)
    a.w.focusClose()
    expect(close.focused).toBe(1)
  })
})

describe('the source', () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, '../../..', rel), 'utf8')
  const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')

  it('knows no cover by its class: the corner stack alone is named, to pass over the voice card and tell its other notices', () => {
    const src = code('web/src/voice/voice-keys-seen.ts')
    const named = quotedStrings(read('web/src/voice/voice-keys-seen.ts'), /^[.#[]/)
    expect(named).toEqual(['.corner-stack, .corner-slot', '.corner-slot-voice', '.corner-slot', '[data-testid="voice-close"]'])
    expect(src).not.toMatch(/ResizeObserver|classList|querySelectorAll/)
    // The names are the stack's own: its class, a slot's, and the one the voice card's slot is given.
    const stack = read('web/src/components/common/corner-stack.tsx')
    expect(stack).toContain("const STACK_CLASS = 'corner-stack';")
    expect(stack).toContain("<div className={className ? `corner-slot ${className}` : 'corner-slot'} style={{ order }}>{children}</div>")
    expect(read('web/src/components/sessions/VoiceElsewhereCard.tsx')).toContain('<CornerSlot order={CORNER_ORDER.voice} className="corner-slot-voice">')
    // Only the voice card and the two boxes that draw nothing are passed over, never the whole stack.
    expect(src).toContain('if (hit.closest(VOICE_SLOT) || hit.matches(STACK_BOXES)) continue;')
  })

  it('reads the layout once per look, and every timer of it waits for a press being served', () => {
    const src = code('web/src/voice/voice-keys-seen.ts')
    expect(src.match(/getBoundingClientRect\(/g)).toHaveLength(1)
    expect(src.match(/elementsFromPoint\(/g)).toHaveLength(1)
    const later = [...src.matchAll(/(?:setTimeout|requestAnimationFrame|subscribeWorkingSecond)\((?:Date\.now\(\), )?\(\) => \{([^}]*)\}/g)]
    expect(later).toHaveLength(3)
    for (const timer of later) expect(timer[1], timer[0]).toContain("whenPressServed('voice keys', TURN, lookAll)")
    // The look that needs no press rides the page's one second clock: no interval of this file's.
    expect(src).not.toMatch(/setInterval\(/)
    expect(src.match(/(?:setTimeout|requestAnimationFrame|subscribeWorkingSecond)\(/g)).toHaveLength(3)
  })

  it('the panel hands the composer\'s voice control over, the keys and Talk alike, and each puts the ref on its own element', () => {
    const panel = read('web/src/components/sessions/SessionPanel.tsx')
    expect(panel).toMatch(/const voiceKeysRef = useVoiceElsewhere\(voice, shownSignal, \{[^\n]*panel: panelRef, showChat: showChatForVoice \}\);/)
    expect(panel).toContain('<VoiceKeys voice={voice} keysRef={voiceKeysRef} /> : <VoiceTalkButton onClick={voice.start} keysRef={voiceKeysRef} />')
    // The experiment switched off in Settings while voice is open: the composer draws no keys from then on, so voice closes.
    expect(panel).toMatch(/const voice = useVoiceConversation\([^\n]*\n\s*useVoiceEndsWithExperiment\(voiceOn, voice\);/)
    const bar = read('web/src/components/sessions/VoiceConversationBar.tsx')
    expect(bar).toMatch(/<button\s+ref=\{keysRef\}\s+type="button"\s+className="mic-btn voice-talk-entry"/)
    expect(bar).toContain('<span ref={keysRef} className={`voice-keys is-${phase}`} data-testid="voice-bar"')
    expect(bar).toContain('data-testid="voice-close"')
  })
})
