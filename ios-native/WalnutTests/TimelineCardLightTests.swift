import SwiftUI
import XCTest
@testable import Walnut

/// The new look of a thread's card in the chat (`TimelineCards.light`): what its rows are, that a press moves none of them, and
/// what goes into the one line "> Acknowledged" and when.
@MainActor
final class TimelineCardLightTests: XCTestCase {
    private let tiles = "th-aa0000000001", hinge = "th-bb0000000002"
    private let asked = "2026-12-29T08:58:00.000Z", at = "2026-12-29T09:00:00.000Z"
    private let width: CGFloat = 390
    private let tilesWords = "Sample A has ten lines.", hingeWords = "Sample B is sorted."
    private let question = "How long is sample A, and is sample B done?"

    private func his(_ text: String, id: String = "u1", at: String? = nil, liked: String? = nil) -> ChatMessage {
        var m = ChatMessage(id: id, role: "user", text: text, createdAt: at ?? asked, kind: nil)
        if let liked { m.reactions = MessageReactions([.init(emoji: "\u{1F44D}", at: liked)]) }
        return m
    }

    /// A reply all on the two cards, or with words of its own before them.
    private func reply(_ own: String? = nil, id: String = "m1") -> ChatMessage {
        let text = [own, tilesWords, hingeWords].compactMap { $0 }.joined(separator: "\n\n")
        var m = ChatMessage(id: id, role: "assistant", text: text, createdAt: at, kind: nil)
        m.cards = [(tiles, tilesWords), (hinge, hingeWords)].map { thread, words in
            let r = (text as NSString).range(of: words)
            return ReplyCardPlace(thread: thread, from: r.location, to: NSMaxRange(r))
        }
        return m
    }

    private func said(_ words: String, id: String = "tm-1", key: String = "", at: String? = nil) -> ChatCardFact.Said {
        .init(id: id, key: key, words: words, at: at ?? asked)
    }

    private func answer(_ key: String, _ words: String, done: Bool = false, asked: [ChatCardFact.Said] = [], after: [ChatCardFact.Said] = []) -> ChatCardFact.Answer {
        var a = ChatCardFact.Answer(key: key, words: words, at: ChatCardFact.milliseconds(at), answersHim: true, ackAt: done ? nil : at, acknowledged: done)
        a.request = key == "tm-a" ? "The first sample" : nil
        a.asked = asked
        a.after = after
        a.reply = "rp-\(key)"
        return a
    }

    private func cards(_ a: ChatCardFact.Answer, _ b: ChatCardFact.Answer? = nil, folded: Set<String> = [], since: [String: Date] = [:],
                       undoable: Set<String> = [], opened: Date = .distantPast, writing: [String: Date] = [:]) -> TimelineCards {
        TimelineCards(taskId: "t1", facts: [
            tiles: ChatCardFact(threadId: tiles, title: "Sample file A", word: "", answers: [a]),
            hinge: ChatCardFact(threadId: hinge, title: "Sample file B", word: "", answers: [b ?? answer("tm-b", hingeWords)]),
        ], folded: folded, undoable: undoable, acksDecisions: true, light: true, since: since, opened: opened, writing: writing)
    }

    private var keyA: String { TimelineCards.foldKey(tiles, "tm-a") }
    private var keyB: String { TimelineCards.foldKey(hinge, "tm-b") }

    private func snapshot(_ messages: [ChatMessage], _ cards: TimelineCards, expanded: Set<String> = []) async -> TimelineSnapshot {
        await TimelineLayoutActor().buildSnapshot(TimelineInput(messages: messages, streaming: false, liveText: "", liveTextTruncated: false, showLoadEarlier: false,
                                                                width: width, expandedRowIDs: expanded, listHidden: false, cards: cards))
    }

    private func part(_ row: TimelineRow) -> TimelineCardRow.Part? { if case .threadCard(let c) = row.content { return c.part } else { return nil } }
    private func bubbles(_ rows: [TimelineRow]) -> [TimelineCardSaid] { rows.compactMap { if case .said(let s)? = part($0) { return s } else { return nil } } }
    private func lines(_ rows: [TimelineRow]) -> [Bool] { rows.compactMap { if case .acks(let open)? = part($0) { return open } else { return nil } } }
    private func words(_ rows: [TimelineRow]) -> String {
        rows.compactMap { if case .text(let t) = $0.content { return t.string } else { return nil } }.joined(separator: "\n")
    }
    private func ends(_ rows: [TimelineRow]) -> [TimelineCardFoot] { rows.compactMap(\.cardEnd).filter { $0.light?.keys == true } }

