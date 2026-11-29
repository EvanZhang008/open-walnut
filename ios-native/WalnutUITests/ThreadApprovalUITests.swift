import XCTest

/// An approval its work waits on shows on the thread's card on the phone: its line opens the whole
/// request in the approval sheet, and Approve on the card answers it (2026-11-29, the user: "在这个
/// thread 里面直接 hyperlink 这个 approval ... 我也可以在这里面 approve，那也可以在正常的 approval
/// 里面 approve，都可以"). The fixture's first thread is handed to its worker, and the fixture serves
/// one approval that worker asked, open until answered (no clock: "Waits for you").
///
/// Paired to `ChatPlaceFixtureServer` with `OrgThreadsFixture` (a loopback server this runner hosts:
/// no Walnut, nobody's data). Nothing here sends a message.
final class ThreadApprovalUITests: ThreadPushUITestCase {
    override var shotPrefix: String { "A" }

    static let approvalID = "apr-fixture-thread"
    private let lock = NSLock()
    /// The answers the app sent, in order.
    private var answers: [String] = []

    private static func iso(_ d: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: d)
    }

    private static let made = Date().addingTimeInterval(-3 * 3600)

    /// The worker's ask, as the server holds one open until answered.
    private static func served(_ decision: String? = nil) -> [String: Any] {
        var a: [String: Any] = [
            "id": approvalID, "what": "Pay $30.00 on pay.example.test", "digest": String(repeating: "2", count: 64),
            "mode": "tap", "status": "pending", "untilBack": true,
            "requester": ["host": "mac", "local": true, "taskId": OrgThreadsFixture.workerTaskID, "taskTitle": OrgThreadsFixture.workerTitle],
            "createdAt": iso(made), "expiresAt": iso(made.addingTimeInterval(30 * 86_400)),
            "context": ["why": "The invoice is due on Friday.", "whyFrom": "asker"],
        ]
        if let decision {
            a["status"] = decision == "approve" ? "approved" : "denied"
            a["answer"] = ["decision": decision, "at": iso(Date()), "mode": "tap", "device": ["name": "iPhone 17 Pro", "kind": "iphone"]]
        }
        return a
    }

    override func setUpWithError() throws {
        try super.setUpWithError()
        fixture?.extraRoutes = { [weak self] method, target, body in
            guard let self else { return nil }
            let path = String(target.split(separator: "?").first ?? "")
            self.lock.lock()
            defer { self.lock.unlock() }
            let decision = self.answers.last
            switch (method, path) {
            case ("GET", "/api/v1/approvals"):
                return (200, ["approvals": decision == nil ? [Self.served()] : [], "keys": [] as [Any]])
            case ("GET", "/api/v1/approvals/\(Self.approvalID)"):
                return (200, ["approval": Self.served(decision)])
            case ("POST", "/api/v1/approvals/\(Self.approvalID)/answer"):
                let sent = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
                let d = sent?["decision"] as? String ?? "?"
                self.answers.append(d)
                return (200, ["approval": Self.served(d)])
            default:
                return nil
            }
        }
    }

    private var sent: [String] { lock.lock(); defer { lock.unlock() }; return answers }

    /// The sheet the app raises by itself for a waiting approval, closed the way he closes it.
    private func closeSheetIfUp(_ seconds: TimeInterval) {
        let close = app.buttons["approval.close"]
        if close.waitForExistence(timeout: seconds) { close.tap() }
        XCTAssertTrue(el("approval.sheet").waitForNonExistence(timeout: 5), "the approval sheet stayed up")
    }

    private func part(_ id: String) -> XCUIElement {
        el("org.thread.approval.\(Self.approvalID)").descendants(matching: .any).matching(identifier: id).firstMatch
    }

    func testTheThreadsCardShowsItsWorksApprovalOpensItAndApprovesIt() throws {
        app = try launchPaired(["-walnut.debugThreadPush", "\(vp) \(ids[0])"])
        closeSheetIfUp(30)
        XCTAssertTrue(card(ids[0]).waitForExistence(timeout: 60), "the push opened no thread page")
        let box = el("org.thread.approval.\(Self.approvalID)")
        XCTAssertTrue(box.waitForExistence(timeout: 20), "the first thread's card shows no approval of its worker")
        bringIntoView(box)
        XCTAssertTrue(box.staticTexts["Waits for you"].exists, "an ask with no clock must say it waits, never a countdown")
        shot("thread-card-approval")

        // Its line is the link to the whole request: the sheet, with Approve there too.
        let open = part("org.thread.approval.open")
        XCTAssertTrue(open.waitForExistence(timeout: 5), "the approval's line is no link")
        touch(open)
        XCTAssertTrue(el("approval.sheet").waitForExistence(timeout: 15), "the line opened no approval sheet")
        XCTAssertTrue(el("approval.waits").waitForExistence(timeout: 5), "the sheet shows a countdown for an ask with no clock")
        shot("sheet-from-thread")
        closeSheetIfUp(5)
        XCTAssertEqual(sent, [], "opening and closing the request answered it")

        // Approve on the card itself.
        let approve = part("org.thread.approval.approve")
        XCTAssertTrue(approve.waitForExistence(timeout: 10), "the card has no Approve")
        bringIntoView(approve)
        touch(approve)
        XCTAssertTrue(poll(10) { self.sent == ["approve"] }, "the card's Approve sent \(sent)")
        XCTAssertTrue(box.waitForNonExistence(timeout: 10), "the approval stayed on the card once approved")
        shot("approved-from-thread")
        print("[evidence] the thread's card showed the worker's approval, opened it whole, and approved it with one tap")
    }
}
