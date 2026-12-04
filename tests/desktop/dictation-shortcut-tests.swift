import Foundation
#if canImport(Carbon)
import Carbon.HIToolbox
#endif

// The dictation key the person sets in Settings > Voice (desktop/DictationShortcut.swift):
// what the page sends becomes a key macOS can register, a key that would break other apps
// is refused with the reason, and what was saved comes back the same after a restart.
// 2026-12-04, the user: "this should have in voice recognition for me to set the shortcut".
@main
struct DictationShortcutTests {
    static func parsed(_ chord: String, _ code: String) -> DictationShortcut? {
        if case .success(let shortcut) = DictationShortcut.parse(chord: chord, code: code) { return shortcut }
        return nil
    }

    static func refused(_ chord: String, _ code: String) -> DictationShortcut.Refusal? {
        if case .failure(let refusal) = DictationShortcut.parse(chord: chord, code: code) { return refusal }
        return nil
    }

    /// A change is tried before it is saved, and a key macOS refuses leaves the old one working.
    static func changes(standard: DictationShortcut, custom: DictationShortcut) {
        // What Carbon and the defaults would have seen, in order.
        var steps: [String] = []
        func change(to wanted: DictationShortcut, from before: DictationShortcut, held: Bool = true,
                    system: [DictationShortcut] = [], taken: [DictationShortcut] = []) -> DictationShortcut.Change {
            steps = []
            return DictationShortcut.change(
                from: before, to: wanted, held: held,
                systemUses: { system.contains($0) },
                release: { steps.append("release") },
                register: { key in steps.append("register \(key.chord)"); return !taken.contains(key) },
                save: { steps.append("save \($0.chord)") })
        }

        // macOS took it: the old key is let go first, and the new one is saved only after.
        precondition(change(to: custom, from: standard) == .changed)
        precondition(steps == ["release", "register Cmd+Alt+J", "save Cmd+Alt+J"])
        precondition(DictationShortcut.Change.changed.notice(for: custom) == nil)

        // macOS did not take it: nothing is saved and the old key is registered again.
        precondition(change(to: custom, from: standard, taken: [custom]) == .notAccepted(oldKeyBack: true))
        precondition(steps == ["release", "register Cmd+Alt+J", "register Cmd+Ctrl+Alt+D"])
        precondition(DictationShortcut.Change.notAccepted(oldKeyBack: true).notice(for: custom) == custom.notAcceptedNotice)
        // Even the old one did not come back: still nothing saved, and it says so.
        precondition(change(to: custom, from: standard, taken: [custom, standard]) == .notAccepted(oldKeyBack: false))
        precondition(!steps.contains { $0.hasPrefix("save") })

        // A key macOS itself uses is refused before anything is touched.
        precondition(change(to: custom, from: standard, system: [custom]) == .systemKey)
        precondition(steps.isEmpty, "the old key was never let go")
        precondition(DictationShortcut.Change.systemKey.notice(for: custom) == custom.systemNotice)

        // The key already held: nothing to do. The same key not held (macOS refused it at
        // launch) is tried again.
        precondition(change(to: standard, from: standard) == .same)
        precondition(steps.isEmpty)
        precondition(change(to: standard, from: standard, held: false) == .changed)
        precondition(steps == ["release", "register Cmd+Ctrl+Alt+D", "save Cmd+Ctrl+Alt+D"])

        // Reset is a change to the standard key.
        precondition(change(to: standard, from: custom) == .changed)
        precondition(steps.last == "save Cmd+Ctrl+Alt+D")
    }