    // MARK: - The rows of a card

    func testACardIsItsTitlesTheAnswerTheKeysAndTheBox() async throws {
        let r = await snapshot([reply()], cards(answer("tm-a", tilesWords))).rows.filter { $0.card?.id.hasSuffix("#card0") == true }
        XCTAssertEqual(r.map(\.id).map { $0.components(separatedBy: "#").last ?? "" }.filter { $0.hasPrefix("card0") }, ["card0", "card0end", "card0foot"])
        XCTAssertEqual(part(r[0]), .name(request: "The first sample", waits: true))
        XCTAssertEqual(words(r), tilesWords)
        XCTAssertEqual(ends(r).map(\.key), [.acknowledge(at: at)])
        XCTAssertEqual(r.last?.cardFoot?.light?.box, true)
        XCTAssertEqual(r.first?.card?.light?.waits, true)
        XCTAssertFalse(r.contains { $0.card?.greyed == true })
    }

    func testAPressMovesNoRow() async {
        let before = await snapshot([reply()], cards(answer("tm-a", tilesWords))).rows
        let pressed = cards(answer("tm-a", tilesWords, done: true), since: [keyA: Date()], undoable: [keyA])
        let after = await snapshot([reply()], pressed).rows
        XCTAssertEqual(before.map(\.id), after.map(\.id))
        XCTAssertEqual(before.map(\.height), after.map(\.height))
        XCTAssertEqual(ends(after).map(\.key), [.undo, .acknowledge(at: at)])
        XCTAssertEqual(ends(after).map { $0.light?.did }, [true, false])
        XCTAssertEqual(after.first { $0.card != nil }?.card?.light?.waits, false)
        XCTAssertTrue(after.contains { $0.card?.greyed == true })
    }

    func testAChoiceIsOneListWithHisOwnAnswerLastAndAPressMovesNoRow() async throws {
        let options: [OrgThread.Option] = [.init(id: "a", label: "Theme one", detail: "The one in the example, a little longer in the table", recommended: true),
                                           .init(id: "b", label: "Theme two")]
        var asks = answer("tm-a", tilesWords)
        asks.ackAt = nil
        asks.decides = true
        asks.question = "Which theme?"
        asks.choice = .init(ask: "q1", words: tilesWords, question: "Which theme?", options: options)
        let before = await snapshot([reply()], cards(asks)).rows, foot = try XCTUnwrap(before.first { $0.cardFoot != nil }?.cardFoot)
        XCTAssertEqual(foot.light?.list?.options, options)
        XCTAssertEqual(foot.light?.own, true)
        XCTAssertEqual(foot.light?.keys, true, "its list, its box and its keys are one row")
        XCTAssertEqual(foot.boxTop, foot.light?.heights.reduce(0, +), "the list holds still for the box, not for its row")
        XCTAssertEqual(foot.key, .acknowledgeDecision)
        XCTAssertEqual(before.filter { $0.card?.id.hasSuffix("#card0") == true && $0.cardEnd != nil }.count, 1, "a second box stands under the list")
        XCTAssertTrue(words(before).contains("Which theme?"))

        var took = asks
        took.choice?.picked = "b"
        took.choice?.word = OrgAckStay.choseWord("Theme two")
        let after = await snapshot([reply()], cards(took, since: [keyA: Date()])).rows
        XCTAssertEqual(before.map(\.id), after.map(\.id))
        XCTAssertEqual(before.map(\.height), after.map(\.height))
        XCTAssertEqual(ends(after).first?.key, TimelineCardFoot.Key.none)
        XCTAssertEqual(ends(after).first?.light?.did, true)
        XCTAssertNil(after.first { $0.cardFoot != nil }?.cardFoot?.asks, "words after his answer are a reply")
    }

    func testASnoozedAnswerSaysTillWhenAndNeverFolds() async {
        var a = answer("tm-a", tilesWords, done: true)
        a.snoozed = "2099-01-01T09:00:00.000Z"
        let s = await snapshot([reply()], cards(a, folded: [keyA]))
        XCTAssertEqual(lines(s.rows), [])
        XCTAssertEqual(ends(s.rows).first?.key, .undo)
        XCTAssertEqual(ends(s.rows).first?.light?.did, false)
        XCTAssertTrue(ends(s.rows).first?.line.contains(OrgStatusWords.snoozedUntil("2099-01-01T09:00:00.000Z", now: AppClock.now())) == true)
    }

