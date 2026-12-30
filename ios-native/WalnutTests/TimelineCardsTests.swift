import SwiftUI
import XCTest
@testable import Walnut

/// The chat drawn with thread cards in it ("On, as cards"), row by row: which rows a card is, that nothing
/// differs with the choice off, and that what he acknowledged folds only when he comes back.
@MainActor
final class TimelineCardsTests: XCTestCase {
    private let tiles = "th-aa0000000001"
    private let hinge = "th-bb0000000002"
    private let at = "2026-12-29T09:00:00.000Z"
    private let width: CGFloat = 390

    private func reply(_ text: String, _ parts: [(String, String)], id: String = "m1", thread: String? = nil) -> ChatMessage {
        var m = ChatMessage(id: id, role: "assistant", text: text, createdAt: at, kind: nil)
        m.cards = parts.map { thread, words in
            let r = (text as NSString).range(of: words)
            return ReplyCardPlace(thread: thread, from: r.location, to: NSMaxRange(r))
        }
        if let thread { m.thread = ReplyThread(id: thread, title: "Kitchen tiles") }
        return m
    }

    private func answer(_ key: String, _ words: String, ack: Bool = true, done: Bool = false) -> ChatCardFact.Answer {
        .init(key: key, words: words, at: ChatCardFact.milliseconds(at), answersHim: true, ackAt: ack && !done ? at : nil, acknowledged: done)
    }

    private func fact(_ id: String, _ title: String, _ answers: [ChatCardFact.Answer], word: String = "WIP") -> ChatCardFact {
        ChatCardFact(threadId: id, title: title, word: word, answers: answers)
    }

    private func input(_ messages: [ChatMessage], cards: TimelineCards?, live: String? = nil, expanded: Set<String> = []) -> TimelineInput {
        TimelineInput(messages: messages, streaming: live != nil, liveText: live ?? "", liveTextTruncated: false, showLoadEarlier: false,
                      width: width, expandedRowIDs: expanded, listHidden: false, cards: cards)
    }

    private func rows(_ i: TimelineInput) async -> [TimelineRow] { await TimelineLayoutActor().buildSnapshot(i).rows }

    private var text: String { "Up front.\n\nThe tiles come on Friday.\n\nThe hinge is oiled." }
    private var both: ChatMessage { reply(text, [(tiles, "The tiles come on Friday."), (hinge, "The hinge is oiled.")]) }
    private func cards(done: Bool = false, folded: Set<String> = []) -> TimelineCards {
        TimelineCards(taskId: "t1", facts: [
            tiles: fact(tiles, "Kitchen tiles", [answer("tm-aaaaaa", "The tiles come on Friday.", done: done)]),
            hinge: fact(hinge, "Door hinge", [answer("tm-bbbbbb", "The hinge is oiled.")]),
        ], folded: folded)
    }

    private func part(_ row: TimelineRow) -> TimelineCardRow? { if case .threadCard(let c) = row.content { return c } else { return nil } }
    private func words(_ row: TimelineRow) -> String? { if case .text(let t) = row.content { return t.string } else { return nil } }

    func testWithTheChoiceOffTheRowsAreWhatTheyWere() async {
        // The same reply with and without the server's field: no row may tell.
        var plain = both
        plain.cards = nil
        let a = await rows(input([both], cards: nil)), b = await rows(input([plain], cards: nil))
        XCTAssertEqual(a.map(\.id), b.map(\.id))
        XCTAssertEqual(a.map(\.height), b.map(\.height))
        XCTAssertEqual(a.map(\.revision), b.map(\.revision))
        XCTAssertEqual(a.map(\.contentKey), b.map(\.contentKey))
        XCTAssertTrue(a.allSatisfy { $0.card == nil && part($0) == nil })

        // Nor one with the choice on that holds no part of a thread this chat knows.
        let c = await rows(input([both], cards: TimelineCards(taskId: "t1")))
        XCTAssertEqual(c.map(\.id), b.map(\.id))
        XCTAssertEqual(c.map(\.contentKey), b.map(\.contentKey))
    }

