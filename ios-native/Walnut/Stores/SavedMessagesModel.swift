import Foundation

/// The experiment that shows Save for later (src/core/experimental.ts). Off: nothing of it is drawn.
enum SavedMessagesFlag {
    static let id = "chat_save_for_later"
    @MainActor static var isOn: Bool { ServerClientSettings.shared.isOn(id) }
}

/// A saved message the person just deleted, offered back for a few seconds.
struct DeletedSaved: Identifiable, Equatable {
    let item: SavedMessage
    var id: String { item.id }
}

/// The words a person put aside in one session's composer ("Save for later"), for the strip
/// above it: read from the server, put aside, edited, deleted (with Undo) and sent by the
/// person's own tap, one or all. Nothing here ever sends a saved message by itself: a stop, a
/// reconnect or a relaunch only read the list again.
///
/// It reads `GET /saved` when the events feed's `saved-changed` frame names its session
/// (`SavedMessagesLifecycle`), after each of its own writes, and on a slow clock while the page
/// is up (a fallback for a frame missed). The list is per session id; the Chat tab uses its lane
/// session's id.
@Observable
@MainActor
final class SavedMessagesModel {
    private let api: SavedMessagesTransport
    let sessionId: String

    private(set) var items: [SavedMessage] = []
    private(set) var loaded = false
    /// Deleted in the last `undoWindow` seconds and still offered back, oldest first.
    private(set) var deleted: [DeletedSaved] = []
    /// Ids with a write in flight (an edit, a delete, a send): their buttons wait.
    private(set) var busyIds: Set<String> = []
    /// A send loop runs: the strip's other buttons wait for it.
    private(set) var isSending = false
    /// One line the strip shows when something the person did was refused.
    var notice: String?

    /// How long a deleted message can be taken back (the server keeps it a minute).
    nonisolated(unsafe) static var undoWindow: TimeInterval = 15
    /// The wait before the one retry of removing a message whose send went.
    nonisolated(unsafe) static var removeRetryDelay: TimeInterval = 1
    /// How often a claim is renewed while its send runs (the server frees a claim nobody settles).
    nonisolated(unsafe) static var renewEvery: TimeInterval = 45
    /// The pace of the read clock while the page is up.
    nonisolated(unsafe) static var pollBase: TimeInterval = 30

    @ObservationIgnored private var pollTask: Task<Void, Never>?
    /// The Undo offers' timers, by message id (`NoticeTiming.after`).
    @ObservationIgnored private var expiry: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var failures = 0
    /// Bumps per own write, so a slower read that started before it cannot put the old list back.
    @ObservationIgnored private var generation = 0
    /// Sent, and being removed from the server's list: a read in between must not show them again.
    @ObservationIgnored private var sentIds: Set<String> = []

    init(sessionId: String, api: SavedMessagesTransport = WalnutAPI()) {
        self.sessionId = sessionId
        self.api = api
    }

    var hasItems: Bool { !items.isEmpty }

    // MARK: - Reading

    /// The seconds before the next read: a slow fallback (the live feed's `saved-changed` frame
    /// reads it at once, `SavedMessagesLifecycle`), backed off while the server does not answer.
    static func pollInterval(failures: Int, hasItems: Bool) -> TimeInterval {
        let base = hasItems ? pollBase : pollBase * 1.5
        return min(base * pow(2, Double(min(failures, 3))), 120)
    }

