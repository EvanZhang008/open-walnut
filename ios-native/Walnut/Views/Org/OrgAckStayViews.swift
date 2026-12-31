import SwiftUI

/// What a group head shows while it holds greyed cards (`OrgAckStay`): "· 2 acknowledged, 1 handled"
/// after its count (`OrgAckStay.stayedWords`), and one small pie of the time left, moving in 12 steps
/// of 25 s (no pie with Reduce Motion).
struct OrgAckStayCount: View {
    let greyed: OrgAckStay.Greyed
    let end: Date?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let words = OrgAckStay.stayedWords(greyed)
        HStack(spacing: 4) {
            Text("\u{00B7} \(words)")
                .font(.footnote)
                .foregroundStyle(.secondary)
            if let end, !reduceMotion { OrgAckPie(end: end) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words)
    }
}

/// The pie: the time gone a wedge of a faint disk, redrawn once a step (no per-frame work).
struct OrgAckPie: View {
    let end: Date
    static let size: CGFloat = 10

    var body: some View {
        let step = OrgAckStay.holdSeconds / Double(OrgAckStay.pieSteps)
        TimelineView(.periodic(from: end.addingTimeInterval(-OrgAckStay.holdSeconds), by: step)) { ctx in
            let share = OrgAckStay.pieShare(now: ctx.date, end: end)
            ZStack {
                Circle().fill(Color.secondary.opacity(0.22))
                OrgPieSlice(share: share).fill(Color.secondary)
            }
            .frame(width: Self.size, height: Self.size)
        }
        .accessibilityHidden(true)
    }
}

/// The share of the disk still left, from twelve o'clock clockwise.
struct OrgPieSlice: Shape {
    var share: Double
    func path(in rect: CGRect) -> Path {
        var p = Path()
        guard share > 0 else { return p }
        let c = CGPoint(x: rect.midX, y: rect.midY)
        p.move(to: c)
        p.addArc(center: c, radius: min(rect.width, rect.height) / 2, startAngle: .degrees(-90),
                 endAngle: .degrees(-90 + 360 * share), clockwise: false)
        p.closeSubpath()
        return p
    }
}

/// On a greyed card, where its controls were: "Acknowledged" with a check, small-key size.
struct OrgAckStayPill: View {
    /// "Acknowledged", or "Replied" on a box his Follow up from its own field read.
    var word = OrgStatusWords.acknowledged
    /// The check alone, its word read only by a screen reader: beside an Undo key at the largest text
    /// sizes, where the two whole would not fit the line's room (`OrgAckKeySlot`).
    var compact = false
    var body: some View {
        Label(word, systemImage: "checkmark")
            .labelStyle(OrgAckPillLabelStyle(compact: compact))
            .font(.footnote.weight(.medium))
            .foregroundStyle(Theme.secondaryOnCard)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Color(uiColor: .systemGroupedBackground), in: Capsule())
            // One word for a screen reader, once.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(word)
            .accessibilityIdentifier("org.thread.acked")
    }
}

/// The pill's label: the check and its word, or the check alone (`OrgAckStayPill.compact`).
struct OrgAckPillLabelStyle: LabelStyle {
    let compact: Bool
    @ViewBuilder
    func makeBody(configuration: Configuration) -> some View {
        if compact { configuration.icon } else { Label(configuration) }
    }
}

/// A greyed card's ground: the text colour mixed 9 % into the card (15 % in dark).
enum OrgAckStayLook {
    static func ground(_ scheme: ColorScheme) -> Double { scheme == .dark ? 0.15 : 0.09 }
    /// Its words, at 68 % over that ground.
    static let ink = 0.68
}

/// A greyed card's words: the primary ones at 68 %, the secondary and tertiary in the card's
/// darker secondary (it reads 4.5:1 on the grey ground). Off: the hierarchy's own three levels.
/// One shape either way, so greying a card keeps its view (its open Conversation, its folds).
struct OrgAckStayInk: ViewModifier {
    let on: Bool
    /// The card's own ground is grey already (threads_keys_below): its quiet words take the darker secondary too.
    var onGrey = false
    func body(content: Content) -> some View {
        content.foregroundStyle(
            on ? AnyShapeStyle(Color.primary.opacity(OrgAckStayLook.ink)) : AnyShapeStyle(.primary),
            on || onGrey ? AnyShapeStyle(Theme.secondaryOnCard) : AnyShapeStyle(.secondary),
            on ? AnyShapeStyle(Theme.secondaryOnCard) : AnyShapeStyle(.tertiary))
    }
}

