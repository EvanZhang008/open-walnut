import Foundation

/// What a card reads off its thread to know what it asks of him and which keys end that: one place, for the card as
/// it is drawn (`OrgThreadCard`) and for the page that counts what waits before its cards are drawn (`OrgLightCard`).
@MainActor
struct OrgThreadReads {
    let thread: OrgThread
    let shared: Set<String>
    let now: Date
    /// The finished kind's switches (`OrgThreadDoneKind`): its group and Done's word.
    var doneKinds = OrgThreadDoneKind.Switches(ServerClientSettings.shared.isOn)
    /// "The reply is the card" is in force (experiment threads_reply_is_card): the card draws each answer whole.
    var replyIsCard = OrgThreadEntries.inForce(ServerClientSettings.shared.isOn)

    /// The server lists no words that no reply records (`OrgThreadItems.of`).
    var unlisted = ServerClientSettings.shared.listsNoWords

    var closed: Bool { thread.closed != nil }
    /// His view lists it (the server's `shown`): an answered one reads Done, else Waiting / Snoozed.
    var inView: Bool { OrgThreadModel.inView(thread, shared: shared, now: now, doneKinds: doneKinds) }
    /// He acknowledged it and a reply came since that he has not read: the server lists it for him
    /// (`group` "read"), and it draws that reply, not the Acknowledged lines.
    var replyAfterAck: Bool {
        OrgThreadModel.isKnown(thread) && OrgThreadModel.group(thread, inView: inView, now: now, doneKinds: doneKinds) == .read
    }
    var known: Bool { OrgThreadModel.isKnown(thread) && !replyAfterAck }

    /// It waits on him: its choices, the recommended one first, and no Acknowledge, which is for a
    /// card that asks no choice.
    var waitsOnHim: Bool { thread.one_card == true && thread.state == "needs" && !closed }
    var choices: [OrgThread.Option] {
        let all = thread.options ?? []
        return all.filter { $0.recommended == true } + all.filter { $0.recommended != true }
    }
    /// The question it asks now, for what his words were begun under (`OrgThreadFollowUpDraft.lock`).
    var decisionLock: String? { waitsOnHim ? OrgKeysBelow.decisionLock(thread.ask) : nil }

    /// With the reply as the card, and the card open: a question of his still waits for its answer (the card's own
    /// Acknowledge then reads what it draws and keeps the card, as the server does).
    var owesHim: Bool {
        replyIsCard && !closed && !known && thread.askedIn == nil && OrgThreadEntries.owesHim(thread, now: now)
    }
    /// Its body is its acknowledgement, or the task that asks it: its words stand behind that.
    var bodyless: Bool { known || thread.askedIn != nil }

    /// With the reply as the card, and the card open: its unread answers each with its own key, and the questions still waiting.
    func entries() -> OrgThreadEntries.Body? {
        guard replyIsCard, !closed, !bodyless else { return nil }
        let b = OrgThreadEntries.body(thread, shared: shared, now: now)
        return b.isEmpty ? nil : b
    }

    /// `aside`: a question he put aside alone stands as itself (`OrgThreadItems.boxes`).
    func boxes(byReply: Bool, sent: [OrgThreadSent], aside: Bool = false) -> OrgThreadBoxes.Boxes? {
        let b = OrgThreadBoxes.of(thread, shared: shared, decision: waitsOnHim, now: now, bodyless: bodyless, byReply: byReply, sent: sent, aside: aside, unlisted: unlisted)
        return b.isEmpty ? nil : b
    }

    /// Nothing on it waits for him, so it asks no Acknowledge (the web's thread-card-ack.ts nothingToRead). The status the
    /// server gives the card says it, as its head does: only "Needs you" has the key. A line may say its result is in while
    /// another Request of the card is at work, and that line alone kept a key on it for good. With no status served: a
    /// finished card with no word on it he has not read.
    var nothingToRead: Bool {
        if let served = thread.status5?.thread { return ![OrgKeysBelow.Status.decide.rawValue, OrgKeysBelow.Status.read.rawValue].contains(served) }
        return OrgThreadDoneKind.finished(thread, doneKinds) && !OrgThreadDoneKind.unread(thread, shared: shared)
    }

    /// What the card's own Acknowledge sends. A card drawn from the thread's list has each unread message's own key, so
    /// with none left this one only closes the card.
    func cardAck(_ boxes: OrgThreadBoxes.Boxes?, entries: OrgThreadEntries.Body?) -> OrgThreadEntries.CardAck? {
        if boxes?.byReply == true { return owesHim ? nil : .init(edit: .acknowledge, count: 1) }
        return OrgThreadEntries.cardAck(entries, owes: owesHim)
    }

    /// The card's own Acknowledge, for words no conversation of it can read by itself. A boxed card the
    /// server lists for him to read always has a button (the one rule, 2026-12-08): with no box
    /// Acknowledge, the card's own, whatever its state. Nil: the card draws none.
    func cardAckDrawn(_ boxes: OrgThreadBoxes.Boxes?, entries: OrgThreadEntries.Body?) -> OrgThreadEntries.CardAck? {
        guard !closed, !known, !waitsOnHim, boxes?.hasAck != true, !nothingToRead,
              OrgThreadTriage.showsAcknowledge(thread) || (boxes != nil && thread.group == "read") else { return nil }
        return cardAck(boxes, entries: entries)
    }
}
