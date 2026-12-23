import Foundation

/// Pending triage, the first group of his Threads (2026-12-01, the user, in Threads only: "when i
/// type a chat, it shoud immediately show up ... we creat a thread, also shoudl have a new category,
/// Pending triage", "put it first in pending triage not in working so messe"). The web's
/// `web/src/components/org/thread-triage.ts`, rule for rule:
///
///   - a thread Walnut opened for his chat message that the turn answering it has not placed yet
///     (its `forNow` mark, fresh, nothing waiting on him, no answer and no summary since);
///   - one he acknowledged that the AI has not placed yet ("why this acked is in inprgess ... good to
///     be in triateed, and then mention it is ackoneldged"), for at most half an hour;
///   - one of those merged into another: its record stays there a minute, saying where it went
///     ("show it in the triagte place and show it for like 1 min, and show it has been merged to xxx").
///
/// The server still counts them as Working; only the drawing differs. Pure, but for the page's
/// memory of what it drew there (`seen`).
enum OrgThreadTriage {
    static let label = "Pending triage"

    /// The word a card's tag reads: Pending triage while it is drawn there (still the agent's move,
    /// Working, for every count), else its group's own word (`OrgThreadModel.stateLabel`).
    /// `doneKinds`: the finished kind's switches (`OrgThreadDoneKind`): with its own group, Done reads "Need you to read".
    static func tagLabel(_ t: OrgThread, inView: Bool, now: Date, doneKinds: OrgThreadDoneKind.Switches = .off) -> String {
        let g = OrgThreadModel.group(t, inView: inView, now: now, doneKinds: doneKinds)
        // One group for him: the card itself says which of the two it asks (`Sections.oneForHim`).
        if doneKinds.groupShown {
            if g == .needs { return OrgKeysBelow.Status.decide.word }
            if g == .read { return OrgThreadDoneKind.toReadLabel }
        }
        // Drawn for him for a reply he has not read: it still reads where the work stands, never Done
        // while the work goes on (web thread-badge.ts `stands`).
        if g == .read, let word = t.stands, let stands = OrgThreadModel.Group(rawValue: word),
           stands == .working || stands == .waiting { return stands.label }
        if g == .working, awaits(t, now: now) { return label }
        // A card that still owes him an answer, or a decision he has not made, never reads finished: with an answer for him to read it
        // is the to-review kind, whatever Done's word is now (web thread-badge.ts neverReadsDone).
        if g == .read, OrgThreadDoneKind.neverReadsDone(t) { return OrgThreadDoneKind.toReadLabel }
        return OrgThreadModel.stateLabel(t, inView: inView, now: now, doneKinds: doneKinds)
    }
    /// A `forNow` mark older than this is one no turn end cleared (web FOR_NOW_MAX_MS).
    static let forNowMax: TimeInterval = 30 * 60
    /// How long a merged record stays in Pending triage (web MERGED_SHOWN_MS).
    static let mergedShown: TimeInterval = 60

    static func awaits(_ t: OrgThread, now: Date) -> Bool {
        guard t.closed == nil, t.state != "needs", let mark = t.forNow.flatMap(WalnutTask.parseISO),
              now.timeIntervalSince(mark) < forNowMax else { return false }
        // The agent wrote its card since: it placed it, even while its long turn still runs.
        if let r = t.replyAt.flatMap(WalnutTask.parseISO), r >= mark { return false }
        return !t.messages.contains { m in m.answer.flatMap { WalnutTask.parseISO($0.at) }.map { $0 >= mark } ?? false }
    }

    /// He acknowledged it and nobody placed it yet, not long ago; a thread of a task below, or one a
    /// task already asks him, is that task's to place.
    static func ackAwaitsPlace(_ t: OrgThread, now: Date) -> Bool {
        guard t.owner == nil, t.askedIn == nil, OrgThreadModel.isKnown(t), OrgThreadModel.placedSinceAck(t) == nil,
              let at = t.ackedAt.flatMap(WalnutTask.parseISO) else { return false }
        return now.timeIntervalSince(at) < forNowMax
    }

    /// When a merged record leaves Pending triage, or nil when it is none: a thread his chat message
    /// opened, merged into another while it still waited to be placed. The thread it went into holds
    /// his message from the chat at the record's making (one filing stamps both with one time).
    static func mergeEnds(_ t: OrgThread, in list: [OrgThread]) -> Date? {
        guard t.closed != nil, let into = t.mergedInto, t.opener == nil,
              let at = WalnutTask.parseISO(into.at), let made = WalnutTask.parseISO(t.createdAt),
              at.timeIntervalSince(made) < forNowMax,
              let target = list.first(where: { $0.id == into.id }),
              target.messages.contains(where: { $0.via == "chat" && WalnutTask.parseISO($0.at) == made })
        else { return nil }
        return at.addingTimeInterval(mergedShown)
    }

    static func inPending(_ t: OrgThread, list: [OrgThread], now: Date) -> Bool {
        awaits(t, now: now) || ackAwaitsPlace(t, now: now)
            || (seen.has(t.id) && (mergeEnds(t, in: list).map { $0 > now } ?? false))
    }

    /// The next time a merged record leaves the group, so the page draws again then.
    static func nextEnd(_ list: [OrgThread], now: Date) -> Date? {
        list.filter { seen.has($0.id) }.compactMap { mergeEnds($0, in: list) }.filter { $0 > now }.min()
    }

    /// The threads a page drew in Pending triage, and when: a merged record keeps that place only
    /// for one that was there (a thread he split out himself and the agent merged back never was).
    /// Memory of this run of the app, never stored.
    final class Seen: @unchecked Sendable {
        private let lock = NSLock()
        private var at: [String: Date] = [:]

        func note(_ ids: [String], now: Date = Date()) {
            lock.lock(); defer { lock.unlock() }
            for id in ids { at[id] = now }
            at = at.filter { now.timeIntervalSince($0.value) <= OrgThreadTriage.forNowMax }
        }

        func has(_ id: String) -> Bool {
            lock.lock(); defer { lock.unlock() }
            return at[id] != nil
        }

        /// Test seam.
        func reset() { lock.lock(); at = [:]; lock.unlock() }
    }

    static let seen = Seen()

    /// Acknowledge is on this card: open, and its result is in (or it waits on him, where its ask row
    /// is off). A card still on its way (Pending triage, Working, Waiting, the AI deciding after his
    /// Acknowledge) has only Follow up (2026-12-01, the user: "if it is imporgress why it has ack? it
    /// shoudl only has follow up right"; the web's thread-card-actions.ts showsAcknowledge).
    static func showsAcknowledge(_ t: OrgThread) -> Bool {
        t.closed == nil && (t.state == "answered" || t.state == "needs")
    }
}
