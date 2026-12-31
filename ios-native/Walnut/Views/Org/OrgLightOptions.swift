import SwiftUI

/// The choices of a question in one outlined list, numbered, and in its last row his own answer (`own`): on a card of the lighter
/// page and in the Card view. What he took is marked in its place, so his pick changes no height.
struct OrgLightOptions<Own: View>: View {
    let choices: [OrgThread.Option]
    /// He answered it: the rows stand, and take no press unless another can still be his (`changes`).
    var answered = false
    /// The id of the one he took.
    var taken: String? = nil
    var changes = false
    var disabled = false
    var idPrefix = "org.thread.option"
    /// Its last row is there.
    var owns = true
    let onPick: (OrgThread.Option) -> Void
    @ViewBuilder let own: Own

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(choices.enumerated()), id: \.element.id) { i, o in
                if i > 0 { line }
                choice(o, i + 1)
            }
            if owns {
                if !choices.isEmpty { line }
                HStack(alignment: .center, spacing: 0) {
                    if !choices.isEmpty { OrgLightNumber(words: "\(choices.count + 1)", taken: false).padding(.leading, 12) }
                    own
                }
                .frame(minHeight: 44)
            }
        }
        .clipShape(OrgLightLook.box)
        .overlay { OrgLightLook.box.strokeBorder(OrgLightLook.line, lineWidth: 1).allowsHitTesting(false) }
        .accessibilityElement(children: .contain)
    }

    private var line: some View { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5) }

    private func choice(_ o: OrgThread.Option, _ n: Int) -> some View {
        let mine = answered && taken == o.id, shown = WalnutOptionLabel.shown(o.label), recommended = o.recommended == true || shown.marked
        let name = Text(MarkdownParser.inline(shown.label)).fontWeight(.semibold)
        let detail = [o.detail.flatMap { $0.isEmpty ? nil : $0 }, recommended ? WalnutOptionLabel.recommendedWord : nil].compactMap { $0 }.joined(separator: " \u{00B7} ")
        return Button { onPick(o) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                OrgLightNumber(words: "\(n)", taken: mine)
                (detail.isEmpty ? name : name + Text("  \(detail)").foregroundStyle(OrgLightLook.quiet))
                    .font(.subheadline)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.orgLightWords)
        .disabled(disabled || (answered && (mine || !changes)))
        .accessibilityLabel("\(shown.label)\(detail.isEmpty ? "" : ", \(detail)")")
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
    @ScaledMetric(relativeTo: .subheadline) private var width: CGFloat = 20
    var body: some View {
        ZStack(alignment: .leading) {
            Text(words).foregroundStyle(OrgLightLook.quiet).opacity(taken ? 0 : 1)
            if taken { Image(systemName: "checkmark").fontWeight(.bold) }
        }
        .font(.subheadline)
        .monospacedDigit()
        .frame(width: width, alignment: .leading)
        .accessibilityHidden(true)
    }
}
