import SwiftUI

/// The Card view of Threads (`OrgCardFlow`): its bar, the one thing in front of him, and what he did last with its Undo.
///
///   ( list )  < 12 left >            [ Request | Thread ]
///   +---------------------------------------------------+
///   | the thread's title                            ... |
///   | How should the beds be watered?                   |
///   | (his words, the reply; More turns it)             |
///   | ( Morning )  ( Evening )                          |
///   | [ Write my own answer            ]                |
///   +---------------------------------------------------+
///   The posts . Chose Oak    Undo              3 done
struct OrgCardScreen: View {
    let page: OrgCardPage
    /// The threads were read, or the phone's own copy of them.
    let read: Bool
    let error: String?
    let now: Date
    let acts: OrgCardActs
    /// He types: the keyboard takes the room of what is not the thing he types on.
    @State private var typing = false
    @State private var handled: Handled?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    struct Handled: Identifiable {
        let part: OrgCardFlow.Part
        let past: [OrgLightCard.Request]
        var id: String { part.id }
    }

    var body: some View {
        let flow = page.flow
        VStack(spacing: 0) {
            OrgCardBar(page: page, close: acts.close) { acts.look(.list) }.dynamicTypeSize(...OrgLightLook.barText)
            if let error { Text(error).font(.footnote).foregroundStyle(Theme.needsText).padding(.horizontal, 15.5).padding(.bottom, 6).accessibilityIdentifier("org.threads.error") }
            ZStack {
                if let part = flow.front.first {
                    OrgCardFront(page: page, flow: flow, part: part, now: now, typing: typing, acts: acts) { handled = .init(part: part, past: acts.past(part, flow.unit == .thread)) }
                        .id("\(flow.unit.rawValue)\n\(flow.at ?? "")")
                        .transition(reduceMotion ? .identity : .asymmetric(insertion: .offset(x: page.forward ? 28 : -28).combined(with: .opacity), removal: .identity))
                } else {
                    nothing
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(.horizontal, 10)
            .animation(.easeOut(duration: 0.15), value: flow.at)
            OrgCardFoot(page: page, typing: typing, acts: acts)
        }
        .padding(.bottom, typing ? 6 : 0)
        .background(OrgLightLook.page.ignoresSafeArea())
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in typing = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in typing = false }
        .panel(item: $handled) { h in
            OrgCardHandled(thread: h.part.thread, past: h.past, now: now, taskOf: acts.taskOf)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    @ViewBuilder
    private var nothing: some View {
        let flow = page.flow, came = flow.count, did = flow.done.isEmpty ? nil : "\(flow.done.count) done just now"
        if !read {
            if error == nil { ProgressView("Loading threads\u{2026}") }
        } else if came > 0 {
            WalnutEmptyState(title: "\(came) new", hint: acts.notes.isEmpty ? "All the others are done." : nil, titleIdentifier: "org.card.empty", actionTitle: "Open", actionIdentifier: "org.card.open") { page.moves { $0.open() } }
        } else if let first = acts.notes.first {
            // Of the places he chose alone: what the list says there, and the way back.
            VStack(spacing: 8) {
                WalnutEmptyState(title: first.words, hint: did, titleIdentifier: "org.card.empty", actionTitle: first.key, actionIdentifier: first.id) { acts.choose(first.choice) }
                ForEach(acts.notes.dropFirst(), id: \.id) { n in
                    HStack(spacing: 8) {
                        Text(n.words).font(.footnote).foregroundStyle(.secondary)
                        Button(n.key) { acts.choose(n.choice) }.buttonStyle(.walnut(.tool)).accessibilityIdentifier(n.id)
                    }
                }
            }
        } else {
            WalnutEmptyState(title: "Nothing needs you", hint: did, titleIdentifier: "org.card.empty",
                             actionTitle: "Back to the list", actionIdentifier: "org.card.toList") { acts.look(.list) }
        }
    }
}

/// The way here from today's page.
struct OrgCardViewKey: View {
    let action: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: action) {
            // At the largest sizes the row has no room for its words beside the Filter key's.
            Label { if !typeSize.isAccessibilitySize { Text("Card view") } } icon: { Image(systemName: "rectangle.stack") }
        }
        .buttonStyle(.walnut(.secondary, size: .small))
        .accessibilityLabel("Card view")
        .accessibilityHint("Shows one at a time")
        .accessibilityIdentifier("org.threads.look")
    }
}

/// The way back to the list, back and skip around how many are left, and what one thing is.
private struct OrgCardBar: View {
    let page: OrgCardPage
    let close: (() -> Void)?
    let onList: () -> Void

