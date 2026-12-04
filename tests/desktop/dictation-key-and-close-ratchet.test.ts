/**
 * The Mac app's dictation, two things the user asked for on 2026-12-04 ("should have some
 * button for me to close", "this should have in voice recognition for me to set the shortcut"):
 *
 *  1. The dictation key is the one the person set, everywhere the app uses it. It was fixed at
 *     Control-Option-Command-D in two places (the Carbon registration and the menu item); a new
 *     place that writes a key of its own would bring the fixed key back for that place.
 *  2. The recording pill can be closed by a click, and a close never types or copies: it goes
 *     through DictationGuard like every other way a take ends.
 *
 * The rules themselves run natively: tests/desktop/dictation-shortcut-tests.swift (which keys,
 * the order of a change, what is kept across a restart, the page's requests and their answers),
 * link-policy-tests.swift (which page may ask), dictation-guard-tests.swift (a close never
 * types) and dictation-pill-tests.swift (the button's place and its click). This file reads the
 * source for what only the wiring can break, so a new member of either class (a second key
 * registration anywhere in the app, a HUD made without its close, a way to end a take that
 * decides delivery on its own, a page request the app does not answer) fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Comments say what the code does; only code counts. */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const desktopFiles = fs.readdirSync(path.join(ROOT, 'desktop')).filter((f) => f.endsWith('.swift')).map((f) => `desktop/${f}`)
const dictationFiles = desktopFiles.filter((f) => /\/(GlobalDictation|Dictation\w+)\.swift$/.test(f))
/** The body of a method of a type (declared at four spaces), to its closing brace. */
function method(src: string, signature: string): string {
  const at = src.indexOf(signature)
  expect(at, signature).toBeGreaterThanOrEqual(0)
  const end = src.indexOf('\n    }\n', at)
  expect(end, `the end of ${signature}`).toBeGreaterThan(at)
  return src.slice(at, end)
}

