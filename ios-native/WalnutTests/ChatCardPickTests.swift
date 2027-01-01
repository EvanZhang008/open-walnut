import XCTest
@testable import Walnut

/// What he answers on a card of the chat: what goes with it, how long it stands there, and what the card says once
/// the server knows what became of a send it held for his Mac.
@MainActor
final class ChatCardPickTests: XCTestCase {
    private let task = "t-card-pick", tiles = "th-aa0000000001"
    private let at = "2026-12-29T09:00:00.000Z", later = "2026-12-29T09:05:00.000Z"
    private let words = "Sample A has ten lines."
    /// What the server lists.
    private var list: [OrgThread] = []
    private var sent: [ChatCardAnswer] = []
    private var card: String { OrgThreadFollowUpDraft.key(nodeId: task, threadId: tiles) }

    override func setUp() async throws { HeldSessionSends.eraseAll() }
    override func tearDown() async throws {
        HeldSessionSends.eraseAll()
        ComposerDrafts.shared.clear(card)
        OrgThreadFollowUpDraft.setLock(nil, card: card)
    }

    private func thread(asks: Bool, ask: String = "Which colour do you want?", updated: String) throws -> OrgThread {
        let state = asks ? #""state":"needs","one_card":true,"askId":"ask-1","ask":"\#(ask)","options":[{"id":"a","label":"Theme one"},{"id":"b","label":"Theme two"}]"#
            : #""state":"working""#
        let json = #"{"id":"\#(tiles)","title":"Sample file A",\#(state),"shown":true,"reply":"\#(words)","replyAt":"\#(at)","drawn_to":"\#(later)","#
            + #""messages":[{"id":"tm-aaaaaa","at":"2026-12-29T08:50:00.000Z","text":"When?","via":"chat","answer":{"text":"\#(words)","at":"\#(at)"}}],"#
            + #""createdAt":"2026-12-29T08:50:00.000Z","updatedAt":"\#(updated)"}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func model(_ outcome: OrgThreadsStore.FollowUpOutcome = .taken, message: String = "m-1") throws -> ChatCardsModel {
        list = [try thread(asks: true, updated: later)]
        let store = OrgThreadsStore(taskId: task, threads: list, cache: nil, read: { [weak self] in
            let threads = await self?.list ?? []
            return OrgThreadsRead(threads: threads, shownCount: nil)
        }, tasks: { nil }, askRead: {})
        return ChatCardsModel(taskId: task, sessionId: "s-card-pick", threads: store) { [weak self] one in
            guard let self else { return .notSent(nil) }
            sent.append(one)
            if outcome == .queued {
                HeldSessionSends.expect(messageId: message, origin: .thread(draftKey: one.draftKey ?? card))
                HeldSessionSends.note(sessionId: "s-card-pick", messageId: message, text: one.text, pictures: false)
            }
            return outcome
        }
    }

    /// The options as the card draws them now.
    private func options(_ m: ChatCardsModel) throws -> (row: TimelineCardOptions, answer: ChatCardFact.Answer) {
        let fact = try XCTUnwrap(ChatCardsModel.facts([tiles], in: m.threads.threads ?? [], byReply: false, now: Date())[tiles])
        let answer = try XCTUnwrap(fact.answers.first { $0.choice != nil }, "it asks nothing")
        return (TimelineCardOptions(threadId: tiles, foldKey: TimelineCards.foldKey(tiles, answer.key), cardKey: card, rowAt: at, choice: answer.choice!), answer)
    }

