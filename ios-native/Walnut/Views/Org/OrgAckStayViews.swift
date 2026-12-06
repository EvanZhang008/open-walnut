import SwiftUI

/// What a group head shows while it holds greyed cards (`OrgAckStay`): "· N acknowledged" after its
/// count, and one small pie of the time left, moving in 12 steps of 15 s (no pie with Reduce Motion).
struct OrgAckStayCount: View {
    let count: Int
    let end: Date?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 4) {
            Text("\u{00B7} \(count) acknowledged")
                .font(.footnote)
                .foregroundStyle(.secondary)
            if let end, !reduceMotion { OrgAckPie(end: end) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(count) acknowledged")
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
    var body: some View {
        Label("Acknowledged", systemImage: "checkmark")
            .font(.footnote.weight(.medium))
            .foregroundStyle(Theme.secondaryOnCard)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Color(uiColor: .systemGroupedBackground), in: Capsule())
            .accessibilityIdentifier("org.thread.acked")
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
    func body(content: Content) -> some View {
        content.foregroundStyle(
            on ? AnyShapeStyle(Color.primary.opacity(OrgAckStayLook.ink)) : AnyShapeStyle(.primary),
            on ? AnyShapeStyle(Theme.secondaryOnCard) : AnyShapeStyle(.secondary),
            on ? AnyShapeStyle(Theme.secondaryOnCard) : AnyShapeStyle(.tertiary))
    }
}

extension EnvironmentValues {
    /// Inside a card standing greyed after his Acknowledge (`OrgAckStay`).
    @Entry var orgAckStayed = false
}

/// A control of a greyed card: hidden with its room kept, no touch, no focus.
struct OrgAckStayHidden: ViewModifier {
    @Environment(\.orgAckStayed) private var stayed
    func body(content: Content) -> some View {
        content
            .opacity(stayed ? 0 : 1)
            .allowsHitTesting(!stayed)
            .accessibilityHidden(stayed)
    }
}