    var body: some View {
        let n = page.flow.count
        HStack(spacing: 8) {
            if let close { OrgLightRoundKey(symbol: "xmark", label: "Close", id: "task.threads.done", action: close) }
            OrgLightRoundKey(symbol: "list.bullet", label: "List view", id: "org.threads.look", action: onList)
            if page.flow.at != nil {
                HStack(spacing: 0) {
                    step("chevron.left", "Back", "org.card.back", forward: false)
                    Text("\(n) left").font(.footnote.weight(.semibold)).monospacedDigit().lineLimit(1).fixedSize().accessibilityIdentifier("org.card.left")
                    step("chevron.right", "Skip", "org.card.skip", forward: true)
                }
            }
            Spacer(minLength: 0)
            WalnutSegmentedPicker("One at a time", selection: Binding(get: { page.flow.unit }, set: { page.looks(by: $0) }), items: OrgCardFlow.Unit.allCases.map { ($0, $0.label) },
                                  identifier: "org.card.unit", compact: true)
        }
        .padding(.horizontal, 15.5)
        .padding(.top, close == nil ? 6 : 14)
        .padding(.bottom, 8)
    }

    private func step(_ symbol: String, _ label: String, _ id: String, forward: Bool) -> some View {
        Button { page.moves(forward: forward) { $0.step(forward ? 1 : -1) } } label: {
            Image(systemName: symbol).font(.callout.weight(.semibold)).frame(width: 36, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!page.flow.canStep)
        .accessibilityLabel(label)
        .accessibilityHint("Leaves this one open")
        .accessibilityIdentifier(id)
    }
}

/// The thing in front: whose it is, and as many of its Requests as fit whole.
private struct OrgCardFront: View {
    let page: OrgCardPage
    /// As it was when this card was in front: one on its way out draws nothing of the next.
    let flow: OrgCardFlow
    let part: OrgCardFlow.Part
    let now: Date
    let typing: Bool
    let acts: OrgCardActs
    let onHandled: () -> Void

    @State private var room: CGFloat = 0
    @State private var heights: [String: CGFloat] = [:]
    /// The Request he types on.
    @State private var writes: String?
    @AccessibilityFocusState private var focus: Bool
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 44

    var body: some View {
        let shown = flow.front.filter { flow.page.contains($0.id) && (!typing || writes == nil || $0.id == writes) }
        let rest = typing ? [] : flow.rest
        VStack(alignment: .leading, spacing: 0) {
            head.padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 4)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(shown) { p in
                    if p.id != shown.first?.id { Divider() }
                    OrgCardPiece(part: p, headline: p.untitled || OrgThreadRequestTitle.same(p.name, part.thread.title) || p.asks.map { OrgThreadRequestTitle.same($0, p.name) } == true ? nil : p.name, page: page, now: now,
                                 room: room - (rest.isEmpty ? 0 : line), fills: shown.count == 1, acts: acts) { writes = p.id }
                }
                if shown.count > 1 { Spacer(minLength: 0) }
                if let next = rest.first { others(next, rest.count - 1) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room = $0; lay() }
            .background(alignment: .top) { if !flow.laid { measured } }
        }
        .background(OrgLightLook.reply, in: Theme.Radius.shape(Theme.Radius.notice))
        .clipShape(Theme.Radius.shape(Theme.Radius.notice))
        .simultaneousGesture(swipe)
        .onAppear { focus = true }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.card")
    }

