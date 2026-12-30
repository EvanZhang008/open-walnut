import XCTest

/// He talked on before an answer beside the running step was read: the next one answers both, and the chat shows
/// that one alone; two read apart that came as one row are shown once each. Harness fixture `TimelineSaidBesideFixtures`: no server, no pairing.
final class SaidBesideUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    override func tearDown() {
        UITestLaunch.terminate()
        super.tearDown()
    }

    @MainActor
    func testWordsThatWereNeverSaidAreNotShownBesideTheAnswerThatSaysThem() throws {
        try pictures("--timeline-harness-said-beside", "said")
    }

    /// Both were read, and the transcript has them as one row: each is shown once.
    @MainActor
    func testTheWordsForTwoMessagesInOneRowAreShownOnceEach() throws {
        try pictures("--timeline-harness-said-beside-in-one-row", "one-row")
    }

    @MainActor
    private func pictures(_ harness: String, _ name: String) throws {
        for (argument, shown) in [(harness + "-as-before", 2), (harness, 1)] {
            let app = UITestLaunch.launch([argument])
            let last = app.textViews.matching(NSPredicate(format: "value CONTAINS 'all tests passed'")).firstMatch
            XCTAssertTrue(last.waitForExistence(timeout: 30), "the chat never showed")
            let words = app.textViews.matching(NSPredicate(format: "value CONTAINS[c] 'about two minutes more'"))
            XCTAssertEqual(words.count, shown, argument)
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = shown == 2 ? "\(name)-1-before" : "\(name)-2-after"
            shot.lifetime = .keepAlways
            add(shot)
            UITestLaunch.terminate()
        }
    }
}
