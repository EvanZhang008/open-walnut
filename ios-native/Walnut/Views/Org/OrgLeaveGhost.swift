import SwiftUI

/// What stands in a card's place when it leaves a list, or in an answer's place when it leaves its
/// card (experiment `threads_close_motion`): a solid grey box with diagonal stripes and a short
/// label, at once, for about three seconds, then it fades and what is below glides up. The user's
/// words (2026-12-04): "after I tap it, it turns grey for about three seconds, then fades"; "all of
/// these things, a whole thread or a card inside a thread, should be grey for a while, to give me
/// time to react"; 2026-12-05: "completely grey, with stripes" and, of ten styles, "5" (stripes
/// and a short "Acknowledged · <title>" label at the top left). The web draws the same
/// (`web/src/styles/thread-close-motion.css`).
enum OrgLeaveMotion {
    static let experimentID = "threads_close_motion"
    static func inForce(_ isOn: (String) -> Bool) -> Bool { isOn(experimentID) }

    /// How long the grey box stands before it fades.
    static let holdSeconds: Double = 3
    /// The fade.
    static let fadeSeconds: Double = 0.23
    /// The cards below gliding up into its place.
    static let glideSeconds: Double = 0.35

    /// A box his Follow up from its own field read (threads_box_input): never "Acknowledged".
    static let followedWord = "Followed up"

    /// What a leave's label says, from his own act on it a moment before (none: the agent or the
    /// state moved it).
    static func word(after edit: OrgThreadEdit?) -> String {
        switch edit {
        case .acknowledge?, .ackAnswer?, .ackAnswers?, .ackHeld?: return "Acknowledged"
        case .snooze(let until)?: return until.isEmpty ? "Back" : "Snoozed"
        case .reopen?: return "Reopened"
        case .branchOf?: return "Moved"
        default: return "Updated"
        }
    }

    /// The label: the word and the card's title (a box inside a card has its title above it already).
    static func label(_ word: String, title: String?) -> String {
        guard let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else { return word }
        return "\(word) \u{00B7} \(title)"
    }
}

/// The grey box itself: solid (nothing of what it covers shows through), diagonal stripes, the
/// label in the top left on the box's own grey, two lines at most.
struct OrgLeaveGhost: View {
    let label: String
    var cornerRadius: CGFloat = Theme.Radius.notice

    /// The stripes' tile, as the design page draws them: 5 pt lines every 14 pt, rising to the right.
    static let stripeWidth: CGFloat = 5
    static let stripePeriod: CGFloat = 14
    /// The ground and the stripes: the text colour at 9 % and 18 % over the card's own colour.
    static let groundInk = 0.09
    static let stripeInk = 0.18

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        ZStack(alignment: .topLeading) {
            shape.fill(Color(uiColor: .secondarySystemGroupedBackground))
            shape.fill(Color.primary.opacity(Self.groundInk))
            Canvas { ctx, size in
                // Over the 9 % ground, lines that read as 18 % in all.
                let ink = Color.primary.opacity((Self.stripeInk - Self.groundInk) / (1 - Self.groundInk))
                var path = Path()
                var x: CGFloat = -size.height
                let step = Self.stripePeriod * 2.squareRoot()
                while x < size.width + size.height {
                    path.move(to: CGPoint(x: x, y: size.height))
                    path.addLine(to: CGPoint(x: x + size.height, y: 0))
                    x += step
                }
                ctx.stroke(path, with: .color(ink), lineWidth: Self.stripeWidth)
            }
            .clipShape(shape)
            Text(label)
                .font(.caption)
                // Darker than `.secondary`: on the 9 % grey it reads 4.5:1 (the caption's floor).
                .foregroundStyle(Theme.secondaryOnCard)
                .lineLimit(2)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background {
                    ZStack {
                        Theme.Radius.shape(Theme.Radius.sm).fill(Color(uiColor: .secondarySystemGroupedBackground))
                        Theme.Radius.shape(Theme.Radius.sm).fill(Color.primary.opacity(Self.groundInk))
                    }
                }
                .padding(.top, 8)
                .padding(.leading, 8)
                .padding(.trailing, 12)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityIdentifier("org.thread.leaving")
    }
}

/// A leaving card or box: what was drawn there stays for its size, covered by the grey box, and
/// takes no taps. It stands `holdSeconds`, fades, then asks to be taken away (`onDone`), which runs
/// in an animation so what is below glides up (with Reduce Motion: no glide). A modifier, so the
/// row keeps its own identity (its open Conversation, its folds) while it leaves; `label` nil:
/// the row as it is. `held`: a card around it is leaving too, so this one waits under that one's
/// grey box and never shrinks the card while it stands.
struct OrgLeaving: ViewModifier {
    let label: String?
    var cornerRadius: CGFloat = Theme.Radius.notice
    var held = false
    let onDone: () -> Void
    @State private var faded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .allowsHitTesting(label == nil)
            .accessibilityHidden(label != nil)
            .overlay { if let label { OrgLeaveGhost(label: label, cornerRadius: cornerRadius) } }
            // One layer: as it fades, the row under the grey box never shows through it.
            .compositingGroup()
            .opacity(label != nil && faded ? 0 : 1)
            .task(id: "\(label ?? "")|\(held)") {
                faded = false
                guard let label, !held else { return }
                // The control he pressed is gone: VoiceOver says what took its place.
                AccessibilityNotification.Announcement(label).post()
                try? await Task.sleep(for: .seconds(OrgLeaveMotion.holdSeconds))
                guard !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: OrgLeaveMotion.fadeSeconds)) { faded = true }
                try? await Task.sleep(for: .seconds(OrgLeaveMotion.fadeSeconds))
                guard !Task.isCancelled else { return }
                if reduceMotion { onDone() } else { withAnimation(.easeInOut(duration: OrgLeaveMotion.glideSeconds)) { onDone() } }
            }
    }
}