    /// Of a whole thread its title and its line; of one Request the thread it is in, over its own title.
    private var head: some View {
        let whole = flow.unit == .thread, past = acts.past(part, whole)
        // Nothing under it is a title.
        let titles = whole || part.untitled || OrgThreadRequestTitle.same(part.name, part.thread.title)
        return VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(part.thread.title)
                    .font(titles ? .headline : .footnote)
                    .foregroundStyle(titles ? AnyShapeStyle(.primary) : AnyShapeStyle(OrgLightLook.quiet))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($focus)
                    .accessibilityIdentifier("org.card.thread")
                    .frame(maxWidth: .infinity, alignment: .leading)
                OrgLightMenu(thread: part.thread, snoozed: false, watched: nil, now: now, onEdit: { acts.edit(part, $0) }, onNew: nil)
            }
            if whole, !typing, let words = OrgThreadEntries.latestLine(part.thread) {
                Text(MarkdownParser.inline(words)).font(.subheadline).foregroundStyle(OrgLightLook.quiet).fixedSize(horizontal: false, vertical: true)
                    .handlingFilePathLinks().accessibilityIdentifier("org.card.line")
            }
            if !past.isEmpty, !typing {
                Button(action: onHandled) { OrgLightFold(words: whole ? "\(past.count) handled" : "Earlier in this request", open: false) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("org.card.handled")
            }
        }
    }

    /// The Requests that did not fit: the next one, and how many after it.
    private func others(_ next: OrgCardFlow.Part, _ more: Int) -> some View {
        Button { page.moves { $0.turn(to: next.id) } } label: {
            HStack(spacing: 8) {
                Circle().fill(Theme.danger).frame(width: 6, height: 6)
                Text(MarkdownParser.inline(next.says)).font(.subheadline).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                if more > 0 { Text("+\(more) more").font(.footnote).foregroundStyle(OrgLightLook.quiet) }
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(OrgLightLook.quiet)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: line)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .overlay(alignment: .top) { Divider() }
        .accessibilityIdentifier("org.card.rest")
    }

    // MARK: - How many fit

    /// Those that could, drawn unseen once for their heights. Settled then: nothing on the screen changes by itself after.
    private var measured: some View {
        VStack(spacing: 0) {
            ForEach(candidates) { p in
                OrgCardWords(part: p, now: now, options: true, acts: acts)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { heights[p.id] = $0; lay() }
            }
        }
        .padding(.horizontal, 14)
        .environment(\.orgOnlyMeasured, true)
        .hidden()
        .accessibilityHidden(true)
    }
    private var candidates: [OrgCardFlow.Part] { Array(page.flow.fitting.prefix(4)) }

    private func lay() {
        let all = candidates, known = all.compactMap { heights[$0.id] }
        guard !page.flow.laid, room > 0, known.count == all.count, !typing else { return }
        // With each go its title, its field, and Acknowledge where it only asks to be read.
        let whole = zip(all, known).map { $1 + (MessageBox.keySize + 76) + (OrgCardPiece.acks($0, acts) ? 52 : 0) }
        page.moves { $0.lays(OrgCardPaging.fits(whole, room: room, line: line)) }
    }

    /// Sideways: skip and back. The first points of the screen are the page's own way back.
    private var swipe: some Gesture {
        DragGesture(minimumDistance: 24)
            .onChanged { _ in page.drags() }
            .onEnded { g in
                let x = g.translation.width
                guard page.takesSwipe, g.startLocation.x > 24, abs(x) > 70, abs(x) > 2 * abs(g.translation.height) else { return }
                page.moves(forward: x < 0) { $0.step(x < 0 ? 1 : -1) }
            }
    }
}

/// What he did last and its Undo, what came back while he looks at another, and all he did here. Over the keyboard it stands only
/// while that Undo can still be pressed, or one is back.
private struct OrgCardFoot: View {
    let page: OrgCardPage
    let typing: Bool
    let acts: OrgCardActs

    var body: some View {
        // One that is on the screen has its Undo there; while he types on another it is not drawn.
        let last = page.flow.done.last.flatMap { !typing && page.flow.page.contains($0.id) ? nil : $0 }
        if !typing || last.map(acts.canUndo) == true || page.flow.returned != nil || page.flow.over || !page.flow.fresh.isEmpty { line(last) }
    }

