/**
 * The key that starts and stops dictation from any app, which the person can change
 * (Settings > Voice, in the Mac app). It was fixed at Control-Option-Command-D until
 * 2026-12-04, when the user asked to set it himself.
 *
 * A shortcut is the chord the settings page reads (web/src/keyboard/chords.ts, "Cmd+Ctrl+Alt+D":
 * modifiers in that order, then the key's name) and the Mac's virtual key for the physical key
 * that was pressed. The page sends both: the chord names what the key types on the person's
 * layout, the physical key (`KeyboardEvent.code`) is what Carbon's RegisterEventHotKey takes.
 *
 * A global key is taken from every app, so what it refuses is what other apps need:
 *   - A key that is no shortcut key (Return, Tab, Escape, Delete, a modifier alone).
 *   - A key with fewer than two of Command, Control and Option: Command-C, Command-Shift-Z,
 *     Control-C and Option-letter are commands or typing in other apps. Two exceptions,
 *     the keys dictation tools commonly take: Control or Option with Space, and a function key
 *     (alone or with any modifier). Shift may join any of them and counts for nothing.
 *   - The quick bar's own key.
 * macOS's own keys (Spotlight, screenshots, input sources) are refused by GlobalDictation, which
 * reads them from the system; Walnut's page commands by the settings row, which has their table.
 * Nobody can ask which keys other apps registered: Carbon reports a clash only between two
 * apps that both asked for the key exclusively, and nearly none does.
 *
 * Foundation only, so tests/desktop/dictation-shortcut-tests.swift runs it as a plain binary.
 */

import Foundation

struct DictationShortcut: Equatable {
    /// Carbon's modifier masks (cmdKey, shiftKey, optionKey, controlKey), kept as numbers so
    /// this file needs no Carbon; the native test compares them with the real constants.
    enum Modifier: String, CaseIterable {
        case command = "Cmd", control = "Ctrl", option = "Alt", shift = "Shift"

        var carbonMask: UInt32 {
            switch self {
            case .command: return 0x0100
            case .shift: return 0x0200
            case .option: return 0x0800
            case .control: return 0x1000
            }
        }
    }

    enum Refusal: Error, Equatable {
        case notAKey, tooFewModifiers, quickBarKey

        /// What the settings row says: the key that was pressed (`label`, "⌥D") and why not.
        func message(for label: String) -> String {
            switch self {
            case .notAKey:
                return "That key cannot be the shortcut. Try a letter, a number key or a function key."
            case .tooFewModifiers:
                return "\(label) types or runs a command in other apps. Hold two of ⌘ ⌃ ⌥ with it, or use a function key."
            case .quickBarKey:
                return "\(label) opens Walnut's quick bar."
            }
        }
    }

    /// The chord in the settings page's form, e.g. "Cmd+Ctrl+Alt+D".
    let chord: String
    /// The Mac's virtual key (kVK_*) of the physical key.
    let keyCode: UInt32

    /// Control-Option-Command-D, the key the app always had.
    static let standard = DictationShortcut(chord: "Cmd+Ctrl+Alt+D", keyCode: 0x02)
    /// Control-Option-Command-Space opens the quick bar (QuickBarPanel.swift).
    static let quickBar = DictationShortcut(chord: "Cmd+Ctrl+Alt+Space", keyCode: spaceKeyCode)
    /// Said when macOS does not register the key.
    var notAcceptedNotice: String { "macOS did not accept \(label), so dictation keeps the shortcut it had." }
    /// Said for a key macOS itself answers to (GlobalDictation reads them from the system).
    var systemNotice: String { "\(label) is a macOS shortcut (System Settings, Keyboard, Keyboard Shortcuts)." }
    static let defaultsKey = "dictationShortcut"

    var modifiers: [Modifier] {
        let parts = chord.split(separator: "+").dropLast().map(String.init)
        return Modifier.allCases.filter { parts.contains($0.rawValue) }
    }

    /// The key's name in the chord: "D", "5", "F5", "Space", "/".
    var key: String {
        // "Cmd+Shift+=" splits cleanly: the web never writes the + key as "+" (it is "=").
        chord.split(separator: "+").last.map(String.init) ?? ""
    }

    var carbonModifiers: UInt32 { modifiers.reduce(0) { $0 | $1.carbonMask } }

    /// The shortcut as a person reads it, the way the settings page writes one: "⌘⌃⌥D".
    var label: String { Self.label(ofChord: chord) }

