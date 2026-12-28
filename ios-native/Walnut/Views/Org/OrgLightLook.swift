import SwiftUI
import UIKit

/// The looks the lighter Threads page adds (`OrgLight`): the handled ground, its keys, and the few colours the app has none for.
enum OrgLightLook {
    static let box = RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous)
    /// Words on the handled ground and under a title: 4.5:1 on both.
    static let quiet = Theme.secondaryOnCard
    static let edge: CGFloat = 1.5
    /// How tall a key is at the usual text size.
    static let key: CGFloat = 36

    /// The page's own ground, the card's and a reply's.
    static let page = Color(uiColor: .systemGroupedBackground)
    static let card = OrgKeysBelowLook.card
    static let reply = OrgKeysBelowLook.box
    /// What floats over the page: the bar's keys and the list.
    static let floating = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .tertiarySystemGroupedBackground : .init(white: 0.99, alpha: 1) })

    /// The stripes' own ground, plain under what he did: those words stand on no line.
    static let handled = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.165, alpha: 1) : UIColor(white: 0.91, alpha: 1) } // ui-standard-ok: the stripes' ground

    /// One tile of the stripes, for light and for dark. Drawn once.
    static let stripes: UIColor = {
        func tile(_ ground: UIColor, _ line: UIColor) -> UIColor {
            let side: CGFloat = 20
            let picture = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { c in
                ground.setFill()
                c.fill(CGRect(x: 0, y: 0, width: side, height: side))
                line.setStroke()
                c.cgContext.setLineWidth(5)
                for x in [-side, 0, side] {
                    c.cgContext.move(to: CGPoint(x: x - 5, y: side + 5))
                    c.cgContext.addLine(to: CGPoint(x: x + side + 5, y: -5))
                }
                c.cgContext.strokePath()
            }
            return UIColor(patternImage: picture)
        }
        let light = tile(handled.resolvedColor(with: .init(userInterfaceStyle: .light)), UIColor(white: 0.898, alpha: 1)) // ui-standard-ok: the stripes' two greys
        let dark = tile(handled.resolvedColor(with: .init(userInterfaceStyle: .dark)), UIColor(white: 0.2, alpha: 1)) // ui-standard-ok: the stripes' two greys
        return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
    }()
}

/// The striped grey of what he handled.
struct OrgLightStripes: UIViewRepresentable {
    func makeUIView(context: Context) -> Stripes { Stripes() }
    func updateUIView(_ view: Stripes, context: Context) {}

    final class Stripes: UIView {
        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            paint()
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: Stripes, _) in view.paint() }
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
        /// A pattern is no colour a layer resolves again by itself when the phone goes dark.
        private func paint() { backgroundColor = OrgLightLook.stripes.resolvedColor(with: traitCollection) }
    }
}

/// The page's keys: a white capsule with an ink edge (Acknowledge, Next), the same filled (the floating key, Send), and a
/// quiet word (Reply, Undo).
struct OrgLightKeyStyle: ButtonStyle { // ui-standard-ok: the page's approved keys, an ink edge on white, which the family has no role for
    enum Look { case outlined, filled, quiet, tinted }
    let look: Look
    @Environment(\.isEnabled) private var enabled
    @ScaledMetric(relativeTo: .callout) private var height: CGFloat = OrgLightLook.key

    func makeBody(configuration: Configuration) -> some View {
        let plain = look == .quiet || look == .tinted
        configuration.label
            .font(.callout.weight(plain ? .regular : .semibold))
            .lineLimit(1)
            .foregroundStyle(look == .filled ? Color(uiColor: .systemBackground) : look == .tinted ? Theme.tint : look == .quiet ? OrgLightLook.quiet : .primary)
            .padding(.horizontal, plain ? 6 : 14)
            .frame(minHeight: height)
            .background { if !plain { Capsule().fill(look == .filled ? Color(uiColor: .label) : OrgLightLook.reply) } }
            .overlay { if look == .outlined { Capsule().strokeBorder(Color(uiColor: .label), lineWidth: OrgLightLook.edge) } }
            .opacity(!enabled ? 0.5 : configuration.isPressed ? 0.6 : 1)
            .walnutTouchTarget()
    }
}

extension ButtonStyle where Self == OrgLightKeyStyle {
    static func orgLight(_ look: OrgLightKeyStyle.Look) -> OrgLightKeyStyle { OrgLightKeyStyle(look: look) }
}

/// Words that are pressed as they stand: what he did, and the rows of a question. Once they take no press they keep their ink,
/// where the plain style would draw them paler than the handled words beside them.
struct OrgLightWordsStyle: ButtonStyle { // ui-standard-ok: words with no key around them
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
}

extension ButtonStyle where Self == OrgLightWordsStyle {
    static var orgLightWords: OrgLightWordsStyle { OrgLightWordsStyle() }
}

/// The red dot and what it asks, or the word for what he did in the dot's place: the words begin at one line either way.
struct OrgLightStatus: View {
    let words: String
    let asks: Bool
    var strong = false
    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(asks ? Theme.danger : .clear).frame(width: 6, height: 6)
            Text(words).font(.subheadline.weight(asks || strong ? .semibold : .regular)).lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}
