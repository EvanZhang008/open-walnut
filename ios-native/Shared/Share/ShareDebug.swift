import Foundation

/// The silent test take (DEBUG, Simulator): no audio session and no microphone, so a UI test
/// makes no sound and asks for no permission on the Mac it runs on. The app turns it on for its
/// extension from its own launch (`-walnut.share.silentDictation YES`); the take uploads a short
/// silent WAV, so the real transcription request still goes.
enum ShareDebug {
    static let silentDictationKey = "walnut.share.debug.silentDictation"

    /// The app, at launch: the flag follows its own launch argument, so a later normal launch
    /// turns the silent take off again.
    static func syncFromLaunchArguments() {
        #if DEBUG && targetEnvironment(simulator)
        let asked = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)["walnut.share.silentDictation"]
        let on = (asked as? String).map { ["yes", "true", "1"].contains($0.lowercased()) } ?? ((asked as? Bool) ?? false)
        if on { VaultShared.defaults.set(true, forKey: silentDictationKey) } else { VaultShared.defaults.removeObject(forKey: silentDictationKey) }
        #endif
    }

    static var silentDictation: Bool {
        #if DEBUG && targetEnvironment(simulator)
        return VaultShared.defaults.bool(forKey: silentDictationKey)
        #else
        return false
        #endif
    }

    /// Pure: a 16 kHz mono 16-bit WAV of silence.
    static func silentWAV(seconds: TimeInterval) -> Data {
        let samples = Int(16_000 * min(seconds, 10))
        let bytes = samples * 2
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(UInt32(36 + bytes))
        d.append(contentsOf: Array("WAVE".utf8))
        d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(16_000); u32(32_000); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(UInt32(bytes))
        d.append(Data(count: bytes))
        return d
    }
}
