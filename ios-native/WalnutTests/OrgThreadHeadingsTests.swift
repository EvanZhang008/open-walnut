import XCTest
@testable import Walnut

/// The heading over the boxes of one Request of his (`OrgThreadHeadings`), read off what the server serves
/// (src/core/org/requests-served.ts): which box has it, and what that box then says.
final class OrgThreadHeadingsTests: XCTestCase {
    private typealias Box = OrgThreadBoxes.Box
    private let shelf = OrgThreadRequest(ids: ["tm-1", "tm-3"], title: "Shelf for the hall", about: "One that takes the boots")
    private let paint = OrgThreadRequest(ids: ["tm-2"], title: "Paint")

    private func box(_ ids: String..., said: String = "his words", asks: String? = nil, text: String? = "The oak one.", key: String? = nil, under re: String? = nil) -> Box {
        let his = ids.map { id -> OrgThreadMessage in
            var m = OrgThreadMessage(id: id, at: "2026-12-25T09:00:00.000Z", text: said)
            m.asks = asks
            return m
        }
        var b = Box(key: key ?? ids[0], kind: ids.isEmpty ? .update : .answer, messages: his, text: text, at: "2026-12-25T09:05:00.000Z")
        if let re { b.named = .init(re: re, reply: "A2") }
        return b
    }
    private func heads(_ drawn: [Box]) -> [String?] {
        let places = OrgThreadHeadings.places(drawn, in: [shelf, paint])
        return drawn.map { b in places[b.key].flatMap { $0.heads ? $0.request.title : nil } }
    }

    // MARK: Which box has it

    func testItStandsInTheFirstBoxOfARequestAndAgainOnlyWhereAnotherOneCameBetween() {
        XCTAssertEqual(heads([box("tm-1"), box("tm-3"), box("tm-2")]), ["Shelf for the hall", nil, "Paint"])
        XCTAssertEqual(heads([box("tm-1"), box("tm-2"), box("tm-3")]), ["Shelf for the hall", "Paint", "Shelf for the hall"])
        XCTAssertEqual(heads([box("tm-1", "tm-3")]), ["Shelf for the hall"], "two messages in one box")
    }

    func testABoxInNoRequestHasNoPlaceAndPartsTheTwoAroundIt() {
        let drawn = [box("tm-1"), box("tm-9"), box("tm-3")]
        XCTAssertEqual(heads(drawn), ["Shelf for the hall", nil, "Shelf for the hall"])
        XCTAssertNil(OrgThreadHeadings.places(drawn, in: [shelf, paint])["tm-9"])
        XCTAssertTrue(OrgThreadHeadings.places(drawn, in: []).isEmpty)
    }

    func testTheAgentsNextMessageUnderHisQuestionIsOfThatRequest() {
        let more = box(text: "It is sold out.", key: "rp-2", under: "tm-1")
        XCTAssertEqual(heads([box("tm-1"), more, box("tm-3")]), ["Shelf for the hall", nil, nil])
        XCTAssertEqual(heads([box("tm-2"), more]), ["Paint", "Shelf for the hall"], "it came after another question")
        XCTAssertEqual(heads([box(text: "News.", key: "description", under: "description")]), [nil])
    }

    func testARequestCalledWhatTheCardIsCalledDrawsNoSecondTitle() {
        let places = OrgThreadHeadings.places(card: "Shelf for the hall.", [box("tm-1"), box("tm-2")], in: [shelf, paint])
        XCTAssertEqual(places["tm-1"]?.heads, false)
        XCTAssertEqual(places["tm-2"]?.heads, true)
        XCTAssertNil(OrgThreadRequestTitle.of(box("tm-1", asks: "Shelf for the hall"), place: places["tm-1"]).title)
    }

    /// Boxes in a folded line are not drawn: the first one that is has the heading, and gives it up once they are.
    func testAFoldedBoxHasNoneTillItIsOpened() {
        XCTAssertEqual(heads([box("tm-3")]), ["Shelf for the hall"])
        XCTAssertEqual(heads([box("tm-1"), box("tm-3")]), ["Shelf for the hall", nil])
    }

    // MARK: What the box says

