import SwiftUI
import UIKit

/// The looks the lighter Threads page adds (`OrgLight`): its grounds, its keys, and the few colours the app has none for.
enum OrgLightLook {
    static let card = Color(uiColor: .secondarySystemGroupedBackground)
    static let cardShape = Theme.Radius.shape(18)
    static let box = Theme.Radius.shape(Theme.Radius.card)
    /// Words that are handled, a time, a line under a title: 4.5:1 on the card and on the page.
    static let quiet = Theme.secondaryOnCard
    static let line = Theme.Chat.outline
    /// How tall a key is at the usual text size.
    static let key: CGFloat = 34
    /// Left of a card's words, where the red dot stands, and right of them.
    static let gutter: CGFloat = 20, side: CGFloat = 14

    /// The letters of the page's bars grow no further: at the largest text size they left the list a line of its own. A long press
    /// on a key shows it large, as on a tab bar.
    static let barText = DynamicTypeSize.xxLarge

    static let page = Color(uiColor: UIColor(light: 0xF5F5F7, dark: 0x000000)) // ui-standard-ok: the page's own ground
    /// A panel in the Card view.
    static let reply = OrgKeysBelowLook.box
    /// What floats over the page: the bar's keys and the list of what he watches.
    static let floating = Color(uiColor: UIColor(light: 0xFFFFFF, dark: 0x2C2C2E)) // ui-standard-ok: over the page's ground
    /// A key on a card.
    static let press = Color(uiColor: UIColor(light: 0xECECEE, dark: 0x303034)) // ui-standard-ok: a quiet key on a card

    /// The plain ground of a card in the chat that was handled (`TimelineCardViews`).
    static let handled = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.165, alpha: 1) : UIColor(white: 0.91, alpha: 1) } // ui-standard-ok: a handled card's ground
}

/// The page's keys: a quiet grey one (Acknowledge), and a word alone (Undo).
struct OrgLightKeyStyle: ButtonStyle { // ui-standard-ok: the page's approved keys, which the family has no role for
    enum Look { case key, tinted }
    let look: Look
    @Environment(\.isEnabled) private var enabled
    @Environment(\.walnutPalette) private var palette
    @Environment(\.orgLightKeyLine) private var line
    @ScaledMetric(relativeTo: .subheadline) private var height: CGFloat = OrgLightLook.key

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(look == .key ? .semibold : .regular))
            .lineLimit(1)
            .minimumScaleFactor(OrgLightKeysFit.least)
            .foregroundStyle(look == .key ? AnyShapeStyle(.primary) : AnyShapeStyle(palette.tint))
            .padding(.horizontal, look == .key ? 13 : OrgLightKeysFit.side)
            .frame(minHeight: line ?? height)
            .background { if look == .key { Theme.Radius.shape(12).fill(OrgLightLook.press) } }
            .opacity(!enabled ? 0.5 : configuration.isPressed ? 0.6 : 1)
            .walnutTouchTarget()
    }
}

extension ButtonStyle where Self == OrgLightKeyStyle {
    static func orgLight(_ look: OrgLightKeyStyle.Look) -> OrgLightKeyStyle { OrgLightKeyStyle(look: look) }
}

/// Words that are pressed as they stand (the rows of a question). Once they take no press they keep their ink, where the plain
/// style would draw them paler than the words beside them.
struct OrgLightWordsStyle: ButtonStyle { // ui-standard-ok: words with no key around them
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
}

extension ButtonStyle where Self == OrgLightWordsStyle {
    static var orgLightWords: OrgLightWordsStyle { OrgLightWordsStyle() }
}

/// The three dots of a card or a reply.
struct OrgLightDots: View {
    var body: some View {
        Image(systemName: "ellipsis").font(.callout.weight(.semibold)).foregroundStyle(OrgLightLook.quiet).frame(width: 28, height: 20).walnutTouchTarget()
            .dynamicTypeSize(...OrgLightLook.barText)
    }
}

/// A line that opens something under it, with its chevron after the words, or before them (`leads`).
struct OrgLightFold: View {
    let words: String
    let open: Bool
    var leads = false
    var body: some View {
        let mark = Image(systemName: "chevron.right").font(.caption.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
        HStack(spacing: 5) {
            if leads { mark }
            Text(words)
            if !leads { mark }
        }
        .font(.subheadline)
        .foregroundStyle(OrgLightLook.quiet)
        .frame(minHeight: 32)
        .walnutTouchTarget()
    }
}

/// A row that can get a key keeps the room of one: a press changes no height.
struct OrgLightKeyRoom: ViewModifier {
    /// Its height is given: nothing is added.
    var line: CGFloat? = nil
    @Environment(\.orgLightKeyLine) private var own
    @ScaledMetric(relativeTo: .subheadline) private var height: CGFloat = OrgLightLook.key
    func body(content: Content) -> some View { content.frame(minHeight: line == nil ? own ?? height : nil) }
}

/// What is left of the minute an answer he handled stands: a ring that empties. Gone once the minute is over.
struct OrgLightRing: View {
    let from: Date
    @State private var left: Double = 0
    @State private var over = false
    @ScaledMetric(relativeTo: .footnote) private var side: CGFloat = OrgLightKeysFit.ring
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            if !over {
                Circle().stroke(OrgLightLook.quiet.opacity(0.25), lineWidth: 2)
                Circle().trim(from: 0, to: left).stroke(OrgLightLook.quiet, style: .init(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
            }
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
        .task(id: from) {
            let rest = from.timeIntervalSinceNow + OrgAckStay.holdSeconds
            guard rest > 0 else { return over = true }
            over = false
            left = rest / OrgAckStay.holdSeconds
            if !still { withAnimation(.linear(duration: rest)) { left = 0 } }
            try? await Task.sleep(for: .seconds(rest))
            if !Task.isCancelled { over = true }
        }
    }
}

extension EnvironmentValues {
    @Entry var orgLightPage: OrgLightPage? = nil
    /// Folds a card he opened from a row of a group, back to that row; nil for one that stands open by itself.
    @Entry var orgLightFold: (@MainActor () -> Void)? = nil
}
