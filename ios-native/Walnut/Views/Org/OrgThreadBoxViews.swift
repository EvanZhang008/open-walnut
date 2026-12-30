import SwiftUI

/// A thread card's body as a stack of boxes (experiment `threads_card_boxes`; the web's
/// `thread-card-boxes.tsx`). On a light grey ground, oldest first, one box per follow-up of his:
/// his words as the chat's own grey bubble on the right, the answer whole under it, its time, and
/// at the bottom right its own Acknowledge. No number, no "You asked", no "Follow up" tag, nothing
/// folded and nothing scrolling inside. Under the boxes one "Earlier · N" row opens what he already
/// read, with no Acknowledge; opening it marks nothing read. While it holds words he has not read (the
/// earlier note a newer summary replaced), the row carries the one unread dot after its count, and
/// that entry its head line (2026-12-06: one thing is one box). Which boxes is `OrgThreadBoxes`.
struct OrgThreadBoxStack: View {
    @Environment(\.orgAckStayed) private var stayed
    @Environment(\.orgAckRestoreFocus) private var restoreFocus
    let thread: OrgThread
    let boxes: OrgThreadBoxes.Boxes
    let name: String
    let now: Date
    let busy: Bool
    var taskOf: (String) -> (title: String, working: Bool)? = { _ in nil }
    let onEdit: (OrgThreadEdit) -> Void
    /// A box's words came cut by the list read: read the thread whole.
    var onWhole: () async -> Void = {}
    /// A decision's choices, drawn in its box.
    var choices: AnyView? = nil
    /// The words a session writes for this thread now (threads_card_stream): in the answer slot of
    /// the box of his message they answer, else a box of their own at the end (`OrgCardStream.liveSlot`).
    var live: OrgCardStreamLive.BoxLive? = nil
    /// The ack ids of the boxes greyed after his Acknowledge of each alone (`OrgAckStay`), those
    /// fading as the list's timer ends.
    var stayedBoxes: Set<String> = []
    var fadingBoxes: Set<String> = []
    /// The greyed boxes his Follow up from their own field read: they say "Replied".
    var followedBoxes: Set<String> = []
    /// His choice on the decision is held greyed (`OrgAckStay.Stays.choose`): what he chose, drawn
    /// where the decision's choices were, their room kept.
    var choseWord: String? = nil
    /// Each live box's own Follow up field (threads_box_input), built by the card: the box, whether
    /// it stands greyed (drawn, inert), a new focus request, and what to call once a send was taken.
    /// Nil: the card keeps its one field.
    var field: ((OrgThreadBoxes.Box, _ greyed: Bool, _ focus: Int, _ send: @escaping (OrgThreadBoxSend) -> Void) -> AnyView)? = nil

    /// The keys of each conversation at its bottom (threads_keys_below, `OrgKeysBelow`). Nil: as before.
    var below: OrgBoxBelow? = nil
    /// The messages of his he wrote here this visit: drawn whole as he sent them, so they stay so.
    var wrote: [String] = []