    /// A card that came in word by word has room for its Request's title from the first on: saved, its words stand where they stood.
    func testTheHeadOfACardKeepsItsHeightOnceSaved() async throws {
        let titled = answer("tm-a", tilesWords), since = try XCTUnwrap(WalnutTask.parseISO(at)).addingTimeInterval(-5)
        var plain = titled
        plain.request = nil
        func head(_ a: ChatCardFact.Answer, _ writing: [String: Date]) async -> CGFloat { await snapshot([reply()], cards(a, writing: writing)).rows.first?.height ?? 0 }
        let tall = await head(titled, [:]), one = await head(plain, [:]), kept = await head(plain, [tiles: since]), older = await head(plain, [tiles: since.addingTimeInterval(60)])
        XCTAssertGreaterThan(tall, one)
        XCTAssertEqual(kept, tall, "the card drew together as it was saved")
        XCTAssertEqual(older, one, "a card from before keeps its own height")
    }

    func testAnotherQuestionThatWaitsIsAnsweredInTheThread() async {
        var a = answer("tm-a", tilesWords)
        a.ackAt = nil
        a.asksToo = true
        a.question = "Short or long?"
        let r = await snapshot([reply()], cards(a)).rows
        XCTAssertTrue(words(r).contains("Short or long?"), "the card does not say what it asks")
        XCTAssertEqual(ends(r).first?.key, .openThread)
        XCTAssertEqual(r.first?.card?.light?.waits, true)
    }

    // MARK: - His words

    func testHisQuestionStandsOnTheCardOnlyWhereItDoesNotStandRightAboveIt() async {
        let one = said(question), a = answer("tm-a", tilesWords, asked: [one])
        let apart = await snapshot([reply()], cards(a)).rows
        XCTAssertEqual(bubbles(apart).map(\.said), [one])
        XCTAssertEqual(bubbles(apart).first?.asked, true)
        let under = await snapshot([his(question), reply()], cards(a)).rows
        XCTAssertEqual(bubbles(under), [], "it is said twice")
        let between = await snapshot([his(question), his("Never mind the table.", id: "u2"), reply()], cards(a)).rows
        XCTAssertEqual(bubbles(between), [], "it is right above, over one more of his")
        let far = await snapshot([his(question), ChatMessage(id: "m0", role: "assistant", text: "Looking.", createdAt: asked, kind: nil), his("And now?", id: "u2"), reply()], cards(a)).rows
        XCTAssertEqual(bubbles(far).map(\.said), [one])
    }

    func testALongQuestionIsOneLineTillHeTapsIt() async throws {
        let long = said(Array(repeating: question, count: 6).joined(separator: " ")), c = cards(answer("tm-a", tilesWords, asked: [long]))
        let r = await snapshot([reply()], c).rows, row = try XCTUnwrap(r.first { if case .said? = part($0) { return true } else { return false } })
        XCTAssertEqual(bubbles(r).map(\.open), [false])
        XCTAssertEqual(bubbles(r).map(\.cut), [true])
        let open = await snapshot([reply()], c, expanded: [row.id]).rows
        XCTAssertEqual(bubbles(open).map(\.open), [true])
        XCTAssertGreaterThan(try XCTUnwrap(open.first { $0.id == row.id }).height, row.height + 40)
        XCTAssertEqual(r.count, open.count)
    }

    func testWhatHeWroteOnACardStandsThereAndNotInTheFlowToo() async {
        var mine = his("Is it sorted by name?", id: "u9", at: "2026-12-29T09:05:00.000Z")
        mine.walnutMessageId = "send-1"
        let a = answer("tm-a", tilesWords, done: true, after: [said("Is it sorted by name?", id: "tm-9", key: "send-1", at: "2026-12-29T09:05:01.000Z")])
        let r = await snapshot([reply(), mine], cards(a)).rows
        XCTAssertEqual(bubbles(r).map(\.asked), [false])
        XCTAssertFalse(r.contains { TimelineRow.messageID(fromRowID: $0.id) == "u9" })
        mine.failed = true
        let failed = await snapshot([reply(), mine], cards(a)).rows
        XCTAssertTrue(failed.contains { TimelineRow.messageID(fromRowID: $0.id) == "u9" }, "one that did not go is only there")
    }

