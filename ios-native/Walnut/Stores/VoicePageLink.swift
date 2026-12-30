import Foundation
import Observation

/// Feeds a session page's voice mode from the page's stores: each turn end and each new row to read, the
/// cards that wait for the person, and what its card on the Lock Screen says. Not from the page's view: iOS
/// draws no view with Walnut left, and voice mode goes on there.
@MainActor
final class VoicePageLink {
    /// A cheap key, not the rows: comparing a whole transcript on every change would cost the page's
    /// busiest moments.
    private struct TurnKey: Equatable {
        let rows: Int
        let lastID: String?
        let lastLength: Int
        let streaming: Bool
        /// The turn-end read landing is a turn end too: a turn with nothing to read
        /// may change no row, and voice mode still has to hear it.
        let turnRowsPending: Bool
        /// The answer being written grows: voice mode reads each finished sentence.
        /// Its length in bytes, which a native string knows without counting.
        let liveBytes: Int
        /// Turn ends counted: a turn's end, told from the page pausing.
        let turnEnds: Int
        /// What its turns are for: told as the session takes a line, before it writes.
        let turns: VoiceTurns
    }

    private var follows: [any VoiceFollowing] = []

    init(voice: VoiceModeController, store: SessionConversationStore, lifecycle: SessionLifecycleController) {
        store.staysAwakeFor = { [weak voice] in voice?.goesOnAway ?? false }
        store.onPartClosed = { [weak voice, weak store] closed in
            guard let voice, let store else { return }
            // At once: the last words before the call may not be on the page yet.
            Self.show(store, to: voice, live: closed.utf8.count > store.liveText.utf8.count ? closed : store.liveText)
            if let words = Self.ofTurn(closed, in: store, for: voice) { voice.partClosed(words) }
        }
        follows = [
            // At once too: a turn may run already, and its end is told from having seen it.
            VoiceFollow(atOnce: true) {
                let last = store.historyMessages.last
                return TurnKey(
                    rows: store.historyMessages.count, lastID: last?.id, lastLength: last?.text.utf8.count ?? 0,
                    streaming: store.streaming, turnRowsPending: store.turnRowsPending,
                    liveBytes: store.liveText.utf8.count, turnEnds: store.turnEnds, turns: store.voiceTurns
                )
            } changed: { _ in
                Self.show(store, to: voice, live: store.liveText)
            },
            VoiceFollow { lifecycle.pendingPermissions.map(\.requestId) } changed: { ids in
                Task { await voice.announceWaitingOnYou(requestIDs: ids) }
            },
            VoiceFollow {
                voice.cardState(working: store.streaming, needsAnswer: !lifecycle.pendingPermissions.isEmpty)
            } changed: { voice.card?.show($0) },
        ]
        // A turn that runs already: where its newest part begins.
        if store.streaming, !store.closedLive.isEmpty, store.liveText.hasPrefix(store.closedLive) {
            if let words = Self.ofTurn(store.closedLive, in: store, for: voice) { voice.partClosed(words) }
        }
    }

    /// The part of `words` voice mode was shown (`VoiceTurns.words`).
    private static func ofTurn(_ words: String, in store: SessionConversationStore, for voice: VoiceModeController) -> String? {
        voice.central == nil ? words : store.voiceTurns.words(of: words)
    }

    private static func show(_ store: SessionConversationStore, to voice: VoiceModeController, live: String) {
        voice.show(VoicePage(
            rows: store.messages, streaming: store.streaming, turnRowsPending: store.turnRowsPending,
            liveText: live, liveTextTruncated: store.liveTextTruncated, turnEnds: store.turnEnds, turns: store.voiceTurns))
    }

    func stop() {
        for follow in follows { follow.stop() }
        follows = []
    }
}

@MainActor
private protocol VoiceFollowing {
    func stop()
}

/// Calls `changed` with each new value of `read` (the first one only `atOnce`), until `stop`.
@MainActor
private final class VoiceFollow<Value: Equatable>: VoiceFollowing {
    private let read: () -> Value
    private let changed: (Value) -> Void
    private var last: Value?
    private var on = true

    init(atOnce: Bool = false, _ read: @escaping () -> Value, changed: @escaping (Value) -> Void) {
        self.read = read
        self.changed = changed
        look(first: !atOnce)
    }

    func stop() { on = false }

    private func look(first: Bool = false) {
        guard on else { return }
        let now = withObservationTracking(read) { [weak self] in
            Task { @MainActor in self?.look() }
        }
        guard now != last else { return }
        last = now
        if !first { changed(now) }
    }
}