    @Environment(\.orgDrawnOpen) private var drawnOpen
    @Environment(\.orgCardWindow) private var cardWindow
    @Environment(\.orgCardWindowKey) private var windowKey
    /// What a conversation's height comes from: its words, whether it is drawn as read or as a line, its heading
    /// and what his replies in it name.
    private struct Drawn: Equatable {
        let row: OrgThreadBoxes.Box; let read: Bool; let line: Bool; let plain: Bool; let place: OrgThreadHeadings.Place?; let replyTo: [String: String]; let fieldHere: Bool; let last: Bool
    }
    @State private var earlierOpen = false
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgFeedRow) private var row
    /// The lines of messages he is done with that he opened (`OrgBoxRow.run`).
    @OrgOpened private var his
    /// The box Acknowledge the reader's focus is on, by box key: after he greys one box alone it goes
    /// to the card's next box Acknowledge (its own is hidden, which would drop it to the page top).
    @AccessibilityFocusState private var keyFocus: String?
    /// Focus requests for the box fields, by box key (`ReplyBox.focusRequest`).
    @State private var fieldFocus: [String: Int] = [:]
    /// After a send from a box's field: the boxes the card had then, the box he typed in, and how
    /// long his new question's box is waited for (web KEEP_FIELD_MS).
    @State private var afterSend: (before: Set<String>, typed: String, until: Date)?
    /// Bumped by a taken send: the focus is placed on the next draw, from the boxes drawn then
    /// (the send's closure holds the boxes of its own draw, which may lack his new question's).
    @State private var afterSendCount = 0
    /// The conversations drawn in place, by time. With its keys at the bottom that is every one of them.
    private var openList: [OrgThreadBoxes.Box] {
        [boxes.decision].compactMap { $0 } + (below == nil ? boxes.open : OrgBoxRow.byTime(boxes.open, earlier: boxes.earlier))
    }

    /// What is drawn, in order: every conversation in its place, those he is done with side by side as
    /// one line (an acknowledged conversation is folded, never removed from the card). One he
    /// has not read is never in a line, and what was drawn whole stays whole (`OrgDrawnOpen`). Then the
    /// live words' own box when they have one, keyed by his message they answer, as the stored answer's
    /// box will be, so the same row draws that answer when it comes (the web's liveSlotOf).
    private func rows(_ slot: OrgCardStream.Slot?, _ inPlace: OrgDrawnOpen.Boxes?) -> [OrgBoxRow] {
        var out = placed(inPlace)
        if case .own(let key, let messages)? = slot {
            var own = OrgThreadBoxes.Box(key: key, kind: .answer, messages: messages, text: nil, at: "")
            own.picked = OrgThreadItems.picks(thread).intersection(messages.map(\.id))
            out.append(.one(own, read: false))
        }
        return out
    }

    private func placed(_ inPlace: OrgDrawnOpen.Boxes?) -> [OrgBoxRow] {
        let behind = Set(boxes.earlier.map(\.key))
        return OrgBoxRow.rows(openList, read: { behind.contains($0.key) }) { b in
            guard let inPlace, b.kind != .decision, !b.unread else { return false }
            if behind.contains(b.key) { return !inPlace.shown.contains(b.key) || inPlace.lines.contains(b.key) }
            return inPlace.lines.contains(b.key) && status(b) == .acknowledged
        }
    }

    /// The conversations whose words are on his page: every one but those in a line he has not opened.
    private var onScreen: [OrgThreadBoxes.Box] {
        guard below != nil else { return openList + (earlierOpen ? boxes.earlier : []) }
        return placed(inPlace).flatMap { r -> [OrgThreadBoxes.Box] in
            switch r {
            case .one(let b, _): return [b]
            case .run(let run): return his.isOpen(run.map(\.key)) ? run : []
            }
        }
    }

    /// The boxes that are of no Request (`OrgThreadHeadings.plain`), by key.
    private var plain: Set<String> {
        guard below != nil, case let requests = OrgThreadHeadings.requests(of: thread), !requests.isEmpty else { return [] }
        return Set((openList + boxes.earlier).filter { OrgThreadHeadings.plain($0, in: requests) }.map(\.key))
    }

    /// Where each box drawn in `rows` stands among his Requests, for its heading (`OrgThreadHeadings`).
    private func places(_ rows: [OrgBoxRow]) -> [String: OrgThreadHeadings.Place] {
        guard below != nil, case let requests = OrgThreadHeadings.requests(of: thread), !requests.isEmpty else { return [:] }
        return OrgThreadHeadings.places(card: thread.title, line: OrgThreadEntries.latestLine(thread), rows.flatMap { r -> [OrgThreadBoxes.Box] in
            switch r {
            case .one(let b, _): return [b]
            case .run(let run): return his.isOpen(run.map(\.key)) ? run : []
            }
        }, in: requests)
    }

    /// The boxes standing open that hold an input box at their bottom (`OrgThreadHeadings.fields`), and the one right
    /// over the card's own field where that takes the same words.
    private func fields(_ rows: [OrgBoxRow], _ inPlace: OrgDrawnOpen.Boxes?) -> (at: Set<String>, under: String?) {
        guard let below, below.canReply else { return ([], nil) }
        let whole = rows.compactMap { r -> OrgThreadBoxes.Box? in
            guard case .one(let b, _) = r else { return nil }
            let line = (inPlace?.lines.contains(b.key) ?? true) && b.over == nil && status(b).map { OrgKeysBelow.quiet(b, status: $0) } == true
            return line && !stayedBoxes.contains(OrgAckStay.stayKey(b)) ? nil : b
        }
        return (OrgThreadHeadings.fields(whole, in: OrgThreadHeadings.requests(of: thread), cardField: below.cardField),
                below.cardField == whole.last?.key ? below.cardField : nil)
    }

    private func status(_ b: OrgThreadBoxes.Box) -> OrgKeysBelow.Status? {
        guard let below else { return nil }
        return OrgKeysBelow.status(b, earlier: boxes.earlier.contains { $0.key == b.key }, closed: below.closed,
                                   served: thread.status5?.boxes, finished: thread.status5?.thread == "done")
    }

    private var inPlace: OrgDrawnOpen.Boxes? {
        guard below != nil else { return nil }
        let quiet = boxes.open.filter { b in
            !stayed && !stayedBoxes.contains(OrgAckStay.stayKey(b)) && status(b).map { OrgKeysBelow.quiet(b, status: $0) } == true
        }
        return drawnOpen.draw(thread.id, open: ([boxes.decision].compactMap { $0 } + boxes.open).map(\.key) + wrote, quiet: Set(quiet.map(\.key)))
    }

    /// Words the list read cut are drawn (open, or behind an opened Earlier), or one sits beside an update.
    private var wantsWhole: Bool {
        onScreen.contains(where: \.cut) || boxes.clippedBesideUpdate
    }

    /// Where the live words go: every box on screen is `shown` (the decision, the open ones, Earlier when open).
    private var liveSlot: OrgCardStream.Slot? {
        guard let live else { return nil }
        return OrgCardStream.liveSlot(open: boxes.open, shown: onScreen, his: live.his)
    }

    /// The live words when `row` is the box they answer, or their own box.
    private func liveIn(_ row: OrgThreadBoxes.Box, _ slot: OrgCardStream.Slot?) -> OrgCardStreamLive.BoxLive? {
        switch slot {
        case .box(let b)? where b.key == row.key: return live
        // Its own box: no box on screen holds his message (liveSlot), so no other row has its key.
        case .own(let key, _)? where key == row.key: return live
        default: return nil
        }
    }

    /// The ack id of the box `key` (`orgAckRestoreFocus`) names on card `thread`, nil for another card. Pure.
    static func restoredBox(_ key: String, thread: String) -> String? {
        let parts = key.split(separator: "\n", maxSplits: 1).map(String.init)
        guard parts.count == 2, parts[0] == thread, let hash = parts[1].lastIndex(of: "#") else { return nil }
        return String(parts[1][..<hash])
    }

    /// A box greyed alone (`pressed`, its stay key; the decision box greyed by his choice among them,
    /// its options hidden): the box whose Acknowledge the reader's focus goes to, the next one on the
    /// card he can still acknowledge, else the first (web focusOnward). Nil: none left. Pure.
    static func focusAfterGrey(_ list: [OrgThreadBoxes.Box], pressed: String, greyed: Set<String>) -> String? {
        guard let at = list.firstIndex(where: { OrgAckStay.stayKey($0) == pressed }) else { return nil }
        let open = { (b: OrgThreadBoxes.Box) in b.ack.map { !greyed.contains($0.id) } == true && OrgThreadBoxes.ackEdit(b) != nil }
        return (list[(at + 1)...].first(where: open) ?? list[..<at].first(where: open))?.key
    }

    /// The Earlier row's name for a screen reader: its count, and how many he has not read (the web's earlierName).
    static func earlierName(_ n: Int, unread: Int) -> String {
        "Earlier, \(n) \(n == 1 ? "entry" : "entries")" + (unread > 0 ? ", \(unread) unread" : "")
    }

    /// The keys of the live boxes that draw their own field (`OrgThreadBoxes.inputBoxes`).
    private var inputKeys: [String] { field == nil ? [] : OrgThreadBoxes.inputBoxes(boxes).map(\.key) }

    /// Box `b`'s own field, when it draws one: the card builds it, greyed with the box or card.
    private func fieldOf(_ b: OrgThreadBoxes.Box) -> ((Bool) -> AnyView)? {
        guard let field, inputKeys.contains(b.key) else { return nil }
        let key = b.key
        return { greyed in
            field(b, greyed, fieldFocus[key] ?? 0, { phase in if case .taken = phase { sent(from: key) } })
        }
    }

    /// The choices of the decision box: under it, or with its keys at the bottom inside it, above its last row.
    private func choicesOf(_ b: OrgThreadBoxes.Box) -> AnyView? {
        guard b.kind == .decision, let choices else { return nil }
        // Answered, with its keys at its bottom: they stay, the one he took marked (OrgChoiceAnswered).
        if below != nil, choseWord != nil { return choices }
        // A decision box greyed alone: its choices take no touch either.
        return AnyView(choices.modifier(OrgAckStayHidden())
            .environment(\.orgAckStayed, stayed || stayedBoxes.contains(OrgAckStay.stayKey(b)))
            .overlay(alignment: .topLeading) { if let choseWord { OrgChoseHere(word: choseWord) } })
    }

    /// A conversation he has read, behind Earlier.
    private func readRow(_ b: OrgThreadBoxes.Box) -> some View {
        OrgThreadBoxRow(thread: thread, box: b, name: name, now: now, busy: busy, earlier: true, taskOf: taskOf, onEdit: onEdit,
                        below: below, carried: carriedAck(b))
    }

    /// The Acknowledge that reads the carried earlier note: the newest summary's, which reads both (web readsWithOf).
    private func carriedAck(_ b: OrgThreadBoxes.Box) -> OrgThreadAckSeen? {
        guard below != nil, b.unread, b.key == OrgThreadBoxes.noteKey, let ack = boxes.open.first(where: { $0.key == "description" })?.ack,
              !stayedBoxes.contains(ack.id) else { return nil }
        return ack
    }

    /// A send from box `typed`'s field was taken: the focus goes to his new question's box once it
    /// is drawn, else stays in his own box while it still takes words, else nowhere (never a button,
    /// never another box's field). `before`: the boxes of the draw he sent from. The list is read once more first.
    private func sent(from typed: String) {
        afterSend = (Set(openList.map(\.key)), typed, Date().addingTimeInterval(5))
        afterSendCount += 1
    }

    private func placeFieldFocus() {
        guard let a = afterSend else { return }
        guard Date() < a.until else { afterSend = nil; return }
        let live = OrgThreadBoxes.inputBoxes(boxes).filter { !stayed && !stayedBoxes.contains($0.ack?.id ?? "\u{0}") }.map(\.key)
        guard let target = OrgThreadBoxes.fieldAfterWords(live, before: a.before, typed: a.typed) else { return }
        fieldFocus[target, default: 0] += 1
        // His new question's box has it: the wait is over.
        if !a.before.contains(target) { afterSend = nil }
    }

    /// What each reply of his in `b` answers, by its id, where that does not stand right over it.
    private func replyTo(_ b: OrgThreadBoxes.Box) -> [String: String] {
        guard below != nil, b.messages.contains(where: { $0.re != nil || $0.replyTo != nil }) else { return [:] }
        let list = openList, folded = Set(list.map(\.key)).subtracting(onScreen.map(\.key))
        return b.messages.reduce(into: [:]) { out, m in out[m.id] = OrgKeysBelow.repliesTo(m, in: thread, drawn: list, folded: folded) }
    }

    /// One conversation. `read`: behind Earlier before its keys were at the bottom. `line`: one line till he opens it.
    @ViewBuilder
    private func conversation(_ b: OrgThreadBoxes.Box, read: Bool, line: Bool, slot: OrgCardStream.Slot?, plain: Bool, place: OrgThreadHeadings.Place?, fieldHere: Bool = false, last: Bool = false) -> some View {
        let live = liveIn(b, slot), replyTo = replyTo(b)
        if live != nil || !b.onlyPicked {
            // Its views only while it is near his screen (`OrgCardWindow`).
            OrgWindowed(window: cardWindow, key: "\(windowKey)\n\(b.key)", thread: thread.id, shows: Drawn(row: b, read: read, line: line, plain: plain, place: place, replyTo: replyTo, fieldHere: fieldHere, last: last),
                        held: live != nil, identifier: "org.thread.box.\(b.kind.rawValue)", card: windowKey) {
                OrgThreadBoxRow(thread: thread, box: b.drawn, name: name, now: now, busy: busy, earlier: read, taskOf: taskOf, onEdit: onEdit,
                                live: live, focus: $keyFocus, field: fieldOf(b), below: below, choices: below == nil ? nil : choicesOf(b),
                                choseWord: choseWord, carried: read ? carriedAck(b) : nil, asLine: line, plain: plain, place: place, replyTo: replyTo, fieldHere: fieldHere, underCardField: last)
                    // The decision box greys under its own key (his choice), every other box under its Acknowledge's.
                    .modifier(OrgAckStayBoxLook(on: stayedBoxes.contains(OrgAckStay.stayKey(b)), fading: fadingBoxes.contains(OrgAckStay.stayKey(b)),
                                                followed: followedBoxes.contains(OrgAckStay.stayKey(b))))
            }
        }
        if below == nil, let c = choicesOf(b) { c }
    }

    /// Messages he is done with, side by side: an arrow and "Acknowledged", no number (the user, 2026-12-29), opened and folded where it stands.
    /// Words he left under one of them open it.
    private func runLine(_ run: [OrgThreadBoxes.Box]) -> some View {
        let keys = run.map(\.key), open = his.isOpen(keys)
        return Button {
            list?.hold(card: row)
            withAnimation(.snappy) { his.set(keys, open: !open) }
        } label: {
            OrgFoldLabel(words: OrgStatusWords.acknowledged, open: open)
                .frame(maxWidth: .infinity, alignment: .leading)
                .walnutTouchTarget()
                // In line with the card's title and its Description.
                .padding(.horizontal, 4)
        }
        .buttonStyle(.plain)
        .accessibilityHint(open ? "Folds these messages" : "Shows these messages")
        .accessibilityIdentifier("org.thread.boxes.earlier")
        // Where these messages are while they are folded (`OrgListPlace`).
        .onGeometryChange(for: OrgCardWindow.Line.self) { .init(keys: keys, frame: $0.frame(in: .named(OrgThreadFeedHold.space))) } action: {
            cardWindow?.laidOut(line: keys[0], card: windowKey, $0)
        }
        .onDisappear { cardWindow?.laidOut(line: keys[0], card: windowKey, nil) }
        .background {
            if let below, !open {
                ForEach(run) { b in OrgDraftWatch(keys: [below.draftKey(b)]) { if $0 { his.set(keys, open: true) } } }
            }
        }
    }

    var body: some View {
        let _ = OrgThreadsPerf.count(.boxStack)
        let slot = liveSlot
        let inPlace = inPlace
        VStack(alignment: .leading, spacing: 8) {
            let rows = rows(slot, inPlace)
            let places = places(rows), plain = plain, fields = fields(rows, inPlace)
            ForEach(rows) { r in
                switch r {
                case .one(let b, let read):
                    conversation(b, read: read, line: inPlace?.lines.contains(b.key) ?? true, slot: slot, plain: plain.contains(b.key), place: places[b.key], fieldHere: fields.at.contains(b.key), last: fields.under == b.key)
                case .run(let run):
                    runLine(run)
                    if his.isOpen(run.map(\.key)) {
                        ForEach(run) { conversation($0, read: true, line: false, slot: slot, plain: plain.contains($0.key), place: places[$0.key]) }
                    }
                }
            }
            // What Earlier holds that he has not read (the carried earlier note while its summary is unread).
            let fresh = boxes.earlierNew
            if below == nil, !boxes.earlier.isEmpty {
                Button {
                    list?.hold(card: row)
                    withAnimation(.snappy) { earlierOpen.toggle() }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: earlierOpen ? "chevron.down" : "chevron.right")
                            .font(.caption2.weight(.semibold))
                        Text("Earlier \u{00B7} \(boxes.earlier.count)")
                        // One signal per thing: folded, the row's dot; open, only the entry's.
                        if fresh > 0 && !earlierOpen { OrgUnreadDot().accessibilityHidden(true) }
                    }
                    .font(.footnote)
                    .foregroundStyle(Theme.tint)
                    .frame(minHeight: 32)
                    .walnutTouchTarget()
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Self.earlierName(boxes.earlier.count, unread: fresh))
                .accessibilityIdentifier("org.thread.boxes.earlier")
                .modifier(OrgAckStayInert())
                if earlierOpen {
                    ForEach(boxes.earlier) { readRow($0) }
                }
            }
        }
        .padding(below == nil ? 8 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Keys at the bottom: the card itself is the ground (`OrgKeysBelowLook.card`).
        // The light grey ground groups one thread's boxes (the design's one addition); on a card
        // greyed after his Acknowledge (`OrgAckStay`) the card's own ground shows through.
        .background(stayed || below != nil ? Color.clear : Color(uiColor: .systemGroupedBackground),
                    in: RoundedRectangle(cornerRadius: Theme.Radius.md + 2, style: .continuous))
        .onChange(of: inputKeys) { _, _ in placeFieldFocus() }
        .onChange(of: afterSendCount) { _, _ in placeFieldFocus() }
        // His Undo put a box of this card back live: the focus goes to its Acknowledge.
        .onChange(of: restoreFocus) { _, key in
            guard let key, let box = Self.restoredBox(key, thread: thread.id),
                  let row = openList.first(where: { $0.ack?.id == box }) else { return }
            keyFocus = row.key
        }
        .onChange(of: stayedBoxes) { old, new in
            // Not for one his Follow up greyed: the focus stays in a field (a second tap must not
            // acknowledge a box he may not have read).
            guard let pressed = new.subtracting(old).first, !followedBoxes.contains(pressed),
                  let next = Self.focusAfterGrey(openList, pressed: pressed, greyed: new) else { return }
            keyFocus = next
        }
        // Words cut by the list read (an answer he reacted to, holding words): the thread whole, so
        // every box shows every word and one reply is matched whole. Once more a moment later, for a
        // read a newer list read superseded (the store drops a whole read older than a list read).
        .modifier(OrgWholeWords(thread: thread, wants: wantsWhole, onWhole: onWhole))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.boxes")
    }
}

