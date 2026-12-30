import XCTest
@testable import Walnut

/// The live card's pure half on the phone (experiment threads_card_stream, `OrgCardStream`), the
/// same cases as the web's `tests/web/card-stream-model.test.ts`: the words of each thread a turn's
/// messages hold so far; when the stored card takes their place (keyed by what it answers, never by
/// comparing words); when a turn ends (a result, or the session's status leaving running); which
/// message of his they answer. Plus the phone's own feed (`OrgCardTurnFeed`): the stream's frames as
/// one text per message of the turn. Not here: the web's lift of a thread to the list's top (not
/// ported) and its client-side hiding of words he never reads (the phone's server does that).
/// Invented garden data.
final class OrgCardStreamTests: XCTestCase {
    private let a = "th-aaaaaaaaaaaa"
    private let b = "th-bbbbbbbbbbbb"
    private func open(_ t: String) -> String { #"<walnut-card open="\#(t)"/>"# }
    private func line(_ t: String) -> String { #"<walnut-card thread="\#(t)" state="answered"/>"# }
    private func at(_ min: Int) -> String { String(format: "2026-12-04T09:%02d:00.000Z", min) }

    private func msg(_ id: String, _ min: Int, _ text: String, answer: (String, Int)? = nil, interim: Bool = false, part: Bool = false, via: String = "chat") -> String {
        var s = #"{"id":"\#(id)","at":"\#(at(min))","text":"\#(text)","via":"\#(via)""#
        if let (words, aMin) = answer {
            s += #","answer":{"text":"\#(words)","at":"\#(at(aMin))""#
            if interim { s += #","interim":true"# }
            if part { s += #","part":true"# }
            s += "}"
        }
        return s + "}"
    }

    private func thread(_ id: String, messages: [String]? = nil, extra: String = "") throws -> OrgThread {
        let msgs = messages ?? [msg("tm-\(id)", 1, "How deep should the bed be?")]
        let json = #"{"id":"\#(id)","title":"Garden bed","state":"working","createdAt":"\#(at(0))","updatedAt":"\#(at(1))","messages":[\#(msgs.joined(separator: ","))]\#(extra)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func streaming(_ texts: [String], completedLen: Int = 0, isStreaming: Bool = true) -> OrgCardStream.StreamState {
        .init(blocks: texts.map { .init(type: "text", content: $0) }, completedLen: completedLen, isStreaming: isStreaming)
    }

    // MARK: - The words of each thread so far

    func testAClosedPairIsNotBeingWrittenAnOpenOneIs() {
        let first = [open(a), "Forty centimetres.", line(a)].joined(separator: "\n")
        let second = ["Also:", open(b), "A 15 m hose"].joined(separator: "\n")
        XCTAssertEqual(OrgCardStream.liveCardsOf([first, second], ended: false).list, [
            .init(thread: a, words: "Forty centimetres.", writing: false),
            .init(thread: b, words: "A 15 m hose", writing: true),
        ])
        // The turn ended: nothing is still being written.
        XCTAssertEqual(OrgCardStream.liveCardsOf([first, second], ended: true).list.map(\.writing), [false, false])
    }

    func testAPairSplitByAToolCallIsOneThreadsWords() {
        let before = [open(a), "Let me measure."].joined(separator: "\n")
        XCTAssertEqual(OrgCardStream.liveCardsOf([before, "Forty centimetres."], ended: false)[a],
                       .init(thread: a, words: "Let me measure.\n\nForty centimetres.", writing: true))
    }

    func testNoOpeningStreamsNoCardAndAnOpeningWithNoWordsShowsNone() {
        XCTAssertEqual(OrgCardStream.liveCardsOf(["Forty centimetres.\n" + line(a)], ended: false).count, 0)
        XCTAssertEqual(OrgCardStream.liveCardsOf(["Hi.\n\(open(a))\n"], ended: false).count, 0)
    }

    func testReadsTheMainLaneOfTheLiveTurnOnly() {
        let s = OrgCardStream.StreamState(blocks: [
            .init(type: "text", content: "\(open(a))\nOld turn words.\n\(line(a))"),
            .init(type: "text", content: "\(open(b))\nHelper words", parentToolUseId: "toolu_1"),
            .init(type: "tool_call", content: ""),
            .init(type: "text", content: "\(open(a))\nNew words"),
        ], completedLen: 1, isStreaming: true)
        XCTAssertEqual(OrgCardStream.turnTexts(s, from: 1), ["\(open(a))\nNew words"])
    }

    // MARK: - The stored card takes their place, keyed by what it answers

    func testOnceTheEndLineCameAndTheCardAnswersAnew() throws {
        let sig = OrgCardStream.answerSig(try thread(a))
        let answered = try thread(a, messages: [msg("tm-\(a)", 1, "How deep?", answer: ("Anything at all", 2), part: true)])
        XCTAssertTrue(OrgCardStream.storedTookOver(writing: false, sigAtStart: sig, sigNow: OrgCardStream.answerSig(answered)))
        XCTAssertFalse(OrgCardStream.storedTookOver(writing: true, sigAtStart: sig, sigNow: OrgCardStream.answerSig(answered)))
        XCTAssertFalse(OrgCardStream.storedTookOver(writing: false, sigAtStart: sig, sigNow: sig))
    }

    func testHisNewMessageWithNoAnswerChangesNothingADescriptionDoes() throws {
        let sig = OrgCardStream.answerSig(try thread(a))
        let more = try thread(a, messages: [msg("tm-\(a)", 1, "How deep should the bed be?"), msg("tm-2", 3, "And the width?")])
        XCTAssertEqual(OrgCardStream.answerSig(more), sig)
        XCTAssertNotEqual(OrgCardStream.answerSig(try thread(a, extra: #","replyAt":"\#(at(4))""#)), sig)
    }

    func testTheSignatureReadsAsTheWebs() throws {
        let t = try thread(a, messages: [msg("tm-1", 1, "How deep?", answer: ("On it.", 2), interim: true), msg("tm-2", 3, "Width?")],
                           extra: #","reply":"Forty","replyAt":"\#(at(4))","replyKey":"k1","latest_at":"\#(at(5))""#)
        XCTAssertEqual(OrgCardStream.answerSig(t), "\(at(4)),k1,\(at(5)),5|tm-1@\(at(2))~")
        XCTAssertEqual(OrgCardStream.answerSig(try thread(a)), ",,,-1")
    }

    // MARK: - The words wait for the server's write by the server's own bound

    func testTheBoundIsTheServersWorstCase() {
        XCTAssertGreaterThan(OrgCardStream.endWaitMs, OrgCardStream.checkWaitMs + OrgCardStream.stopWriteWaitMs)
        XCTAssertEqual(OrgCardStream.endWaitMs, 24_800)
    }

    func testAWriteAfterTheTurnEndedIsTheSwap() throws {
        let sig = OrgCardStream.answerSig(try thread(a))
        let written = OrgCardStream.answerSig(try thread(a, messages: [msg("tm-\(a)", 1, "How deep?", answer: ("Forty cm", 2), part: true)]))
        for _ in [OrgCardStream.checkWaitMs, 5_000, OrgCardStream.stopWriteWaitMs] {
            XCTAssertFalse(OrgCardStream.storedTookOver(writing: false, sigAtStart: sig, sigNow: sig, readAtStart: 4, readNow: 4))
            XCTAssertTrue(OrgCardStream.storedTookOver(writing: false, sigAtStart: sig, sigNow: written, readAtStart: 4, readNow: 4))
            XCTAssertTrue(OrgCardStream.storedTookOver(writing: false, sigAtStart: sig, sigNow: written, readAtStart: 4, readNow: 5))
        }
    }

    func testNothingForThisThreadTheStoredCardStands() throws {
        let sig = OrgCardStream.answerSig(try thread(a))
        XCTAssertTrue(OrgCardStream.storedTookOver(writing: false, sigAtStart: sig, sigNow: sig, readAtStart: 4, readNow: 5))
        XCTAssertFalse(OrgCardStream.storedTookOver(writing: true, sigAtStart: sig, sigNow: sig, readAtStart: 4, readNow: 5))
    }

    func testTheCountIsTheSessionsOwn() throws {
        let t = try thread(a, extra: #","cards_read":{"sid-garden":3,"sid-other":9}"#)
        XCTAssertEqual(OrgCardStream.cardsReadOf(t, sid: "sid-garden"), 3)
        XCTAssertEqual(OrgCardStream.cardsReadOf(t, sid: "sid-new"), 0)
        XCTAssertEqual(OrgCardStream.cardsReadOf(t, sid: nil), 0)
    }

    // MARK: - A turn's end: its result, its error, or its session no longer running

    func testStreamingThenTheResult() {
        let words = [open(a), "Forty centimetres"].joined(separator: "\n")
        let s1 = OrgCardStream.watchStep(.new, streaming([words]), status: "running", now: 1)
        XCTAssertTrue(s1.newTurn)
        XCTAssertEqual(s1.cards?[a]?.writing, true)
        let s2 = OrgCardStream.watchStep(s1.w, streaming([words], isStreaming: false), status: "idle", now: 2)
        XCTAssertTrue(s2.ended)
        XCTAssertEqual(s2.cards?[a], .init(thread: a, words: "Forty centimetres", writing: false))
        // Read again: nothing changes, nothing ends twice.
        let s3 = OrgCardStream.watchStep(s2.w, streaming([words], isStreaming: false), status: "idle", now: 3)
        XCTAssertNil(s3.cards)
        XCTAssertFalse(s3.ended)
    }

    func testAStopWithNoResultLeavesNoWriting() {
        let words = [open(a), "Forty centimetres"].joined(separator: "\n")
        let s1 = OrgCardStream.watchStep(.new, streaming([words]), status: "running", now: 1)
        let s2 = OrgCardStream.watchStep(s1.w, streaming([words]), status: "stopped", now: 2)
        XCTAssertTrue(s2.ended)
        XCTAssertTrue(s2.cards?.list.allSatisfy { !$0.writing } ?? false)
        // The stream still says streaming: it stays ended until the session runs again.
        let s3 = OrgCardStream.watchStep(s2.w, streaming([words]), status: "stopped", now: 3)
        XCTAssertNil(s3.cards)
        XCTAssertFalse(s3.ended)
        XCTAssertTrue(OrgCardStream.watchStep(s2.w, streaming([words, "next"]), status: "running", now: 4).newTurn)
    }

    func testATurnThisPageNeverSawStreamShowsNothing() {
        let words = [open(a), "Forty centimetres"].joined(separator: "\n")
        XCTAssertEqual(OrgCardStream.watchStep(.new, streaming([words], isStreaming: false), status: "idle", now: 1).cards?.count, 0)
    }

    // MARK: - His message the words answer, and where they go

    func testTheNewestOfHisWithNoAnswerOrOnlyHoldingWords() throws {
        let t = try thread(a, messages: [msg("tm-1", 1, "How deep?", answer: ("Forty.", 2)), msg("tm-2", 3, "And the width?", answer: ("On it.", 4), interim: true)])
        let his = OrgCardStream.answeredByLive(t)
        XCTAssertEqual(his?.m.id, "tm-2")
        XCTAssertEqual(his?.n, 2)
        XCTAssertNil(OrgCardStream.answeredByLive(try thread(a, messages: [msg("tm-1", 1, "How deep?", answer: ("Forty.", 2))])))
        // A letter of his is not what they answer.
        let letter = try thread(a, messages: [msg("tm-1", 1, "How deep?"), msg("tm-2", 3, "A letter", via: "letter")])
        XCTAssertEqual(OrgCardStream.answeredByLive(letter)?.m.id, "tm-1")
    }

    func testTheWordsGoInTheBoxOfHisMessageElseABoxOfTheirOwn() throws {
        let his = try thread(a).messages[0]
        let waiting = OrgThreadBoxes.Box(key: his.id, kind: .waiting, messages: [his], text: nil, at: his.at)
        let answered = OrgThreadBoxes.Box(key: his.id, kind: .answer, messages: [his], text: "Forty.", at: his.at)
        XCTAssertEqual(OrgCardStream.liveSlot(open: [waiting], shown: [waiting], his: his), .box(waiting))
        // No box of his waits: a box of their own, with his message when no box draws it.
        XCTAssertEqual(OrgCardStream.liveSlot(open: [], shown: [], his: his), .own(key: his.id, messages: [his]))
        XCTAssertEqual(OrgCardStream.liveSlot(open: [answered], shown: [answered], his: his), .own(key: "live", messages: []))
        XCTAssertEqual(OrgCardStream.liveSlot(open: [], shown: [], his: nil), .own(key: "live", messages: []))
    }

    func testTheSwitchIsInForceOnlyWithTheReplyAsTheCard() {
        let on: Set<String> = ["threads_reply_tag", "threads_one_matter", "threads_reply_is_card"]
        XCTAssertTrue(OrgCardStream.inForce { on.union(["threads_card_stream"]).contains($0) })
        XCTAssertFalse(OrgCardStream.inForce { on.contains($0) })
        XCTAssertFalse(OrgCardStream.inForce { $0 == "threads_card_stream" })
    }

    // MARK: - Shown with no start known (a card first drawn later)

    func testACardFirstDrawnAfterItsWordsClosedShowsNone() {
        // In a fold while they were written, drawn once the stored write moved it: no live words.
        XCTAssertFalse(OrgCardStream.showsLive(writing: false, turnEnded: false, start: nil, sigNow: "s", readNow: 0))
        XCTAssertFalse(OrgCardStream.showsLive(writing: false, turnEnded: true, start: nil, sigNow: "s", readNow: 0))
        // Still being written: the stored write cannot have come yet.
        XCTAssertTrue(OrgCardStream.showsLive(writing: true, turnEnded: false, start: nil, sigNow: "s", readNow: 0))
        // Recorded as they first came: until the stored card answers anew.
        XCTAssertTrue(OrgCardStream.showsLive(writing: false, turnEnded: true, start: ("s", 1), sigNow: "s", readNow: 1))
        XCTAssertFalse(OrgCardStream.showsLive(writing: false, turnEnded: true, start: ("s", 1), sigNow: "t", readNow: 1))
    }

    // MARK: - The phone's feed: the stream's frames as one text per message of the turn

    private func words(_ f: inout OrgCardTurnFeed, ended: Bool = false) -> [String: String] {
        Dictionary(uniqueKeysWithValues: f.cards(ended: ended).list.map { ($0.thread, $0.words) })
    }

    func testDeltasAndAToolCallAreTwoMessagesOfOneTurn() {
        var f = OrgCardTurnFeed()
        f.turnStarted()
        f.delta("\(open(a))\nLet me ")
        f.delta("measure.")
        f.toolStarted()
        f.delta("Forty centimetres.")
        XCTAssertEqual(f.count, 2)
        var g = f
        let s1 = OrgCardStream.watchStep(.new, stream: (f.isStreaming, f.completedLen), status: "running", now: 1) { _, e in g.cards(ended: e) }
        XCTAssertEqual(s1.cards?[a], .init(thread: a, words: "Let me measure.\n\nForty centimetres.", writing: true))
        f.ended()
        g = f
        let s2 = OrgCardStream.watchStep(s1.w, stream: (f.isStreaming, f.completedLen), status: "idle", now: 2) { _, e in g.cards(ended: e) }
        XCTAssertTrue(s2.ended)
        XCTAssertEqual(s2.cards?[a]?.writing, false)
    }

    /// Review 2026-12-05, S1: the server sends no turn-start while the status stays running between
    /// turns; the turn after a result is a new one all the same, and the last turn's pair is not read again.
    func testTheTurnAfterAResultIsANewOneWithNoTurnStart() {
        var f = OrgCardTurnFeed()
        f.turnStarted()
        f.delta([open(a), "Forty centimetres.", line(a)].joined(separator: "\n"))
        var g = f
        let s1 = OrgCardStream.watchStep(.new, stream: (f.isStreaming, f.completedLen), status: "running", now: 1) { _, e in g.cards(ended: e) }
        f.ended()
        g = f
        let s2 = OrgCardStream.watchStep(s1.w, stream: (f.isStreaming, f.completedLen), status: "running", now: 2) { _, e in g.cards(ended: e) }
        XCTAssertTrue(s2.ended)
        // The next turn's words, the status running all along.
        f.delta("Checking the hose.")
        g = f
        let s3 = OrgCardStream.watchStep(s2.w, stream: (f.isStreaming, f.completedLen), status: "running", now: 3) { _, e in g.cards(ended: e) }
        XCTAssertTrue(s3.newTurn)
        XCTAssertEqual(s3.cards?.count, 0)
        XCTAssertEqual(f.count, 1)
        // A tool call first starts the new turn too.
        var h = OrgCardTurnFeed()
        h.turnStarted()
        h.delta("\(open(a))\nWords")
        let before = h.completedLen
        h.ended()
        h.toolStarted()
        XCTAssertGreaterThan(h.completedLen, before)
        XCTAssertEqual(words(&h), [:])
    }

    /// 2026-12-14: a reply a turn-end check sent back leaves the card as it leaves the chat, and the
    /// rewrite is the card's words (review: the phone's card kept the reply he must not read).
    func testAReplySentBackLeavesTheCardAndTheRewriteTakesItsPlace() {
        let draft = "\(open(a))\nThe gate fails because the hinge is rusted."
        let rewrite = "\(open(a))\nWhy the gate fails is not known yet."
        // The turn's only words.
        var f = OrgCardTurnFeed()
        f.turnStarted()
        f.delta(draft)
        XCTAssertEqual(words(&f), [a: "The gate fails because the hinge is rusted."])
        let rev = f.rev
        f.tookBack("  \(draft)\n")
        XCTAssertGreaterThan(f.rev, rev)
        XCTAssertEqual(words(&f), [:])
        XCTAssertEqual(f.firstHead, "")
        f.delta(rewrite)
        XCTAssertEqual(words(&f), [a: "Why the gate fails is not known yet."])
        XCTAssertEqual(f.count, 1)
        XCTAssertEqual(f.firstHead, rewrite)

        // After a tool call and a card of another thread: that card stays, read or not.
        var g = OrgCardTurnFeed()
        g.turnStarted()
        g.delta("\(open(b))\nA 15 m hose.")
        g.toolStarted()
        g.delta(draft)
        XCTAssertEqual(words(&g), [b: "A 15 m hose.", a: "The gate fails because the hinge is rusted."])
        g.tookBack(draft)
        XCTAssertEqual(words(&g), [b: "A 15 m hose."])
        g.delta(rewrite)
        XCTAssertEqual(words(&g), [b: "A 15 m hose.", a: "Why the gate fails is not known yet."])
        XCTAssertEqual(g.count, 2)

        // Words before the reply in the same message stay, and end their paragraph.
        var h = OrgCardTurnFeed()
        h.turnStarted()
        h.delta("\(open(b))\nA 15 m hose.\n\n")
        h.delta(draft)
        h.tookBack(draft)
        XCTAssertEqual(words(&h), [b: "A 15 m hose."])

        // Said once more, an empty frame, or after the turn's end: nothing more is taken.
        h.tookBack("   ")
        XCTAssertEqual(words(&h), [b: "A 15 m hose."])
        XCTAssertFalse(h.blind)
        h.ended()
        h.tookBack("A 15 m hose.")
        XCTAssertEqual(words(&h, ended: true), [b: "A 15 m hose."])
    }

    /// Words that are not the end of the message being written, or a message partly read already,
    /// cannot be taken out: the turn is read no more, so the reply sent back never shows as a card.
    func testAReplySentBackThatCannotBeTakenOutLeavesTheTurnUnread() {
        var f = OrgCardTurnFeed()
        f.turnStarted()
        f.delta("\(open(a))\nForty centimetres.")
        f.tookBack("Other words entirely.")
        XCTAssertTrue(f.blind)
        XCTAssertEqual(words(&f), [:])
        f.delta("\(open(a))\nThe rewrite.")
        XCTAssertEqual(words(&f), [:])
        // The next turn is read again.
        f.ended()
        f.delta("\(open(b))\nA hose")
        XCTAssertEqual(words(&f), [b: "A hose"])

        // The message testALongMessageIsCutOnlyWhereTheWordsStayTheSame cuts.
        let fenced = ["Example:", "```", "first", "", "\(line(b))", "```", "After the fence."].joined(separator: "\n")
        let long = [
            "Checking.", "", open(a), "Forty centimetres.", "", "Two parts topsoil.", "", "  - an indented item", "",
            fenced, "", "<walnut-card thread=\"\(a)\"", "", "  state=\"answered\"/>", "", open(b), "A 15 m hose.\r", "\r",
            "Reaches the tap.", "", "\u{3000}Wide space first.", "", line(b), "", "Done.",
        ].joined(separator: "\n")
        var g = OrgCardTurnFeed()
        g.foldAt = 1
        g.turnStarted()
        g.delta(long)
        _ = g.cards(ended: false)
        XCTAssertTrue(g.folded)
        g.tookBack(long)
        XCTAssertTrue(g.blind)
        XCTAssertEqual(words(&g), [:])
    }

    /// Review S1 too: an error ends the turn as a result does.
    func testTheTurnAfterAnErrorIsANewOne() {
        var f = OrgCardTurnFeed()
        f.turnStarted()
        f.delta("\(open(a))\nForty")
        let before = f.completedLen
        f.ended()
        f.delta("\(open(b))\nA hose")
        XCTAssertGreaterThan(f.completedLen, before)
        XCTAssertEqual(words(&f), [b: "A hose"])
    }

    /// Review M7: a snapshot is the same turn only when it is clearly the one held.
    func testASnapshotIsTheSameTurnOnlyWhenItGoesOnFromWhatIsHeld() {
        let first = "\(open(a))\nForty"
        var f = OrgCardTurnFeed()
        f.turnStarted()
        f.delta(first)
        let at = f.completedLen
        // The app came back: the snapshot holds the turn from its start, and more.
        f.seeded(.of(["\(first) centimetres."], endsOnTool: false, from: 4), streaming: true)
        XCTAssertEqual(f.completedLen, at)
        XCTAssertEqual(words(&f), [a: "Forty centimetres."])
        // Its words go on in the same message, as no tool call came after them.
        f.delta(" Deep.")
        XCTAssertEqual(words(&f), [a: "Forty centimetres. Deep."])
        // The same words, but the server's boundary moved: another turn.
        var moved = f
        moved.seeded(.of(["\(first) centimetres. Deep."], endsOnTool: false, from: 9), streaming: true)
        XCTAssertGreaterThan(moved.completedLen, f.completedLen)
        // Other first words: another turn.
        var other = f
        other.seeded(.of(["\(open(b))\nA hose"], endsOnTool: true, from: 4), streaming: true)
        XCTAssertGreaterThan(other.completedLen, f.completedLen)
        other.delta("15 m.")
        XCTAssertEqual(other.count, 2)
        // A turn that began with no words yet, or a snapshot cut for the bound: never taken as the same.
        var empty = OrgCardTurnFeed()
        empty.turnStarted()
        let e0 = empty.completedLen
        empty.seeded(.of([first], endsOnTool: false, from: 4), streaming: true)
        XCTAssertGreaterThan(empty.completedLen, e0)
        var cut = f
        var seed = OrgCardTurnFeed.Seed.of(["\(first) centimetres. Deep."], endsOnTool: false, from: 4)
        seed.fromStart = false
        cut.seeded(seed, streaming: true)
        XCTAssertGreaterThan(cut.completedLen, f.completedLen)
        // Fewer messages than held: another turn.
        var fewer = f
        fewer.toolStarted()
        fewer.delta("More.")
        let held = fewer.completedLen
        fewer.seeded(.of(["\(first) centimetres. Deep."], endsOnTool: false, from: 4), streaming: true)
        XCTAssertGreaterThan(fewer.completedLen, held)
    }

    /// Review M5: with the switch off the feed keeps where the turn stands (so no "Writing" is ever
    /// left), and no words: the turn it missed shows none, the next one does.
    func testWithTheSwitchOffTheTurnIsFollowedAndItsWordsNotKept() {
        var f = OrgCardTurnFeed()
        f.turnStarted()
        f.delta("\(open(a))\nForty", keep: false)
        XCTAssertTrue(f.isStreaming)
        // Switched on mid-turn: this turn's words are not whole, so none show.
        f.delta(" centimetres.")
        XCTAssertEqual(words(&f), [:])
        f.ended()
        XCTAssertFalse(f.isStreaming)
        f.delta("\(open(b))\nA hose")
        XCTAssertEqual(words(&f), [b: "A hose"])
    }

    func testEveryChangeCountsUpAndAReadChangesNothing() {
        var f = OrgCardTurnFeed()
        let r0 = f.rev
        f.turnStarted()
        f.delta("\(open(a))\nForty")
        XCTAssertGreaterThan(f.rev, r0)
        let r1 = f.rev
        _ = f.cards(ended: false)
        XCTAssertEqual(f.rev, r1)
    }

    // MARK: - Read once per change, the same words as a whole read (review M3)

    /// Every shared case fed as the stream gives it, a few characters at a time with a tool call
    /// between messages, a long message cut wherever it can be: at every step the words are the
    /// whole read's (`CardStream.parts`), unit by unit.
    func testTheFeedReadsEverySharedCaseAsTheWholeRead() throws {
        struct Case: Decodable { let label: String; let texts: [String] }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/card-stream/cases.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
        XCTAssertGreaterThan(cases.count, 100)
        for c in cases { assertFeedMatches(c.texts, c.label) }
    }

    func testALongMessageIsCutOnlyWhereTheWordsStayTheSame() {
        let fenced = ["Example:", "```", "first", "", "\(line(b))", "```", "After the fence."].joined(separator: "\n")
        let message = [
            "Checking.", "", open(a), "Forty centimetres.", "", "Two parts topsoil.", "", "  - an indented item", "",
            fenced, "", "<walnut-card thread=\"\(a)\"", "", "  state=\"answered\"/>", "", open(b), "A 15 m hose.\r", "\r",
            "Reaches the tap.", "", "\u{3000}Wide space first.", "", line(b), "", "Done.",
        ].joined(separator: "\n")
        assertFeedMatches([message, "\(open(a))\nMore words.", "Last."], "a long message")
        var f = OrgCardTurnFeed()
        f.foldAt = 1
        f.turnStarted()
        f.delta(message)
        _ = f.cards(ended: false)
        XCTAssertTrue(f.folded)
    }

    /// A cut never splits the lines one message's rules read together (review of the turn join):
    /// two lines for one thread, or more end lines than a reply may hold, read in two halves would
    /// each be read alone; and a thread the head opened, opened again in the tail, is still a
    /// second opening in one message.
    func testACutKeepsTheMessagesLinesTogether() {
        let ends = (0..<7).map { "<walnut-card thread=\"th-\(String(repeating: "\($0)", count: 12))\" state=\"answered\"/>" }
        assertFeedMatches([[open(a), "First.", line(a), "", "Second.", line(a)].joined(separator: "\n")], "two lines for one thread")
        assertFeedMatches([[open(a), "First.", "", ends[0], ends[1], ends[2], "", "Next.", ends[3], ends[4], ends[5], ends[6]].joined(separator: "\n")], "seven end lines")
        assertFeedMatches(["\(open(a))\nFirst.", [open(a), "Again.", "", "More words.", "", open(a), "Third.", line(a)].joined(separator: "\n")], "opened twice after a cut")
    }

    func testNoCutInsideAFenceATagOrBesideSpaces() {
        XCTAssertNil(OrgCardTurnFeed.split("a\n```\nb\n\nc\n```"))
        XCTAssertNil(OrgCardTurnFeed.split("<walnut-card thread=\"\(a)\"\n\n state=\"answered\"/>"))
        XCTAssertNil(OrgCardTurnFeed.split("a \n\nb"))
        XCTAssertNil(OrgCardTurnFeed.split("a\n\n  b"))
        XCTAssertNil(OrgCardTurnFeed.split("a\n\n\n\nb"))
        XCTAssertEqual(OrgCardTurnFeed.split("a\n\nb\n\nc").map { [$0.head, $0.tail] }, ["a\n\nb", "c"])
    }

    /// Feeds `texts` as the stream does and compares each step with the whole read, with the
    /// long-message cut tried at every read.
    private func assertFeedMatches(_ texts: [String], _ label: String) {
        var f = OrgCardTurnFeed()
        f.foldAt = 1
        f.turnStarted()
        var sent: [String] = []
        for (k, text) in texts.enumerated() {
            if k > 0 { f.toolStarted() }
            // The whole read (`CardStream.parts(sent)`), with the messages before this one read once: they
            // stay the same while this one is written.
            let before = sent.map(CardOpenInline.alone).reduce(CardPairs.Carry()) { CardStream.read($1, $0) }
            sent.append("")
            let end = text.count - 1
            var chunk = ""
            for (n, ch) in text.enumerated() {
                chunk.append(ch)
                guard n % 5 == 4 || n == end else { continue }
                f.delta(chunk)
                sent[k] += chunk
                chunk = ""
                let whole = CardStream.parts(last: sent[k], after: before)
                for ended in [false, true] {
                    // At the end of each message, the read as the app asks for it.
                    let want = (n == end ? OrgCardStream.liveCardsOf(sent, ended: ended) : OrgCardStream.cardsOf(whole, ended: ended)).list
                    let got = f.cards(ended: ended).list
                    if !sameUnits(got, want) { XCTAssertEqual(units(got), units(want), "\(label) at \(sent.map(\.utf16.count))"); return }
                }
            }
        }
    }

    private func units(_ cards: [OrgCardStream.LiveCard]) -> [[[UInt16]]] {
        cards.map { [$0.thread, $0.words, "\($0.writing)"].map { Array($0.utf16) } }
    }

    /// `units(a) == units(b)`, without building them: a String's own `==` takes two spellings of a letter for one.
    private func sameUnits(_ a: [OrgCardStream.LiveCard], _ b: [OrgCardStream.LiveCard]) -> Bool {
        a.count == b.count && zip(a, b).allSatisfy {
            $0.writing == $1.writing && $0.thread.utf8.elementsEqual($1.thread.utf8) && $0.words.utf8.elementsEqual($1.words.utf8)
        }
    }

    /// The about tag's streaming strip finds the last line end literally (review M8): the line
    /// after it is not a start of the tag, so nothing is held. Its first line closes with `>`, so it
    /// is no head of a tag over lines either (a head with no `>` since is held, as on the server); run
    /// together, the same text is a start of the tag and is held.
    func testTheAboutTagStripFindsALineEndBeforeACombiningMark() {
        let text = "<walnut-about is the tag>.\n\u{301}ok"
        XCTAssertEqual(Array(MessageAboutTag.strip(text, streaming: true).utf16), Array(text.utf16))
        XCTAssertEqual(MessageAboutTag.strip("<walnut-about is the tag>.\u{301}ok", streaming: true), "")
    }
}
