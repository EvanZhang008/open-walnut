import XCTest
@testable import Walnut

/// Which part of the work below a node its Threads list shows (`OrgThreadPlaces`), as the web's thread-places.test.ts. Made-up names.
final class OrgThreadPlacesTests: XCTestCase {
    private typealias P = OrgThreadPlaces
    private let home = OrgThreadWhere.Named(id: "v1", title: "Home VP"), bakery = OrgThreadWhere.Named(id: "v2", title: "Bakery VP")

    private func thread(_ id: String, _ w: OrgThreadWhere? = nil, state: String = "needs") -> OrgThread {
        var t = OrgThread(id: id, title: id, state: state, messages: [], createdAt: "2026-12-30T10:00:00Z", updatedAt: "2026-12-30T10:00:00Z")
        t.where = w
        if w != nil { t.owner = OrgThreadOwner(taskId: "o-\(id)") }
        return t
    }
    private func kitchen(_ id: String, _ leader: String) -> OrgThread {
        thread(id, OrgThreadWhere(project: "Kitchen", vp: home, leader: .init(id: leader, title: leader)))
    }
    private var rows: [OrgThread] {
        [thread("a"), kitchen("b", "doors"), kitchen("c", "doors"), kitchen("d", "pipes"),
         thread("e", OrgThreadWhere(project: "Garden", vp: home, leader: .init(id: "herbs", title: "herbs"))),
         thread("f", OrgThreadWhere(vp: home)), thread("g", OrgThreadWhere(project: "Ovens", vp: bakery, leader: .init(id: "bread", title: "bread")))]
    }
    private func placed(_ threads: [OrgThread], _ viewer: P.Viewer = .main, _ m: P.Memory = .init()) -> [P.Placed] { P.placed(threads, viewer: viewer, name: "CEO", memory: m) }
    private func tree(_ threads: [OrgThread], _ viewer: P.Viewer = .main, hidden: [String] = [], _ m: P.Memory = .init()) -> [P.Place] {
        P.tree(placed(threads, viewer, m), hidden: hidden, needs: Set(threads.map(\.id)), memory: m)
    }
    private func shown(_ c: P.Choice) -> String { P.shown(placed(rows), choice: c, needs: Set(rows.map(\.id))).map(\.id).joined() }
    private let kitchenID = "vp:v1/p:kitchen", gardenID = "vp:v1/p:garden"

    func testTheCEOReadsVPsThenProjectsThenLeaders() {
        let top = tree(rows)
        XCTAssertEqual(top.map(\.label), ["Asked CEO directly", "Home VP", "Bakery VP"])
        XCTAssertEqual(top.map(\.count), [1, 5, 1])
        XCTAssertEqual(top[1].kids.map(\.label), ["Asked Home VP directly", "Kitchen", "Garden"])
        XCTAssertEqual(P.find(top, kitchenID)?.kids.map(\.count), [2, 1])
    }

    func testAVPStartsAtItsProjectsAndALeaderAtTheTasksBelowIt() {
        XCTAssertTrue(tree(rows, .lead).map(\.label).contains("Kitchen"))
        XCTAssertEqual(tree([kitchen("b", "doors"), kitchen("d", "pipes")], .task).map(\.label), ["doors", "pipes"])
    }

    func testOnePlaceAllAndWhatHeHid() {
        XCTAssertEqual(shown(.none), "abcdefg")
        XCTAssertEqual(shown(.init(only: kitchenID)), "bcd")
        XCTAssertEqual(shown(.init(hidden: [kitchenID])), "aefg")
        XCTAssertEqual(shown(.init(only: "vp:v1", hidden: [gardenID])), "bcdf")
        XCTAssertEqual(shown(.init(only: gardenID, hidden: [gardenID])), "e", "a hidden place he looks at shows")
    }

    func testATickHidesAndBringsBackAlone() {
        let hid = P.ticked(.init(only: "\(kitchenID)/t:doors"), tree(rows), kitchenID)
        XCTAssertEqual(hid, .init(hidden: [kitchenID]), "hiding the place he looks at goes back to all")
        XCTAssertEqual(P.tick(P.find(tree(rows), "vp:v1")!, hidden: hid.hidden), .some)
        XCTAssertEqual(shown(P.ticked(.init(hidden: ["vp:v1"]), tree(rows), "\(kitchenID)/t:pipes")), "adg")
        XCTAssertEqual(P.showHiddenHere(.init(only: "vp:v1", hidden: [gardenID, "vp:v2"])).hidden, ["vp:v2"])
    }

