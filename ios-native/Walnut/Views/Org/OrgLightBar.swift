import SwiftUI

/// The bar of the lighter Threads page (`OrgLight`): what waits in one count, and in a sheet its round X. A tap on the count
/// opens the list over the page (`OrgLightList`).
struct OrgLightBar: View {
    let page: OrgLightPage
    /// Closes the sheet the page is in; nil where the page has the chat's own bar.
    let onClose: (() -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .footnote) private var height: CGFloat = 43

    var body: some View {
        HStack(spacing: 8) {
            if let onClose {
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.body.weight(.semibold)).foregroundStyle(Theme.tint)
                        .frame(width: height, height: height)
                        .background(OrgLightLook.floating, in: Circle())
                        .shadow(color: .black.opacity(0.06), radius: 6, y: 2)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
                .accessibilityIdentifier("task.threads.done")
            }
            count.frame(maxWidth: .infinity)
            if onClose != nil { Color.clear.frame(width: height, height: 1) }
        }
        .padding(.horizontal, 15.5)
        .padding(.top, onClose == nil ? 6 : 14)
        .padding(.bottom, 8)
        .background(OrgLightLook.page.ignoresSafeArea(edges: .top))
    }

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

/// What lies over the list between the bar and the page's end: the pinned heading, the floating key, and the list of what waits.
struct OrgLightOver<Head: View>: View {
    let page: OrgLightPage
    /// The page's first card: its heading is measured unseen before any is pinned, so the first reply he is taken to stands clear of it.
    let first: String?
    let onUndo: (String) -> Void
    @ViewBuilder let head: (String) -> Head
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let look = page.look, covered = look.listOpen || look.writing != nil
        ZStack(alignment: .top) {
            VStack(spacing: 0) {
                if let id = look.pinned ?? first {
                    head(id)
                        .padding(.horizontal, 14)
                        .frame(maxWidth: .infinity, minHeight: 43)
                        .background(OrgLightLook.card)
                        .padding(.horizontal, 15.5)
                        .background(OrgLightLook.page)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { page.measured(head: $0) }
                        .opacity(look.pinned == nil ? 0 : 1)
                        .allowsHitTesting(look.pinned != nil)
                        // Each said for itself: on what holds them both, `false` would bring the unseen heading back.
                        .accessibilityHidden(look.pinned == nil || covered)
                }
                Spacer(minLength: 0)
                OrgLightFloatingKey(page: page, onUndo: onUndo).accessibilityHidden(covered).opacity(look.listOpen ? 0 : 1)
            }
            if look.writing != nil { Color.black.opacity(0.17).ignoresSafeArea(edges: .bottom).allowsHitTesting(false) }
            if look.listOpen {
                Button { look.listOpen = false } label: { Color.black.opacity(0.17).contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close the list")
                    .accessibilityIdentifier("org.threads.list.close")
                // As tall as the page lets it be, a little off its bar and its end.
                OrgLightList(page: page, height: max(160, look.height - 16)) { id in
                    look.listOpen = false
                    page.go(to: id)
                }
                .padding(.horizontal, 15.5)
                .padding(.top, 4)
                .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: look.listOpen)
    }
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
        let seen = at + min(height, whole) - (whole > height ? 44 : 0)
        let below = rows.filter { (places[$0.id]?.maxY ?? 0) > seen + 1 }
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
                if !below.isEmpty {
                    Button { withAnimation { proxy.scrollTo(below[0].id, anchor: .top) } } label: {
                        Text("Show \(below.count) more")
                            .font(.callout)
                            .foregroundStyle(Theme.tint)
                            .padding(.horizontal, 14)
                            // Up to the end of the last row that shows whole: none is cut by it.
                            .frame(maxWidth: .infinity, minHeight: max(44, at + height - (places[below[0].id]?.minY ?? .infinity)), alignment: .leading)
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
    let onUndo: (String) -> Void

    var body: some View {
        let look = page.look, key = look.key
        if key != .none {
            HStack(spacing: 8) {
                if case .ended(let word, let undo, _) = key {
                    OrgLightStatus(words: word, asks: false).foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.threads.ended")
                    if undo, let id = look.present {
                        Button(OrgAckStay.undoWord) { onUndo(id) }.buttonStyle(.orgLight(.tinted)).fixedSize().accessibilityIdentifier("org.threads.undo")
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
                    .accessibilityIdentifier("org.threads.go")
                case .next, .ended(_, _, next: true):
                    Button { page.next() } label: { Text("Next").padding(.horizontal, 3) }
                        .buttonStyle(.orgLight(.outlined))
                        .accessibilityHint("Goes to the next one that waits for you")
                        .accessibilityIdentifier("org.threads.next")
                default: EmptyView()
                }
            }
            .padding(.horizontal, 15.5)
            .padding(.vertical, 8)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { page.measured(strip: $0) }
            // Taller by what it would cut in two of a choice or a key, which is then under it whole.
            .padding(.top, look.strip)
            .frame(maxWidth: .infinity)
            .background(OrgLightLook.page.ignoresSafeArea(edges: .bottom))
            .overlay(alignment: .top) { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5) }
        }
    }
}

/// The room under the page's end (`OrgLight.tail`), a view of its own.
struct OrgLightTail: View {
    let page: OrgLightPage
    var body: some View { Color.clear.frame(height: page.look.tail).accessibilityHidden(true) }
}