    private func chooses(_ m: ChatCardsModel, _ row: TimelineCardOptions) async {
        let before = sent.count
        m.choose(row, row.choice.options[1])
        for _ in 0..<200 where sent.count == before || OrgThreadFollowUpSends.shared.inFlight.contains(card) { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(sent.count, before + 1, "the option was not sent")
    }

    // MARK: - What goes with an option

    func testAnOptionCarriesItsCardsOwnTime() async throws {
        let m = try model(), row = try options(m).row
        await chooses(m, row)
        let one = try XCTUnwrap(sent.first)
        XCTAssertEqual(one.pick, "Theme two")
        XCTAssertEqual(one.cardAt, at, "to where his card goes, not to where its thread does")
        XCTAssertEqual(m.threads.cardDrew(one.thread, one.draftKey, picked: true, cardAt: one.cardAt), at)
        XCTAssertEqual(m.threads.cardDrew(one.thread, one.draftKey, picked: true), later, "the thread went on: the test would see it")
    }

    func testAnOptionLeavesWordsHisCardDoesNotShow() async throws {
        let m = try model(), row = try options(m).row
        // Written for the question in the thread's own field, on the Threads page.
        ComposerDrafts.shared.setDraft("Only for the header", key: card)
        OrgThreadFollowUpDraft.setLock(OrgKeysBelow.decisionLock("Which colour do you want?"), card: card)
        await chooses(m, row)
        XCTAssertEqual(sent.first?.text, "Theme two")
        XCTAssertNil(sent.first?.draftKey)
        XCTAssertEqual(ComposerDrafts.shared.draft(card), "Only for the header")
    }

    /// In the new look a choice can be taken back for its seconds, on this card or any other that draws the question; his words are then
    /// in their box again. Left alone it goes once, with them.
    func testInTheNewLookAChoiceCanBeTakenBack() async throws {
        func light(_ on: Bool) throws {
            let needs = [OrgLight.experimentID, OrgKeysBelow.experimentID, OrgThreadBoxes.experimentID, OrgThreadEntries.experimentID] + OrgThreadEntries.needs
            let json = #"{"config":{"experimental":{\#(needs.map { #""\#($0)":\#(on)"# }.joined(separator: ","))}}}"#
            ServerClientSettings.shared.adopt(try JSONDecoder().decode(ServerConfigInfo.self, from: Data(json.utf8)))
        }
        try light(true)
        KeptWrites.eraseAll()
        let acks = OrgDecisionAcks.shared
        defer {
            for key in acks.stages.keys { acks.undo(key) }
            KeptWrites.eraseAll()
            try? light(false)
        }
        let m = try model(), (row, answer) = try options(m), box = OrgThreadFollowUpDraft.boxKey(card: card, box: answer.key)
        defer { ComposerDrafts.shared.clear(box) }
        func until(_ done: () -> Bool) async { for _ in 0..<300 where !done() { try? await Task.sleep(for: .milliseconds(10)) } }
        func drawn() throws -> (choice: ChatCardFact.Choice?, undo: Bool) {
            var undoable: Set<String> = []
            let fact = try XCTUnwrap(ChatCardsModel.facts([tiles], in: list, byReply: false, now: Date())[tiles])
            let f = ChatCardsModel.held(fact, m.ackKey(tiles), acks.picks, undoable: &undoable)
            return (f.answers.first { $0.choice != nil }?.choice, undoable == [row.foldKey])
        }
        for goes in [false, true] {
            ComposerDrafts.shared.setDraft("Only for the header", key: box)
            OrgThreadFollowUpDraft.setLock(OrgKeysBelow.decisionLock("Which colour do you want?"), card: box)
            m.choose(row, row.choice.options[1])
            await until { !acks.picks.isEmpty }
            XCTAssertEqual(try drawn().choice?.word, "Chose Theme two")
            XCTAssertEqual(try drawn().choice?.picked, "b")
            XCTAssertTrue(try drawn().undo, "it cannot be taken back")
            XCTAssertEqual(KeptWrites.all().count, 1, "it is not on disk from the press on")
            XCTAssertEqual(ComposerDrafts.shared.draft(box), "", "his words stand in their box and on their way")
            XCTAssertEqual(sent.count, 0)
            if goes {
                acks.goAll()
                await until { sent.count == 1 && acks.picks.isEmpty }
                XCTAssertEqual(sent.map(\.pick), ["Theme two"])
                XCTAssertEqual(sent.first?.text, "Theme two\n\nOnly for the header")
                XCTAssertEqual(m.picks[tiles]?.choice.picked, "b")
            } else {
                acks.takesBack(try XCTUnwrap(m.ackKey(tiles)).key)
                XCTAssertNil(try drawn().choice?.word)
                XCTAssertEqual(ComposerDrafts.shared.draft(box), "Only for the header")
                XCTAssertEqual(KeptWrites.all(), [])
            }
        }
    }

    func testTheBoxOfAWaitingDecisionAnswersIt() throws {
        let m = try model(), (row, answer) = try options(m)
        let foot = TimelineCardFoot(card: "c", threadId: tiles, title: "Sample file A", answer: answer.key, line: "9:00",
                                    draftKey: OrgThreadFollowUpDraft.boxKey(card: card, box: answer.key), cardKey: card, said: words, rowAt: at,
                                    asks: row.choice, key: .none, takesWords: true, stacked: false)
        let aim = m.aim(foot)
        XCTAssertEqual(aim.asks?.asked.id, "ask-1")
        XCTAssertEqual(aim.begins, OrgKeysBelow.decisionLock("Which colour do you want?"))
        XCTAssertNil(aim.ref?.at, "words under it that are no answer read nothing of it")
    }

    // MARK: - A choice held for his Mac

    func testAChoiceThatNeverLeftAsksAgain() async throws {
        let m = try model(.queued), row = try options(m).row
        await chooses(m, row)
        XCTAssertEqual(m.picks[tiles]?.choice.word, OrgAckStay.choseWord("Theme two"))
        XCTAssertEqual(m.notes[row.foldKey], ChatCardsModel.queued)
        HeldSessionSends.settled.send((messageId: "another", delivered: false))
        XCTAssertNotNil(m.picks[tiles])
        HeldSessionSends.settled.send((messageId: "m-1", delivered: false))
        XCTAssertNil(m.picks[tiles], "its options stay dead")
        XCTAssertEqual(m.notes[row.foldKey], ChatCardsModel.choiceRefused)
        await chooses(m, row)
        XCTAssertEqual(sent.count, 2)
    }

    func testAChoiceThatWentSaysNoMoreThatItWaits() async throws {
        let m = try model(.queued), row = try options(m).row
        await chooses(m, row)
        HeldSessionSends.settled.send((messageId: "m-1", delivered: true))
        XCTAssertNil(m.notes[row.foldKey])
        XCTAssertEqual(m.picks[tiles]?.choice.picked, "b", "it stands for the rest of the visit")
    }

    /// On its way, the option is said by the question; words of his own stand under it.
    func testAnOptionOnItsWayIsNoMessageOfHis() throws {
        let t = try thread(asks: true, updated: later), at = try XCTUnwrap(WalnutTask.parseISO("2026-12-29T09:10:00.000Z"))
        let sends = ["Theme two", "Only for the header"].enumerated().map { i, words in OrgThreadSent(words, on: t, ref: nil, now: at.addingTimeInterval(Double(i))) }
        let fact = try XCTUnwrap(ChatCardsModel.facts([tiles], in: [t], byReply: false, now: Date(), sent: [tiles: sends])[tiles])
        func after(_ f: ChatCardFact) -> [String]? { f.answers.first { $0.choice != nil }?.after.map(\.words) }
        XCTAssertEqual(after(ChatCardsModel.saysOnce(fact)), ["Theme two", "Only for the header"], "the question says no choice")
        var choice = try XCTUnwrap(fact.answers.first { $0.choice != nil }?.choice)
        choice.picked = "b"
        choice.word = OrgAckStay.choseWord("Theme two")
        XCTAssertEqual(after(ChatCardsModel.saysOnce(ChatCardsModel.picked(choice, on: fact))), ["Only for the header"])
    }

    /// Its copy in the thread is no second bubble either, till the server names it on the question. What he says later in the
    /// same words is his, and so is an option with a picture.
    func testTheThreadsCopyOfAnOptionIsNoMessageOfHis() throws {
        let t = try thread(asks: true, updated: later)
        var saved = try XCTUnwrap(ChatCardsModel.facts([tiles], in: [t], byReply: false, now: Date(), sent: [tiles: []])[tiles])
        let i = try XCTUnwrap(saved.answers.firstIndex { $0.choice != nil })
        func said(_ id: String, _ words: String, bare: Bool = true) -> ChatCardFact.Said { .init(id: id, key: "", words: words, at: later, reactions: [], stage: nil, isSent: false, isBare: bare) }
        saved.answers[i].after = [said("m-1", "Theme two"), said("m-2", "Only for the header"), said("m-3", "Theme two")]
        var choice = try XCTUnwrap(saved.answers[i].choice)
        choice.picked = "b"
        choice.word = OrgAckStay.choseWord("Theme two")
        func drawn(_ f: ChatCardFact) -> [String] { ChatCardsModel.saysOnce(ChatCardsModel.picked(choice, on: f), saved: f).answers[i].after.map(\.id) }
        XCTAssertEqual(drawn(saved), ["m-2", "m-3"])
        saved.answers[i].after[0] = said("m-1", "Theme two", bare: false)
        saved.answers[i].after.removeLast()
        XCTAssertEqual(drawn(saved), ["m-1", "m-2"])
        // The server says the choice, and has his message on it: what is left is another one.
        saved.answers[i].choice = choice
        saved.answers[i].after = [said("m-3", "Theme two")]
        XCTAssertEqual(drawn(saved), ["m-3"])
    }

    func testAHeldSendIsFoundByItsDraftAndItsWords() {
        func record(_ id: String, _ text: String, _ key: String) -> HeldSessionSends.Record {
            .init(sessionId: "s", messageId: id, text: text, heldAt: Date(), origin: .thread(draftKey: key))
        }
        let all = [record("m-1", "Theme two", card), record("m-2", "Theme two", card), record("m-3", "By noon?", card), record("m-4", "Theme two", "another")]
        XCTAssertEqual(ChatCardHeld.id(of: " Theme two\n", from: card, in: all), "m-2")
        XCTAssertNil(ChatCardHeld.id(of: "Theme one", from: card, in: all))
    }

    // MARK: - A choice the server took, then had back

    func testAChoiceIsDroppedOnceItsThreadWentOnAndAsksTheSameAgain() async throws {
        let m = try model(), row = try options(m).row
        await chooses(m, row)
        // A read from before his press: it still asks, and says nothing of his answer.
        await reads(m)
        XCTAssertNotNil(m.picks[tiles])
        list = [try thread(asks: false, updated: "2026-12-29T09:06:00.000Z")]
        await reads(m)
        XCTAssertEqual(m.picks[tiles]?.choice.picked, "b", "the thread went on: his choice stands on its card")
        list = [try thread(asks: true, updated: "2026-12-29T09:08:00.000Z")]
        await reads(m)
        XCTAssertNil(m.picks[tiles], "it asks him again, and his card says he chose")
    }

    private func reads(_ m: ChatCardsModel) async {
        await m.threads.load()
        XCTAssertEqual(m.threads.threads, list)
        m.readPicks()
    }

    func testTheSameIdWithOtherWordsIsAnotherQuestion() throws {
        let m = try model(), first = try options(m).row.choice
        var took = first
        took.word = OrgAckStay.choseWord("Theme two")
        let again = ChatCardsModel.facts([tiles], in: [try thread(asks: true, ask: "Which grout do you want?", updated: later)], byReply: false, now: Date())
        let fact = try XCTUnwrap(again[tiles]), drawn = ChatCardsModel.picked(took, on: fact)
        XCTAssertNotEqual(fact.answers.compactMap(\.choice).first?.ask, first.ask)
        XCTAssertNil(drawn.answers.compactMap(\.choice).first?.word, "a question he did not answer says he did")
        XCTAssertEqual(ChatCardsModel.picked(took, on: ChatCardsModel.facts([tiles], in: list, byReply: false, now: Date())[tiles]!).answers.compactMap(\.choice).first, took)
    }

    func testAReadAsOldAsHisPressSaysNothing() {
        var pick = ChatCardPick(.init(ask: "q1", words: words, options: []), card: "c", since: at)
        XCTAssertTrue(pick.stands(ask: "q1", at: later), "it never went on")
        XCTAssertTrue(pick.stands(ask: "q2", at: later), "another question, not this one")
        XCTAssertTrue(pick.stands(ask: "q1", at: at))
        XCTAssertFalse(pick.stands(ask: "q1", at: later))
    }
}
