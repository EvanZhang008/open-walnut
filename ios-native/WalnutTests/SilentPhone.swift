import AVFoundation
import UIKit
@testable import Walnut

/// A phone with hands-free voice mode on it and no audio hardware: the real engine, speaker, take and
/// controller in a room made of numbers (`SilentRoom`), left and opened as the test says.
@MainActor
final class SilentCard: VoiceCard {
    var isShowing = false
    var isAllowed = true
    var said: [VoicePanelStatus] = []
    var notAloud = false
    var onGone: (() -> Void)?
    func show(_ state: VoiceActivityAttributes.ContentState) {
        guard isAllowed else { return }
        isShowing = true
        said.append(state.status)
        notAloud = state.notAloud == true
    }
    func end() { isShowing = false }
    func swipeAway() {
        isShowing = false
        onGone?()
    }
}

@MainActor
final class SilentPhone {
    let room = SilentRoom()
    let duplex: VoiceDuplex
    let card = SilentCard()
    let recorder: VoiceRecorder
    let center = NotificationCenter()
    var active = true
    var delivers = true
    /// What is said goes to the session Main talks in, as on a session page (`sessionPage`).
    var sendsToMain = false
    var sent: [String] = []
    var takes: [Data] = []
    /// What the server hears in each take, in turn; then always the same.
    var hears: [String] = []
    /// What it hears in a take while the closing pause is waited out, given how many seconds of it
    /// someone talks in; nil: the server gives previews only.
    var hearsAhead: ((Double) async throws -> String?)?
    /// What of a take counts as talk in what it is told.
    var talkDB = -28.0
    var heardAhead: [Double] = []
    /// It hears how long someone talks in a take, and writes that: "1.0".
    var hearsHowLong = false
    var cuts: [String] = []
    /// What each report said was not begun.
    var unheard: [String?] = []
    /// How many of the next takes get no answer from the server.
    var loses = 0
    /// How long the server takes to hear a take.
    var hearsAfter: Duration = .zero
    /// The session answers beside its step (nil: the experiment is off), once `besideHolds` lets it.
    var besideSays: String??
    var besideHolds = false
    var besideAsked: [String] = []
    var besideUnsaid: [String?] = []
    var besideShown: [String] = []
    var besideHungUp = 0
    /// A message to the session stays on its way.
    var holdsSends = false
    /// The phone's network as the test says it: up when voice mode begins.
    let link = LinkWatch(monitors: false)
    static let wifi = LinkWatch.Path(isUp: true, uses: "wifi/en0")
    static let cellular = LinkWatch.Path(isUp: true, uses: "cellular/pdp_ip0")
    static let noLink = LinkWatch.Path(isUp: false, uses: "")
    private(set) var voice: VoiceModeController!

