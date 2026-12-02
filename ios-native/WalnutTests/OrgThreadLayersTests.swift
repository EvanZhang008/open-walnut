import XCTest
@testable import Walnut

/// Threads in layers on the phone (experiment threads_layers), the port of the server's
/// thread-layers-view.ts, on the handoff's fixture: a parent with 20 branches (one waiting on him,
/// three with a result, one moved to another lead's list, the rest in progress).
final class OrgThreadLayersTests: XCTestCase {

    private func thread(_ id: String, state: String = "working", title: String? = nil, extra: String = "", updated: String = "2026-12-02T10:00:00.000Z") throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"\#(id)","title":"\#(title ?? "T \(id)")","state":"\#(state)","messages":[],"createdAt":"2026-12-01T09:00:00.000Z","updatedAt":"\#(updated)"\#(extra)}"#.utf8))
    }

    private func branch(of parent: String, name: String? = nil) -> String {
        let n = name.map { #","name":"\#($0)""# } ?? ""
        return #","branchOf":{"id":"\#(parent)"\#(n),"by":"node","at":"2026-12-02T09:00:00.000Z","via":"said"}"#
    }

    /// The fixture: parent th-p0 (working) and its branches, as the phone's groups list them.
    private func fixture() throws -> (all: [OrgThread], lists: [OrgThreadModel.Group: [OrgThread]]) {
        let parent = try thread("th-p0", title: "Kitchen remodel")
        let needs = try thread("th-b01", state: "needs", extra: branch(of: "th-p0"))
        let results = try (2...4).map { try thread(String(format: "th-b%02d", $0), state: "answered", extra: branch(of: "th-p0"), updated: "2026-12-02T10:0\($0):00.000Z") }
        let moved = try thread("th-b05", extra: branch(of: "th-p0") + #","closed":{"how":"dropped","at":"2026-12-02T09:30:00.000Z","by":"node"},"movedTo":{"title":"Garden VP"}"#)
        let progress = try (6...20).map { try thread(String(format: "th-b%02d", $0), extra: branch(of: "th-p0")) }
        let loose = try thread("th-x1", state: "answered", title: "Seedling light")
        let all = [parent, needs] + results + [moved] + progress + [loose]
        let lists: [OrgThreadModel.Group: [OrgThread]] = [
            .needs: [needs], .read: results + [loose], .working: [parent] + progress, .waiting: [], .known: [], .done: [moved], .archived: [],
        ]
        return (all, lists)
    }

    func testOneParentCardHoldsItsBranchesWhereItsMostUrgentLiveRowStood() throws {
        let (all, lists) = try fixture()
        let e = OrgThreadLayers.entries(lists, all: all)
        // To review holds the first live row: the parent card sits there, once, before the loose thread.
        guard case .parent(let card)? = e[.read]?.first else { return XCTFail("To review does not lead with the parent card") }
        XCTAssertEqual(card.parent, .init(id: "th-p0", title: "Kitchen remodel", named: false))
        XCTAssertEqual(card.counts, .init(needs: 1, results: 3, progress: 15, moved: 1, rows: 20))
        XCTAssertEqual(card.rows.first?.kind, .needs, "the row waiting on him comes first")
        XCTAssertEqual(card.rows.prefix(4).map(\.thread.id), ["th-b01", "th-b04", "th-b03", "th-b02"], "then the results, newest first")
        XCTAssertEqual(card.rows.last?.kind, .moved)
        XCTAssertEqual(card.ackable.map(\.id).sorted(), ["th-b02", "th-b03", "th-b04"], "Acknowledge all takes the results only")
        XCTAssertEqual(e[.read]?.count, 2, "the parent card and the loose thread")
        // Working: no branch card (its rows are in the card), the parent's own thread is in the card.
        XCTAssertTrue(e[.working]?.isEmpty == true, "Working still drew its rows: \(e[.working]?.map(\.id) ?? [])")
        XCTAssertEqual(card.ownThread?.thread.id, "th-p0")
        XCTAssertEqual(card.ownThread?.inCard, true)
        // Needs you: the branch alone there, marked, its Show jumping to the card.
        guard case .card(let t, let under)? = e[.needs]?.first else { return XCTFail("no Needs you card") }
        XCTAssertEqual(t.id, "th-b01")
        XCTAssertEqual(under, .init(id: "th-p0", title: "Kitchen remodel", card: true))
        // The moved one: a row in the card, and its closed pointer stays in Closed, marked (rule 9).
        guard case .card(let m, let mu)? = e[.done]?.first else { return XCTFail("the moved pointer left Closed") }
        XCTAssertEqual(m.id, "th-b05")
        XCTAssertEqual(mu?.card, true)
    }

    func testCountsStayPerThread() throws {
        let (all, lists) = try fixture()
        let e = OrgThreadLayers.entries(lists, all: all)
        // The groups' numbers are their threads (OrgThreadsView heads count the lists, not the entries).
        XCTAssertEqual(lists[.read]?.count, 4)
        XCTAssertLessThan(e[.read]?.count ?? 0, lists[.read]?.count ?? 0)
        XCTAssertEqual(OrgThreadLayers.branchLine(.init(needs: 1, results: 3, progress: 15, moved: 1, rows: 20)),
                       "20 branches: 1 waiting on you, 3 with results, 15 in progress, 1 in other lists")
        XCTAssertEqual(OrgThreadLayers.headMark(.init(needs: 1, results: 2, progress: 0, moved: 0, rows: 3)), "1 waiting on you, 2 new results")
    }

    func testAParentWithOneLiveBranchLeftIsThatBranchsOwnCardMarked() throws {
        let p = try thread("th-p0", title: "Kitchen remodel", extra: #","closed":{"how":"acked","at":"2026-12-02T09:00:00.000Z","by":"human"}"#)
        let b = try thread("th-b1", state: "answered", extra: branch(of: "th-p0"))
        let e = OrgThreadLayers.entries([.read: [b], .done: [p]], all: [p, b])
        guard case .card(let t, let under)? = e[.read]?.first else { return XCTFail("no card") }
        XCTAssertEqual(t.id, "th-b1")
        XCTAssertEqual(under?.title, "Kitchen remodel")
        XCTAssertEqual(under?.card, false)
    }

    func testANamedParentReadsItsNewestNameAndNoThreadOfATaskBelowHangsHere() throws {
        let a = try thread("th-a", state: "answered", extra: #","branchOf":{"id":"tp-abc123","name":"Old name","by":"node","at":"2026-12-02T08:00:00.000Z"}"#)
        let b = try thread("th-b", extra: #","branchOf":{"id":"tp-abc123","name":"Trip to Kyoto","by":"node","at":"2026-12-02T09:00:00.000Z"}"#)
        let below = try thread("th-c", extra: #","branchOf":{"id":"tp-abc123","by":"node","at":"2026-12-02T09:00:00.000Z"},"owner":{"id":"t1"}"#)
        let e = OrgThreadLayers.entries([.read: [a], .working: [b, below]], all: [a, b, below])
        guard case .parent(let card)? = e[.read]?.first else { return XCTFail("no parent card") }
        XCTAssertEqual(card.parent, .init(id: "tp-abc123", title: "Trip to Kyoto", named: true))
        XCTAssertEqual(card.counts.rows, 2)
        XCTAssertEqual(e[.working]?.map(\.id), ["th-c"], "a task below's thread stays its own card")
    }

    func testAChainHangsUnderItsRootAndACycleReadEndsOnAMember() throws {
        let root = try thread("th-r")
        let mid = try thread("th-m", extra: branch(of: "th-r"))
        let leaf = try thread("th-l", extra: branch(of: "th-m"))
        XCTAssertEqual(OrgThreadLayers.threadParents([root, mid, leaf])["th-l"]?.id, "th-r")
        let x = try thread("th-x", extra: branch(of: "th-y"))
        let y = try thread("th-y", extra: branch(of: "th-x"))
        // Same as the web's rootOf: the read stops before the repeat, so x hangs under y (the store's
        // oneLevel clears a cycle on disk; this only proves the read ends and names a member).
        XCTAssertEqual(OrgThreadLayers.threadParents([x, y])["th-x"]?.id, "th-y")
        let z = try thread("th-z", extra: branch(of: "th-x"))
        let x3 = try thread("th-x", extra: branch(of: "th-y"))
        let y3 = try thread("th-y", extra: branch(of: "th-z"))
        XCTAssertEqual(OrgThreadLayers.threadParents([x3, y3, z])["th-x"]?.id, "th-z")
        let s = try thread("th-s", extra: branch(of: "th-s"))
        XCTAssertNil(OrgThreadLayers.rootOf(s, byId: ["th-s": s]), "a thread under itself hangs under nothing")
    }

    func testMoveTargetsNeverOfferItselfOrItsBranchesAndUndoBringsTheOldParentBack() throws {
        let (all, _) = try fixture()
        let targets = OrgThreadLayers.moveTargets(all, threadId: "th-x1").map(\.id)
        XCTAssertTrue(targets.contains("th-p0"))
        XCTAssertFalse(targets.contains("th-x1"))
        XCTAssertFalse(targets.contains("th-b06"), "a branch is never a target")
        XCTAssertFalse(OrgThreadLayers.moveTargets(all, threadId: "th-p0").map(\.id).contains("th-p0"))
        // Undo: no parent before → take out; a named parent nothing else carries → its name too.
        XCTAssertEqual(OrgThreadLayers.undo(previous: nil, all: all, threadId: "th-x1"), .branchOf(""))
        let named = OrgThread.BranchOf(id: "tp-abc123", name: "Trip", by: "node", at: "2026-12-02T09:00:00.000Z")
        XCTAssertEqual(OrgThreadLayers.undo(previous: named, all: all, threadId: "th-x1"), .branchOf("tp-abc123", name: "Trip"))
        XCTAssertEqual(OrgThreadLayers.undo(previous: all[2].branchOf, all: all, threadId: "th-b02"), .branchOf("th-p0"))
    }

    func testAMoveShowsAtOnce() throws {
        let t = try thread("th-x1")
        let moved = OrgThreadModel.optimistic(t, .edit(.branchOf("th-p0")), now: Date())
        XCTAssertEqual(moved.branchOf?.id, "th-p0")
        XCTAssertNil(OrgThreadModel.optimistic(moved, .edit(.branchOf("")), now: Date()).branchOf)
        let body = OrgThreadEdit.branchOf("tp-abc123", name: "Trip").body
        XCTAssertEqual(Set(body.keys), ["branch_of", "branch_name"])
    }
}
