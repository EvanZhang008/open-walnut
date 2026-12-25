import XCTest
@testable import Walnut

/// The threads merged into a card, each on a line of its own (web tests/web/thread-merged-in.test.ts).
final class OrgThreadMergedInTests: XCTestCase {
    private func thread(_ more: String = "", messages: String = "") throws -> OrgThread {
        let json = #"{"id":"th-1","title":"Shed","state":"answered","createdAt":"2026-12-25T08:00:00.000Z","updatedAt":"2026-12-25T10:00:00.000Z","messages":[\#(messages)]\#(more)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    private let was = #","wasBy":{"th-b2":{"by":"task:t1","at":"2026-12-25T09:05:00.000Z","title":"Gate hinge"},"th-a1":{"by":"task:t1","at":"2026-12-25T09:02:00.000Z","title":" Order the seeds "},"th-c3":{"by":"agent","at":"2026-12-25T09:01:00.000Z"}}"#

    func testEachTitledMergeHasALineOldestFirst() throws {
        XCTAssertEqual(OrgThreadMergedIn.lines(try thread(was)).map(\.title), ["Order the seeds", "Gate hinge"])
        XCTAssertEqual(OrgThreadMergedIn.lines(try thread()), [], "an older server, or nothing merged")
    }

    /// The server's words for what a merge left open (src/core/org/merged-from-line.ts), now and before 2026-12-25.
    func testAMergeWhoseWordsNameItHasNone() throws {
        for line in [#"Merged in: [Gate \\[old\\] hinge](thread:th-b2)"#, #"From \"Gate hinge\" (th-b2)"#] {
            let words = #"The hinge is not here yet.\n\n\#(line)"#
            let reply = #"{"id":"rp-1","name":"A1","at":"2026-12-25T09:06:00.000Z","text":"\#(words)","kind":"answer"}"#
            let onReply = try thread(was, messages: #"{"id":"tm-1","at":"2026-12-25T09:00:00.000Z","text":"q","req":1,"replies":[\#(reply)]}"#)
            XCTAssertEqual(OrgThreadMergedIn.lines(onReply).map(\.id), ["th-a1"], line)
            XCTAssertEqual(OrgThreadMergedIn.lines(try thread(was + #","reply":"\#(words)""#)).map(\.id), ["th-a1"], line)
        }
        XCTAssertFalse(OrgThreadMergedIn.names("see thread:th-b2 for it", "th-b2"), "a mention is no merge line")
    }

    func testALineStandsWhereTheMergeWasMade() {
        let box = { (key: String, at: String) in OrgBoxRow.one(OrgThreadBoxes.Box(key: key, kind: .answer, messages: [], text: "x", at: at), read: false) }
        let m = { (id: String, at: String) in OrgThreadMergedIn(id: id, title: id, at: at, by: "agent") }
        let rows = OrgThreadMergedIn.placed([m("early", "1"), m("mid", "3"), m("late", "9")], in: [box("a", "2"), box("untimed", ""), box("b", "4")])
        XCTAssertEqual(rows.map(\.id), ["merged\nearly", "a", "untimed", "merged\nmid", "b", "merged\nlate"])
        // The decision stands first whenever it was asked: no line goes over it.
        let decision = OrgBoxRow.one(OrgThreadBoxes.Box(key: "decision", kind: .decision, messages: [], text: "q", at: "8"), read: false)
        XCTAssertEqual(OrgThreadMergedIn.placed([m("early", "1")], in: [decision, box("a", "2")]).map(\.id), ["decision", "merged\nearly", "a"])
        XCTAssertEqual(OrgThreadMergedIn.placed([m("only", "1")], in: []).map(\.id), ["merged\nonly"])
    }

    /// Said once: the line under the title leaves a merge to its own line, before his Undo and after it.
    func testTheLineUnderTheTitleLeavesItToItsOwnLine() throws {
        let t = try thread(was + #","undoable":[{"kind":"merge","at":"2026-12-25T09:05:00.000Z","by":"task:t1","title":"Gate hinge","thread":"th-b2"},{"kind":"take","at":"2026-12-25T08:30:00.000Z","by":"agent","title":"Slugs","thread":"th-z9"}]"#)
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: false, undone: nil).change?.kind, "merge")
        let l = OrgThreadUndoable.lines(t, parent: false, undone: nil, merges: OrgThreadMergedIn.lines(t))
        XCTAssertEqual(l.change?.kind, "take")
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: false, undone: t.undoable?.first, merges: OrgThreadMergedIn.lines(t)), l)
        // Merged in again at another time, it is another merge: its own line waits for the next draw, so the title's says it.
        let again = [OrgThreadMergedIn(id: "th-b2", title: "Gate hinge", at: "2026-12-25T08:00:00.000Z", by: "agent")]
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: false, undone: nil, merges: again).change?.kind, "merge")
    }

    /// A merge made while he looks at the card moves nothing on it: it has its line the next time.
    func testAMergeMadeWhileHeLooksWaitsForTheNextDraw() {
        let first = [OrgThreadMergedIn(id: "th-a1", title: "A", at: "1", by: "agent")], next = first + [OrgThreadMergedIn(id: "th-b2", title: "B", at: "2", by: "agent")]
        let page = OrgDrawnOpen()
        XCTAssertEqual(page.mergesDrawn("th-1", first), first)
        XCTAssertEqual(page.mergesDrawn("th-1", next), first)
        page.startOver(keeping: ["th-1"])
        XCTAssertEqual(page.mergesDrawn("th-1", next), first, "he acts on it now")
        page.startOver()
        XCTAssertEqual(page.mergesDrawn("th-1", next), next)
        page.clear(["th-1"])
        XCTAssertEqual(page.mergesDrawn("th-1", first), first)
    }

    func testWhatCameWithItIsHisWordsThatWereThere() throws {
        let m = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-1","at":"1","text":"q","mergedFrom":"th-a1"}"#.utf8))
        let box = OrgThreadBoxes.Box(key: "tm-1", kind: .answer, messages: [m], text: "x", at: "2")
        XCTAssertTrue(OrgThreadMergedIn.came(box, from: "th-a1"))
        XCTAssertFalse(OrgThreadMergedIn.came(box, from: "th-b2"))
    }
}
