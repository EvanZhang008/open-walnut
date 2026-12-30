import SwiftUI
import XCTest
@testable import Walnut

/// The box he types in on a thread's card of the chat: what it was opened for holds while its card changes under
/// it, his words go under another draft only when nothing of them is on its way, and a send reads no more than his
/// card showed him.
@MainActor
final class TimelineCardAimTests: XCTestCase {
    private let tiles = "th-aa0000000001"
    private let at = "2026-12-29T09:00:00.000Z"

    private func foot(_ answer: String?, said: String, thread: String? = nil, card: String = "c", takesWords: Bool = true, rowAt: String? = nil) -> TimelineCardFoot {
        let thread = thread ?? tiles, cards = TimelineCards(taskId: "t1")
        return TimelineCardFoot(card: card, threadId: thread, title: "Kitchen tiles", answer: answer, line: "9:00",
                                draftKey: cards.draftKey(thread, answer), cardKey: cards.draftKey(thread, nil), said: said, rowAt: rowAt, asks: nil,
                                key: takesWords ? .none : .openThread, takesWords: takesWords, stacked: false)
    }

    // MARK: - Where the box stands

    func testTheBoxStaysOnItsOwnRowWhateverTheRowIsMadeOf() {
        let target = foot("tm-aaaaaa", said: "The tiles come on Friday.")
        // The same reply, now a decision that takes no words: the row is still its card.
        let feet = [("m1", foot("tm-aaaaaa", said: "The tiles come on Friday.", takesWords: false)), ("m2", foot("tm-bbbbbb", said: "Newer."))]
        XCTAssertEqual(TimelineCardAim.place(of: target, rowID: "m1", in: feet), 0)
    }

    func testARowThatIsGoneIsFoundByItsAnswerThenByItsWords() {
        let target = foot("tm-aaaaaa", said: "The tiles come on Friday.")
        XCTAssertEqual(TimelineCardAim.place(of: target, rowID: "gone", in: [
            ("m1", foot("tm-aaaaaa", said: "The tiles come on Friday, by noon.")), ("m2", foot("tm-bbbbbb", said: "Newer.")),
        ]), 0, "its answer, never the thread's last card")
        XCTAssertEqual(TimelineCardAim.place(of: foot(nil, said: "The tiles come on Friday."), rowID: "gone", in: [
            ("m1", foot("tm-aaaaaa", said: "The tiles come on Friday.")), ("m2", foot("tm-bbbbbb", said: "Newer.")),
        ]), 0, "its words")
    }

    func testARowThatIsGoneIsTheThreadsOnlyCardUnlessItIsAnotherAnswers() {
        let target = foot("tm-aaaaaa", said: "The tiles come on Friday.")
        let other = foot("tm-dddddd", said: "The hinge is oiled.", thread: "th-bb0000000002")
        XCTAssertEqual(TimelineCardAim.place(of: target, rowID: "gone", in: [("m0", other), ("m1", foot(nil, said: "Newer."))]), 1)
        XCTAssertEqual(TimelineCardAim.place(of: foot(nil, said: "Mine."), rowID: "gone", in: [("m1", foot("tm-bbbbbb", said: "Newer."))]), 0)
        XCTAssertNil(TimelineCardAim.place(of: target, rowID: "gone", in: [("m0", other), ("m1", foot("tm-bbbbbb", said: "Newer."))]), "another answer's")
        XCTAssertNil(TimelineCardAim.place(of: target, rowID: "gone", in: [("m1", foot(nil, said: "Newer.")), ("m2", foot(nil, said: "Newest."))]))
        XCTAssertNil(TimelineCardAim.place(of: target, rowID: "gone", in: [("m0", other)]))
        // Where the box may stand is not always where his words may go.
        XCTAssertNil(TimelineCardAim.card(of: target, rowID: "gone", in: [("m1", foot(nil, said: "Newer."))]))
    }

