import ActivityKit
import Foundation
import UIKit

/// Voice mode's card on the Lock Screen and in the Dynamic Island. A stand-in in tests.
@MainActor
protocol VoiceCard: AnyObject {
    var isShowing: Bool { get }
    /// The person lets Walnut show one (iOS Settings).
    var isAllowed: Bool { get }
    /// Put it up or change it; it can only be put up with Walnut in front.
    func show(_ state: VoiceActivityAttributes.ContentState)
    func end()
    /// It went without `end`: they swiped it away, or iOS ended it (8 hours at most).
    var onGone: (() -> Void)? { get set }
}

@MainActor
final class VoiceLiveActivity: VoiceCard {
    private typealias Card = Activity<VoiceActivityAttributes>
    private var activity: Card?
    private var state: VoiceActivityAttributes.ContentState?
    /// Every change waits for the one before.
    private var queue: Task<Void, Never>?
    private var watch: Task<Void, Never>?
    private var pulse: Task<Void, Never>?
    var onGone: (() -> Void)?

    /// With no word from Walnut for this long the card says voice stopped: a process iOS ended never says so.
    static let staleAfter: TimeInterval = 3 * 60

    var isShowing: Bool { activity.map { $0.activityState == .active || $0.activityState == .stale } ?? false }
    var isAllowed: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    func show(_ state: VoiceActivityAttributes.ContentState) {
        guard isShowing else { return putUp(state) }
        guard state != self.state else { return }
        self.state = state
        refresh()
        // Told and drawn are two things: iOS draws the card when it likes, later on a dimmed lock screen.
        let asked = Date(), inFront = WorkCardController.isInFront()
        enqueue {
            AppLog.info("voice-mode", "the card was told", [
                "status": state.status.rawValue, "ms": String(Int(Date().timeIntervalSince(asked) * 1000)), "inFront": String(inFront),
            ])
        }
    }

    func end() {
        watch?.cancel()
        pulse?.cancel()
        guard let activity else { return }
        self.activity = nil
        enqueue { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    /// What a process that died with voice mode on left on the Lock Screen.
    static func endLeftovers() {
        Task { for old in Card.activities { await old.end(nil, dismissalPolicy: .immediate) } }
    }

    private func putUp(_ state: VoiceActivityAttributes.ContentState) {
        guard WorkCardController.isInFront(), isAllowed else { return }
        for old in Card.activities { enqueue { await old.end(nil, dismissalPolicy: .immediate) } }
        do {
            let card = try Card.request(attributes: VoiceActivityAttributes(), content: Self.content(state), pushType: nil)
            activity = card
            self.state = state
            follow(card)
        } catch {
            AppLog.warn("voice-mode", "no card on the Lock Screen", ["error": String(describing: error)])
        }
    }

    private func follow(_ card: Card) {
        watch?.cancel()
        watch = Task { [weak self] in
            for await state in card.activityStateUpdates where state == .ended || state == .dismissed {
                guard !Task.isCancelled, let self, self.activity?.id == card.id else { return }
                self.activity = nil
                self.pulse?.cancel()
                self.onGone?()
                return
            }
        }
        pulse?.cancel()
        pulse = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard !Task.isCancelled, let self else { return }
                self.refresh()
            }
        }
    }

    private func refresh() {
        guard let activity, let state else { return }
        enqueue { await activity.update(Self.content(state)) }
    }

    private nonisolated static func content(_ state: VoiceActivityAttributes.ContentState) -> ActivityContent<VoiceActivityAttributes.ContentState> {
        // With the microphone closed iOS puts Walnut to sleep, and what the card says stays true.
        let sleeps = state.status == .paused || state.status == .stopped
        return ActivityContent(state: state, staleDate: sleeps ? nil : Date().addingTimeInterval(staleAfter))
    }

    private func enqueue(_ work: @escaping @Sendable () async -> Void) {
        let previous = queue
        queue = Task {
            await previous?.value
            await work()
        }
    }
}
