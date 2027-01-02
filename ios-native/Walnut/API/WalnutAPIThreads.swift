import Foundation

// MARK: - An Org node's Threads and Brief (`/api/v1/tasks/:id/threads`, `/api/v1/tasks/:id/brief`)
//
// The user's own requests to Main or a VP, one thread per subject (server
// `src/core/org/threads-model.ts`, routes `src/web/routes/org-threads-v1.ts`), and the node's
// letter to the user (`src/web/routes/brief-v1.ts`). The phone reads both and acts on a thread the way
// the web Org page does (Acknowledge, Snooze, Pin, Reopen); a Follow up is a session send that
// names the thread (`threadId`, additive).

/// One message the user sent the node, with the node's chat answer under it once its turn ended.
struct OrgThreadMessage: Codable, Equatable, Identifiable {
    struct Answer: Codable, Equatable {
        var text: String
        let at: String
        var about: [String]? = nil
        /// The server cut `text` to the read's `answer_max` (additive): the whole answer is in the chat.
        var clipped: Bool? = nil
        /// The session (and its host) whose transcript this answer was read from: where a path in
        /// it opens. Absent from an older record: its writer is not known.
        var sid: String? = nil
        var host: String? = nil
        /// A reply's part, this thread's own words, never one reply shared with another thread
        /// (additive, 2026-12-03, experiment threads_reply_is_card).
        var part: Bool? = nil
        /// Holding words from a line still at work, not the answer: his message still waits for its answer.
        var interim: Bool? = nil
        /// The turn handed his request on to these tasks (additive, 2026-12-03; empty when none is
        /// known): holding words until their result comes, never an answer.
        var handedTo: [String]? = nil
        /// When the server filed it, beside its transcript time `at` (additive): the later of the two
        /// says whether holding words came after threads_holding_ack was switched on (`OrgHoldingAck`).
        var filedAt: String? = nil
        /// The Request it is in (`OrgThreadRequest.id`, additive).
        var `in`: OrgThreadIn? = nil

        init(text: String, at: String, about: [String]? = nil, clipped: Bool? = nil, sid: String? = nil, host: String? = nil,
             part: Bool? = nil, interim: Bool? = nil, handedTo: [String]? = nil, filedAt: String? = nil) {
            self.text = text; self.at = at; self.about = about; self.clipped = clipped; self.sid = sid; self.host = host
            self.part = part; self.interim = interim; self.handedTo = handedTo; self.filedAt = filedAt
        }

        private enum CodingKeys: String, CodingKey { case text, at, about, clipped, sid, host, part, interim, handedTo, filedAt, `in` }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            text = try c.decode(String.self, forKey: .text)
            at = try c.decode(String.self, forKey: .at)
            about = try c.decodeIfPresent([String].self, forKey: .about)
            clipped = try c.decodeIfPresent(Bool.self, forKey: .clipped)
            sid = try c.decodeIfPresent(String.self, forKey: .sid)
            host = try c.decodeIfPresent(String.self, forKey: .host)
            part = try c.decodeIfPresent(Bool.self, forKey: .part)
            interim = try c.decodeIfPresent(Bool.self, forKey: .interim)
            // A value that is not a list of ids is dropped, the holding words kept (as the server reads it).
            handedTo = (try? c.decodeIfPresent([String].self, forKey: .handedTo)) ?? nil
            filedAt = (try? c.decodeIfPresent(String.self, forKey: .filedAt)) ?? nil
            `in` = try c.decodeIfPresent(OrgThreadIn.self, forKey: .in)
        }
    }

    /// Who sent a message the node relayed (`by` absent or "human": his own words).
    struct Delivery: Codable, Equatable { var by: String? = nil }

    let id: String
    let at: String
    let text: String
    /// The send it was filed under (server ThreadMessage.key): the id the phone gave its Follow up.
    var key: String? = nil
    var images: [String]? = nil
    /// chat | follow-up | letter | import | split
    var via: String? = nil
    /// The letter a `letter` message answered.
    var about: String? = nil
    /// How it reached the node; `by` names an agent that wrote it in his place (server ThreadDelivery).
    var delivery: Delivery? = nil
    /// Walnut joined it to this thread and the node has not checked the join yet ("recent"): never
    /// read as his reaction (server thread-view.ts readsAsReaction). Absent from an older server.
    var joined: String? = nil
    var answer: Answer? = nil
    /// Its answer is one reply that also sits under another thread's message (additive,
    /// 2026-11-06), judged by the server over every thread.
    var shared: Bool? = nil
    /// The holding words or hand-off row under it are history: a later result on the thread replaced
    /// them (the result of the request it was handed on as, or the old same-request rule), judged by
    /// the server over the whole thread (additive, 2026-12-07; server thread-answer-facts.ts
    /// holdReplaced). Named as sent; true only.
    var hold_replaced: Bool? = nil
    /// The node answered past it on the thread since: it no longer waits as he is told, though the
    /// record still holds it waiting (additive, 2026-12-10; judged by the server over the whole thread,
    /// src/core/org/still-waits.ts stillWaits). A read's mark, never stored. Named as sent; true only.
    var result_since: Bool? = nil
    /// Answers through this time were in front of him when he reacted, or acknowledged this one
    /// (`ack_answer`): the answer under it is read once this is not before the answer's `at`.
    var readAt: String? = nil
    /// A follow-up of his that is no receipt for the answers before it (additive, 2026-12-03,
    /// experiment threads_reply_is_card; server reads-nothing.ts).
    var readsNothing: Bool? = nil
    /// Typed in one box of the card (experiment threads_box_input, additive 2026-12-07): `re` the
    /// box's ack id when the server kept it, `inBox` either way. Such a message reads that box
    /// alone, never what came before it (server reads-nothing.ts typedInBox).
    var re: String? = nil
    var inBox: Bool? = nil
    /// The one message he wrote it on, by its id: the node's (`rp-`) or his (`tm-`) (server ThreadMessage.replyTo).
    var replyTo: Target? = nil
    struct Target: Codable, Equatable { let id: String }
    /// When it reached the thread it is in, stamped by a merge that brought it under a summary
    /// written before it came (server thread-reply-standing.ts reachedAt). Absent: when he wrote it.
    var arrivedAt: String? = nil
    /// When a merge brought this message here (server ThreadMessage.mergedAt): what he did on this card
    /// before it never read its answer. Additive; absent on a message that was always here.
    var mergedAt: String? = nil
    /// The node's messages stored under it, each with its own id (additive, 2026-12-23: `OrgThreadItems`),
    /// the request it is part of, and whether it only reacts to one (an ok, a choice).
    var replies: OrgThreadReplies? = nil
    /// The Request it is in (`OrgThreadRequest.id`, additive).
    var `in`: OrgThreadIn? = nil
    var req: Int? = nil
    var reqNode: String? = nil
    var reactsTo: OrgThreadPresence? = nil
    /// What he asks, in the node's one plain line (additive, 2026-12-25; server ThreadMessage.asks).
    var asks: String? = nil
    /// The question his words answer, and the pick of his on it that this one takes the place of (additive, 2026-12-25;
    /// server thread-repick.ts Repick).
    var onQuestion: OnQuestion? = nil
    var repick: Repick? = nil
    /// `named`: his send said which question it was. Without it, it is only the one the card asked by then.
    struct OnQuestion: Codable, Equatable { var askId: String? = nil; var named: Bool? = nil }
    /// The same by a send that answers the question itself, and the replies it named under `re`.
    var took: OnQuestion? = nil
    var answers: Answers? = nil
    var reReplies: [String]? = nil
    struct Answers: Codable, Equatable { var ask_id: String? = nil }
    /// `replyTo` is the reply he wrote it on, not one the server took it for.
    var pressedReply: Bool? = nil
    /// He pressed an option: an answer to the question the card asked, also where his send named none.
    var picked: Bool? = nil
    /// The question his words answer, by whichever of them says it (server same-question.ts answeredAsk). Words typed at the foot
    /// of a card, naming none, are no question's answer.
    var asked: String? {
        if let id = answers?.ask_id ?? repick?.askId { return id }
        guard let on = onQuestion else { return took?.askId }
        return on.named == true || pressedReply == true || picked == true ? on.askId : nil
    }
    struct Repick: Codable, Equatable { let was: String; let options: [String]; var askId: String? = nil }
    /// The emoji the node put on it in place of a written answer (additive): drawn under his words, never a state.
    var reactions: MessageReactions? = nil
    /// The phone's own: the row it took over on the card (`OrgThreadSent`), whose place and view it keeps.
    var drawnAs: String? = nil
    var drawnId: String { drawnAs ?? id }
}

