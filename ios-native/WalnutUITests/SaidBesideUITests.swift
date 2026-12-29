import XCTest

/// He talked on before an answer beside the running step was read: the next one answers both, and the chat shows
/// that one alone. Harness fixture `TimelineSaidBesideFixtures`: no server, no pairing.
final class SaidBesideUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    override func tearDown() {
        UITestLaunch.terminate()
        super.tearDown()
    }

    @MainActor
    func testWordsThatWereNeverSaidAreNotShownBesideTheAnswerThatSaysThem() throws {
        for (argument, shown) in [("--timeline-harness-said-beside-as-before", 2), ("--timeline-harness-said-beside", 1)] {
            let app = UITestLaunch.launch([argument])
            let last = app.textViews.matching(NSPredicate(format: "value CONTAINS 'all tests passed'")).firstMatch
            XCTAssertTrue(last.waitForExistence(timeout: 30), "the chat never showed")
            let words = app.textViews.matching(NSPredicate(format: "value CONTAINS 'about two minutes more'"))
            XCTAssertEqual(words.count, shown, argument)
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = shown == 2 ? "said-1-before" : "said-2-after"
            shot.lifetime = .keepAlways
            add(shot)
            UITestLaunch.terminate()
        }
    }
}
