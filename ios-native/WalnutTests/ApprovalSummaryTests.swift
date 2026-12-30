import XCTest
@testable import Walnut

/// The approval sheet leads with what the step does and why, as the web dialog does
/// (web/src/components/approvals/approval-context.tsx summaryOf): the asker's own line and why,
/// else the summary Walnut wrote (src/core/approvals/summary.ts). An older server's approval, with
/// no context at all, still decodes and leads with its own line.
final class ApprovalSummaryTests: XCTestCase {
    private func decode(_ context: String?) throws -> Approval {
        let json = """
        {"id":"apr-sum1","what":"Push commit a1b2c3d to origin mainline in seed-list","digest":"d","mode":"biometric",
         "requester":{"host":"box-one","taskTitle":"Repaint the shed"},"createdAt":"2026-01-01T00:00:00.000Z",
         "expiresAt":"2026-01-01T00:05:00.000Z","status":"pending"\(context.map { ",\"context\":\($0)" } ?? "")}
        """
        return try JSONDecoder().decode(Approval.self, from: Data(json.utf8))
    }

    func testOlderServerWithNoContextLeadsWithItsOwnLine() throws {
        let a = try decode(nil)
        XCTAssertEqual(a.lead.text, "Push commit a1b2c3d to origin mainline in seed-list")
        XCTAssertFalse(a.lead.byWalnut)
        XCTAssertNil(a.lead.why)
        XCTAssertTrue(a.awaitsSummary)
    }

