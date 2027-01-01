import SwiftUI
import UIKit

/// The one row under an answer, on a card of the lighter page and on a card in the chat: its time, its three dots once he tapped
/// it, and its keys at the right. Where the letters leave no room the keys have a line of their own, or each its own. It keeps its
/// height whatever stands in it: that is the one with the most in it, Undo beside "Acknowledged".
struct OrgLightAnswerRow<Time: View, Dots: View, Keys: View>: View {
    let stacks: Bool
    /// How tall each line is, where the chat's layout measured it.
    var line: CGFloat? = nil
    /// And on how many lines the keys stand there (`OrgLightKeysFit`).
    var lines = 1
    /// He taps its time: the dots come or go.
    var onTime: (() -> Void)? = nil
    @ViewBuilder let time: Time
    @ViewBuilder let dots: Dots
    @ViewBuilder let keys: Keys

    var body: some View {
        let gap: CGFloat = line == nil ? 4 : 0
        let layout = stacks ? AnyLayout(VStackLayout(alignment: .leading, spacing: gap)) : AnyLayout(HStackLayout(spacing: 6))
        layout {
            HStack(spacing: 6) {
                time.font(.footnote).foregroundStyle(OrgLightLook.quiet).lineLimit(1).fixedSize(horizontal: !stacks, vertical: false)
                dots
            }
            .frame(minHeight: line == nil ? 28 : nil)
            .frame(height: line)
            .contentShape(Rectangle())
            .onTapGesture { onTime?() }
            if !stacks { Spacer(minLength: 0) }
            if !stacks {
                // All the room the time leaves; where that is short a word gives way, never the time or a key.
                HStack(spacing: OrgLightKeysFit.gap) { keys }.fixedSize(horizontal: false, vertical: true).frame(height: line).layoutPriority(1)
            } else if let line {
                OrgLightKeysFit.layout(lines > 1, gap: 0) { keys.environment(\.orgLightKeyLine, line) }.frame(height: line * CGFloat(lines), alignment: .topLeading)
            } else {
                ZStack(alignment: .topLeading) {
                    fits {
                        Button {} label: { Text(OrgAckStay.undoWord) }.buttonStyle(.orgLight(.tinted))
                        OrgLightDone(from: .distantPast, id: "", onFold: nil)
                    }.hidden().accessibilityHidden(true)
                    fits { keys }
                }
            }
        }
        .modifier(OrgLightKeyRoom(line: line))
    }
}

extension OrgLightAnswerRow {
    private func fits<K: View>(@ViewBuilder _ keys: () -> K) -> some View {
        let keys = keys()
        return ViewThatFits(in: .horizontal) {
            OrgLightKeysFit.layout(false) { keys }.fixedSize()
            OrgLightKeysFit.layout(true) { keys }
        }
    }
}

/// How the keys of an answer stand once they have left the line of its time: beside each other, or where that is too wide one under
/// the other. The list asks SwiftUI for the room; the chat's layout measures the same arrangement before anything is drawn.
enum OrgLightKeysFit {
    static let gap: CGFloat = 6, word: CGFloat = 5, ring: CGFloat = 11
    /// On each side of a word that is a key.
    static let side: CGFloat = 6
    /// A key too wide even for a line of its own has smaller letters.
    static let least: CGFloat = 0.5

    static func layout<K: View>(_ under: Bool, gap: CGFloat = 4, @ViewBuilder _ keys: () -> K) -> some View {
        (under ? AnyLayout(VStackLayout(alignment: .leading, spacing: gap)) : AnyLayout(HStackLayout(spacing: Self.gap))) { keys() }
    }
    /// How many lines "Undo" and "Acknowledged" with its ring take of `room`, in `font`. Pure.
    static func lines(room: CGFloat, font: UIFont, ring: CGFloat) -> Int {
        func wide(_ s: String) -> CGFloat { ceil((s as NSString).size(withAttributes: [.font: font]).width) }
        return wide(OrgAckStay.undoWord) + side * 2 + gap + wide(OrgStatusWords.acknowledged) + word + ceil(ring) <= room ? 1 : 2
    }
}

extension EnvironmentValues {
    /// How tall a key of an answer is, where the chat's layout gave each its line.
    @Entry var orgLightKeyLine: CGFloat? = nil
}

/// "Acknowledged", with what is left of its minute: a press folds it now.
struct OrgLightDone: View {
    /// When he was through with it, by this phone's clock; nil: its minute is over.
    let from: Date?
    let id: String
    let onFold: (() -> Void)?

    var body: some View {
        Button { onFold?() } label: {
            HStack(spacing: OrgLightKeysFit.word) {
                Text(OrgStatusWords.acknowledged).font(.subheadline).lineLimit(1).minimumScaleFactor(OrgLightKeysFit.least)
                if let from { OrgLightRing(from: from) }
            }
            .foregroundStyle(OrgLightLook.quiet)
            .modifier(OrgLightKeyRoom())
            .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .disabled(onFold == nil)
        .accessibilityHint("Folds it now")
        .accessibilityIdentifier(id)
    }
}

/// A box as it stands at rest: his words he left in it unsent, else `words`.
struct OrgLightStand: View {
    /// What his words are kept as till they are sent.
    let draft: String
    var words = ""
    let label: String
    let id: String
    var edge = MessageBoxEdge.outlined
    /// False: another box of the same draft says them.
    var tells = true
    let write: () -> Void
    let speak: () -> Void

    var body: some View {
        let holds = tells && OrgLight.hasWords(draft), typed = holds ? OrgThreadEntries.flat(ComposerDrafts.shared.draft(draft)) : ""
        let his = typed.isEmpty ? "A picture" : typed
        OrgBoxFieldStand(words: holds ? his : words, label: holds ? "\(label). Not sent yet: \(his)" : label, id: id, edge: edge, typed: holds, write: write, speak: speak)
    }
}