    /// The label of a chord as the page sent it, for the line that says why it was refused.
    static func label(ofChord chord: String) -> String {
        let parts = chord.split(separator: "+").map(String.init)
        let glyphs: [String: String] = ["Cmd": "⌘", "Ctrl": "⌃", "Alt": "⌥", "Shift": "⇧",
                                        "Up": "↑", "Down": "↓", "Left": "←", "Right": "→"]
        guard let key = parts.last else { return chord }
        let mods = Modifier.allCases.map(\.rawValue).filter { parts.dropLast().contains($0) }
        return (mods + [key]).map { glyphs[$0] ?? $0 }.joined()
    }

    /// The key equivalent of the menu item that shows this shortcut: the character AppKit
    /// matches (lower case for a letter, the private-use code for a function or arrow key).
    var menuKey: String {
        if let n = Self.functionNumber(key), let scalar = UnicodeScalar(0xF704 + n - 1) { return String(Character(scalar)) }
        switch key {
        case "Space": return " "
        case "Up": return "\u{F700}"
        case "Down": return "\u{F701}"
        case "Left": return "\u{F702}"
        case "Right": return "\u{F703}"
        default: return key.lowercased()
        }
    }

    // MARK: - From the settings page

    /// `chord` and `code` of one key press, as the page read them.
    static func parse(chord: String, code: String) -> Result<DictationShortcut, Refusal> {
        let parts = chord.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
        guard let key = parts.last, !key.isEmpty, let keyCode = virtualKeys[code] else { return .failure(.notAKey) }
        let named = parts.dropLast()
        // Every part before the key is a modifier we know, each once.
        guard Set(named).count == named.count, named.allSatisfy({ Modifier(rawValue: $0) != nil }) else { return .failure(.notAKey) }
        let ordered = Modifier.allCases.filter { named.contains($0.rawValue) }
        // A function key is one by its name and by its place, both: never a letter key under an F name.
        guard (functionNumber(key) != nil) == functionKeyCodes.contains(keyCode),
              functionNumber(key).map({ virtualKeys["F\($0)"] == keyCode }) ?? true else { return .failure(.notAKey) }
        let shortcut = DictationShortcut(chord: (ordered.map(\.rawValue) + [key]).joined(separator: "+"), keyCode: keyCode)
        if let refusal = shortcut.refusal { return .failure(refusal) }
        return .success(shortcut)
    }

    /// Why this shortcut may not be used, or nil.
    var refusal: Refusal? {
        if keyCode == Self.quickBar.keyCode && carbonModifiers == Self.quickBar.carbonModifiers { return .quickBarKey }
        if Self.functionKeyCodes.contains(keyCode) { return nil }
        // Shift counts for nothing: Shift and a key is typing, Command-Shift-Z is still a command.
        let held = modifiers.filter { $0 != .shift }
        if held.count >= 2 { return nil }
        if held.count == 1, held[0] != .command, keyCode == Self.spaceKeyCode { return nil }
        return .tooFewModifiers
    }

    private static let spaceKeyCode: UInt32 = 0x31
    private static let functionKeyCodes = Set((1...20).compactMap { virtualKeys["F\($0)"] })

    private static func functionNumber(_ key: String) -> Int? {
        guard key.hasPrefix("F"), let n = Int(key.dropFirst()), (1...20).contains(n) else { return nil }
        return n
    }

    // MARK: - Kept in the app's defaults

    var stored: [String: Any] { ["chord": chord, "keyCode": Int(keyCode)] }

    /// What an earlier run saved; nil for nothing saved or a value this version refuses.
    init?(stored: Any?) {
        // UInt32(exactly:): a value someone wrote by hand (negative, huge) is dropped, never a crash.
        guard let dict = stored as? [String: Any], let chord = dict["chord"] as? String,
              let saved = dict["keyCode"] as? Int, let keyCode = UInt32(exactly: saved),
              Self.virtualKeys.values.contains(keyCode) else { return nil }
        self.init(chord: chord, keyCode: keyCode)
        guard !key.isEmpty, refusal == nil, (Self.functionNumber(key) != nil) == Self.functionKeyCodes.contains(keyCode) else { return nil }
    }

    init(chord: String, keyCode: UInt32) {
        self.chord = chord
        self.keyCode = keyCode
    }

    /// The key the person set, or the standard one: nothing saved, or a value this version refuses.
    static func saved(in defaults: UserDefaults) -> DictationShortcut {
        DictationShortcut(stored: defaults.object(forKey: defaultsKey)) ?? .standard
    }

    /// Keeps this as the person's key. The standard key is kept as nothing saved.
    func save(in defaults: UserDefaults) {
        if self == .standard {
            defaults.removeObject(forKey: Self.defaultsKey)
        } else {
            defaults.set(stored, forKey: Self.defaultsKey)
        }
    }

    // MARK: - Changing it

    /// How a change ended.
    enum Change: Equatable {
        /// The key asked for is the one already held.
        case same
        case changed
        /// macOS itself answers to it; nothing was touched.
        case systemKey
        /// macOS did not register it; `oldKeyBack` says whether the key held before works again.
        case notAccepted(oldKeyBack: Bool)

