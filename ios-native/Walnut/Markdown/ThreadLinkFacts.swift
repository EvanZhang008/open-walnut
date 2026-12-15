import Foundation

/// What the markdown pipeline knows about thread ids written in text (experiment thread_id_links,
/// `ThreadMentionLink`): whether they link at all, and the ids a lookup found no thread for, drawn
/// as plain text for `missingSeconds` (a thread made a moment later is asked again after), as the
/// web's thread-link-facts.ts keeps them. Nothing here asks the server: an id is resolved only on a
/// tap (`ThreadLinkOpener`). Read from any thread (the timeline builds rows on its layout actor),
/// so every access takes the lock.
///
/// `version` is in the key of every parsed and measured row (MarkdownParser's caches,
/// TimelineLayoutActor), so a change re-renders what drew an id; it posts
/// `TaskMentionResolver.didChange`, which the timeline and the SwiftUI text views redraw on.
final class ThreadLinkFacts: @unchecked Sendable {
    static let shared = ThreadLinkFacts()

    static let missingSeconds: TimeInterval = 30

    private let lock = NSLock()
    private var on = false
    private var missing: [String: Date] = [:]
    private var currentVersion = 0

    var version: Int { lock.withLock { currentVersion } }
    var linksOn: Bool { lock.withLock { on } }

    /// An id a lookup found no thread for, a short while ago.
    func isMissing(_ id: String, now: Date = Date()) -> Bool {
        lock.withLock { missingNow(id, now) }
    }

    /// The switch as the server reads it (`ServerClientSettings`); off, no thread id links.
    func setLinksOn(_ next: Bool) {
        let moved = lock.withLock { () -> Bool in
            guard on != next else { return false }
            on = next
            currentVersion &+= 1
            return true
        }
        if moved { changed() }
    }

    /// What a lookup said: found (it links again) or no thread has it (plain text for a while).
    func noteLookup(_ id: String, found: Bool, now: Date = Date()) {
        let moved = lock.withLock { () -> Bool in
            let wasMissing = missingNow(id, now)
            if found { missing[id] = nil } else { missing[id] = now }
            guard wasMissing != !found else { return false }
            currentVersion &+= 1
            return true
        }
        if moved { changed() }
        // Its window over, the id links again: every row that drew it as text is drawn again.
        if moved, !found { expire(id, noted: now) }
    }

    /// Another server or a reset: no id is known missing any more.
    func forgetMissing() {
        let moved = lock.withLock { () -> Bool in
            guard !missing.isEmpty else { return false }
            missing = [:]
            currentVersion &+= 1
            return true
        }
        if moved { changed() }
    }

    private func expire(_ id: String, noted: Date) {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.missingSeconds) { [weak self] in
            guard let self else { return }
            let moved = self.lock.withLock { () -> Bool in
                guard self.missing[id] == noted else { return false }
                self.missing[id] = nil
                self.currentVersion &+= 1
                return true
            }
            if moved { self.changed() }
        }
    }

    /// Tests: links off, nothing missing (the version still moves, so no cached render survives).
    func resetForTesting() {
        lock.withLock {
            on = false
            missing = [:]
            currentVersion &+= 1
        }
    }

    /// Under the lock.
    private func missingNow(_ id: String, _ now: Date) -> Bool {
        missing[id].map { now.timeIntervalSince($0) < Self.missingSeconds } ?? false
    }

    private func changed() {
        let post = { NotificationCenter.default.post(name: TaskMentionResolver.didChange, object: self) }
        if Thread.isMainThread { post() } else { DispatchQueue.main.async(execute: post) }
    }
}