    /// The settings page's requests (DictationBridge hands them here) and what each answers.
    static func requests(standard: DictationShortcut, custom: DictationShortcut) {
        var key = standard
        var registered = true
        var asked: [DictationShortcut] = []
        var refuse: String?
        func ask(_ body: [String: Any]) -> [String: Any]? {
            DictationShortcut.answer(to: body, now: { key }, registered: { registered }, set: { wanted in
                asked.append(wanted)
                if refuse == nil { key = wanted }
                return refuse
            })
        }
        func same(_ answer: [String: Any]?, chord: String, isDefault: Bool, registered: Bool = true, error: String? = nil) -> Bool {
            guard let answer else { return false }
            return answer["chord"] as? String == chord && answer["defaultChord"] as? String == "Cmd+Ctrl+Alt+D"
                && answer["isDefault"] as? Bool == isDefault && answer["registered"] as? Bool == registered
                && answer["error"] as? String == error && answer.count == (error == nil ? 4 : 5)
        }

        // get changes nothing.
        precondition(same(ask(["op": "get"]), chord: "Cmd+Ctrl+Alt+D", isDefault: true))
        precondition(asked.isEmpty)

        // set: the press the page read becomes the key, and the answer carries the key that works now.
        precondition(same(ask(["op": "set", "chord": "Cmd+Alt+J", "code": "KeyJ"]), chord: "Cmd+Alt+J", isDefault: false))
        precondition(asked == [custom] && key == custom)

        // A press the rules refuse never reaches the key, and says why with the key's name.
        let refusedPress = ask(["op": "set", "chord": "Alt+D", "code": "KeyD"])
        precondition(same(refusedPress, chord: "Cmd+Alt+J", isDefault: false,
                          error: DictationShortcut.Refusal.tooFewModifiers.message(for: "⌥D")))
        precondition(asked == [custom], "a refused press changes nothing")
        precondition(same(ask(["op": "set"]), chord: "Cmd+Alt+J", isDefault: false,
                          error: DictationShortcut.Refusal.notAKey.message(for: "")))

        // A change macOS refuses: the answer carries the reason and the key that still works.
        refuse = "macOS did not accept it"
        precondition(same(ask(["op": "set", "chord": "Ctrl+Alt+V", "code": "KeyV"]), chord: "Cmd+Alt+J", isDefault: false,
                          error: "macOS did not accept it"))
        refuse = nil

        // A key macOS did not register at launch says so.
        registered = false
        precondition(same(ask(["op": "get"]), chord: "Cmd+Alt+J", isDefault: false, registered: false))
        registered = true

        // reset asks for the standard key.
        precondition(same(ask(["op": "reset"]), chord: "Cmd+Ctrl+Alt+D", isDefault: true))
        precondition(asked.last == standard && key == standard)

        // A request this version does not know gets no answer and changes nothing.
        let before = asked.count
        precondition(ask(["op": "delete"]) == nil && ask([:]) == nil)
        precondition(asked.count == before)
    }

