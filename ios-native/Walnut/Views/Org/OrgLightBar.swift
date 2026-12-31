import SwiftUI

/// The bar of the lighter Threads page (`OrgLight`): what waits in one count, and in a sheet its round X. A tap on the count
/// opens the list over the page (`OrgLightList`).
struct OrgLightBar: View {
    let page: OrgLightPage
    /// The threads he watches: one eye at the bar's end for them all.
    let watched: [OrgThread]
    /// Closes the sheet the page is in; nil where the page has the chat's own bar.
    let onClose: (() -> Void)?
    /// Opens the Card view (`OrgCardScreen`); nil: there is none.
    let onCard: (() -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .footnote) private var height: CGFloat = 43

    var body: some View {
        HStack(spacing: 8) {
            if let onClose {
                OrgLightRoundKey(symbol: "xmark", label: "Close", id: "task.threads.done", action: onClose)
            } else if onCard != nil { cardKey } else if !watched.isEmpty { seat }
            // Between two like seats the count stands in the middle, so it does not move as the eye comes.
            count.frame(maxWidth: .infinity)
            if onClose != nil { cardKey }
            if !watched.isEmpty { OrgLightWatchKey(look: page.look, watched: watched, side: height) } else if (onClose != nil) != (onCard != nil) { seat }
        }
        .padding(.horizontal, 15.5)
        .padding(.top, onClose == nil ? 6 : 14)
        .padding(.bottom, 8)
        .background(OrgLightLook.page.ignoresSafeArea(edges: .top))
    }

    private var seat: some View { Color.clear.frame(width: height, height: 1) }
    @ViewBuilder
    private var cardKey: some View { if let onCard { OrgLightRoundKey(symbol: "rectangle.stack", label: "Card view", id: "org.threads.look", action: onCard) } }

    @ViewBuilder
    private var count: some View {
        let look = page.look, words = OrgLight.count(look.replies)
        if words == OrgLight.quietTitle {
            Text(words).font(.headline).frame(minHeight: height).accessibilityAddTraits(.isHeader).accessibilityIdentifier("org.threads.count")
        } else {
            Button { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) { look.listOpen.toggle() } } label: {
                HStack(spacing: 6) {
                    Text(words).font(.footnote.weight(.semibold)).monospacedDigit()
                    Image(systemName: "chevron.down").font(.caption2.weight(.bold)).rotationEffect(.degrees(look.listOpen ? 180 : 0))
                }
                .foregroundStyle(Theme.tint)
                .padding(.horizontal, 12)
                .frame(minHeight: height)
                .background(OrgLightLook.floating, in: Capsule())
                .shadow(color: .black.opacity(0.06), radius: 6, y: 2)
            }
            .buttonStyle(.plain)
            .accessibilityHint(look.listOpen ? "Closes the list" : "Lists what waits for you")
            .accessibilityValue(look.listOpen ? "Open" : "")
            .accessibilityIdentifier("org.threads.count")
        }
    }
}

/// A round key of the bar.
struct OrgLightRoundKey: View {
    let symbol: String
    let label: String
    let id: String
    let action: () -> Void
    @ScaledMetric(relativeTo: .footnote) private var side: CGFloat = 43
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.body.weight(.semibold)).foregroundStyle(Theme.tint)
                .frame(width: side, height: side)
                .background(OrgLightLook.floating, in: Circle())
                .shadow(color: .black.opacity(0.06), radius: 6, y: 2)
                .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityShowsLargeContentViewer { Label(label, systemImage: symbol) }
        .accessibilityIdentifier(id)
    }
}

