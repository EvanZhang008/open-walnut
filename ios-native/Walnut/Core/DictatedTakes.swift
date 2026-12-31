import Foundation
import os

/// Which recordings a composer's box was dictated in, so its send names them (`dictationIds`): the
/// server then reads what was sent against those takes, never against a guess by words or time.
/// A take is noted under the box's surface (`VoiceRecorder.surface`) once its words are there; the
/// send claims what its box holds under its own message id, so a retry names the same ones.
/// In memory only: a send after a relaunch names none, and the server reads it as an older app's.
enum DictatedTakes {
    /// The server reads no more than this many of one send.
    static let maxPerSend = 8
    /// The server keeps a take's words this long.
    static let keepFor: TimeInterval = 15 * 60
    private static let maxSends = 50

    private struct Take { var id: String; var at: Date }
    private struct Sent { var message: String; var ids: [String] }
    private struct Held { var boxes: [String: [Take]] = [:]; var sends: [Sent] = [] }
    private static let held = OSAllocatedUnfairLock(initialState: Held())

    /// The words of recording `id` (the server's id of it) landed in the box `surface`.
    static func note(_ id: String, surface: String, now: Date = Date()) {
        guard !id.isEmpty, !surface.isEmpty else { return }
        held.withLock { state in
            var takes = (state.boxes[surface] ?? []).filter { $0.id != id && now.timeIntervalSince($0.at) < keepFor }
            takes.append(Take(id: id, at: now))
            state.boxes[surface] = Array(takes.suffix(maxPerSend))
        }
    }

    /// The box `surface` goes out as `message`: its takes are that send's from here.
    static func claim(surface: String, message: String?, now: Date = Date()) {
        held.withLock { state in
            let takes = (state.boxes.removeValue(forKey: surface) ?? []).filter { now.timeIntervalSince($0.at) < keepFor }
            guard let message, !takes.isEmpty else { return }
            state.sends.append(Sent(message: message, ids: takes.map(\.id)))
            if state.sends.count > maxSends { state.sends.removeFirst(state.sends.count - maxSends) }
        }
    }

    /// The recordings the send `message` was dictated in; nil when it names none.
    static func ids(for message: String?) -> [String]? {
        guard let message else { return nil }
        return held.withLock { state in state.sends.last { $0.message == message }?.ids }
    }
}