extension EnvironmentValues {
    /// Inside a card standing greyed after his Acknowledge (`OrgAckStay`).
    @Entry var orgAckStayed = false
    /// That card is greyed by his Snooze: he read nothing, so each conversation keeps its own status.
    @Entry var orgAckSnoozed = false
    /// Inside one box (or entry) of a card standing greyed after his Acknowledge of it alone: its
    /// "Acknowledged" takes its Acknowledge's place in its foot.
    @Entry var orgAckStayedBox = false
    /// That box was greyed by his Follow up from its own field: "Replied" in its foot.
    @Entry var orgAckFollowedBox = false
    /// The card the reader's focus goes to after his Acknowledge greyed the card before it whole:
    /// `"<thread id>#<n>"`, a fresh `n` per press.
    @Entry var orgAckFocusCard: String? = nil
    /// The greyed boxes of this card whose greying press his Undo can take back (`OrgAckStayUndo`),
    /// and the Undo itself (the box's ack id; nil: the card's).
    @Entry var orgAckUndoBoxes: Set<String> = []
    @Entry var orgAckUndo: ((String?) -> Void)? = nil
    /// The box his Undo just put back live, for the reader's focus to go to its Acknowledge:
    /// `"<thread id>\n<ack id>#<n>"`, a fresh `n` per Undo.
    @Entry var orgAckRestoreFocus: String? = nil
}

/// Every Undo that comes where the key he pressed stood is drawn in this: `key` gets the press to use, which does nothing at
/// first (`OrgAckStay.undoTakes`).
struct OrgAckUndoPress<Key: View>: View {
    let action: () -> Void
    @ViewBuilder let key: (@escaping () -> Void) -> Key
    @State private var cameAt = Date()
    var body: some View { key { if OrgAckStay.undoTakes(cameAt: cameAt) { action() } } }
}

/// The Undo beside the word of a card or box his Acknowledge greyed: the phone's one small grey key
/// (the button family's secondary small, as Reopen), the one control of the greyed card that works.
struct OrgAckUndoKey: View {
    /// Small words on the line over an input box in use, which keeps its height.
    var small = false
    let action: () -> Void
    var body: some View {
        OrgAckUndoPress(action: action) { press in
            if small {
                Button(action: press) {
                    Text(OrgAckStay.undoWord).font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondaryOnCard).walnutTouchTarget()
                }
                .buttonStyle(.plain)
            } else {
                Button(action: press) { Text(OrgAckStay.undoWord).lineLimit(1) }
                    .buttonStyle(.walnut(.secondary, size: .small))
            }
        }
        .accessibilityLabel(OrgAckStay.undoWord)
        .accessibilityHint("Takes back this Acknowledge")
        .accessibilityIdentifier("org.thread.ackUndo")
    }
}

/// "Hide all acknowledged" (`OrgAckStay.hideAll`), beside a greyed card's Undo (experiment threads_ack_clear): every greyed card of the list
/// goes now, as when the wait runs out. A folded card has no room for it.
struct OrgAckClearKey: View {
    static let experimentID = "threads_ack_clear"
    let action: () -> Void
    var body: some View {
        Button(action: action) { ViewThatFits(in: .horizontal) { Text(OrgAckStay.hideAll).lineLimit(1).fixedSize(); Text(OrgAckStay.hideAllShort).lineLimit(1) } }
            .buttonStyle(.walnut(.tool, size: .small))
            .accessibilityLabel(OrgAckStay.hideAll)
            .accessibilityHint("Every acknowledged card on this list goes now")
            .accessibilityIdentifier("org.thread.ackClear")
    }
}

/// The reader's focus on a box's Acknowledge (`OrgThreadBoxStack`): after his press on one box it
/// goes to the same card's next box Acknowledge. It hides the key too (`orgDrawnHidden`), inside the
/// focus: on iOS 26 a view hidden outside `accessibilityFocused` keeps a room of 10 pt, not its own, and
/// Reply slid to where he had just pressed.
struct OrgAckFocus: ViewModifier {
    let focus: AccessibilityFocusState<String?>.Binding?
    let key: String
    let hidden: Bool
    func body(content: Content) -> some View {
        let drawn = content.orgDrawnHidden(hidden)
        if let focus { drawn.accessibilityFocused(focus, equals: key) } else { drawn }
    }
}

/// One box (or entry) of a card greyed after his Acknowledge of it alone (`OrgAckStay`, rules 11 to
/// 13): the card's grey look on that box only (its ground, its words, its controls hidden with their
/// room kept), and faded out as the list's timer ends.
struct OrgAckStayBoxLook: ViewModifier {
    let on: Bool
    var fading = false
    /// Greyed by his Follow up from its own field (threads_box_input): it says "Replied".
    var followed = false
    var radius: CGFloat = Theme.Radius.md
    @Environment(\.colorScheme) private var colorScheme
    /// The card itself stands greyed: its boxes keep its look (one grey, never undone by a box).
    @Environment(\.orgAckStayed) private var cardStayed
    func body(content: Content) -> some View {
        content
            .environment(\.orgAckStayed, on || cardStayed)
            .environment(\.orgAckStayedBox, on)
            .environment(\.orgAckFollowedBox, on && followed)
            .modifier(OrgAckStayInk(on: on || cardStayed))
            .background {
                if on { RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Color.primary.opacity(OrgAckStayLook.ground(colorScheme))) }
            }
            .opacity(fading ? 0 : 1)
    }
}

