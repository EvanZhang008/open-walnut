import Foundation

/// A task's Threads mode (experiment `threads_modes`, 2026-11-30, the user: "off ... on hybrid ...
/// thread only mode"), picked from the composer's `+` menu as on the web (`web/src/components/
/// sessions/session-threads-model.ts` threadsModeOf). The rule of who keeps Threads is the
/// server's (`src/core/org/keeps-threads.ts` keepsThreads, threadsOnlyFor), mirrored here.
///
///   off   the chat only; the task's threads are kept for later
///   on    the chat, with its threads beside it (today's page)
///   only  the session page is its threads: a list, the open one, and a box that files by subject
enum ThreadsMode: String, CaseIterable, Identifiable, Equatable {
    case off, on, only

    var id: String { rawValue }

    /// The experiment that shows the `+` menu's Threads row and the Threads only page.
    static let experimentID = "threads_modes"
    /// The experiment that keeps Threads for every task unless turned off (`task_threads`).
    static let everyTaskID = "task_threads"

    /// The row's value ("Threads  On").
    var valueLabel: String {
        switch self {
        case .off: return "Off"
        case .on: return "On"
        case .only: return "Only"
        }
    }

    /// The option's name in the row's menu.
    var title: String {
        switch self {
        case .off: return "Off"
        case .on: return "On"
        case .only: return "Threads only"
        }
    }

    /// The option's one line under its name, the web's words.
    var hint: String {
        switch self {
        case .off: return "Chat only. Your threads are kept."
        case .on: return "Chat and threads."
        case .only: return "Experimental. You talk in threads: the box files each message under its subject."
        }
    }

    /// Does the task keep Threads (server keepsThreads)? Main and a lead always, unless turned off
    /// under threads_modes; a router never; any other task once turned on, or under task_threads
    /// unless turned off.
    static func keeps(_ task: WalnutTask?, everyTask: Bool, modes: Bool) -> Bool {
        guard let task else { return false }
        if isLeader(task) { return !(modes && task.threadsOn == false) }
        if task.orgRole != nil { return false }
        return task.threadsOn == true || (everyTask && task.threadsOn != false)
    }

    /// The task's mode as its session shows it: Only once set and it keeps Threads, under threads_modes.
    static func of(_ task: WalnutTask?, everyTask: Bool, modes: Bool) -> ThreadsMode {
        guard keeps(task, everyTask: everyTask, modes: modes) else { return .off }
        return modes && task?.threadsOnly == true ? .only : .on
    }

    /// Main or a lead (the CEO, a VP): their Threads are on their Org page, and On adds no view.
    static func isLeader(_ task: WalnutTask) -> Bool { task.orgRole == "main" || task.orgRole == "lead" }

    /// Does the session of this task offer the `+` menu's Threads row? Any task but a router.
    static func offered(_ task: WalnutTask?) -> Bool {
        guard let task else { return false }
        return task.orgRole == nil || isLeader(task)
    }
}

/// The PATCH body that sets a mode: `threads_on` and `threads_only`, the latter `null` to clear it
/// (an absent key would leave a Threads only task as it was).
struct ThreadsModeBody: Encodable, Equatable {
    let mode: ThreadsMode

    private enum CodingKeys: String, CodingKey { case threadsOn = "threads_on", threadsOnly = "threads_only" }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(mode != .off, forKey: .threadsOn)
        if mode == .only { try c.encode(true, forKey: .threadsOnly) } else { try c.encodeNil(forKey: .threadsOnly) }
    }
}

