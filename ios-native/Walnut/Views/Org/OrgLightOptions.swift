import SwiftUI
import UIKit

/// What a row of the choices is made of, for the view and for the chat, whose layout measures its rows before they are drawn.
enum OrgOptionLook {
    static let pad = (vertical: CGFloat(11), side: CGFloat(13))
    static let numberGap: CGFloat = 10
    static let least: CGFloat = 44

    static var name: UIFont { .systemFont(ofSize: TimelineTextStyler.bodyFont.pointSize, weight: .semibold) }
    /// The column of the numbers grows with the text.
    static func number(_ font: UIFont = TimelineTextStyler.bodyFont) -> CGFloat { max(14, ceil(font.pointSize * 0.9)) }

    /// The words of an option as one run: its name, then what it comes with.
    static func words(_ o: OrgThread.Option) -> (name: String, detail: String) {
        let shown = WalnutOptionLabel.shown(o.label)
        let detail = [o.detail ?? "", o.recommended == true || shown.marked ? WalnutOptionLabel.recommendedWord : ""].filter { !$0.isEmpty }
        return (shown.label, detail.joined(separator: " \u{00B7} "))
    }

    /// What the chat's layout gave the list: how tall each choice is, and how wide its numbers are.
    struct Measured: Equatable {
        let heights: [CGFloat]
        let number: CGFloat
    }
}

/// The choices of a question in one outlined list, numbered, and in its last row his own answer (`own`): on a card of the lighter
/// page, in the Card view and on a card in the chat. What he took is marked in its place, so his pick changes no height.
struct OrgLightOptions<Own: View>: View {
    let choices: [OrgThread.Option]
    /// He answered it: the rows stand, and take no press unless another can still be his (`changes`).
    var answered = false
    /// The id of the one he took; `ownTaken`: his own words answered it.
    var taken: String? = nil
    /// Those he took together, in place of one.
    var ticked: [String] = []
    var ownTaken = false
    var changes = false
    var disabled = false
    var idPrefix = "org.thread.option"
    var measured: OrgOptionLook.Measured? = nil
    /// Its last row is there.
    var owns = true
    /// That row alone, with no list around it: a box of its own. The field in it stays the same one.
    var framed = true
    let onPick: (OrgThread.Option) -> Void
    @ViewBuilder let own: Own

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(choices.enumerated()), id: \.element.id) { i, o in
                choice(o, i).overlay(alignment: .top) { if i > 0 { line } }
            }
            if owns {
                HStack(alignment: .top, spacing: 0) {
                    if !choices.isEmpty {
                        OrgLightNumber(words: "\(choices.count + 1)", taken: ownTaken, width: measured?.number)
                            .padding(.leading, OrgOptionLook.pad.side).padding(.top, LetterReplyField.verticalInset)
                    }
                    own
                }
                .frame(minHeight: measured == nil ? OrgOptionLook.least : nil)
                .overlay(alignment: .top) { if !choices.isEmpty { line } }
            }
        }
        .overlay { if framed { OrgLightLook.box.strokeBorder(OrgLightLook.line, lineWidth: 1).allowsHitTesting(false) } }
        .accessibilityElement(children: .contain)
    }

    private var line: some View { Rectangle().fill(OrgLightLook.line).frame(height: 0.5) }

    private func choice(_ o: OrgThread.Option, _ i: Int) -> some View {
        let mine = answered && (taken == o.id || ticked.contains(o.id)), words = OrgOptionLook.words(o)
        let name = Text(MarkdownParser.inline(words.name)).fontWeight(.semibold)
        return Button { onPick(o) } label: {
            HStack(alignment: .firstTextBaseline, spacing: OrgOptionLook.numberGap) {
                OrgLightNumber(words: "\(i + 1)", taken: mine, width: measured?.number)
                (words.detail.isEmpty ? name : name + Text("  \(words.detail)").foregroundStyle(OrgLightLook.quiet))
                    .font(.body)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: measured == nil)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .foregroundStyle(answered && !mine ? AnyShapeStyle(OrgLightLook.quiet) : AnyShapeStyle(.primary))
            .padding(.horizontal, OrgOptionLook.pad.side)
            .padding(.vertical, measured == nil ? OrgOptionLook.pad.vertical : 0)
            .frame(minHeight: OrgOptionLook.least)
            .frame(height: measured.flatMap { $0.heights.indices.contains(i) ? $0.heights[i] : nil })
            .contentShape(Rectangle())
        }
        .buttonStyle(.orgLightWords)
        .disabled(disabled || (answered && (mine || !changes)))
        .accessibilityLabel([words.name, words.detail].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(mine ? .isSelected : [])
        .accessibilityHint(answered && !mine && changes ? "Changes your choice" : "")
        .accessibilityIdentifier("\(idPrefix).\(o.id)")
    }
}

extension OrgLightOptions where Own == EmptyView {
    init(choices: [OrgThread.Option], answered: Bool = false, taken: String? = nil, changes: Bool = false, disabled: Bool = false, idPrefix: String = "org.thread.option",
         onPick: @escaping (OrgThread.Option) -> Void) {
        self.init(choices: choices, answered: answered, taken: taken, changes: changes, disabled: disabled, idPrefix: idPrefix, owns: false, onPick: onPick) { EmptyView() }
    }
}

/// The number of a choice, or the mark of the one he took.
private struct OrgLightNumber: View {
    let words: String
    let taken: Bool
    let width: CGFloat?
    @ScaledMetric(relativeTo: .body) private var own: CGFloat = 16
    var body: some View {
        ZStack(alignment: .leading) {
            Text(words).foregroundStyle(OrgLightLook.quiet).opacity(taken ? 0 : 1)
            if taken { Image(systemName: "checkmark").font(.footnote.weight(.bold)).foregroundStyle(.primary) }
        }
        .font(.body)
        .monospacedDigit()
        .lineLimit(1)
        .frame(width: width ?? own, alignment: .leading)
        .accessibilityHidden(true)
    }
}