    func testAMessageIsTheSameByItsSendElseByItsWordsOnTheThread() {
        var m = his("  How long\nis sample A?")
        XCTAssertTrue(said("How long is sample A?").isSame(as: m, on: tiles), "the same time and words")
        XCTAssertFalse(said("How long is sample A?", at: at).isSame(as: m, on: tiles))
        m.thread = ReplyThread(id: tiles, title: "Sample file A")
        XCTAssertFalse(said("How long is sample A?", at: at).isSame(as: m, on: tiles), "the same words two minutes later")
        XCTAssertTrue(said("How long is sample A?", at: "2026-12-29T08:58:20.000Z").isSame(as: m, on: tiles))
        XCTAssertFalse(said("How long?").isSame(as: m, on: tiles))
        m.clientMessageId = "send-2"
        XCTAssertTrue(said("Said otherwise", key: "send-2", at: at).isSame(as: m, on: hinge))
    }

    // MARK: - The one line

    func testWhatHeIsThroughWithIsOneLineAndATapShowsThemAll() async throws {
        let c = cards(answer("tm-a", tilesWords, done: true), answer("tm-b", hingeWords, done: true), folded: [keyA, keyB])
        let s = await snapshot([his(question), reply()], c)
        XCTAssertEqual(lines(s.rows), [false], "the message and both its cards are one line")
        XCTAssertEqual(s.rows.count, 1)
        let id = s.rows[0].id
        XCTAssertEqual(Set(s.folds.hid.values), [id])
        let open = await snapshot([his(question), reply()], c, expanded: [id])
        XCTAssertEqual(lines(open.rows), [true])
        XCTAssertTrue(words(open.rows).contains(tilesWords) && words(open.rows).contains(hingeWords))
        XCTAssertEqual(open.folds.hid, [:])
        XCTAssertEqual(Set(open.rows.map(\.id)).count, open.rows.count)
    }

    func testHisMessageStandsWhileAnyOfItsReplyDoes() async {
        let a = answer("tm-a", tilesWords, done: true), b = answer("tm-b", hingeWords, done: true)
        let half = await snapshot([his(question), reply()], cards(a, folded: [keyA])).rows
        XCTAssertEqual(lines(half), [false])
        XCTAssertTrue(half.contains { TimelineRow.messageID(fromRowID: $0.id) == "u1" && part($0) == nil })
        let own = await snapshot([his(question), reply("The table is long.")], cards(a, b, folded: [keyA, keyB])).rows
        XCTAssertTrue(own.contains { TimelineRow.messageID(fromRowID: $0.id) == "u1" && part($0) == nil }, "the reply has words of its own for it")
        XCTAssertTrue(words(own).contains("The table is long."))
        XCTAssertEqual(lines(own), [false])
    }

    func testSeveralInARowAreOneLineAndAThingBetweenThemMakesTwo() async {
        let c = cards(answer("tm-a", tilesWords, done: true), answer("tm-b", hingeWords, done: true), folded: [keyA, keyB])
        let row = await snapshot([reply(), reply(id: "m2")], c).rows
        XCTAssertEqual(lines(row), [false])
        let apart = await snapshot([reply(), his("Sort the table too.", id: "u5", at: at), ChatMessage(id: "m3", role: "assistant", text: "Will do.", createdAt: at, kind: nil), reply(id: "m2")], c).rows
        XCTAssertEqual(lines(apart), [false, false])
    }

    func testAMessageWithAnEmojiGoesWithItsNeighbour() async {
        let c = cards(answer("tm-a", tilesWords, done: true), answer("tm-b", hingeWords, done: true), folded: [keyA, keyB], opened: Date())
        let liked = his("Good, thanks.", id: "u7", at: at, liked: at)
        let with = await snapshot([reply(), liked], c).rows
        XCTAssertEqual(lines(with), [false])
        XCTAssertEqual(with.count, 1)
        let plain = await snapshot([reply(), his("Good, thanks.", id: "u7", at: at)], c).rows
        XCTAssertTrue(plain.contains { TimelineRow.messageID(fromRowID: $0.id) == "u7" }, "nothing says that it is done")
        let alone = await snapshot([liked, reply()], cards(answer("tm-a", tilesWords), opened: Date())).rows
        XCTAssertEqual(lines(alone), [], "it stands beside nothing he is through with")
        // It came while he looks: it waits its minute.
        let now = cards(answer("tm-a", tilesWords, done: true), answer("tm-b", hingeWords, done: true), folded: [keyA, keyB], opened: WalnutTask.parseISO(asked)!)
        let s = await snapshot([reply(), liked], now)
        XCTAssertTrue(s.rows.contains { TimelineRow.messageID(fromRowID: $0.id) == "u7" })
        XCTAssertEqual(s.folds.due.map(\.key), [TimelineCardFold.key(ofMessage: "u7")])
    }

