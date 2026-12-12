import XCTest
import UIKit

/// A MESSAGE SENT WHILE THE LEADING COMPUTER SLEEPS: ITS ANSWER STAYS, AND IT DOES NOT READ QUEUED.
///
/// Field report (2026-12-08, the owner's phone, a session on a remote host while the Mac
/// slept): the message he sent kept "Queued" and a Withdraw under it although the session
/// had it, and the AI's reply showed for about a second and then went away. The replica
/// had delivered the message straight to the session's host and the stream carried the
/// answer, but the two reads the page makes afterwards came from the sleeping Mac's side:
/// the transcript was the copy synced before the turn, and the line (`GET …/queue`)
/// answered 503. The page took the old copy for the turn's own rows and retired what the
/// stream had drawn; nothing ended the Queued.
///
/// The box is `tests/ui/mid-turn-stub-server.mjs` in its session-replica mode with the
/// leader moved away (`POST /__stub/session-leader?away=1`). Every assertion is what a
/// person sees: the reply on screen, once; no Queued badge; and after the leader returns,
/// each row once.
///
/// RUN IT with the stub running and WALNUT_UITEST_SERVER pointed at it (see
/// `MidTurnQueueUITests` for why a bare `xcodebuild` skips every case here).
final class SessionLeaderAwayUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private static let sent = "Are you there"
    private static let reply = "Yes. All three answers went out."
    private static let second = "Thanks"
    private static let secondReply = "Anytime. The review is still open."

    @MainActor
    func testTheAnswerStaysAndTheMessageIsNotQueuedWhileTheLeaderIsAway() async throws {
        let stub = try await stubUnderTest()
        try await stub.reset()
        try await stub.call("POST", "__stub/work-session?on=1")
        try await stub.call("POST", "__stub/session-replica?on=1&rows=6")
        let app = try launchPaired()
        try openSessionPage(app)
        try await Task.sleep(for: .seconds(3))

        // 1. The leader goes away: from here the transcript is the synced copy.
        try await stub.call("POST", "__stub/session-leader?away=1")

        // 2. Send. The replica delivers it straight to the host.
        type(Self.sent, into: element(app, "chat.composer"), of: app)
        let send = app.buttons["chat.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10) && send.isEnabled, "send is not available")
        send.tap()
        XCTAssertTrue(waitForMatch(app, Self.sent, timeout: 15), "the sent message never appeared on the page")
        dismissKeyboard(app, beside: Self.sent)
        try await stub.screenshot(app, "leader-away-01-sent")

        // 3. The session answers: the stream carries the turn, the copy never will.
        try await stub.call("POST", "__stub/session-turn?text=\(Self.reply.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!)")
        XCTAssertTrue(waitForMatch(app, Self.reply, timeout: 15), "the streamed reply never appeared")
        try await stub.screenshot(app, "leader-away-02-replied")

        // 4. The turn-end read and the reads after it come from the old copy, and the line
        //    does not answer. Watch the page for longer than both take.
        let badge = element(app, "chat.queuedBadge")
        let deadline = Date().addingTimeInterval(14)
        var lostAt: TimeInterval?
        let from = Date()
        while Date() < deadline {
            if matches(app, Self.reply).isEmpty { lostAt = Date().timeIntervalSince(from); break }
            usleep(300_000)
        }
        try await stub.screenshot(app, "leader-away-03-after-old-reads")
        XCTAssertNil(lostAt, "the reply went away \(String(format: "%.1f", lostAt ?? 0)) s after it was shown")
        XCTAssertEqual(matches(app, Self.reply).count, 1, "the reply is not on screen exactly once")
        XCTAssertEqual(matches(app, Self.sent).count, 1, "the sent message is not on screen exactly once")
        XCTAssertFalse(badge.exists && badge.label.contains("Queued"),
                       "the message still reads \(badge.exists ? badge.label : "") after the session answered it")
        XCTAssertFalse(element(app, "chat.withdrawQueued").exists, "a Withdraw is offered for a message the session answered")
        let sentRow = try XCTUnwrap(matches(app, Self.sent).first)
        let replyRow = try XCTUnwrap(matches(app, Self.reply).first)
        XCTAssertLessThan(sentRow.minY, replyRow.minY, "the reply is not below the message it answers")

        // 5. A second message while the leader is still away: both turns stay, in order.
        type(Self.second, into: element(app, "chat.composer"), of: app)
        send.tap()
        XCTAssertTrue(waitForMatch(app, Self.second, timeout: 15), "the second message never appeared")
        dismissKeyboard(app, beside: Self.second)
        try await stub.call("POST", "__stub/session-turn?text=\(Self.secondReply.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!)")
        XCTAssertTrue(waitForMatch(app, Self.secondReply, timeout: 15), "the second reply never appeared")
        try await Task.sleep(for: .seconds(8))
        try await stub.screenshot(app, "leader-away-04-two-turns")
        assertOnceAndInOrder(app, step: "two turns while away")
        XCTAssertFalse(badge.exists && badge.label.contains("Queued"), "the second message reads Queued")

        // 6. The leader returns: the page reads the host's transcript and every row is there once.
        try await stub.call("POST", "__stub/session-leader?away=0")
        try await Task.sleep(for: .seconds(9))
        try await stub.screenshot(app, "leader-away-05-leader-back")
        assertOnceAndInOrder(app, step: "leader back")
        XCTAssertFalse(badge.exists, "a badge is left after the transcript named the messages")
    }

    private static let busyFirst = "Please check the canary pool again before the next wave starts, and tell me which pods restarted in the last ten minutes."
    private static let busySecond = "Also keep the old replica set around until I say so."
    private static let busyReply = "No pod restarted. The old replica set is kept."

    /// A MESSAGE SENT TO A BUSY SESSION WHILE THE LEADER IS AWAY STAYS ON SCREEN.
    ///
    /// Field report (2026-12-11, the owner's phone, a large session on a remote host while the
    /// Mac was off): "I sent a message, it shows for a second, then it is gone, and I do not
    /// know where it went"; it was back, with the reply, once the turn ended and the Mac
    /// answered again. The replica read the session from its host's stream file, whose newest
    /// 512 KB held a dozen rows of a turn nobody on the page had begun: no user row at all.
    /// The row of his own message was the first user row the page got.
    ///
    /// The box is the stub's short-tail mode (`POST /__stub/session-short-tail`). The page is
    /// watched from the send to past the turn's end: each message he sent is on screen in
    /// every look.
    @MainActor
    func testAMessageSentToABusySessionStaysOnScreenWhileTheLeaderIsAway() async throws {
        let stub = try await stubUnderTest()
        try await stub.reset()
        try await stub.call("POST", "__stub/work-session?on=1")
        try await stub.call("POST", "__stub/session-replica?on=1&rows=60")
        // 1. The leader is away and the session is busy: every read is its newest dozen rows,
        //    and the stream sends the page the turn they came from once more.
        try await stub.call("POST", "__stub/session-short-tail?on=1&hold=1&ring=1")
        let app = try launchPaired()
        try openSessionPage(app)
        try await Task.sleep(for: .seconds(12))
        try await stub.screenshot(app, "short-tail-02-short-page")

        // 2. Send. The host has it at once; the page's next read is a few seconds away.
        type(Self.busyFirst, into: element(app, "chat.composer"), of: app)
        let send = app.buttons["chat.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10) && send.isEnabled, "send is not available")
        send.tap()
        let first = String(Self.busyFirst.prefix(28))
        XCTAssertTrue(waitForMatch(app, first, timeout: 15), "the sent message never appeared on the page")
        dismissKeyboard(app, beside: first)
        try await stub.screenshot(app, "short-tail-03-sent")

        // 3. The turn begins, then a read carries the message's own row.
        var lost: [String: String] = [:]
        try await stub.call("POST", "__stub/session-tail-step?do=start")
        watch(app, [first], seconds: 2, step: "turn began", lost: &lost)
        try await stub.call("POST", "__stub/session-tail-step?do=land")
        watch(app, [first], seconds: 9, step: "its row was read", lost: &lost)
        try await stub.screenshot(app, "short-tail-04-row-read")
        try await stub.call("POST", "__stub/session-tail-step?do=tool")
        watch(app, [first], seconds: 2, step: "tool 1", lost: &lost)
        try await stub.call("POST", "__stub/session-tail-step?do=result")
        watch(app, [first], seconds: 6, step: "result 1", lost: &lost)
        try await stub.screenshot(app, "short-tail-05-first-tool")

        // 4. A second message while the turn runs.
        type(Self.busySecond, into: element(app, "chat.composer"), of: app)
        send.tap()
        let second = String(Self.busySecond.prefix(28))
        XCTAssertTrue(waitForMatch(app, second, timeout: 15), "the second message never appeared on the page")
        dismissKeyboard(app, beside: second)
        try await stub.call("POST", "__stub/session-tail-step?do=land")
        watch(app, [second], seconds: 8, step: "second row was read", lost: &lost)
        try await stub.screenshot(app, "short-tail-06-second-sent")
        for n in 2...6 {
            try await stub.call("POST", "__stub/session-tail-step?do=tool")
            watch(app, [second], seconds: 1.5, step: "tool \(n)", lost: &lost)
            try await stub.call("POST", "__stub/session-tail-step?do=result")
            watch(app, [second], seconds: 4, step: "result \(n)", lost: &lost)
        }
        try await stub.screenshot(app, "short-tail-07-tools")

        // 5. The turn's last words and its end; the reads after it are still the short tail.
        try await stub.call("POST", "__stub/session-tail-step?do=reply&text=\(Self.busyReply.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!)")
        try await stub.call("POST", "__stub/session-tail-step?do=end")
        watch(app, [second, Self.busyReply], seconds: 12, step: "turn ended", lost: &lost)
        try await stub.screenshot(app, "short-tail-08-turn-ended")

        XCTAssertTrue(lost.isEmpty, "left the screen: " + lost.map { "\"\($0.key)\" at \($0.value)" }.sorted().joined(separator: "; "))
        // Each thing once, in the order it happened.
        let rows = [first, second, Self.busyReply].map { matches(app, $0) }
        XCTAssertEqual(rows.map(\.count), [1, 1, 1], "a message or the reply is not on screen exactly once")
        if rows.allSatisfy({ $0.count == 1 }) {
            XCTAssertLessThan(rows[0][0].minY, rows[1][0].minY, "the second message is not below the first")
            XCTAssertLessThan(rows[1][0].minY, rows[2][0].minY, "the reply is not below the messages it answers")
        }
        let badge = element(app, "chat.queuedBadge")
        XCTAssertFalse(badge.exists && badge.label.contains("Queued"), "a message the session ran still reads Queued")
    }

    /// Looks at the page every third of a second for `seconds`: a needle with no row between the
    /// top bar and the composer is written down once, with the step and the time it was missed.
    @MainActor
    private func watch(_ app: XCUIApplication, _ needles: [String], seconds: TimeInterval, step: String, lost: inout [String: String]) {
        let from = Date()
        repeat {
            let bottom = element(app, "chat.composer").frame.minY
            let at = String(format: "%.1f", Date().timeIntervalSince(from))
            for needle in needles {
                let rows = matches(app, needle)
                let seen = rows.filter { $0.maxY > 110 && $0.minY < bottom - 4 }
                print("[evidence] \(step) +\(at)s \"\(needle.prefix(16))\" rows=\(rows.map { "\(Int($0.minY))..\(Int($0.maxY))" }) composer=\(Int(bottom))")
                if seen.isEmpty && lost[needle] == nil { lost[needle] = "\(step) +\(at)s" }
            }
            usleep(300_000)
        } while Date().timeIntervalSince(from) < seconds
    }

    /// A MESSAGE THE SESSION'S OWN COMPUTER KEEPS: SENT OR WITHDRAWN FROM THE PHONE, NEVER EDITED.
    ///
    /// The queue of a session its host's own server runs lists the host's set-aside rows marked
    /// `onHost`. The server sends and withdraws such a row through the host and refuses every
    /// edit of it, so the sheet shows its words and both buttons, and offers no way to change
    /// the words (a Save here could only ever fail).
    @MainActor
    func testAMessageTheHostKeepsIsSentOrWithdrawnButNotEdited() async throws {
        let stub = try await stubUnderTest()
        try await stub.reset()
        try await stub.call("POST", "__stub/work-session?on=1")
        try await stub.call("POST", "__stub/session-replica?on=1&rows=6")
        let kept = "Ship the notes after the review"
        try await stub.call("POST", "__stub/session-host-row?text=\(kept.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!)")
        let app = try launchPaired()
        try openSessionPage(app)

        let row = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", "session.queue.row.")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "the message the host keeps is not listed")
        try await stub.screenshot(app, "host-row-01-listed")
        row.tap()

        let editor = element(app, "session.queue.edit.text")
        XCTAssertTrue(editor.waitForExistence(timeout: 10), "the message did not open")
        try await stub.screenshot(app, "host-row-02-sheet")
        XCTAssertTrue((editor.value as? String ?? "").contains(kept), "the sheet does not show the message's words")
        XCTAssertFalse(editor.isEnabled, "the words can be changed although the server refuses every edit of this row")
        XCTAssertFalse(matches(app, "cannot be changed here").isEmpty, "the sheet does not say why the words are fixed")
        let sendNow = element(app, "session.queue.sendNow")
        XCTAssertTrue(sendNow.exists && sendNow.isEnabled, "Send now is not offered")
        let withdraw = element(app, "session.queue.withdrawSheet")
        XCTAssertTrue(withdraw.exists && withdraw.isEnabled, "Withdraw is not offered")

        withdraw.tap()
        XCTAssertTrue(editor.waitForNonExistence(timeout: 10), "Withdraw left the sheet up")
        XCTAssertTrue(row.waitForNonExistence(timeout: 15), "the withdrawn message is still listed")
        try await stub.screenshot(app, "host-row-03-withdrawn")
    }

    @MainActor
    private func assertOnceAndInOrder(_ app: XCUIApplication, step: String) {
        let needles = [Self.sent, Self.reply, Self.second, Self.secondReply]
        let rows = needles.map { matches(app, $0) }
        print("[evidence] \(step): " + zip(needles, rows).map { "\"\($0)\" count=\($1.count) minY=\($1.map(\.minY))" }.joined(separator: " "))
        for (needle, found) in zip(needles, rows) {
            XCTAssertEqual(found.count, 1, "\(step): \"\(needle)\" is not on screen exactly once")
        }
        guard rows.allSatisfy({ $0.count == 1 }) else { return }
        let ys = rows.map { $0[0].minY }
        for i in 1..<ys.count {
            XCTAssertLessThan(ys[i - 1], ys[i], "\(step): \"\(needles[i - 1])\" is not above \"\(needles[i])\"")
        }
    }

    // MARK: - Reading the page (as SessionMidTurnOrderUITests reads it)

    @MainActor
    private func matches(_ app: XCUIApplication, _ needle: String) -> [CGRect] {
        let window = app.windows.firstMatch.frame
        let found = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", needle, needle))
            .allElementsBoundByIndex
        var frames: [CGRect] = []
        for element in found where element.identifier != "chat.composer" {
            let f = element.frame
            guard !f.isEmpty, f.intersects(window) else { continue }
            if frames.contains(where: { Self.same($0, f) }) { continue }
            frames.append(f)
        }
        return frames
            .filter { outer in
                !frames.contains { inner in
                    !Self.same(inner, outer) && inner.height < outer.height
                        && outer.contains(CGPoint(x: inner.midX, y: inner.midY))
                }
            }
            .sorted { $0.minY < $1.minY }
    }

    private static func same(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minY - b.minY) < 1 && a.intersects(b)
    }

    @MainActor
    private func waitForMatch(_ app: XCUIApplication, _ needle: String, timeout: TimeInterval) -> Bool {
        waitUntil(timeout: timeout) { !self.matches(app, needle).isEmpty }
    }

    // MARK: - Driving the app

    @MainActor
    private func dismissKeyboard(_ app: XCUIApplication, beside needle: String) {
        guard app.keyboards.firstMatch.exists else { return }
        if let row = matches(app, needle).last {
            app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: 24, dy: row.midY)).tap()
        }
        if !waitUntil(timeout: 5, { !app.keyboards.firstMatch.exists }) {
            app.collectionViews.firstMatch.swipeDown()
        }
        XCTAssertTrue(waitUntil(timeout: 10) { !app.keyboards.firstMatch.exists }, "the keyboard did not go away")
        usleep(500_000)
    }

    /// Tasks tab → the work task's row → its session page, waiting for the composer.
    @MainActor
    private func openSessionPage(_ app: XCUIApplication) throws {
        let tasksTab = app.tab(.tasks)
        XCTAssertTrue(tasksTab.waitForExistence(timeout: 60), "the tab bar never appeared")
        tasksTab.tap()
        let scrim = element(app, "tasks.drawer.scrim")
        if !scrim.waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10))
            menu.tap()
        }
        XCTAssertTrue(scrim.waitForExistence(timeout: 10), "the board drawer did not open")
        let row = element(app, "board.row.task-stub-work")
        XCTAssertTrue(row.waitForExistence(timeout: 45), "the board never showed the work task")
        XCTAssertTrue(waitToMatch(row, "isHittable == true", timeout: 10), "the task row never became hittable")
        row.tap()
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 30), "the task did not open its session")
        XCTAssertTrue(element(app, "chat.composer").waitForExistence(timeout: 30), "no composer on the session page")
    }

    @MainActor
    private func type(_ text: String, into field: XCUIElement, of app: XCUIApplication) {
        XCTAssertTrue(field.waitForExistence(timeout: 30), "the composer never appeared")
        field.tap()
        if !app.keyboards.element.waitForExistence(timeout: 10) {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = app.keyboards.element.waitForExistence(timeout: 10)
        }
        field.typeText(text)
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", identifier))
            .firstMatch
    }

    private func waitUntil(timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            usleep(250_000)
        }
        return condition()
    }

    private func launchPaired() throws -> XCUIApplication {
        let (server, token) = try pairing()
        return UITestLaunch.launch([
            "-walnut.serverUrl", UITestLaunch.pairedServer(server), "-walnut.deviceToken", token,
            "-walnut.sessionStreamResumeIDs", "",
        ])
    }

    private func pairing() throws -> (server: String, token: String) {
        guard
            let server = ProcessInfo.processInfo.environment["WALNUT_UITEST_SERVER"],
            let token = ProcessInfo.processInfo.environment["WALNUT_UITEST_TOKEN"],
            !server.isEmpty, !token.isEmpty
        else {
            throw XCTSkip(
                "no pairing reached the test runner: run this through ios-native/tests/ui/run-ui-tests.sh "
                    + "with WALNUT_UITEST_SERVER pointed at a running tests/ui/mid-turn-stub-server.mjs"
            )
        }
        return (server, token)
    }

    private func stubUnderTest() async throws -> StormStub {
        let (server, _) = try pairing()
        guard let base = URL(string: server) else { throw XCTSkip("unusable server URL \(server)") }
        let stub = StormStub(base: base)
        do {
            _ = try await stub.call("GET", "__stub/state")
        } catch {
            throw XCTSkip("\(server) is not the UI stub (no /__stub/state: \(error)); this test never runs against a real Walnut")
        }
        return stub
    }
}
