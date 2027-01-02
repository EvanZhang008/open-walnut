import SwiftUI

/// One Request on a card of the lighter page (`OrgLightCard.Request`): its title, the line that holds what was handled of it, what
/// stands, and its box.
struct OrgLightRequestView: View {
    let thread: OrgThread
    let request: OrgLightCard.Request
    let now: Date
    let busy: Bool
    let canReply: Bool
    let taskOf: (String) -> (title: String, working: Bool)?
    let acts: OrgLightActs
    /// A hairline over it: another stands before it.
    var lined = false
    /// The answer being written in it now.
    var live: OrgCardStreamLive.BoxLive? = nil
    /// Opened from its line among those handled whole: its name folds it again.
    var onFold: (() -> Void)? = nil

    @OrgOpened private var his
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgFeedRow) private var row
    @Environment(\.orgCardWindow) private var window
    @Environment(\.orgCardWindowKey) private var windowKey

    var body: some View {
        let open = his.isOpen([request.foldKey]), whole = open || !request.live
        VStack(alignment: .leading, spacing: 10) {
            if lined { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5).padding(.top, 4).accessibilityHidden(true) }
            if onFold != nil || request.title != nil || (whole && request.about != nil) {
                OrgLightPlace(thread: thread.id, box: request.headKey, shows: [request.title, whole ? request.about : nil]) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let onFold {
                            OrgLightRequestFold(request: request, open: true, now: now, action: onFold)
                        } else if let title = request.title {
                            Text(MarkdownParser.inline(title)).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                                .foregroundStyle(request.live ? AnyShapeStyle(.primary) : AnyShapeStyle(OrgLightLook.quiet))
                                .handlingFilePathLinks()
                                .accessibilityAddTraits(.isHeader)
                                .modifier(OrgLightFocus(id: request.rows.first { $0.state.waits }.map { OrgLight.id(thread.id, $0.box.key) } ?? ""))
                                .accessibilityIdentifier("org.thread.box.asks")
                        }
                        if whole, let about = request.about {
                            Text(MarkdownParser.inline(about)).font(.footnote).foregroundStyle(OrgLightLook.quiet).fixedSize(horizontal: false, vertical: true)
                                .handlingFilePathLinks().accessibilityIdentifier("org.thread.box.about")
                        }
                    }
                }
            }
            if request.folds {
                OrgLightHandled(words: OrgStatusWords.fold(request.rows.filter(\.folded).map(\.box), light: true), open: open) { list?.hold(card: row); his.set([request.foldKey], open: !open) }
            }
            ForEach(request.shown(open: open)) { r in
                OrgWindowed(window: window, key: "\(windowKey)\n\(r.box.key)", thread: thread.id, shows: r, held: r.own || his.isOpen([OrgLightCard.usedKey(r.box.key, own: true)]), identifier: "org.thread.box.\(r.box.kind.rawValue)", card: windowKey) {
                    OrgLightBox(thread: thread, row: r, now: now, busy: busy, canSnooze: ServerClientSettings.shared.isOn(OrgThreadDescriptionRow.experimentID),
                                taskOf: taskOf, acts: acts, whole: whole && !r.state.waits, request: request)
                }
            }
            if let live { OrgLightPlace(thread: thread.id, box: request.liveKey, shows: live.writing) { 
                    OrgLightLive(live: live, thread: thread.id, row: request.rows.last { $0.box.messages.contains { $0.id == live.his?.id } })
                }
            }
            if canReply {
                OrgLightPlace(thread: thread.id, box: request.writeKey, shows: request.hasOwnRow) { OrgLightRequestField(thread: thread.id, request: request, acts: acts) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.request")
    }
}

/// "Acknowledged" with a chevron before it: what was handled stands behind it.
struct OrgLightHandled: View {
    var words = OrgStatusWords.acknowledged
    let open: Bool
    var id = "org.thread.handled"
    let action: () -> Void
    var body: some View {
        Button(action: action) { OrgLightFold(words: words, open: open, leads: true) }
            .buttonStyle(.plain)
            .accessibilityValue(open ? "Shown" : "Hidden")
            .accessibilityIdentifier(id)
    }
}

/// A Request handled whole, as a line: its name, when it last said something, and what became of it where the card's own line over it
/// does not say that. Open, its name alone stands over what it holds.
struct OrgLightRequestFold: View {
    let request: OrgLightCard.Request
    let open: Bool
    let now: Date
    let action: () -> Void

    private var end: String {
        let word = OrgStatusWords.fold(request.rows.map(\.box), light: true), at = request.rows.last { !$0.box.at.isEmpty }.map { orgBoxClock($0.box.at, now: now) }
        return [word == OrgStatusWords.acknowledged ? nil : word, at].compactMap { $0 }.joined(separator: " \u{00B7} ")
    }

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // Beside the largest letters the time left the name no room: it stands under it.
        let stacks = OrgThreadCardLayout.actionsStack(typeSize), name = request.title ?? (request.name.isEmpty ? "A picture" : request.name)
        let row = stacks ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
                row {
                    Text(MarkdownParser.inline(name)).font(.body.weight(.semibold)).lineLimit(open ? nil : 1).multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if !open { Text(end).font(.footnote).lineLimit(1).fixedSize(horizontal: !stacks, vertical: true) }
                }
            }
            .foregroundStyle(OrgLightLook.quiet)
            .frame(minHeight: 32)
            .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityValue(open ? "Shown" : "Hidden")
        .accessibilityIdentifier("org.thread.handled.one")
    }
}