    func testWalnutSummaryLeadsOnceItArrives() throws {
        let a = try decode(#"{"why":"last words","whyFrom":"session","summary":"Pushes the two seed list commits so the garden page shows them."}"#)
        XCTAssertEqual(a.lead.text, "Pushes the two seed list commits so the garden page shows them.")
        XCTAssertTrue(a.lead.byWalnut)
        XCTAssertNil(a.lead.why, "the session's last words are never shown as a reason")
        XCTAssertFalse(a.awaitsSummary)
    }

    func testTheAskersOwnWhyWinsOverAnySummary() throws {
        let a = try decode(#"{"why":"The garden page links to them.","whyFrom":"asker","summary":"must not show"}"#)
        XCTAssertEqual(a.lead.text, "Push commit a1b2c3d to origin mainline in seed-list")
        XCTAssertEqual(a.lead.why, "The garden page links to them.")
        XCTAssertFalse(a.lead.byWalnut)
        XCTAssertFalse(a.awaitsSummary)
    }

    /// A Git push's single-use envelope, which must never show whole, as raw JSON, above the buttons.
    private func decodeSingleUse() throws -> Approval {
        let ctx = #"{"commitSha":"b2c3d4e000000000000000000000000000000000","operation":"push","remote":"origin","remoteRef":"refs/heads/mainline","repository":"/home/dev/.local/state/open-walnut/tasks/t-0001/seed-list","version":"walnut-git-operation-v1"}"#
        let env: [String: Any] = ["version": "walnut-single-use-v1", "nonce": "ab", "context": ctx, "why": "x"]
        let detail = String(data: try JSONSerialization.data(withJSONObject: env), encoding: .utf8)!
        let obj: [String: Any] = [
            "id": "apr-sig1", "what": "Push commit b2c3d4e to origin mainline in seed-list", "detail": detail, "digest": "d",
            "mode": "biometric", "requester": ["host": "box-one"], "createdAt": "2026-01-01T00:00:00.000Z",
            "expiresAt": "2026-01-01T00:05:00.000Z", "status": "pending", "singleUse": true,
            "context": ["summary": "Pushes the two shelf label commits to the shared repo.", "whyFrom": "session"],
        ]
        return try JSONDecoder().decode(Approval.self, from: try JSONSerialization.data(withJSONObject: obj))
    }

    func testASingleUseEnvelopeFoldsUnderDetailsAndTheRepoLineLeads() throws {
        let a = try decodeSingleUse()
        XCTAssertEqual(a.lead.text, "Pushes the two shelf label commits to the shared repo.")
        XCTAssertNil(a.words, "a single-use envelope is never shown as the request in words")
        let tech = try XCTUnwrap(a.technicalDetail)
        XCTAssertTrue(tech.bound)
        XCTAssertTrue(tech.text.contains("\"remoteRef\" : \"refs/heads/mainline\""), tech.text)
        XCTAssertFalse(tech.text.contains("walnut-single-use-v1"), "Details holds the exact context, not the envelope around it")
        XCTAssertEqual(a.repoLine, "~/.local/state/open-walnut/tasks/t-0001/seed-list \u{2192} mainline")
    }

    func testWalnutsOwnAskReadsItsWordsWholeWithNoDetails() throws {
        let json = """
        {"id":"apr-w1","what":"Let Notes click Send on mail.example.test?","detail":"Message it sends: The paper boat is blue.","digest":"d","mode":"tap",
         "requester":{"host":"mac"},"createdAt":"2026-01-01T00:00:00.000Z","expiresAt":"2026-01-01T00:05:00.000Z","status":"pending","detailRole":"summary"}
        """
        let a = try JSONDecoder().decode(Approval.self, from: Data(json.utf8))
        XCTAssertEqual(a.words, "Message it sends: The paper boat is blue.")
        XCTAssertNil(a.technicalDetail)
        XCTAssertNil(a.repoLine)
    }

    /// What a thread's card and a task's Action needed line show under the lead, beside Approve
    /// The summary is always visible without opening Details, which holds only technical detail
    /// such as the command.
    func testUnderTheLeadEveryPlaceWithApproveReadsTheWhyOrTheRequestNeverTheTechnicalDetail() throws {
        let summed = try decode(#"{"whyFrom":"session","summary":"Pushes the two seed list commits so the garden page shows them."}"#)
        XCTAssertEqual(summed.underLead, ["Push commit a1b2c3d to origin mainline in seed-list"], "under Walnut's summary, the line that is approved")
        let asked = try decode(#"{"why":"The garden page links to them.","whyFrom":"asker"}"#)
        XCTAssertEqual(asked.underLead, ["The garden page links to them."])
        XCTAssertEqual(try decode(nil).underLead, [], "before the summary is written: the request's line leads, nothing under it")
        let env = try decodeSingleUse()
        XCTAssertEqual(env.underLead, ["Push commit b2c3d4e to origin mainline in seed-list"])
        XCTAssertFalse(env.underLead.joined().contains("walnut-single-use-v1"), "the envelope stays in the sheet's Details")
    }

    func testATasksActionNeededLineLeadsWithTheSummaryOnceTheCenterHoldsIt() throws {
        let item = WalnutActionItem(kind: "approval", id: "apr-sum1", summary: "Push commit a1b2c3d to origin mainline in seed-list")
        let before = ActionNeededModel.lineWords(item, approval: nil)
        XCTAssertEqual(before.summary, item.summary)
        XCTAssertNil(before.detail)
        let a = try decode(#"{"whyFrom":"session","summary":"Pushes the two seed list commits so the garden page shows them."}"#)
        let after = ActionNeededModel.lineWords(item, approval: a)
        XCTAssertEqual(after.summary, "Pushes the two seed list commits so the garden page shows them.")
        XCTAssertEqual(after.detail, "Push commit a1b2c3d to origin mainline in seed-list")
        var other = item
        other.kind = "letter"
        XCTAssertEqual(ActionNeededModel.lineWords(other, approval: a).summary, item.summary, "only an approval reads the center's copy")
    }

    func testAnOlderServersDetailStaysTechnical() throws {
        let a = try decode(nil)
        XCTAssertNil(a.words)
        XCTAssertNil(a.technicalDetail, "no detail, no Details fold")
    }
}