    func testWordsLeftUnderAnAnswerThatIsNoLongerDrawnGoIntoNoOther() {
        let from = foot("tm-aaaaaa", said: "The tiles come on Friday."), drafts = ComposerDrafts.shared
        for other in [foot("tm-bbbbbb", said: "Newer."), foot(nil, said: "Newer.")] {
            defer { drafts.clear(from.draftKey); drafts.clear(other.draftKey) }
            drafts.setDraft("And the grout?", key: from.draftKey)
            let list = TimelineCollectionController()
            list.openClockSession = "s-aim-gone"
            list.loadViewIfNeeded()
            func shows(_ id: String, _ f: TimelineCardFoot, _ generation: Int) {
                let row = TimelineRow(id: id, revision: 0, content: .threadCard(.init(part: .foot(f), threadId: tiles, title: "Kitchen tiles", word: "")), height: 60)
                list.apply(TimelineSnapshot(rows: [row], width: 390, generation: generation))
            }
            list.leftFields = [(from, "gone")]
            shows("m9", other, 1)
            list.carryLeftWords()
            XCTAssertEqual(drafts.draft(from.draftKey), "And the grout?")
            XCTAssertEqual(drafts.draft(other.draftKey), "", "answer A's words stand under B")
            XCTAssertEqual(list.leftFields.count, 1, "they wait for their card")
        }
    }

    func testAPlaceUsedAgainForAnotherReplyIsNotIts() {
        // Rows are numbered by their place: an older page moves what "m1" is.
        let target = foot("tm-aaaaaa", said: "The tiles come on Friday.")
        XCTAssertEqual(TimelineCardAim.place(of: target, rowID: "m1", in: [
            ("m1", foot("tm-bbbbbb", said: "An older one.")), ("m5", foot("tm-aaaaaa", said: "The tiles come on Friday.")),
        ]), 1)
    }

    func testTheOpenBoxKeepsItsTargetAsItsCardChanges() {
        let target = foot("tm-aaaaaa", said: "The tiles come on Friday.")
        let field = TimelineCardField(target: target, rowID: "m1", height: 60, view: AnyView(EmptyView())) {}
        let now = foot("tm-bbbbbb", said: "Which tiles?", takesWords: false)
        field.stands(over: now, rowID: "m9") { AnyView(EmptyView()) }
        XCTAssertEqual(field.target, target)
        XCTAssertEqual(field.drawn, now)
        XCTAssertEqual(field.rowID, "m9")
        field.leaves()
    }

    // MARK: - What it names

    func testASendNamesTheAnswerHeTouched() {
        let touched = foot("tm-aaaaaa", said: "The tiles come on Friday.")
        XCTAssertEqual(TimelineCardAim.answer(of: touched, drawn: foot("tm-bbbbbb", said: "The tiles come on Friday.")), "tm-aaaaaa")
        // None known at his touch: the one with the very words he had before him, and no other.
        let early = foot(nil, said: "The tiles come on Friday.")
        XCTAssertEqual(TimelineCardAim.answer(of: early, drawn: foot("tm-aaaaaa", said: "The tiles come on Friday.")), "tm-aaaaaa")
        XCTAssertNil(TimelineCardAim.answer(of: early, drawn: foot("tm-bbbbbb", said: "Newer.")))
        XCTAssertNil(TimelineCardAim.answer(of: early, drawn: nil))
    }