/// A card's foot: a box for a new Request, and the key that reads every answer he has had on his screen. A card with nothing that
/// stands has the one box.
struct OrgLightFoot: View {
    let thread: String
    let card: OrgLightCard
    let busy: Bool
    let acts: OrgLightActs
    /// He asked for the box in the card's three dots.
    let asked: Bool
    @OrgOpened private var his
    private static let used = OrgLightCard.usedKey("", own: false)

    var body: some View {
        let live = card.live.count, his = OrgLight.hasWords(acts.card) || self.his.isOpen([Self.used])
        // With none that stands its one Request, open, has a box of its own. It is the one field, whatever comes to the card meanwhile.
        if his || (live == 0 ? !(card.past.count == 1 && self.his.isOpen([OrgLightCard.pastKey]) && self.his.isOpen([OrgLightCard.allKey, card.past[0].lineKey])) : live > 1 || asked) {
            OrgLightFootRow(writes: his) {
                field(live == 0 ? "Write in this thread" : "New request", label: live == 0 ? "Write in this thread" : "New request in this thread")
            } key: { if live > 1 { ackAll } }
        }
    }

    private func field(_ words: String, label: String) -> some View {
        OrgLightField(draft: acts.card, words: words, label: label, id: "org.thread.new", row: nil, acts: acts, used: Self.used)
    }

    @ViewBuilder
    private var ackAll: some View {
        let all = card.rows.filter { if case .reads = $0.state { true } else { false } }
        let had = Array(all.filter { OrgHadOnScreen.shared.had($0.box, on: thread) }.prefix(OrgKeysBelow.ackAllMax))
        if had.count >= OrgKeysBelow.ackAllMin {
            Button("Acknowledge \(had.count == all.count ? "all " : "")\(had.count)") { OrgThreadsPerf.tapped(); acts.ack(had) }
                .buttonStyle(.orgLight(.key))
                .fixedSize()
                .allowsHitTesting(!busy)
                .accessibilityHint(had.count == all.count ? "" : "Those that were on the screen to their end")
                .accessibilityIdentifier("org.thread.ackAll")
        }
    }
}

/// The box and the key beside it, or under it where the letters leave no room, and while he writes: beside the key, the picture, the
/// mic and the send left his words a column one word wide.
private struct OrgLightFootRow<Field: View, Key: View>: View {
    let writes: Bool
    @ViewBuilder let field: Field
    @ViewBuilder let key: Key
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let layout = writes || OrgThreadCardLayout.actionsStack(typeSize) ? AnyLayout(VStackLayout(alignment: writes ? .trailing : .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .bottom, spacing: 8))
        layout { field; key }
    }
}

/// The card's own Acknowledge, where no reply on it can be read by itself.
struct OrgLightCardAck: View {
    let state: OrgLightCard.State
    let busy: Bool
    let acts: OrgLightActs

    var body: some View {
        HStack(spacing: 6) {
            Spacer(minLength: 0)
            if let ended = state.ended {
                if let undo = ended.undo { OrgAckUndoPress { acts.undo(OrgLightCard.ackKey, undo) } key: { Button(OrgAckStay.undoWord, action: $0) }.buttonStyle(.orgLight(.tinted)).accessibilityIdentifier("org.thread.ackUndo") }
                Text(ended.word).font(.subheadline).foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.thread.acked")
            } else {
                Button("Acknowledge") { OrgThreadsPerf.tapped(); acts.ackCard() }
                    .buttonStyle(.orgLight(.key))
                    .allowsHitTesting(!busy)
                    .accessibilityIdentifier("org.thread.ack")
            }
        }
        .modifier(OrgLightKeyRoom())
    }
}

/// A screen reader's focus comes here when the page took him to this reply.
private struct OrgLightFocus: ViewModifier {
    let id: String
    @Environment(\.orgLightPage) private var page
    @AccessibilityFocusState private var focus: Bool
    func body(content: Content) -> some View {
        content.accessibilityFocused($focus).onChange(of: page?.look.arrived) { _, at in if at == id, !id.isEmpty { focus = true } }
    }
}

/// One of a card's places besides its replies (its head, a Request's, a box), found by the page as they are.
struct OrgLightPlace<Shows: Equatable, Content: View>: View {
    let thread: String
    let box: String
    let shows: Shows
    @ViewBuilder let content: () -> Content
    @Environment(\.orgCardWindow) private var window
    @Environment(\.orgCardWindowKey) private var windowKey
    var body: some View {
        OrgWindowed(window: window, key: "\(windowKey)\n\(box)", thread: thread, shows: shows, held: true, identifier: "org.thread.place", card: windowKey, content: content)
    }
}