    func testWhatHeDoesNowIsDueAMinuteLaterWithTheRowsThatGoWithIt() async throws {
        let since = Date(timeIntervalSince1970: 1_800_000_000)
        let c = cards(answer("tm-a", tilesWords, done: true), answer("tm-b", hingeWords, done: true), folded: [keyB], since: [keyA: since])
        let s = await snapshot([his(question), reply()], c), due = try XCTUnwrap(s.folds.due.first)
        XCTAssertEqual(s.folds.due.count, 1)
        XCTAssertEqual(due.key, keyA)
        XCTAssertEqual(due.at, since.addingTimeInterval(OrgAckStay.holdSeconds))
        XCTAssertTrue(due.rows.contains { TimelineRow.messageID(fromRowID: $0) == "u1" }, "his message goes with the last of its cards")
        XCTAssertTrue(due.rows.isSuperset(of: s.rows.filter { $0.card?.id == due.card }.map(\.id)))
        XCTAssertTrue(words(s.rows).contains(tilesWords), "it folded in front of him")
    }

    // MARK: - What a row draws is as tall as the row

    func testTheViewsFillTheirRows() async throws {
        let options: [OrgThread.Option] = [.init(id: "a", label: "Theme one", detail: "The one in the example, a little longer in the table and close to the old form", recommended: true),
                                           .init(id: "b", label: "Leave the file as it is and sort only the table and its header this time")]
        var asks = answer("tm-a", tilesWords, asked: [said(question)])
        asks.request = "The first sample, the one after it, and what goes between the two of them"
        asks.ackAt = nil
        asks.decides = true
        asks.choice = .init(ask: "q1", words: tilesWords, options: options)
        let r = await snapshot([reply()], cards(asks, answer("tm-b", hingeWords, done: true, after: [said("Thanks, and the lock?", id: "tm-7", at: at)]))).rows
        var seen = 0
        for row in r {
            guard case .threadCard(let c) = row.content else { continue }
            let view: AnyView
            switch c.part {
            case .name(let request, let waits): view = AnyView(TimelineCardName(row: c, request: request, waits: waits) { _ in })
            case .said(let said): view = AnyView(TimelineCardBubble(row: said, spot: c.spot) {})
            case .end(let foot), .foot(let foot):
                view = AnyView(TimelineCardLightFoot(foot: foot, act: { _ in }) { TimelineCardStand(foot: foot, edge: $0) { _ in } }.padding(.horizontal, TimelineMetrics.hMargin))
            default: continue
            }
            let host = UIHostingController(rootView: view.fixedSize(horizontal: false, vertical: true).dynamicTypeSize(.large))
            let tall = host.sizeThatFits(in: CGSize(width: TimelineCardLook.lightWidth(width), height: .greatestFiniteMagnitude)).height
            XCTAssertLessThanOrEqual(tall, row.height + 1, "\(row.id) is cut")
            XCTAssertLessThan(row.height - tall, 24, "\(row.id) keeps room that nothing fills")
            seen += 1
        }
        XCTAssertGreaterThanOrEqual(seen, 7)
    }

    // MARK: - What a card says of its thread

    private func thread(read: Bool, wrote: Bool = false) throws -> OrgThread {
        let acted = read ? #","acted":{"at":"2026-12-29T09:02:00.000Z","how":"ack"}"# : ""
        let more = wrote ? #",{"id":"tm-9","at":"2026-12-29T09:05:00.000Z","text":"Is it sorted by name?","via":"chat","re":"tm-a","replyTo":{"id":"rp-1","name":"A1"},"key":"send-1"}"# : ""
        let json = #"{"id":"\#(tiles)","title":"Sample file A","state":"answered","one_card":true,"createdAt":"\#(asked)","updatedAt":"\#(at)","requests":[{"ids":["tm-a"],"title":"The first sample"}],"messages":[{"id":"tm-a","at":"\#(asked)","text":"How long is sample A?","via":"chat","req":1,"replies":[{"id":"rp-1","name":"A1","at":"\#(at)","text":"\#(tilesWords)","kind":"answer","from":"answer"\#(acted)}]}\#(more)],"status5":{"thread":"\#(read ? "done" : "read")","boxes":{},"messages":{"rp-1":"\#(read ? "acknowledged" : "read")"}}}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func part(_ t: OrgThread, light: Bool = true) throws -> ChatCardFact.Answer {
        let facts = ChatCardsModel.facts([tiles], in: [t], byReply: true, now: try XCTUnwrap(WalnutTask.parseISO("2026-12-29T10:00:00.000Z")), sent: light ? [:] : nil)
        return try XCTUnwrap(facts[tiles]?.part(words: tilesWords, at: at))
    }