/// One message of the node as its thread stores it (server thread-requests.ts ThreadReply). `id`
/// (`rp-...`) is what his Acknowledge of it names, `name` ("A1") what his reply to it names.
struct OrgThreadReply: Codable, Equatable {
    struct Acted: Codable, Equatable {
        /// `each`: those ticked together, one by one; `label` then names them all ("Sample one, Sample two").
        struct Pick: Codable, Equatable {
            struct One: Codable, Equatable { let label: String }
            let label: String
            var each: [One]? = nil
        }
        let at: String
        var how: String? = nil
        /// The option he took.
        var pick: Pick? = nil
        /// He took it on another card.
        var there: OrgThreadPresence? = nil
        /// It answered the question for good (server ThreadReply.acted).
        var ended: OrgThreadPresence? = nil
    }
    var id: String? = nil
    var name: String? = nil
    let at: String
    let text: String
    /// answer, update or ask; a copy saved before 2026-12-24 says working for one that only tells.
    let kind: String
    /// The first post is `opener`.
    var from: String? = nil
    var sid: String? = nil
    var host: String? = nil
    /// The other requests it answers too.
    var answers: [Int]? = nil
    var handedTo: [String]? = nil
    /// He acted on it: it is read.
    var acted: Acted? = nil
    /// A decision's question, where it has one beside its words, and its choices by their labels.
    var ask: String? = nil
    /// The decision it asks: the card's own choices are those of the one its thread names (`OrgThread.askId`).
    var askId: String? = nil
    var options: [String]? = nil
    /// The same choices as they were offered (server thread-ask-choices.ts AskChoice): what each comes with, and the one the
    /// agent recommends. Absent from an older server, and from a decision that was asked with none.
    var choices: Choices? = nil
    /// Why its question asks him no more though nothing on this card says so: he answered it on another card, or the
    /// agent took it back.
    var voidWhy: String? = nil
    /// Put aside until a time.
    var snoozed: OrgThread.Snoozed? = nil
    /// It only tells how the work goes ("on it"): nothing for him to read or press.
    var told: Bool? = nil
    var onlyTells: Bool { told == true || kind == "working" }
    /// Who wrote it, and when it was filed.
    var by: String? = nil
    var filedAt: String? = nil
    /// The Request it is in (`OrgThreadRequest.id`, additive).
    var `in`: OrgThreadIn? = nil

    private enum CodingKeys: String, CodingKey { case id, name, at, text, kind, from, sid, host, answers = "for", handedTo, acted, ask, askId, options, choices, voidWhy, snoozed, told, by, filedAt, `in` }

    /// Read leniently: choices of another shape are none, never a reply that cannot be read.
    struct Choices: Codable, Equatable {
        struct Choice: Codable, Equatable { let label: String; var id: String? = nil; var detail: String? = nil; var recommended: Bool? = nil }
        var list: [Choice]
        init(_ list: [Choice]) { self.list = list }
        init(from decoder: Decoder) throws { list = (try? decoder.singleValueContainer().decode([Choice].self)) ?? [] }
        func encode(to encoder: Encoder) throws {
            var c = encoder.singleValueContainer()
            try c.encode(list)
        }
    }
}

/// One question of his on a thread: his messages (`tm-`) that ask it, in order, what the agent calls it,
/// and one line about it where that says more than the title. `first` (additive, 2026-12-28): the one the agent opened the card
/// with, which has the card's own title. `id` (additive): what the `in` of a message and of an answer names. `says` (additive):
/// what it says of itself; `atWork`: it is worked on, whatever else it says. A word this build does not know is none, and so are `ids` of another shape.
/// No `title`: no agent has named it yet (`requests_untitled`).
struct OrgThreadRequest: Codable, Equatable {
    enum Says: String, Codable { case decide, read, wip, wait, done }
    var ids: [String]; var title: String? = nil; var about: String? = nil; var first: Bool? = nil
    var id: String? = nil; var says: Says? = nil; var atWork: Bool? = nil

    private enum CodingKeys: String, CodingKey { case ids, title, about, first, id, says, atWork = "at_work" }
}

extension OrgThreadRequest {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(ids: (try? c.decode([String].self, forKey: .ids)) ?? [], title: try? c.decode(String.self, forKey: .title),
                  about: try? c.decode(String.self, forKey: .about), first: try? c.decode(Bool.self, forKey: .first),
                  id: try? c.decode(String.self, forKey: .id), says: try? c.decode(Says.self, forKey: .says), atWork: try? c.decode(Bool.self, forKey: .atWork))
        // With neither, nothing says which Request it is.
        guard title != nil || id != nil else { throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "No id and no title") }
    }
}

/// `Status5.ended`, read leniently: an entry of another shape is dropped, never the thread.
struct OrgThreadEnded: Codable, Equatable {
    var how: [String: String]
    init(_ how: [String: String]) { self.how = how }
    init(from decoder: Decoder) throws {
        how = ((try? decoder.singleValueContainer().decode([String: OrgThreadIn].self)) ?? [:]).compactMapValues(\.id)
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(how)
    }
}

/// `Status5.putBack`, read as leniently: the keys that are true.
struct OrgThreadMarked: Codable, Equatable {
    var ids: Set<String>
    init(_ ids: Set<String>) { self.ids = ids }
    init(from decoder: Decoder) throws {
        ids = Set((try? decoder.singleValueContainer().decode([String: Bool].self))?.filter(\.value).keys.map { $0 } ?? [])
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(Dictionary(uniqueKeysWithValues: ids.map { ($0, true) }))
    }
}

