import Foundation

/// Which answer voice mode reads next, and how it is built for a session page. Pure where
/// it can be: the decision is unit-tested without a speaker or a recorder.
extension VoiceModeController {
    // MARK: - The decision (pure, unit-tested)

    enum Decision: Equatable {
        case nothing
        /// The newest answer is still the provisional row; wait for the
        /// canonical one (same text, stable id) before reading.
        case waitForCanonical(String)
        /// The canonical row of a provisional row already read: not read again.
        case replacesReadProvisional(ChatMessage)
        case speak(ChatMessage)
    }

    nonisolated static func isProvisional(_ m: ChatMessage) -> Bool {
        m.id.hasPrefix("provisional-")
    }

    /// The page made this row of a turn's live words: as the turn ended, or above a message sent during it
    /// (`SessionSentRuns`).
    nonisolated static func isMadeUp(_ m: ChatMessage) -> Bool {
        isProvisional(m) || m.role == "assistant" && m.id.hasPrefix("sent-run-")
    }

    /// A plain assistant text row: what a session SAYS (tool and reasoning rows
    /// are not answers).
    nonisolated static func isAnswer(_ m: ChatMessage) -> Bool {
        m.role == "assistant" && m.kind == nil
            && !m.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    nonisolated static func textKey(_ text: String) -> String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(400))
    }

    /// How long a provisional row waits for the canonical one: longer when the page had to cut it, as only
    /// the canonical one leads to the rest.
    nonisolated static func wait(for row: ChatMessage, grace: TimeInterval) -> TimeInterval {
        row.text.hasSuffix("\u{2026}") && row.text.utf16.count >= MarkdownParser.oversizedRowClipLimit ? max(grace, 30) : grace
    }

    nonisolated static func nextToSpeak(
        rows: [ChatMessage], streaming: Bool, baseline: Set<String>,
        spokenIDs: Set<String>, provisionalTexts: Set<String>,
        provisionalSince: (id: String, at: Date)?, now: Date, grace: TimeInterval
    ) -> Decision {
        // Mid-turn text is a draft of the answer, not the answer.
        guard !streaming else { return .nothing }
        // Only the newest answer, and only if nothing the person said came after
        // it: an answer older than their latest words is the previous turn's.
        guard let index = rows.lastIndex(where: isAnswer) else { return .nothing }
        if rows[(index + 1)...].contains(where: { $0.role == "user" && $0.kind == nil }) { return .nothing }
        let row = rows[index]
        if baseline.contains(row.id) || spokenIDs.contains(row.id) { return .nothing }
        if isProvisional(row) {
            if let since = provisionalSince, since.id == row.id, now.timeIntervalSince(since.at) >= wait(for: row, grace: grace) {
                return .speak(row)
            }
            return .waitForCanonical(row.id)
        }
        if provisionalTexts.contains(textKey(row.text)) { return .replacesReadProvisional(row) }
        return .speak(row)
    }
}

extension VoiceModeController {
    /// The experiment that makes voice mode hands-free (src/core/experimental.ts),
    /// the same switch as the web's voice conversation.
    static let handsFreeExperiment = "voice_conversation"
    static var handsFreeIsOn: Bool { ServerClientSettings.shared.isOn(handsFreeExperiment) }
    /// The experiment that keeps the microphone open over the voice, so talking stops it.
    static let talkOverExperiment = "voice_talk_over"

    /// Voice mode on a session page (`SessionConversationView`): the words go to
    /// `store` as spoken sends, and a send that failed leaves its bubble there, with
    /// Retry, as the one copy. The other arguments are the WalnutTests seams.
    static func sessionPage(
        _ store: SessionConversationStore, sessionID: String, awaitingAnswer: Bool,
        speaker: (any VoiceSpeaker)? = nil, isAppActive: (() -> Bool)? = nil,
        notifications: NotificationCenter = .default, handsFree: Bool? = nil, central: VoiceCentral? = nil
    ) -> VoiceModeController {
        weak var its: VoiceModeController?
        for id in central?.sentBefore ?? [] { store.voiceSentElsewhere(id) }
        let voice = VoiceModeController(
            sessionID: sessionID, rows: store.messages, awaitingAnswer: awaitingAnswer,
            ownerShowsUnsent: { store.showsFailedSend(of: $0) },
            speaker: speaker, handsFree: handsFree ?? handsFreeIsOn, isAppActive: isAppActive, notifications: notifications,
            streamingNow: store.streaming,
            duplex: (handsFree ?? handsFreeIsOn) ? VoiceDuplex.ifWanted() : nil,
            beside: VoiceBeside(
                isOn: { ServerClientSettings.shared.isOn(VoiceBeside.experiment) },
                ask: { await store.answerBeside($0, unsaid: $1) }
            ),
            reportCut: { heard, unheard in await store.reportVoiceCut(heard: heard, unheard: unheard) }
        ) { text in
            guard let its, its.central != nil else { return await store.send(text, voice: true) }
            return await its.sendToMain(text) { await store.send($0, voice: true) }
        }
        its = voice
        // Only the open microphone can go on with Walnut left: iOS lets no app open one from behind.
        if voice.handsFree, voice.duplex != nil { voice.card = VoiceLiveActivity() }
        if let central, voice.handsFree {
            central.session = sessionID
            voice.beginCentral(central)
        }
        return voice
    }
}