    /// One read now, then one per `pollInterval`, until `stop`.
    func start() {
        stop()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                await self.refresh()
                let wait = Self.pollInterval(failures: self.failures, hasItems: self.hasItems)
                try? await Task.sleep(for: .seconds(wait))
            }
        }
    }

    func stop() {
        pollTask?.cancel()
        pollTask = nil
        // The Undo offers go with the page: their time stops here, so none is left standing for good.
        expiry.values.forEach { $0.cancel() }
        expiry = [:]
        deleted = []
        // A read still on its way lands nothing: the page is away.
        generation += 1
    }

    func refresh() async {
        guard !Task.isCancelled else { return }
        let started = generation
        do {
            let fetched = try await api.savedMessages(sessionId: sessionId)
            guard started == generation, !Task.isCancelled else { return }
            failures = 0
            let next = fetched.filter { !sentIds.contains($0.id) }
            if next != items { items = next }
            loaded = true
        } catch {
            if let e = error as? APIError, e.isCancelled { return }
            if error is CancellationError { return }
            failures += 1
            // A list that cannot be read keeps what it last showed: an empty strip is a claim.
            loaded = true
        }
    }

    // MARK: - Writing

    /// Put these words aside. True = the server has them (the composer empties); false = it
    /// kept nothing, and the words go back to the composer. A retry of the same call is the
    /// same message (`clientId`).
    func save(_ text: String) async -> Bool {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return false }
        notice = nil
        generation += 1
        do {
            let item = try await api.saveMessage(sessionId: sessionId, text: words, clientId: UUID().uuidString)
            adopt(item)
            AppLog.info("session", "message saved for later", ["sessionId": sessionId])
            return true
        } catch {
            refused(error, "save it")
            return false
        }
    }

    /// Change a message's words, as the version the person saw. False = refused (the notice says why).
    func edit(_ item: SavedMessage, to text: String) async -> Bool {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if words.isEmpty, item.pictureCount == 0 {
            notice = "A saved message cannot be empty. Delete it instead."
            return false
        }
        guard !busyIds.contains(item.id), !isSending else { return false }
        busyIds.insert(item.id)
        defer { busyIds.remove(item.id) }
        notice = nil
        generation += 1
        do {
            let next = try await api.editSavedMessage(sessionId: sessionId, id: item.id, text: words, version: item.version)
            adopt(next)
            return true
        } catch {
            refused(error, "change it")
            return false
        }
    }

    /// Remove it at once; the server keeps it a minute, so Undo can bring it back.
    func remove(_ item: SavedMessage) async {
        guard !busyIds.contains(item.id), !isSending else { return }
        busyIds.insert(item.id)
        defer { busyIds.remove(item.id) }
        notice = nil
        generation += 1
        let original = items
        items.removeAll { $0.id == item.id }
        do {
            try await api.deleteSavedMessage(sessionId: sessionId, id: item.id, token: nil)
            deleted.append(DeletedSaved(item: item))
            expiry[item.id]?.cancel()
            let id = item.id
            expiry[id] = NoticeTiming.after(Self.undoWindow) { [weak self] in self?.dropDeleted(id) }
        } catch {
            items = original
            refused(error, "delete it")
        }
    }

    func undo(_ gone: DeletedSaved) async {
        dropDeleted(gone.id)
        generation += 1
        do {
            let item = try await api.restoreSavedMessage(sessionId: sessionId, id: gone.item.id)
            adopt(item)
        } catch {
            refused(error, "put it back")
        }
    }

    func dismissDeleted(_ gone: DeletedSaved) {
        dropDeleted(gone.id)
    }

    /// Take the Undo offer for this message away (the person used it, closed it, or its time is up).
    private func dropDeleted(_ id: String) {
        expiry[id]?.cancel()
        expiry[id] = nil
        deleted.removeAll { $0.id == id }
    }

    /// Send these, in this order, each as the version the person saw, through the page's own send
    /// (`via`, given the words and the claim the send carries: true = the page holds the words,
    /// exactly as if they were typed). A send that carries the claim has the server remove the saved
    /// message itself once it accepts it; the delete below stays as the fallback. While a send runs,
    /// its claim is renewed. Stops at the first refusal and leaves that message and the ones behind
    /// it saved. Returns how many went.
    func send(_ list: [SavedMessage], via sendWords: (String, SavedClaim) async -> Bool) async -> Int {
        guard !isSending else { return 0 }
        isSending = true
        defer { isSending = false }
        notice = nil
        var sent = 0
        for item in list {
            // The phone sends words only: a message with pictures goes from the web console.
            guard item.pictureCount == 0 else {
                notice = "This one has pictures: send it from the web console."
                break
            }
            let token = UUID().uuidString
            // The id the words go under: a send the server takes under it removes the saved one there.
            let messageId = UUID().uuidString
            busyIds.insert(item.id)
            defer { busyIds.remove(item.id) }
            generation += 1
            do {
                let claimed = try await api.claimSavedMessage(
                    sessionId: sessionId, id: item.id, version: item.version, token: token, messageId: messageId
                )
                adopt(claimed)
            } catch {
                refused(error, "send it")
                break
            }
            let renewing = renewClaim(item, token: token, messageId: messageId)
            let wentOut = await sendWords(item.text, SavedClaim(id: item.id, token: token, messageId: messageId))
            renewing.cancel()
            if wentOut {
                sent += 1
                sentIds.insert(item.id)
                items.removeAll { $0.id == item.id }
                await removeSent(item, token: token)
            } else {
                try? await api.releaseSavedMessage(sessionId: sessionId, id: item.id, token: token)
                notice = "The send was refused: it is still saved."
                await refresh()
                break
            }
        }
        if sent > 0 { AppLog.info("session", "saved messages sent", ["sessionId": sessionId, "count": String(sent)]) }
        return sent
    }

    /// Claim again with the same token and version every `renewEvery` seconds, until cancelled: the
    /// server renews the claim for the same token, so a long send never lets it lapse. A refusal
    /// (the send was accepted and the message is gone) is nothing to report.
    private func renewClaim(_ item: SavedMessage, token: String, messageId: String) -> Task<Void, Never> {
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.renewEvery))
                guard let self, !Task.isCancelled else { return }
                _ = try? await self.api.claimSavedMessage(
                    sessionId: self.sessionId, id: item.id, version: item.version, token: token, messageId: messageId
                )
            }
        }
    }

    /// Its send went: remove it with the claim's token. A lost answer is tried once more after a
    /// moment; if that fails too the claim lapses and the next read shows it gone or saved again.
    private func removeSent(_ item: SavedMessage, token: String) async {
        defer { sentIds.remove(item.id) }
        do {
            try await api.deleteSavedMessage(sessionId: sessionId, id: item.id, token: token)
        } catch let refusal as SavedRefusal where refusal.code == "gone" {
            // The server removed it itself when it accepted the send (`savedClaim`): nothing left to do.
            return
        } catch {
            try? await Task.sleep(for: .seconds(Self.removeRetryDelay))
            do {
                try await api.deleteSavedMessage(sessionId: sessionId, id: item.id, token: token)
            } catch {
                AppLog.warn("session", "saved message sent but not removed", [
                    "sessionId": sessionId, "id": item.id, "error": String(describing: error),
                ])
            }
        }
    }

    // MARK: - Helpers

    /// Put a message the server just answered with into the list, in its place.
    private func adopt(_ item: SavedMessage) {
        var next = items.filter { $0.id != item.id }
        next.append(item)
        next.sort { $0.createdAt != $1.createdAt ? $0.createdAt < $1.createdAt : $0.id < $1.id }
        if next != items { items = next }
    }

    /// The sentence for a refused write; the list is read again, and a refusal that carries the
    /// message as it is now puts that in its place.
    private func refused(_ error: Error, _ what: String) {
        if let refusal = error as? SavedRefusal {
            if let item = refusal.item { adopt(item) }
            notice = Self.sentence(for: refusal)
        } else if let e = error as? APIError, e.isCancelled {
            return
        } else {
            notice = "Could not \(what): \(error.localizedDescription)"
        }
        Task { await refresh() }
    }

    static func sentence(for refusal: SavedRefusal) -> String {
        switch refusal.code {
        case "changed": return "It was changed on another device: this is the newer version."
        case "sending": return "It is being sent from another device."
        case "gone": return "It was already removed (on another device?)."
        default: return refusal.message
        }
    }
}