/// A thread's `requests` or `requests_untitled`, read leniently: an entry of another shape is dropped, never the thread.
struct OrgThreadRequests: Codable, Equatable {
    var list: [OrgThreadRequest]
    init(_ list: [OrgThreadRequest]) { self.list = list }
    init(from decoder: Decoder) throws {
        struct Lenient: Decodable {
            let request: OrgThreadRequest?
            init(from decoder: Decoder) throws { request = try? OrgThreadRequest(from: decoder) }
        }
        list = ((try? decoder.singleValueContainer().decode([Lenient].self)) ?? []).compactMap(\.request)
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(list)
    }
}

/// A message's `replies`, read leniently: one of another shape is dropped, never the thread.
struct OrgThreadReplies: Codable, Equatable {
    var list: [OrgThreadReply]
    init(_ list: [OrgThreadReply]) { self.list = list }
    init(from decoder: Decoder) throws {
        struct Lenient: Decodable {
            let reply: OrgThreadReply?
            init(from decoder: Decoder) throws { reply = try? OrgThreadReply(from: decoder) }
        }
        list = ((try? decoder.singleValueContainer().decode([Lenient].self)) ?? []).compactMap(\.reply)
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(list)
    }
}

struct OrgThread: Codable, Equatable, Identifiable {
    /// `why`: an agent's one line on a close of its own. `settled`: a rule of Walnut's closed it. `unread`: the messages that
    /// close took from him unread, by id.
    struct Closed: Codable, Equatable { let how: String; let at: String; let by: String; var why: String? = nil; var settled: String? = nil; var unread: [String]? = nil }
    struct Known: Codable, Equatable { let through: String; var at: String? = nil; var by: String? = nil }
    struct Opener: Codable, Equatable {
        let text: String
        let at: String
        let from: String
        var ref: String? = nil
        /// Who wrote the post: "human", or a session with its `sid` and `host`.
        var by: String? = nil
        var sid: String? = nil
        var host: String? = nil
        /// Its own id and the node's messages stored with it, as a message of his has them.
        var id: String? = nil
        var replies: OrgThreadReplies? = nil
        var req: Int? = nil
        var reqNode: String? = nil
        /// Put aside until a time, as a reply is.
        var snoozed: Snoozed? = nil
        /// He wrote it himself: read from the start, no news for him (server hisOpener).
        var isHis: Bool { by == "human" }
    }
    struct Snoozed: Codable, Equatable { let until: String; let at: String }
    /// On his Watching list (additive, 2026-11-23): `at` is its place there, oldest first.
    /// `newsAt`: something was written on it for him, `seenAt`: he opened it from the bar since (additive, 2026-12-29: the red dot, web ThreadWatchBar.tsx).
    struct Watched: Codable, Equatable { var at: String; var by: String? = nil; var newsAt: String? = nil; var seenAt: String? = nil }
    /// A choice he taps while it waits on him (additive, 2026-11-20): the one shape of a choice
    /// (the server's core/ask-options.ts). A tap is his answer in words, the label.
    struct Option: Codable, Hashable, Identifiable, Sendable { let id: String; let label: String; var detail: String? = nil; var recommended: Bool? = nil }
    /// What holds a thread he acknowledged (additive, 2026-11-20; server core/org/thread-ack.ts
    /// withAwaits): the tasks still working or waiting on its subject (`what`: what each is to
    /// finish; a waiting one's `waitingOn` and `until`), his reply still on its way, a decision
    /// letter still open. Empty once nothing holds it.
    struct Awaits: Codable, Equatable {
        struct Waiting: Codable, Equatable, Identifiable {
            let id: String; let title: String; var what: String? = nil; var waitingOn: String? = nil; var until: String? = nil
        }
        var tasks: [Waiting]? = nil
        var replies: Bool? = nil
        var letter: Bool? = nil
    }