    /// What became of the one in front meanwhile, by no press of his, and what his press shows then.
    private func news(_ flow: OrgCardFlow) -> String? {
        let n = flow.fresh.count
        if flow.over { return n > 0 ? "Changed meanwhile \u{00B7} Show" : "\(OrgCardFlow.overWords(closed: flow.front.first.map { acts.closed($0.thread.id) } == true)) \u{00B7} Next" }
        return n > 0 ? "\(n) new on this \u{00B7} Show" : nil
    }

    private func line(_ last: OrgCardFlow.Done?) -> some View {
        let flow = page.flow, news = news(flow), undoes = flow.done.dropLast().filter(acts.canUndo).count
        return HStack(spacing: 8) {
            if let last {
                (Text(MarkdownParser.inline(last.part.says)).fontWeight(.semibold).foregroundStyle(.primary) + Text(" \u{00B7} \(last.words)"))
                    .lineLimit(last.note == nil ? 1 : 3)
                    .accessibilityIdentifier("org.card.last")
                if acts.canUndo(last) {
                    OrgAckUndoPress { acts.undo(last) } key: { Button(OrgAckStay.undoWord, action: $0) }.id(last.id).buttonStyle(.orgLight(.tinted)).fixedSize().accessibilityIdentifier("org.card.undo")
                } else if !last.undoing {
                    Button("Back") { page.moves(forward: false) { $0.visit(last.id) } }.buttonStyle(.orgLight(.tinted)).fixedSize()
                        .accessibilityHint("Shows what you did, to change it").accessibilityIdentifier("org.card.visit")
                }
            }
            Spacer(minLength: 0)
            if let news {
                Button(news) { page.moves { if $0.fresh.isEmpty { $0.step(1) } else { $0.showsFresh() } } }.buttonStyle(.orgLight(.tinted)).fixedSize().accessibilityIdentifier("org.card.news")
            }
            if let back = flow.returned {
                Button { page.moves(forward: false) { $0.show(back.id) } } label: {
                    HStack(spacing: 6) { Circle().fill(Theme.danger).frame(width: 6, height: 6); Text(flow.why[back.id] == nil ? "It is back" : "Not sent") }
                }
                .buttonStyle(.orgLight(.tinted))
                .fixedSize()
                .accessibilityHint("Shows \(back.says)")
                .accessibilityIdentifier("org.card.returned")
            }
            if flow.done.count > 1, news == nil || undoes > 0 {
                // What has not gone yet can be taken back after his next press too.
                Menu(undoes > 0 ? "Undo \(undoes) more" : "\(flow.done.count) done") {
                    ForEach(flow.done.reversed().prefix(20)) { d in
                        let undo = acts.canUndo(d)
                        Button { if undo { acts.undo(d) } else { page.moves(forward: false) { $0.visit(d.id) } } } label: { Text(d.part.says); Text("\(d.words). \(undo ? OrgAckStay.undoWord : "Back")") }.disabled(d.undoing)
                    }
                }
                .foregroundStyle(OrgLightLook.quiet)
                .fixedSize()
                .walnutMenuTouch()
                .accessibilityIdentifier("org.card.done")
            }
        }
        .font(.footnote)
        .foregroundStyle(OrgLightLook.quiet)
        .padding(.horizontal, 15.5)
        .frame(minHeight: 48)
    }
}

/// What he is through with of the thread, or of one Request, each a row that opens.
private struct OrgCardHandled: View {
    let thread: OrgThread
    let past: [OrgLightCard.Request]
    let now: Date
    let taskOf: (String) -> (title: String, working: Bool)?
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(thread.title).font(.headline).accessibilityAddTraits(.isHeader)
                if let words = thread.description, !words.isEmpty { Text(MarkdownParser.inline(words)).font(.subheadline).foregroundStyle(OrgLightLook.quiet).handlingFilePathLinks() }
                ForEach(past) { q in
                    OrgLightRequestView(thread: thread, request: q, now: now, busy: false, canReply: false, taskOf: taskOf, acts: OrgLightActs(), lined: q.id != past.first?.id)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(OrgLightLook.card)
        .accessibilityIdentifier("org.card.past")
    }
}
