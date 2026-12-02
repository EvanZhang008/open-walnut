import SwiftUI

/// A broken chain link, the web's unlink icon (`web/src/components/tasks/TeamUnlinkButton.tsx`)
/// drawn from the same 16 x 16 paths, so the phone and the console show one mark. SF Symbols
/// has no broken link.
struct BrokenLinkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 16
        let o = CGPoint(x: rect.midX - 8 * s, y: rect.midY - 8 * s)
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: o.x + x * s, y: o.y + y * s) }
        var path = Path()
        // The lower-left half of the link, curling away from the break.
        path.move(to: p(6.5, 9.5))
        path.addLine(to: p(5, 11))
        path.addArc(center: p(3.5, 9.5), radius: 2.12 * s, startAngle: .degrees(45), endAngle: .degrees(225), clockwise: false)
        path.addLine(to: p(3.5, 6.5))
        // The upper-right half.
        path.move(to: p(9.5, 6.5))
        path.addLine(to: p(11, 5))
        path.addArc(center: p(12.5, 6.5), radius: 2.12 * s, startAngle: .degrees(225), endAngle: .degrees(405), clockwise: false)
        path.addLine(to: p(12.5, 9.5))
        // The four sparks of the break.
        for (a, b) in [((5.5, 1.5), (5.5, 3.5)), ((1.5, 5.5), (3.5, 5.5)), ((10.5, 14.5), (10.5, 12.5)), ((14.5, 10.5), (12.5, 10.5))] {
            path.move(to: p(a.0, a.1))
            path.addLine(to: p(b.0, b.1))
        }
        return path
    }
}

/// The unlink key at the end of a row of a team: every worker's row in a leader's Team section
/// and Workers list, and the Leader row on a worker's page. One tap releases the worker from
/// its leader; it keeps running on its own (`TasksStore.releaseFromLeader`). Shown at rest in
/// the quiet grey: never hidden until touched (2026-12-01, the user: "it
/// shodl show clealrly unlink icon in current task also in leader of the workder so that I can
/// unlink"). `tests/ios/team-unlink-guard.test.ts` holds every team list on the phone to it.
struct TeamUnlinkButton: View {
    /// Its accessibility id: `task.team.unlink.<id>` in the Team section,
    /// `task.relative.unlink.<id>` in the task page's Leader and Workers lists.
    let id: String
    /// What VoiceOver reads: who leaves which team.
    let label: String
    var disabled = false
    let action: () -> Void

    var body: some View {
        // The family's quiet tool key (`WalnutButtonStyle`, role `tool`): its grey at rest, a
        // fill under the finger, a 44 pt touch.
        Button(action: action) {
            BrokenLinkShape()
                .stroke(style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
                .frame(width: 17, height: 17)
        }
        .buttonStyle(.walnut(.tool, size: .small))
        .disabled(disabled)
        .accessibilityLabel(label)
        .accessibilityHint("It keeps running on its own.")
        .accessibilityIdentifier(id)
    }
}