    let id: String
    let title: String
    var ask: String? = nil
    /// Which decision `ask` and `options` are, by the id its message holds too (server OrgThread.askId). Absent from an older server.
    var askId: String? = nil
    /// new | working | needs | answered | pending
    var state: String
    /// The node's summary, latest first (markdown, may hold `<task-ref>` tags).
    var reply: String? = nil
    var tasks: [String]? = nil
    var messages: [OrgThreadMessage]
    /// The closed thread this one asks again about.
    var follows: String? = nil
    let createdAt: String
    /// Moved by an action of his before the server answers (`OrgThreadModel.optimistic`).
    var updatedAt: String
    var closed: Closed? = nil
    var known: Known? = nil
    var opener: Opener? = nil
    var snoozed: Snoozed? = nil
    var watched: Watched? = nil
    /// The watch's older name, from a server of 2026-11-03 to 11-23: read as a watch.
    var pinned: Watched? = nil
    /// His view shows it (additive, 2026-11-06): the server's rule over ALL the node's threads,
    /// the one `user_status.threads` counts by, so this list and the header's count agree. Absent
    /// from an older server: the phone judges it itself (`OrgThreadModel.shownToHim`).
    var shown: Bool? = nil
    /// It waits on him (additive, 2026-11-21: Needs you, or Done with a result unread; server core/org/thread-groups.ts
    /// threadsForHim), the rule `shown_count` and `user_status.threads` count by. A listed thread that
    /// is not counted (pinned or overdue in the node's hands, one below his reply travels to) is no
    /// number. Absent from an older server: every listed one counts, as that server counts them.
    var counted: Bool? = nil
    /// Who wrote the summary (`reply`): "human", or a session with its `reply_sid` and `reply_host`.
    /// Absent from an older record or server: the summary's writer is not known.
    var reply_by: String? = nil
    var reply_sid: String? = nil
    var reply_host: String? = nil
    /// While it is in needs: the choices he taps, 1 to 5. Absent from an older server.
    var options: [Option]? = nil
    /// The decision letter it waits for, and the Board choice (additive; server thread-mark-types.ts): their choices, and where his
    /// answer goes (`OrgThreadHeld`). `done`: decided; `off`: set aside.
    struct HeldLetter: Codable, Equatable {
        struct Action: Codable, Equatable { let id: String; let label: String; var description: String? = nil; var recommended: Bool? = nil }
        let id: String; let task: String; let options: [Action]; var done: Bool? = nil; var off: Bool? = nil
    }
    struct HeldChoice: Codable, Equatable {
        struct Pick: Codable, Equatable { let value: String; let label: String }
        let board: String; let id: String; let options: [Pick]; var recommended: String? = nil; var done: Bool? = nil; var off: Bool? = nil
    }
    var letter: HeldLetter? = nil
    var choice: HeldChoice? = nil
    /// The server's one-card switch (threads_one_card) is on: its choices are buttons, it has no
    /// Acknowledge while it waits on him, and open and answered it reads Done. Absent: off.
    var one_card: Bool? = nil
    /// He acknowledged it: in Acknowledged while it stays pending and nobody placed it (additive,
    /// experiment ack_means_known; server core/org/thread-known.ts). `ackDone`: when nothing held it.
    var ackedAt: String? = nil
    var ackDone: String? = nil
    /// His Acknowledge read a result (false: it read none); when a status line last moved its state,
    /// and the summary a line wrote (server thread-view.ts lineWordsSinceAck reads all three).
    var ackedResult: Bool? = nil
    var lineState: String? = nil
    var lineReplyAt: String? = nil
    /// Where it went from Acknowledged: `to` "working", "waiting" or "closed", `by` "node" (the AI)
    /// or "walnut" (the rule, after 10 minutes), and why. Absent: not placed yet, or an older server.
    struct AckPlaced: Codable, Equatable { let to: String; let by: String; let at: String; var why: String? = nil }
    var ackPlaced: AckPlaced? = nil
    var awaits: Awaits? = nil
    /// His presses on it the server can still take back (additive, 2026-12-09; server
    /// thread-ack-undo.ts recordsShown): each press's time and the boxes it named (none: the card's
    /// own Acknowledge), oldest first, at most 8, each under 15 minutes old. Absent from an older
    /// server: no Undo is offered.
    var ackUndo: OrgThreadAckUndos? = nil
    /// The threads merged into this one, newest last (additive; server threads-model.ts `was`): the
    /// Threads only page flies a merged row into this one's.
    var was: [String]? = nil
    /// Walnut opened it for his chat message and the turn that answers it has not placed it yet
    /// (additive, experiment threads_one_matter; server core/org/thread-for-now.ts): it waits in
    /// Pending triage (`OrgThreadTriage`). When the agent last wrote its summary.
    var forNow: String? = nil
    var replyAt: String? = nil
    /// The node's status line said done on his own request (server thread-done-kind.ts): finished,
    /// nothing for him to look at, while no word came since (`OrgThreadDoneKind.doneKind`).
    var doneAt: String? = nil
    /// A merged record: the thread it was merged into, and when (server thread-merged-record.ts).
    struct MergedInto: Codable, Equatable { let id: String; let at: String; var title: String? = nil; var by: String? = nil }
    var mergedInto: MergedInto? = nil
    /// A thread of a task below, or one whose ask a task already puts to him: that task places it.
    var owner: OrgThreadOwner? = nil
    var askedIn: OrgThreadPresence? = nil
    /// The thread's status as the server judges it (additive, experiment threads_conversation_status;
    /// server thread-status5.ts): decide, read, wip, wait or done. Absent with the switch off.
    /// `boxes`: each conversation's, by its box on the card (his message's `tm-` id, `opener`,
    /// `decision`): decide, read, wip, wait or acknowledged. Served, it is the phone's only rule for
    /// where a card is grouped and what each conversation says; a server before it sends none.
    /// `messages`: each message's own, by its id (`tm-`, `rp-`): decide, read, wait or acknowledged.
    /// `unrecorded`: the words of the node no message of the list holds (additive, 2026-12-27; server
    /// thread-status5.ts), by the id his Acknowledge names them by (his message's, `opener`, `description`): read or
    /// acknowledged. Only on a card that has some; an older server sends none.
    /// `ended`: how a question that waits no more ended, by the same keys as `messages` (additive): `replied` by him, or `history`,
    /// taken back or replaced with no answer of his. `messages` says acknowledged for both, for a phone from before.
    /// `putBack`: messages he never read on a card that was deleted and brought back closed, by the same keys (additive): `messages`
    /// says acknowledged for them too, and he pressed nothing.
    struct Status5: Codable, Equatable { var thread: String? = nil; var boxes: [String: String]? = nil; var messages: [String: String]? = nil; var unrecorded: [String: String]? = nil; var ended: OrgThreadEnded? = nil; var putBack: OrgThreadMarked? = nil }
    var status5: Status5? = nil
    /// Where its work sits in the org (`OrgThreadPlaces`; the server's list read alone says it). Absent: it names no one place, or an older server.
    var `where`: OrgThreadWhere? = nil
    /// His questions here that an agent gave a title, by when each was first asked (additive, 2026-12-25,
    /// experiment threads_request_response; server core/org/requests-served.ts, which alone decides which
    /// messages are one). Absent: none has a title, the switch is off, or an older server.
    var requests: OrgThreadRequests? = nil
    /// Those no agent gave a title yet (additive). They say of themselves what the others say, and nothing is drawn over them.
    var requests_untitled: OrgThreadRequests? = nil
    /// What the request is and why, its own words (additive, experiment threads_conversation_status), never a reply's.
    var description: String? = nil
    /// The links kept on the thread itself (`/api/v1/artifacts` says all it holds).
    struct KeptLink: Codable, Equatable { let ref: String }
    var artifacts: [KeptLink]? = nil
    /// The thread it branched from (additive, experiment threads_layers; server thread-layers.ts):
    /// `id` a thread of this node (`th-`) or a named parent (`tp-`); `name` that parent's name, or the
    /// parent thread's title when it was put under it; `via` said, moved or split.
    struct BranchOf: Codable, Equatable { let id: String; var name: String? = nil; let by: String; let at: String; var via: String? = nil }
    var branchOf: BranchOf? = nil
    /// What an agent or Walnut did to it that he can take back, newest first (additive, 2026-12-25; server
    /// core/org/thread-undoable.ts): `kind` merge, split, take, move, group or out, `by` the writer
    /// ("agent" is Walnut), `title` the other thread's (move: the task it came from; group and out: the
    /// parent's). `kind`, `at` and `thread` name it in the Undo. Absent: nothing to take back, or an older server.
    struct Undoable: Codable, Equatable {
        let kind: String; let at: String; let by: String; var thread: String? = nil
        let title: String; var count: Int? = nil; var via: String? = nil
    }
    var undoable: [Undoable]? = nil
    /// How far the card as served goes: what he sends from it carries this back as it is (`threadDrewTo`), and reads nothing newer.
    var drawn_to: String? = nil
    /// It went to another lead's list (a closed pointer here): that list's name.
    struct MovedTo: Codable, Equatable { let title: String }
    var movedTo: MovedTo? = nil
    /// The group the server drew it in (additive, experiment threads_working_by_task; server
    /// core/org/thread-groups.ts threadGroupOf with the tasks working now): written only while that
    /// switch is on. The phone cannot see which tasks are working, so between Working and Waiting
    /// it takes this word (`OrgThreadModel.group`).
    var group: String? = nil
    /// With `group` "read" for a reply he has not read (experiment threads_reply_is_card): the group
    /// its state keeps, "working" or "waiting", the word its card reads (server thread-view.ts).
    var stands: String? = nil
    /// His last reaction on this subject, kept when its message was split out (server threads-model.ts reactedAt).
    var reactedAt: String? = nil
    /// When it last had something new for him, as the server judges it (additive, 2026-12-23; server
    /// thread-view.ts changedForHimAt): never his Acknowledge. The key every group is ordered by
    /// (`OrgThreadFeed`). On the list read only; absent from an older server.
    var changedAt: String? = nil
    // Experiment threads_reply_is_card (additive, 2026-12-02 and 12-03; docs/reference/api-v1.md):
    /// One line under the title saying what is newest, when it was written, and whether `reply` is the node's chat reply itself ("reply").
    var latest: String? = nil
    var latest_at: String? = nil
    var replyIs: String? = nil
    /// `reply` is its head when the reply was longer; this carries it whole. A result the reply replaced
    /// before he saw it rides as `replyEarlier`. `replyKey` says they were written beside this `reply`.
    var replyWhole: String? = nil
    var replyEarlier: String? = nil
    var replyKey: String? = nil
    /// The digest (`replyKeyOf`) of the stored `reply` whose earlier note a merge wrote from words he had
    /// already read, or from progress. A later write of the summary leaves it stale by
    /// itself. Additive; absent on every card a merge did not write.
    var seenNote: String? = nil
    /// When a merge put a result he had not read on top as this summary (`key`: replyKeyOf of that `reply`):
    /// what he did on this card before never read it (server summaryUnread). Additive.
    struct ReplyJoined: Codable, Equatable { let key: String; let at: String }
    var replyJoined: ReplyJoined? = nil
    /// When a session's own title was taken (later titles from a session are not written).
    var titleTaken: String? = nil
    /// The node's own entries he read on their own (a boxed card's box, threads_card_boxes): each
    /// the time of the entry he read (server thread-view.ts ViewThread.entriesRead). Additive.
    struct EntriesRead: Codable, Equatable { var opener: String? = nil; var description: String? = nil }
    var entriesRead: EntriesRead? = nil
    /// How many turn ends of each session of the node wrote their card lines (`{ <session id>: n }`,
    /// additive, 2026-12-05): the live card's words give way once a count moves (`OrgCardStream`).
    var cards_read: [String: Int]? = nil
    /// The id of his first message of the exchange whose answer the summary is, judged on the whole
    /// texts (server summaryHost; additive, 2026-12-05): that answer and the summary are one entry.
    var reply_of: String? = nil
    /// Who wrote the thread's last change ("human" for him): when a summary with no `replyAt` was written (server summaryAt).
    var by: String? = nil
}

