import XCTest
@testable import Walnut

/// Threads with parents on the phone (experiment threads_layers), the port of the server's
/// thread-layers-view.ts reads, on the handoff's fixture: a parent with 20 branches (one waiting on
/// him, three with a result, one moved to another lead's list, the rest in progress). Since
/// 2026-12-03 every thread is its own card and a branch names its parent in one line.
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

    func testEveryBranchNamesItsParentAndTheParentNamesNone() throws {
        let (all, _) = try fixture()
        let parents = OrgThreadLayers.threadParents(all)
        // Each thread its own card: a branch's card names its parent (its one "Parent:" line), the
        // parent's own card and a loose thread name none (2026-12-03: no nested drawing).
        for id in ["th-b01", "th-b02", "th-b05", "th-b20"] {
            XCTAssertEqual(parents[id], .init(id: "th-p0", title: "Kitchen remodel", named: false), id)
        }
        XCTAssertNil(parents["th-p0"], "the parent's own card names no parent")
        XCTAssertNil(parents["th-x1"], "a loose thread names no parent")
    }

    func testANamedParentReadsItsNewestNameAndNoThreadOfATaskBelowHangsHere() throws {
        let a = try thread("th-a", state: "answered", extra: #","branchOf":{"id":"tp-abc123","name":"Old name","by":"node","at":"2026-12-02T08:00:00.000Z"}"#)
        let b = try thread("th-b", extra: #","branchOf":{"id":"tp-abc123","name":"Trip to Kyoto","by":"node","at":"2026-12-02T09:00:00.000Z"}"#)
        let below = try thread("th-c", extra: #","branchOf":{"id":"tp-abc123","by":"node","at":"2026-12-02T09:00:00.000Z"},"owner":{"id":"t1"}"#)
        let parents = OrgThreadLayers.threadParents([a, b, below])
        XCTAssertEqual(parents["th-a"], .init(id: "tp-abc123", title: "Trip to Kyoto", named: true), "the newest name, read from the whole node")
        XCTAssertEqual(parents["th-b"]?.title, "Trip to Kyoto")
        XCTAssertNil(parents["th-c"], "a task below's thread names no parent here")
    }

    func testAParentClosedOrFilteredOutStillNamesIt() throws {
        // The parent's name is read from the whole node: a branch shown alone (its parent acknowledged,
        // closed or filtered out of the list drawn) still says what it is part of.
        let p = try thread("th-p0", title: "Kitchen remodel", extra: #","closed":{"how":"acked","at":"2026-12-02T09:00:00.000Z","by":"human"}"#)
        let b = try thread("th-b1", state: "answered", extra: branch(of: "th-p0"))
        XCTAssertEqual(OrgThreadLayers.threadParents([p, b])["th-b1"]?.title, "Kitchen remodel")
        // A parent not on the node at all: the name the branch carries.
        let away = try thread("th-b2", extra: branch(of: "th-zz9999", name: "Old kitchen"))
        XCTAssertEqual(OrgThreadLayers.threadParents([away])["th-b2"]?.title, "Old kitchen")
    }

    /// The web's `parentLines`: a parent that is no card here (a thread of a task below, a merged
    /// record) or a named one is plain text; Walnut's own placing offers Take out, and with its
    /// switch off what it placed hangs under nothing (an older version's write kept only `by`).
    func testAParentLineLinksOnlyToACardHereAndWalnutsOwnPlacingOffersTakeOut() throws {
        let walnut = #","branchOf":{"id":"th-p0","by":"agent","at":"2026-12-02T09:00:00.000Z","via":"walnut"}"#
        let legacy = #","branchOf":{"id":"th-p0","by":"agent","at":"2026-12-02T09:00:00.000Z"}"#
        let all = [
            try thread("th-p0", title: "Kitchen remodel"),
            try thread("th-o0", title: "Below", extra: #","owner":{"task_id":"t1"}"#),
            try thread("th-m0", title: "Merged", extra: #","closed":{"how":"merged","at":"2026-12-02T09:30:00.000Z","by":"node"},"mergedInto":{"id":"th-p0","at":"2026-12-02T09:30:00.000Z"}"#),
            try thread("th-a", extra: branch(of: "th-p0")),
            try thread("th-b", extra: branch(of: "th-o0")),
            try thread("th-c", extra: branch(of: "th-m0")),
            try thread("th-d", extra: branch(of: "tp-1234567", name: "Garden")),
            try thread("th-e", extra: walnut),
            try thread("th-f", extra: legacy),
        ]
        let on = OrgThreadLayers.parentLines(all, walnutOn: true)
        XCTAssertEqual(on["th-a"], .init(id: "th-p0", title: "Kitchen remodel", named: false, held: true, siblings: ["th-e", "th-f"], walnut: false))
        XCTAssertEqual(on["th-b"]?.held, false)
        XCTAssertEqual(on["th-c"]?.held, false)
        XCTAssertEqual(on["th-d"], .init(id: "tp-1234567", title: "Garden", named: true, held: false, siblings: [], walnut: false))
        XCTAssertEqual(on["th-e"]?.walnut, true)
        XCTAssertEqual(on["th-f"]?.walnut, true)
        let off = OrgThreadLayers.parentLines(all, walnutOn: false)
        XCTAssertNil(off["th-e"])
        XCTAssertNil(off["th-f"])
        XCTAssertEqual(off["th-a"]?.held, true)
    }

    /// The web's `parentTarget`: a held parent takes every tap to its card; a parent not held here
    /// (named, or not in this list) takes the taps to the other cards under it, in order, round
    /// again; with none the title goes nowhere (a disabled button).
    func testAParentLinesTapsGoToItsCardOrRoundTheOtherCardsUnderIt() throws {
        let all = [
            try thread("th-n1", extra: branch(of: "tp-7654321", name: "Garden")),
            try thread("th-n2", extra: branch(of: "tp-7654321", name: "Garden")),
            try thread("th-n3", extra: branch(of: "tp-7654321", name: "Garden")),
            try thread("th-lone", extra: branch(of: "tp-1111111", name: "Shed")),
            try thread("th-p0", title: "Kitchen remodel"),
            try thread("th-k1", extra: branch(of: "th-p0")),
            try thread("th-gone", extra: branch(of: "th-zz9999", name: "Old kitchen")),
            try thread("th-gone2", extra: branch(of: "th-zz9999", name: "Old kitchen")),
        ]
        let lines = OrgThreadLayers.parentLines(all, walnutOn: true)
        let n1 = try XCTUnwrap(lines["th-n1"])
        XCTAssertEqual(n1.siblings, ["th-n2", "th-n3"])
        XCTAssertEqual((0..<5).map { OrgThreadLayers.target(n1, click: $0) }, ["th-n2", "th-n3", "th-n2", "th-n3", "th-n2"])
        XCTAssertEqual(OrgThreadLayers.target(try XCTUnwrap(lines["th-n3"]), click: 0), "th-n1")
        let lone = try XCTUnwrap(lines["th-lone"])
        XCTAssertNil(OrgThreadLayers.target(lone, click: 0), "a parent of one has somewhere to go")
        XCTAssertEqual(OrgThreadLayers.target(try XCTUnwrap(lines["th-k1"]), click: 3), "th-p0", "a held parent's taps leave its card")
        XCTAssertEqual(OrgThreadLayers.target(try XCTUnwrap(lines["th-gone"]), click: 0), "th-gone2", "a parent moved away is not held")
        // Only cards count as siblings: a thread of a task below and a merged record do not.
        let mixed = [
            try thread("th-s1", extra: branch(of: "tp-2222222", name: "Porch")),
            try thread("th-s2", extra: branch(of: "tp-2222222", name: "Porch") + #","owner":{"task_id":"t1"}"#),
            try thread("th-s3", extra: branch(of: "tp-2222222", name: "Porch") + #","closed":{"how":"merged","at":"2026-12-02T09:30:00.000Z","by":"node"},"mergedInto":{"id":"th-s1","at":"2026-12-02T09:30:00.000Z"}"#),
        ]
        XCTAssertEqual(OrgThreadLayers.parentLines(mixed, walnutOn: true)["th-s1"]?.siblings, [], "a thread that is no card here counts as a sibling")
        XCTAssertEqual(OrgThreadLayers.parentLabel, "Parent")
        XCTAssertEqual(OrgThreadLayers.noOtherUnderParent, "No other thread under this parent here")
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
