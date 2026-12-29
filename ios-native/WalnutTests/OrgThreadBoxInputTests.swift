import XCTest
@testable import Walnut

/// Each live box of a thread card has its own Follow up field (threads_box_input, the web's
/// `thread-card-boxes-model.ts` and the server's `thread-box-follow-up.ts`): which cards and boxes
/// draw one, what a send names, the reading rule for such a message, the prediction, the drafts,
/// the focus after a send, the "Replied" grey and the server's capability.
@MainActor
final class OrgThreadBoxInputTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    /// Two questions, each answered (two boxes); the second typed before he read the first answer.
    private func thread(state: String = "answered", closed: Bool = false, second: Bool = true) throws -> OrgThread {
        let more = second ? #", {"id":"tm-aaaa02","at":"2026-12-04T09:05:00.000Z","text":"Which lamp holds the tray?","via":"chat","readsNothing":true,"answer":{"text":"The tall one by the shed.","at":"2026-12-04T09:06:00.000Z"}}"# : ""
        let close = closed ? #","closed":{"how":"acked","at":"2026-12-04T09:10:00.000Z","by":"human"}"# : ""
        return try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"th-1","title":"Seedling light","state":"\(state)","createdAt":"2026-12-04T09:00:00.000Z","updatedAt":"2026-12-04T09:06:00.000Z"\(close),
         "messages":[{"id":"tm-aaaa01","at":"2026-12-04T09:00:00.000Z","text":"How much light do the seedlings need each day before planting out?","via":"chat",
                      "answer":{"text":"Fourteen hours under a grow lamp.","at":"2026-12-04T09:01:00.000Z"}}\(more)]}
        """.utf8))
    }

    private func boxes(_ t: OrgThread) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: now)
    }

    func testWhichCardsTakeBoxFields() throws {
        XCTAssertTrue(OrgThreadBoxes.takesBoxInput(try thread()))
        XCTAssertFalse(OrgThreadBoxes.takesBoxInput(try thread(closed: true)), "a closed card")
        XCTAssertFalse(OrgThreadBoxes.takesBoxInput(try thread(state: "needs")), "a card waiting on his decision keeps its own answer field")
        let t = try thread()
        XCTAssertTrue(OrgThreadBoxes.drawsBoxFields(t, boxes: boxes(t), on: true))
        XCTAssertFalse(OrgThreadBoxes.drawsBoxFields(t, boxes: boxes(t), on: false), "the switch off: the card's one field")
        XCTAssertFalse(OrgThreadBoxes.drawsBoxFields(t, boxes: nil, on: true), "a card drawn without boxes")
    }

    func testEveryLiveBoxDrawsAFieldAndNamesItself() throws {
        let t = try thread()
        let b = boxes(t)
        let input = OrgThreadBoxes.inputBoxes(b)
        XCTAssertEqual(input.map(\.key), b.open.map(\.key), "every open box of an answered card")
        XCTAssertEqual(input.count, 2)
        // An answer box names his last message in it and the time its Acknowledge drew.
        XCTAssertEqual(OrgThreadBoxes.ref(input[0]), .init(re: "tm-aaaa01", at: "2026-12-04T09:01:00.000Z"))
        // A box with no answer yet names his message, with no time: nothing is read.
        var waiting = try thread()
        waiting.messages[1].answer = nil
        let w = try XCTUnwrap(OrgThreadBoxes.inputBoxes(boxes(waiting)).first { $0.kind == .waiting })
        XCTAssertEqual(OrgThreadBoxes.ref(w), .init(re: "tm-aaaa02", at: nil))
        // The node's own boxes name themselves.
        XCTAssertEqual(OrgThreadBoxes.ref(.init(key: "opener", kind: .opener, messages: [], text: "Hi", at: "x"))?.re, "opener")
        XCTAssertEqual(OrgThreadBoxes.ref(.init(key: "description", kind: .update, messages: [], text: "News", at: "x"))?.re, "description")
        XCTAssertNil(OrgThreadBoxes.ref(.init(key: "h-3", kind: .update, messages: [], text: "Old", at: "x")), "a box the server cannot name draws no field")
        XCTAssertNil(OrgThreadBoxes.ref(.init(key: "tm-e101", kind: .waiting, messages: [], text: "Short", at: "x")), "an id the server's boxRefOf drops (under 6 hex) draws no field")
        XCTAssertNil(OrgThreadBoxes.ref(.init(key: "tm-ABCDEF", kind: .waiting, messages: [], text: "Upper", at: "x")), "upper-case hex is no message id there")
    }

    func testAFieldIsNamedByTheQuestionItFollows() throws {
        let b = try XCTUnwrap(OrgThreadBoxes.inputBoxes(boxes(try thread())).first)
        XCTAssertEqual(OrgThreadBoxes.questionName(b), "How much light do the seedlings need\u{2026}")
        XCTAssertEqual(OrgThreadBoxes.fieldLabel(b), "Follow up on \u{201C}How much light do the seedlings need\u{2026}\u{201D}")
        let pictures = OrgThreadBoxes.Box(key: "tm-aaaa09", kind: .waiting, messages: [], text: nil, at: "x")
        XCTAssertEqual(OrgThreadBoxes.fieldLabel(pictures), "Follow up on this question")
    }

    func testAMessageTypedInABoxReadsNothingBeforeIt() throws {
        var t = try thread()
        let m = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-aaaa03","at":"2026-12-04T09:30:00.000Z","text":"and the tap?","via":"chat","inBox":true}"#.utf8))
        XCTAssertTrue(OrgThreadEntries.typedInBox(m))
        XCTAssertFalse(OrgThreadEntries.readsWhatCameBefore(m), "a box message is no receipt for what came before it")
        let kept = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-aaaa04","at":"2026-12-04T09:31:00.000Z","text":"thanks","via":"chat","re":"tm-aaaa01"}"#.utf8))
        XCTAssertTrue(OrgThreadEntries.typedInBox(kept))
        t.messages.append(m)
        XCTAssertEqual(OrgAckStay.readBase(t), OrgAckStay.readBase(try thread()), "his own box words waiting for an answer are no news to him")
    }

    func testTheSendReadsThatBoxAloneAndNeverClosesTheCard() throws {
        let t = try thread()
        let first = OrgThreadModel.optimistic(t, .boxFollowUp(.init(id: "tm-aaaa01", at: "2026-12-04T09:01:00.000Z")), now: now)
        XCTAssertNotNil(first.messages[0].readAt, "that box reads")
        XCTAssertNil(first.messages[1].readAt, "another box keeps its Acknowledge")
        XCTAssertEqual(first.state, "answered", "the card stays for him while another box is unread")
        XCTAssertNil(first.closed)
        let one = try thread(second: false)
        let last = OrgThreadModel.optimistic(one, .boxFollowUp(.init(id: "tm-aaaa01", at: "2026-12-04T09:01:00.000Z")), now: now)
        XCTAssertNil(last.closed, "his words never close the card: his question waits")
        XCTAssertEqual(last.state, "working")
        XCTAssertEqual(OrgThreadModel.optimistic(t, .boxFollowUp(nil), now: now), t, "a box that drew no Acknowledge reads nothing")
        // Server boxFollowUpOn: a pending card with nothing left to read is the node's turn too.
        let pending = OrgThreadModel.optimistic(try thread(state: "pending", second: false), .boxFollowUp(.init(id: "tm-aaaa01", at: "2026-12-04T09:01:00.000Z")), now: now)
        XCTAssertEqual(pending.state, "working")
        XCTAssertNil(pending.closed)
        // Both boxes read before (on the web): his words from a box with no Acknowledge still hand it back.
        var read = try thread()
        read.messages[0].readAt = "2026-12-04T09:20:00.000Z"
        read.messages[1].readAt = "2026-12-04T09:20:00.000Z"
        XCTAssertEqual(OrgThreadModel.optimistic(read, .boxFollowUp(nil), now: now).state, "working")
    }

    func testABoxSendHeldByTheCompanionLeftTheBoxButReadsNothing() {
        XCTAssertTrue(OrgThreadsStore.FollowUpOutcome.taken.went)
        XCTAssertTrue(OrgThreadsStore.FollowUpOutcome.queued.went, "held for the Mac: his words left the box")
        XCTAssertFalse(OrgThreadsStore.FollowUpOutcome.notSent(nil).went)
    }

    func testEachBoxKeepsItsOwnDraftAndTheCardsWordsMoveIntoTheNewestOnce() {
        let card = "thread-follow-up:test-\(UUID().uuidString)/th-1"
        let into = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-aaaa02")
        XCTAssertEqual(into, "\(card):box:tm-aaaa02")
        XCTAssertEqual(OrgThreadFollowUpDraft.boxKey(nodeId: "n", threadId: "th-1", box: "opener"),
                       OrgThreadFollowUpDraft.key(nodeId: "n", threadId: "th-1") + ":box:opener")
        let drafts = ComposerDrafts.shared
        defer { drafts.clear(card); drafts.clear(into) }
        drafts.setDraft("water at dawn", key: card)
        OrgThreadFollowUpDraft.carry(card: card, into: into)
        XCTAssertEqual(drafts.draft(into), "water at dawn")
        XCTAssertEqual(drafts.draft(card), "", "the card's words show once")
        // The box holds words of its own: the card's stay where they are.
        drafts.setDraft("and at dusk", key: card)
        OrgThreadFollowUpDraft.carry(card: card, into: into)
        XCTAssertEqual(drafts.draft(into), "water at dawn")
        XCTAssertEqual(drafts.draft(card), "and at dusk")
    }

    func testWordsOfAFieldNoLongerDrawnMoveToTheNewestNeverOverItsOwn() {
        let card = "thread-follow-up:test-\(UUID().uuidString)/th-1"
        let gone = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-aaaa01"), newest = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-aaaa02")
        let drafts = ComposerDrafts.shared
        defer { drafts.clear(card); drafts.clear(gone); drafts.clear(newest) }
        drafts.setDraft("half a question", key: gone)
        drafts.setDraft("and this", key: newest)
        OrgThreadFollowUpDraft.rehome([gone], into: newest)
        XCTAssertEqual(drafts.draft(newest), "and this\nhalf a question")
        XCTAssertEqual(drafts.draft(gone), "")
    }

    /// What came while he typed is not read by his words: they keep how far the card went as he began them, wherever they move.
    func testHisWordsKeepHowFarTheCardWentAsHeBegan() {
        let card = "thread-follow-up:test-\(UUID().uuidString)/th-1", under = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-1"), drafts = ComposerDrafts.shared
        defer { for k in [card, under] { drafts.clear(k) } }
        drafts.setDraft("oil", key: under)
        drafts.begins(under, on: "09:10")
        drafts.setDraft("oil it", key: under)
        drafts.begins(under, on: "09:20")
        XCTAssertEqual(drafts.begun(under), "09:10")
        OrgThreadFollowUpDraft.rehome([under], into: card)
        XCTAssertEqual(drafts.begun(card), "09:10")
        XCTAssertNil(drafts.begun(under))
        drafts.begins(card, on: "09:30", anew: true)
        XCTAssertEqual(drafts.begun(card), "09:30", "the next words, while the ones before are on their way")
        drafts.setDraft("", key: card)
        XCTAssertNil(drafts.begun(card), "begun again, he has what stands there then")

        let ref = OrgThreadBoxes.Ref(re: "tm-1", at: "2026-12-23T09:20:00.000Z")
        XCTAssertNil(ref.seen(upTo: "2026-12-23T09:10:00.000Z", on: nil), "it said more after he began")
        XCTAssertEqual(ref.seen(upTo: "2026-12-23T09:20:00.000Z", on: nil), ref.seen)
        XCTAssertEqual(ref.seen(upTo: nil, on: nil), ref.seen)
    }

    /// Written under a question, then out of sight once it was answered, and under the next question as if for it (2026-12-24).
    func testWordsUnderAQuestionThatIsOverGoToTheCardsFieldNeverToTheNextQuestion() {
        let card = "thread-follow-up:test-\(UUID().uuidString)/th-1", under = OrgThreadFollowUpDraft.boxKey(card: card, box: OrgThreadBoxes.decisionKey)
        let first = OrgKeysBelow.decisionLock("Which stain?"), next = OrgKeysBelow.decisionLock("One can or two?")
        let drafts = ComposerDrafts.shared
        defer { for k in [card, under] { drafts.clear(k); OrgThreadFollowUpDraft.setLock(nil, card: k) } }
        drafts.setDraft("call me first", key: under)
        OrgThreadFollowUpDraft.setLock(first, card: under)
        OrgThreadFollowUpDraft.rehomeAnswer(card: card, open: first)
        XCTAssertEqual(drafts.draft(under), "call me first", "still asked: they stay under it")
        OrgThreadFollowUpDraft.setLock(OrgThreadFollowUpDraft.afterChoice(first), card: under)
        OrgThreadFollowUpDraft.rehomeAnswer(card: card, open: first)
        XCTAssertEqual(drafts.draft(under), "call me first", "written after his choice, while the list still asks: they stay too")
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: first, lock: OrgThreadFollowUpDraft.lock(card: under)), "they answer nothing")
        OrgThreadFollowUpDraft.setLock(first, card: under)
        for open in [nil, next] {
            OrgThreadFollowUpDraft.rehomeAnswer(card: card, open: open)
            XCTAssertEqual(drafts.draft(card), "call me first")
            XCTAssertEqual(drafts.draft(under), "")
            XCTAssertNil(OrgThreadFollowUpDraft.lock(card: under))
            XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: card), first, "never the next question's answer")
            drafts.setDraft("call me first", key: under)
            OrgThreadFollowUpDraft.setLock(first, card: under)
            drafts.clear(card)
        }
        drafts.setDraft("for the newest", key: card)
        OrgThreadFollowUpDraft.setLock("tm-aaaa02", card: card)
        OrgThreadFollowUpDraft.rehomeAnswer(card: card, open: nil)
        XCTAssertEqual(drafts.draft(card), "for the newest\ncall me first", "after his own words there, which keep their target")
        XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: card), "tm-aaaa02")
    }

    func testTheFocusAfterASendGoesToHisNewQuestionsBoxElseHisOwnElseNowhere() {
        XCTAssertEqual(OrgThreadBoxes.fieldAfterWords(["tm-aaaa01", "tm-aaaa02", "tm-aaaa03"], before: ["tm-aaaa01", "tm-aaaa02"], typed: "tm-aaaa01"), "tm-aaaa03")
        XCTAssertEqual(OrgThreadBoxes.fieldAfterWords(["tm-aaaa01", "tm-aaaa02"], before: ["tm-aaaa01", "tm-aaaa02"], typed: "tm-aaaa02"), "tm-aaaa02", "his words joined its waiting question")
        XCTAssertNil(OrgThreadBoxes.fieldAfterWords(["tm-aaaa02"], before: ["tm-aaaa01", "tm-aaaa02"], typed: "tm-aaaa01"), "never another box's field")
    }

    func testABoxHisWordsReadSaysReplied() throws {
        let t = try thread()
        var s = OrgAckStay.Stays()
        let k = try XCTUnwrap(s.pressBoxes(t, ids: ["tm-aaaa01"], followed: true, at: now))
        XCTAssertEqual(s.followedBoxes(t.id), ["tm-aaaa01"])
        // Not sent: its grey goes, and the box is no "Replied" any more.
        s.refuse(t.id, boxes: ["tm-aaaa01"], press: k)
        XCTAssertTrue(s.isEmpty)
        // His Acknowledge of a box says "Acknowledged" even after a Follow up greyed another.
        s.pressBoxes(t, ids: ["tm-aaaa01"], followed: true, at: now)
        s.pressBoxes(t, ids: ["tm-aaaa02"], at: now)
        XCTAssertEqual(s.followedBoxes(t.id), ["tm-aaaa01"])
        XCTAssertEqual(s.greyedBoxes(t.id), ["tm-aaaa01", "tm-aaaa02"])
        // His Acknowledge of the whole card afterwards: what it reads says "Acknowledged" again.
        s.press(t, read: ["tm-aaaa01", "tm-aaaa02"], at: now)
        XCTAssertTrue(s.stays[t.id]?.followed.isEmpty == true)
    }

    func testWordsFromTheLastUnreadBoxGreyThatBoxAloneAndTheCardKeepsItsPlaceTillTheTimer() throws {
        let t = try thread(second: false)
        var s = OrgAckStay.Stays()
        let k = try XCTUnwrap(s.pressFollowed(t, id: "tm-aaaa01", place: "open", last: true, at: now))
        XCTAssertFalse(s.greyed(t.id), "his words are no Acknowledge of the card: never greyed whole")
        XCTAssertEqual(s.followedBoxes(t.id), ["tm-aaaa01"], "the box he typed in says Replied")
        // The server made it the node's turn (Working): drawn live, in the place it had at his words.
        var live = try thread(state: "working", second: false)
        live.group = "working"
        live.shown = false
        live.counted = false
        live.updatedAt = "2026-12-04T10:00:00.000Z"
        s.landed(t.id, press: k, live: live, place: "working")
        XCTAssertFalse(s.greyed(t.id), "its move is what his words did: still no whole grey")
        let drawn = try XCTUnwrap(s.drawn([live]).first)
        XCTAssertEqual(drawn.state, "answered")
        XCTAssertNil(drawn.group)
        XCTAssertNil(drawn.shown, "out of his view by the server's word: drawn in it as at his words")
        XCTAssertEqual(drawn.updatedAt, t.updatedAt, "nor first in its group by its newest change")
        XCTAssertEqual(OrgAckStay.place(t.id, in: OrgThreadModel.sections(s.drawn([live]), now: now)), OrgAckStay.place(t.id, in: OrgThreadModel.sections([t], now: now)),
                       "the card stands where it stood")
        // Listed for him before the server filed his words, nothing new to read: it stays.
        live.shown = true
        s.settle([live])
        XCTAssertNotNil(s.stays[t.id])
        XCTAssertEqual(s.releasedIDs, [t.id], "it leaves its place with the timer, with the greyed cards")
        // Something new for him on it: his again, at once.
        live.replyAt = "2026-12-04T10:00:00.000Z"
        s.settle([live])
        XCTAssertNil(s.stays[t.id])
    }

    func testACardTheServerMovesAfterHisWordsFromABoxKeepsItsPlaceNeverGreyedWhole() throws {
        let t = try thread()
        var s = OrgAckStay.Stays()
        // The phone thought another box was left; the server owed him nothing more and moved it.
        let k = try XCTUnwrap(s.pressFollowed(t, id: "tm-aaaa01", place: "open", last: false, at: now))
        var live = try thread(state: "working")
        live.group = "working"
        s.landed(t.id, press: k, live: live, place: "working")
        XCTAssertFalse(s.greyed(t.id), "his words are never an Acknowledge of the card")
        XCTAssertEqual(s.releasedIDs, [t.id], "kept in its place till the timer")
        XCTAssertEqual(s.drawn([live]).first?.state, "answered")
    }

    func testWordsFromABoxThatIsNotTheLastKeepNoPlace() throws {
        let t = try thread()
        var s = OrgAckStay.Stays()
        s.pressFollowed(t, id: "tm-aaaa01", place: "open", last: false, at: now)
        XCTAssertFalse(s.greyed(t.id))
        XCTAssertTrue(s.releasedIDs.isEmpty, "only its box leaves at the timer")
        XCTAssertEqual(s.greyedBoxKeys, ["th-1\ntm-aaaa01"])
    }

    func testARefusalSaysWhyOnlyInItsOwnNotSentWords() {
        let updating = APIError.server(status: 409, code: "host_updating", message: "Not sent: Mac is updating Walnut. Try again in a minute.", serverHash: nil, serverContent: nil)
        XCTAssertEqual(OrgThreadsStore.notSentWords(updating), "Not sent: Mac is updating Walnut. Try again in a minute.")
        let other = APIError.server(status: 500, code: "internal", message: "boom", serverHash: nil, serverContent: nil)
        XCTAssertNil(OrgThreadsStore.notSentWords(other), "any other failure: the plain line")
        XCTAssertNil(OrgThreadsStore.notSentWords(URLError(.timedOut)))
    }

    func testABoxIsNamedOnlyToAServerThatSaysItTakesOneNow() async throws {
        let suite = "box-input-caps-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var caps: [String]? = ["thread-box-v1"]
        let settings = ServerClientSettings(
            defaults: defaults,
            fetch: {
                guard let c = caps else { throw URLError(.timedOut) }
                return .init(showWalnutAdditions: false, experimental: [:], sendCapabilities: c)
            },
            currentServer: { "http://a.example" }, writeHiddenLines: { _ in })
        XCTAssertFalse(settings.takesBox, "not asked yet: no")
        await settings.refresh()
        XCTAssertTrue(settings.takesBox)
        caps = nil
        await settings.refresh()
        XCTAssertFalse(settings.takesBox, "a failed ask is a no")
        caps = []
        await settings.refresh()
        XCTAssertFalse(settings.takesBox, "an older server")
        // Never kept across launches.
        caps = ["thread-box-v1"]
        await settings.refresh()
        let relaunched = ServerClientSettings(defaults: defaults, fetch: { throw URLError(.timedOut) },
                                              currentServer: { "http://a.example" }, writeHiddenLines: { _ in })
        XCTAssertFalse(relaunched.takesBox)
    }
}
