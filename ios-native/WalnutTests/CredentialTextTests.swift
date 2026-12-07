import XCTest
@testable import Walnut

/// The phone's credential rule (Walnut/Core/CredentialText.swift) answers every case of the shared
/// file the server's rule answers (tests/fixtures/credential-text-cases.json), and no title, quote,
/// preview or receipt the phone cuts from a message carries a code or a password. Values invented.
final class CredentialTextTests: XCTestCase {
    private struct Cases: Decodable {
        struct Bare: Decodable { let line: String; let bare: Bool }
        struct Pair: Decodable { let text: String; let want: String }
        let mask: String
        let standIn: String
        let bareCredentialLine: [Bare]
        let maskCredentials: [Pair]
        let withoutCredentials: [Pair]
        let writtenTitle: [Pair]
    }

    private func cases() throws -> Cases {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("tests/fixtures/credential-text-cases.json"))
        return try JSONDecoder().decode(Cases.self, from: data)
    }

    func testTheSharedCasesAnswerAsOnTheServer() throws {
        let c = try cases()
        XCTAssertEqual(c.mask, CredentialText.mask)
        XCTAssertEqual(c.standIn, CredentialText.standIn)
        XCTAssertGreaterThan(c.bareCredentialLine.count + c.maskCredentials.count, 40, "the shared file was read whole")
        for k in c.bareCredentialLine {
            XCTAssertEqual(CredentialText.isBareCredentialLine(k.line), k.bare, "bare line: \(k.line)")
        }
        for k in c.maskCredentials { XCTAssertEqual(CredentialText.maskCredentials(k.text), k.want, "mask: \(k.text)") }
        for k in c.withoutCredentials { XCTAssertEqual(CredentialText.withoutCredentials(k.text), k.want, "without: \(k.text)") }
        for k in c.writtenTitle {
            XCTAssertEqual(CredentialText.writtenTitleWithoutCredentials(k.text), k.want, "written title: \(k.text)")
        }
    }

    /// Where JavaScript and ICU differ (white space, `$` before a last line break, caseless letter
    /// ranges), the port answers as the server; each answer was taken from src/core/credential-text.ts.
    func testThePortReadsTextTheWayJavaScriptDoes() {
        let cases: [(String, String)] = [
            ("\u{FEFF}482913\nPlease use this to sign in", "Please use this to sign in"), // fake, invented
            ("Your code: 482913\u{FEFF}", "Your code: \u{2022}\u{2022}\u{2022}\u{FEFF}"), // fake, invented
            ("Ab1@x.\u{212A}\u{212A}", CredentialText.standIn), // fake, invented
            ("482913\r\nlogin to the dashboard", "login to the dashboard"), // fake, invented
            ("pw: 123\u{85}", "pw: \u{2022}\u{2022}\u{2022}"), // fake, invented
            ("482913\u{85}", "482913\u{85}"), // fake, invented
        ]
        for (text, want) in cases { XCTAssertEqual(CredentialText.credentialFreeText(text), want, text.debugDescription) }
    }

    /// A value a few words from its name is masked; a possessive, a task id and a numbered noun stay
    /// (the rule of 2026-12-07, commits, task ids, words after "was", names, counts and links included; each answer taken from src/core/credential-text.ts).
    func testAValueNearItsNameGoesAndOrdinaryWordsStay() {
        let mask = CredentialText.mask
        let cases: [(String, String)] = [
            ("Use password hunter2 for the wifi", "Use password \(mask) for the wifi"), // fake, invented
            ("Pin code for the door is 4821", "Pin code for the door is \(mask)"), // fake, invented
            ("Walnut's password page is ready", "Walnut's password page is ready"),
            ("The CEO's bar for the password rule", "The CEO's bar for the password rule"),
            ("parent task fa125f9b holds the password rule", "parent task fa125f9b holds the password rule"), // fake, invented
            ("the password for this box is long", "the password for this box is long"),
            ("commit f48ad7314b fixed the password rule", "commit f48ad7314b fixed the password rule"), // fake, invented
            ("his OTP was never tried", "his OTP was never tried"),
            ("the password was rotated", "the password was rotated"),
            ("password alarm AcmeOrdersService-Prod-HighErrorRate-2A fired", "password alarm AcmeOrdersService-Prod-HighErrorRate-2A fired"), // fake, invented
            ("PASS: 4/4 password tests", "PASS: 4/4 password tests"),
            ("password: Walnut Passwords", "password: Walnut Passwords"),
            ("the password reset hit 8736 titles", "the password reset hit 8736 titles"), // fake, invented
            ("https://docs.example.com/d/Ab3dEf5gHi7jKl9mNo1pQr3sTu/edit", "https://docs.example.com/d/Ab3dEf5gHi7jKl9mNo1pQr3sTu/edit"), // fake, invented
            ("https://example.com/x?q=Ab3dEf5gHi7jKl9mNo1pQr3sTu", "https://example.com/x?q=\(mask)"), // fake, invented
            ("zq7xk2m9p4w8r1t6y3v5b0n2", CredentialText.standIn), // fake, invented
            ("the code for task mxcxnsv1-bcbf is in the password note", "the code for task mxcxnsv1-bcbf is in the password note"), // fake, invented
        ]
        for (text, want) in cases { XCTAssertEqual(CredentialText.credentialFreeText(text), want, text) }
    }

    func testAMessageOfNothingButACodeReadsAsTheStandIn() {
        XCTAssertEqual(CredentialText.credentialFreeText("739204"), CredentialText.standIn) // fake, invented
        XCTAssertEqual(CredentialText.credentialFreeText(""), "")
        XCTAssertEqual(CredentialText.credentialFreeText("Fix the build on v2.3.1"), "Fix the build on v2.3.1") // fake, invented
        XCTAssertTrue(CredentialText.onlyCredentials("482913")) // fake, invented
        XCTAssertFalse(CredentialText.onlyCredentials("ship it"))
    }

    /// The case that showed the bug: a message that opens with a one-time code, then says what it is for.
    private let opener = "482913\nhere is the sign-in code for the dashboard" // fake, invented
    // Fake test data: every code and password below is invented for this test, none is real.
    private let named = "the wifi password for the office is Xy8#kP2!q, see you there" // fake, invented
    private let cjk = "\u{9a8c}\u{8bc1}\u{7801}\u{662f}482913\u{ff0c}5\u{5206}\u{949f}\u{5185}\u{6709}\u{6548}" // fake, invented
    private let values = ["482913", "Xy8#kP2!q"] // fake, invented

    private func assertClean(_ shown: String, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        for v in values { XCTAssertFalse(shown.contains(v), "\(what) shows \(v): \(shown)", file: file, line: line) }
        XCTAssertFalse(shown.trimmingCharacters(in: .whitespaces).isEmpty, "\(what) is empty", file: file, line: line)
    }

    /// Every place the phone cuts a title, quote, preview or receipt from a message (the ratchet
    /// tests/core/credential-text-ios-ratchet.test.ts names them).
    @MainActor
    func testEveryPhoneWriterLeavesNoValueBehind() {
        for text in [opener, named, cjk, "482913", "Xy8#kP2!q"] { // fake, invented values
            let exchange = OrgThreadModel.Exchange(n: 1, messages: [OrgThreadMessage(id: "m1", at: "2026-12-06T00:00:00Z", text: text)], // fake, invented
                                                  answer: nil, opener: nil, known: false)
            assertClean(OrgThreadModel.quote(exchange), "thread quote")
            assertClean(SavedMessagesStrip.oneLine(text), "saved message row")
            assertClean(SavedMessagesStrip.snippet(text), "saved message undo line")
            assertClean(ReplyBox.clip(text), "sent receipt")
            assertClean(TalkSession.preview(text), "Live Activity words")
            assertClean(SessionQueuedMessage(id: "qm-1", message: text, status: "pending", enqueuedAt: nil).rowText, "queued row") // fake, invented
            assertClean(DemoServer.titleFrom(text), "demo session title")
        }
        XCTAssertEqual(SavedMessagesStrip.oneLine(opener), "here is the sign-in code for the dashboard")
        // Several messages under one answer, and a code inside a tag: each message is judged alone.
        let two = OrgThreadModel.Exchange(n: 1, messages: [
            OrgThreadMessage(id: "m1", at: "2026-12-06T00:00:00Z", text: "482913"), // fake, invented
            OrgThreadMessage(id: "m2", at: "2026-12-06T00:00:01Z", text: "<b>739204</b>\nthanks"), // fake, invented
        ], answer: nil, opener: nil, known: false)
        let quoted = OrgThreadModel.quote(two)
        XCTAssertFalse(quoted.contains("482913") || quoted.contains("739204"), quoted) // fake, invented
        XCTAssertTrue(quoted.contains("thanks"), quoted)
        // A pasted message far longer than any preview is judged by its opening only, quickly.
        let pasted = "code: 482913\n" + String(repeating: "lorem ipsum ", count: 20_000) // fake, invented
        XCTAssertTrue(CredentialText.credentialFreeHead(pasted).hasPrefix("code: \u{2022}\u{2022}\u{2022}\n")) // fake, invented
        XCTAssertLessThan((CredentialText.credentialFreeHead(pasted) as NSString).length, 4_001)
        XCTAssertEqual(TalkSession.preview("482913"), CredentialText.standIn) // fake, invented
    }

    @MainActor
    func testOrdinaryWordsStayAsWritten() {
        let plain = "Reset the password reset flow\nexit code 137 on the runner"
        XCTAssertEqual(SavedMessagesStrip.oneLine(plain), "Reset the password reset flow exit code 137 on the runner")
        XCTAssertEqual(ReplyBox.clip("Approve"), "Approve")
        XCTAssertEqual(TalkSession.preview("ship the 2026 plan"), "ship the 2026 plan") // fake, invented
    }

    /// The server's rule grows linearly (its "linear growth test"); so does the port.
    func testALongMessageIsJudgedQuickly() {
        let long = String(repeating: "Abc123def456ghi789jkl012mno345 word. ", count: 2_000) // fake, invented
        // The median of three passes: one stalled pass on a busy runner moves nothing.
        let passes = PerfGate.passes(3) { _ in PerfGate.ms { _ = CredentialText.credentialFreeText(long) } }
        XCTAssertLessThan(PerfGate.median(passes), 2_000)
    }
}