        /// What the settings row says, or nil when the key asked for is the one that works.
        func notice(for wanted: DictationShortcut) -> String? {
            switch self {
            case .same, .changed: return nil
            case .systemKey: return wanted.systemNotice
            case .notAccepted: return wanted.notAcceptedNotice
            }
        }
    }

    /// Changes the registered key from `before` to `wanted`, in the one order that never leaves
    /// the person without a key: a key macOS uses is refused with nothing touched; then the old
    /// key is let go and the new one tried; only a key macOS took is saved, and one it did not
    /// take puts the old key back. `held`: whether `before` is registered now. The closures are
    /// Carbon's and the defaults' (GlobalDictation.setShortcut).
    static func change(from before: DictationShortcut, to wanted: DictationShortcut, held: Bool,
                       systemUses: (DictationShortcut) -> Bool, release: () -> Void,
                       register: (DictationShortcut) -> Bool, save: (DictationShortcut) -> Void) -> Change {
        if wanted == before && held { return .same }
        if systemUses(wanted) { return .systemKey }
        release()
        guard register(wanted) else { return .notAccepted(oldKeyBack: register(before)) }
        save(wanted)
        return .changed
    }

    // MARK: - The settings page's requests

    /// Answers one request of Settings > Voice (DictationBridge.swift): `{op: "get"}`,
    /// `{op: "set", chord, code}` or `{op: "reset"}`; nil for a request this version does not know.
    /// `set` changes the key and says why it could not (GlobalDictation.setShortcut); the answer
    /// always carries the key that works now, read after the change.
    static func answer(to body: [String: Any], now: () -> DictationShortcut, registered: () -> Bool,
                       set: (DictationShortcut) -> String?) -> [String: Any]? {
        var error: String?
        switch body["op"] as? String ?? "" {
        case "get":
            break
        case "set":
            let chord = body["chord"] as? String ?? ""
            switch parse(chord: chord, code: body["code"] as? String ?? "") {
            case .success(let shortcut): error = set(shortcut)
            case .failure(let refusal): error = refusal.message(for: label(ofChord: chord))
            }
        case "reset":
            error = set(.standard)
        default:
            return nil
        }
        let current = now()
        var answer: [String: Any] = [
            "chord": current.chord,
            "defaultChord": standard.chord,
            "isDefault": current == standard,
            "registered": registered(),
        ]
        if let error { answer["error"] = error }
        return answer
    }

    // MARK: - Physical keys

    /// `KeyboardEvent.code` to the Mac's virtual key. Only keys a shortcut may end in.
    static let virtualKeys: [String: UInt32] = [
        "KeyA": 0x00, "KeyS": 0x01, "KeyD": 0x02, "KeyF": 0x03, "KeyH": 0x04, "KeyG": 0x05, "KeyZ": 0x06,
        "KeyX": 0x07, "KeyC": 0x08, "KeyV": 0x09, "KeyB": 0x0B, "KeyQ": 0x0C, "KeyW": 0x0D, "KeyE": 0x0E,
        "KeyR": 0x0F, "KeyY": 0x10, "KeyT": 0x11, "KeyO": 0x1F, "KeyU": 0x20, "KeyI": 0x22, "KeyP": 0x23,
        "KeyL": 0x25, "KeyJ": 0x26, "KeyK": 0x28, "KeyN": 0x2D, "KeyM": 0x2E,
        "Digit1": 0x12, "Digit2": 0x13, "Digit3": 0x14, "Digit4": 0x15, "Digit6": 0x16, "Digit5": 0x17,
        "Digit9": 0x19, "Digit7": 0x1A, "Digit8": 0x1C, "Digit0": 0x1D,
        "Equal": 0x18, "Minus": 0x1B, "BracketRight": 0x1E, "BracketLeft": 0x21, "Quote": 0x27,
        "Semicolon": 0x29, "Backslash": 0x2A, "Comma": 0x2B, "Slash": 0x2C, "Period": 0x2F, "Backquote": 0x32,
        "Space": 0x31,
        "ArrowLeft": 0x7B, "ArrowRight": 0x7C, "ArrowDown": 0x7D, "ArrowUp": 0x7E,
        "F1": 0x7A, "F2": 0x78, "F3": 0x63, "F4": 0x76, "F5": 0x60, "F6": 0x61, "F7": 0x62, "F8": 0x64,
        "F9": 0x65, "F10": 0x6D, "F11": 0x67, "F12": 0x6F, "F13": 0x69, "F14": 0x6B, "F15": 0x71,
        "F16": 0x6A, "F17": 0x40, "F18": 0x4F, "F19": 0x50, "F20": 0x5A,
    ]
}