    func testAPushToAThreadHeLeftOutShowsItAndKeepsWhatHeHid() {
        let at = placed(rows)[4].at
        XCTAssertEqual(P.showing(.init(only: kitchenID), at), .none)
        let c = P.showing(.init(hidden: [gardenID]), at)
        XCTAssertEqual(shown(c), "e")
        XCTAssertEqual(c.hidden, [gardenID])
    }

    func testNoRowMovesAndNoKeyComesUpWhileHeIsThere() {
        let m = P.Memory()
        _ = tree(rows, .main, m)
        let more = (0..<9).map { thread("n\($0)", OrgThreadWhere(project: "Ovens", vp: bakery)) } + [thread("s", OrgThreadWhere(project: "Books", vp: .init(id: "v3", title: "Study VP")))]
        XCTAssertEqual(tree(more, .main, m).map(\.label), ["Asked CEO directly", "Home VP", "Bakery VP", "Study VP"])

        let one = P.Memory(), own = [thread("a")]
        XCTAssertFalse(P.offered(tree(own, .main, one), placed: placed(own, .main, one), choice: .none, memory: one))
        XCTAssertFalse(P.offered(tree(rows, .main, one), placed: placed(rows, .main, one), choice: .none, memory: one))
        XCTAssertTrue(P.offered(tree(rows), placed: placed(rows), choice: .init(only: kitchenID), memory: one))
    }

    // MARK: - One draw of the list

    private func now(_ threads: [OrgThread], _ c: P.Choice = .none, _ viewer: P.Viewer = .lead, asked: String? = nil, his: Set<String> = [],
                     greyed: Set<String> = [], m: P.Memory = .init()) -> P.Now {
        P.now(threads, sections: .init(open: threads.filter { $0.closed == nil }, closed: threads.filter { $0.closed != nil }), viewer: viewer, name: "Home VP",
              choice: c, asked: asked, his: his, greyed: greyed, memory: m)
    }
    private let kitchenOnly = OrgThreadPlaces.Choice(only: "p:kitchen")
    private func ids(_ n: P.Now) -> String { n.sections.open.map(\.id).joined() }

    func testTheKeyIsThereOnceTheThreadsAreHoweverTheListBegan() {
        let m = P.Memory()
        // A copy kept from before the server said where its threads sit.
        var old = rows
        for i in old.indices { old[i].where = nil }
        XCTAssertFalse(now(Array(old.dropFirst()), m: m).offered)
        XCTAssertTrue(now(rows, m: m).offered)
    }

    func testACardHeDecidesOnStaysUntilHeChoosesAgain() {
        let m = P.Memory(), decide = P.Choice(kind: .decide)
        XCTAssertEqual(ids(now(rows, decide, m: m)), "abcdefg")
        var after = rows
        after[1].state = "answered"
        XCTAssertEqual(ids(now(after, decide, m: m)), "abcdefg")
        XCTAssertEqual(ids(now(after, .init(kind: .read), m: m)), "b")
        XCTAssertEqual(ids(now(after, decide, m: m)), "acdefg")
        XCTAssertEqual([now(after, m: m).decide, now(after, m: m).read], [6, 1])
    }

    func testTheThreadHisWordsWentToAndTheOneAPushNamesShow() {
        let m = P.Memory()
        XCTAssertEqual(ids(now(rows, kitchenOnly, his: ["e"], m: m)), "bcde")
        XCTAssertEqual(ids(now(rows, kitchenOnly, m: m)), "bcde", "it stays though it is lit no more")
        let pushed = now(rows, kitchenOnly, asked: "e", m: m)
        XCTAssertTrue(pushed.widened)
        XCTAssertEqual(ids(pushed), "abcdefg")
        XCTAssertFalse(now(rows, kitchenOnly, asked: "b", m: m).widened)
    }