/// The time of a box: the clock today, else the day and the clock.
func orgBoxClock(_ at: String?, now: Date) -> String {
    guard let at, let d = WalnutTask.parseISO(at) else { return "" }
    let time = d.formatted(date: .omitted, time: .shortened)
    return Calendar.current.isDate(d, inSameDayAs: now) ? time : "\(d.formatted(.dateTime.month(.abbreviated).day())), \(time)"
}

/// One box: a head on the node's own words, his bubbles, the answer whole, who has it, the summary
/// it replaced, and its last line (time, its own Acknowledge).
struct OrgThreadBoxRow: View {
    @Environment(\.orgAckStayed) private var stayed
    @Environment(\.orgAckSnoozed) private var snoozed
    @Environment(\.orgAckStayedBox) private var boxStayed
    @Environment(\.orgAckFollowedBox) private var boxFollowed
    @Environment(\.orgAckUndoBoxes) private var undoBoxes
    @Environment(\.orgAckUndo) private var undo
    @Environment(\.orgDecisionAck) private var decisionAck
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgFeedRow) private var row
    @Environment(\.colorScheme) private var colorScheme
    let thread: OrgThread
    let box: OrgThreadBoxes.Box
    let name: String
    let now: Date
    let busy: Bool
    /// Behind Earlier: white, no Acknowledge, no "No answer yet".
    let earlier: Bool
    let taskOf: (String) -> (title: String, working: Bool)?
    let onEdit: (OrgThreadEdit) -> Void
    /// The words being written in this box's answer slot (threads_card_stream), in place of its text.
    var live: OrgCardStreamLive.BoxLive? = nil
    /// The reader's focus among the card's box Acknowledges (`OrgThreadBoxStack`).
    var focus: AccessibilityFocusState<String?>.Binding? = nil
    /// Its own Follow up field (threads_box_input), drawn above its foot: given whether it stands greyed.
    var field: ((Bool) -> AnyView)? = nil
    /// Its keys at its bottom (threads_keys_below); its choices then sit above them.
    var below: OrgBoxBelow? = nil
    var choices: AnyView? = nil
    /// What he answered its decision with, while that stands.
    var choseWord: String? = nil
    /// Behind Earlier: the Acknowledge of another box that reads this one too.
    var carried: OrgThreadAckSeen? = nil
    /// With nothing for him it is one line till he opens it. False: it was drawn whole, and stays so (`OrgDrawnOpen`).
    var asLine = true
    /// It is of no Request: a message with no frame and no title.
    var plain = false
    /// The headings of his Requests in it. Nil: it is of none the server named.
    var place: OrgThreadHeadings.Place? = nil
    /// What each reply of his in it answers, by its id, where that has to be said (`OrgKeysBelow.repliesTo`).
    var replyTo: [String: String] = [:]
    /// It is the last of its Request: its input box stands at its bottom with nothing to press first (`OrgBoxFieldRow`).
    var fieldHere = false
    /// The card's own field stands right under it and takes the same words.
    var underCardField = false

    @State private var ackRoom = OrgAckRoom()
    /// The field under it is open; its focus requests; a send of it was taken (it closes once its words are gone).
    @State private var replyOpen = false
    /// Which of its two rows the open field stands in, as it was opened: a newer message under his, or a question that
    /// comes, must not draw the field he types in anew (the keyboard would go).
    @State private var openedInRow = false
    @State private var replyFocus = 0
    @State private var replyTaken = false
    @State private var replyHolds = false
    @State private var shownAt: Date?
    @State private var visible = false
    /// He opened its one line.
    @OrgOpened private var his
    private var opened: Bool { his.isOpen([box.key]) }
    /// Its answer was written while he had it open: it stays as it came.
    @State private var sawLive = false

    /// What a box with none of his words above it is, where that is more than one more message of its Request: a card
    /// is Requests and their messages, and no other kind of thing is named on it. The page's AI by that word: its name is the page's own.
    private var label: String? {
        switch box.kind {
        // A summary a newer one replaced: never a part of another box.
        case .update where box.history: return "AI\u{2019}s earlier message"
        // A question he answered keeps the name it was asked under.
        case .update where question != nil: return "AI asks"
        case .opener: return OrgThreadModel.openedThis(thread.opener, by: name)
        case .decision where box.messages.isEmpty: return "AI asks"
        default: return nil
        }
    }

    private var source: LinkSource {
        if box.history { return OrgThreadModel.summarySource(thread) }
        if box.kind == .opener, let o = thread.opener { return OrgThreadModel.openerSource(o) }
        if let a = box.answer { return OrgThreadModel.answerSource(a) }
        return OrgThreadModel.summarySource(thread)
    }

    /// The holding words were in his sight long enough to read: their read mark (their Acknowledge's write).
    private func markSeen() {
        guard let at = shownAt else { return }
        shownAt = nil
        guard let edit = OrgThreadBoxes.seenEdit(box), Date().timeIntervalSince(at) * 1000 >= OrgThreadEntries.readMs(box.text) else { return }
        onEdit(edit)
    }

    /// It is drawn as one line: nothing in it waits for him, and he neither opened it nor left words in its Reply.
    private var line: Bool {
        guard let below, live == nil, !opened, !replyOpen, !replyHolds else { return false }
        return couldBeLine(below)
    }
    /// He is done with it: grey wherever it is drawn whole, so what he pressed never turns white again when
    /// the agent's next message ends the press's own hold (`OrgAckStay`), and grey means one thing.
    private var handled: Bool { below.map { status($0) == .acknowledged } == true && live == nil && !snoozed && !line }

    /// Never the one he just acknowledged: it greys where it stands. Nor one that says why it asks no more: nothing else
    /// on the card tells him.
    private func couldBeLine(_ k: OrgBoxBelow) -> Bool { asLine && !boxStayed && box.over == nil && OrgKeysBelow.quiet(box, status: status(k)) }

    /// The box's last line: none on a decision, and none under live words no longer being written
    /// (they wait a moment for the stored answer, which brings its own).
    private var showsFoot: Bool { box.kind != .decision && (live?.writing ?? true) }

    /// Its foot says it waits for its answer (no words of the node's on it to read yet).
    private var noAnswer: Bool { live == nil && foot.hasPrefix(OrgThreadBoxes.noAnswerWords) }

    private var foot: String {
        if let live { return live.writing ? "Writing\u{2026}" : "" }
        return OrgThreadBoxes.foot(box, earlier: earlier, state: thread.state, word: below != nil) { orgBoxClock($0, now: now) }
    }

    var body: some View {
        let _ = OrgThreadsPerf.count(.boxRow)
        VStack(alignment: .leading, spacing: below == nil ? 6 : 8) {
            if let below { if line { lineBody(below) } else { belowBody(below) } } else { plainBody }
        }
        .modifier(OrgAckStayInk(on: stayed || handled))
        .padding(.horizontal, below == nil ? 10 : plain && !stayed && !handled ? 0 : 12)
        .padding(.vertical, below == nil ? 10 : line ? 0 : 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .coordinateSpace(.named(OrgPins.boxSpace))
        // Greyed card (`OrgAckStay`): the box transparent, only its faint line left; with its keys at
        // the bottom it keeps its ground, greyed, so it still stands off the card.
        .background {
            let shape = RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous)
            if line || (plain && !stayed && !handled) {
                Color.clear
            } else if below != nil {
                shape.fill(OrgKeysBelowLook.box)
                if stayed || handled { shape.fill(Color.primary.opacity(OrgAckStayLook.ground(colorScheme))) }
            } else {
                shape.fill(stayed ? Color.clear : Color(uiColor: .secondarySystemGroupedBackground))
            }
        }
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous).strokeBorder(Color.primary.opacity(line || plain ? 0 : 0.08), lineWidth: 1))
        .background {
            if let below, below.canReply { replyWatch(below) }
        }
        // Holding words for him: seen once on his screen (half of it in the scroll view's sight, not
        // merely laid out) for as long as reading them takes, written when it leaves his sight.
        .onScrollVisibilityChange(threshold: 0.5) { on in
            visible = on
            if on { if !earlier, wordsShown, box.seen != nil { shownAt = Date() } } else { markSeen() }
        }
        .onChange(of: box.seen) { _, seen in
            // Holding words that came while the box was in sight count from now.
            if visible, !earlier, wordsShown, seen != nil, shownAt == nil { shownAt = Date() }
        }
        .onChange(of: live != nil, initial: true) { _, on in if on { sawLive = true } }
        .onChange(of: wordsShown) { _, shown in
            // Live words cover the holding words: their reading time stops, nothing written (folded, he
            // had them till now). When they show again in sight, it counts from now.
            if !shown { if live == nil { markSeen() }; shownAt = nil } else if visible, !earlier, box.seen != nil { shownAt = Date() }
        }
        .onDisappear { markSeen() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(box.history ? "org.thread.box.history" : "org.thread.box.\(box.kind.rawValue)")
    }

    /// Its own words are on screen when it is: not covered by live ones, nor folded to a line.
    private var wordsShown: Bool { live == nil && !line }

    @ViewBuilder
    private var headLine: some View {
        if label != nil || box.unread {
            HStack(spacing: 6) {
                if let label {
                    Text(label)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("org.thread.box.head")
                }
                // Not read yet (the carried note while its summary is unread): the one unread dot.
                if box.unread {
                    OrgUnreadDot()
                        .accessibilityLabel("Not read yet")
                        .accessibilityIdentifier("org.thread.box.unread")
                }
            }
        }
    }

    /// Its title, and its answer without the line that became it. Live words are drawn as they come.
    private var titled: OrgThreadRequestTitle.Drawn { OrgThreadRequestTitle.of(box, whole: sawLive || live != nil, place: place) }

    /// The answer (or the words being written), and who has his request.
    @ViewBuilder
    private var words: some View {
        if let live {
            OrgCardLiveWords(slot: live.slot, sid: live.sid)
        } else if let text = below == nil ? box.text : titled.text, !text.isEmpty {
            LetterMarkdownBody(markdown: TimelineTurnMarker.strip(MessageAboutTag.strip(text), listHidden: ServerClientSettings.shared.listHidden))
                .linked(from: source)
                .markdownBodyFont(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("org.thread.box.text")
        }
        if let over = box.over {
            Text(MarkdownParser.inline(over)).font(.footnote).foregroundStyle(Theme.secondaryOnCard)
                .frame(maxWidth: .infinity, alignment: .leading)
                .handlingFilePathLinks()
                .accessibilityIdentifier("org.thread.box.over")
        }
        if let ids = box.handedTo, !ids.isEmpty {
            Text(MarkdownParser.inline("Handed to \(ids.map { taskOf($0)?.title ?? $0 }.joined(separator: ", "))"))
                .font(.caption)
                .foregroundStyle(.secondary)
                .handlingFilePathLinks()
                .accessibilityIdentifier("org.thread.box.handed")
        }
    }

    // MARK: - Its keys at its bottom (threads_keys_below)

    /// What its Acknowledge reads now: its own, or the one that reads it too. None once greyed.
    private var readable: OrgThreadAckSeen? { stayed || boxStayed ? nil : earlier ? carried : box.ack }

    /// Its first words and its status on one line.
    private func lineBody(_ k: OrgBoxBelow) -> some View {
        let words = OrgKeysBelow.firstWords(titled.title ?? box.messages.first?.text ?? question ?? box.text ?? "", 40)
        return OrgFoldedConversation(words: words.isEmpty ? label ?? "A picture" : words) {
            show(true)
        } status: {
            belowStatus(k, timed: false)
        }
    }

    private func show(_ whole: Bool) {
        list?.hold(card: row)
        withAnimation(.snappy) { his.set([box.key], open: whole) }
    }

    /// Follows the words he left in its Reply.
    private func replyWatch(_ k: OrgBoxBelow) -> some View {
        OrgDraftWatch(keys: [k.draftKey(box)]) { holds in
            replyHolds = holds
            // Words kept from before (or handed back unsent) show their field again; a sent one closes.
            let open = holds || (replyOpen && !replyTaken)
            if open, !replyOpen { openedInRow = standsField(k) }
            replyOpen = open
            if !holds { replyTaken = false; k.holds(box, false) }
            // Open and empty, it is held for what is asked now: words he speaks count from the press.
            if open { k.holds(box, true) }
        }
    }

    /// What his question is called, and one line about it.
    @ViewBuilder
    private func heading(_ title: String?, about: String?) -> some View {
        if title != nil || about != nil {
            VStack(alignment: .leading, spacing: 2) {
                if let title {
                    Text(MarkdownParser.inline(title)).font(.callout.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                        .handlingFilePathLinks()
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("org.thread.box.asks")
                }
                if let about {
                    Text(MarkdownParser.inline(about)).font(.footnote).foregroundStyle(Theme.secondaryOnCard)
                        .lineLimit(1).truncationMode(.tail)
                        .handlingFilePathLinks()
                        .accessibilityIdentifier("org.thread.box.about")
                }
            }
        }
    }

    /// Who spoke and when, his words, the answer, the choices, then its last row; a Reply under it.
    @ViewBuilder
    private func belowBody(_ k: OrgBoxBelow) -> some View {
        if opened, couldBeLine(k) {
            Button { show(false) } label: {
                Label("Show less", systemImage: "chevron.down").font(.footnote).foregroundStyle(Theme.secondaryOnCard).walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("org.thread.box.less")
        }
        VStack(alignment: .leading, spacing: 8) {
            let top = titled
            heading(top.title, about: top.about)
            if !box.messages.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) {
                        Text("You").font(.caption.weight(.semibold))
                        if !asked.isEmpty { Text("\u{00B7} \(asked)").font(.caption) }
                    }
                    .foregroundStyle(Theme.secondaryOnCard)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("org.thread.box.time")
                    ForEach(box.messages, id: \.drawnId) { m in
                        let later = place?.later[m.id]
                        if let later { heading(later.title, about: later.about).padding(.top, 6) }
                        if let to = replyTo[m.id] {
                            Text(MarkdownParser.inline("Reply to: \(to)")).font(.caption).foregroundStyle(Theme.secondaryOnCard).lineLimit(1)
                                .handlingFilePathLinks().accessibilityIdentifier("org.thread.box.replyTo")
                        }
                        if !OrgThreadRequestTitle.isTitle(m, later?.title ?? (m.id == box.messages.first?.id ? place?.first?.title : nil)) {
                            let named = later?.title != nil || box.messages.prefix { $0.id != m.id }.contains { place?.later[$0.id]?.title != nil }
                            OrgHisWords(message: m, titled: top.title != nil || named)
                        }
                    }
                }
            } else {
                headLine
            }
            if let question {
                Text(MarkdownParser.inline(question)).font(.subheadline.weight(.semibold))
                    .handlingFilePathLinks().accessibilityIdentifier("org.thread.box.question")
            }
            // Under his own words, the answer says it is one, and when it came.
            // While it is being written too, or its words would slide down when they are filed.
            if !box.messages.isEmpty, live != nil || (box.kind == .answer && box.text?.isEmpty == false) {
                HStack(spacing: 4) {
                    Text("AI").font(.caption.weight(.semibold))
                    if live == nil { Text("\u{00B7} \(orgBoxClock(box.at, now: now))").font(.caption) }
                }
                .foregroundStyle(Theme.secondaryOnCard)
                .padding(.top, 6)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("org.thread.box.answered")
            }
            words
        }
        if box.shared {
            Text("One reply to this and another thread").font(.caption).foregroundStyle(Theme.secondaryOnCard)
        }
        if choices != nil || ownAnswer(k) {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                if let choices { choices }
                if ownAnswer(k) {
                    Button { pressReply(k) } label: { WalnutOptionLabel(label: Self.ownAnswerLabel) }
                        .buttonStyle(.walnut(.option(recommended: choseWord == nil ? choices == nil : choseWord == OrgStatusWords.replied)))
                        .accessibilityLabel(OrgThreadBoxes.replyLabel(box))
                        .accessibilityIdentifier("org.thread.option.own")
                        .modifier(OrgChoiceAnswered(answer: choseWord, label: Self.ownAnswerLabel, taken: choseWord == OrgStatusWords.replied))
                }
            }
        }
        Group {
            if holdsField(k) {
                OrgBoxFieldRow(writing: replyOpen) {
                    belowStatus(k)
                } stand: {
                    Button { pressReply(k) } label: { OrgBoxFieldStand() }
                        .buttonStyle(.plain)
                        .accessibilityLabel(OrgThreadBoxes.replyLabel(box))
                        .accessibilityIdentifier("org.thread.box.reply")
                        .orgDrawnHidden(box.sending != nil)
                } field: {
                    replyField(k)
                } ack: {
                    ackKey
                } smallAck: {
                    if live == nil, let ack = readable {
                        Button { OrgThreadsPerf.tapped(); onEdit(.ackAnswers([ack])) } label: {
                            Text("Acknowledge").font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondaryOnCard).walnutTouchTarget()
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                        .accessibilityLabel("Acknowledge this message")
                        .accessibilityIdentifier("org.thread.box.ack")
                    } else {
                        ackUndo(small: true)
                    }
                }
            } else {
                OrgConversationFoot {
                    belowStatus(k)
                } keys: {
                    if k.canReply {
                        // Never hidden: he can reply to every conversation, whatever its status, a greyed one too.
                        Button { pressReply(k) } label: { Text("Reply").lineLimit(1) }
                            .buttonStyle(.walnut(.tool, size: .small))
                            .accessibilityLabel(OrgThreadBoxes.replyLabel(box))
                            .accessibilityIdentifier("org.thread.box.reply")
                            // Beside his own answer's row it would be the same key twice; its room is kept, so nothing
                            // moves when he chooses. Nor over the card's own field, which takes the same words.
                            .orgDrawnHidden(asksOwnAnswer(k) || box.sending != nil || (underCardField && !stayed))
                    }
                    ackKey
                }
            }
        }
        // Never over the choices of a decision: they are pressed one by one.
        .orgPinned(.conversation, edge: 12, when: box.kind != .decision) {
            OrgKeysBelowLook.box.overlay { if stayed || handled { Color.primary.opacity(OrgAckStayLook.ground(colorScheme)) } }
        }
        .orgPinReplying(box.key, k.canReply && replyOpen)
        // Its `@` list floats up over the row above it.
        .zIndex(2)
        if k.canReply, replyOpen, !holdsField(k) { replyField(k).zIndex(2) }
    }

    /// Its input box stands at its bottom. A decision that waits has his own answer among its choices instead.
    private func holdsField(_ k: OrgBoxBelow) -> Bool { replyOpen ? openedInRow : standsField(k) }
    private func standsField(_ k: OrgBoxBelow) -> Bool { fieldHere && k.canReply && !ownAnswer(k) }

    private func replyField(_ k: OrgBoxBelow) -> some View {
        k.field(box, readable == nil, replyFocus) { phase in
            // Left with nothing in it: the row is as it stood, its Acknowledge beside the box again.
            if case .left = phase, holdsField(k), !replyHolds { replyOpen = false; k.holds(box, false) }
            guard case .taken = phase else { return }
            // The words may have left the draft already, at the receipt (`replyWatch` saw them go): it closes
            // now. Words he wrote since keep it open.
            if replyHolds { replyTaken = true } else { replyOpen = false; k.holds(box, false) }
        }
    }

    /// Pressed, it keeps its room for the visit (its Undo stands there once filed), so Reply never
    /// slides to where he just pressed, also when the thread's own copy has nothing left to read.
    @ViewBuilder
    private var ackKey: some View {
        if box.kind == .decision {
            if !earlier, let decisionAck { OrgDecisionAckKey(keys: decisionAck, word: false, answered: choseWord != nil, disabled: busy) }
        } else if live == nil, let ack = ackRoom.keep(earlier ? carried : box.ack) {
            Button { OrgThreadsPerf.tapped(); onEdit(.ackAnswers([ack])) } label: { Text("Acknowledge").lineLimit(1) }
                .buttonStyle(.walnut(.secondary, size: .small))
                .disabled(busy)
                .accessibilityLabel("Acknowledge this message")
                .accessibilityIdentifier("org.thread.box.ack")
                .modifier(OrgAckFocus(focus: focus, key: box.key, hidden: readable == nil))
                .overlay(alignment: .trailing) { ackUndo(small: false) }
        }
    }

    /// His Undo of the Acknowledge he pressed here, where that key stood.
    @ViewBuilder
    private func ackUndo(small: Bool) -> some View {
        if boxStayed, !boxFollowed, let id = box.ack?.id, let undo, undoBoxes.contains(id) {
            OrgAckUndoKey(small: small) { undo(id) }.fixedSize()
        }
    }

    private var question: String? { box.asks(on: thread) }

    /// When he asked, for the line of his words.
    private var asked: String { orgBoxClock(box.asked ?? box.at, now: now) }

    private func status(_ k: OrgBoxBelow) -> OrgKeysBelow.Status {
        carried != nil ? .read : OrgKeysBelow.status(box, earlier: earlier, closed: k.closed, writing: live?.writing == true, served: thread.status5?.boxes,
                                                      finished: thread.status5?.thread == "done")
    }

    @ViewBuilder
    private func belowStatus(_ k: OrgBoxBelow, timed: Bool = true) -> some View {
        // His own words carry the time above them; the node's own words have it here.
        let time = timed && box.messages.isEmpty ? OrgThreadBoxes.foot(box, earlier: true, state: thread.state) { orgBoxClock($0, now: now) } : nil
        // His words still at work say nothing of it but that no reply came: WIP is the card's to say, at its head
        // (web `onMessage`).
        // On a card he just snoozed the card's last row says so, and its boxes no longer ask.
        if status(k) == .wip || snoozed, !boxStayed, live?.writing != true {
            if let word = box.sending?.word ?? (live == nil && status(k) == .wip && OrgKeysBelow.owed(in: [box]) ? OrgKeysBelow.noReplyWords : nil) {
                Text(word).font(.footnote).foregroundStyle(Theme.secondaryOnCard).accessibilityIdentifier("org.thread.box.waits")
            } else if let time, !time.isEmpty { Text(time).font(.caption).foregroundStyle(Theme.secondaryOnCard) }
        } else if boxStayed || (stayed && !snoozed) {
            // A decision he answered: "Chose" (which, is marked among its choices), or "Replied" for words he typed.
            if box.kind == .decision {
                let replied = choseWord == OrgStatusWords.replied
                OrgConversationStatus(status: .acknowledged, word: choseWord.map(OrgAckStay.stateWord), time: time)
                    .accessibilityIdentifier(replied ? "org.thread.acked" : "org.thread.box.status")
            } else {
                // With no time: beside this longer word it took a line of its own, and the card under it slid down.
                OrgConversationStatus(status: .acknowledged, word: boxFollowed ? OrgStatusWords.replied : boxStayed ? nil : box.did?.word(short: !timed))
                    .inRoom(of: box.ack == nil ? nil : OrgConversationStatus(status: .read, time: time))
                    .accessibilityIdentifier("org.thread.acked")
            }
        } else {
            let writing = live?.writing == true, s = status(k)
            OrgConversationStatus(status: s, word: writing ? "Writing\u{2026}" : statusWord(s, line: !timed),
                                  time: writing || (s == .wait && box.snoozedUntil != nil) ? nil : time)
                .accessibilityIdentifier(writing ? "org.thread.box.writing" : "org.thread.box.status")
        }
    }

    /// Where its status says more than its own word: what he did on it, or when it comes back.
    private func statusWord(_ s: OrgKeysBelow.Status, line: Bool) -> String? {
        switch s {
        case .acknowledged: return box.did?.word(short: line)
        case .wait: return box.snoozedUntil.map { OrgStatusWords.snoozedUntil($0, now: now) }
        default: return nil
        }
    }

    /// The last of a decision's choices, or the only one when the decision offers no options: a field
    /// for an answer in his own words.
    nonisolated static let ownAnswerLabel = "Write your own answer\u{2026}"
    private func ownAnswer(_ k: OrgBoxBelow) -> Bool { box.kind == .decision && k.canReply && !earlier && !k.closed }
    private func asksOwnAnswer(_ k: OrgBoxBelow) -> Bool { ownAnswer(k) && choseWord == nil }

    private func pressReply(_ k: OrgBoxBelow) {
        list?.hold(card: row)
        if !replyOpen, !holdsField(k), k.cardTakes(box) { return }
        // A second press closes an empty field; one with words gets the focus.
        if replyOpen, !replyHolds { replyOpen = false; k.holds(box, false); return }
        openedInRow = standsField(k)
        replyOpen = true
        k.holds(box, true)
        // Asked for once the field is drawn.
        Task { @MainActor in replyFocus += 1 }
    }

    // MARK: - As before

    @ViewBuilder
    private var plainBody: some View {
        headLine
        ForEach(box.messages, id: \.drawnId) { m in OrgThreadBubble(message: m) }
        words
        // Its own Follow up field, above its time line: greyed and inert with a greyed box or card.
        if !earlier, let field { field(stayed) }
        if showsFoot {
            HStack(spacing: 8) {
                Text(foot + (box.shared ? " \u{00B7} one reply to this and another thread" : ""))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier(live != nil ? "org.thread.box.writing" : noAnswer ? "org.thread.box.noAnswer" : "org.thread.box.time")
                Spacer(minLength: 0)
                if !earlier, live == nil, boxStayed {
                    // Greyed after his Acknowledge of this box alone: the word in its key's place,
                    // in the key's room (the card keeps its height).
                    (boxFollowed ? OrgAckStayKeyRoom(word: OrgStatusWords.replied) : OrgAckStayKeyRoom(ackId: box.ack?.id))
                } else if !earlier, live == nil, let edit = OrgThreadBoxes.ackEdit(box) {
                    OrgAckKeySlot {
                        Button { OrgThreadsPerf.tapped(); onEdit(edit) } label: { Text("Acknowledge").lineLimit(1) }
                            .buttonStyle(.walnut(.secondary, size: .small))
                            .disabled(busy)
                            .accessibilityLabel("Acknowledge this message")
                            .accessibilityIdentifier("org.thread.box.ack")
                            .modifier(OrgAckFocus(focus: focus, key: box.key, hidden: stayed))
                    }
                }
            }
            .frame(minHeight: 28)
        }
    }
}

