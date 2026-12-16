import SwiftUI

/// The jump to the newest message, floating over a conversation's timeline (the chat and a
/// session chat draw this one view). With the experiment `chat_send_keeps_place` a send made while
/// he reads earlier stays where he reads (`SendKeepsPlace`), so the way down has to be one tap.
///
/// Drawn only under `SendKeepsPlace.isOn` and while he reads earlier (the store's `readsEarlier`:
/// not pinned, the end more than `SendKeepsPlace.nearEnd` under what he sees). A send of his own
/// that failed sits at that end, out of sight: the button then carries a red dot and says so.
///
/// Place it as an overlay of the timeline, bottom trailing: the timeline ends where the composer
/// begins (the composer is the page's bottom inset), so the button rides above the composer and
/// the keyboard with it. The collapsed file preview's seat (`FilePreviewDockBar`) is full width and
/// drawn over the page there, so while it is drawn the button stands above it (`FilePreviewDock.seatRoom`).
/// Both inputs are closures on purpose: they are read inside THIS body, so a
/// store's observed field redraws this button alone, never the page that hosts it.
struct JumpToNewestButton: View {
    /// The store's `readsEarlier`.
    let readsEarlier: () -> Bool
    /// The store's `hasFailedSend`; read only while the button is drawn.
    let hasFailedSend: () -> Bool
    /// The store's `jumpToNewest()`.
    let jump: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Optional, as everywhere the dock is read: a root that injects none has no seat to clear.
    @Environment(FilePreviewDock.self) private var dock: FilePreviewDock?

    /// How far the seat takes up the page's bottom edge while it is drawn; 0 otherwise.
    private var seatRoom: CGFloat { dock?.seatRoom ?? 0 }

    /// The drawn circle; the touch is grown to a finger by `walnutTouchTarget`.
    private static let size: CGFloat = 36
    /// How far in from the timeline's trailing and bottom edges the circle sits.
    private static let inset: CGFloat = 12
    private static let dot: CGFloat = 10

    var body: some View {
        let shown = SendKeepsPlace.isOn && readsEarlier()
        Group {
            if shown {
                button(failed: hasFailedSend())
                    .transition(.opacity)
            }
        }
        // Reduce Motion: it appears and goes at once.
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: shown)
    }

    private func button(failed: Bool) -> some View {
        Button(action: jump) {
            Image(systemName: "arrow.down")
                .font(Theme.Glyph.md.font(.semibold))
                .foregroundStyle(.primary)
                .frame(width: Self.size, height: Self.size)
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().strokeBorder(Color(.separator), lineWidth: 0.5))
                .overlay(alignment: .topTrailing) {
                    if failed {
                        Circle().fill(Theme.danger).frame(width: Self.dot, height: Self.dot)
                    }
                }
                .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .padding(.trailing, Self.inset)
        .padding(.bottom, Self.inset + seatRoom)
        .animation(reduceMotion ? nil : .snappy(duration: 0.26), value: seatRoom)
        .accessibilityLabel(failed ? "Jump to newest message. A message was not sent" : "Jump to newest message")
        .accessibilityIdentifier("timeline.jumpToNewest")
    }
}