    func testAnAnswerKnowsItsRequestHisQuestionAndWhatHeWroteOnIt() throws {
        let a = try part(try thread(read: false))
        XCTAssertEqual(a.request, "The first sample")
        XCTAssertEqual(a.asked.map(\.words), ["How long is sample A?"])
        XCTAssertEqual(a.reply, "rp-1")
        XCTAssertTrue(a.waits)
        XCTAssertTrue(a.after.isEmpty)

        let b = try part(try thread(read: true, wrote: true))
        XCTAssertTrue(b.handled)
        XCTAssertFalse(b.waits)
        XCTAssertEqual(b.after.map(\.words), ["Is it sorted by name?"])
        XCTAssertEqual(b.after.map(\.key), ["send-1"])

        let old = try part(try thread(read: true, wrote: true), light: false)
        XCTAssertNil(old.request)
        XCTAssertTrue(old.asked.isEmpty && old.after.isEmpty, "the old look reads none of it")
    }

    func testWhatWasDoneBeforeHeCameIsFoldedAndWhatHeDoesNowIsNot() throws {
        let m = ChatCardsModel(taskId: "t-card-light", sessionId: "s-1", threads: OrgThreadsStore(taskId: "t-card-light", threads: [], cache: nil,
                               read: { OrgThreadsRead(threads: [], shownCount: nil) }, tasks: { nil }, askRead: {}))
        func fact(_ a: ChatCardFact.Answer, _ id: String) -> ChatCardFact { .init(threadId: id, title: "", word: "", answers: [a]) }
        let before = fact(answer("tm-a", tilesWords, done: true), tiles)
        XCTAssertEqual(m.through([before, fact(answer("tm-b", hingeWords), hinge)], notes: [:]), [:])
        XCTAssertEqual(m.folded, [keyA])
        let now = m.through([before, fact(answer("tm-b", hingeWords, done: true), hinge)], notes: [:])
        XCTAssertEqual(Array(now.keys), [keyB])
        XCTAssertEqual(m.folded, [keyA], "it folded under his finger")
        // A tap on Acknowledged, or its minute out of sight.
        m.fold([keyB])
        XCTAssertEqual(m.folded, [keyA, keyB])
        XCTAssertEqual(m.through([before, fact(answer("tm-b", hingeWords, done: true), hinge)], notes: [:]), [:])
        // It asks him again.
        XCTAssertEqual(m.through([before, fact(answer("tm-b", hingeWords), hinge)], notes: [:]), [:])
        XCTAssertEqual(m.folded, [keyA])
    }

    // MARK: - The layout

    func testADotStandsLeftOfTheFirstWordsAndTheRowsHaveRoomForIt() throws {
        let layout = TimelineLayout(), view = UICollectionView(frame: CGRect(x: 0, y: 0, width: 390, height: 800), collectionViewLayout: layout)
        let card = TimelineCardPlace(id: "c", greyed: false, light: .init(key: "k", done: false, since: nil, waits: true))
        layout.rowHeights = [40, 30, 60, 50, 40]
        layout.rowCards = [nil, card, card, card, nil]
        layout.dots = [2]
        layout.prepare()
        XCTAssertEqual(layout.rowFrame(2)?.width, TimelineCardLook.lightWidth(390))
        let all = layout.layoutAttributesForElements(in: view.bounds)?.filter { $0.representedElementCategory == .decorationView } ?? []
        let dots = all.filter { $0.representedElementKind == TimelineCardDot.kind }
        XCTAssertEqual(all.count, 2, "one ground and one dot")
        let dot = try XCTUnwrap(dots.first?.frame), row = try XCTUnwrap(layout.rowFrame(2))
        XCTAssertGreaterThanOrEqual(dot.minY, row.minY)
        XCTAssertLessThan(dot.maxY, row.minY + 30)
        XCTAssertLessThan(dot.maxX, row.minX + TimelineMetrics.hMargin)
        XCTAssertGreaterThan(dot.minX, TimelineCardLook.lightInset)
    }
}