    func testAcknowledgedCardsAreDrawnAndNotCounted() {
        let n = now(rows, kitchenOnly, greyed: ["b"])
        XCTAssertEqual(ids(n), "bcd")
        XCTAssertEqual([n.total, n.decide], [6, 2])
        XCTAssertEqual(P.find(n.tree, "p:kitchen")?.count, 2)
    }

    func testWithoutAChoiceTheListIsWholeAndSoIsPendingTriageWithOne() {
        XCTAssertFalse(now(rows).sections.part)
        let filed = thread("new")
        let n = P.now(rows + [filed], sections: .init(triage: [filed], open: rows), viewer: .lead, name: "Home VP", choice: kitchenOnly, memory: .init())
        XCTAssertTrue(n.sections.part)
        XCTAssertEqual(n.sections.triage.map(\.id), ["new"])
        XCTAssertEqual(P.noneWords(n.tree, kitchenOnly, waiting: 0), "Nothing for you in Kitchen now.")
        XCTAssertEqual(P.noneWords(n.tree, kitchenOnly, waiting: 1), "1 approval waits for you in Kitchen now.")
        XCTAssertEqual(n.brings(.none), ["a", "e", "f", "g", "new"])
    }

    /// The words over an empty list, and what their key brings: the list and the Card view draw these.
    func testWhatIsSaidWhereNothingIsLeftAndTheWayBack() {
        XCTAssertNil(now(rows).emptyNote(waiting: 0))
        XCTAssertNil(now(rows).hiddenNote)
        XCTAssertEqual(now(rows, kitchenOnly).emptyNote(waiting: 1)?.words, "1 approval waits for you in Kitchen now.", "never nothing while one waits below")
        let picked = now(rows, .init(only: "p:kitchen", hidden: ["p:garden"])).emptyNote(waiting: 0)
        XCTAssertEqual([picked?.words, picked?.key], ["Nothing for you in Kitchen now.", "Show all"])
        XCTAssertEqual(picked?.choice, .init(hidden: ["p:garden"]), "what he hid stays hidden")
        let hid = now(rows, .init(hidden: ["p:garden"]))
        XCTAssertNil(hid.emptyNote(waiting: 0), "the line on what he hid says it")
        XCTAssertEqual([hid.hiddenNote?.words, hid.hiddenNote?.key], ["1 thread hidden by you.", "Show them"])
        XCTAssertEqual(hid.hiddenNote?.choice, P.Choice.none)
    }

    func testAWritesAnswerWithNoPlaceKeepsTheLastOne() {
        let m = P.Memory()
        _ = placed(rows, .main, m)
        var back = kitchen("b", "doors")
        back.where = nil
        XCTAssertEqual(placed([back], .main, m)[0].at, "\(kitchenID)/t:doors")
    }

    func testAPlaceItCannotReadIsNoPlaceAndTheThreadStillReads() throws {
        let json = #"{"id":"th-1","title":"Oven","state":"needs","createdAt":"2026-12-30T10:00:00Z","updatedAt":"2026-12-30T10:00:00Z","messages":[],"where":WHERE}"#
        func read(_ w: String) throws -> OrgThread { try JSONDecoder().decode(OrgThread.self, from: Data(json.replacingOccurrences(of: "WHERE", with: w).utf8)) }
        XCTAssertEqual(try read(#"{"project":"Kitchen","vp":{"id":"v1","title":"Home VP"}}"#).where, OrgThreadWhere(project: "Kitchen", vp: home))
        XCTAssertNil(try read(#""somewhere""#).where?.project)
        XCTAssertNil(try read(#"{"project":3,"vp":"x"}"#).where?.vp)
    }

    func testHisChoiceIsKeptPerNode() {
        let d = UserDefaults(suiteName: "org-thread-places-test")!
        defer { d.removePersistentDomain(forName: "org-thread-places-test") }
        P.keep(.init(only: kitchenID, hidden: [gardenID]), "n1", in: d)
        XCTAssertEqual(P.kept("n1", in: d), .init(only: kitchenID, hidden: [gardenID]))
        XCTAssertEqual(P.kept("n2", in: d), .none)
        P.keep(.none, "n1", in: d)
        XCTAssertEqual(P.kept("n1", in: d), .none)
    }
}