    func testEachPartIsItsThreadsCardInItsPlace() async throws {
        let r = await rows(input([both], cards: cards()))
        XCTAssertEqual(r.first.flatMap(words), "Up front.")
        XCTAssertNil(r.first?.card)
        let heads = r.compactMap { row -> TimelineCardRow? in part(row).flatMap { if case .head = $0.part { return $0 } else { return nil } } }
        XCTAssertEqual(heads.map(\.title), ["Kitchen tiles", "Door hinge"])
        XCTAssertEqual(heads.map(\.word), [OrgStatusWords.needsYou, OrgStatusWords.needsYou])
        let feet = r.compactMap(\.cardFoot)
        XCTAssertEqual(feet.map(\.answer), ["tm-aaaaaa", "tm-bbbbbb"])
        XCTAssertEqual(feet.map(\.key), [.acknowledge(at: at), .acknowledge(at: at)])
        XCTAssertEqual(feet.map(\.draftKey), [tiles, hinge].enumerated().map { i, id in
            OrgThreadFollowUpDraft.boxKey(nodeId: "t1", threadId: id, box: ["tm-aaaaaa", "tm-bbbbbb"][i])
        }, "the same draft as that answer's box on the Threads page")
        // A card is one run of rows: head, words, foot.
        let first = try XCTUnwrap(r.firstIndex { $0.card != nil })
        let run = r[first...].prefix { $0.card?.id == r[first].card?.id }
        XCTAssertEqual(run.count, 3)
        XCTAssertEqual(run.dropFirst().first.flatMap(words), "The tiles come on Friday.")
        XCTAssertEqual(Set(r.map(\.id)).count, r.count, "two rows with one id")
        XCTAssertTrue(r.allSatisfy { TimelineRow.messageID(fromRowID: $0.id) == "m1" })
    }

    func testTheThreadLineIsLeftOutOnlyForAThreadDrawnAsACard() async {
        let on = reply(text, [(tiles, "The tiles come on Friday.")], thread: tiles)
        let other = reply(text, [(tiles, "The tiles come on Friday.")], thread: "th-cc0000000003")
        let a = await rows(input([on], cards: cards())), b = await rows(input([other], cards: cards()))
        XCTAssertFalse(a.contains { $0.id.hasSuffix("#thread") })
        XCTAssertTrue(b.contains { $0.id.hasSuffix("#thread") })
    }

    func testAcknowledgedNowGreysInPlaceAndFoldsOnlyAtTheNextVisit() async throws {
        let before = await rows(input([both], cards: cards()))
        let after = await rows(input([both], cards: cards(done: true)))
        XCTAssertEqual(before.map(\.id), after.map(\.id), "a press moved the rows")
        XCTAssertEqual(before.map(\.height), after.map(\.height), "a press moved the rows")
        let head = try XCTUnwrap(after.first { $0.card != nil })
        XCTAssertEqual(head.card?.greyed, true)
        XCTAssertEqual(part(head)?.word, OrgStatusWords.acknowledged)
        XCTAssertEqual(after.compactMap(\.cardFoot).first?.key, TimelineCardFoot.Key.none)
        XCTAssertEqual(TimelineDiff.compute(old: before, new: after).inserts.count, 0)

        let next = cards(done: true, folded: [TimelineCards.foldKey(tiles, "tm-aaaaaa")])
        let folded = await rows(input([both], cards: next))
        let line = try XCTUnwrap(folded.first { $0.card != nil })
        XCTAssertEqual(part(line)?.part, .line)
        XCTAssertEqual(line.id, head.id, "the tap that opens it keeps its place")
        XCTAssertFalse(folded.contains { words($0) == "The tiles come on Friday." })
        let opened = await rows(input([both], cards: next, expanded: [line.id]))
        XCTAssertTrue(opened.contains { words($0) == "The tiles come on Friday." })
        XCTAssertEqual(opened.first { $0.card != nil }?.card?.greyed, false)
        XCTAssertEqual(opened.first { $0.card != nil }.flatMap(part)?.part, .head(folds: true))
    }

