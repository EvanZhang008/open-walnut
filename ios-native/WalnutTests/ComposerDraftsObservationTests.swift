import Observation
import XCTest
@testable import Walnut

/// A reader of one draft is told when that draft changes, never when another one does
/// (2026-12-09: a Threads page draws a field in every box, and each keystroke in one redrew all of
/// them). `ComposerDrafts` is observed per key.
@MainActor
final class ComposerDraftsObservationTests: XCTestCase {
    private var drafts: ComposerDrafts { ComposerDrafts.shared }

    /// A key of this test's own, cleared when it ends.
    private func key(_ name: String) -> String {
        let k = "test.observation.\(name).\(UUID().uuidString)"
        forget(k)
        return k
    }

    private func forget(_ k: String) {
        addTeardownBlock { @MainActor in ComposerDrafts.shared.clear(k) }
    }

    /// Whether `change` told a reader that ran `read`.
    private final class Told: @unchecked Sendable { var yes = false }

    private func notifies(_ read: @escaping () -> Void, _ change: () -> Void) -> Bool {
        let told = Told()
        withObservationTracking(read) { told.yes = true }
        change()
        return told.yes
    }

    func testAReaderOfOneDraftIsNotToldOfAnotherDraftsWords() {
        let mine = key("mine"), other = key("other")
        XCTAssertFalse(notifies({ _ = self.drafts.draft(mine) }) { drafts.setDraft("words", key: other) })
        XCTAssertFalse(notifies({ _ = self.drafts.images(mine) }) { drafts.setDraft("more words", key: other) })
    }

    func testAReaderOfADraftIsToldOfItsOwnChanges() {
        let mine = key("own")
        XCTAssertTrue(notifies({ _ = self.drafts.draft(mine) }) { drafts.setDraft("a", key: mine) })
        XCTAssertTrue(notifies({ _ = self.drafts.draft(mine) }) { drafts.clear(mine) })
        XCTAssertTrue(notifies({ _ = self.drafts.returnNote(mine) }) { drafts.setReturnNote("held", key: mine) })
        XCTAssertTrue(notifies({ _ = self.drafts.refs(mine) }) { drafts.setRefs(["@a": "<task-ref/>"], key: mine) })
        XCTAssertEqual(drafts.draft(mine), "")
    }

    func testTheSameWordsAgainTellNobody() {
        let mine = key("same")
        drafts.setDraft("same", key: mine)
        XCTAssertFalse(notifies({ _ = self.drafts.draft(mine) }) { drafts.setDraft("same", key: mine) })
    }

    func testATrimThatDropsADraftTellsItsReader() {
        let prefix = "test.observation.trim.\(UUID().uuidString)."
        let first = prefix + "a", second = prefix + "b"
        forget(first)
        forget(second)
        drafts.setDraft("one", key: first)
        drafts.setDraft("two", key: second)
        XCTAssertTrue(notifies({ _ = self.drafts.draft(first) }) { drafts.trimDrafts(prefix: prefix, keeping: second, max: 0) })
        XCTAssertEqual(drafts.draft(first), "")
        XCTAssertEqual(drafts.draft(second), "two")
    }
}
