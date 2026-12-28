/**
 * The voice keys under a notice of the corner, and under a layer of the phone
 * (web/src/voice/voice-keys-seen.ts), for the card that says voice is on whenever they are not seen.
 *
 * A notice: the card's coming moves the other notices, so one that lay over the keys keeps them
 * out of sight while its kind still shows and the keys have not moved, until the person presses
 * one of its keys; and "not seen" says whether a notice alone covers them (the card then draws no way
 * back). On the phone a layer or a dialog covers the whole screen for certain: said in the task
 * that opens or closes it, with no look (2026-12-28: the card's row came two looks after the
 * drawer and pushed it down under the finger).
 *
 * The page is a fake (voice-keys-fakes.ts). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { armed, doc, layout, loadWatcher, modals, notice, onFakePage, partOf, pass, phoneLayers, press, slotOf, thing, voiceKeys, win } from './voice-keys-fakes'

const { watchVoiceKeys, STEADY_MS } = await loadWatcher()
const watch = (el: HTMLElement | null) => armed(watchVoiceKeys, el)
onFakePage()

describe('a notice of the corner over the keys', () => {
  it('a card that waits for an answer over the keys brings the voice card, which goes when that card does', () => {
    const { el } = voiceKeys()
    const waiting = slotOf('waiting')
    doc.at = [el]
    const a = watch(el)
    pass(300)
    doc.at = [notice('a card that waits', waiting), el]
    pass(1_000 + STEADY_MS + 30)
    expect(a.said).toEqual([true, false])
    doc.at = [el]
    waiting.offsetHeight = 0
    pass(1_000)
    expect(a.said).toEqual([true, false, true])
  })

  it('a toast over the keys: the card that comes lifts the toast off them, and stays for as long as a toast shows', () => {
    const { el } = voiceKeys()
    const toasts = slotOf('toasts')
    doc.at = [el]
    const a = watch(el)
    pass(300)
    doc.at = [notice('a toast', toasts), el]
    pass(1_000 + STEADY_MS + 30)
    expect(a.said).toEqual([true, false])
    // The card took the toast's place at the corner and the toast rose: the card is passed over, so a
    // press would land on the keys. Said seen, the card would go, the toast drop back, and so on.
    const voice = slotOf('voice')
    doc.at = [notice('the voice card', voice), voice, el]
    pass(5_000)
    expect(a.said, 'no flicker').toEqual([true, false])
    // In the gap between the card and the toast above it, or over a crowded stack's short forms.
    doc.at = [el]
    pass(5_000)
    expect(a.said).toEqual([true, false])
    // The toast has gone: the card alone never keeps itself up.
    toasts.offsetHeight = 0
    doc.at = [notice('the voice card', voice), voice, el]
    pass(1_000)
    expect(a.said).toEqual([true, false, true])
  })

  it('the keys moved from under the notice (their session full screen, another column) are seen at once', () => {
    const { el, keys } = voiceKeys({ left: 300, top: 840, width: 120, height: 32 })
    const waiting = slotOf('waiting')
    doc.at = [notice('a card that waits', waiting), el]
    const a = watch(el)
    pass(600)
    expect(a.said).toEqual([true, false])
    keys.box = { left: 1200, top: 840, width: 120, height: 32 }
    doc.at = [el]
    win.dispatchEvent(new Event('pointerup'))
    pass(16)
    expect(a.said).toEqual([true, false, true])
  })

  it('the card that came for a sheet goes with the sheet, though the card itself lies over the keys', () => {
    const { el } = voiceKeys()
    doc.at = [thing('a sheet'), el]
    const a = watch(el)
    pass(600)
    expect(a.said).toEqual([true, false])
    doc.at = [notice('the voice card', slotOf('voice')), el]
    win.dispatchEvent(new Event('keyup'))
    pass(16)
    expect(a.said).toEqual([true, false, true])
  })

  it('says with "not seen" whether a notice alone lies over them, and again when that changes', () => {
    const { el } = voiceKeys()
    const waiting = slotOf('waiting')
    const card = notice('a card that waits', waiting)
    doc.at = [card, el]
    const a = watch(el)
    pass(600)
    expect(a.said).toEqual([true, false])
    expect(a.under).toEqual([false, true])
    // Held by that notice while the voice card's coming shows the keys through: still the notice.
    doc.at = [el]
    pass(1_000)
    expect(a.under).toEqual([false, true])
    // A dialog opened over it all: no longer a notice alone, said without the card going.
    doc.at = [thing('a dialog mask'), card, el]
    pass(1_000)
    expect(a.said).toEqual([true, false, false])
    expect(a.under).toEqual([false, true, false])
    // Anything else over the keys never was one.
    const { el: other } = voiceKeys()
    doc.at = [thing('a sheet'), other]
    const b = watch(other)
    doc.at = [thing('a sheet'), other]
    pass(600)
    expect(b.under).toEqual([false, false])
  })

  it('a key of that notice pressed (put aside, it may cover them no longer) is looked at afresh', () => {
    // 2026-12-28: a waiting card put aside by its own key kept the voice card up until it was
    // answered, 29 minutes later: its slot still drew its one line, clear of the keys.
    const { el } = voiceKeys()
    const waiting = slotOf('waiting')
    doc.at = [notice('a card that waits', waiting), el]
    const a = watch(el)
    pass(600)
    expect(a.said).toEqual([true, false])
    // Put aside: its line stands clear of the keys.
    doc.at = [el]
    pass(2_000)
    expect(a.said, 'held: its kind still shows').toEqual([true, false])
    press(partOf(waiting, 'key'), 'click')
    pass(16)
    expect(a.said).toEqual([true, false, true])
    // A key of one that still covers them changes nothing.
    const { el: other } = voiceKeys()
    const toasts = slotOf('toasts')
    doc.at = [notice('a toast', toasts), other]
    const b = watch(other)
    pass(600)
    press(partOf(toasts, 'key'), 'click')
    pass(2_000)
    expect(b.said).toEqual([true, false])
    // And a key anywhere else leaves the hold as it is.
    doc.at = [other]
    press(partOf(slotOf('waiting'), 'key'), 'click')
    press(thing('the page'), 'click')
    pass(2_000)
    expect(b.said).toEqual([true, false])
  })

  it('words typed into that notice, and a press that is on none of its keys, leave the card where it is', () => {
    // 2026-12-28: each letter of a note typed in a toast over the keys let the voice card go, and
    // the next look brought it back: the card left and returned several times in one sentence.
    const { el } = voiceKeys()
    const toasts = slotOf('toasts')
    const toast = notice('a toast', toasts)
    const field = partOf(toasts, 'field')
    doc.at = [toast, el]
    const a = watch(el)
    pass(600)
    expect(a.said).toEqual([true, false])
    // The card came and lifted the toast off the keys: held by the toast from here on.
    doc.at = [el]
    for (let letter = 0; letter < 12; letter++) {
      press(field, 'keyup')
      pass(120)
    }
    press(field, 'pointerup')
    press(field, 'click')
    press(toast, 'pointerup')
    press(toast, 'click')
    press(partOf(toasts, 'key'), 'keyup')
    press(partOf(toasts, 'key'), 'pointerup')
    pass(2_000)
    expect(a.said, 'never left').toEqual([true, false])
    // The click its key makes of a press is what ends the hold.
    press(partOf(toasts, 'key'), 'click')
    pass(16)
    expect(a.said).toEqual([true, false, true])
  })
})

describe('a layer of the phone', () => {
  /** The session's own layer, holding the keys (its column, as the phone draws it). */
  const sessionLayer = (el: unknown) => ({ ...thing('the session layer'), contains: (other: unknown) => other === el })

  it('opened over the keys: not seen in that task, with no read; seen again in the task that closes it', () => {
    const { el, keys } = voiceKeys()
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    doc.at = [el]
    const a = watch(el)
    pass(300)
    const reads = keys.reads + doc.hitTests
    Object.assign(phoneLayers, { ids: ['session:herbs', 'drawer'], top: thing('the drawer') })
    doc.at = [thing('the drawer'), el]
    phoneLayers.changed()
    expect(a.said, 'in the task that draws the drawer').toEqual([true, false])
    expect(keys.reads + doc.hitTests, 'nothing read').toBe(reads)
    pass(2_000)
    expect(a.said).toEqual([true, false])
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    doc.at = [el]
    phoneLayers.changed()
    expect(a.said, 'in the task that closes it').toEqual([true, false, true])
    pass(2_000)
    expect(a.said).toEqual([true, false, true])
  })

  it('a layer with no element of its own (the notification center) and the keys\' own layer closing count too', () => {
    const { el } = voiceKeys()
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    doc.at = [el]
    const a = watch(el)
    pass(300)
    Object.assign(phoneLayers, { ids: ['session:herbs', 'notifications'], top: null })
    phoneLayers.changed()
    expect(a.said).toEqual([true, false])
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    phoneLayers.changed()
    expect(a.said).toEqual([true, false, true])
    // Back to the list: the session's layer is gone, and the keys with it.
    Object.assign(phoneLayers, { ids: [], top: null })
    doc.at = []
    phoneLayers.changed()
    expect(a.said).toEqual([true, false, true, false])
    // Another layer over the list is not the keys' own coming back.
    Object.assign(phoneLayers, { ids: ['drawer'], top: thing('the drawer') })
    phoneLayers.changed()
    pass(2_000)
    expect(a.said).toEqual([true, false, true, false])
  })

  it('the layers changed with the keys in the top one (the window became a phone\'s): nothing is said', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    pass(300)
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    phoneLayers.changed()
    pass(2_000)
    expect(a.said).toEqual([true])
    // The looks since then know those layers: the drawer over them is told from them.
    Object.assign(phoneLayers, { ids: ['session:herbs', 'drawer'], top: thing('the drawer') })
    doc.at = [thing('the drawer'), el]
    phoneLayers.changed()
    expect(a.said).toEqual([true, false])
  })

  it('said seen for the layers, the looks still decide: a dialog left over the keys is found by them', () => {
    const { el } = voiceKeys()
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    doc.at = [el]
    const a = watch(el)
    pass(300)
    Object.assign(phoneLayers, { ids: ['session:herbs', 'drawer'], top: thing('the drawer') })
    phoneLayers.changed()
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    doc.at = [thing('a dialog mask'), el]
    phoneLayers.changed()
    expect(a.said).toEqual([true, false, true])
    pass(16 + STEADY_MS + 30)
    expect(a.said).toEqual([true, false, true, false])
  })

  it('a dialog or a viewer opened on the phone: its mask is the whole screen, said in that task and taken back in the task that closes it', () => {
    layout.phone = true
    const { el, keys } = voiceKeys()
    Object.assign(phoneLayers, { ids: ['session:herbs'], top: sessionLayer(el) })
    doc.at = [el]
    const a = watch(el)
    pass(300)
    const reads = keys.reads + doc.hitTests
    modals.count = 1
    doc.at = [thing('a dialog mask'), el]
    modals.changed()
    expect(a.said).toEqual([true, false])
    expect(keys.reads + doc.hitTests, 'nothing read').toBe(reads)
    // A second one over it, and that one closed: the first still covers them.
    modals.count = 2
    modals.changed()
    modals.count = 1
    modals.changed()
    pass(2_000)
    expect(a.said).toEqual([true, false])
    modals.count = 0
    doc.at = [el]
    modals.changed()
    expect(a.said).toEqual([true, false, true])
  })

  it('a desktop has no layers, and a dialog there is found by the looks: nothing is said in the task that opens it', () => {
    const { el } = voiceKeys()
    doc.at = [el]
    const a = watch(el)
    pass(300)
    phoneLayers.changed()
    win.dispatchEvent(new Event('resize'))
    pass(2_000)
    expect(a.said).toEqual([true])
    // A dialog on a desktop may be a small one beside the keys: two looks that agree, as for any cover.
    modals.count = 1
    doc.at = [thing('a dialog mask'), el]
    modals.changed()
    expect(a.said).toEqual([true])
    pass(16 + STEADY_MS + 30)
    expect(a.said).toEqual([true, false])
    modals.count = 0
    doc.at = [el]
    modals.changed()
    expect(a.said, 'not in that task either').toEqual([true, false])
    pass(16)
    expect(a.said).toEqual([true, false, true])
  })
})
