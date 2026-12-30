import XCTest
@testable import Walnut

/// Main gets a new session while its page is open (VoiceCentralFollow.swift): what is said goes there, and the page
/// goes there too.
@MainActor
final class VoiceCentralFollowTests: VoiceCentralCase {
    private func moving(to session: @escaping () -> String?, posts: Bool = true, holds: Bool = false) async -> (Page, () -> [String]) {
        final class Posted { var words: [String] = [] }
        let posted = Posted()
        let page = await listening()
        let central = VoiceCentral(current: { session() }, deliver: { to, words, id in
            posted.words.append("\(to): \(words) \(id.hasPrefix("qm-"))")
            return posts ? SessionSendReceipt(messageId: id, queued: holds) : nil
        })
        central.session = "s-old"
        page.phone.voice.endCentral()
        page.phone.voice.beginCentral(central)
        return (page, { posted.words })
    }

    func testTheirWordsGoToTheSessionMainTalksInNow() async {
        let (page, posted) = await moving { "s-new" }
        defer { page.phone.end() }
        var here: [String] = []
        let sent = await page.phone.voice.sendToMain("what needs me?") { here.append($0); return true }
        XCTAssertTrue(sent)
        XCTAssertEqual(here, [], "sent to a session that answers nobody")
        XCTAssertEqual(posted(), ["s-new: what needs me? true"])
        let moved = page.phone.voice.central?.movedTo
        XCTAssertEqual(moved?.session, "s-new")
        XCTAssertEqual(moved?.sent.count, 1)
        XCTAssertTrue(page.phone.voice.isClosed, "two voice modes on one microphone")
        // The page of the new one knows those words as theirs.
        XCTAssertEqual(VoiceCentral(after: page.phone.voice.central).sentBefore, moved?.sent)
    }

    func testTheSameSessionOrNoAnswerSendsAsAlways() async {
        for current in ["s-old", nil] {
            let (page, posted) = await moving { current }
            var here: [String] = []
            _ = await page.phone.voice.sendToMain("what needs me?") { here.append($0); return true }
            XCTAssertEqual(here, ["what needs me?"])
            XCTAssertEqual(posted(), [])
            XCTAssertNil(page.phone.voice.central?.movedTo)
            page.phone.end()
        }
    }

    func testWordsTheNewSessionDidNotTakeAreNotSaidToBeSent() async {
        let (page, _) = await moving(to: { "s-new" }, posts: false)
        defer { page.phone.end() }
        let sent = await page.phone.voice.sendToMain("what needs me?") { _ in true }
        XCTAssertFalse(sent, "lost")
        XCTAssertNil(page.phone.voice.central?.movedTo)
        XCTAssertFalse(page.phone.voice.isClosed)
    }

    func testWithWalnutLeftTheyAreSentThereAndThePageFollowsOnReturn() async {
        let (page, posted) = await moving { "s-new" }
        defer { page.phone.end() }
        page.phone.sendsToMain = true
        page.phone.leave()
        page.phone.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("sent there") { posted().count == 1 }
        XCTAssertEqual(page.phone.sent, [], "sent to a session that answers nobody")
        await waitUntil("it says so") { self.said(page) == ["Sent. Open Walnut for the answer."] }
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        XCTAssertFalse(page.phone.voice.isClosed, "it stopped listening on a walk")
        page.phone.comeBack()
        page.phone.voice.central?.pageMayBeOld()
        await waitUntil("the page follows") { page.phone.voice.central?.movedTo != nil }
        XCTAssertEqual(page.phone.voice.central?.movedTo?.sent.count, 1)
    }

    /// Walnut is opened while it still says to open it, and the page looks only then.
    func testOpenedInTheMiddleOfThatLineThePageFollowsAfterIt() async {
        let (page, posted) = await moving { "s-new" }
        defer { page.phone.end() }
        page.phone.sendsToMain = true
        page.phone.leave()
        page.phone.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("it says so") { page.phone.voice.speaker.isSpeaking }
        page.phone.comeBack()
        await page.phone.voice.followMain()
        XCTAssertNil(page.phone.voice.central?.movedTo, "it cut its own line")
        await waitUntil("the page follows") { page.phone.voice.central?.movedTo != nil }
        XCTAssertEqual(page.phone.voice.central?.movedTo, .init(session: "s-new", sent: page.phone.voice.central?.sentElsewhere ?? []))
        XCTAssertEqual(posted().count, 1)
        XCTAssertTrue(page.phone.voice.isClosed, "two voice modes on one microphone")
    }

    func testWordsKeptForAMacThatIsAwayAreSaidToWait() async {
        let (page, _) = await moving(to: { "s-new" }, holds: true)
        defer { page.phone.end() }
        let sent = await page.phone.voice.sendToMain("what needs me?") { _ in true }
        XCTAssertTrue(sent)
        XCTAssertNil(page.phone.voice.central?.movedTo, "it waits on a page for an answer that is hours away")
        await waitUntil("it says so") { self.said(page) == ["Your Mac is away. The CEO gets it when it is back."] }
    }

    func testThePageFollowsMainWhenNothingIsGoingOn() async {
        let (page, _) = await moving { "s-new" }
        defer { page.phone.end() }
        page.phone.room.talk(SilentRoom.words(seconds: 2))
        await waitUntil("hearing them") { page.phone.voice.takeHeardSpeech }
        await page.phone.voice.followMain()
        XCTAssertNil(page.phone.voice.central?.movedTo, "it left them in the middle of a sentence")
        await waitUntil("sent") { page.phone.sent.count == 1 }
        page.theySent("m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("the answer") { self.said(page).count == 1 }
        XCTAssertNil(page.phone.voice.central?.movedTo, "it left in the middle of their answer")
        // Nobody asks again: it goes once the answer was read.
        await waitUntil("the page follows") { page.phone.voice.central?.movedTo != nil }
        XCTAssertEqual(page.phone.voice.central?.movedTo?.session, "s-new")
    }
}
