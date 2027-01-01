import SwiftUI

/// The bar of the lighter Threads page (`OrgLight`): what waits, a key for each kind, and in a sheet its round X. A key goes to the
/// next one of its kind.
struct OrgLightBar: View {
    let page: OrgLightPage
    /// The threads he watches: one eye at the bar's end for them all.
    let watched: [OrgThread]
    /// Closes the sheet the page is in; nil where the page has the chat's own bar.
    let onClose: (() -> Void)?
    /// Opens the Card view (`OrgCardScreen`); nil: there is none.
    let onCard: (() -> Void)?
    @ScaledMetric(relativeTo: .footnote) private var height: CGFloat = 43

    var body: some View {
        // Two counts have a row of their own where the letters leave no room beside the round keys.
        ViewThatFits(in: .horizontal) {
            row { oneLine }
            VStack(spacing: 6) { row { Spacer(minLength: 0) }; ViewThatFits(in: .horizontal) { oneLine; counts(VStackLayout(spacing: 6)) } }
        }
        .padding(.horizontal, 15.5)
        .padding(.top, onClose == nil ? 6 : 14)
        .padding(.bottom, 8)
        .background(OrgLightLook.page.ignoresSafeArea(edges: .top))
    }

    private func row(@ViewBuilder _ middle: () -> some View) -> some View {
        HStack(spacing: 8) {
            if let onClose {
                OrgLightRoundKey(symbol: "xmark", label: "Close", id: "task.threads.done", action: onClose)
            } else if onCard != nil { cardKey } else if !watched.isEmpty { seat }
            // Between two like seats the count stands in the middle, so it does not move as the eye comes.
            middle().frame(maxWidth: .infinity)
            if onClose != nil { cardKey }
            if !watched.isEmpty { OrgLightWatchKey(look: page.look, watched: watched, side: height) } else if (onClose != nil) != (onCard != nil) { seat }
        }
    }

    private var seat: some View { Color.clear.frame(width: height, height: 1) }
    @ViewBuilder
    private var cardKey: some View { if let onCard { OrgLightRoundKey(symbol: "rectangle.stack", label: "Card view", id: "org.threads.look", action: onCard) } }

    /// Both keys on one line, in the room of two counts of two figures: whether they have it is told by the letters and the phone, never
    /// by how many wait, for a bar that grows a row pushes the page down under him. The arrows go first.
    private var oneLine: some View {
        HStack(spacing: 6) { face(99, decides: true, tight: true); face(99, decides: false, tight: true) }
            .fixedSize().hidden().frame(maxWidth: .infinity)
            .overlay { ViewThatFits(in: .horizontal) { counts(HStackLayout(spacing: 6)); counts(HStackLayout(spacing: 6), tight: true) } }
    }