/// What lies over the list between the bar and the page's end: the pinned heading, the floating key, and the list of what waits.
struct OrgLightOver<Head: View>: View {
    let page: OrgLightPage
    /// The page's first card: its heading is measured unseen before any is pinned, so the first reply he is taken to stands clear of it.
    let first: String?
    /// It stands where it opens.
    let shown: Bool
    /// The chat's own box is under the page, and its glass begins over the page's end.
    let glass: Bool
    let onUndo: (String) -> Void
    let watched: [OrgThread]
    let onWatched: (OrgThread) -> Void
    let onMoveWatched: (Int, Int) -> Void
    @ViewBuilder let head: (String) -> Head
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let look = page.look, listed = look.listOpen || look.watchOpen
        ZStack(alignment: .top) {
            VStack(spacing: 0) {
                if shown, let id = look.pinned {
                    heading(id).accessibilityHidden(listed || look.writing != nil)
                } else if let first {
                    // Hidden, not faint: a faint one is still there for a screen reader and for his finger.
                    heading(first).hidden()
                }
                Spacer(minLength: 0)
                if shown, !listed { OrgLightFloatingKey(page: page, glass: glass, onUndo: onUndo) }
            }
            if look.writing != nil { Color.black.opacity(0.17).ignoresSafeArea(edges: .bottom).allowsHitTesting(false) }
            if listed {
                Button { look.listOpen = false; look.watchOpen = false } label: { Color.black.opacity(0.17).contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close the list")
                    .accessibilityIdentifier("org.threads.list.close")
                // As tall as the page lets it be, a little off its bar and its end.
                Group {
                    if look.watchOpen {
                        OrgLightWatched(watched: watched, height: max(160, look.height - 16), onOpen: onWatched, onMove: onMoveWatched)
                    } else {
                        OrgLightList(page: page, height: max(160, look.height - 16)) { id in
                            look.listOpen = false
                            page.go(to: id)
                        }
                    }
                }
                .padding(.horizontal, 15.5)
                .padding(.top, 4)
                .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: listed)
        // The last one taken off elsewhere: no empty list stays open.
        .onChange(of: watched.isEmpty) { _, none in if none { look.watchOpen = false } }
    }

    private func heading(_ id: String) -> some View {
        head(id)
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 43)
            .background(OrgLightLook.card)
            .padding(.horizontal, 15.5)
            .background(OrgLightLook.page)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { page.measured(head: $0) }
    }
}

/// The card's own title and grey line while its heading is pinned over them: not drawn, so none shows cut in half under it.
struct OrgLightUnderHeading: ViewModifier {
    let card: String?
    @Environment(\.orgLightPage) private var page
    func body(content: Content) -> some View { content.opacity(card != nil && page?.look.pinned == card ? 0 : 1) }
}

/// What waits for him, to decide first: a row goes there.
private struct OrgLightList: View {
    let page: OrgLightPage
    let height: CGFloat
    let onGo: (String) -> Void
    @State private var places: [String: CGRect] = [:]
    @State private var whole: CGFloat = 0
    @State private var at: CGFloat = 0
    private static let space = "org.threads.list"

    var body: some View {
        let groups = OrgLight.listed(page.look.replies), rows = groups.flatMap(\.replies)
        let below = rows.suffix(OrgLight.more(rows.compactMap { places[$0.id]?.maxY }, at: at, height: height, whole: whole))
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(groups) { g in
                        Text(g.head).font(.subheadline.weight(.semibold)).padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 3)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(g.replies) { r in
                            row(r).id(r.id)
                            if r.id != g.replies.last?.id { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5).padding(.horizontal, 14) }
                        }
                    }
                }
                .padding(.bottom, 6)
                .coordinateSpace(.named(Self.space))
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { whole = $0 }
            }
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { _, y in at = y }
            .scrollBounceBehavior(.basedOnSize)
            .overlay(alignment: .bottom) {
                if let next = below.first?.id {
                    Button { withAnimation { proxy.scrollTo(next, anchor: .top) } } label: {
                        Text("Show \(below.count) more")
                            .font(.callout)
                            .foregroundStyle(Theme.tint)
                            .padding(.horizontal, 14)
                            // Up to the end of the last row that shows whole: none is cut by it.
                            .frame(maxWidth: .infinity, minHeight: max(44, at + height - (places[next]?.minY ?? .infinity)), alignment: .leading)
                            .background(OrgLightLook.floating)
                            .overlay(alignment: .top) { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5) }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("org.threads.list.more")
                }
            }
        }
        .frame(height: min(height, max(whole, 44)))
        .background(OrgLightLook.floating)
        .clipShape(Theme.Radius.shape(Theme.Radius.notice))
        .shadow(color: .black.opacity(0.19), radius: 17, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.threads.list")
        // He goes to write in the message box under the page: the list is done with.
        .onReceive(NotificationCenter.default.publisher(for: UITextView.textDidBeginEditingNotification)) { _ in page.look.listOpen = false }
        .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { _ in page.look.listOpen = false }
    }

    private func row(_ r: OrgLight.Reply) -> some View {
        let here = r.id == page.look.present
        return Button { onGo(r.id) } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(MarkdownParser.inline(r.name)).font(here ? .headline : .body).lineLimit(2)
                if let card = OrgLight.under(r) { Text(card).font(.footnote).foregroundStyle(OrgLightLook.quiet).lineLimit(1) }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(here ? Color(uiColor: .systemGray5) : .clear, in: Theme.Radius.shape(Theme.Radius.sm))
            .padding(.horizontal, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .handlingFilePathLinks()
        .accessibilityAddTraits(here ? .isSelected : [])
        .accessibilityIdentifier("org.threads.list.row")
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { places[r.id] = $0 }
    }
}