    func testOneActorDrawsAThreadsChangeAnew() async {
        let actor = TimelineLayoutActor()
        let a = await actor.buildSnapshot(input([both], cards: cards())).rows
        let b = await actor.buildSnapshot(input([both], cards: cards(done: true))).rows
        let off = await actor.buildSnapshot(input([both], cards: nil)).rows
        XCTAssertNotEqual(a.map(\.contentKey), b.map(\.contentKey), "the memo kept the card as it was")
        XCTAssertTrue(off.allSatisfy { $0.card == nil })
    }

    func testALiveReplysPartIsACardFromItsOpeningLineOnWithNoFoot() async {
        let live = "Up front.\n\n<walnut-card open=\"\(tiles)\"/>\nThe tiles come"
        let r = await rows(input([], cards: cards(), live: live))
        let card = r.filter { $0.card != nil }
        XCTAssertEqual(card.count, 2, "head and words")
        XCTAssertEqual(card.last.flatMap(words), "The tiles come")
        XCTAssertTrue(r.allSatisfy { $0.cardFoot == nil })
        XCTAssertFalse(r.compactMap(words).contains { $0.contains("walnut-card") })
        let off = await rows(input([], cards: nil, live: live))
        XCTAssertTrue(off.allSatisfy { $0.card == nil })
    }

    func testADecisionShowsItsQuestionAndTheWayToItsOptions() async {
        var asks = answer("decision", "The tiles come on Friday.", ack: false)
        asks.decides = true
        asks.question = "White or grey?"
        let c = TimelineCards(taskId: "t1", facts: [tiles: fact(tiles, "Kitchen tiles", [asks])])
        let r = await rows(input([both], cards: c))
        XCTAssertTrue(r.contains { words($0) == "White or grey?" })
        XCTAssertEqual(r.compactMap(\.cardFoot).map(\.key), [.openThread])
        XCTAssertEqual(r.compactMap(\.cardFoot).map(\.takesWords), [false])
    }

    // MARK: - Which answer a part is

    func testAPartIsTheAnswerFiledAtItsOwnTimeOrWithItsVeryWords() {
        let later = "2026-12-29T09:00:02.000Z", earlier = "2026-12-28T09:00:00.000Z"
        func a(_ key: String, _ words: String, _ at: String, his: Bool = true, cut: Bool = false) -> ChatCardFact.Answer {
            .init(key: key, words: words, at: ChatCardFact.milliseconds(at), answersHim: his, cut: cut)
        }
        let f = fact(tiles, "Kitchen tiles", [
            a("old", "Ordered.", earlier), a("mine", "Ordered.", later), a("timed", "Said otherwise here.", at),
            a("long", "The tiles come on Fri\u{2026}", later, cut: true), a("summary", "All of it is paid.", earlier, his: false),
        ])
        XCTAssertEqual(f.part(words: "Ordered.", at: later)?.key, "mine")
        XCTAssertEqual(f.part(words: "Ordered.", at: "2026-12-29T09:00:01.000Z")?.key, "mine", "never an answer from before the reply")
        XCTAssertEqual(f.part(words: "Any words.", at: at)?.key, "timed")
        XCTAssertEqual(f.part(words: "The tiles\ncome on Friday, by noon.", at: "2026-12-29T09:00:01.000Z")?.key, "long")
        XCTAssertEqual(f.part(words: "All of it is paid.", at: "2026-12-29T09:00:01.000Z")?.key, "summary", "a summary may be older")
        XCTAssertNil(f.part(words: "Nobody filed this.", at: "2026-12-29T09:00:01.000Z"))
    }