    private func counts(_ layout: some Layout, tight: Bool = false) -> some View {
        let all = page.look.replies, decide = OrgLight.count(all, decides: true), read = OrgLight.count(all, decides: false)
        return AnyLayout(layout) {
            if decide > 0 { key(decide, decides: true, tight: tight) }
            if read > 0 { key(read, decides: false, tight: tight) }
            if decide + read == 0 { Text(OrgLight.quietTitle).font(.subheadline).foregroundStyle(OrgLightLook.quiet).lineLimit(1).frame(minHeight: height).accessibilityAddTraits(.isHeader).accessibilityIdentifier("org.threads.quiet") }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.threads.count")
    }

    private func face(_ n: Int, decides: Bool, tight: Bool) -> some View {
        HStack(spacing: 5) {
            Text(OrgLight.words(n, decides: decides)).font(.footnote.weight(.semibold)).monospacedDigit().lineLimit(1)
            if !tight { Image(systemName: "arrow.down").font(.caption2.weight(.bold)) }
        }
        .foregroundStyle(.primary)
        .padding(.horizontal, tight ? 10 : 12)
        .frame(minHeight: height)
        .background(OrgLightLook.floating, in: Capsule())
        .overlay { Capsule().strokeBorder(Color(uiColor: .separator), lineWidth: 0.5) }
    }

    private func key(_ n: Int, decides: Bool, tight: Bool) -> some View {
        Button { page.next(decides: decides) } label: { face(n, decides: decides, tight: tight) }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityHint("Goes to the next one")
        .accessibilityIdentifier(decides ? "org.threads.toDecide" : "org.threads.toAcknowledge")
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

/// What lies over the list between the bar and the page's end: the pinned heading and the list of what he watches.
struct OrgLightOver<Head: View>: View {
    let page: OrgLightPage
    /// The page's first card: its heading is measured unseen before any is pinned, so the first reply he is taken to stands clear of it.
    let first: String?
    /// It stands where it opens.
    let shown: Bool
    let watched: [OrgThread]
    let onWatched: (OrgThread) -> Void
    let onMoveWatched: (Int, Int) -> Void
    @ViewBuilder let head: (String) -> Head
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let look = page.look, listed = look.watchOpen
        ZStack(alignment: .top) {
            VStack(spacing: 0) {
                if shown, let id = look.pinned {
                    heading(id).accessibilityHidden(listed)
                } else if let first {
                    // Hidden, not faint: a faint one is still there for a screen reader and for his finger.
                    heading(first).hidden()
                }
            }
            if listed {
                Button { look.watchOpen = false } label: { Color.black.opacity(0.17).contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close the list")
                    .accessibilityIdentifier("org.threads.list.close")
                // As tall as the page lets it be, a little off its bar and its end.
                OrgLightWatched(watched: watched, height: max(160, look.height - 16), onOpen: onWatched, onMove: onMoveWatched)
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
            .padding(.leading, OrgLightLook.gutter)
            .padding(.trailing, OrgLightLook.side)
            .frame(maxWidth: .infinity, minHeight: 43)
            .background(OrgLightLook.card)
            .overlay(alignment: .bottom) { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5) }
            .padding(.horizontal, 10)
            .background(OrgLightLook.page)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { page.measured(head: $0) }
    }
}

/// The card's own title while its heading is pinned over it: not drawn, or it reads twice. Its grey line and tag go on under the
/// heading as everything else does: hidden too, they left a blank band that still took his finger.
struct OrgLightUnderHeading: ViewModifier {
    let card: String?
    @Environment(\.orgLightPage) private var page
    func body(content: Content) -> some View { content.opacity(card != nil && page?.look.pinned == card ? 0 : 1) }
}

/// "New" with the red dot: something came while he looks, and nothing he sees moved for it. A press goes to it.
/// The key to what came while he looks, in a strip of its own at the page's end, as over the message box of a chat: floating over the
/// list it lay on a box or an Undo and took the press meant for them. None while the keyboard is up: the box written in stands there.
struct OrgLightNews: View {
    let page: OrgLightPage
    /// The page stands where it opens.
    let shown: Bool
    @State private var writes = false

    var body: some View {
        VStack(spacing: 0) {
            if shown, !writes, !page.look.watchOpen, let id = page.look.news {
                OrgLightNewsKey { page.go(to: id) }.frame(maxWidth: .infinity).padding(.vertical, 5).background(OrgLightLook.page)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in writes = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in writes = false }
    }
}

private struct OrgLightNewsKey: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                OrgUnreadDot().accessibilityHidden(true)
                Text("New").font(.footnote.weight(.semibold))
                Image(systemName: "arrow.down").font(.caption2.weight(.bold))
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 13)
            .frame(minHeight: 34)
            .background(OrgLightLook.floating, in: Capsule())
            .overlay { Capsule().strokeBorder(Color(uiColor: .separator), lineWidth: 0.5) }
            .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
            .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityHint("Goes to what came")
        .accessibilityIdentifier("org.threads.news")
    }
}

/// The room under the page's end (`OrgLight.tail`), a view of its own.
struct OrgLightTail: View {
    let page: OrgLightPage
    var body: some View { Color.clear.frame(height: page.look.tail).accessibilityHidden(true) }
}
