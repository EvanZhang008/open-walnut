import Foundation

/// A change of his on one thread, as the phone shows it from the tap until the server answers.
enum OrgThreadChange: Equatable {
    case edit(OrgThreadEdit)
    /// His Follow up went into the node's chat: the thread is the node's move again.
    /// `ask`: the question it answers, and `reach`, what of its Request it reads with it.
    case answered(ask: String? = nil, reach: OrgThreadItems.Reach? = nil)
    /// His Follow up from one box's own field (threads_box_input): that box reads as its
    /// Acknowledge reads it (`seen`; nil: it drew none, nothing is read), nothing else on the card.
    /// `reach`: what else of that Request it reads.
    case boxFollowUp(OrgThreadAckSeen?, reach: OrgThreadItems.Reach? = nil)
    /// His Acknowledge of the question `ask`: over, with nothing chosen (`OrgDecisionAck`).
    case decisionAck(ask: String?)

    /// What it stands in place of (`OrgThreadEdit.kind`); nil: it stands beside every other.
    var kind: String? { if case .edit(let e) = self { e.kind } else { nil } }
}

/// What a thread and its node's count look like the moment he acts, before the server answers:
/// the web's `optimistic` (`web/src/components/org/useOrgThreads.ts`) and the server's
/// `threadCounts` (`src/core/org/thread-groups.ts`), ported. Pure; pinned in
/// `OrgThreadsInstantTests`.
extension OrgThreadModel {
    /// The server's clock format (`toISOString`): stamps compare as text against its own.
    static func stamp(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: date)
    }

    /// The thread after `change`, the web's `optimistic` (useOrgThreads.ts). `shown` and `counted`
    /// are set where the server's rule is known (closed, snoozed: out of his view and no number) and
    /// cleared where the phone judges it again (`shownToHim`, `countedForHim`), so the page and every
    /// count move with the card.
    static func optimistic(_ thread: OrgThread, _ change: OrgThreadChange, now: Date) -> OrgThread {
        var t = thread
        let at = stamp(now)
        // Listed for him only for a reply he had not read (threads_reply_is_card): read before `group` goes.
        let keptForReply = thread.group == "read" && thread.state != "answered"
        // The server's `group` was drawn before his move: a move that changes where the card goes
        // reads the phone's own rule until the next read brings the server's word again. A watch
        // or its place moves no card, so those keep it.
        switch change {
        case .edit(.watch), .edit(.watchAt), .edit(.watchSeen), .edit(.describe), .edit(.snoozeReply): break
        default:
            t.group = nil
            t.stands = nil
            // Its replies keep their own status: a press on one says where the card goes (`OrgThreadItems`).
            t.status5?.boxes = nil
        }
        switch change {
        case .answered(let ask, let reach):
            return afterHisFollowUp(OrgThreadItems.reading(t, ids: OrgThreadItems.besides(ask, reach, on: thread), now: at, how: "reply"))
        case .decisionAck(let ask):
            // One that stands beside the card's own moves nothing.
            return OrgThreadItems.afterDecisionAck(ask == thread.askId ? t : thread, ask: ask, now: at)
        case .boxFollowUp(let seen, let reach):
            // Server boxFollowUpOn: the box reads as its Acknowledge would; with nothing left to read
            // the card is the node's turn (his question now waits), never closed by his words.
            let seen = seen.map { [$0] } ?? []
            if let one = seen.first, OrgThreadItems.isReply(one.id) || OrgThreadItems.lists(one.id, thread) {
                t.status5 = thread.status5
                return OrgThreadItems.afterWords(t, on: reach.map { OrgThreadItems.ofRequest(t, of: one.ids, $0) } ?? one.ids, now: at)
            }
            var next = OrgThreadEntries.readingAcks(thread, seen: seen, now: at).thread
            for s in seen { next.status5?.boxes?[s.id] = OrgKeysBelow.Status.acknowledged.rawValue }
            // Nothing left for him to read: his question is the node's turn (answered, pending).
            guard next.state == "answered" || next.state == "pending",
                  OrgThreadEntries.leftToRead(next, seen: seen, now: at).entries.isEmpty else { return next }
            next.state = "working"
            next.status5?.boxes = nil
            next.updatedAt = at
            next.shown = false
            next.counted = false
            return next
        case .edit(.acknowledge):
            t.closed = .init(how: "acked", at: at, by: "human")
            t.changedAt = at
            t.updatedAt = at
            t.shown = false
            t.counted = false
        case .edit(.ackAnswer(let id, let answerAt)):
            // That one answer reads at once, the rest stay; a card with nothing left closes, as the server does.
            return OrgThreadEntries.afterAckAnswer(t, id: id, at: answerAt, now: at, keptForReply: keptForReply)
        case .edit(.ackAnswers(let seen)):
            if seen.contains(where: { $0.words != nil }) {
                t.status5 = thread.status5
                return OrgThreadItems.afterAck(t, seen: seen, now: at)
            }
            // "Acknowledge all": exactly the entries drawn read at once; a card with nothing left closes.
            return OrgThreadEntries.afterAckAnswers(t, seen: seen, now: at, keptForReply: keptForReply)
        case .edit(.ackHeld(let id, let answerAt)):
            // Those holding words read, the question still waits: the card goes back with its work.
            return OrgThreadEntries.afterAckAnswer(t, id: id, at: answerAt, now: at, held: true, keptForReply: keptForReply)
        case .edit(.watch(let on)):
            // A watch moves no clock and no count: its own group keeps it where it was.
            if on {
                // His watch keeps its place while the write is on its way (a re-read must not reorder the list).
                if watch(t) == nil { t.watched = .init(at: at, by: "human") }
                // One the task watched becomes his: what was written meanwhile is no news.
                else if t.watched?.by != "human" { t.watched?.by = "human"; t.watched?.seenAt = at }
            } else {
                t.watched = nil
                t.pinned = nil
            }
        case .edit(.watchAt(let place)):
            var w = watch(t) ?? .init(at: place, by: "human")
            w.at = place
            t.watched = w
            t.pinned = nil
        case .edit(.watchSeen):
            t.watched?.seenAt = at
        case .edit(.describe(let words)):
            t.description = words
        case .edit(.reopen):
            t.closed = nil
            // The server ends the node's done with a reopen (threads-model.ts): the ordinary answered kind again.
            t.doneAt = nil
            t.updatedAt = at
            t.shown = nil
            t.counted = nil
        case .edit(.unack):
            // His Undo is never guessed: the card is drawn as the server's answer returns it.
            return thread
        case .edit(.snoozeReply(let id, let until)):
            // The rest of the card, and where it stands, is the server's to say.
            return OrgThreadItems.snoozing(t, id: id, until: until, now: at)
        case .edit(.snooze(let until)):
            t.snoozed = nil
            if until.isEmpty {
                t.shown = nil
                t.counted = nil
            } else {
                t.snoozed = .init(until: until, at: at)
                if t.status5?.thread != nil { t.status5?.thread = "wait" }
                t.shown = false
                t.counted = false
            }
            t.updatedAt = at
        }
        return t
    }

    /// Whether it still needs him, as the server says it: his to decide or to read by the status it serves
    /// (`status5`, the web's one count, core/org/thread-sweep.ts `needs`), so the Threads tab and the head
    /// of Needs you say one number; before statuses were served, its `counted`. Pure.
    static func needsHim(_ t: OrgThread) -> Bool? {
        guard t.status5?.boxes != nil, let status = t.status5?.thread else { return t.counted }
        return status == "decide" || status == "read"
    }

    /// Whether the server counts it in the node's numbers (thread-groups.ts threadsForHim: it waits
    /// on him, a decision or a result unread): its own word where it sent one (`counted`), else, from
    /// an older server or after a change of his the phone made, the phone's rule: in his view and his
    /// to answer or read (needs or answered), or an answer he has not reacted to.
    /// `doneKinds`: the finished kind's switches; with threads_close_settled on a done thread counts for nothing.
    static func countedForHim(_ t: OrgThread, shared: Set<String>, now: Date, doneKinds: OrgThreadDoneKind.Switches = .off) -> Bool {
        if t.closed != nil || snoozedNow(t, now: now) { return false }
        if let counted = needsHim(t) { return counted }
        if OrgThreadDoneKind.finished(t, doneKinds) { return false }
        return inView(t, shared: shared, now: now, doneKinds: doneKinds)
    }

    /// The counts the server derives into the node's `user_status.threads` from these threads
    /// (thread-groups.ts threadCounts): how many wait on him, how many of those are Needs you, the
    /// watched ones among them, and the thread the row names (the newest waiting on him, else the
    /// newest watch, else the newest counted).
    static func counts(_ threads: [OrgThread], now: Date, doneKinds: OrgThreadDoneKind.Switches = .off) -> WalnutThreadCounts {
        let shared = sharedAnswers(threads)
        let lit = threads.filter { countedForHim($0, shared: shared, now: now, doneKinds: doneKinds) }
        let needs = lit.filter { $0.state == "needs" }
        let watched = lit.filter(watchedNow).sorted { (watch($0)?.at ?? "") > (watch($1)?.at ?? "") }
        let newest = { (list: [OrgThread]) in list.max { $0.updatedAt < $1.updatedAt } }
        let top = newest(needs) ?? watched.first ?? newest(lit)
        return WalnutThreadCounts(shown: lit.count, needs: needs.count, watched: watched.count,
                                  title: top?.title, id: top?.id, titleWatched: top.map(watchedNow) ?? false)
    }

    /// The node's status with the counts of the list as drawn (the web's `statusWithThreads`).
    /// Only a status the server counts Threads into is predicted (an Org node's): `counted` says
    /// so, also for a status a prediction already took every count away from.
    static func status(_ status: WalnutUserStatus?, withThreadsOf list: [OrgThread], counted: Bool,
                       now: Date, doneKinds: OrgThreadDoneKind.Switches = .off) -> WalnutUserStatus? {
        guard var s = status, counted else { return status }
        let c = counts(list, now: now, doneKinds: doneKinds)
        s.threads = c.shown > 0 ? c : nil
        return s
    }
}