/// His words in a box: the chat's own grey bubble, at the right.
struct OrgThreadBubble: View {
    let message: OrgThreadMessage

    var body: some View {
        HStack {
            Spacer(minLength: 40)
            Text(message.text.isEmpty ? "A picture" : message.text)
                .font(.subheadline)
                .foregroundStyle(.primary)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Theme.Chat.userBubble, in: Theme.Radius.shape(Theme.Radius.chatBubble))
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("org.thread.box.bubble")
    }
}

/// The one unread dot of a thread card (the web's `task-unread-dot`: 7 pt round, the error colour), no
/// word and no number: after the Earlier row's count while it holds what he has not read, and after
/// the head line of that entry.
struct OrgUnreadDot: View {
    static let size: CGFloat = 7
    /// On a card greyed after his Acknowledge (`OrgAckStay`) the dot wears the words' grey.
    @Environment(\.orgAckStayed) private var stayed
    var body: some View {
        Circle().fill(stayed ? Color.primary.opacity(OrgAckStayLook.ink) : Theme.danger).frame(width: Self.size, height: Self.size)
    }
}

/// How a send from a box's own field goes, told to the boxes (threads_box_input): it started (the box
/// may leave at once, read by the store's prediction), it read nothing (refused, or held by the
/// companion), or the server took it. `left`: he left the field with nothing in it.
enum OrgThreadBoxSend {
    case started, notRead, taken, left
}