extension OrgThread {
    /// This list row with the words the list read cut (`answer_max`) put back from `whole`, the same thread
    /// read on its own: only where they are the same words, filed at the same time (a correction past the cut
    /// moves that time alone); everything else is the row's.
    func filled(from whole: OrgThread) -> OrgThread {
        var t = self
        for i in t.messages.indices {
            guard let cut = t.messages[i].answer, cut.clipped == true,
                  let own = whole.messages.first(where: { $0.id == t.messages[i].id })?.answer,
                  own.at == cut.at, own.filedAt == cut.filedAt,
                  // By code point, as the server cuts: a cut inside an emoji is no prefix by characters.
                  own.text.unicodeScalars.starts(with: (cut.text.hasSuffix("\u{2026}") ? cut.text.dropLast() : cut.text[...]).unicodeScalars) else { continue }
            t.messages[i].answer?.text = own.text
            // Still marked when the server itself keeps only its first 16,000.
            t.messages[i].answer?.clipped = own.clipped
        }
        if t.replyWhole == nil, whole.reply == t.reply, whole.replyAt == t.replyAt {
            t.replyWhole = whole.replyWhole
            // A note the summary carries past its head comes only with the whole of it.
            t.replyEarlier = t.replyEarlier ?? whole.replyEarlier
            t.replyKey = t.replyKey ?? whole.replyKey
        }
        return t
    }
}

/// The Request a message or an answer is in, by its id. Another shape reads as none, never a message that cannot be read.
struct OrgThreadIn: Codable, Equatable {
    let id: String?
    init(from decoder: Decoder) throws { id = try? decoder.singleValueContainer().decode(String.self) }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(id)
    }
}

/// A field read only for whether the server sent it (its shape is the server's own business).
struct OrgThreadPresence: Codable, Equatable {
    init() {}
    init(from decoder: Decoder) throws {}
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(true)
    }
}

/// The task a listed thread lives on, when that is another one: its id, which a write on it names. Any
/// other shape (an older cache kept only that there was one) reads as an owner with no id.
struct OrgThreadOwner: Codable, Equatable {
    var taskId: String? = nil
    private enum CodingKeys: String, CodingKey { case taskId = "task_id" }
    init(taskId: String? = nil) { self.taskId = taskId }
    init(from decoder: Decoder) throws {
        taskId = (try? decoder.container(keyedBy: CodingKeys.self)).flatMap { try? $0.decodeIfPresent(String.self, forKey: .taskId) }
    }
}

/// What one read of a node's threads brought: the threads, and how many his view shows by the
/// server's count of the same moment (nil from an older server).
struct OrgThreadsRead: Equatable {
    let threads: [OrgThread]
    let shownCount: Int?
    /// All the node's closed threads (the read brings only the newest).
    var closedCount: Int? = nil
}

struct OrgThreadsReply: Decodable {
    let threads: [OrgThread]
    var closed_count: Int? = nil
    var shown_count: Int? = nil
}

/// A list read that names the answer the phone holds (`known`, `delta`, `each`: server threads-delta-answer.ts, as
/// the web's fetchOrgThreads asks): only the threads that changed come back, or `unchanged`, a few words in
/// place of the whole list, which can be megabytes: a busy list is read again and again, and resending it whole
/// each time wastes the phone's data. An older server ignores what it does not know and answers whole.
struct OrgThreadsKnown: Decodable {
    let digest: String?
    /// Nil: the answer is the one held.
    let reply: OrgThreadsReply?
    /// What `reply` is of the list, when it brings only the threads that changed.
    let change: Change?

