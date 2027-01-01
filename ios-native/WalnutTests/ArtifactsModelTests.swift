import XCTest
@testable import Walnut

/// What threads and tasks hold (`ArtifactsModel`, experiment artifacts_shown): what the phone reads of the server's rows, how
/// it says who made one, what an open list keeps in place, and when it asks. All the rows are made up.
@MainActor
final class ArtifactsModelTests: XCTestCase {
    private typealias Row = ArtifactRow
    private let node = "task-sample", thread = "th-00000001"
    private var place: WalnutAPI.ArtifactPlace { .thread(node: node, id: thread) }

    private func answer(_ json: String) throws -> ArtifactsAnswer { try JSONDecoder().decode(ArtifactsAnswer.self, from: Data(json.utf8)) }
    private func row(_ target: String, _ group: Row.Group = .review, name: String = "CR-1000001") -> Row { Row(target: target, group: group, name: name) }

    // MARK: - Reading the rows

    func testARowIsReadWithAllItSays() throws {
        let read = try answer(#"""
        {"artifacts":[{"tag":"cr:https://reviews.example.com/CR-1000001","target":"https://reviews.example.com/CR-1000001","group":"review",
          "name":"CR-1000001","title":"Sample change A","status":{"tone":"waiting","text":"In review 0/1"},"how":"made",
          "by":{"id":"task-a","title":"Sample task A"},"at":"2026-01-05T12:00:00.000Z","task":"task-a"}],
         "threads":[{"id":"th-00000001","title":"Sample thread","node":"task-sample"}],"changed":true}
        """#)
        let r = try XCTUnwrap(read.rows.first)
        XCTAssertEqual(r.group, .review)
        XCTAssertEqual(r.status, .init(tone: .waiting, text: "In review 0/1"))
        XCTAssertEqual(r.by, .init(id: "task-a", title: "Sample task A"))
        XCTAssertEqual(r.how, .made)
        XCTAssertFalse(r.off, "a row with no `off` can be taken off")
        XCTAssertEqual(read.threads, [.init(id: thread, title: "Sample thread", node: node)])
    }

    func testWordsThisAppDoesNotKnowLoseNoRow() throws {
        let read = try answer(#"""
        {"later":1,"artifacts":[
          {"target":"/tmp/sample/a.md","group":"scroll","name":"Sample file A","how":"copied","who":"robot","status":{"tone":"purple","text":"Somewhere"},"extra":{"x":[1]}},
          {"name":"no target"}, 7,
          {"target":"https://tickets.example.com/T-1000001","group":"ticket","name":"T-1000001","off":true,"own":true,"status":{"tone":"done"}}]}
        """#)
        XCTAssertEqual(read.rows.map(\.name), ["Sample file A", "T-1000001"], "only what has no target is left out")
        XCTAssertEqual(read.rows[0].group, .link)
        XCTAssertEqual(read.rows[0].status, .init(tone: .unknown, text: "Somewhere"))
        XCTAssertEqual(read.rows[0].how, .linked)
        XCTAssertNil(read.rows[1].status, "a status with no words is drawn")
        XCTAssertTrue(read.rows[1].off)
    }

    func testEveryToneTheServerHasIsRead() throws {
        for tone in ["waiting", "running", "done", "blocked", "closed", "unknown"] {
            let r = try answer(#"{"artifacts":[{"target":"https://a.example.com/1","name":"1","status":{"tone":"\#(tone)","text":"w"}}]}"#)
            XCTAssertEqual(r.rows.first?.status?.tone.rawValue, tone)
        }
    }

    func testTheSectionsStandInTheirOrderAndAnEmptyOneIsNotDrawn() {
        let rows = [row("l", .link), row("s", .thread), row("d", .doc), row("r", .review)]
        let groups = ArtifactGroups.of(rows)
        XCTAssertEqual(groups.map(\.title), ["Reviews", "Documents", "Links"])
        XCTAssertEqual(groups.last?.rows.map(\.target), ["l", "s"])
    }

    // MARK: - Who made it

    func testWhoMadeItIsSaidFromTheRecordAlone() {
        let by = Row.By(id: "task-a", title: "Sample task A"), at = "2026-01-05T12:00:00.000Z"
        var r = row("https://reviews.example.com/CR-1000001")
        r.how = .made; r.by = by; r.at = at
        XCTAssertEqual(r.madeLine(known: true), "Made by Sample task A \u{00B7} Jan 5, 2026")
        r.how = .linked
        XCTAssertEqual(r.madeLine(known: true), "Linked by Sample task A \u{00B7} Jan 5, 2026")
        r.by = nil; r.at = nil; r.byUser = true
        XCTAssertEqual(r.madeLine(known: true), "Linked by you")
        r.byUser = false
        XCTAssertEqual(r.madeLine(known: true), "No record of who made it")
        r.own = true
        XCTAssertEqual(r.madeLine(known: true), "Added to this thread")
    }

    func testBeforeTheServerAnsweredNoRowSaysThereIsNoRecord() {
        var r = row("https://reviews.example.com/CR-1000001")
        XCTAssertNil(r.madeLine(known: false))
        r.own = true
        XCTAssertNil(r.madeLine(known: false))
        // What the phone does know it says.
        r.byUser = true
        XCTAssertEqual(r.madeLine(known: false), "Linked by you")
    }

    func testTwoRowsOfOneNameSayWhereTheyAre() {
        let a = row("https://docs.example.com/a/plan", .doc, name: "Plan"), b = row("/tmp/sample/plan.md", .doc, name: "Plan")
        XCTAssertEqual(a.address(among: [a, b]), "docs.example.com/a/plan")
        XCTAssertNil(a.address(among: [a]))
        let cut = row("/tmp/sample/sample-file-with-a-long-name.md", .doc, name: "sample file with")
        XCTAssertEqual(cut.address(among: [cut]), "sample-file-with-a-long-name")
    }

    // MARK: - An open list

    func testAnOpenListKeepsItsRowsInPlace() {
        let a = row("a"), b = row("b"), c = row("c")
        var held = ArtifactsHeld([a], known: false)
        held.settles([b, a])
        XCTAssertEqual(held.rows.map(\.target), ["a", "b"], "the first answer adds what the phone could not know, last")
        var newer = b
        newer.status = .init(tone: .done, text: "Merged")
        held.reads([c, newer])
        XCTAssertEqual(held.rows, [a, newer], "a later answer moved a row, or kept an old status")
        XCTAssertFalse(held.isConfirmed("a"), "a row the server no longer has is as good as confirmed")
        held.changed(.add("c"), after: [c, newer, a])
        XCTAssertEqual(held.rows.map(\.target), ["a", "b", "c"])
        held.changed(.remove("a"), after: [c, newer])
        XCTAssertEqual(held.rows.map(\.target), ["b", "c"])
    }

    func testAListOpenedOnAKeptCopyTakesItsRowsFromTheFirstAnswer() {
        var held = ArtifactsHeld([row("gone"), row("a")], known: true)
        held.reads([row("a"), row("new")])
        XCTAssertEqual(held.rows.map(\.target), ["gone", "a"], "rows came or went before the list's own read was answered")
        XCTAssertFalse(held.isConfirmed("gone") || held.isConfirmed("a"), "a kept copy counts as confirmed")
        held.settles([row("new"), row("a")])
        XCTAssertEqual(held.rows.map(\.target), ["a", "new"])
        XCTAssertTrue(held.isConfirmed("a") && held.isConfirmed("new"))
        held.settles([row("later"), row("a"), row("new")])
        XCTAssertEqual(held.rows.map(\.target), ["a", "new"], "a second answer changed the rows of an open list")
    }

    // MARK: - Asking

    /// What was asked, and what the next answers are.
    private final class Server {
        var on = true
        var nodes: [String] = [], places: [WalnutAPI.ArtifactPlace] = [], changes: [WalnutAPI.ArtifactChange] = []
        var rows: [Row] = []
        var refusal: APIError?
    }
    private func model(_ s: Server) throws -> ArtifactsModel {
        let empty = try JSONDecoder().decode(NodeArtifactsAnswer.self, from: Data(#"{"threads":{}}"#.utf8))
        return ArtifactsModel(
            on: { s.on },
            readNode: { s.nodes.append($0); var a = empty; a.threads = ["th-00000001": s.rows, "th-00000002": []]; return a },
            read: { s.places.append($0); if let no = s.refusal { throw no }; return .init(rows: s.rows) },
            write: { s.changes.append($1); if let no = s.refusal { throw no }; return .init(rows: s.rows) })
    }

    func testOffNothingIsAskedAndNothingIsShown() async throws {
        let s = Server(), m = try model(s)
        s.rows = [row("a")]
        await m.ask(node: node)
        XCTAssertEqual(m.count(place), 1)
        s.on = false
        XCTAssertNil(m.count(place), "off, the tag is still drawn")
        await m.ask(node: node)
        await m.ask(place)
        let said = await m.change(place, .add("https://a.example.com/1"))
        XCTAssertEqual(said, ArtifactsModel.offWords, "an add that was never sent reads as taken, and its words are cleared")
        XCTAssertEqual(s.nodes.count, 1)
        XCTAssertTrue(s.places.isEmpty && s.changes.isEmpty, "off, the phone asked")
    }

    func testOneRequestAnswersForEveryThreadOfATask() async throws {
        let s = Server(), m = try model(s)
        s.rows = [row("a"), row("b")]
        XCTAssertNil(m.count(place), "a count before the server said one")
        await m.ask(node: node)
        XCTAssertEqual(s.nodes, [node])
        XCTAssertEqual(m.count(place), 2)
        XCTAssertEqual(m.count(.thread(node: node, id: "th-00000002")), 0)
    }

    func testARefusalSaysTheServersOwnSentenceAndChangesNothing() async throws {
        let s = Server(), m = try model(s)
        s.rows = [row("a")]
        await m.ask(place)
        for (status, code, words) in [(400, "too_long", "That is too long to keep: at most 180 characters. Use a shorter link to it."),
                                      (409, "full", "A thread takes at most 20 links of its own. Take one off first.")] {
            s.refusal = .server(status: status, code: code, message: words, serverHash: nil, serverContent: nil)
            let said = await m.change(place, .add("https://a.example.com/1"))
            XCTAssertEqual(said, words)
            XCTAssertEqual(m.count(place), 1)
        }
        s.refusal = nil
        s.rows = [row("a"), row("b")]
        let said = await m.change(place, .add("b"))
        XCTAssertNil(said)
        XCTAssertEqual(m.count(place), 2, "the rows after the write are not the ones shown")
    }

    func testAFailedReadIsSaidAndKeepsWhatWasThere() async throws {
        let s = Server(), m = try model(s)
        s.refusal = .server(status: 503, code: "busy", message: "Busy.", serverHash: nil, serverContent: nil)
        await m.ask(place)
        XCTAssertTrue(m.failed(place))
        XCTAssertNil(m.count(place))
        s.refusal = nil
        await m.ask(place)
        XCTAssertFalse(m.failed(place))
        XCTAssertEqual(m.count(place), 0)
    }

    /// A read that began before a write is older than the write's answer.
    func testAReadBegunBeforeAWriteDoesNotTakeItBack() async throws {
        let gate = TestGate(), a = row("a"), b = row("b"), at = place
        let m = ArtifactsModel(on: { true }, readNode: { _ in throw CancellationError() }, read: { _ in
            await gate.wait()
            return .init(rows: [a])
        }, write: { _, _ in .init(rows: [a, b]) })
        async let asked = m.ask(at)
        while gate.arrived == 0 { try await Task.sleep(for: .milliseconds(5)) }
        _ = await m.change(at, .add("b"))
        gate.open()
        _ = await asked
        XCTAssertEqual(m.count(at), 2, "the older read took the new link away")
    }

    /// The read of a whole task and the read of one thread both answer for that thread: the one begun last counts.
    func testAnOlderReadOfTheWholeTaskDoesNotReplaceANewerOneOfItsThread() async throws {
        let gate = TestGate(), a = row("a"), at = place, other = WalnutAPI.ArtifactPlace.thread(node: node, id: "th-00000002")
        var own = row("b")
        own.off = true
        let newer = [a, own]
        var old = try JSONDecoder().decode(NodeArtifactsAnswer.self, from: Data(#"{"threads":{}}"#.utf8))
        old.threads = [thread: [a], "th-00000002": [a]]
        let m = ArtifactsModel(on: { true }, readNode: { [old] _ in await gate.wait(); return old }, read: { _ in .init(rows: newer) },
                               write: { _, _ in throw CancellationError() })
        async let whole = m.ask(node: node)
        while gate.arrived == 0 { try await Task.sleep(for: .milliseconds(5)) }
        await m.ask(at)
        gate.open()
        let answered = await whole
        XCTAssertTrue(answered)
        XCTAssertEqual(m.answer(at)?.rows, newer, "the older read took the thread's newer rows")
        XCTAssertEqual(m.count(other), 1, "the older read's other threads are lost")
    }

    func testAReadAskedForAgainIsNotSentOnceTheSwitchIsOff() async throws {
        let gate = TestGate(), at = place
        var on = true, reads = 0
        let m = ArtifactsModel(on: { on }, readNode: { _ in throw CancellationError() }, read: { _ in
            reads += 1
            await gate.wait()
            return .init(rows: [])
        }, write: { _, _ in throw CancellationError() })
        async let first = m.ask(at)
        while gate.arrived == 0 { try await Task.sleep(for: .milliseconds(5)) }
        async let second = m.ask(at)
        try await Task.sleep(for: .milliseconds(20))
        on = false
        gate.open()
        _ = await (first, second)
        XCTAssertEqual(reads, 1, "off, the phone asked")
    }

    func testDisconnectForgetsEveryRow() async throws {
        let s = Server(), m = try model(s)
        s.rows = [row("a")]
        await m.ask(place)
        m.forget()
        XCTAssertNil(m.answer(place))
    }

    // MARK: - When a page of threads asks

    private func sample(_ id: String, tasks: [String], owner: String? = nil, closed: Bool = false, links: [String] = []) throws -> OrgThread {
        var json: [String: Any] = ["id": id, "title": "Sample thread", "state": "working", "messages": [[String: Any]](), "tasks": tasks,
                                   "createdAt": "2026-01-05T12:00:00.000Z", "updatedAt": "2026-01-05T12:00:00.000Z"]
        if let owner { json["owner"] = ["task_id": owner] }
        if !links.isEmpty { json["artifacts"] = links.map { ["kind": "link", "ref": $0] } }
        if closed { json["closed"] = ["at": "2026-01-05T12:00:00.000Z", "how": "acked", "by": "human"] }
        return try JSONDecoder().decode(OrgThread.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testAPageAsksOncePerTaskAndAgainOnlyWhenALinkChanges() throws {
        var threads = try [sample("th-00000001", tasks: ["task-a"]), sample("th-00000002", tasks: []), sample("th-00000003", tasks: [], owner: "task-b"),
                           sample("th-00000004", tasks: ["task-c"], closed: true)]
        var tags = ["task-a": ["sample", "cr:https://reviews.example.com/CR-1000001"]]
        var plan = ArtifactReadPlan()
        func asks() -> [String] { plan.asks(ArtifactReadPlan.links(threads, page: node) { tags[$0] ?? [] }) }
        XCTAssertEqual(asks(), ["task-b", node].sorted(), "one for the page's task and one for the other that keeps a thread")
        XCTAssertEqual(asks(), [])
        threads.reverse()
        XCTAssertEqual(asks(), [], "threads that changed places ask")
        tags["task-a"]?.append("another label")
        XCTAssertEqual(asks(), [], "a tag that is no link asks")
        tags["task-a"]?.append("doc:/tmp/sample/a.md")
        XCTAssertEqual(asks(), [node])
        threads.removeAll { $0.id == "th-00000002" }
        threads.append(try sample("th-00000002", tasks: [], links: ["https://docs.example.com/sample-b"]))
        XCTAssertEqual(asks(), [node], "a link put on the thread itself asks for nothing")
    }

    func testAPageNotReadYetAnEmptyOneAndAFailedReadAreToldApart() throws {
        var plan = ArtifactReadPlan()
        XCTAssertEqual(plan.asks(nil), [], "a page that has not read its threads asks")
        XCTAssertEqual(plan.asks(ArtifactReadPlan.links([], page: node) { _ in [] }), [], "a page with no thread asks")
        let first = ArtifactReadPlan.links([try sample("th-00000001", tasks: [])], page: node) { _ in [] }
        XCTAssertEqual(plan.asks(first), [node], "the first thread of an empty page is not asked for")
        XCTAssertEqual(plan.asks(first), [])
        plan.failed(node)
        XCTAssertEqual(plan.asks(nil), [])
        XCTAssertEqual(plan.asks(first), [node], "a read that failed counts as asked")
        XCTAssertEqual(plan.asks(first), [], "one retry asked twice")
    }

    func testTheMenuRowSaysWhatOpens() {
        XCTAssertEqual(ArtifactMenuRow.words(0, closed: false), "Add an artifact")
        XCTAssertEqual(ArtifactMenuRow.words(nil, closed: false), "Add an artifact")
        XCTAssertEqual(ArtifactMenuRow.words(nil, closed: true), "Artifacts")
        XCTAssertEqual(ArtifactMenuRow.words(1, closed: false), "1 artifact")
        XCTAssertEqual(ArtifactMenuRow.words(6, closed: true), "6 artifacts")
    }

    // MARK: - A search that is one link

    func testASearchReadsWhoMadeALink() throws {
        let r = try JSONDecoder().decode(GlobalSearchResponse.self, from: Data(#"""
        {"results":[],"links":[{"target":"https://reviews.example.com/CR-1000001","kind":"cr","made_by":{"id":"task-a","title":"Sample task A","phase":"DONE"},
          "threads":[{"id":"th-00000001","title":"Sample thread","node":"task-sample"}],"linked_on":[{"id":"task-b","title":"Sample task B"},4]},
         {"kind":"cr"}]}
        """#.utf8))
        guard case .found(let links) = LinkAnswer.of("CR-1000001", answer: r, searching: false, failed: false) else { return XCTFail("nothing found") }
        XCTAssertEqual(links.count, 1, "a link with no target is drawn")
        XCTAssertEqual(links[0].madeBy?.title, "Sample task A")
        XCTAssertEqual(links[0].threads?.first?.node, "task-sample")
        XCTAssertEqual(LinkAnswer.tasks(r), ["task-a", "task-b"])
    }

    func testASearchSaysNothingOfAMakerBeforeTheAnswer() {
        let none = GlobalSearchResponse(results: [], links: [])
        XCTAssertEqual(LinkAnswer.of("CR-1000001", answer: nil, searching: true, failed: false), .asking)
        XCTAssertEqual(LinkAnswer.of("CR-1000001", answer: nil, searching: false, failed: true), .failed)
        XCTAssertEqual(LinkAnswer.of("CR-1000001", answer: none, searching: false, failed: false), .noRecord)
        // An older server names no links: the search is one as any other.
        XCTAssertEqual(LinkAnswer.of("CR-1000001", answer: GlobalSearchResponse(results: []), searching: false, failed: false), LinkAnswer.none)
        for words in ["sample words", "gpt-5", ""] {
            XCTAssertEqual(LinkAnswer.of(words, answer: nil, searching: true, failed: false), LinkAnswer.none, words)
            XCTAssertEqual(LinkAnswer.of(words, answer: none, searching: false, failed: false), LinkAnswer.none, words)
        }
    }

    func testALinkIsNamedByItsNumber() {
        XCTAssertEqual(LinkAnswer.label("https://reviews.example.com/reviews/CR-1000001/revisions/2"), "CR-1000001")
        XCTAssertEqual(LinkAnswer.label("https://code.example.com/sample/app/pull/12/files"), "app#12")
        XCTAssertEqual(LinkAnswer.label("https://code.example.com/sample/app/-/merge_requests/7"), "app#7")
        XCTAssertEqual(LinkAnswer.label("https://docs.example.com/sample/plan/edit"), "plan")
        XCTAssertEqual(LinkAnswer.label("/tmp/sample/a.md"), "a.md")
        XCTAssertEqual(LinkAnswer.label("https://docs.example.com"), "docs.example.com")
    }
}
