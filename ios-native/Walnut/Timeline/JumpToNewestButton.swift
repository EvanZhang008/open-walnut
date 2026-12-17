import SwiftUI

/// The jump to the newest message, floating over a conversation's timeline (the chat and a
/// session chat draw this one view). With the experiment `chat_send_keeps_place` a send made while
/// he reads earlier stays where he reads (`SendKeepsPlace`), so the way down has to be one tap.
///
/// Drawn only under `SendKeepsPlace.isOn` and while he reads earlier (the store's `readsEarlier`:
/// not pinned, the end more than `SendKeepsPlace.nearEnd` under what he sees). A send of his own
/// that failed sits at that end, out of sight: the button then carries a red dot and says so.
///
/// Place it as an overlay of the timeline, at the bottom and centred, as the web's jump button is
/// (the user, 2026-11-22, of a jump button at the lower right: "need to be round and in middle, and
/// glass"): the timeline ends where the composer begins (the composer is the page's bottom inset),
/// so the button rides above the composer and the keyboard with it. The collapsed file preview's
/// seat (`FilePreviewDockBar`) is drawn over the page there, so while it is drawn the button stands
/// above it (`FilePreviewDock.seatRoom`).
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
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var scheme
    /// Optional, as everywhere the dock is read: a root that injects none has no seat to clear.
    @Environment(FilePreviewDock.self) private var dock: FilePreviewDock?

    /// How far the seat takes up the page's bottom edge while it is drawn; 0 otherwise.
    private var seatRoom: CGFloat { dock?.seatRoom ?? 0 }

    /// The drawn circle: the size of the composer's round keys under it (`MessageBox.keySize`);
    /// the touch is grown to a finger by `walnutTouchTarget`.
    private static let size = MessageBox.keySize
    /// How far above the composer the circle sits.
    private static let inset = Theme.Space.md
    private static let dot = Theme.Space.sm
    /// The ring that keeps the dot apart from the circle and from a bubble under it.
    private static let dotRing: CGFloat = 1.5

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

    /// The circle's ground: thin material, and in light mode a grey tint over it, since over a
    /// white page the material alone reads as white on white (`NoticeCard`, the same tint). Solid
    /// with Reduce Transparency on.
    @ViewBuilder
    private var glass: some View {
        if reduceTransparency {
            Circle().fill(Color(uiColor: .secondarySystemGroupedBackground))
        } else {
            Circle().fill(.thinMaterial)
            if scheme == .light {
                Circle().fill(Color(uiColor: .systemGray5).opacity(0.55))
            }
        }
    }

    private func button(failed: Bool) -> some View {
        Button(action: jump) {
            Image(systemName: "arrow.down")
                .font(Theme.Glyph.md.font(.semibold))
                // The grey of the composer's keys under it: a quiet tool, not the page's main action.
                .foregroundStyle(.secondary)
                .frame(width: Self.size, height: Self.size)
                // The app's glass as a notice draws it (`NoticeCard`), a hairline and a soft shadow: it
                // floats over white page and grey bubbles alike and reads on both.
                .background { glass }
                .overlay(Circle().strokeBorder(Color(uiColor: .separator).opacity(0.6), lineWidth: 0.5))
                .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
                .overlay(alignment: .topTrailing) {
                    if failed {
                        // On the circle's corner, ringed in the page's colour so it stays a dot over anything.
                        Circle().fill(Theme.danger)
                            .frame(width: Self.dot, height: Self.dot)
                            .padding(Self.dotRing)
                            .background(Color(uiColor: .systemBackground), in: Circle())
                            .offset(x: Self.dotRing, y: -Self.dotRing)
                    }
                }
                .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .padding(.bottom, Self.inset + seatRoom)
        .animation(reduceMotion ? nil : .snappy(duration: 0.26), value: seatRoom)
        .accessibilityLabel(failed ? "Jump to newest message. A message was not sent" : "Jump to newest message")
        .accessibilityIdentifier("timeline.jumpToNewest")
    }
}