    struct Change: Decodable {
        /// The answer the change is built on.
        let base: String?
        /// Every thread of the list, in its order.
        let order: [String]
        /// A fact of the node that each of its threads carries, sent once.
        var each: Each?
    }
    struct Each: Decodable {
        /// `cards_read`, for every thread that has one.
        var cardsRead: [String: Int]?
        /// It moved something this app does not know how to put on a thread: read the list whole.
        var unknown = false
        private struct Key: CodingKey {
            let stringValue: String; var intValue: Int? { nil }
            init(stringValue: String) { self.stringValue = stringValue }
            init?(intValue: Int) { nil }
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Key.self)
            for key in c.allKeys {
                if key.stringValue == "cards_read" { cardsRead = try c.decode([String: Int].self, forKey: key) } else { unknown = true }
            }
        }
    }

    private enum CodingKeys: String, CodingKey { case digest, unchanged, order }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        digest = try? c.decodeIfPresent(String.self, forKey: .digest)
        let unchanged = (try? c.decodeIfPresent(Bool.self, forKey: .unchanged)) == true
        if unchanged { reply = nil } else { reply = try OrgThreadsReply(from: decoder) }
        change = !unchanged && c.contains(.order) ? try Change(from: decoder) : nil
    }

    /// The whole answer: `reply` itself, or `mine` with what changed put in. Nil when it is built on another list.
    private func whole(over mine: (path: String, digest: String, reply: OrgThreadsReply)?) -> OrgThreadsReply? {
        guard let reply, let change else { return reply ?? mine?.reply }
        guard let mine, change.base == mine.digest, change.each?.unknown != true else { return nil }
        var by = Dictionary(mine.reply.threads.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for t in reply.threads { by[t.id] = t }
        var threads: [OrgThread] = []
        for id in change.order {
            guard var t = by[id] else { return nil }
            if let read = change.each?.cardsRead, t.cards_read != nil { t.cards_read = read }
            threads.append(t)
        }
        return OrgThreadsReply(threads: threads, closed_count: reply.closed_count, shown_count: reply.shown_count)
    }

    /// The last answer of each list read, by its path: the digest is over the bytes, so whichever server
    /// says "unchanged" to it holds these very threads. The newest few, for each is megabytes.
    @MainActor private static var held: [(path: String, digest: String, reply: OrgThreadsReply)] = []
    private static let most = 8

    /// The list at `path` (it has a query already). `get` reads one path. Pure but for what it holds.
    @MainActor static func read(_ path: String, get: (String) async throws -> OrgThreadsKnown) async throws -> OrgThreadsReply {
        let mine = held.first { $0.path == path }
        func ask(_ known: String) async throws -> OrgThreadsKnown { try await get("\(path)&known=\(known)&delta=1&each=1") }
        var got = try await ask(mine?.digest ?? "")
        var whole = got.whole(over: mine)
        // Built on a list this phone does not hold (it never should be): read it whole.
        if whole == nil { got = try await ask(""); whole = got.whole(over: nil) }
        guard let whole else { throw APIError.badResponse }
        held.removeAll { $0.path == path }
        if let digest = got.digest { held.insert((path, digest, whole), at: 0) }
        if held.count > most { held.removeLast(held.count - most) }
        return whole
    }
}

/// A thread write the phone makes: one field at a time, as the web's buttons do.
enum OrgThreadEdit: Codable, Equatable {
    case acknowledge
    case reopen
    /// An ISO time; "" takes the snooze off.
    case snooze(String)
    /// One message of the node (its id, `rp-`) put aside until an ISO time; nil takes that off (threads_conversation_status).
    case snoozeReply(String, String?)
    /// On or off his Watching list.
    case watch(Bool)
    /// Its place on the Watching list (an ISO time; oldest first).
    case watchAt(String)
    /// He opened it from the list of what he watches: its red dot goes.
    case watchSeen
    /// Its Description, in his words.
    case describe(String)
    /// He read the answer under his message `id` (experiment threads_reply_is_card): its whole
    /// exchange leaves the card. `at` is the answer's time as the card drew it, so an answer filed in
    /// its place since is refused (409 thread_changed), never read unseen.
    case ackAnswer(id: String, at: String)
    /// He read the holding words under his message `id` that say more than that someone is on it
    /// (`ack_answers`, one item): only their read mark is written, the question still waits.
    case ackHeld(id: String, at: String)
    /// "Acknowledge all": exactly the entries the card drew, each his message (`tm-`) or the node's
    /// own entry ("opener", "description") with its time as drawn (`ack_answers`).
    case ackAnswers([OrgThreadAckSeen])
    /// His Undo of one press the server filed (`ackUndo`): its time and the boxes it named ([]: the
    /// card's own Acknowledge). It goes alone; `409 undo_gone` when that press can no longer be taken back.
    /// With no time, exactly the replies `boxes` names are his to read again, whenever he handled them ("Mark unread").
    case unack(at: String?, boxes: [String])

    /// What a newer change of his replaces: where the card stands, its watch, its place, its words. Nil: it
    /// names what he read or took back, and stands beside every other.
    var kind: String? {
        switch self {
        case .acknowledge, .reopen, .snooze: return "place"
        case .watch: return "watch"
        case .watchAt: return "watch_at"
        case .watchSeen: return "watch_seen"
        case .describe: return "description"
        case .snoozeReply(let id, _): return "snooze \(id)"
        case .ackAnswer, .ackHeld, .ackAnswers, .unack: return nil
        }
    }

    /// Said late, the server judges it against the card as it is by then: it names no reply, so it could take away news he has
    /// not seen (server held-press.ts).
    var judgedLate: Bool {
        switch self {
        case .acknowledge: return true
        case .snooze(let until): return !until.isEmpty
        case .reopen, .snoozeReply, .watch, .watchAt, .watchSeen, .describe, .ackAnswer, .ackHeld, .ackAnswers, .unack: return false
        }
    }

    /// Worth nothing after this time: a snooze's own end.
    var over: Date? {
        switch self {
        case .snooze(let until): return WalnutTask.parseISO(until)
        case .snoozeReply(_, let until): return until.flatMap { WalnutTask.parseISO($0) }
        default: return nil
        }
    }

    var body: [String: AnyEncodable] {
        switch self {
        case .acknowledge: return ["close": AnyEncodable("acked")]
        case .reopen: return ["reopen": AnyEncodable(true)]
        case .snooze(let until): return ["snooze": AnyEncodable(until)]
        case .snoozeReply(let id, let until):
            struct Put: Encodable {
                let id: String, until: String?
                enum CodingKeys: String, CodingKey { case id, until = "for" }
                // `for` is always said: null takes the snooze off.
                func encode(to encoder: Encoder) throws { var c = encoder.container(keyedBy: CodingKeys.self); try c.encode(id, forKey: .id); try c.encode(until, forKey: .until) }
            }
            return ["snooze_replies": AnyEncodable([Put(id: id, until: until)])]
        // `pin` too: a Mac on the build before the watch reads only that name.
        case .watch(let on): return ["watch": AnyEncodable(on), "pin": AnyEncodable(on)]
        case .watchAt(let at): return ["watch_at": AnyEncodable(at)]
        case .watchSeen: return ["watch_seen": AnyEncodable(true)]
        case .describe(let words): return ["description": AnyEncodable(words)]
        case .ackAnswer(let id, let at): return ["ack_answer": AnyEncodable(id), "ack_answer_at": AnyEncodable(at)]
        case .ackHeld(let id, let at): return Self.ackAnswersBody([OrgThreadAckSeen(id: id, at: at)])
        case .ackAnswers(let seen): return Self.ackAnswersBody(seen)
        case .unack(let at, let boxes): return ["unack": at.map { AnyEncodable(OrgThreadAckPress(at: $0, boxes: boxes)) } ?? AnyEncodable(["boxes": boxes])]
        }
    }

