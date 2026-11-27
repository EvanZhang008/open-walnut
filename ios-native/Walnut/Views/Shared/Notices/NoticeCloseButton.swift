import SwiftUI
import UIKit

/// The one X of every card and notice on the phone (2026-11-22, the user: "why there is no x so that i
/// cna close"; the standing rule: every card or notice in front of him has a visible close). The web's
/// `NoticeClose` (web/src/components/common/NoticeClose.tsx): an `xmark` in caption semibold, the
/// secondary grey, in a 44 pt square (`NoticeCard.closeSide`) whose glyph stays small.
///
/// `reach` is how far the square reaches past its card's padding at the top, trailing and bottom
/// edges, so the X takes a full finger without growing the card (12 on a card padded 12; 0 in a row
/// of keys, where it stands like any other key).
///
/// What closing means is the caller's, and it never answers anything: a state banner hides until its
/// words change (`ClosableNotice`), a toast, a receipt or an offer goes now, and a card that waits on
/// an answer folds to one line (`AskFold`) while the ask stays the task's.
/// tests/web/ios-notice-close-guard.test.ts holds every card and notice to it.
struct NoticeCloseButton: View {
    static let symbol = "xmark"

    let accessibilityID: String
    let label: String
    let reach: CGFloat
    let height: CGFloat
    let action: () -> Void

    /// `height`: the square's height when the band it sits in is shorter than a finger (the demo's
    /// 24 pt label under the status bar), so its touch never covers the bar under the band.
    init(_ accessibilityID: String, label: String = "Dismiss", reach: CGFloat = 12,
         height: CGFloat = NoticeCard.closeSide, action: @escaping () -> Void) {
        self.accessibilityID = accessibilityID
        self.label = label
        self.reach = reach
        self.height = height
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: Self.symbol)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: NoticeCard.closeSide, height: height)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // The 44 pt square reaches past the card's padding instead of growing it.
        .padding(.top, -reach)
        .padding(.trailing, -reach)
        .padding(.bottom, -reach)
        .accessibilityLabel(label)
        .accessibilityIdentifier(accessibilityID)
    }

    /// The same X for a UIKit view (a timeline cell's strip): the glyph, its size and colour, the
    /// words and the identifier. The caller gives it a `NoticeCard.closeSide` square.
    @MainActor
    static func uiButton(_ accessibilityID: String, label: String = "Dismiss",
                         action: @escaping () -> Void) -> UIButton {
        let button = UIButton(type: .system)
        let glyph = UIImage.SymbolConfiguration(textStyle: .caption1)
            .applying(UIImage.SymbolConfiguration(weight: .semibold))
        button.setImage(UIImage(systemName: symbol, withConfiguration: glyph), for: .normal)
        button.tintColor = .secondaryLabel
        button.accessibilityLabel = label
        button.accessibilityIdentifier = accessibilityID
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }
}

/// A notice whose X hides it until `key` changes (its words, or the state it tells), the web's
/// `useNoticeDismiss`. Hidden only here and only while this view lives: the state that drew it is
/// untouched, so when that state goes and comes back (offline again, a new error) the notice shows
/// again. A notice in a `List` whose row a count above it depends on keeps its closed state at its
/// site instead, so the row itself goes.
struct ClosableNotice<Content: View>: View {
    let key: String
    private let content: (_ close: @escaping () -> Void) -> Content
    @State private var closedKey: String?

    init(key: String, @ViewBuilder content: @escaping (_ close: @escaping () -> Void) -> Content) {
        self.key = key
        self.content = content
    }

    var body: some View {
        if closedKey != key {
            content({ closedKey = key })
        }
    }
}

/// A card that waits on the person's answer, folded by its X to one line (2026-11-23, the user, of a
/// question card over a session chat, asking for a way to collapse it). Folding never answers and
/// never denies: the line says what still waits and a tap opens the card again where it was. The
/// card stays alive while folded (only drawn at no height), so a half-made answer, its picks and a
/// typed note, is still there when it opens. The web's `AskFoldLine` (components/actions/AskFold.tsx).
struct AskFold<Card: View>: View {
    @Binding var folded: Bool
    let words: String
    let accessibilityID: String
    /// Around the line: the margins the card keeps outside its own frame, so the line sits where
    /// the card did.
    let lineInsets: EdgeInsets
    private let card: Card

    init(folded: Binding<Bool>, words: String = AskFoldLine.waitingWords, accessibilityID: String,
         lineInsets: EdgeInsets = EdgeInsets(), @ViewBuilder card: () -> Card) {
        _folded = folded
        self.words = words
        self.accessibilityID = accessibilityID
        self.lineInsets = lineInsets
        self.card = card()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if folded {
                AskFoldLine(words: words, accessibilityID: accessibilityID) { folded = false }
                    .padding(lineInsets)
            }
            card
                .frame(height: folded ? 0 : nil, alignment: .top)
                .opacity(folded ? 0 : 1)
                .allowsHitTesting(!folded)
                .accessibilityHidden(folded)
        }
        // A field of the folded card keeps no keyboard up over a page it no longer shows.
        .onChange(of: folded) { _, now in
            if now { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        }
    }
}

/// The folded ask's one line: the "needs you" dot, what still waits, and Show. The whole line is the
/// tap target.
struct AskFoldLine: View {
    static let waitingWords = "Waiting for your answer"

    let words: String
    let accessibilityID: String
    let show: () -> Void

    var body: some View {
        Button(action: show) {
            HStack(spacing: Theme.Space.sm) {
                Circle()
                    .fill(Theme.warning)
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
                Text(words)
                    .font(Theme.TextSize.md.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: Theme.Space.sm)
                Text("Show")
                    .font(Theme.TextSize.md.weight(.semibold))
                    .foregroundStyle(Theme.tint)
            }
            .padding(.horizontal, Theme.Space.md)
            .frame(maxWidth: .infinity, minHeight: Theme.Control.target, alignment: .leading)
            .walnutCard(padding: 0, frosted: true)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words)
        .accessibilityHint("Shows it again")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(accessibilityID)
    }
}