    func testAThreadsUnreadAnswerIsTheCardsAcknowledge() throws {
        let json = #"{"id":"th-aa0000000001","title":"Kitchen tiles","state":"answered","shown":true,"messages":[{"id":"tm-aaaaaa","at":"2026-12-29T08:00:00.000Z","text":"When do the tiles come?","via":"chat","answer":{"text":"The tiles come on Friday.","at":"2026-12-29T09:00:00.000Z"}}],"createdAt":"2026-12-29T08:00:00.000Z","updatedAt":"2026-12-29T09:00:00.000Z"}"#
        let t = try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
        let now = try XCTUnwrap(WalnutTask.parseISO("2026-12-29T10:00:00.000Z"))
        let facts = ChatCardsModel.facts([tiles, hinge], in: [t], byReply: false, now: now)
        XCTAssertEqual(Array(facts.keys), [tiles], "a thread the task does not hold is no card")
        let part = try XCTUnwrap(facts[tiles]?.part(words: "The tiles come on Friday.", at: at))
        XCTAssertEqual(part.ackAt, at)
        XCTAssertFalse(part.acknowledged)
    }

    // MARK: - A decision's options, and his Undo

    private var colours: [OrgThread.Option] {
        [.init(id: "a", label: "Warm white", detail: "The one on the sample, a little yellow in the evening and close to the old wall", recommended: true),
         .init(id: "b", label: "Grey (Recommended)"), .init(id: "c", label: "Leave the wall as it is and paint only the door and its frame this year")]
    }
    private let tilesWords = "The tiles come on Friday."
    private func asking(_ choice: ChatCardFact.Choice?) -> ChatCardFact.Answer {
        .init(key: "tm-aaaaaa", words: "The tiles come on Friday.", at: ChatCardFact.milliseconds(at), answersHim: true, decides: true, choice: choice)
    }

