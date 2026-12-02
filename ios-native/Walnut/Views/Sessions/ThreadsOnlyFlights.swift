import SwiftUI

/// What the Threads only page's bottom box just sent (`ThreadsOnlyView`): kept until the page has
/// flown it into the thread Walnut filed it under, or given up on it.
struct ThreadsOnlySend: Identifiable, Equatable {
    let id = UUID()
    let text: String
    /// When it went (a filed message at or after this, less a little clock skew, is it).
    let at: Date
    /// Sent straight to this thread (a short remark on an open decision card): no guess needed.
    let threadId: String?
    /// The threads the page had when it went: filed into one of them, that card lights where it is.
    var known: Set<String> = []
}

/// His message in Pending triage before Walnut filed it (2026-12-01, the user: "when i type a chat,
/// it shoud immediately show up"): a card like the others, his words as its title, one quiet line
/// on what happens next. The web's ThreadsOnlyView PendingCard.
struct ThreadsOnlyPendingCard: View {
    let send: ThreadsOnlySend
    let name: String

    static func placeKey(_ id: UUID) -> String { "pending.\(id.uuidString)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle().fill(Color.secondary).frame(width: 7, height: 7).accessibilityHidden(true)
                Text(OrgThreadTriage.label)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 0)
                Text("You asked \(name) · just now")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Text(send.text)
                .font(.headline)
                .fixedSize(horizontal: false, vertical: true)
            Text("Filing it by subject")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("threadsOnly.pending")
    }
}

/// The thread the Threads only page last brought forward (a push, or where his last message went),
/// as the bottom box needs it: a short remark answers it while it waits on his decision
/// (`ThreadsOnlyFiling.target`).
struct ThreadsOnlyOpen: Equatable {
    let id: String
    let needs: Bool
}

/// One bubble on its way: a sent message from the box into its thread's card, or a merged thread's
/// card into the card it was merged into. The arc is two moves on two curves: across fast then
/// slowing, down slow then fast, as a photo dropped into an album.
struct ThreadsOnlyFlight: Identifiable, Equatable {
    let id = UUID()
    let text: String
    /// Where it starts, on screen: a merged card's last place; nil = above the box.
    let from: CGRect?
    /// Where it lands, on screen, read when it sets off.
    var to: CGRect?
    /// Each half of the arc has started.
    var across = false
    var down = false
    /// The send it carries (dropped from the log when it lands or gives up).
    let sendId: UUID?
    /// The merged thread it carries.
    let mergedId: String?
}

/// Where each card of the page is on screen, as the cards report it (`ThreadsOnlyPlaceMark`),
/// scrolling included. A plain object written as the cards move, so keeping it up to date redraws
/// nothing; the page reads it when a bubble sets off. A card that just left keeps its last place
/// for a moment: the read that merged it away may redraw the page before the page sees the merge.
final class ThreadsOnlyPlaces {
    private var rects: [String: (rect: CGRect, goneAt: Date?)] = [:]
    /// The page's own frame on screen (`ThreadsOnlyFlightsLayer`).
    var page: CGRect = .zero

    private static let keepGoneSeconds = 2.0

    func set(_ threadId: String, _ rect: CGRect) { rects[threadId] = (rect, nil) }

    func left(_ threadId: String) {
        guard let r = rects[threadId] else { return }
        rects[threadId] = (r.rect, Date())
    }

    /// The card's place, while any of it is in sight on the page.
    func visible(_ threadId: String) -> CGRect? {
        guard let r = rects[threadId] else { return nil }
        if let gone = r.goneAt, Date().timeIntervalSince(gone) > Self.keepGoneSeconds {
            rects[threadId] = nil
            return nil
        }
        return r.rect.intersects(page) ? r.rect : nil
    }
}

/// A card's place on screen, reported to the page's `ThreadsOnlyPlaces` (nothing when no page asks).
struct ThreadsOnlyPlaceMark: ViewModifier {
    let places: ThreadsOnlyPlaces?
    let threadId: String

    func body(content: Content) -> some View {
        if let places {
            content
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { places.set(threadId, $0) }
                .onDisappear { places.left(threadId) }
        } else {
            content
        }
    }
}

/// The bubbles in flight, drawn over the page.
struct ThreadsOnlyFlightsLayer: View {
    let flights: [ThreadsOnlyFlight]
    let places: ThreadsOnlyPlaces

    var body: some View {
        GeometryReader { proxy in
            let page = proxy.frame(in: .global)
            ForEach(flights) { f in
                // On-screen places, in this layer's own space.
                let start = f.from.map { $0.offsetBy(dx: -page.minX, dy: -page.minY) }
                let startPoint = start.map { CGPoint(x: $0.midX, y: $0.midY) }
                    ?? CGPoint(x: proxy.size.width / 2, y: max(proxy.size.height - 30, 0))
                let end = f.to.map { $0.offsetBy(dx: -page.minX, dy: -page.minY) }
                let dx = end.map { $0.midX - startPoint.x } ?? 0
                let dy = end.map { $0.midY - startPoint.y } ?? 0
                bubble(f, width: start?.width)
                    .scaleEffect(f.down ? 0.35 : 1)
                    .opacity(f.down ? 0 : 1)
                    .position(startPoint)
                    .offset(x: f.across ? dx : 0)
                    .offset(y: f.down ? dy : 0)
            }
        }
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { places.page = $0 }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func bubble(_ f: ThreadsOnlyFlight, width: CGFloat?) -> some View {
        if f.mergedId != nil {
            // A merged card: its title on a card's face, flying out of its place.
            Text(f.text)
                .font(.headline)
                .lineLimit(2)
                .padding(.horizontal, 14)
                .frame(width: width, height: 64, alignment: .leading)
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
        } else {
            // His words as his chat bubble shows them.
            Text(f.text)
                .font(.subheadline)
                .foregroundStyle(.white)
                .lineLimit(2)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(maxWidth: 260)
                .background(Theme.tint, in: Capsule(style: .continuous))
                .fixedSize(horizontal: false, vertical: true)
                .shadow(color: .black.opacity(0.15), radius: 6, y: 2)
        }
    }
}
