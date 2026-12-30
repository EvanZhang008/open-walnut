import Foundation
import os

/// Which recordings a pass of `VoiceHistorySync` asks the server about. A take whose backup and
/// words the server has said it holds is asked about again once a day (a server that lost it gets it
/// back), not at every take: with 503 recordings each take he spoke, and each return to the app,
/// asked for all 503 one by one (2026-12-23: 3,384 requests in six minutes on his phone).
struct VoiceArchiveChecks {
    static let every: TimeInterval = 24 * 3600
    private static let key = "walnut.voice.archiveChecked"
    private static let heardKey = "walnut.voice.archiveHeard"
    /// The takes the server confirmed, words included, and when: this launch's, and those an
    /// unfinished pass over all of them left (it goes on from there, not from the first).
    private struct Heard { var server = ""; var at: [String: Double] = [:]; var kept = 0 }
    private static let heard = OSAllocatedUnfairLock(initialState: Heard())

    /// The server the archive is on: another one has confirmed nothing.
    let server: String
    let defaults: UserDefaults

    init(server: String?, defaults: UserDefaults = .standard) {
        self.server = server ?? ""
        self.defaults = defaults
    }

    /// The takes to go through, and whether that is every one of them.
    func due(_ recordings: [VoiceRecordingStore.Recording], cloud: String?, now: Date) -> (recordings: [VoiceRecordingStore.Recording], whole: Bool) {
        let closed = recordings.filter { $0.reason != "recording" }
        let since = now.timeIntervalSince1970 - Self.every
        let heard = Set(heardNow().filter { $0.value > since && $0.value <= now.timeIntervalSince1970 }.keys)
        let last = lastWhole.flatMap { now >= $0 && now.timeIntervalSince($0) < Self.every ? $0 : nil }
        return (closed.filter { r in
            guard Self.settled(r, cloud: cloud) else { return true }
            return !heard.contains(r.id) && last.map { r.createdAt >= $0 } ?? true
        }, last == nil)
    }

    /// The server took its copy out to stay within its limit (410): an answer, not a failed backup.
    /// Taken for one, each such take was asked about at every return to the app (2026-12-30: 16
    /// takes, 320 requests in a morning). It is asked about once a day like the rest, so a server
    /// that has room again, or lost its archive, gets it back.
    static let removed = "removed"

    /// Backed up where it belongs, with its words, and nothing went wrong since; or let go there, or
    /// let go anywhere with no audio left on this phone to back up.
    static func settled(_ r: VoiceRecordingStore.Recording, cloud: String?) -> Bool {
        guard r.backupError == nil else { return false }
        let there = cloud == nil || ServerRoute.sameOrigin(r.archiveOrigin, cloud)
        if r.archiveState == removed { return there || !r.audioAvailable }
        return r.archiveState == "saved" && r.serverID != nil && r.transcript != nil && there
    }

    func confirmed(_ id: String, at: Date = Date()) {
        _ = heardNow()
        let keep: [String: Double]? = Self.heard.withLock {
            $0.at[id] = at.timeIntervalSince1970
            guard $0.at.count - $0.kept >= 20 else { return nil }
            $0.kept = $0.at.count
            return $0.at
        }
        if let keep { defaults.set(["server": server, "at": keep] as [String: Any], forKey: Self.heardKey) }
    }

    /// A pass over every recording came to its end; it began at `at`. One that failed says so in its
    /// own file (`backupError`) and stays due, alone.
    func passed(at: Date) {
        defaults.set(["server": server, "at": at.timeIntervalSince1970] as [String: Any], forKey: Self.key)
        defaults.removeObject(forKey: Self.heardKey)
    }

    private func heardNow() -> [String: Double] {
        let kept = defaults.dictionary(forKey: Self.heardKey)
        return Self.heard.withLock {
            if $0.server != server {
                let at = kept?["server"] as? String == server ? kept?["at"] as? [String: Double] ?? [:] : [:]
                $0 = Heard(server: server, at: at, kept: at.count)
            }
            return $0.at
        }
    }

    private var lastWhole: Date? {
        guard let kept = defaults.dictionary(forKey: Self.key), kept["server"] as? String == server,
              let at = kept["at"] as? Double else { return nil }
        return Date(timeIntervalSince1970: at)
    }
}