    init(store: VoiceRecordingStore) {
        duplex = VoiceDuplex(standIn: room)
        recorder = VoiceRecorder(store: store)
        voice = VoiceModeController(
            sessionID: "goes-on", rows: [], recorder: recorder, handsFree: true,
            liveWords: VoiceLiveWords(draft: { _ in "" }),
            hearAhead: VoiceHearAhead { [weak self] in try await self?.hear(soFar: $0) },
            isAppActive: { [weak self] in self?.active ?? false }, notifications: center, duplex: duplex,
            beside: VoiceBeside(isOn: { [weak self] in self?.besideSays != nil }, ask: { [weak self] in
                self?.besideAsked.append($0)
                self?.besideUnsaid.append($1)
                while self?.besideHolds == true, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(10)) }
                if Task.isCancelled { self?.besideHungUp += 1 }
                let to = $0
                return (self?.besideSays ?? nil).map { words in
                    .init(words: words, messageID: "to \(to)") { [weak self] in self?.besideShown.append("\(to) > \(words)") }
                }
            }),
            reportCut: { [weak self] heard, unheard in
                self?.cuts.append(heard)
                self?.unheard.append(unheard)
            }
        ) { [weak self] words in
            guard let self else { return false }
            if self.sendsToMain { return await self.voice.sendToMain(words) { self.sent.append($0); return true } }
            while self.holdsSends { try? await Task.sleep(for: .milliseconds(10)) }
            if self.delivers { self.sent.append(words) }
            return self.delivers
        }
        voice.card = card
        voice.link = link
        link.pathChanged(Self.wifi)
        recorder.uploadOverride = { [weak self] data in
            self?.takes.append(data)
            if let self, self.loses > 0 {
                self.loses -= 1
                throw URLError(.networkConnectionLost)
            }
            if let after = self?.hearsAfter, after > .zero { try await Task.sleep(for: after) }
            if self?.hearsHowLong == true { return Self.howLong(data) }
            guard let self, !self.hears.isEmpty else { return "turn on the lights" }
            return self.hears.removeFirst()
        }
    }

    private func hear(soFar wav: Data) async throws -> String? {
        if hearsHowLong { return Self.howLong(wav) }
        guard let hearsAhead else { return nil }
        let seconds = Double(wav.count - VoiceLiveWords.wavHeaderBytes) / 32_000
        heardAhead.append(seconds)
        return try await hearsAhead(Self.talked(in: wav, over: talkDB))
    }

    private static func howLong(_ wav: Data) -> String {
        let seconds = talked(in: wav)
        return seconds < 0.1 ? "" : String(format: "%.1f", seconds)
    }

    /// Seconds of the take as loud as someone near: 20 ms at a time.
    private static func talked(in wav: Data, over talkDB: Double = -28) -> Double {
        let bytes = [UInt8](wav.dropFirst(VoiceLiveWords.wavHeaderBytes))
        let loud = stride(from: 0, to: bytes.count - 640, by: 640).filter { from in
            let sum = stride(from: from, to: from + 640, by: 2).reduce(0.0) {
                let sample = Double(Int16(bitPattern: UInt16(bytes[$1]) | UInt16(bytes[$1 + 1]) << 8)) / 32_768
                return $0 + sample * sample
            }
            return 10 * log10(max(sum / 320, 1e-16)) > talkDB
        }
        return Double(loud.count) * 0.02
    }

    func leave() {
        center.post(name: UIApplication.willResignActiveNotification, object: nil)
        active = false
    }

    func comeBack() {
        active = true
        center.post(name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    private let asked = ChatMessage(id: "u1", role: "user", text: "turn on the lights", createdAt: "2026-12-28T10:00:00Z", kind: nil)

    /// `writingOn`: another turn began, with no words yet.
    func answer(_ text: String, then next: String? = nil, writingOn: Bool = false) {
        voice.observe(rows: rows([text] + (next.map { [$0] } ?? [])), streaming: writingOn)
    }

    /// The answer's row as the server clips a very long one: its first part, and the handle on the rest.
    func answerClipped(_ head: String, ref: String) {
        voice.observe(rows: [asked, ChatMessage(id: "a1", role: "assistant", text: head + "\u{2026}",
                                                createdAt: "2026-12-28T10:00:05Z", kind: nil, detailRef: ref)], streaming: false)
    }

    /// The answer as far as the session has written it, below what it wrote `before`.
    func writes(_ text: String, after before: String? = nil) {
        voice.observe(rows: rows(before.map { [$0] } ?? []), streaming: true, liveText: text)
    }

    private func rows(_ answers: [String]) -> [ChatMessage] {
        [asked] + answers.enumerated().map { i, text in
            ChatMessage(id: "a\(i + 1)", role: "assistant", text: text, createdAt: "2026-12-28T10:00:0\(i + 5)Z", kind: nil)
        }
    }

    /// As iOS says it; the recorder's own observers listen to the session only, and hear nothing.
    func call(_ type: AVAudioSession.InterruptionType) {
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil,
                                        userInfo: [AVAudioSessionInterruptionTypeKey: type.rawValue])
    }

    func end() {
        voice.shutDown()
        duplex.stop()
    }
}