    static func main() {
        // The key the app always had is the default, and the page's own press of it parses to it.
        let standard = DictationShortcut.standard
        precondition(parsed("Cmd+Ctrl+Alt+D", "KeyD") == standard)
        precondition(standard.refusal == nil)
        precondition(standard.key == "D" && standard.menuKey == "d")
        precondition(standard.modifiers == [.command, .control, .option])

        // Modifiers in any order come out in the page's order (web/src/keyboard/chords.ts).
        precondition(parsed("Alt+Cmd+Shift+J", "KeyJ")?.chord == "Cmd+Alt+Shift+J")

        // The physical key decides what is registered; the chord keeps the name the layout types.
        // An AZERTY keyboard: the key that types Z sits where QWERTY's W does.
        let azerty = parsed("Cmd+Ctrl+Z", "KeyW")
        precondition(azerty?.keyCode == 0x0D && azerty?.key == "Z")

        // Two of Command, Control and Option with any key; Shift may join and counts for nothing.
        precondition(parsed("Ctrl+Alt+V", "KeyV") != nil)
        precondition(parsed("Cmd+Alt+/", "Slash")?.keyCode == 0x2C)
        precondition(parsed("Cmd+Ctrl+Shift+5", "Digit5")?.keyCode == 0x17)
        precondition(parsed("Cmd+Ctrl+Alt+Shift+Left", "ArrowLeft")?.menuKey == "\u{F702}")
        // One of them is a command or typing in the app in front: copy, redo, Control-C, Option-D.
        for (chord, code) in [("D", "KeyD"), ("Shift+D", "KeyD"), ("Cmd+C", "KeyC"), ("Cmd+Shift+Z", "KeyZ"),
                              ("Cmd+Shift+W", "KeyW"), ("Cmd+Shift+4", "Digit4"), ("Ctrl+C", "KeyC"), ("Ctrl+Shift+T", "KeyT"),
                              ("Alt+D", "KeyD"), ("Alt+Shift+K", "KeyK"), ("Alt+Left", "ArrowLeft"), ("Space", "Space"),
                              ("Shift+Space", "Space")] {
            precondition(refused(chord, code) == .tooFewModifiers, "\(chord) would take a key other apps use")
        }
        // Control or Option with Space, the keys dictation tools take; Command-Space is Spotlight's.
        precondition(parsed("Alt+Space", "Space")?.menuKey == " ")
        precondition(parsed("Ctrl+Space", "Space") != nil)
        precondition(parsed("Ctrl+Shift+Space", "Space") != nil)
        precondition(refused("Cmd+Space", "Space") == .tooFewModifiers)
        precondition(refused("Cmd+Shift+Space", "Space") == .tooFewModifiers)

        // A function key may stand alone or carry any modifier.
        precondition(parsed("F5", "F5")?.keyCode == 0x60)
        precondition(parsed("Shift+F12", "F12") != nil)
        precondition(parsed("Cmd+F1", "F1") != nil)
        precondition(parsed("F19", "F19")?.menuKey == String(Character(UnicodeScalar(0xF704 + 18)!)))
        // "F" is a letter, not a function key.
        precondition(refused("F", "KeyF") == .tooFewModifiers)
        // A function key is one by name and by place: an F name on a letter key, or the
        // reverse, is no shortcut (it would register a bare letter).
        precondition(refused("F5", "KeyC") == .notAKey)
        precondition(refused("F5", "F6") == .notAKey)
        precondition(refused("C", "F5") == .notAKey)
        precondition(refused("F21", "F21") == .notAKey)

        // Keys no shortcut ends in, a modifier the page does not write, a chord with no key.
        for (chord, code) in [("Cmd+Ctrl+Enter", "Enter"), ("Cmd+Ctrl+Tab", "Tab"), ("Cmd+Ctrl+Esc", "Escape"),
                              ("Cmd+Ctrl+Backspace", "Backspace"), ("Cmd+Ctrl+D", ""), ("Cmd+Ctrl+D", "MetaLeft"),
                              ("Hyper+Ctrl+D", "KeyD"), ("Cmd+Cmd+D", "KeyD"), ("", "KeyD"), ("Cmd+Ctrl+", "KeyD")] {
            precondition(refused(chord, code) == .notAKey, "\(chord) / \(code) is not a shortcut")
        }

        // The quick bar's own key stays the quick bar's.
        precondition(refused("Cmd+Ctrl+Alt+Space", "Space") == .quickBarKey)
        precondition(DictationShortcut.quickBar.refusal == .quickBarKey)

        // Every refusal says why in words the settings row shows.
        for refusal in [DictationShortcut.Refusal.notAKey, .tooFewModifiers, .quickBarKey] {
            precondition(refusal.message(for: "⌥D").count > 20)
        }
        // The line names the key that was pressed, as the page writes one, and stays one line long.
        precondition(DictationShortcut.label(ofChord: "Alt+D") == "⌥D")
        precondition(DictationShortcut.label(ofChord: "Shift+Alt+Ctrl+Cmd+Left") == "⌘⌃⌥⇧←")
        precondition(standard.label == "⌘⌃⌥D")
        precondition(parsed("Ctrl+Alt+Space", "Space")?.label == "⌃⌥Space")
        precondition(DictationShortcut.Refusal.tooFewModifiers.message(for: "⌥D").hasPrefix("⌥D types or runs a command in other apps."))
        precondition(DictationShortcut.Refusal.quickBarKey.message(for: "⌘⌃⌥Space").hasPrefix("⌘⌃⌥Space opens"))
        precondition(standard.systemNotice.hasPrefix("⌘⌃⌥D is a macOS shortcut"))
        precondition(standard.notAcceptedNotice.contains("⌘⌃⌥D"))
        for line in [DictationShortcut.Refusal.tooFewModifiers.message(for: "⌘⌃⌥⇧F19"), standard.systemNotice, standard.notAcceptedNotice] {
            precondition(line.count <= 100, "too long for one line under the row: \(line)")
        }

        // Saved and read back the same; a value this version would refuse is not read at all.
        let custom = parsed("Cmd+Alt+J", "KeyJ")!
        precondition(DictationShortcut(stored: custom.stored) == custom)
        precondition(DictationShortcut(stored: standard.stored) == standard)
        precondition(DictationShortcut(stored: nil) == nil)
        precondition(DictationShortcut(stored: "Cmd+Alt+J") == nil)
        precondition(DictationShortcut(stored: ["chord": "Cmd+C", "keyCode": 8]) == nil, "a saved key that is refused now is dropped")
        precondition(DictationShortcut(stored: ["chord": "Cmd+Alt+J", "keyCode": 9999]) == nil)
        // A value written by hand never crashes the launch: negative, huge, the wrong type.
        precondition(DictationShortcut(stored: ["chord": "Cmd+Alt+J", "keyCode": -1]) == nil)
        precondition(DictationShortcut(stored: ["chord": "Cmd+Alt+J", "keyCode": Int.max]) == nil)
        precondition(DictationShortcut(stored: ["chord": "Cmd+Alt+J", "keyCode": "38"]) == nil)
        precondition(DictationShortcut(stored: ["chord": "F5", "keyCode": 8]) == nil, "an F name on the C key")
        // Through the defaults' own property list form.
        let data = try! PropertyListSerialization.data(fromPropertyList: custom.stored, format: .binary, options: 0)
        let back = try! PropertyListSerialization.propertyList(from: data, options: [], format: nil)
        precondition(DictationShortcut(stored: back) == custom)

        // The app's defaults keep it across a restart; the standard key is kept as nothing saved,
        // and Reset leaves nothing behind.
        let suite = "walnut-dictation-shortcut-tests-\(ProcessInfo.processInfo.processIdentifier)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        precondition(DictationShortcut.saved(in: defaults) == standard, "nothing saved is the standard key")
        custom.save(in: defaults)
        precondition(DictationShortcut.saved(in: defaults) == custom)
        precondition(defaults.object(forKey: DictationShortcut.defaultsKey) != nil)
        standard.save(in: defaults)
        precondition(DictationShortcut.saved(in: defaults) == standard)
        precondition(defaults.object(forKey: DictationShortcut.defaultsKey) == nil, "Reset leaves nothing saved")
        defaults.set(["chord": "Cmd+C", "keyCode": 8], forKey: DictationShortcut.defaultsKey)
        precondition(DictationShortcut.saved(in: defaults) == standard, "a saved key this version refuses reads as the standard key")

        changes(standard: standard, custom: custom)
        requests(standard: standard, custom: custom)

        // Every physical key maps to one virtual key, and no two share one.
        precondition(Set(DictationShortcut.virtualKeys.values).count == DictationShortcut.virtualKeys.count)

        #if canImport(Carbon)
        // The numbers are Carbon's own.
        precondition(DictationShortcut.Modifier.command.carbonMask == UInt32(cmdKey))
        precondition(DictationShortcut.Modifier.shift.carbonMask == UInt32(shiftKey))
        precondition(DictationShortcut.Modifier.option.carbonMask == UInt32(optionKey))
        precondition(DictationShortcut.Modifier.control.carbonMask == UInt32(controlKey))
        precondition(standard.carbonModifiers == UInt32(controlKey | optionKey | cmdKey))
        precondition(standard.keyCode == UInt32(kVK_ANSI_D))
        precondition(DictationShortcut.quickBar.keyCode == UInt32(kVK_Space))
        let known: [String: Int] = [
            "KeyA": kVK_ANSI_A, "KeyB": kVK_ANSI_B, "KeyC": kVK_ANSI_C, "KeyD": kVK_ANSI_D, "KeyE": kVK_ANSI_E,
            "KeyF": kVK_ANSI_F, "KeyG": kVK_ANSI_G, "KeyH": kVK_ANSI_H, "KeyI": kVK_ANSI_I, "KeyJ": kVK_ANSI_J,
            "KeyK": kVK_ANSI_K, "KeyL": kVK_ANSI_L, "KeyM": kVK_ANSI_M, "KeyN": kVK_ANSI_N, "KeyO": kVK_ANSI_O,
            "KeyP": kVK_ANSI_P, "KeyQ": kVK_ANSI_Q, "KeyR": kVK_ANSI_R, "KeyS": kVK_ANSI_S, "KeyT": kVK_ANSI_T,
            "KeyU": kVK_ANSI_U, "KeyV": kVK_ANSI_V, "KeyW": kVK_ANSI_W, "KeyX": kVK_ANSI_X, "KeyY": kVK_ANSI_Y,
            "KeyZ": kVK_ANSI_Z,
            "Digit0": kVK_ANSI_0, "Digit1": kVK_ANSI_1, "Digit2": kVK_ANSI_2, "Digit3": kVK_ANSI_3, "Digit4": kVK_ANSI_4,
            "Digit5": kVK_ANSI_5, "Digit6": kVK_ANSI_6, "Digit7": kVK_ANSI_7, "Digit8": kVK_ANSI_8, "Digit9": kVK_ANSI_9,
            "Equal": kVK_ANSI_Equal, "Minus": kVK_ANSI_Minus, "BracketRight": kVK_ANSI_RightBracket,
            "BracketLeft": kVK_ANSI_LeftBracket, "Quote": kVK_ANSI_Quote, "Semicolon": kVK_ANSI_Semicolon,
            "Backslash": kVK_ANSI_Backslash, "Comma": kVK_ANSI_Comma, "Slash": kVK_ANSI_Slash, "Period": kVK_ANSI_Period,
            "Backquote": kVK_ANSI_Grave, "Space": kVK_Space,
            "ArrowLeft": kVK_LeftArrow, "ArrowRight": kVK_RightArrow, "ArrowDown": kVK_DownArrow, "ArrowUp": kVK_UpArrow,
            "F1": kVK_F1, "F2": kVK_F2, "F3": kVK_F3, "F4": kVK_F4, "F5": kVK_F5, "F6": kVK_F6, "F7": kVK_F7,
            "F8": kVK_F8, "F9": kVK_F9, "F10": kVK_F10, "F11": kVK_F11, "F12": kVK_F12, "F13": kVK_F13, "F14": kVK_F14,
            "F15": kVK_F15, "F16": kVK_F16, "F17": kVK_F17, "F18": kVK_F18, "F19": kVK_F19, "F20": kVK_F20,
        ]
        precondition(known.count == DictationShortcut.virtualKeys.count, "a key in the table is not checked against Carbon")
        for (code, key) in known {
            precondition(DictationShortcut.virtualKeys[code] == UInt32(key), "\(code) is not Carbon's key")
        }
        #endif

        print("dictation shortcut tests passed")
    }
}
