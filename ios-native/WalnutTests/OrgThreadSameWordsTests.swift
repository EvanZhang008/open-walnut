import XCTest
@testable import Walnut

/// A first post that is the card's summary is one box, read once (2026-12-06, samewords): the
/// server's and the web's own verdicts on `tests/fixtures/thread-same-words/cases.json`
/// (`tests/web/thread-same-words.test.ts` there), field for field: which exchange the summary is,
/// whether it is unread, the card's entries, and its boxes (the decision box, the open ones by kind).
final class OrgThreadSameWordsTests: XCTestCase {
    private struct Entry: Decodable, Equatable { let kind: String; let key: String; var described: Bool? = nil }
    private struct Boxes: Decodable, Equatable { let decision: Bool; let open: [String] }
    private struct Expected: Decodable { let host: String?; let summaryUnread: Bool; let entries: [Entry]; let boxes: Boxes }

    private func cases() throws -> (now: Date, list: [(name: String, thread: OrgThread, expected: Expected)]) {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/thread-same-words/cases.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let now = try XCTUnwrap(WalnutTask.parseISO(try XCTUnwrap(root["now"] as? String)))
        let list = try XCTUnwrap(root["cases"] as? [[String: Any]]).map { c -> (String, OrgThread, Expected) in
            var t = c["thread"] as! [String: Any]
            // The invented first posts name no source and their choices no id (the server's always
            // carry both, `AskOption` in src/core/user-status.ts); the phone's copy needs them.
            if var o = t["opener"] as? [String: Any], o["from"] == nil { o["from"] = "node"; t["opener"] = o }
            if let opts = t["options"] as? [[String: Any]] {
                t["options"] = opts.enumerated().map { i, o in o["id"] == nil ? o.merging(["id": "opt-\(i)"]) { a, _ in a } : o }
            }
            let thread = try JSONDecoder().decode(OrgThread.self, from: JSONSerialization.data(withJSONObject: t))
            let expected = try JSONDecoder().decode(Expected.self, from: JSONSerialization.data(withJSONObject: c["expected"]!))
            return (c["name"] as! String, thread, expected)
        }
        return (now, list)
    }

    func testTheSharedCases() throws {
        let (now, list) = try cases()
        XCTAssertGreaterThanOrEqual(list.count, 6)
        for (name, t, e) in list {
            let xs = OrgThreadEntries.exchanges(t)
            let host = OrgThreadEntries.summaryHost(t, xs, sharedToo: true)
            XCTAssertEqual(host.map { $0.opener != nil ? "opener" : ($0.messages.first?.id ?? "") }, e.host, "\(name): host")
            XCTAssertEqual(OrgThreadEntries.descriptionUnread(t), e.summaryUnread, "\(name): summaryUnread")
            let entries = OrgThreadEntries.body(t, shared: [], now: now).entries
                .map { Entry(kind: $0.kind.rawValue, key: $0.key, described: $0.described ? true : nil) }
            XCTAssertEqual(entries, e.entries, "\(name): entries")
            let b = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: now)
            XCTAssertEqual(Boxes(decision: b.decision != nil, open: b.open.map(\.kind.rawValue)), e.boxes, "\(name): boxes")
        }
    }
}
