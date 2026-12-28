import Foundation
import Observation

/// What voice mode read aloud in each session, so the chat keeps those words on screen. A turn a person's
/// message began shows them anyway; one the session began by itself folds the words before its answer
/// (`TimelineTurnFold`), and a sentence that was heard must be there to be read.
///
/// A row is known by how it opens, in the letters the voice said: while it is written it has no id yet.
/// A session is its timeline's scope (`TimelineScope`).
@MainActor
@Observable
final class ReadAloudRows {
    static let shared = ReadAloudRows()

    nonisolated static let opening = 16
    /// The newest lines of a session, of the sessions read last.
    static let kept = 120, sessions = 10
    private static let key = "walnut.voice.readAloud"

    struct Session: Codable, Equatable {
        let id: String
        var openings: [String]
    }

    private(set) var read: [Session]
    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        read = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([Session].self, from: $0) } ?? []
    }

    func note(_ line: String, in scope: String) {
        let opening = String(VoiceReadQueue.spokenLetters(line).prefix(Self.opening))
        guard !opening.isEmpty else { return }
        var session = read.first { $0.id == scope } ?? Session(id: scope, openings: [])
        guard !session.openings.contains(opening) else { return }
        session.openings = (session.openings + [opening]).suffix(Self.kept)
        read = (read.filter { $0.id != scope } + [session]).suffix(Self.sessions)
        if let data = try? JSONEncoder().encode(read) { defaults.set(data, forKey: Self.key) }
    }

    func openings(in scope: String) -> [String] {
        read.first { $0.id == scope }?.openings ?? []
    }

    nonisolated static func holds(_ m: ChatMessage, _ openings: [String]) -> Bool {
        guard !openings.isEmpty, !m.isUser, m.kind == nil else { return false }
        // Its opening is in its first lines: a long row is not read whole for it.
        let start = TimelineTurnMarker.strip(String(m.text.prefix(400)), listHidden: false)
        let letters = String(VoiceReadQueue.spokenLetters(start).prefix(opening))
        return openings.contains { letters.hasPrefix($0) }
    }
}
