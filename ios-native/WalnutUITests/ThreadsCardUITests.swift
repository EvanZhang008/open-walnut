import XCTest

/// The Card view of Threads (`OrgCardFlow`), walked by hand with three invented threads: one to decide, two to read. One thing is
/// in front of him, his press brings the next at once, and what he did he can take back. It is the same from today's page and
/// from the lighter one.
final class ThreadsCardUITests: ThreadStagesUITestCase {
    typealias D = WalkData

    func testHeDecidesOneAfterAnotherAndTakesOneBack() throws {
        let data = WalkData(keeps: [D.counter, D.boat, D.bike])
        try launch(data, push: D.counter, ["-walnut.debug.dictationText", "Count me in"])
        XCTAssertTrue(element(D.counter).waitForExistence(timeout: 30), "the page did not open on its list")
        band = listBand(app)
        // The push that opened the page has its card at the top for a moment.
        rest(4)
        XCTAssertTrue(inSight(el("org.threads.look")), "no way to the Card view over the list")
        shot("00-the-list")
        press("org.threads.look")
        fronts("Kitchen counter", left: 3)
        shot("01-to-decide")
        XCTAssertTrue(el("org.card.option.o2").exists, "the choices are not all there")
        XCTAssertTrue(el("org.card.question").exists, "its question does not stand over its choices")
        XCTAssertTrue(el("org.card.reply.input").exists, "no field for his own words")

        // His choice brings the next at once; Undo gives it back, and nothing was sent.
        press("org.card.option.o1")
        let undo = el("org.card.undo")
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "no Undo after his choice")
        undo.tap()
        fronts("Kitchen counter", left: 3)
        XCTAssertEqual(data.waits.decide, 1, "a choice he took back was sent")
        press("org.card.option.o1")
        fronts("Paper-boat race in June", left: 2)
        XCTAssertTrue(says("org.card.last", "Chose Oak, oiled"), "what he did last is not said")
        shot("02-the-next")

        // Skip leaves it open: it is still counted, and comes again after the other.
        press("org.card.skip")
        fronts("Bike repair", left: 2)

        // Another tab and back, then the list and back: the same one stands there.
        let mine = AppTab.allCases.first { app.tab($0).isSelected } ?? .chat
        app.tab(mine == .inbox ? .settings : .inbox).tap()
        XCTAssertTrue(pollUntil(timeout: 5) { !self.app.tab(mine).isSelected }, "he is still on the same tab")
        app.tab(mine).tap()
        fronts("Bike repair", left: 2)
        press("org.threads.look")
        XCTAssertTrue(el("org.card.thread").waitForNonExistence(timeout: 10), "the Card view stayed")
        press("org.threads.look")
        fronts("Bike repair", left: 2)
        press("org.card.skip")
        fronts("Paper-boat race in June", left: 2)

        // Acknowledge, and its Undo.
        press("org.card.ack")
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "no Undo after Acknowledge")
        undo.tap()
        fronts("Paper-boat race in June", left: 2)
        shot("03-taken-back")

        // The whole thread, then the last ones.
        app.segmentedControls.buttons["Thread"].firstMatch.tap()
        fronts("Paper-boat race in June", left: 2)
        shot("04-the-whole-thread")
        // He speaks his reply: the next one comes with its mic on, and Acknowledge there is as if it were not.
        XCTAssertFalse(el("voice.thread-card.voiceStop").exists, "a mic is on that he never pressed")
        press("voice-mic.thread-card")
        XCTAssertTrue(el("voice.thread-card.voiceStop").waitForExistence(timeout: 8), "the mic did not come on")
        press("org.card.reply.send")
        fronts("Bike repair", left: 1)
        XCTAssertTrue(el("voice.thread-card.voiceStop").waitForExistence(timeout: 8), "the next one's mic is off")
        shot("04b-the-next-listens")
        press("org.card.ack")
        XCTAssertTrue(says("org.card.empty", "Nothing needs you"), "the last one left no word that he is through")
        shot("05-nothing-left")
        // At once, before the result of his first choice comes as news: the way to the list sends what is still held.
        press("org.card.toList")
        XCTAssertTrue(el("org.card.empty").waitForNonExistence(timeout: 10), "the Card view stayed")
        XCTAssertTrue(el("org.threads.look").waitForExistence(timeout: 10), "the list did not come back")
        XCTAssertFalse(el("org.threads.count").exists, "it came back as the lighter page")
        XCTAssertTrue(pollUntil(timeout: 20) { data.waits == (0, 0) }, "the server still waits for \(data.waits)")
    }

    /// From the lighter page's bar, and Acknowledge on a question: it closes with nothing chosen, and Undo gives it back.
    func testFromTheLighterPageHeClosesAQuestionWithoutChoosing() throws {
        let data = WalkData(light: true, acks: true, keeps: [D.counter, D.bike])
        try launch(data, push: D.counter)
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 30), "the page did not open on its list")
        press("org.threads.look")
        fronts("Kitchen counter", left: 2)
        press("org.card.ack")
        let undo = el("org.card.undo")
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "no Undo after Acknowledge")
        undo.tap()
        fronts("Kitchen counter", left: 2)
        press("org.card.ack")
        fronts("Bike repair", left: 1)
        shot("11-the-next")
        XCTAssertTrue(pollUntil(timeout: 20) { data.waits.decide == 0 }, "the question was not closed")
        press("org.threads.look")
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 10), "the list did not come back")
    }

    /// The thing in front is of thread `title`, and `left` are.
    private func fronts(_ title: String, left: Int, line: UInt = #line) {
        XCTAssertTrue(says("org.card.thread", title), "in front: \(readOnce(el("org.card.thread"))?.label ?? "nothing")", line: line)
        XCTAssertTrue(says("org.card.left", "\(left) left"), "the count says \(readOnce(el("org.card.left"))?.label ?? "nothing")", line: line)
    }
}
