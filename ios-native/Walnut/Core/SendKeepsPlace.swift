import CoreGraphics
import Foundation

/// Whether his own send takes a conversation to its newest message (the server experiment
/// `chat_send_keeps_place`, src/core/experimental.ts; the web's rule is
/// web/src/utils/send-keeps-place.ts).
///
/// 2026-12-15, the user: "walnut shouldn't auto go to bottom if user is reply not at bottom, most
/// of the time I want to discuss at a point, and then I send message it directly go to bottom".
/// He reads a point earlier in a conversation, writes about it, and the send threw him to the
/// newest message. With the experiment on, a send goes there only when he is there already: the
/// conversation is pinned to its end, or its end is within `nearEnd` points under what he sees
/// (the web's band; the pin alone lets go 200 points up and comes back only within 40, so a
/// reader back at 60 points from the end is at the end and not pinned). Anywhere else it stays
/// where he reads, and his own scroll takes him down. Off: every send re-pins, as before.
/// A pinned conversation follows every new row whatever the gap, so a pinned reader up to 200
/// points up is following and the send goes to the end.
///
/// Every send path of the two conversation stores asks here before it re-pins
/// (tests/ios/send-keeps-place-guard.test.ts).
enum SendKeepsPlace {
    static let experimentID = "chat_send_keeps_place"

    /// The experiment as a test sets it; nil in the app: the server's own switch.
    @MainActor static var forced: Bool?

    @MainActor static var isOn: Bool { forced ?? ServerClientSettings.shared.isOn(experimentID) }

    /// How far under what he sees the end may be and still count as where he is (the web's SEND_NEAR_PX).
    static let nearEnd: CGFloat = 80

    /// A store's gap before its timeline told one: no gap is known, so the pin alone decides.
    /// Never 0: a timeline that stopped telling would read as "at the end" on every send.
    static let unknownGap: CGFloat = .greatestFiniteMagnitude

    /// Pure: `keepsPlace` is the experiment, `pinned` whether the conversation follows its end,
    /// `gap` how far its end was under what he sees when the timeline last scrolled.
    static func rule(keepsPlace: Bool, pinned: Bool, gap: CGFloat) -> Bool { !keepsPlace || pinned || gap <= nearEnd }

    /// A store's send: whether it re-pins and scrolls to the newest message.
    @MainActor static func goesToEnd(pinned: Bool, gap: CGFloat) -> Bool { rule(keepsPlace: isOn, pinned: pinned, gap: gap) }

    /// Pure: whether he reads earlier in a conversation, which is when the jump to the newest message
    /// is offered. Not pinned, and the end known to be more than `nearEnd` under what he sees: a send
    /// from here would stay where he reads (`rule`). A gap no timeline told yet is not reading earlier
    /// (the button must not flash on a conversation that has not scrolled).
    static func readsEarlier(pinned: Bool, gap: CGFloat) -> Bool { !pinned && gap > nearEnd && gap < unknownGap }
}
