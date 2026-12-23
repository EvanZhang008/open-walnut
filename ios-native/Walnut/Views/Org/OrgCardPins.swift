import SwiftUI
import UIKit

/// The rows of a tall thread card that stay in sight while he scrolls through it (threads_keys_below; web
/// thread-keys-below.css `position: sticky`): its name at the top of the list, the last row of the
/// conversation he reads, and the card's own field and keys at the bottom. Each moves as the scroll does,
/// by a drawing offset alone: no layout, and no card body runs again.
enum OrgPins {
    /// Off for everyone until it was seen on a phone's screen; the UI tests turn it on.
    static var on: Bool {
        #if DEBUG
        UserDefaults.standard.bool(forKey: "walnut.debugPins")
        #else
        false
        #endif
    }

    static let cardSpace = "org.thread.card"
    static let boxSpace = "org.thread.box"

    enum Place: Sendable { case head, conversation, foot }

    /// The heights a card's rows stand by. `replying`: he writes in a conversation's own field, so the
    /// card's own rows stay where they are laid out, never over it.
    struct Sizes: Equatable, Sendable {
        var card: CGFloat = 0
        var head: CGFloat = 0
        var foot: CGFloat = 0
        var replying: Set<String> = []
        var pinnedFoot: CGFloat { replying.isEmpty ? foot : 0 }
    }

    /// The words a pinned row always leaves in sight: of the conversation above its last row, of the card
    /// between its name and its own last rows.
    static let words: CGFloat = 140
    /// How far a pinned row's ground reaches past the row, its fade with it: the row above stands clear of it.
    static let shade: CGFloat = 14

    /// How far row `place` moves from where it is laid out: `frame` on the screen, `within` in its card (its
    /// conversation, for that one's last row), `visible` the part of the screen the list shows. Pure.
    static func offset(_ place: Place, frame: CGRect, within: CGRect, visible: ClosedRange<CGFloat>, sizes: Sizes) -> CGFloat {
        switch place {
        case .head:
            return max(0, min(visible.lowerBound - frame.minY, sizes.card - within.maxY - sizes.pinnedFoot - words))
        case .conversation:
            let foot = sizes.pinnedFoot > 0 ? sizes.pinnedFoot + shade : 0
            return -max(0, min(frame.maxY - (visible.upperBound - foot), within.minY - words))
        case .foot:
            guard sizes.replying.isEmpty else { return 0 }
            return -max(0, min(frame.maxY - visible.upperBound, within.minY - sizes.head - words))
        }
    }
}

/// The part of the screen the list shows, between the bars and the keyboard: it changes with them, never
/// with his scroll.
@MainActor
@Observable
final class OrgPinBand {
    private(set) var visible: ClosedRange<CGFloat>?

    func read(_ scroll: UIScrollView?) {
        guard let s = scroll, s.window != nil else { return }
        let r = s.convert(s.bounds, to: nil)
        let top = r.minY + s.adjustedContentInset.top
        let now = top...max(top, r.maxY - s.adjustedContentInset.bottom)
        if let v = visible, abs(v.lowerBound - now.lowerBound) < 0.5, abs(v.upperBound - now.upperBound) < 0.5 { return }
        visible = now
    }
}

/// One card's `OrgPins.Sizes`, read by its pinned rows alone.
@MainActor
@Observable
final class OrgPinCard {
    var sizes = OrgPins.Sizes()
}

extension EnvironmentValues {
    /// The list pins its cards' rows. Nil: it does not.
    @Entry var orgPinBand: OrgPinBand? = nil
    @Entry var orgPinCard: OrgPinCard? = nil
}

/// A card whose rows may be pinned: it says its height and names its space.
private struct OrgPinnedCard: ViewModifier {
    @Environment(\.orgPinBand) private var band
    @State private var card = OrgPinCard()

    func body(content: Content) -> some View {
        content
            .coordinateSpace(.named(OrgPins.cardSpace))
            .environment(\.orgPinCard, band == nil ? nil : card)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if band != nil { card.sizes.card = $0 } }
    }
}

/// One pinned row on its ground (`fill`, out to the card's or the conversation's edges by `edge`), which is
/// drawn (and takes the touches meant for what it covers) only while the row is off its own place, with a
/// short fade over the words beside it.
private struct OrgPinnedRow<Fill: View>: ViewModifier {
    let place: OrgPins.Place
    let edge: CGFloat
    @ViewBuilder let fill: Fill
    @Environment(\.orgPinBand) private var band
    @Environment(\.orgPinCard) private var card

    func body(content: Content) -> some View {
        let visible = band?.visible
        let sizes = card?.sizes ?? .init()
        let place = place
        let space = place == .conversation ? OrgPins.boxSpace : OrgPins.cardSpace
        let move: @Sendable (GeometryProxy) -> CGFloat = { p in
            guard let visible else { return 0 }
            return OrgPins.offset(place, frame: p.frame(in: .global), within: p.frame(in: .named(space)), visible: visible, sizes: sizes)
        }
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                guard let card else { return }
                switch place {
                case .head: card.sizes.head = height
                case .foot: card.sizes.foot = height
                case .conversation: break
                }
            }
            .visualEffect { c, p in c.offset(y: move(p)) }
            .background {
                if band != nil {
                    fill
                        .padding(.horizontal, -edge)
                        .padding(place == .head ? .top : .bottom, place == .conversation ? -edge : -4)
                        .padding(place == .head ? .bottom : .top, 8 - OrgPins.shade)
                        .overlay(alignment: place == .head ? .bottom : .top) {
                            fill.frame(height: 8).mask(LinearGradient(colors: [.clear, .black], startPoint: place == .head ? .bottom : .top, endPoint: place == .head ? .top : .bottom))
                                .padding(.horizontal, -edge)
                                .offset(y: place == .head ? 8 : -8)
                                .allowsHitTesting(false)
                        }
                        // Beside the row, not under its offset: both read the place they are laid out at.
                        .visualEffect { c, p in let y = move(p); return c.offset(y: y).opacity(abs(y) > 0.5 ? 1 : 0) }
                        .accessibilityHidden(true)
                }
            }
            // The card's own row over its name: the `@` list floats up from its field.
            .zIndex(place == .conversation ? 1 : place == .head ? 2 : 3)
    }
}

/// While his Reply under conversation `key` is open, the card's own rows are not pinned (`OrgPins.Sizes.replying`).
private struct OrgPinReplying: ViewModifier {
    let key: String
    let on: Bool
    @Environment(\.orgPinCard) private var card

    func body(content: Content) -> some View {
        content
            .onChange(of: on, initial: true) { _, on in
                if on { card?.sizes.replying.insert(key) } else if card?.sizes.replying.contains(key) == true { card?.sizes.replying.remove(key) }
            }
            .onDisappear { if card?.sizes.replying.contains(key) == true { card?.sizes.replying.remove(key) } }
    }
}

/// Nothing at all of these is in a card while pins are off.
extension View {
    @ViewBuilder
    func orgPinnedCard() -> some View {
        if OrgPins.on { modifier(OrgPinnedCard()) } else { self }
    }

    @ViewBuilder
    func orgPinned(_ place: OrgPins.Place, edge: CGFloat, when: Bool = true, @ViewBuilder fill: () -> some View) -> some View {
        if OrgPins.on, when { modifier(OrgPinnedRow(place: place, edge: edge, fill: fill)) } else { self }
    }

    @ViewBuilder
    func orgPinReplying(_ key: String, _ on: Bool) -> some View {
        if OrgPins.on { modifier(OrgPinReplying(key: key, on: on)) } else { self }
    }
}