/// "Acknowledged" where a greyed box's Acknowledge stood, in that key's room (`OrgAckKeySlot`), so
/// the box keeps its height.
struct OrgAckStayKeyRoom: View {
    var word = OrgStatusWords.acknowledged
    /// The box's ack id: its Undo key, beside the word, when his Undo can take back the press that greyed it.
    var ackId: String? = nil
    @Environment(\.orgAckUndoBoxes) private var undoBoxes
    @Environment(\.orgAckUndo) private var undo
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        OrgAckKeySlot {
            HStack(spacing: 8) {
                if let ackId, let undo, undoBoxes.contains(ackId) {
                    OrgAckUndoKey { undo(ackId) }.fixedSize()
                    OrgAckStayPill(word: word, compact: OrgAckStay.compactPill(typeSize)).fixedSize()
                } else {
                    OrgAckStayPill(word: word)
                }
            }
        }
    }
}

/// The room a box's key takes in its last line, the same live and greyed: the widest of what it can
/// draw there (its Acknowledge; with threads_ack_stays on, the Undo key beside "Acknowledged"), each
/// drawn hidden (no tap, nothing a reader or a test finds). So the line beside it (the box's time)
/// never wraps again when he presses the key or the Undo comes, and the box keeps its height at any
/// text size (2026-12-09 review: Undo and the word side by side were wider than the key's room).
struct OrgAckKeySlot<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ZStack(alignment: .trailing) {
            Button {} label: { Text("Acknowledge").lineLimit(1) }
                .buttonStyle(.walnut(.secondary, size: .small))
                .hidden()
                .accessibilityHidden(true)
            if OrgAckStay.inForce(ServerClientSettings.shared.isOn) {
                HStack(spacing: 8) {
                    OrgAckUndoKey {}.fixedSize()
                    OrgAckStayPill(compact: OrgAckStay.compactPill(typeSize)).fixedSize()
                }
                .hidden()
                .accessibilityHidden(true)
            }
            content
        }
        // Its own width whole, never squeezed by the line beside it: the key's word is never cut.
        .fixedSize(horizontal: true, vertical: false)
    }
}

/// The Acknowledge a conversation drew last, for its room. A reference: keeping it draws nothing again.
@MainActor
final class OrgAckRoom {
    private var last: OrgThreadAckSeen?
    nonisolated init() {}
    func keep(_ now: OrgThreadAckSeen?) -> OrgThreadAckSeen? {
        if let now { last = now }
        return last
    }
}

/// A control of a greyed card: hidden with its room kept, out of reach of a touch and of VoiceOver.
/// Drawn hidden (`.hidden()`), not hidden by flags: with the flags (opacity 0, no hit testing,
/// accessibility hidden) the controls of a greyed card still stood in the accessibility tree, as
/// Disabled buttons, in the build before 2026-12-09 and after it alike, and a UI test judged a hidden
/// choice tappable or not depending on what the list happened to draw after it. Drawn hidden, a
/// control is in neither the tree nor the hit test. For controls that hold no state of their own
/// (keys, choices, tools, toggles): drawn anew when the card greys and again when it comes back.
struct OrgAckStayHidden: ViewModifier {
    @Environment(\.orgAckStayed) private var stayed
    func body(content: Content) -> some View {
        content.orgDrawnHidden(stayed)
    }
}

extension View {
    /// Hidden with its room kept, as `OrgAckStayHidden`: in neither the accessibility tree nor the hit test.
    @ViewBuilder func orgDrawnHidden(_ on: Bool) -> some View {
        if on { hidden().accessibilityHidden(true) } else { self }
    }
}

/// A greyed card's own field and the keys no word stands over: drawn faint where they were (the web's
/// held field), never an empty gap, with no touch and no focus. The same views, so a greyed card coming
/// back live is the field he left (its words in the drafts store). A send is refused too while the card
/// stands greyed (`OrgThreadsView`'s `onFollowUp`).
struct OrgAckStayInert: ViewModifier {
    @Environment(\.orgAckStayed) private var stayed
    func body(content: Content) -> some View {
        content
            .opacity(stayed ? 0.5 : 1)
            .allowsHitTesting(!stayed)
            .disabled(stayed)
    }
}

/// At a card's foot while something he pressed or wrote on it waits on this phone (`KeptWrites`): it is not saved yet, and it
/// will be. Last on the card, so nothing on it moves.
struct OrgKeptHereLine: View {
    var body: some View {
        Label(KeptWrites.waitingWords, systemImage: "icloud.slash")
            .font(.footnote)
            .foregroundStyle(Theme.secondaryOnCard)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("org.thread.keptHere")
    }
}