/// Which rows of some lists are leaving: a row that was drawn and is no more keeps its place as a
/// grey box until it has gone (`OrgLeaving`); a row that comes back while its box stands (a refused
/// write, news on it) is drawn again at once. The lists it last saw are kept, so the very draw in
/// which a row goes already draws its grey box in its place, under the same id: the row keeps its
/// view (its size, its state) and nothing below moves. Generic over the row, so a thread list and
/// a card's boxes keep the same rules. Pure but for the clock the caller gives.
struct OrgLeaveBook<Row: Identifiable & Equatable> where Row.ID == String {
    struct Leave: Equatable {
        let row: Row
        /// The list it left ("needs", a card's id).
        let list: String
        /// The row drawn above it then, so it stands under that one again; nil: it was first.
        let after: String?
        let index: Int
        let label: String
    }

    private(set) var leaves: [String: Leave] = [:]
    /// The lists as last noted.
    private(set) var seen: [String: [Row]] = [:]

    var isEmpty: Bool { leaves.isEmpty }

    /// The leaves `new` makes of the lists last seen, beside those already standing: each row gone
    /// from its list leaves there; a leave whose row is back in its own list ends.
    private func leaves(for new: [String: [Row]], label: (Row) -> String) -> [String: Leave] {
        var out = leaves
        for (list, rows) in new {
            let ids = Set(rows.map(\.id))
            for (id, l) in out where l.list == list && ids.contains(id) { out[id] = nil }
        }
        for (list, rows) in seen {
            let still = Set((new[list] ?? []).map(\.id))
            for (i, r) in rows.enumerated() where !still.contains(r.id) && out[r.id] == nil {
                out[r.id] = Leave(row: r, list: list, after: i > 0 ? rows[i - 1].id : nil, index: i, label: label(r))
            }
        }
        return out
    }

    /// The lists drawn now: what `drawn` showed becomes standing. `on` false (the switch off, a
    /// page that hides its cards): no leave, the lists only remembered.
    mutating func note(_ new: [String: [Row]], on: Bool, label: (Row) -> String) {
        leaves = on ? leaves(for: new, label: label) : [:]
        seen = new
    }

    /// The leave of `id` is over.
    mutating func done(_ id: String) { leaves[id] = nil }

    /// Every leave ends and nothing is remembered (a page that hides its cards).
    mutating func clear() { leaves = [:]; seen = [:] }

    /// These rows go without a grey box: the lists last seen forget them, so the next draw that
    /// lacks them makes no leave (greyed cards whose timer ran out, `OrgAckStay`, have stood already).
    mutating func forget(_ ids: Set<String>) {
        guard !ids.isEmpty else { return }
        for (list, rows) in seen { seen[list] = rows.filter { !ids.contains($0.id) } }
        for id in ids { leaves[id] = nil }
    }

    /// One row of a list as drawn: the row, and its leave while it is leaving (its grey box).
    struct Drawn: Identifiable {
        let row: Row
        var leave: Leave? = nil
        var id: String { row.id }
    }

    /// Each list of `new` with its leaving rows back in their places, those this draw makes too; a row
    /// leaving another list is held back until its grey box has gone, so one row is never drawn twice.
    func drawn(_ new: [String: [Row]], on: Bool, label: (Row) -> String) -> [String: [Drawn]] {
        let all = on ? leaves(for: new, label: label) : [:]
        var out: [String: [Drawn]] = [:]
        for (list, rows) in new {
            var drawn: [Drawn] = rows.filter { r in all[r.id].map { $0.list == list } ?? true }.map { Drawn(row: $0) }
            let here = Set(rows.map(\.id))
            for l in all.values.filter({ $0.list == list && !here.contains($0.row.id) }).sorted(by: { $0.index < $1.index }) {
                if let after = l.after, let i = drawn.firstIndex(where: { $0.id == after }) {
                    drawn.insert(Drawn(row: l.row, leave: l), at: i + 1)
                } else {
                    drawn.insert(Drawn(row: l.row, leave: l), at: min(l.after == nil ? 0 : l.index, drawn.count))
                }
            }
            out[list] = drawn
        }
        return out
    }

    /// The rows standing as grey boxes in `drawn`: a list the book does not keep (a fold) leaves them out.
    static func leaving(_ drawn: [String: [Drawn]]) -> Set<String> {
        Set(drawn.values.flatMap { $0.compactMap { $0.leave?.row.id } })
    }
}