    /// `ack_answers` as the server reads it (core/org/thread-answer-ack.ts parseAckAnswers): each `{ id, at }`.
    /// A reply named by itself goes in `ack_replies` (core/org/thread-requests.ts parseAckReplies; web
    /// namingReplies), which reads it alone.
    private static func ackAnswersBody(_ seen: [OrgThreadAckSeen]) -> [String: AnyEncodable] {
        struct Named: Encodable { let req: Int; let node: String?; let name: String; let words: String? }
        let named = seen.flatMap { [$0] + $0.copies }.compactMap { s in
            OrgThreadItems.Name(s.id).map { Named(req: $0.req, node: $0.node, name: $0.name, words: s.words) }
        }
        let marks = seen.flatMap { [$0] + $0.copies }.filter { !OrgThreadItems.isReply($0.id) }
        var body: [String: AnyEncodable] = [:]
        if !named.isEmpty { body["ack_replies"] = AnyEncodable(named) }
        if !marks.isEmpty || named.isEmpty { body["ack_answers"] = AnyEncodable(marks.map { ["id": $0.id, "at": $0.at] }) }
        return body
    }
}

/// One press of his as the server filed it (`OrgThread.ackUndo`): its time and the boxes it named.
struct OrgThreadAckPress: Codable, Equatable {
    let at: String
    let boxes: [String]
}

/// A thread's `ackUndo`, read leniently: a record of another shape is dropped, never the thread.
struct OrgThreadAckUndos: Codable, Equatable {
    var records: [OrgThreadAckPress]
    init(_ records: [OrgThreadAckPress]) { self.records = records }
    init(from decoder: Decoder) throws {
        struct Lenient: Decodable {
            let press: OrgThreadAckPress?
            init(from decoder: Decoder) throws { press = try? OrgThreadAckPress(from: decoder) }
        }
        records = ((try? decoder.singleValueContainer().decode([Lenient].self)) ?? []).compactMap(\.press)
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(records)
    }
}

/// What a thread write answers (`PATCH /tasks/:id/threads/:thread`): the thread as stored after it,
/// read only when it decodes (nil otherwise: the next list read draws it), and its press records.
struct OrgThreadWriteAnswer: Decodable {
    var thread: OrgThread?
    var ackUndo: [OrgThreadAckPress]
    /// What his press named that the server did not read (its words changed since his card drew it).
    var skipped: [String] = []
    private struct Skip: Decodable { let id: String }
    private enum CodingKeys: String, CodingKey { case thread, skipped }
    private struct Records: Decodable { var ackUndo: OrgThreadAckUndos? }
    init(thread: OrgThread? = nil, ackUndo: [OrgThreadAckPress] = []) { self.thread = thread; self.ackUndo = ackUndo }
    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        thread = (try? c?.decodeIfPresent(OrgThread.self, forKey: .thread)) ?? nil
        // The records alone, so a thread this build cannot read whole still offers its Undo.
        ackUndo = ((try? c?.decodeIfPresent(Records.self, forKey: .thread)) ?? nil)?.ackUndo?.records ?? []
        skipped = ((try? c?.decodeIfPresent([Skip].self, forKey: .skipped)) ?? nil)?.map(\.id) ?? []
    }
}

/// One answer he read, as his card drew it (server thread-answer-ack.ts AckSeen): his message it
/// answers (`tm-...`), the reply itself (`#5 A3`, `OrgThreadItems.Name`) or a node entry's kind ("opener",
/// "description"), and its time as drawn.
struct OrgThreadAckSeen: Codable, Equatable {
    let id: String
    let at: String
    /// The words as a card drawn from the thread's list drew them (`OrgThreadItems`; nil on any other): a
    /// reply is read only while it says them.
    var words: String? = nil
    /// The same reply where it is filed too: read with it.
    var copies: [OrgThreadAckSeen] = []

    /// Every id the press names.
    var ids: [String] { [id] + copies.map(\.id) }
}

/// A value of any Encodable type, so one dictionary body can mix strings and booleans.
struct AnyEncodable: Encodable {
    private let encodeValue: (Encoder) throws -> Void
    init<T: Encodable>(_ value: T) { encodeValue = value.encode }
    func encode(to encoder: Encoder) throws { try encodeValue(encoder) }
}

/// `GET /tasks/:id/brief`: the letter and how current it is. `sections` and `rules` are for the
/// node itself and are not decoded.
struct OrgBriefReply: Decodable {
    struct Letter: Decodable, Equatable {
        /// Who wrote each part of `text`: UTF-16 offsets, contiguous over the whole text
        /// (`src/core/sessions/brief-source.ts`). `by` is "human", "agent" or "task:<id>".
        struct Source: Decodable, Equatable {
            let start: Int
            let end: Int
            let by: String
            let sessionId: String?
        }
        let text: String
        let at: String
        /// Nil from an older server or a letter stored before it: every path reads as an unknown writer.
        let textSources: [Source]?

        init(text: String, at: String, textSources: [Source]? = nil) {
            self.text = text
            self.at = at
            self.textSources = textSources
        }

        private enum CodingKeys: String, CodingKey { case text, at, textSources = "text_sources" }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            text = try c.decode(String.self, forKey: .text)
            at = try c.decode(String.self, forKey: .at)
            // A malformed list only loses the writers, never the letter.
            textSources = try? c.decodeIfPresent([Source].self, forKey: .textSources)
        }
    }
    struct Fresh: Decodable, Equatable {
        struct Moved: Decodable, Equatable {
            let id: String
            let state: String
            let words: String
        }
        let writtenAt: String
        let moved: [Moved]
        let finished: [String]
        let newAsks: [String]
        let stale: Bool
        /// The head's words after "Written …": "3 lines moved since · 1 finished".
        var words: String? = nil
    }

    let brief: Letter?
    let fresh: Fresh?

    private enum CodingKeys: String, CodingKey { case brief, fresh }
}

extension WalnutAPI {
    /// The node's open threads, then the newest closed ones (the server's order).
    ///
    /// Two small reads, never the whole file: every thread with every answer measured 1.08 MB for
    /// one VP, past what the companion carries back from the Mac (256 KB), so the companion
    /// answered from its own copy, which holds no threads, and the page read "No open threads"
    /// under a header counting four (2026-11-06). Answers come cut (`answer_max`); the closed list
    /// is the newest `closedLimit`. An older server ignores `closed`, `limit` and `answer_max`, and
    /// its whole list is filtered here.
    /// The two reads go out together (2026-12-09: one after the other, a phone far from the Mac
    /// waited for both round trips before the list showed); a closed read nobody needs (the open
    /// read counts none) is dropped.
    func orgThreads(taskId: String, closedLimit: Int = 30) async throws -> OrgThreadsRead {
        let base = "/tasks/\(escape(taskId))/threads"
        let closedPath = "\(base)?closed=1&limit=\(closedLimit)&answer_max=\(Self.closedThreadAnswerMax)"
        async let closedRead: OrgThreadsReply? = try? await OrgThreadsKnown.read(closedPath) { try await get($0) }
        let open = try await OrgThreadsKnown.read("\(base)?open=1&answer_max=\(Self.threadAnswerMax)") { try await get($0) }
        let openOnes = open.threads.filter { $0.closed == nil }
        guard (open.closed_count ?? 1) > 0 else { return OrgThreadsRead(threads: openOnes, shownCount: open.shown_count, closedCount: open.closed_count) }
        // The closed list is a fold below: when it cannot be read, the open ones still show.
        guard let closed = await closedRead else {
            return OrgThreadsRead(threads: openOnes, shownCount: open.shown_count, closedCount: open.closed_count)
        }
        return OrgThreadsRead(threads: openOnes + closed.threads.filter { $0.closed != nil }.prefix(closedLimit),
                              shownCount: open.shown_count, closedCount: open.closed_count)
    }

