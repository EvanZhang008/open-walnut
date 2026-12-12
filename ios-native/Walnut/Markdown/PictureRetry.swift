import SwiftUI
import UIKit

/// A picture of a session on another machine that could not be had because that machine was away
/// shows by itself once it is back, with no reopen.
///
/// The server answers `GET /api/v1/media` with a 404 either way, and marks the one where the
/// machine that may have the file has not answered (`X-Walnut-Retry: host-away`, server
/// 2026-12-12). Such a picture keeps the look of one that did not load and is asked for again:
/// when the feed says so (`pictures-may-load`, or a fresh snapshot after a reconnect), and a few
/// times on a clock of its own for a server or a companion that sends no such frame. A 404
/// without the mark is final: no machine has the file.
enum MediaRetry {
    static let header = "X-Walnut-Retry"
    static let hostAway = "host-away"

    /// The answer says: not here now, the machine that may have it has not answered.
    static func saysHostAway(_ response: HTTPURLResponse) -> Bool {
        response.statusCode == 404 && response.value(forHTTPHeaderField: header) == hostAway
    }
}

/// What one download came to.
enum ImageFetch: Sendable {
    case data(Data)
    case failed(hostAway: Bool)
}

/// What a picture's load came to: the picture, no such picture, or not yet (its machine is away).
enum AttachmentLoadResult: Sendable {
    case image(UIImage)
    case missing
    case hostAway

    var image: UIImage? {
        if case .image(let image) = self { return image }
        return nil
    }
}

/// When a picture whose machine was away is asked for again. Pure, so the rule is tested with no
/// view and no clock.
struct PictureRetryState: Equatable {
    /// The waits between the asks this view makes on its own: about five minutes in all, then
    /// only the feed's word (or the view being drawn again) asks.
    static let gaps: [Duration] = [.seconds(5), .seconds(10), .seconds(20), .seconds(40), .seconds(60), .seconds(60), .seconds(60), .seconds(60)]

    /// Moves on every ask: the load is keyed on it.
    private(set) var round = 0
    /// The asks made on the clock since the feed last spoke.
    private(set) var timed = 0
    /// The last answer was "its machine is away".
    private(set) var waiting = false

    /// How long to wait before the next ask on the clock; nil once those are spent.
    var nextGap: Duration? { waiting && timed < Self.gaps.count ? Self.gaps[timed] : nil }

    mutating func answered(hostAway: Bool) { waiting = hostAway }

    /// The wait ran out.
    mutating func timerFired() {
        guard waiting else { return }
        timed += 1
        round += 1
    }

    /// The feed said pictures may load now: ask at once, and the clock starts over.
    mutating func signalled() {
        guard waiting else { return }
        timed = 0
        round += 1
    }

    /// Another picture is drawn in this view.
    mutating func restart() {
        timed = 0
        waiting = false
    }
}

/// Which session (or note) a picture belongs to: what `MediaContext` said when the picture was
/// first asked for. A later ask goes out seconds or minutes after, when another session may be
/// on screen (a sheet over this one) or none: it asks for the same session's picture.
struct AttachmentContext: Equatable, Sendable {
    let sessionID: String?
    let notePath: String?

    @MainActor static var current: AttachmentContext {
        AttachmentContext(sessionID: MediaContext.currentSessionID, notePath: MediaContext.currentNotePath)
    }
}

/// Loads a view's picture and asks again while its machine is away (`PictureRetryState`).
/// A word from the feed while an ask is still out is not kept: that ask's answer decides, and a
/// "not yet" then waits out its first gap.
private struct PictureLoad: ViewModifier {
    let key: String
    let load: @MainActor (AttachmentContext) async -> AttachmentLoadResult
    let landed: @MainActor (UIImage) -> Void
    let failed: @MainActor () -> Void

    @State private var retry = PictureRetryState()
    /// The context of the picture's first ask, kept for the asks after it.
    @State private var first: (key: String, context: AttachmentContext)?

    private struct Ask: Hashable {
        let key: String
        let round: Int
    }

    func body(content: Content) -> some View {
        content
            .task(id: Ask(key: key, round: retry.round)) {
                let context = first.flatMap { $0.key == key ? $0.context : nil } ?? AttachmentContext.current
                first = (key, context)
                let result = await load(context)
                // (Asked again meanwhile: the newer ask reads the same answer.)
                guard !Task.isCancelled else { return }
                switch result {
                case .image(let image):
                    retry.answered(hostAway: false)
                    landed(image)
                case .missing:
                    retry.answered(hostAway: false)
                    failed()
                case .hostAway:
                    retry.answered(hostAway: true)
                    failed()
                    guard let gap = retry.nextGap else { return }
                    try? await Task.sleep(for: gap)
                    guard !Task.isCancelled else { return }
                    retry.timerFired()
                }
            }
            .onChange(of: key) { _, _ in retry.restart() }
            .onChange(of: FeedSignals.shared.picturesGeneration) { _, _ in retry.signalled() }
    }
}

extension View {
    /// Load the picture named `key` for this view: `landed` when it came, `failed` when it did not
    /// (also while its machine is away: it is then asked for again, and `landed` follows).
    func loadsPicture(
        key: String,
        load: @escaping @MainActor (AttachmentContext) async -> AttachmentLoadResult,
        landed: @escaping @MainActor (UIImage) -> Void,
        failed: @escaping @MainActor () -> Void
    ) -> some View {
        modifier(PictureLoad(key: key, load: load, landed: landed, failed: failed))
    }
}