/// Where the Threads only page's bottom box sends a message, and which thread a sent one was filed
/// under (the web's `threads-only-sends.ts`, word for word).
enum ThreadsOnlyFiling {
    /// Words with no subject of their own ("ok", "thanks", a Chinese "fine, do that"): every piece of it, split at
    /// its punctuation, is a plain yes, no or thanks. Never a question, a / command or anything longer.
    static let acks: Set<String> = [
        "ok", "okay", "k", "yes", "yep", "yeah", "no", "nope", "sure", "thanks", "thank you", "thx", "ty", "got it", "sounds good",
        "go ahead", "do it", "agreed", "fine", "great", "perfect", "ok thanks", "okay thanks", "yes please", "no thanks",
        "\u{597D}", "\u{597D}\u{7684}", "\u{597D}\u{5427}", "\u{53EF}\u{4EE5}", "\u{884C}", "\u{55EF}", "\u{5BF9}", "\u{662F}",
        "\u{662F}\u{7684}", "\u{540C}\u{610F}", "\u{6536}\u{5230}", "\u{8C22}\u{8C22}", "\u{4E0D}\u{7528}", "\u{4E0D}\u{8981}",
        "\u{4E0D}\u{884C}", "\u{5C31}\u{8FD9}\u{4E48}\u{529E}", "\u{5C31}\u{8FD9}\u{6837}", "\u{6CA1}\u{95EE}\u{9898}",
        "\u{53BB}\u{505A}\u{5427}", "\u{505A}\u{5427}",
    ]

    /// Its punctuation (ASCII and the CJK marks), where a remark splits into pieces.
    private static let splitters = CharacterSet(charactersIn: ",.!;:\u{3002}\u{FF0C}\u{FF01}\u{FF1B}\u{3001}~")

    static func isShortRemark(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if t.isEmpty || t.hasPrefix("/") || t.contains("?") || t.contains("\u{FF1F}") || t.count > 40 { return false }
        let pieces = t.components(separatedBy: splitters)
            .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
            .filter { !$0.isEmpty }
        return !pieces.isEmpty && pieces.allSatisfy { acks.contains($0) }
    }

    /// The thread a message from the bottom box goes to: a short remark while the thread the page
    /// last brought forward (a push, or where his last message went) waits on his decision answers
    /// that thread; anything else is filed by subject by Walnut (nil).
    static func target(_ text: String, open: ThreadsOnlyOpen?) -> String? {
        guard let open, open.needs, isShortRemark(text) else { return nil }
        return open.id
    }

    private static func norm(_ s: String) -> String {
        s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The thread a send was filed under, once the list shows it: the thread it named, else the one
    /// holding its words, sent at or after the send (less half a minute of clock skew). Else, words
    /// Walnut wrapped on the way (a quote, an attachment line): a thread that was not there when it
    /// was sent (`known`), opened by his chat message from then that holds these words; never one a
    /// mail or the node opened (the web's threads-only-sends.ts filedUnder).
    static func filedUnder(text: String, threadId: String?, sentAt: Date, in threads: [OrgThread], known: Set<String> = []) -> OrgThread? {
        if let threadId { return threads.first { $0.id == threadId } }
        let words = norm(text)
        guard !words.isEmpty else { return nil }
        let since = sentAt.addingTimeInterval(-30)
        let after = { (m: OrgThreadMessage) in WalnutTask.parseISO(m.at).map { $0 >= since } ?? true }
        if let t = threads.first(where: { t in t.messages.contains { norm($0.text) == words && after($0) } }) { return t }
        return threads.first { t in
            guard !known.contains(t.id), t.opener == nil, let first = t.messages.first, first.via == "chat", after(first) else { return false }
            return norm(first.text).contains(words)
        }
    }

    /// The threads open in `old` that `new` merged into another (the open thread that lists them in
    /// `was`), each with that thread. Since 2026-11-29 a merged thread stays as a closed record
    /// (server core/org/thread-merged-record.ts), so it may be closed in `new` or gone from it.
    static func merges(old: [OrgThread], new: [OrgThread]) -> [(gone: OrgThread, into: OrgThread)] {
        let now = Dictionary(new.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return old.compactMap { t in
            guard t.closed == nil, now[t.id].map({ $0.closed != nil }) ?? true,
                  let into = new.first(where: { $0.closed == nil && $0.was?.contains(t.id) == true }) else { return nil }
            return (t, into)
        }
    }
}
