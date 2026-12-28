import SwiftUI
import UIKit

/// The threads merged into a card, each said on it where the merge was made (2026-12-25, the user's pick:
/// the old title itself): "Merged in: <title> · Undo", its time at the end. One quiet line among the card's
/// messages and no message: never unread, no Acknowledge. A merge that left something open has none, for
/// the words that say what is left name the thread themselves (server merged-from-line.ts). The rules are
/// the web's (thread-merged-in-model.ts, thread-merged-in.tsx).
struct OrgThreadMergedIn: Equatable, Identifiable {
    let id: String
    let title: String
    let at: String
    let by: String

    /// The merges with a line of their own, oldest first: each titled one no words on the card name. Pure.
    static func lines(_ t: OrgThread) -> [OrgThreadMergedIn] {
        guard let by = t.wasBy, !by.isEmpty else { return [] }
        let texts = [OrgThreadEntries.descriptionOf(t), OrgThreadEntries.earlierNote(t)].compactMap { $0 }
            + ([t.opener?.replies] + t.messages.map(\.replies)).flatMap { $0?.list ?? [] }.map(\.text)
        return by.compactMap { id, w in
            guard let title = w.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty,
                  !texts.contains(where: { names($0, id) }) else { return nil }
            return OrgThreadMergedIn(id: id, title: title, at: w.at, by: w.by)
        }.sorted { ($0.at, $0.id) < ($1.at, $1.id) }
    }

    /// A line of `text` names `id` as merged in, or as that was written before 2026-12-25. Pure.
    static func names(_ text: String, _ id: String) -> Bool {
        guard text.contains(id) else { return false }
        return text.components(separatedBy: "\n").contains {
            ($0.hasPrefix("Merged in: [") && $0.contains("(thread:\(id))")) || ($0.hasPrefix("From \"") && $0.contains("(\(id))"))
        }
    }

    /// `rows` with each line before the first message that came after its merge. Pure.
    static func placed(_ lines: [OrgThreadMergedIn], in rows: [OrgBoxRow]) -> [OrgBoxRow] {
        var out: [OrgBoxRow] = [], left = lines[...]
        for r in rows {
            while let m = left.first, let at = r.at, m.at < at { out.append(.merged(m)); left.removeFirst() }
            out.append(r)
        }
        return out + left.map { .merged($0) }
    }

    /// `c` is this merge: one of the same thread at another time is not. Pure.
    func isIts(_ c: OrgThread.Undoable) -> Bool { c.kind == "merge" && c.thread == id && c.at == at }

    /// `box` holds words of his that came with the merge of `thread`. Pure.
    static func came(_ box: OrgThreadBoxes.Box, from thread: String) -> Bool { box.messages.contains { $0.mergedFrom == thread } }

    /// What a card needs to draw them: those it was first drawn with, and its Undo.
    struct Drawn {
        let lines: [OrgThreadMergedIn]
        /// What he took back on this page.
        let undone: [OrgThread.Undoable]
        let busy: Bool
        let onUndo: (OrgThread.Undoable) -> Void
    }
}

/// One such line. Taken back, it stays where he pressed it and says what the thread is now.
struct OrgThreadMergedInLine: View {
    let line: OrgThreadMergedIn
    let thread: OrgThread
    let drawn: OrgThreadMergedIn.Drawn
    let now: Date
    /// Shows what came from it on this card; nil when nothing here did, and its title is words.
    let onShow: (() -> Void)?
    /// Its Undo at the row's end, after the time: never between the words of a title that goes on in the next line.
    var undoLast = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.orgFeedHold) private var hold

    private var undone: Bool { drawn.undone.contains(where: line.isIts) }
    private var change: OrgThread.Undoable? { undone ? nil : thread.undoable?.first(where: line.isIts) }

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 10) { words.fixedSize(horizontal: false, vertical: true); HStack { undo; Spacer(minLength: 8); time } }
            } else {
                // The words take what the key and the time leave, on more lines when they need them: the whole
                // title is what tells him which thread it was.
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    words.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    if !undoLast { undo.layoutPriority(1) }
                    Spacer(minLength: 8)
                    time
                    if undoLast { undo.padding(.leading, 8).layoutPriority(1) }
                }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .background { if let hold { Color.clear.modifier(OrgThreadFeedRowMark(hold: hold, key: rowKey)) } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.mergedIn")
    }

    @ViewBuilder
    private var words: some View {
        if undone {
            Text("\u{201C}\(line.title)\u{201D} is its own thread again").accessibilityIdentifier("org.thread.mergedIn.undone")
        } else if let onShow {
            Button(action: onShow) {
                Text("Merged in: ") + Text(line.title).foregroundStyle(Theme.tint)
            }
            .buttonStyle(.plain)
            .walnutTouchTarget()
            .accessibilityHint("Shows what came from it on this card")
            .accessibilityIdentifier("org.thread.mergedIn.show")
        } else {
            Text("Merged in: \(line.title)").accessibilityIdentifier("org.thread.mergedIn.words")
        }
    }

    private var time: some View { Text(orgBoxClock(line.at, now: now)).font(.caption).fixedSize() }

    @ViewBuilder
    private var undo: some View {
        if let change {
            OrgThreadChangeUndo(change: change, busy: drawn.busy, dot: !undoLast && !typeSize.isAccessibilitySize) { c in
                // What came with it leaves the card over this line: the line stays under his finger, the card's top gives way.
                hold?.hold(card: rowKey)
                drawn.onUndo(c)
            }
        }
    }

    /// Its own row for the scroll keeper, which never picks it by itself.
    private var rowKey: String { OrgThreadFeedHold.fieldKey("merged|\(thread.id)|\(line.id)") }
}

/// Brings the box it stands behind under the page's bar, once for each `ask`.
struct OrgShowBox: UIViewRepresentable {
    let ask: Int
    let hold: OrgThreadFeedHold?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    final class Coordinator { var shown = 0 }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.isUserInteractionEnabled = false
        return v
    }
    func updateUIView(_ view: UIView, context: Context) {
        guard context.coordinator.shown != ask else { return }
        context.coordinator.shown = ask
        let moves = !reduceMotion
        // After this draw is laid out: a line of handled messages may have opened over it.
        Task { @MainActor in
            var up = view.superview
            while let v = up, !(v is UIScrollView) { up = v.superview }
            guard let scroll = up as? UIScrollView else { return }
            scroll.layoutIfNeeded()
            let inset = scroll.adjustedContentInset
            let top = view.convert(view.bounds, to: scroll).minY - inset.top - 12
            let end = max(-inset.top, scroll.contentSize.height + inset.bottom - scroll.bounds.height)
            hold?.pageScrolls()
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: min(max(top, -inset.top), end)), animated: moves)
        }
    }
}