describe('the dictation key is the one the person set', () => {
  it('finds the dictation sources', () => {
    expect(dictationFiles).toEqual(expect.arrayContaining([
      'desktop/GlobalDictation.swift', 'desktop/DictationHUD.swift', 'desktop/DictationPillView.swift', 'desktop/DictationGuard.swift',
      'desktop/DictationShortcut.swift', 'desktop/DictationBridge.swift',
    ]))
  })

  it('the app registers two hot keys, the quick bar\'s and the stored dictation shortcut', () => {
    // Every file of the app: a key registered in main.swift would be a second dictation key too.
    const calls = desktopFiles.flatMap((f) => [...code(f).matchAll(/RegisterEventHotKey\(([^)]*)\)/g)].map((m) => ({ f, args: m[1]! })))
    expect(calls.map((c) => c.f).sort()).toEqual(['desktop/GlobalDictation.swift', 'desktop/QuickBarPanel.swift'])
    const dictation = calls.find((c) => c.f === 'desktop/GlobalDictation.swift')!
    expect(dictation.args, 'the key and the modifiers of one DictationShortcut').toMatch(/^(\w+)\.keyCode,\s*\1\.carbonModifiers,/)
    // At launch that shortcut is the stored one, and the stored one is read from the defaults.
    const src = code('desktop/GlobalDictation.swift')
    expect(method(src, 'func registerHotKey()')).toMatch(/let shortcut = Self\.shortcut\s+let status = register\(shortcut\)/)
    expect(method(src, 'static var shortcut: DictationShortcut')).toMatch(
      /get \{ DictationShortcut\.saved\(in: \.standard\) \}\s+set \{ newValue\.save\(in: \.standard\) \}/)
    // Nothing else in the app reads or writes the stored key.
    for (const f of desktopFiles.filter((f) => f !== 'desktop/DictationShortcut.swift' && f !== 'desktop/GlobalDictation.swift')) {
      expect(code(f), `${f} keeps a dictation key of its own`).not.toMatch(/DictationShortcut\.defaultsKey|"dictationShortcut"|\.save\(in:|\.saved\(in:/)
    }
  })

  it.each(dictationFiles.filter((f) => f !== 'desktop/DictationShortcut.swift'))('%s names no key or modifier of its own', (file) => {
    // The key table and the masks live in DictationShortcut.swift alone.
    expect(code(file)).not.toMatch(/\bkVK_\w+|\b(controlKey|optionKey|cmdKey|shiftKey)\b/)
  })

  it('the menu item shows the stored shortcut, not a fixed one', () => {
    const main = code('desktop/main.swift')
    const item = /NSMenuItem\(title: "Start Dictation", action: #selector\(toggleDictation\), keyEquivalent: "([^"]*)"\)/.exec(main)
    expect(item, 'the Start Dictation menu item').toBeTruthy()
    expect(item![1], 'its key comes from showDictationKeyInMenu()').toBe('')
    const show = method(main, 'func showDictationKeyInMenu()')
    expect(show).toMatch(/GlobalDictation\.shortcut[\s\S]*dictateMenuItem\?\.keyEquivalent = shortcut\.menuKey/)
    expect(show, 'with its modifiers').toMatch(/dictateMenuItem\?\.keyEquivalentModifierMask = /)
    // Shown when the menu is built and again after every change from Settings.
    expect(main.match(/showDictationKeyInMenu\(\)/g)!.length).toBeGreaterThanOrEqual(3)
  })

  it('a change goes through the one tested order, with Carbon and the defaults as its hands', () => {
    // The order itself (a system key is refused with nothing touched; try, then save; a refusal
    // puts the old key back) is DictationShortcut.change, run by dictation-shortcut-tests.swift.
    const src = code('desktop/GlobalDictation.swift')
    const body = method(src, 'func setShortcut(')
    expect(body).toMatch(/DictationShortcut\.change\(\s*from: before, to: wanted, held: hotKeyRef != nil,/)
    expect(body).toMatch(/systemUses: Self\.systemUses,/)
    expect(body).toMatch(/release: \{ if let ref = self\.hotKeyRef \{ UnregisterEventHotKey\(ref\); self\.hotKeyRef = nil \} \},/)
    expect(body).toMatch(/let status = self\.register\(key\)[\s\S]*?return status == noErr/)
    expect(body).toMatch(/save: \{ Self\.shortcut = \$0 \}\)/)
    expect(body, 'what the row says comes from how the change ended').toMatch(/return change\.notice\(for: wanted\)/)
    // A running app saves a key in that closure alone: no way round the order.
    expect(body.match(/Self\.shortcut = /g)!.length, 'the copy that takes no keys, and the save closure').toBe(2)
    expect(src.match(/Self\.shortcut = /g)!.length).toBe(2)
    expect(src).toMatch(/static func systemUses\([\s\S]*?CopySymbolicHotKeys\(/)
  })

  it('the settings row refuses every key Walnut itself answers to, by the table the commands use', () => {
    const row = read('web/src/components/settings/sections/DictationShortcutGroup.tsx')
    const holder = row.indexOf("chordHolder(chord, 'mac-app', overridesNow('mac-app'))")
    expect(holder, 'the row asks chordHolder').toBeGreaterThan(0)
    expect(holder, 'before it asks the app').toBeLessThan(row.indexOf("ask({ op: 'set'"))
    const overrides = read('web/src/keyboard/shortcut-overrides.ts')
    // One table: the command rows go through the same function.
    expect(overrides).toMatch(/export function chordConflict\([\s\S]*?return chordHolder\(chord, env, overrides, id\)/)
    expect(overrides).toMatch(/dictationKeyNow\(\)\?\.chord === chord/)
    // The dictation key is asked for, never a fixed entry of the menus' list.
    const reserved = read('web/src/keyboard/commands.ts')
    expect(reserved.slice(reserved.indexOf('export const RESERVED'))).not.toContain('Ctrl+Alt+D')
  })

  it('every window of the app answers the settings page, and only its own page may ask', () => {
    const main = code('desktop/main.swift')
    const added = main.match(/addScriptMessageHandler\(dictationBridge, contentWorld: \.page, name: DictationBridge\.handlerName\)/g) ?? []
    // The main window and a window opened for a link: one per `walnutUpdate` registration.
    const windows = main.match(/addScriptMessageHandler\(self, contentWorld: \.page, name: "walnutUpdate"\)/g) ?? []
    expect(windows.length).toBeGreaterThan(0)
    expect(added.length).toBe(windows.length)
    // Which page is the app's own is LinkPolicy.isOwnPage (link-policy-tests.swift), asked with
    // the frame and the origin of the message itself.
    expect(main).toMatch(/isOwnPage: \{[\s\S]*?let origin = message\.frameInfo\.securityOrigin\s+return self\.linkPolicy\.isOwnPage\(isMainFrame: message\.frameInfo\.isMainFrame, host: origin\.host, port: origin\.port\)/)
    const bridge = code('desktop/DictationBridge.swift')
    const handle = method(bridge, 'func userContentController(')
    expect(handle).toMatch(/guard message\.name == Self\.handlerName, isOwnPage\(message\), let dictation = dictation\(\) else \{\s*replyHandler\(nil, /)
    // Past that guard the requests are DictationShortcut.answer (dictation-shortcut-tests.swift),
    // with the live key, whether macOS registered it, and the one way to change it.
    expect(handle).toMatch(/DictationShortcut\.answer\(\s*to: message\.body as\? \[String: Any\] \?\? \[:\],\s*now: \{ GlobalDictation\.shortcut \},\s*registered: \{ !dictation\.hotKeyRefused \},/)
    expect(handle, 'a change shows in the menu').toMatch(/let error = dictation\.setShortcut\(wanted\)\s+changed\(\)\s+return error/)
    expect(handle.indexOf('isOwnPage(message)'), 'nothing is answered before the guard').toBeLessThan(handle.indexOf('DictationShortcut.answer('))
  })

  it('the page asks only for what the app answers, by the same handler name', () => {
    const bridge = code('desktop/DictationBridge.swift')
    const page = read('web/src/utils/dictation-shortcut.ts')
    const handler = /static let handlerName = "(\w+)"/.exec(bridge)![1]!
    expect(page, 'the page reads the handler the app registers').toContain(`macAppHandlers()?.${handler} as Handler`)
    const answers = method(code('desktop/DictationShortcut.swift'), 'static func answer(to body:')
    const answered = [...answers.matchAll(/case "(\w+)":/g)].map((m) => m[1]!).sort()
    const asked = [...new Set([...page.slice(page.indexOf('export type DictationKeyRequest')).matchAll(/\{ op: '(\w+)'/g)].map((m) => m[1]!))].sort()
    expect(asked.length).toBeGreaterThan(0)
    expect(asked).toEqual(answered)
    // Every field the page reads is one the app sends.
    for (const field of ['chord', 'defaultChord', 'isDefault', 'registered']) expect(answers).toContain(`"${field}":`)
    expect(answers).toContain('answer["error"]')
  })

  it('Settings > Voice holds the row, and the native test of the rules runs', () => {
    expect(read('web/src/components/settings/sections/SttSection.tsx')).toContain('<DictationShortcutGroup />')
    expect(read('scripts/test-desktop.sh')).toContain('tests/desktop/dictation-shortcut-tests.swift')
  })
})

describe('the recording pill can be closed, and a close never types', () => {
  const hud = code('desktop/DictationHUD.swift')
  const dictation = code('desktop/GlobalDictation.swift')

  it('every HUD the app makes has its close wired', () => {
    // Anywhere in the app: a second HUD made in main.swift would have no close either.
    const made = desktopFiles.flatMap((f) => [...code(f).matchAll(/DictationHUD\(/g)].map(() => f))
    expect(made, 'one place makes the HUD').toEqual(['desktop/GlobalDictation.swift'])
    expect(method(dictation, 'private func theHUD()')).toMatch(/let made = DictationHUD\(\)\s*made\.onClose = \{\s*\[weak self\] in self\?\.closeTake\(\)\s*\}/)
  })

  it('the close ends the take as a close, through the guard', () => {
    // A take that is open is always ended; only a pill left up with no take just goes.
    expect(method(dictation, 'private func closeTake()').replace(/\s+/g, ' ')).toContain(
      'guard isRecording else { hud?.hide(); return } stopAndTranscribe(reason: .userClose)')
    const guard = code('desktop/DictationGuard.swift')
    expect(method(guard, 'static func outcome(')).toMatch(/case \.userClose[^\n]*: return \.historyOnly/)
  })

  it('no way a take ends decides delivery beside the guard', () => {
    // What goes on to the app in front is the ticket's outcome: the guard's own answer, or
    // history only (the audio a sleep or a close parked). A ticket written `.deliver` by hand
    // would type after a close.
    const outcomes = [...dictation.matchAll(/Ticket\(outcome: ([^,]+),/g)].map((m) => m[1]!)
    expect(outcomes.length).toBeGreaterThanOrEqual(2)
    for (const o of outcomes) expect(['outcome', '.historyOnly']).toContain(o)
    const stop = method(dictation, 'private func stopAndTranscribe(reason: DictationStopReason)')
    expect(stop).toMatch(/let outcome = DictationGuard\.outcome\(for: reason, start: start, now: now\)/)
    expect(dictation.match(/DictationGuard\.outcome\(/g)!.length, 'asked once, where the take stops').toBe(1)
  })

  it('a take that ends quietly shows no notice: every notice of a stop goes through one place', () => {
    // A close (and a sleep) hides the pill and says nothing. A stop path that called showHUD
    // itself would pop a card after a close.
    const stop = method(dictation, 'private func stopAndTranscribe(reason: DictationStopReason)')
    expect(stop, 'the stop says things only through sayAfterStop').not.toMatch(/showHUD\(/)
    expect(stop.match(/sayAfterStop\(/g)!.length).toBeGreaterThanOrEqual(3)
    expect(method(dictation, 'private func sayAfterStop(').replace(/\s+/g, ' ')).toContain(
      'if DictationGuard.endsQuietly(reason) { hud?.hide() } else { showHUD(message, style: style, autoHide: autoHide) }')
    const guard = code('desktop/DictationGuard.swift')
    expect(method(guard, 'static func endsQuietly(')).toMatch(/\.userClose/)
  })

  it('the pill always carries the button, and its press reaches the HUD', () => {
    const pill = code('desktop/DictationPillView.swift')
    expect(pill).toMatch(/addSubview\(closeButton\)/)
    expect(pill + hud, 'the button is never hidden or see-through').not.toMatch(/closeButton\??\.(isHidden|alphaValue)/)
    expect(hud).toMatch(/made\.closeButton\.onPress = \{ \[weak self\] in self\?\.onClose\?\(\) \}/)
    expect(read('scripts/test-desktop.sh')).toContain('tests/desktop/dictation-pill-tests.swift')
  })

  it('while a take is open nothing takes the pill\'s place', () => {
    // A notice about an earlier take would replace the pill, then hide: the take would go on
    // recording with nothing on screen and no button to close it.
    const show = dictation.slice(dictation.indexOf('private func showHUD('))
    expect(show.slice(0, show.indexOf('theHUD().show('))).toMatch(/guard !isRecording else \{/)
    // Every notice goes through it: nothing else calls the HUD's show.
    expect(dictation.match(/\.show\(message/g)?.length).toBe(1)
  })

  it('the pill takes a click without taking the keyboard; a message card takes none', () => {
    // The pill takes the mouse only while the pointer is over its button: every other click
    // goes through to the app under it, as before the button existed.
    const wave = hud.slice(hud.indexOf('func showWaveform()'), hud.indexOf('func pushLevel('))
    expect(wave).toMatch(/followPointer\(\)/)
    expect(wave).not.toMatch(/ignoresMouseEvents/)
    const push = hud.slice(hud.indexOf('func pushLevel('), hud.indexOf('private func followPointer()'))
    expect(push, 'looked at on every meter tick').toMatch(/followPointer\(\)/)
    const follow = hud.slice(hud.indexOf('private func followPointer()'), hud.indexOf('func hide()'))
    expect(follow).toMatch(/pill\.closeButtonTakes\(p\.convertPoint\(fromScreen: NSEvent\.mouseLocation\)\)/)
    expect(follow).toMatch(/p\.ignoresMouseEvents = !over/)
    expect(hud.match(/ignoresMouseEvents = false/g), 'never switched on anywhere else').toBeNull()
    const message = hud.slice(hud.indexOf('func show(_ message: String'), hud.indexOf('static func face('))
    expect(message).toMatch(/ignoresMouseEvents = true/)
    // No title bar and never the active app's window: tests/desktop/quiet-window.test.ts counts on it.
    expect(hud).toMatch(/styleMask: \[\.borderless, \.nonactivatingPanel\]/)
    expect(hud).toMatch(/becomesKeyOnlyIfNeeded = true/)
    const pill = code('desktop/DictationPillView.swift')
    const button = pill.slice(pill.indexOf('final class DictationCloseButton'))
    expect(button).toMatch(/override func acceptsFirstMouse\(for event: NSEvent\?\) -> Bool \{ true \}/)
    // VoiceOver and automation press it by name, with no pointer.
    expect(button).toMatch(/setAccessibilityRole\(\.button\)/)
    expect(button).toMatch(/override func accessibilityPerformPress\(\) -> Bool/)
  })
})