    private func drawn(_ b: Box, _ r: OrgThreadRequest, heads: Bool = true, whole: Bool = false) -> OrgThreadRequestTitle.Drawn {
        OrgThreadRequestTitle.of(b, whole: whole, place: .init(request: r, heads: heads))
    }

    func testTheHeadingIsTheServedTitleAndTheLineAboutIt() {
        XCTAssertEqual(drawn(box("tm-1"), shelf), .init(title: "Shelf for the hall", about: "One that takes the boots", text: "The oak one."))
        XCTAssertEqual(drawn(box("tm-2"), paint), .init(title: "Paint", about: nil, text: "The oak one."))
    }

    func testANextBoxOfItNeverSaysTheTitleAgain() {
        var b = box("tm-3", asks: "Shelf for the hall")
        XCTAssertEqual(drawn(b, shelf, heads: false), .init(title: nil, text: "The oak one."))
        b.text = "You asked: Does the oak one fit?\n\nIt does."
        XCTAssertEqual(drawn(b, shelf, heads: false), .init(title: "Does the oak one fit?", text: "It does."), "its own question is still over its answer")
    }

    func testTheLineAnAnswerOpensWithGoesOnlyWhereItSaysNothingNew() {
        XCTAssertEqual(drawn(box("tm-1", text: "You asked: shelf for the hall?\n\nThe oak one."), shelf).text, "The oak one.")
        XCTAssertEqual(drawn(box("tm-1", said: "Which shelf fits", text: "You asked: Which shelf fits?\n\nThe oak one."), shelf).text, "The oak one.")
        let other = "You asked: Oak or pine?\n\nThe oak one."
        XCTAssertEqual(drawn(box("tm-1", text: other), shelf).text, other, "other words of the answer stay")
        let same = "You asked: Shelf for the hall?\n\nThe oak one."
        XCTAssertEqual(drawn(box("tm-1", text: same), shelf, whole: true).text, same, "written before his eyes")
    }

    func testHisWordsAreTheTitleWhateverTheirCaseAndEnd() {
        XCTAssertTrue(OrgThreadRequestTitle.same("Shelf  for the hall?", "shelf for the hall"))
        XCTAssertFalse(OrgThreadRequestTitle.same("Shelf for the hall", "Shelf for the kitchen"))
        XCTAssertFalse(OrgThreadRequestTitle.same("", "?"))
    }

    // MARK: Read off the server's answer

    private func thread(_ requests: String) throws -> OrgThread {
        let json = #"{"id":"th-1","title":"T","state":"answered","createdAt":"2026-12-25T09:00:00.000Z","updatedAt":"2026-12-25T09:05:00.000Z","messages":[]\#(requests)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    func testItIsReadAndKeptInTheCopyOnThePhone() throws {
        let t = try thread(#","requests":[{"ids":["tm-1","tm-3"],"title":"Shelf for the hall","about":"One that takes the boots","n":1},{"ids":["tm-2"],"title":"Paint"}]"#)
        XCTAssertEqual(t.requests?.list, [shelf, paint])
        XCTAssertEqual(try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(t)), t)
    }

    func testAShapeItDoesNotKnowIsNoRequestAndNeverALostThread() throws {
        for bad in [#"{"tm-1":"x"}"#, "7", #""x""#, #"[{"ids":"tm-1","title":"x"}]"#, #"[{"ids":["tm-1"]}]"#, "[3]", "[]", "null"] {
            let t = try thread(#","requests":\#(bad)"#)
            XCTAssertEqual(t.id, "th-1", bad)
            XCTAssertEqual(t.requests?.list ?? [], [], bad)
        }
        XCTAssertNil(try thread("").requests)
    }

    /// The page draws a card again, and measures its boxes again, when the thread or a box's place is another value.
    func testAChangedTitleIsAnotherCardAndAnotherBox() {
        var a = OrgThreadHeadings.places([box("tm-2")], in: [paint])
        let b = a
        XCTAssertEqual(a, b)
        a = OrgThreadHeadings.places([box("tm-2")], in: [OrgThreadRequest(ids: ["tm-2"], title: "Paint for the hall")])
        XCTAssertNotEqual(a["tm-2"], b["tm-2"])
    }
}
