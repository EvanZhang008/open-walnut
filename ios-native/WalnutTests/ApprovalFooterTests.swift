import XCTest
@testable import Walnut

/// The approval sheet's bottom bar. It never shows a lone Deny, a greyed Approve, or an end line
/// that says only "a device", because each leaves the reader unsure what can be done.
/// For every status and mode: a request still waiting offers Approve and Deny together, both live,
/// whatever mode an older record names; one that is answered, withdrawn or out of time says which,
/// with no answer buttons. A status the app does not know yet counts as ended.
final class ApprovalFooterTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_767_607_200)
    private let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private func approval(status: String, mode: String, expiresIn: TimeInterval, answer: String? = nil, device: String = #"{"name":"Alice's iPhone","kind":"iphone"}"#, answerMode: String = "tap", extra: String = "") throws -> Approval {
        let answerJSON = answer.map { #","answer":{"decision":"\#($0)","at":"2026-01-05T10:00:10.000Z","mode":"\#(answerMode)","device":\#(device)}"# } ?? ""
        let json = """
        {"id":"apr-foot1","what":"Publish the seed list","digest":"d","mode":"\(mode)",
         "requester":{"host":"box-one","taskTitle":"Garden seed list"},"createdAt":"\(iso.string(from: now.addingTimeInterval(-60)))",
         "expiresAt":"\(iso.string(from: now.addingTimeInterval(expiresIn)))","status":"\(status)"\(answerJSON)\(extra)}
        """
        return try JSONDecoder().decode(Approval.self, from: Data(json.utf8))
    }

    func testAWaitingRequestAlwaysOffersLiveApproveAndDeny() throws {
        // An older server's record may still name a device key or a Face ID mode: the phone answers it with a tap.
        let older = [
            "",
            #","signingKeyId":"ak-0000aaaabbbbcccc""#,
            #","signingKeyIds":["ak-0000aaaabbbbcccc","ak-0000111122223333"],"singleUse":true"#,
            #","enrollsKey":"ak-0000ddddeeeeffff","downgraded":"No device signs approvals yet""#,
        ]
        for mode in ["tap", "biometric"] {
            for extra in older {
                let a = try approval(status: "pending", mode: mode, expiresIn: 300, extra: extra)
                XCTAssertEqual(ApprovalSheet.footer(for: a, now: now), .answer, "\(mode) \(extra): a waiting request must offer a live Approve")
            }
        }
    }

    func testEveryEndedRequestSaysSoWithNoAnswerButtons() throws {
        let cases: [(status: String, expiresIn: TimeInterval, answer: String?, line: String)] = [
            ("pending", -1, nil, "Expired: nobody answered in time"),     // out of time while the sheet is open
            ("pending", 0, nil, "Expired: nobody answered in time"),
            ("approved", 300, "approve", "Approved on Alice's iPhone"),
            ("approved", 300, nil, "Approved"),
            ("denied", 300, "deny", "Denied on Alice's iPhone"),
            ("denied", 300, nil, "Denied"),
            ("expired", -10, nil, "Expired: nobody answered in time"),
            ("canceled", 300, nil, "Withdrawn: the script stopped asking"),
            ("some-later-status", 300, nil, "No longer waiting for an answer"),
        ]
        for c in cases {
            for mode in ["tap", "biometric"] {
                let a = try approval(status: c.status, mode: mode, expiresIn: c.expiresIn, answer: c.answer)
                guard case let .ended(line, _) = ApprovalSheet.footer(for: a, now: now) else {
                    return XCTFail("\(c.status) \(mode): an ended request still offered answer buttons")
                }
                XCTAssertEqual(line, c.line, "\(c.status) \(mode)")
                XCTAssertFalse(line.contains("a device"), "the end line names no device it does not know")
            }
        }
    }

    /// A request asked on a Mac (host "00aa11bb22cc", a
    /// container's hash) and answered in the Mac app, whose device name is that same hash.
    func testTheMacAppAndTheWalnutComputerAreNamedNotHashed() throws {
        let a = try approval(status: "approved", mode: "biometric", expiresIn: 300, answer: "approve",
                             device: #"{"id":"ak-0000111122223333","name":"00aa11bb22cc","kind":"mac-app"}"#, answerMode: "biometric")
        XCTAssertEqual(ApprovalSheet.endLine(a), "Approved in the Walnut Mac app")
        let json = """
        {"id":"apr-0000Aaaa0001","what":"Publish the seed list","digest":"d","mode":"biometric",
         "requester":{"host":"00aa11bb22cc","local":true,"taskTitle":"Garden seed list: sort it by month"},
         "createdAt":"2026-01-05T10:00:00.000Z","expiresAt":"2026-01-05T10:05:00.000Z","status":"pending"}
        """
        let asked = try JSONDecoder().decode(Approval.self, from: Data(json.utf8))
        XCTAssertEqual(asked.requesterLine, "Task \u{201C}Garden seed list: sort it by month\u{201D} on the computer Walnut runs on")
    }

    /// The answer carries the digest of the request the sheet showed, and no key or signature.
    func testTheAnswerBodyIsATapWithTheDigest() throws {
        let body = ApprovalAnswerBody(decision: "approve", digest: "abc123", device: .init(name: "Alice's iPhone", kind: "iphone"))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        XCTAssertEqual(obj["decision"] as? String, "approve")
        XCTAssertEqual(obj["digest"] as? String, "abc123")
        XCTAssertNil(obj["keyId"])
        XCTAssertNil(obj["signature"])
    }

    /// The list from a server that still sends `keys` (always empty) decodes, and so does one without it.
    func testTheListDecodesWithOrWithoutKeys() throws {
        for keys in [#","keys":[]"#, #","keys":[{"id":"ak-1","name":"Mac","kind":"mac-app","status":"active"}]"#, ""] {
            let r = try JSONDecoder().decode(ApprovalListResponse.self, from: Data(#"{"approvals":[]\#(keys)}"#.utf8))
            XCTAssertEqual(r.approvals.count, 0)
        }
    }
}