    /// The open threads of tasks below this one that he watches, listed above it now or not (`GET /tasks/:id/threads-watched`, additive 2026-12-29).
    func orgThreadsWatched(taskId: String) async throws -> [OrgThread] {
        let reply: OrgThreadsReply = try await get("/tasks/\(escape(taskId))/threads-watched")
        return reply.threads
    }

    /// One thread whole (`GET /tasks/:id/threads/:thread`): its Conversation after a cut list read.
    func orgThread(taskId: String, threadId: String) async throws -> OrgThread {
        struct Reply: Decodable { let thread: OrgThread }
        let reply: Reply = try await get("/tasks/\(escape(taskId))/threads/\(escape(threadId))")
        return reply.thread
    }

    /// How much of each answer he already reacted to a list read carries: a preview (the card
    /// shows only the ones he has not reacted to, which come whole). Measured on a VP's real
    /// threads: 36 open about 100 KB, the newest 30 closed about 110 KB, under the 256 KB the
    /// companion carries back.
    static let threadAnswerMax = 200
    static let closedThreadAnswerMax = 120

    /// The write, and what it answers (the thread as stored after it, its press records).
    @discardableResult
    func editOrgThread(taskId: String, threadId: String, _ edit: OrgThreadEdit) async throws -> OrgThreadWriteAnswer {
        var body = edit.body
        if edit.judgedLate, let ago = KeptWrites.trying?.ago { body["pressed_ago"] = AnyEncodable(ago) }
        return try await send("PATCH", "/tasks/\(escape(taskId))/threads/\(escape(threadId))", body: body)
    }

    /// Takes back one change an agent or Walnut made to the thread (`undoable`); 409 `undo_gone` when it can no longer.
    func undoThreadChange(taskId: String, threadId: String, _ c: OrgThread.Undoable, owner: String? = nil) async throws {
        struct Ack: Decodable {}
        var body = ["kind": c.kind, "at": c.at]
        if let other = c.thread { body["thread"] = other }
        if let owner { body["owner"] = owner }
        let _: Ack = try await send("POST", "/tasks/\(escape(taskId))/threads/\(escape(threadId))/undo", body: body)
    }

    /// Before a Follow up goes out: the message with `messageId` is his reply in this thread. The
    /// companion's relay of the words cannot carry the thread, so the Mac hears it here first
    /// (`PUT /tasks/:id/threads/:thread/follow-ups/:messageId`, additive 2026-11-10). Short: a Mac
    /// that does not answer costs his send at most this, and the words go anyway.
    func announceThreadFollowUp(taskId: String, threadId: String, messageId: String) async throws {
        struct Ack: Decodable {}
        let _: Ack = try await send(
            "PUT", "/tasks/\(escape(taskId))/threads/\(escape(threadId))/follow-ups/\(escape(messageId))",
            body: [String: AnyEncodable](), timeout: 3)
    }

    func orgBrief(taskId: String) async throws -> OrgBriefReply {
        try await get("/tasks/\(escape(taskId))/brief")
    }

    /// A Follow up: the words go into the node's chat, filed under `threadId` (an older server
    /// ignores the field and files them as it would any message).
    /// Pictures ride the same send the chat composer uses.
    /// `box`: the box of the card he typed in (threads_box_input): `threadRe` its ack id, `threadReAt`
    /// the time its Acknowledge drew (none when it drew none), `threadReplies` the one reply it draws:
    /// without it every reply under that message reads as read. Sent only to a server that says
    /// `thread-box-v1` (`ServerClientSettings.takesBox`).
    /// `press`: the question his words answer, and the option he pressed (`threadAsk`, `threadPick`), or the wording his
    /// Acknowledge closes (`threadSaw`: a server that has another answers 409 `question_changed`); an older server reads none of them.
    /// `drew`: the `drawn_to` of the card he sent from, so nothing that came after it reads.
    func sendThreadFollowUp(sessionId: String, threadId: String, text: String, images: [ImagePayload] = [], messageId: String,
                            box: OrgThreadBoxes.Ref? = nil, press: OrgThreadPress? = nil, drew: String? = nil) async throws -> SessionSendReceipt {
        struct Accepted: Decodable { let messageId: String; let queued: Bool? }
        let accepted: Accepted = try await send(
            "POST", "/sessions/\(escape(sessionId))/messages",
            body: ThreadFollowUpBody(text: text, images: images, messageId: messageId, threadId: threadId, box: box, press: press, drew: drew),
            timeout: images.isEmpty ? nil : 180,
            retrySafe: true
        )
        return sessionSendReceipt(session: sessionId, text: text, pictures: !images.isEmpty, messageId: accepted.messageId, queued: accepted.queued)
    }
    struct BoardAnswerBody: Encodable { let option: String?; let text: String?; let images: [ImagePayload]?; let pressed_ago: Int?; let threadDrewTo: String? }
    /// His answer to a choice on the Board of `owner`: an option, words, or both. `drew`: how far the thread's card he gave it on went.
    func answerBoardChoice(owner: String, choiceId: String, option: String?, text: String?, images: [ImagePayload], pressedAgo: Int? = nil, drew: String?) async throws {
        struct Taken: Decodable {}
        let _: Taken = try await send("PUT", "/tasks/\(escape(owner))/board/choices/\(escape(choiceId))",
                                      body: BoardAnswerBody(option: option, text: text, images: images.isEmpty ? nil : images, pressed_ago: pressedAgo, threadDrewTo: drew),
                                      timeout: 45)
    }
    struct ThreadFollowUpBody: Encodable {
        let text: String; let images: [ImagePayload]?; let messageId: String; let threadId: String
        let threadRe: String?; let threadReAt: String?; let threadReplies: String?
        var threadAsk: String? = nil; var threadPick: String? = nil; var threadSaw: String? = nil; var threadDrewTo: String? = nil
    }
}

extension WalnutAPI.ThreadFollowUpBody {
    init(text: String, images: [ImagePayload], messageId: String, threadId: String, box: OrgThreadBoxes.Ref?, press: OrgThreadPress?, drew: String?) {
        self.init(text: text, images: images.isEmpty ? nil : images, messageId: messageId, threadId: threadId, threadRe: box?.re, threadReAt: box?.at,
                  threadReplies: box?.reply, threadAsk: press?.ask, threadPick: press?.pick, threadSaw: press?.saw, threadDrewTo: drew)
    }
}
