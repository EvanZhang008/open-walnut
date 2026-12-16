import Foundation

/// Whether his own send takes a conversation to its newest message (the server experiment
/// `chat_send_keeps_place`, src/core/experimental.ts; the web's rule is
/// web/src/utils/send-keeps-place.ts).
///
/// 2026-12-15, the user: "walnut shouldn't auto go to bottom if user is reply not at bottom, most
/// of the time I want to discuss at a point, and then I send message it directly go to bottom".
/// He reads a point earlier in a conversation, writes about it, and the send threw him to the
/// newest message. With the experiment on, a send goes there only when he is there already (the
/// conversation is pinned to its end: `ScrollBottomTracking`); anywhere else it stays where he
/// reads, and his own scroll takes him down. Off: every send re-pins, as before.
///
/// Every send path of the two conversation stores asks here before it re-pins
/// (tests/ios/send-keeps-place-guard.test.ts).
enum SendKeepsPlace {
    static let experimentID = "chat_send_keeps_place"

    /// The experiment as a test sets it; nil in the app: the server's own switch.
    @MainActor static var forced: Bool?

    @MainActor static var isOn: Bool { forced ?? ServerClientSettings.shared.isOn(experimentID) }

    /// Pure: `keepsPlace` is the experiment, `pinned` whether the conversation follows its end.
    static func rule(keepsPlace: Bool, pinned: Bool) -> Bool { !keepsPlace || pinned }

    /// A store's send: whether it re-pins and scrolls to the newest message.
    @MainActor static func goesToEnd(pinned: Bool) -> Bool { rule(keepsPlace: isOn, pinned: pinned) }
}
