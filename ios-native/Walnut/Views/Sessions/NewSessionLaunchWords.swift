import SwiftUI

/// The words of a new session's first message while its launch has not made the
/// session yet (its files go up, their upload failed, the create call runs). The
/// composer let go of them on send and the page holds them in its own state,
/// which ends with the app: so they are also kept in the drafts store, whose
/// words survive the app being ended, under a key of their own (never in the box
/// twice while the launch holds them). The next time the page opens, words left
/// there by a launch that never ended go back into the composer's draft.
@MainActor
enum NewSessionLaunchWords {
    /// A launch of this run holds the words: a page opened meanwhile leaves them.
    private(set) static var held = false

    static func key(for draftKey: String) -> String { draftKey + "~launching" }

    static func keep(_ text: String, draftKey: String) {
        held = true
        ComposerDrafts.shared.setDraft(text, key: key(for: draftKey))
    }

    /// The launch ended: it made its session, or its words went back to the composer.
    static func release(draftKey: String) {
        held = false
        ComposerDrafts.shared.clear(key(for: draftKey))
    }

    /// Words an earlier run's launch kept go back into the draft, ahead of what is there.
    static func offerBack(draftKey: String) {
        guard !held else { return }
        let drafts = ComposerDrafts.shared
        let kept = drafts.draft(key(for: draftKey))
        guard !kept.isEmpty else { return }
        AppLog.info("session", "a launch's words were offered back", ["chars": String(kept.count)])
        ComposerBar.restoreRefusedDraft(kept, [], draftKey: draftKey, drafts: drafts)
        drafts.clear(key(for: draftKey))
    }
}