    func testAWaitingDecisionShowsItsOptionsOnItsCardAndTheOneHeTookStands() async throws {
        let choice = ChatCardFact.Choice(ask: "q1", words: tilesWords, options: colours), f = fact(tiles, "Kitchen tiles", [asking(choice)])
        let waits = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: f])))
        let i = try XCTUnwrap(waits.firstIndex { row in part(row).map { if case .options = $0.part { true } else { false } } ?? false })
        XCTAssertNotNil(waits[i + 1].cardFoot, "its options are not right over its foot")
        XCTAssertEqual(waits[i].card?.id, waits[i + 1].card?.id)
        guard case .options(let row)? = part(waits[i])?.part else { return XCTFail("no options") }
        XCTAssertEqual(row.choice, choice)
        XCTAssertFalse(waits.contains { $0.card?.greyed == true })
        // Under them, the box of an answer in his own words, alone on its row.
        let foot = try XCTUnwrap(waits[i + 1].cardFoot)
        XCTAssertEqual(foot.asks, choice)
        XCTAssertEqual(foot.key, .none)
        XCTAssertTrue(foot.takesWords)
        XCTAssertEqual(foot.resting, OrgThreadBoxRow.ownAnswerLabel)

        // Chosen: the thread moved on, and the card stands greyed with what he took.
        var took = choice
        took.picked = "b"
        took.word = OrgAckStay.choseWord(colours[1].label)
        let moved = fact(tiles, "Kitchen tiles", [answer("tm-aaaaaa", "The tiles come on Friday.", done: true), answer("tm-cccccc", "Newer words.")])
        let drawn = ChatCardsModel.picked(took, on: moved)
        XCTAssertEqual(drawn.answers.map(\.choice), [took, nil])
        let after = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: drawn])))
        XCTAssertEqual(after.compactMap(part).first?.word, took.word)
        XCTAssertEqual(after.first { $0.card != nil }?.card?.greyed, true)
        XCTAssertNil(after.compactMap(\.cardFoot).first?.asks, "words after his answer are a reply, never a second answer")
        XCTAssertEqual(OrgOptionButtons.taken(colours, answered: took.word, picked: "b"), "b")

        // Another question on the same words is not answered by that choice.
        let next = fact(tiles, "Kitchen tiles", [asking(.init(ask: "q2", words: tilesWords, options: colours))])
        XCTAssertEqual(ChatCardsModel.picked(took, on: next).answers.first?.choice?.ask, "q2")
    }

    func testTheQuestionStaysOverItsOptionsOnceHeChose() async throws {
        let asks = "Which colour do you want?"
        let choice = ChatCardFact.Choice(ask: "q1", words: tilesWords, question: asks, options: colours)
        var waiting = asking(choice)
        waiting.question = asks
        let before = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: fact(tiles, "Kitchen tiles", [waiting])])))
        XCTAssertEqual(before.compactMap(words).filter { $0.contains(asks) }.count, 1)
        // The thread went on: the answer that asked is an ordinary one now.
        var took = choice
        took.picked = "b"
        took.word = OrgAckStay.choseWord(colours[1].label)
        let moved = ChatCardsModel.picked(took, on: fact(tiles, "Kitchen tiles", [answer("tm-aaaaaa", tilesWords, done: true)]))
        let after = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: moved])))
        XCTAssertEqual(after.compactMap(words).filter { $0.contains(asks) }.count, 1, "the question he answered is gone from over his choice")
        let end = try XCTUnwrap(before.firstIndex { row in part(row).map { if case .options = $0.part { true } else { false } } ?? false })
        XCTAssertEqual(after.prefix(end + 1).map(\.height), before.prefix(end + 1).map(\.height), "the options moved under his finger")
    }

    func testAQuestionWithNoOptionsHasItsBoxAndSaysReplied() async throws {
        var choice = ChatCardFact.Choice(ask: "q1", words: tilesWords, options: [])
        let waits = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: fact(tiles, "Kitchen tiles", [asking(choice)])])))
        XCTAssertFalse(waits.contains { row in part(row).map { if case .options = $0.part { true } else { false } } ?? false })
        XCTAssertEqual(waits.compactMap(\.cardFoot).first?.asks, choice)
        // The list may still say it asks (his Mac away): the card says what he did.
        choice.word = OrgStatusWords.replied
        let drawn = ChatCardsModel.picked(choice, on: fact(tiles, "Kitchen tiles", [asking(.init(ask: "q1", words: tilesWords, options: []))]))
        let after = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: drawn])))
        XCTAssertEqual(after.compactMap(part).first?.word, OrgStatusWords.replied)
        XCTAssertEqual(after.first { $0.card != nil }?.card?.greyed, true)
        XCTAssertNil(after.compactMap(\.cardFoot).first?.asks)
        XCTAssertEqual(after.compactMap(\.cardFoot).first?.takesWords, true)
        // The same words still unread for the server: his answer read them, so nothing asks him to acknowledge them.
        var unread = drawn
        unread.answers[0].ackAt = at
        let once = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: unread])))
        XCTAssertEqual(once.compactMap(\.cardFoot).first?.key, TimelineCardFoot.Key.none)
    }

    func testTheBoxAndItsAcknowledgeStandOnOneRowOf375Points() {
        let inner = TimelineCardLook.width(375) - TimelineMetrics.hMargin * 2
        func natural(_ view: some View) -> CGSize { UIHostingController(rootView: view.dynamicTypeSize(.large)).sizeThatFits(in: CGSize(width: 1000, height: 1000)) }
        let key = natural(Button("Acknowledge") {}.buttonStyle(.walnut(.secondary, size: .small)).fixedSize()).width
        let words = natural(Text("Reply\u{2026}").font(.body).fixedSize()).width + 24
        XCTAssertGreaterThan(inner - 8 - key, words, "the box has no room for its own word beside a key of \(key)")
        XCTAssertGreaterThan(inner, natural(Text(OrgThreadBoxRow.ownAnswerLabel).font(.body).fixedSize()).width + 24)
        XCTAssertFalse(OrgThreadCardLayout.actionsStack(.large), "they stack at the usual size")
    }

    func testTheOptionsFitTheirRow() async throws {
        let f = fact(tiles, "Kitchen tiles", [asking(.init(ask: "q1", words: tilesWords, options: colours))])
        let all = await rows(input([both], cards: TimelineCards(taskId: "t1", facts: [tiles: f])))
        let row = try XCTUnwrap(all.first { row in part(row).map { if case .options = $0.part { true } else { false } } ?? false })
        let host = UIHostingController(rootView: OrgOptionButtons(choices: colours) { _ in }.padding(.horizontal, TimelineMetrics.hMargin))
        let drawn = host.sizeThatFits(in: CGSize(width: TimelineCardLook.width(width), height: .greatestFiniteMagnitude))
        XCTAssertLessThanOrEqual(drawn.height, row.height + 0.5)
        XCTAssertLessThan(row.height - drawn.height, 20, "room is kept that nothing fills")
    }

    func testAnAcknowledgeOfThisVisitHasItsUndoWhereItStood() async {
        let done = TimelineCards(taskId: "t1", facts: cards(done: true).facts, undoable: [TimelineCards.foldKey(tiles, "tm-aaaaaa")])
        let r = await rows(input([both], cards: done))
        XCTAssertEqual(r.compactMap(\.cardFoot).map(\.key), [.undo, .acknowledge(at: at)])
        let live = await rows(input([both], cards: cards()))
        XCTAssertEqual(r.map(\.height), live.map(\.height), "nothing under it moves at his press")
    }

    func testOnlyWordsBegunForTheQuestionGoWithAnOption() {
        let card = "thread-aim-options", reply = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-aaaaaa"), open = OrgKeysBelow.decisionLock("Which colour?")
        let box = OrgThreadBoxes.Box(key: "tm-aaaaaa", kind: .decision, messages: [], text: "Which colour?", at: at)
        defer { OrgThreadFollowUpDraft.setLock(nil, card: reply) }
        OrgThreadFollowUpDraft.setLock("tm-aaaaaa", card: reply)
        XCTAssertEqual(OrgKeysBelow.decisionDrafts(card: card, field: .card, decision: box, open: open), [], "a reply begun before it asked")
        OrgThreadFollowUpDraft.setLock(open, card: reply)
        XCTAssertEqual(OrgKeysBelow.decisionDrafts(card: card, field: .decision, decision: box, open: open), [card, reply])
    }

    // MARK: - The layout

    func testACardsRowsAreInsetOnOneGroundAndOthersStand() throws {
        let layout = TimelineLayout()
        let view = UICollectionView(frame: CGRect(x: 0, y: 0, width: 390, height: 800), collectionViewLayout: layout)
        layout.rowHeights = [40, 30, 60, 50, 40]
        layout.prepare()
        let plain = (0..<5).map { layout.rowMinY($0) }
        XCTAssertEqual(layout.rowFrame(2)?.width, 390)
        XCTAssertEqual(layout.layoutAttributesForElements(in: view.bounds)?.filter { $0.representedElementCategory == .decorationView }.count, 0)

        let card = TimelineCardPlace(id: "c", greyed: true)
        layout.rowCards = [nil, card, card, card, nil]
        layout.prepare()
        XCTAssertEqual(layout.rowMinY(0), plain[0])
        XCTAssertEqual(layout.rowFrame(1)?.minX, TimelineCardLook.inset)
        XCTAssertEqual(layout.rowFrame(1)?.width, 390 - TimelineCardLook.inset * 2)
        XCTAssertEqual(layout.rowFrame(4)?.width, 390)
        let grounds = layout.layoutAttributesForElements(in: view.bounds)?.filter { $0.representedElementCategory == .decorationView } ?? []
        XCTAssertEqual(grounds.count, 1)
        XCTAssertEqual(grounds.first?.representedElementKind, TimelineCardGround.greyedKind)
        let ground = try XCTUnwrap(grounds.first?.frame), top = try XCTUnwrap(layout.rowFrame(1)), bottom = try XCTUnwrap(layout.rowFrame(3))
        XCTAssertEqual(ground.minY, top.minY - TimelineCardLook.pad)
        XCTAssertEqual(ground.maxY, bottom.maxY + TimelineCardLook.pad)
        XCTAssertGreaterThan(ground.minY, try XCTUnwrap(layout.rowFrame(0)).maxY, "the ground runs under the row above")
        XCTAssertLessThan(ground.maxY, try XCTUnwrap(layout.rowFrame(4)).minY)
        XCTAssertEqual(layout.layoutAttributesForItem(at: IndexPath(item: 2, section: 0))?.alpha, TimelineCardLook.greyedAlpha)
        XCTAssertEqual(layout.layoutAttributesForItem(at: IndexPath(item: 4, section: 0))?.alpha, 1)
    }
}
