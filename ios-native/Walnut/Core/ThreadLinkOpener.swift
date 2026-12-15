import Foundation

/// A tap on a thread id link (`ThreadMentionLink`, experiment thread_id_links). The id names no
/// task, so the tap asks the server once where the thread lives (`GET /threads/:id/holder`,
/// src/web/routes/thread-holder-v1.ts) and opens that task's Threads at the card
/// (`OrgNodeLink.open`), as a thread push does. Resolved on tap, never on render, as the web's
/// thread-link-open.ts does. Never a dead or hanging link: the ask has a deadline, a second tap
/// while it runs asks nothing, and an id no thread has (or an ask that failed) says so in a short
/// notice; an id no thread has is drawn as plain text for a while (`ThreadLinkFacts`).
@MainActor
final class ThreadLinkOpener {
    static let shared = ThreadLinkOpener()

    /// What a lookup answered.
    enum Lookup: Equatable {
        case found(taskId: String, title: String?)
        case missing
        case failed
    }

    static let missingWords = "No thread has this id."
    static let failedWords = "Could not find this thread just now. Try again."
    static let noticeId = "thread-link"

    private let lookup: @MainActor (String) async -> Lookup
    private let openNode: @MainActor (_ taskId: String, _ threadId: String, _ title: String?) -> Void
    private let note: @MainActor (String) -> Void
    private let facts: ThreadLinkFacts
    private var asking: Set<String> = []

    init(lookup: @escaping @MainActor (String) async -> Lookup = ThreadLinkOpener.askServer,
         openNode: @escaping @MainActor (String, String, String?) -> Void = { task, thread, title in
             OrgNodeLink.shared.open(taskId: task, threadId: thread, tab: .threads, title: title)
         },
         note: @escaping @MainActor (String) -> Void = ThreadLinkOpener.postNotice,
         facts: ThreadLinkFacts = .shared) {
        self.lookup = lookup
        self.openNode = openNode
        self.note = note
        self.facts = facts
    }

    /// His tap on `threadId`'s link. Off, nothing: the markdown passes draw no thread link then
    /// (`MarkdownParser.linkifyThreadIDs`). An id a lookup just found no thread for says so again
    /// without asking. A tap while the id is being asked asks nothing.
    @discardableResult
    func open(_ threadId: String) -> Task<Void, Never>? {
        guard facts.linksOn, ThreadMentionLink.isThreadID(threadId) else { return nil }
        if facts.isMissing(threadId) { note(Self.missingWords); return nil }
        guard asking.insert(threadId).inserted else {
            AppLog.info("threads", "thread link tap while it is asked", ["threadId": threadId])
            return nil
        }
        return Task { @MainActor in
            let answer = await lookup(threadId)
            asking.remove(threadId)
            switch answer {
            case .found(let taskId, let title):
                facts.noteLookup(threadId, found: true)
                AppLog.info("threads", "thread link opened", ["threadId": threadId, "taskId": taskId])
                openNode(taskId, threadId, title)
            case .missing:
                facts.noteLookup(threadId, found: false)
                AppLog.info("threads", "thread link not opened", ["threadId": threadId, "why": "missing"])
                note(Self.missingWords)
            case .failed:
                AppLog.info("threads", "thread link not opened", ["threadId": threadId, "why": "failed"])
                note(Self.failedWords)
            }
        }
    }

    /// The longest a tap waits for the answer, the transport's own retry included.
    nonisolated static let deadlineSeconds: Double = 5

    /// The server's answer, within `deadlineSeconds`: its 404 `no_thread` is an id no thread has;
    /// anything else (busy, a replica, an older server with no such route, the network, the
    /// deadline) is a failure to try again.
    nonisolated static func askServer(_ threadId: String) async -> Lookup {
        do {
            let r = try await Deadline.run(.seconds(deadlineSeconds)) { try await WalnutAPI().threadHolder(threadId) }
            return .found(taskId: r.task_id, title: r.title)
        } catch let error as APIError where isNoThread(error) {
            return .missing
        } catch {
            AppLog.warn("threads", "thread link lookup failed", ["threadId": threadId, "error": error.localizedDescription])
            return .failed
        }
    }

    static func postNotice(_ words: String) {
        NoticeCenter.shared.post(NoticeItem(
            id: noticeId, title: "Thread", status: words == missingWords ? "Not found" : "Couldn't open",
            tone: .warn, preview: words, avatar: .symbol("bubble.left.and.text.bubble.right"),
            accessibilityId: "thread.link.note"))
    }
}

    /// The holder route's own answer for an id no thread has (src/web/routes/thread-holder-v1.ts).
    nonisolated static func isNoThread(_ error: APIError) -> Bool {
        if case .server(let status, let code, _, _, _) = error { return status == 404 && code == "no_thread" }
        return false
    }
}
