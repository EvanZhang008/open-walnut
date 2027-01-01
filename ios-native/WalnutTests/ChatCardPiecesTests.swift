import XCTest
@testable import Walnut

/// Which of a reply's words are which thread's ("On, as cards"): from the card lines while they are at hand,
/// from the server's offsets on a saved row, and never by guessing.
@MainActor
final class ChatCardPiecesTests: XCTestCase {
    typealias Piece = ChatCardPieces.Piece

    private let tiles = "th-aa0000000001"
    private let hinge = "th-bb0000000002"
    private func open(_ id: String) -> String { #"<walnut-card open="\#(id)"/>"# }
    private func end(_ id: String) -> String { #"<walnut-card thread="\#(id)" state="answered"/>"# }

    // MARK: - The card lines

    func testAReplyWithTwoOpenedPartsIsWordsAndTwoCards() {
        let raw = ["First, the short of it.", "", open(tiles), "The tiles come on Friday.", end(tiles), "",
                   open(hinge), "The hinge is oiled.", "", "- both sides", end(hinge), "", "That is all."].joined(separator: "\n")
        XCTAssertEqual(ChatCardPieces.read(raw), [
            .words("First, the short of it."),
            .card(thread: tiles, text: "The tiles come on Friday.", closed: true),
            .card(thread: hinge, text: "The hinge is oiled.\n\n- both sides", closed: true),
            .words("That is all."),
        ])
        XCTAssertEqual(ChatCardPieces.threads(in: raw), [tiles, hinge])
    }

    func testAnEndLineWithNoOpeningTakesTheWordsAboveIt() {
        let raw = "The tiles come on Friday.\n\n\(end(tiles))\n\nThe hinge is oiled.\n\n\(end(hinge))"
        XCTAssertEqual(ChatCardPieces.read(raw), [
            .card(thread: tiles, text: "The tiles come on Friday.", closed: true),
            .card(thread: hinge, text: "The hinge is oiled.", closed: true),
        ])
    }

    /// The server's cases (tests/core/org/whose-words.test.ts): the lines' shape says whose the words are, and where it does not, they are no card's.
    func testWordsOverTheLinesOfTwoCardsAreTheOnesThatCanBeTold() {
        func line(_ id: String, _ rest: String) -> String { "<walnut-card thread=\"\(id)\" \(rest)/>" }
        let words = "Sample A has ten lines.", mine: [Piece] = [.card(thread: tiles, text: words, closed: true)], its: [Piece] = [.card(thread: hinge, text: words, closed: true)]
        func read(_ first: String, _ second: String, after: String = "") -> [Piece]? { ChatCardPieces.read("\(words)\n\n\(line(tiles, first))\n\(line(hinge, second))\(after)") }
        XCTAssertEqual(read("state=\"done\"", "state=\"wip\""), mine, "the nearest, and it alone carries an answer")
        XCTAssertEqual(read("state=\"wip\" owed=\"yes\"", "state=\"wip\""), its, "one that is still owed has no claim")
        XCTAssertEqual(read("state=\"done\" words=\"that is all\"", "state=\"wip\""), its, "nor one that closes on the reader's words")
        XCTAssertNil(read("state=\"done\"", "state=\"done\""), "nobody can tell: no card has them")
        XCTAssertNil(read("state=\"wip\"", "state=\"done\""), "the nearest carries none")
        XCTAssertEqual(read("state=\"wip\"", "needs=\"you\" ask=\"Which list?\" options=\"One; Two\""), mine, "a decision further down has its question for words")
        XCTAssertEqual(read("state=\"done\"", "state=\"done\"", after: "\n\nSample B is sorted.\n\(line(hinge, "state=\"done\""))"),
                       mine + [.card(thread: hinge, text: "Sample B is sorted.", closed: true)], "the other has words of its own")
    }

    func testAPartWhoseEndLineNeverCameIsACardThatStaysOpen() {
        let raw = "\(open(tiles))\nThe tiles come on"
        XCTAssertEqual(ChatCardPieces.read(raw, streaming: true), [.card(thread: tiles, text: "The tiles come on", closed: false)])
        XCTAssertEqual(ChatCardPieces.read(open(tiles), streaming: true), [.card(thread: tiles, text: "", closed: false)], "the frame stands before its first word")
    }

    func testATagStillBeingWrittenIsCutOffWithWhatFollowsIt() {
        let raw = "\(open(tiles))\nThe tiles come on Friday.\n<walnut-card thread=\"\(tiles)\""
        XCTAssertEqual(ChatCardPieces.read(raw, streaming: true), [.card(thread: tiles, text: "The tiles come on Friday.", closed: false)])
    }

    func testTwoPartsOfOneThreadAreOneCardAtTheFirstOnesPlace() {
        let raw = "\(open(tiles))\nOrdered.\n\(end(tiles))\n\(open(hinge))\nOiled.\n\(end(hinge))\n\(open(tiles))\nAnd paid.\n\(end(tiles))"
        let pieces = ChatCardPieces.read(raw) ?? []
        XCTAssertEqual(pieces.count, 2)
        XCTAssertEqual(pieces.first, .card(thread: tiles, text: "Ordered.\n\nAnd paid.", closed: true))
    }

    func testAReplyWithNoPartIsNoCards() {
        XCTAssertNil(ChatCardPieces.read("Nothing for a thread here."))
        XCTAssertNil(ChatCardPieces.read("Only a line.\n\n```\n\(end(tiles))\n```"), "a card line in a code block is code")
        XCTAssertNil(ChatCardPieces.read(end(tiles)), "a line with no words over it is no card")
    }

    // MARK: - The server's offsets

    private func place(_ thread: String, _ words: String, in text: String) -> ReplyCardPlace {
        let r = (text as NSString).range(of: words)
        return ReplyCardPlace(thread: thread, from: r.location, to: NSMaxRange(r))
    }

    func testASavedRowIsCutByItsOffsetsInUTF16() {
        // An emoji is two units, and CJK words are one each: the offsets count them as the server does.
        let lead = "\u{1F9F1} \u{74F7}\u{7816}", part = "\u{5468}\u{4E94}\u{5230}\u{8D27} \u{1F69A}"
        let text = "\(lead)\n\n\(part)\n\nThe hinge is oiled."
        XCTAssertEqual(ChatCardPieces.cut(text, [place(tiles, part, in: text), place(hinge, "The hinge is oiled.", in: text)]), [
            .words(lead), .card(thread: tiles, text: part, closed: true), .card(thread: hinge, text: "The hinge is oiled.", closed: true),
        ])
    }

    func testALaterRunOfACardJoinsItsFirst() {
        let text = "Ordered.\n\nOiled.\n\nAnd paid."
        var card = place(tiles, "Ordered.", in: text)
        let more = place(tiles, "And paid.", in: text)
        card.also = [.init(from: more.from, to: more.to)]
        XCTAssertEqual(ChatCardPieces.cut(text, [card, place(hinge, "Oiled.", in: text)]), [
            .card(thread: tiles, text: "Ordered.\n\nAnd paid.", closed: true), .card(thread: hinge, text: "Oiled.", closed: true),
        ])
    }

    func testOffsetsThatDoNotFitTheTextDrawItPlain() {
        XCTAssertNil(ChatCardPieces.cut("Short.", [ReplyCardPlace(thread: tiles, from: 0, to: 40)]))
        XCTAssertNil(ChatCardPieces.cut("Short.", [ReplyCardPlace(thread: tiles, from: 4, to: 2)]))
        XCTAssertNil(ChatCardPieces.cut("Two parts.", [.init(thread: tiles, from: 0, to: 6), .init(thread: hinge, from: 3, to: 9)]), "two cards over the same words")
        XCTAssertNil(ChatCardPieces.cut("Short.", nil), "an older server says nothing")
        XCTAssertNil(ChatCardPieces.cut("Short.", []))
    }

    func testTheRowThePhoneMakesAtTurnEndSaysTheSamePlaces() {
        let raw = "Up front.\n\n\(open(tiles))\nThe tiles come on Friday.\n\(end(tiles))\n\n\(open(hinge))\nOiled.\n\(end(hinge))"
        let text = SessionConversationStore.provisionalReply(raw, truncated: false, listHidden: false).text
        XCTAssertFalse(text.contains("walnut-card"))
        let places = ChatCardPieces.places(written: raw, text: text)
        XCTAssertEqual(places, [place(tiles, "The tiles come on Friday.", in: text), place(hinge, "Oiled.", in: text)])
        XCTAssertEqual(ChatCardPieces.cut(text, places), [
            .words("Up front."), .card(thread: tiles, text: "The tiles come on Friday.", closed: true), .card(thread: hinge, text: "Oiled.", closed: true),
        ])
        XCTAssertNil(ChatCardPieces.places(written: raw, text: "Other words."), "words that are none of the reply's say nothing")
        XCTAssertNil(ChatCardPieces.places(written: "No card.", text: "No card."))
    }

    func testASavedRowCarriesItsCardsThroughTheTranscriptAndTheCache() throws {
        let json = #"{"role":"assistant","text":"Ordered.","timestamp":"2026-12-29T09:00:00.000Z","cards":[{"thread":"th-aa0000000001","from":0,"to":8,"also":[{"from":2,"to":3}]}]}"#
        let m = try JSONDecoder().decode(SessionTranscript.Message.self, from: Data(json.utf8))
        let want = [ReplyCardPlace(thread: tiles, from: 0, to: 8, also: [.init(from: 2, to: 3)])]
        XCTAssertEqual(m.cards, want)
        let row = SessionConversationStore.row(from: m)
        XCTAssertEqual(row.cards, want)
        XCTAssertEqual(SessionConversationStore.assignStableIDs([row]).first?.cards, want)
        XCTAssertEqual(try JSONDecoder().decode(ChatMessage.self, from: JSONEncoder().encode(row)).cards, want)
    }

    // MARK: - The choice

    private func defaults() throws -> UserDefaults {
        let name = "chat-cards-\(UUID().uuidString)"
        let d = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        return d
    }

    func testTheChoiceIsKeptPerTaskAndPlainIsNeverWritten() throws {
        let d = try defaults()
        let choice = ChatCardsChoice(defaults: d)
        XCTAssertFalse(choice.isOn("t1"), "plain is the default")
        choice.set("t1", false)
        XCTAssertNil(d.object(forKey: ChatCardsChoice.key))
        choice.set("t1", true)
        XCTAssertTrue(ChatCardsChoice(defaults: d).isOn("t1"), "another launch reads it")
        XCTAssertFalse(ChatCardsChoice(defaults: d).isOn("t2"))
        choice.set("t1", false)
        XCTAssertNil(d.object(forKey: ChatCardsChoice.key))
        for i in 0...ChatCardsChoice.kept { choice.set("n\(i)", true) }
        XCTAssertEqual(choice.tasks.count, ChatCardsChoice.kept)
        XCTAssertFalse(choice.isOn("n0"), "the oldest goes")
    }

    func testTheRowOffersCardsOnlyWithItsExperiment() {
        XCTAssertEqual(ThreadsPick.offered(modes: true, cards: true, mode: .off), [.off, .on, .cards, .only])
        XCTAssertEqual(ThreadsPick.offered(modes: true, cards: false, mode: .on), [.off, .on, .only])
        XCTAssertEqual(ThreadsPick.offered(modes: false, cards: true, mode: .on), [.on, .cards])
        XCTAssertEqual(ThreadsPick.offered(modes: false, cards: true, mode: .off), [])
        XCTAssertEqual(ThreadsPick.offered(modes: false, cards: false, mode: .on), [])
    }

    func testAPickSetsTheModeAndTheCardsOnlyWhereItSpeaksOfThem() {
        XCTAssertEqual(ThreadsPick.cards.mode, .on)
        XCTAssertEqual(ThreadsPick.allCases.map(\.setsCards), [nil, false, true, nil], "Off and Threads only leave the choice alone")
        XCTAssertEqual(ThreadsPick.now(.on, cards: true), .cards)
        XCTAssertEqual(ThreadsPick.now(.only, cards: true), .only)
        XCTAssertEqual(ThreadsPick.cards.title, "On, as cards")
        XCTAssertEqual(ThreadsPick.cards.valueLabel, "Cards")
    }
}
