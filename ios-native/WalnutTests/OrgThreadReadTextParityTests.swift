import XCTest
@testable import Walnut

/// His reading time of a summary is judged on the same words on both shapes a thread comes in
/// (`tests/fixtures/thread-read-text/cases.json`, pinned on the server by
/// `tests/core/org/thread-read-text-parity.test.ts`): the stored one, its earlier note inside
/// `reply`, and the one a client is sent (the server's drawnSummary: `reply` the summary alone, the
/// note in `replyEarlier`, a merge's marks rebased onto it). 2026-12-07: the phone timed a short
/// summary alone, so a quick reply read a long unread earlier result as read.
final class OrgThreadReadTextParityTests: XCTestCase {
    private struct Drawn: Decodable, Equatable { let reply: String?; let replyEarlier: String?; let seenNote: String? }
    private struct Expected: Decodable { let summaryUnread: Bool; let readText: String; let drawn: Drawn }
    private struct Case: Decodable { let name: String; let thread: OrgThread; let expected: Expected }
    private struct File: Decodable { let now: String; let cases: [Case] }

    private func file(_ name: String) throws -> Data {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/\(name)/cases.json")
        return try Data(contentsOf: url)
    }

    /// The thread as the route sends it to a client (server thread-reply-view.ts drawnSummary).
    private func drawn(_ t: OrgThread) -> OrgThread {
        guard let reply = t.reply, !reply.isEmpty else { return t }
        let (head, note) = OrgThreadEntries.carriedNote(t)
        guard let note, !head.isEmpty else { return t }
        var out = t
        out.reply = head
        out.replyEarlier = OrgThreadEntries.earlierNote(t) ?? note
        out.replyKey = OrgThreadEntries.replyKeyOf(head)
        if !OrgThreadEntries.besideReply(t) { out.replyWhole = nil }
        let marked = t.seenNote.map { $0 == OrgThreadEntries.replyKeyOf(t.reply) } ?? false
        out.seenNote = marked ? OrgThreadEntries.replyKeyOf(head) : nil
        // When a merge brought the summary is a mark of the summary sent too (server rebased).
        out.replyJoined = t.replyJoined.flatMap { $0.key == OrgThreadEntries.replyKeyOf(t.reply) ? .init(key: OrgThreadEntries.replyKeyOf(head), at: $0.at) : nil }
        return out
    }

    func testTheSharedCasesTimeTheSameWordsOnBothShapes() throws {
        let f = try JSONDecoder().decode(File.self, from: try file("thread-read-text"))
        XCTAssertGreaterThanOrEqual(f.cases.count, 13)
        for c in f.cases {
            let d = drawn(c.thread)
            XCTAssertEqual(Drawn(reply: d.reply, replyEarlier: d.replyEarlier, seenNote: d.seenNote), c.expected.drawn, "\(c.name): the client's shape")
            XCTAssertEqual(OrgThreadEntries.summaryReadText(c.thread), c.expected.readText, "\(c.name): readText as stored")
            XCTAssertEqual(OrgThreadEntries.summaryReadText(d), c.expected.readText, "\(c.name): readText as sent")
            XCTAssertEqual(OrgThreadEntries.descriptionUnread(c.thread), c.expected.summaryUnread, "\(c.name): summaryUnread as stored")
            XCTAssertEqual(OrgThreadEntries.descriptionUnread(d), c.expected.summaryUnread, "\(c.name): summaryUnread as sent")
        }
    }

    /// The case files the phone already reads give the same verdict on both shapes too.
    func testTheOtherCaseFilesReadTheSameOnBothShapes() throws {
        for name in ["thread-one-thing", "thread-same-words"] {
            let root = try XCTUnwrap(JSONSerialization.jsonObject(with: try file(name)) as? [String: Any])
            let cases = try XCTUnwrap(root["cases"] as? [[String: Any]])
            XCTAssertFalse(cases.isEmpty, name)
            for c in cases {
                var t = try XCTUnwrap(c["thread"] as? [String: Any])
                // The same-words file writes its first posts without a source and its choices without
                // an id; filled as its own test fills them (OrgThreadSameWordsTests).
                if var o = t["opener"] as? [String: Any], o["from"] == nil { o["from"] = "node"; t["opener"] = o }
                if let opts = t["options"] as? [[String: Any]] {
                    t["options"] = opts.enumerated().map { i, o in o["id"] == nil ? o.merging(["id": "opt-\(i)"]) { a, _ in a } : o }
                }
                let thread = try JSONDecoder().decode(OrgThread.self, from: JSONSerialization.data(withJSONObject: t))
                let label = "\(name), \(c["name"] as? String ?? "?")"
                let d = drawn(thread)
                XCTAssertEqual(OrgThreadEntries.summaryReadText(d), OrgThreadEntries.summaryReadText(thread), "\(label): readText")
                XCTAssertEqual(OrgThreadEntries.descriptionUnread(d), OrgThreadEntries.descriptionUnread(thread), "\(label): summaryUnread")
            }
        }
    }
}
