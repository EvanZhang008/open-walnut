import Foundation
import Observation
import UIKit

/// The share sheet's state: what was shared, who it goes to (the CEO unless the person picks
/// someone else), the words, and how the send went.
@MainActor
@Observable
final class ShareComposerModel {
    enum Phase: Equatable {
        case loading
        case ready
        /// The app has never been paired on this phone (or was disconnected).
        case notPaired
        case sending
        case sent
        /// Kept on the phone: the app sends it later. The words say why.
        case kept(String)
    }

    var phase: Phase = .loading
    var images: [SelectedImage] = []
    var text = ""
    var recipient: ShareRecipient = .ceo
    /// Everyone else the share can go to: VPs, then open tasks (`GET /quick/people`).
    private(set) var people: [ShareRecipient] = []
    /// Why the list could not be read now (it then shows the last one this phone saw).
    private(set) var peopleNote: String?
    /// The send's trouble when Walnut refused it; the words and pictures stay for another try.
    var failure: String?
    private(set) var skipped = 0

    let dictation = ShareDictation()
    private(set) var client: ShareClient?
    private let outbox: ShareOutbox

    init(link: ExtensionLink? = ExtensionPairing.load(), outbox: ShareOutbox = .shared) {
        client = link.map { ShareClient(link: $0) }
        self.outbox = outbox
        people = PeopleCache.load()
    }

    var canSend: Bool {
        guard phase == .ready, dictation.state == .idle else { return false }
        return !images.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func start(items: [NSExtensionItem]) async {
        guard client != nil else { phase = .notPaired; return }
        let inputs = await ShareInputs.load(items)
        images = inputs.images
        skipped = inputs.skipped
        if !inputs.text.isEmpty { text = inputs.text }
        phase = .ready
        await refreshPeople()
    }

    func refreshPeople() async {
        guard let client else { return }
        do {
            let fresh = try await client.people()
            people = fresh
            peopleNote = nil
            PeopleCache.save(fresh)
        } catch ShareClient.Failure.server(404, "", _) {
            peopleNote = ShareClient.olderServer
        } catch {
            peopleNote = people.isEmpty
                ? "Walnut could not be reached, so only the CEO is listed."
                : "Walnut could not be reached, so this list is from the last share."
        }
    }

    func search(_ words: String) async -> [ShareRecipient] {
        guard let client, !words.trimmingCharacters(in: .whitespaces).isEmpty else { return [] }
        return (try? await client.search(words)) ?? []
    }

    func removeImage(_ id: UUID) {
        images.removeAll { $0.id == id }
    }

    func appendDictated(_ words: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        text = trimmed.isEmpty ? words : trimmed + " " + words
    }

    /// Keeps the share on the phone first, then sends it: whatever happens to the sheet, the
    /// network or the Mac, it reaches Walnut once something can send it.
    func send() async {
        guard canSend, let client else { return }
        failure = nil
        phase = .sending
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let share: PendingShare
        do {
            share = try outbox.add(recipient: recipient, text: words, images: images.map(\.jpegData))
        } catch {
            phase = .ready
            failure = "This iPhone has no room to keep the share. Free some space and try again."
            return
        }
        let outcome = await ShareDelivery.deliver(share.id, outbox: outbox, client: client) ?? .unreachable("")
        switch outcome {
        case .sent:
            phase = .sent
        case .held:
            phase = .kept("\(recipient.displayName) is waiting for your answer to a question in Walnut. Your share is kept on this iPhone and goes the next time you open Walnut after you answer.")
        case .unreachable(let why) where why == ShareClient.olderServer || why.hasPrefix("Walnut did not accept"):
            phase = .kept(why + " Your share is kept on this iPhone until then.")
        case .unreachable:
            phase = .kept("Walnut could not be reached. Your share is kept on this iPhone and goes the next time you open Walnut.")
        case .refused(let why):
            phase = .ready
            failure = why
        }
    }
}