/// The one floating key, at the bottom right: down to the keys of the reply he is at, or on to the next one.
private struct OrgLightFloatingKey: View {
    let page: OrgLightPage
    let glass: Bool
    let onUndo: (String) -> Void

    var body: some View {
        // Each key says for itself that it is hidden: said on what holds them, a key alone there takes the whole strip's frame,
        // and a screen reader's tap falls beside it.
        let look = page.look, key = look.key, covered = look.writing != nil
        if key != .none {
            HStack(spacing: 8) {
                if case .ended(let word, let undo, _) = key {
                    OrgLightStatus(words: word, asks: false).foregroundStyle(OrgLightLook.quiet).accessibilityHidden(covered).accessibilityIdentifier("org.threads.ended")
                    if undo, let id = look.present {
                        OrgAckUndoPress { onUndo(id) } key: { Button(OrgAckStay.undoWord, action: $0) }.id(id).buttonStyle(.orgLight(.tinted)).fixedSize().accessibilityHidden(covered).accessibilityIdentifier("org.threads.undo")
                    }
                }
                Spacer(minLength: 0)
                switch key {
                case .go(let asks):
                    Button { page.down() } label: {
                        HStack(spacing: 7) {
                            Text(OrgLight.Key.words(asks))
                            Image(systemName: "chevron.down").font(.footnote.weight(.bold))
                        }
                    }
                    .buttonStyle(.orgLight(.filled))
                    .accessibilityHidden(covered)
                    .accessibilityIdentifier("org.threads.go")
                case .next, .ended(_, _, next: true):
                    Button { page.next() } label: { Text("Next").padding(.horizontal, 3) }
                        .buttonStyle(.orgLight(.outlined))
                        .accessibilityHint("Goes to the next one that waits for you")
                        .accessibilityHidden(covered)
                        .accessibilityIdentifier("org.threads.next")
                default: EmptyView()
                }
            }
            .padding(.horizontal, 15.5)
            .padding(.vertical, 8)
            // Clear of the glass, which would grey its lower edge.
            .padding(.bottom, glass ? 6 : 0)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { page.measured(strip: $0) }
            // Taller by what it would cut in two of a choice or a key, which is then under it whole.
            .padding(.top, look.strip)
            .frame(maxWidth: .infinity)
            .background(OrgLightLook.page.ignoresSafeArea(edges: .bottom))
            .overlay(alignment: .top) { Rectangle().fill(Color(uiColor: .systemGray4)).frame(height: 1) }
        }
    }
}

/// The room under the page's end (`OrgLight.tail`), a view of its own.
struct OrgLightTail: View {
    let page: OrgLightPage
    var body: some View { Color.clear.frame(height: page.look.tail).accessibilityHidden(true) }
}