    func testWordsInADecisionsBoxAreBegunForThatQuestion() {
        let touched = foot("tm-aaaaaa", said: "Which tiles?"), lock = OrgKeysBelow.decisionLock("Which tiles?")
        var aim = ChatCardsModel.Aim(foot: touched, answer: "tm-aaaaaa", ref: nil, cardAt: at)
        XCTAssertEqual(aim.begins, "tm-aaaaaa", "a reply is begun for the answer it stands under")
        aim.asks = .init(choice: .init(ask: "q1", words: "Which tiles?", options: []), asked: .init(id: "q1"), lock: lock)
        XCTAssertEqual(aim.begins, lock)
        XCTAssertTrue(OrgKeysBelow.answersDecision(open: aim.asks?.lock, lock: aim.begins))
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: aim.asks?.lock, lock: "tm-aaaaaa"), "words begun as a reply answer nothing")
    }

    // MARK: - His words, when his card has another draft

    func testWordsMoveToAnotherDraftOnlyWithNoSendOnItsWayAndNobodyTyping() {
        let from = foot("tm-aaaaaa", said: "The tiles come on Friday."), to = foot("tm-bbbbbb", said: "Newer.")
        XCTAssertTrue(TimelineCardAim.carries(from: from, to: to, inFlight: [], writing: []))
        XCTAssertFalse(TimelineCardAim.carries(from: from, to: to, inFlight: [from.cardKey], writing: []), "its receipt clears the draft it left from")
        XCTAssertFalse(TimelineCardAim.carries(from: from, to: to, inFlight: [], writing: [from.draftKey]))
        XCTAssertFalse(TimelineCardAim.carries(from: from, to: to, inFlight: [], writing: [to.draftKey]))
        XCTAssertFalse(TimelineCardAim.carries(from: from, to: from, inFlight: [], writing: []))
        XCTAssertTrue(TimelineCardAim.carries(from: from, to: to, inFlight: ["another thread"], writing: []))
    }

    func testWordsLeftInABoxWaitForItsSendAndThenFollowTheCard() {
        let from = foot("tm-aaaaaa", said: "The tiles come on Friday."), to = foot("tm-bbbbbb", said: "The tiles come on Friday.")
        let drafts = ComposerDrafts.shared, sends = OrgThreadFollowUpSends.shared
        defer { drafts.clear(from.draftKey); drafts.clear(to.draftKey); sends.end(from.cardKey) }
        drafts.setDraft("And the grout?", key: from.draftKey)
        XCTAssertTrue(sends.begin(from.cardKey, from: from.draftKey))
        let list = TimelineCollectionController()
        // Its first rows at once, not in slices.
        list.openClockSession = "s-aim"
        list.loadViewIfNeeded()
        let place = TimelineCardPlace(id: "c", greyed: false)
        let row = TimelineRow(id: "m1", revision: 0, content: .threadCard(.init(part: .foot(to), threadId: tiles, title: "Kitchen tiles", word: "")), height: 60, card: place)
        list.leftFields = [(from, "m1")]
        list.apply(TimelineSnapshot(rows: [row], width: 390, generation: 1))
        XCTAssertEqual(drafts.draft(from.draftKey), "And the grout?", "moved from under its send")
        XCTAssertEqual(drafts.draft(to.draftKey), "")
        sends.end(from.cardKey)
        list.carryLeftWords()
        XCTAssertEqual(drafts.draft(to.draftKey), "And the grout?")
        XCTAssertEqual(drafts.draft(from.draftKey), "")
        XCTAssertTrue(list.leftFields.isEmpty)
    }

    func testOneDraftIsSaidOnTheLastCardThatKeepsIt() {
        func row(_ id: String, _ f: TimelineCardFoot) -> TimelineRow {
            TimelineRow(id: id, revision: 0, content: .threadCard(.init(part: .foot(f), threadId: f.threadId, title: f.title, word: "")), height: 60)
        }
        let rows = [row("m1", foot(nil, said: "One.")), row("m2", foot("tm-aaaaaa", said: "Two.")), row("m3", foot(nil, said: "Three."))]
        XCTAssertEqual(TimelineCardAim.tellingOnce(rows).compactMap(\.cardFoot?.tellsDraft), [false, true, true])
    }

    // MARK: - How far a send reads

    func testASendReadsNoFurtherThanItsCard() {
        let later = "2026-12-29T09:05:00.000Z", before = "2026-12-29T08:00:00.000Z"
        // An older card, on a thread that went on: the reply's own time, not the thread's.
        XCTAssertEqual(OrgThreadsStore.earlier(ChatCardsModel.cardAt(rowAt: at, answered: at), later), at)
        // Words begun before the answer said more: as he began.
        XCTAssertEqual(OrgThreadsStore.earlier(ChatCardsModel.cardAt(rowAt: at, answered: at), before), before)
        // The server files the very answer a moment after the row's time: it is what he read.
        XCTAssertEqual(ChatCardsModel.cardAt(rowAt: at, answered: "2026-12-29T09:00:03.000Z"), "2026-12-29T09:00:03.000Z")
        // This phone's own row says nothing by its clock.
        XCTAssertEqual(ChatCardsModel.cardAt(rowAt: nil, answered: at), at)
        XCTAssertNil(ChatCardsModel.cardAt(rowAt: nil, answered: nil))
        XCTAssertEqual(OrgThreadsStore.earlier(nil, later), later)
        // Written with and without a fraction: by the time, not by the letters.
        XCTAssertEqual(OrgThreadsStore.earlier("2026-12-29T09:00:00Z", "2026-12-29T09:00:00.500Z"), "2026-12-29T09:00:00Z")
    }

    func testWhatASendCarriesIsTheCardsTimeOrWhatHeBeganOn() throws {
        let store = OrgThreadsStore(taskId: "t-aim"), key = "thread-aim-test"
        defer { ComposerDrafts.shared.clear(key) }
        let t = try thread(#""drawn_to":"2026-12-29T09:05:00.000Z""#)
        XCTAssertEqual(store.cardDrew(t, key, picked: false, cardAt: at), at)
        XCTAssertEqual(store.cardDrew(t, key, picked: false), "2026-12-29T09:05:00.000Z", "on the Threads page the whole card is before him")
        ComposerDrafts.shared.setDraft("Hm", key: key)
        ComposerDrafts.shared.begins(key, on: "2026-12-29T08:59:00.000Z")
        XCTAssertEqual(store.cardDrew(t, key, picked: false, cardAt: at), "2026-12-29T08:59:00.000Z")
    }

    func testACardOfNoAnswerNamesTheNewestBoxAndReadsNothing() throws {
        let t = try thread(#""drawn_to":"2026-12-29T09:05:00.000Z""#)
        let aim = ChatCardsModel.Aim(foot: foot(nil, said: "Nobody filed this."), answer: nil, ref: nil, cardAt: at)
        let ref = try XCTUnwrap(ChatCardsModel.ref(t, aim, in: [t]))
        XCTAssertEqual(ref, .unread("tm-bbbbbb", card: at))
        XCTAssertNil(ref.seen, "nothing of it reads as read here either")
        let named = ChatCardsModel.Aim(foot: foot("tm-aaaaaa", said: "x"), answer: "tm-aaaaaa", ref: .init(re: "tm-aaaaaa", at: at), cardAt: at)
        XCTAssertEqual(ChatCardsModel.ref(t, named, in: [t])?.re, "tm-aaaaaa", "the one he touched, a newer one or not")
    }

    private func thread(_ more: String) throws -> OrgThread {
        let json = #"{"id":"th-aa0000000001","title":"Kitchen tiles","state":"answered","shown":true,\#(more),"messages":["#
            + #"{"id":"tm-aaaaaa","at":"2026-12-29T08:50:00.000Z","text":"When?","via":"chat","answer":{"text":"On Friday.","at":"2026-12-29T09:00:00.000Z"}},"#
            + #"{"id":"tm-bbbbbb","at":"2026-12-29T09:04:00.000Z","text":"By noon?","via":"chat","answer":{"text":"By noon.","at":"2026-12-29T09:05:00.000Z"}}],"#
            + #""createdAt":"2026-12-29T08:50:00.000Z","updatedAt":"2026-12-29T09:05:00.000Z"}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    // MARK: - The names, without reading the reply on every letter

    func testTheLiveRepliesNamesAreReadAgainOnlyForACardLine() {
        var names = ChatCardNames()
        let open = "<walnut-card open=\"th-aa0000000001\"/>", end = "<walnut-card thread=\"th-aa0000000001\" state=\"answered\"/>"
        let whole = "Up front.\n\n\(open)\nThe tiles come on Friday. " + String(repeating: "More of it. ", count: 60) + "\n\(end)\nDone."
        var text = ""
        for c in whole { text.append(c); XCTAssertEqual(names.of(live: text), ChatCardPieces.threads(in: text), "at \(text.count)") }
        XCTAssertLessThan(names.reads, 140, "read for its card lines, not for each of its \(whole.count) letters")
        XCTAssertEqual(names.of(live: ""), [])
    }
}
