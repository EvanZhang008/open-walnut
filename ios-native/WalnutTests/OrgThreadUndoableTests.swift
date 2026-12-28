import XCTest
@testable import Walnut

/// What an agent or Walnut did to a thread, as the card says it, with one Undo (2026-12-24, the user:
/// merging and moving is done by the AI only, he only undoes). The server lists it (`undoable`).
final class OrgThreadUndoableTests: XCTestCase {
    private func thread(_ extra: String = "") throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"th-a1","title":"Beans","state":"answered","messages":[],"createdAt":"2026-12-01T09:00:00.000Z","updatedAt":"2026-12-02T09:00:00.000Z"\#(extra)}"#.utf8))
    }

    private func change(_ kind: String, by: String = "agent", title: String = "Slugs", more: String = "") -> String {
        #"{"kind":"\#(kind)","at":"2026-12-24T09:00:00.000Z","by":"\#(by)","title":"\#(title)"\#(more)}"#
    }

    private func change(_ kind: String, at: String) -> OrgThread.Undoable {
        OrgThread.Undoable(kind: kind, at: at, by: "agent", title: "Slugs")
    }

    func testTheCardSaysTheNewestChangeAndTheParentLineItsOwn() throws {
        let t = try thread(#","undoable":[\#(change("group", by: "task:t1")),\#(change("later-kind")),\#(change("take", more: #","thread":"th-b1","count":2"#)),\#(change("split"))]"#)
        let l = OrgThreadUndoable.lines(t, parent: true, undone: nil)
        XCTAssertTrue(l.parent)
        XCTAssertEqual(l.onParent?.kind, "group")
        XCTAssertEqual(l.change?.kind, "take", "the newest this version can say")
        let next = OrgThreadUndoable.lines(t, parent: true, undone: l.change)
        XCTAssertEqual(next.undone, l.change)
        XCTAssertEqual(next.change?.kind, "split", "taken back, the next one follows")
        XCTAssertNil(OrgThreadUndoable.merged(t, undone: nil), "an open thread is no merged record")
        XCTAssertEqual(OrgThreadUndoable.lines(try thread(), parent: false, undone: nil), .init(), "an older server offers nothing")
    }

    /// The page stays still: one line stands before and after his press, and again after the read.
    func testHisUndoOfAGroupingOrATakingOutKeepsOneLineInItsPlace() throws {
        let group = change("group", at: "2026-12-24T09:00:00.000Z")
        var t = try thread()
        t.undoable = [group]
        let pressed = OrgThreadUndoable.lines(t, parent: true, undone: group)
        XCTAssertEqual(pressed, .init(parent: false, undone: group), "the words stand in the Parent line's place")
        t.undoable = nil
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: false, undone: group), pressed, "the read changes nothing drawn")
        // Grouped again since: the Parent line says it, and the old words go.
        t.undoable = [change("group", at: "2026-12-24T10:00:00.000Z")]
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: true, undone: group), .init(parent: true, onParent: t.undoable?.first))

        let out = change("out", at: "2026-12-24T09:00:00.000Z")
        t.undoable = [out]
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: false, undone: out), .init(undone: out))
        t.undoable = [group]
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: true, undone: out), .init(parent: true, onParent: group), "said once: by the Parent line")
    }

    /// A split that left it under the thread it came out of is said once, on the Parent line.
    func testASplitUnderItsOldThreadIsSaidOnTheParentLineAlone() throws {
        let t = try thread(#","branchOf":{"id":"th-b1","by":"task:t1","at":"2026-12-24T09:00:00.000Z","via":"split"},"undoable":[\#(change("split")),\#(change("group"))]"#)
        let l = OrgThreadUndoable.lines(t, parent: true, undone: nil)
        XCTAssertEqual(l.onParent?.kind, "split")
        XCTAssertNil(l.change)
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: false, undone: nil).change?.kind, "split", "with no parent line drawn the card says it")
        XCTAssertFalse(OrgThreadUndoable.lines(t, parent: true, undone: l.onParent).parent)
    }

    /// A thread read by its id says nothing of what he can take back: the list's word stays.
    func testAReadByIdKeepsTheUndo() throws {
        var old = try thread()
        old.undoable = [change("merge", at: "2026-12-24T09:00:00.000Z")]
        XCTAssertEqual(OrgThreadsStore.replacing(old, try thread()).undoable, old.undoable)
    }

    /// A refusal is the server's own sentence; anything else is the plain line.
    func testARefusalSaysTheServersWords() {
        let words = "One of the two threads waits on your decision. Answer it first, then press Undo."
        XCTAssertEqual(OrgThreadsStore.changeRefusal(APIError.server(status: 409, code: "undo_gone", message: words, serverHash: nil, serverContent: nil)), words)
        XCTAssertNil(OrgThreadsStore.changeRefusal(APIError.server(status: 500, code: "internal", message: "x", serverHash: nil, serverContent: nil)))
    }

    func testAMergedRecordOffersItsUndoWhereItSaysWhereItWent() throws {
        let t = try thread(#","closed":{"how":"merged","at":"2026-12-24T09:00:00.000Z","by":"node"},"mergedInto":{"id":"th-b1","at":"2026-12-24T09:00:00.000Z"},"undoable":[\#(change("merge", title: "Beans", more: #","thread":"th-a1""#))]"#)
        XCTAssertNil(OrgThreadUndoable.lines(t, parent: false, undone: nil).change, "it would say it was merged into itself")
        XCTAssertEqual(OrgThreadUndoable.merged(t, undone: nil)?.thread, "th-a1")
    }

    /// The card a thread was merged into says nothing of it under its title and offers no Undo there; the next change still has its
    /// line, before the merge is taken back on the merged thread's own row and after.
    func testTheCardAThreadWasMergedIntoHasNoLineForIt() throws {
        let was = #","was":["th-b1"],"wasBy":{"th-b1":{"by":"task:t1","at":"2026-12-24T09:00:00.000Z","title":"Slugs"}}"#
        let merge = change("merge", more: #","thread":"th-b1""#)
        XCTAssertEqual(OrgThreadUndoable.lines(try thread(was + #","undoable":[\#(merge)]"#), parent: false, undone: nil), .init())
        let t = try thread(was + #","undoable":[\#(merge),\#(change("take", more: #","thread":"th-c1""#))]"#)
        XCTAssertEqual(OrgThreadUndoable.lines(t, parent: false, undone: nil).change?.kind, "take")
        XCTAssertNil(OrgThreadUndoable.merged(t, undone: nil))
        // The merged thread's own row: its Undo till he presses it, then its card says what it is now.
        let away = try thread(#","closed":{"how":"merged","at":"2026-12-24T09:00:00.000Z","by":"node"},"mergedInto":{"id":"th-z1","at":"2026-12-24T09:00:00.000Z"},"undoable":[\#(change("merge", title: "Beans", more: #","thread":"th-a1""#))]"#)
        let undo = try XCTUnwrap(OrgThreadUndoable.merged(away, undone: nil))
        XCTAssertNil(OrgThreadUndoable.merged(away, undone: undo))
        XCTAssertEqual(OrgThreadUndoable.lines(try thread(), parent: false, undone: undo), .init(undone: undo))
    }

    /// The web's words (ThreadUndoLine.tsx changeWords, closed-reason.ts whoDid).
    func testWhoAndWhat() throws {
        func who(_ by: String) -> String { OrgThreadUndoable.who(by, nodeTaskId: "t1") { ["t1": "Garden VP", "t2": "Seeds"][$0] } }
        XCTAssertEqual([who("agent"), who("human"), who("node"), who("task:t1"), who("task:t2"), who("task:t9")], ["Walnut", "you", "AI", "AI", "Seeds", "another task"])
        XCTAssertEqual(OrgThreadUndoable.who("task:t2", nodeTaskId: "t1") { _ in "Seeds for the long bed by the fence" }, "Seeds for the long bed\u{2026}")
        func said(_ json: String) throws -> [String] {
            let w = OrgThreadUndoable.words(try JSONDecoder().decode(OrgThread.Undoable.self, from: Data(json.utf8)))
            return [w.did, w.undone]
        }
        let slugs = "\u{201C}Slugs\u{201D}"
        XCTAssertEqual(try said(change("merge")), ["merged in \(slugs)", "\(slugs) is its own thread again"])
        XCTAssertEqual(try said(change("split")), ["split this out of \(slugs)", "Back in \(slugs)"])
        XCTAssertEqual(try said(change("take", more: #","count":1"#)), ["moved 1 message here from \(slugs)", "That message is back in \(slugs)"])
        XCTAssertEqual(try said(change("take", more: #","count":3"#)), ["moved 3 messages here from \(slugs)", "Those messages are back in \(slugs)"])
        XCTAssertEqual(try said(change("move")), ["moved this here from Slugs", "Back on Slugs"])
        XCTAssertEqual(try said(change("out")), ["took this out from under \(slugs)", "Back under \(slugs)"])
        XCTAssertEqual(try said(change("group", title: ""))[1], "No longer under a parent")
        XCTAssertEqual(try said(change("merge", title: ""))[0], "merged in another thread")
    }

    /// A thread that lives on another task names it in the Undo; an older cache kept only that there was one.
    func testTheOwnersIdIsReadAndAnOlderCacheStillOpens() throws {
        let t = try thread(#","owner":{"task_id":"t7","title":"Seeds"}"#)
        XCTAssertEqual(t.owner?.taskId, "t7")
        XCTAssertEqual(try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(t)).owner?.taskId, "t7")
        let old = try thread(#","owner":true"#)
        XCTAssertNotNil(old.owner)
        XCTAssertNil(old.owner?.taskId)
    }
}
