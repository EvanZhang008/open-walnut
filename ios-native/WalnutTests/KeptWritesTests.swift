import XCTest
@testable import Walnut

/// What he presses or writes on a thread card while Walnut is away is on this phone until the server took it (`KeptWrites`):
/// the app may end, and it still goes once Walnut is back, once, or he is told why not. 2026-12-29: four presses waited 50
/// minutes in the app's memory, where iOS ending the app would have lost them.
@MainActor
final class KeptWritesTests: XCTestCase {
    private let node = "node-kept", id = "th-kept01"
    private let away = APIError.server(status: 503, code: "primary_unreachable", message: "x", serverHash: nil, serverContent: nil)
    private let offline = APIError.network(underlying: NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet))

    override func setUp() async throws {
        KeptWrites.eraseAll()
        OrgThreadFollowUpDraft.setLock(nil, card: OrgThreadFollowUpDraft.key(nodeId: node, threadId: id))
    }

    /// `oneCard`: as the server marks a question whose one card asks it, with its choices on it.
    private func thread(oneCard: Bool = false) throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Seedling light","state":"needs","one_card":\(oneCard),"ask":"Which lamp?","askId":"ak-lamp01","createdAt":"2026-12-29T09:00:00.000Z",
         "updatedAt":"2026-12-29T09:06:00.000Z","options":[{"id":"o1","label":"The tall one"},{"id":"o2","label":"The short one"}],
         "messages":[{"id":"tm-1","at":"2026-12-29T09:00:00.000Z","text":"More light?","via":"chat","answer":{"text":"A grow lamp.","at":"2026-12-29T09:01:00.000Z"}}]}
        """.utf8))
    }

    /// One run of the app: its store, and what the server heard from it.
    private final class Run {
        var error: Error?
        var ids: [String] = []
        var edits: [OrgThreadEdit] = []
        var words: [KeptWrites.Words] = []
        var pictures: [[ImagePayload]] = []
        var undone: [OrgThread.Undoable] = []
        var agos: [Int?] = []
        var answer = OrgThreadWriteAnswer()
        var tries = 0
        /// A request that is out for a while.
        var holds: (() async -> Void)?
        /// The thread as the server holds it by now, and as its list has it.
        var now: OrgThread?
        var listed: OrgThread?
        var store: OrgThreadsStore!
        func hears() throws { tries += 1; if let error { throw error }; ids.append(KeptWrites.trying?.opId ?? "none"); agos.append(KeptWrites.trying?.ago) }
    }
    private func run(_ error: Error?, _ thread: OrgThread? = nil) throws -> Run {
        let r = Run(), t = try thread ?? self.thread()
        r.error = error
        r.store = OrgThreadsStore(taskId: node, threads: [t], cache: nil,
                                  read: { OrgThreadsRead(threads: [r.listed ?? t], shownCount: 1, closedCount: 0) },
                                  answered: { _, edit in await r.holds?(); try r.hears(); r.edits.append(edit); return r.answer })
        r.store.readOne = { _, _ in if r.now == nil, let e = r.error { throw e }; return r.now ?? t }
        r.store.post = { _, words, pictures in
            try r.hears(); r.words.append(words); r.pictures.append(pictures)
            return .init(messageId: words.messageId, queued: false)
        }
        r.store.takeBack = { _, _, change, _ in try r.hears(); r.undone.append(change) }
        return r
    }
    private func until(_ what: String, _ holds: () -> Bool) async {
        for _ in 0..<400 where !holds() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds(), what)
    }

    /// Every way he can change a card. A new one does not compile here until it is in the list.
    private var edits: [OrgThreadEdit] {
        let all: [OrgThreadEdit] = [
            .acknowledge, .reopen, .snooze(OrgThreadModel.stamp(Date().addingTimeInterval(3_600))), .snoozeReply("rp-1", OrgThreadModel.stamp(Date().addingTimeInterval(3_600))),
            .watch(true), .watchAt("2026-12-29T10:00:00.000Z"), .watchSeen, .describe("Which lamp the seedlings get."), .ackAnswer(id: "tm-1", at: "2026-12-29T09:01:00.000Z"),
            .ackHeld(id: "tm-1", at: "2026-12-29T09:01:00.000Z"), .ackAnswers([.init(id: "tm-1", at: "2026-12-29T09:01:00.000Z")]),
            .unack(at: "2026-12-29T09:10:00.000Z", boxes: ["tm-1"]),
        ]
        for e in all {
            switch e {
            case .acknowledge, .reopen, .snooze, .snoozeReply, .watch, .watchAt, .watchSeen, .describe, .ackAnswer, .ackHeld, .ackAnswers, .unack: break
            }
        }
        return all
    }

    func testEveryPressOutlivesTheAppAndGoesOnceWalnutIsBack() async throws {
        let change = OrgThread.Undoable(kind: "merge", at: "2026-12-29T09:05:00.000Z", by: "ai", title: "Lamp stand")
        let presses: [(name: String, press: (OrgThreadsStore) async -> Void, edit: OrgThreadEdit?)] = try edits.map { e in
            ("\(e)", { [id] store in
                if case .unack(let at, let boxes) = e { _ = await store.undo(id, at: at, boxes: boxes) } else { _ = await store.edit(id, e) }
            }, e)
        } + [("undoChange", { [t = try thread()] store in _ = await store.undoChange(t, change) {} }, nil)]
        for one in presses {
            KeptWrites.eraseAll()
            let first = try run(offline)
            let press = Task { await one.press(first.store) }
            await until("\(one.name) is not on disk") { KeptWrites.all().count == 1 }
            let kept = try XCTUnwrap(KeptWrites.all().first)
            KeptWrites.endRun()
            await press.value
            XCTAssertEqual(KeptWrites.all(), [kept], "\(one.name) went with the app")

            // The next run: still away, then back.
            let next = try run(away)
            let left = KeptWrites.left()
            XCTAssertEqual(left, [kept], one.name)
            let going = Task { await next.store.resume(left[0]) }
            await until("\(one.name): its card does not say that it waits") { next.store.waiting[self.id] == [kept.id] }
            XCTAssertNil(next.store.refusedThreadId, one.name)
            next.error = nil
            KeptWrites.wake()
            await going.value
            XCTAssertEqual(next.ids, [kept.id], "\(one.name): not once, or not under its own id")
            XCTAssertEqual(next.edits, one.edit.map { [$0] } ?? [])
            XCTAssertEqual(next.undone, one.edit == nil ? [change] : [])
            XCTAssertGreaterThan(next.agos.compactMap { $0 }.first ?? 0, 0, "\(one.name): it does not say how long ago he pressed")
            XCTAssertEqual(KeptWrites.all(), [], "\(one.name) is kept though the server has it")
            XCTAssertNil(next.store.waiting[id], "\(one.name): its card still says it waits")
        }
    }

    func testWhatHeWritesOutlivesTheAppAndGoesOnceWalnutIsBack() async throws {
        let box = OrgThreadBoxes.Ref(re: "tm-1", at: "2026-12-29T09:01:00.000Z")
        let picture = SelectedImage(jpegData: Data([1, 2, 3]), thumbnail: UIImage())
        let cards = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), under = OrgThreadFollowUpDraft.boxKey(card: cards, box: "tm-1")
        let ways: [(name: String, field: String?, words: String, send: (OrgThreadsStore) async -> OrgThreadsStore.FollowUpOutcome)] = [
            ("words to the thread", cards, "The tall one, but later", { [id] in await $0.followUp(id, sessionId: "s", text: "The tall one, but later") }),
            ("words and a picture", cards, "Like this", { [id] in await $0.followUp(id, sessionId: "s", text: "Like this", images: [picture]) }),
            ("an option", nil, "The tall one", { [id] in await $0.followUp(id, sessionId: "s", text: "The tall one", asMessage: false, press: .init(ask: "ak-lamp01", pick: "The tall one")) }),
            ("a reply", under, "How tall?", { [id] in await $0.followUpBox(id, sessionId: "s", box: box, draftKey: under, text: "How tall?") }),
        ]
        for one in ways {
            KeptWrites.eraseAll()
            if let key = one.field { ComposerDrafts.shared.setDraft(one.words, key: key) }
            defer { if let key = one.field { ComposerDrafts.shared.clear(key) } }
            let first = try run(offline)
            let press = Task { await one.send(first.store) }
            await until("\(one.name): not on disk") { KeptWrites.all().count == 1 }
            let kept = try XCTUnwrap(KeptWrites.all().first)
            guard case .words(let words) = kept.what else { return XCTFail("\(one.name): \(kept.what)") }
            XCTAssertEqual(words.text, one.words)
            KeptWrites.endRun()
            _ = await press.value
            // The app ended before the words had left their field.
            if let key = one.field { ComposerDrafts.shared.setDraft(one.words, key: key) }

            let next = try run(away)
            let going = Task { for w in KeptWrites.left() { await next.store.resume(w) } }
            await until("\(one.name): its card does not say that it waits") { next.store.waiting[self.id] != nil }
            if let key = one.field {
                XCTAssertEqual(ComposerDrafts.shared.draft(key), "", "\(one.name): in the field and on their way at once")
                XCTAssertEqual(next.store.sent(on: try thread()).map(\.stage), [.held], "\(one.name): not on the card")
            } else {
                XCTAssertNotEqual(next.store.threads?.first?.state, "needs", "his choice is asked of him again")
            }
            next.error = nil
            KeptWrites.wake()
            await going.value
            XCTAssertEqual(next.words, [words], "\(one.name): not once, or not as he wrote them")
            XCTAssertEqual(next.pictures.map(\.count), [one.name.contains("picture") ? 1 : 0])
            XCTAssertEqual(next.ids, [kept.id])
            XCTAssertEqual(KeptWrites.all(), [], one.name)
        }
    }

    /// The run ends at the very moment they are on disk, before their first try began: that try, once its turn comes, takes nothing
    /// off the disk.
    func testWhatEndsBetweenTheDiskAndTheFirstTryIsKept() async throws {
        for picture in [false, true] {
            KeptWrites.eraseAll()
            let r = try run(away)
            let press = Task {
                await r.store.followUp(id, sessionId: "s", text: "First", images: picture ? [SelectedImage(jpegData: Data([1, 2, 3]), thumbnail: UIImage())] : [])
            }
            // In turns with the send, so this comes right after the write: the try it starts is behind it.
            while KeptWrites.all().isEmpty { await Task.yield() }
            XCTAssertEqual(r.tries, 0)
            let kept = KeptWrites.all()
            KeptWrites.endRun()
            _ = await press.value
            XCTAssertEqual(r.tries, 0, "it went after its run had ended")
            XCTAssertEqual(KeptWrites.all(), kept, "the ended run took it off the disk")
            let next = try run(nil)
            for w in KeptWrites.left() { await next.store.resume(w) }
            XCTAssertEqual(next.words.map(\.text), ["First"])
            XCTAssertEqual(next.pictures.map(\.count), [picture ? 1 : 0])
        }
    }

    /// A press he can still take back holds its own send alone: other words go at once, though they read the same and stand in the same
    /// field, and its Undo leaves them sent.
    func testWordsBesideAPressHeldForItsUndoAreSentAndStay() async throws {
        let r = try run(nil), acks = OrgDecisionAcks.shared, cards = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), under = OrgThreadFollowUpDraft.boxKey(card: cards, box: "tm-1")
        let box = OrgThreadBoxes.Ref(re: "tm-1", at: "2026-12-29T09:01:00.000Z"), key = "card test\n\(UUID().uuidString)"
        defer { ComposerDrafts.shared.clear(under); acks.undo(key) }
        for words in ["words one", "words two"] {
            let held = r.store.sendWords(id, sessionId: "s", "words one", pictures: [], box: box, press: nil, question: nil, typedIn: under, typed: "words one", asMessage: true, drew: nil)
            acks.press(key, .init(on: nil, node: node, thread: id, words: { _ in held }, send: { _ in XCTFail("he took it back") }))
            XCTAssertEqual(KeptWrites.all().count, 1)
            r.words = []
            let went = await r.store.followUpBox(id, sessionId: "s", box: box, draftKey: under, text: words)
            XCTAssertEqual(went, .taken)
            XCTAssertEqual(r.words.map(\.text), [words], "said to be sent, and it was")
            XCTAssertEqual(acks.stages[key], .undoable, "nothing it did took the press with it")
            XCTAssertTrue(acks.undo(key))
            XCTAssertEqual(r.words.map(\.text), [words])
            XCTAssertEqual(KeptWrites.all(), [])
        }
    }

    /// Walnut away while the app runs: his words leave the field at once and stand on the card, the next ones go after them.
    func testHisWordsLeaveTheFieldAndGoInTheirOrder() async throws {
        let r = try run(away)
        let one = await r.store.followUp(id, sessionId: "s", text: "First")
        XCTAssertEqual(one, .queued)
        XCTAssertNil(r.store.busyThreadId, "the card takes nothing more till Walnut is back")
        let two = await r.store.followUp(id, sessionId: "s", text: "Second")
        XCTAssertEqual(two, .queued)
        XCTAssertEqual(r.store.sent(on: try thread()).map(\.stage), [.held, .held])
        XCTAssertEqual(r.store.waiting[id]?.count, 2)
        r.error = nil
        KeptWrites.wake()
        await until("they did not go") { r.words.count == 2 }
        XCTAssertEqual(r.words.map(\.text), ["First", "Second"])
        await until("the card still says they wait") { r.store.waiting[self.id] == nil }
        XCTAssertEqual(r.store.sent(on: try thread()).filter(\.held), [])
    }

    /// Back, Walnut refuses them: they are in his field again, and the card says why.
    func testWordsRefusedLateComeBackToTheirField() async throws {
        let key = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id)
        defer { ComposerDrafts.shared.clear(key) }
        ComposerDrafts.shared.setDraft("The tall one", key: key)
        ComposerDrafts.shared.sends(key) { ComposerDrafts.shared.setDraft("", key: key) }
        let r = try run(away)
        var ungreyed = 0
        let went = await r.store.followUp(id, sessionId: "s", text: "The tall one", press: .init(ask: "ak-lamp01"), later: { if !$0.went { ungreyed += 1 } })
        XCTAssertEqual(went, .queued)
        XCTAssertEqual(ComposerDrafts.shared.draft(key), "")
        ComposerDrafts.shared.setDraft("Another thing", key: key)
        r.error = APIError.server(status: 409, code: "session_gone", message: "Not sent: the chat is over.", serverHash: nil, serverContent: nil)
        KeptWrites.wake()
        await until("the card says nothing") { r.store.refusedThreadId == self.id }
        XCTAssertEqual(r.store.refusedWhy, "Not sent: the chat is over.")
        XCTAssertEqual(ComposerDrafts.shared.draft(key), "The tall one\n\nAnother thing")
        XCTAssertEqual(ComposerDrafts.shared.returnNote(key), "Not sent: the chat is over.")
        XCTAssertEqual(r.store.sent(on: try thread()), [])
        await until("the choice stays greyed") { ungreyed == 1 }
        XCTAssertEqual(KeptWrites.all(), [])
    }

    /// A letter has them on record and could not hand them on: sent again from their field, they are the same reply, never a second one.
    func testWordsALetterCouldNotHandOnAreTheSameReplyTheNextTime() async throws {
        let key = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id)
        defer { ComposerDrafts.shared.clear(key) }
        let r = try run(away)
        let went = await r.store.followUp(id, sessionId: "s", text: "The tall one")
        XCTAssertEqual(went, .queued)
        let first = try XCTUnwrap(KeptWrites.all().first?.words?.messageId)
        r.error = OrgThreadHeld.notHandedOn
        KeptWrites.wake()
        await until("the card says nothing") { r.store.refusedThreadId == self.id }
        XCTAssertEqual(ComposerDrafts.shared.draft(key), "The tall one")
        r.error = nil
        let again = await r.store.followUp(id, sessionId: "s", text: "The tall one")
        XCTAssertEqual(again, .taken)
        XCTAssertEqual(r.words.map(\.messageId), [first])
    }

    /// An option pressed on the card in the chat waits here as on the Threads page: its card says so, and asks again when Walnut,
    /// back, refuses it.
    func testAChoiceOnAChatCardSaysThatItWaitsTillWalnutIsBack() async throws {
        for refused in [false, true] {
            let r = try run(away, try thread(oneCard: true)), m = ChatCardsModel(taskId: node, sessionId: "s", threads: r.store)
            let fact = try XCTUnwrap(ChatCardsModel.facts([id], in: r.store.threads ?? [], byReply: false, now: Date())[id])
            let answer = try XCTUnwrap(fact.answers.first { $0.choice != nil }, "it asks nothing"), key = TimelineCards.foldKey(id, answer.key)
            m.choose(TimelineCardOptions(threadId: id, foldKey: key, cardKey: OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), rowAt: "2026-12-29T09:01:00.000Z",
                                         choice: answer.choice!), answer.choice!.options[1])
            await until("its card says nothing") { m.notes[key] == ChatCardsModel.queued }
            XCTAssertEqual(KeptWrites.all().count, 1)
            XCTAssertEqual(m.picks[id]?.choice.picked, "o2")
            r.error = refused ? APIError.server(status: 409, code: "session_gone", message: "Not sent: the chat is over.", serverHash: nil, serverContent: nil) : nil
            KeptWrites.wake()
            await until("its card still says that it waits") { m.notes[key] != ChatCardsModel.queued }
            XCTAssertEqual(m.notes[key], refused ? ChatCardsModel.choiceRefused : nil)
            XCTAssertEqual(m.picks[id]?.choice.picked, refused ? nil : "o2")
            XCTAssertEqual(r.words.count, refused ? 0 : 1)
        }
    }

    /// An Acknowledge on that card too.
    func testAnAcknowledgeOnAChatCardSaysThatItWaits() async throws {
        let r = try run(away, try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Seedling light","state":"done","shown":true,"createdAt":"2026-12-29T09:00:00.000Z","updatedAt":"2026-12-29T09:06:00.000Z",
         "messages":[{"id":"tm-1","at":"2026-12-29T09:00:00.000Z","text":"More light?","via":"chat","answer":{"text":"A grow lamp.","at":"2026-12-29T09:01:00.000Z"}}]}
        """.utf8))), m = ChatCardsModel(taskId: node, sessionId: "s", threads: r.store)
        let fact = try XCTUnwrap(ChatCardsModel.facts([id], in: r.store.threads ?? [], byReply: false, now: Date())[id])
        let answer = try XCTUnwrap(fact.answers.first { $0.ackAt != nil }, "nothing to acknowledge")
        let foot = TimelineCardFoot(card: "c", threadId: id, title: "Seedling light", answer: answer.key, line: "9:01", draftKey: "d", cardKey: "k", said: answer.words,
                                    rowAt: answer.ackAt, asks: nil, key: .none, takesWords: true, stacked: false)
        let press = Task { await m.acknowledge(foot, at: answer.ackAt!) }
        await until("its card says nothing") { m.notes[foot.foldKey] == KeptWrites.waitingWords }
        r.error = nil
        KeptWrites.wake()
        await press.value
        XCTAssertNil(m.notes[foot.foldKey])
        XCTAssertEqual(r.edits.count, 1)
    }

    /// Of two presses that set the same thing only the newer goes; one that came too late says so.
    func testAnOlderPressNeverGoesOverANewerOneAndASnoozeThatPassedIsNotSent() async throws {
        let later = OrgThreadModel.stamp(Date().addingTimeInterval(3_600))
        _ = KeptWrites.keep(node: node, thread: id, .edit(.acknowledge, saw: nil))
        _ = KeptWrites.keep(node: node, thread: id, .edit(.watch(true), saw: nil))
        let newer = KeptWrites.keep(node: node, thread: id, .edit(.snooze(later), saw: nil))
        KeptWrites.endRun()
        XCTAssertEqual(KeptWrites.left().map(\.what), [.edit(.watch(true), saw: nil), newer.what])

        KeptWrites.eraseAll()
        let r = try run(nil)
        _ = KeptWrites.keep(node: node, thread: id, .edit(.snooze("2026-12-29T09:00:00.000Z"), saw: nil), over: WalnutTask.parseISO("2026-12-29T09:00:00.000Z"))
        KeptWrites.endRun()
        for w in KeptWrites.left() { await r.store.resume(w) }
        XCTAssertEqual(r.edits, [])
        XCTAssertEqual(r.store.refusedWhy, KeptWrites.overWords)
        XCTAssertEqual(KeptWrites.all(), [])
    }

    /// One a restart cut halfway goes again under a new id; a server that fails is not asked for ever; one entry a newer app
    /// wrote takes no other with it.
    func testWhatEndsAWrite() async throws {
        let r = try run(APIError.server(status: 409, code: "op_cut_by_restart", message: "x", serverHash: nil, serverContent: nil))
        r.store.pause = { [weak r] _ in r?.error = nil }
        let ok = await r.store.edit(id, .watch(true))
        XCTAssertTrue(ok)
        XCTAssertEqual(r.edits, [.watch(true)])

        r.store.pause = { _ in }
        r.error = APIError.server(status: 500, code: "http_error", message: "x", serverHash: nil, serverContent: nil)
        let refused = await r.store.edit(id, .watch(false))
        XCTAssertFalse(refused)
        XCTAssertEqual(KeptWrites.all(), [])

        let w = KeptWrites.keep(node: node, thread: id, .edit(.reopen, saw: nil))
        let mine = try XCTUnwrap(DurableStore.load([String].self, key: KeptWrites.storeKey)?.first)
        let newer = mine.replacingOccurrences(of: "\"reopen\"", with: "\"fold\"")
        XCTAssertNotEqual(newer, mine)
        DurableStore.save([newer, mine], key: KeptWrites.storeKey)
        XCTAssertEqual(KeptWrites.all(), [w])
        KeptWrites.drop(w.id)
        XCTAssertEqual(DurableStore.load([String].self, key: KeptWrites.storeKey), [newer], "a write only a newer app reads is lost")
        DurableStore.remove(key: KeptWrites.storeKey)
    }

    /// He pressed Undo on an Acknowledge the server had not answered, and the app ended: it is taken back once it was answered.
    func testAnUndoPressedBeforeTheAnswerOutlivesTheApp() async throws {
        let ack = OrgThreadEdit.ackAnswers([.init(id: "tm-1", at: "2026-12-29T09:01:00.000Z")])
        let first = try run(away)
        let press = Task { await first.store.edit(id, ack) }
        await until("not on disk") { KeptWrites.all().count == 1 }
        first.store.undoesLater(id, box: "tm-1")
        KeptWrites.endRun()
        _ = await press.value
        let next = try run(nil)
        next.answer = OrgThreadWriteAnswer(ackUndo: [.init(at: "2026-12-29T09:20:00.000Z", boxes: ["tm-1"])])
        for w in KeptWrites.left() { await next.store.resume(w) }
        XCTAssertEqual(next.edits, [ack, .unack(at: "2026-12-29T09:20:00.000Z", boxes: ["tm-1"])])
        XCTAssertEqual(KeptWrites.all(), [])

        // The app is still there: the Undo is on disk with the answer, and the page sends that very one.
        let here = try run(nil)
        here.answer = next.answer
        here.holds = { [id] in here.store.undoesLater(id, box: "tm-1") }
        let ok = await here.store.edit(id, ack)
        XCTAssertTrue(ok)
        let undo = try XCTUnwrap(KeptWrites.all().first, "an app that ends before the page sends his Undo loses it")
        here.holds = nil
        let done = await here.store.undo(id, at: "2026-12-29T09:20:00.000Z", boxes: ["tm-1"])
        XCTAssertEqual(done, .done)
        XCTAssertEqual(here.ids.last, undo.id)
        XCTAssertEqual(KeptWrites.all(), [])
    }

    /// The whole card acknowledged with Walnut away, then Undo; he acknowledged it on the web since: that one is not undone.
    func testAnUndoNeverTakesBackAPressMadeElsewhere() async throws {
        let first = try run(away)
        let press = Task { await first.store.edit(id, .acknowledge) }
        await until("not on disk") { KeptWrites.all().first?.unsure == false }
        first.store.undoesLater(id, box: nil)
        KeptWrites.endRun()
        _ = await press.value
        let next = try run(nil)
        var web = try thread()
        web.closed = .init(how: "acked", at: "2026-12-29T09:30:00.000Z", by: "human")
        web.ackUndo = try JSONDecoder().decode(OrgThreadAckUndos.self, from: Data(#"[{"at":"2026-12-29T09:30:00.000Z","boxes":[]}]"#.utf8))
        next.now = web
        for w in KeptWrites.left() { await next.store.resume(w) }
        XCTAssertEqual(next.edits, [])
        XCTAssertEqual(KeptWrites.all(), [])
    }

    /// He chose on a letter's card with Walnut away, and answered the letter elsewhere since: the late choice goes nowhere.
    func testALateChoiceNeverGoesOverAnAnswerGivenElsewhere() async throws {
        var t = try thread(oneCard: true)
        t.choice = try JSONDecoder().decode(OrgThread.HeldChoice.self, from: Data(#"{"id":"c-lamp","board":"task-garden","options":[{"value":"tall","label":"The tall one"},{"value":"short","label":"The short one"}]}"#.utf8))
        let r = try run(away, t)
        r.store.pause = { _ in }
        r.now = try thread()
        let went = await r.store.followUp(id, sessionId: "s", text: "The tall one", asMessage: false, press: .init(ask: "ak-lamp01", pick: "The tall one"))
        XCTAssertEqual(went, .elsewhere)
        XCTAssertEqual(r.words, [])
        XCTAssertNil(r.store.refusedThreadId)
        XCTAssertEqual(KeptWrites.all(), [])
        XCTAssertTrue(OrgThreadHeld.elsewhere("", []) is KeptWrites.Changed)
        XCTAssertEqual((OrgThreadHeld.elsewhere("But later", []) as? APIError)?.code, "not_sent")

        // On the card in the chat his choice goes, and nothing says that it was refused or taken.
        let again = try run(away, t), m = ChatCardsModel(taskId: node, sessionId: "s", threads: again.store)
        let fact = try XCTUnwrap(ChatCardsModel.facts([id], in: again.store.threads ?? [], byReply: false, now: Date())[id])
        let answer = try XCTUnwrap(fact.answers.first { $0.choice != nil }, "it asks nothing"), key = TimelineCards.foldKey(id, answer.key)
        m.choose(TimelineCardOptions(threadId: id, foldKey: key, cardKey: OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), rowAt: "2026-12-29T09:01:00.000Z",
                                     choice: answer.choice!), answer.choice!.options[1])
        await until("its card says nothing") { m.notes[key] == ChatCardsModel.queued }
        XCTAssertNotNil(m.picks[id])
        again.now = try thread()
        again.error = nil
        KeptWrites.wake()
        await until("his choice still stands") { m.picks[self.id] == nil }
        XCTAssertNil(m.notes[key])
        XCTAssertEqual(again.words, [])
    }

    /// His Acknowledge of the question the card asks, as the Threads page sends it. Its key.
    @discardableResult
    private func acknowledges(_ r: Run) throws -> String {
        let t = try thread(), asked = OrgThreadAsked(id: t.askId), key = OrgDecisionAck.key(asked, on: t)
        OrgDecisionAcks.shared.press(key, r.store.ackPress(t, asked, on: try XCTUnwrap(OrgDecisionAck.question(asked, on: t)), key: key, sessionId: "s") { [store = r.store!] _ in
            _ = await store.answerFromCard(t, OrgDecisionAck.text, images: [], asked: asked, sessionId: "s", draftKey: key, staysInPlace: true, asMessage: false)
        })
        return key
    }
    /// The app ended: nothing of that run goes on.
    private func ends() async {
        KeptWrites.endRun()
        OrgDecisionAcks.shared.suspendForBackground()
        await until("the ended run goes on") { OrgDecisionAcks.shared.stages.isEmpty && OrgDecisionAcks.shared.waiting.isEmpty }
    }

    /// Acknowledge on a decision, and the app ended before the ten seconds were over, or before the server answered: the next start
    /// sends that one, once, under its own id. Till then the question stands, and its card says that it waits.
    func testAnAcknowledgeOfADecisionOutlivesTheAppAndGoesOnce() async throws {
        for out in [false, true] {
            KeptWrites.eraseAll()
            let first = try run(offline), key = try acknowledges(first)
            let kept = try XCTUnwrap(KeptWrites.all().first, "it is not on disk from the press on"), words = try XCTUnwrap(kept.words)
            XCTAssertEqual(words.ack, .init(on: .init("Which lamp?", ["The tall one", "The short one"])!, place: .thread(id: "ak-lamp01", to: nil)))
            XCTAssertEqual(words.press, .init(ask: "ak-lamp01", saw: "Which lamp?\nThe tall one\nThe short one"))
            XCTAssertEqual(KeptWrites.left(), [], "coming to the front sends one he can still take back")
            if out {
                OrgDecisionAcks.shared.suspendForBackground()
                await until("it did not go") { first.tries == 1 && KeptWrites.all().first?.unsure == true }
            }
            await ends()
            XCTAssertEqual(KeptWrites.all().map(\.id), [kept.id])
            XCTAssertEqual(first.tries, out ? 1 : 0)

            let next = try run(away)
            let going = Task { for w in KeptWrites.left() { await next.store.resume(w) } }
            await until("its card does not say that it waits") { next.store.waiting[self.id] == [kept.id] }
            XCTAssertTrue(OrgDecisionAcks.shared.waits(on: try thread()))
            XCTAssertNil(OrgDecisionAcks.shared.stages[key], "it reads as acknowledged")
            XCTAssertEqual(next.store.threads?.first?.state, "needs", "it reads as closed")
            next.error = nil
            KeptWrites.wake()
            await going.value
            XCTAssertEqual(next.words, [words])
            XCTAssertEqual(next.ids, [kept.id])
            XCTAssertNil(next.store.waiting[id])
            XCTAssertEqual(KeptWrites.all(), [])
        }
    }

    func testUndoOfAnAcknowledgeTakesItOffTheDisk() async throws {
        let r = try run(nil), key = try acknowledges(r)
        XCTAssertEqual(KeptWrites.all().count, 1)
        OrgDecisionAcks.shared.undo(key)
        XCTAssertEqual(KeptWrites.all(), [])
        await ends()
        XCTAssertEqual(KeptWrites.left(), [])
        XCTAssertEqual(r.tries, 0)
    }

    /// Answered, asked in other words, or gone by the next start: nothing goes, and nothing is said to have failed.
    func testALateAcknowledgeClosesNoOtherQuestion() async throws {
        var closed = try thread(), other = try thread(), fewer = try thread(), next = try thread()
        closed.state = "working"
        other.ask = "Which lamp, now that the tall one is gone?"
        fewer.options?.removeLast()
        next.askId = "ak-lamp02"
        for (name, now) in [("answered", closed), ("other words", other), ("other options", fewer), ("another question", next), ("gone", nil)] as [(String, OrgThread?)] {
            KeptWrites.eraseAll()
            try acknowledges(try run(offline))
            await ends()
            let r = try run(APIError.server(status: 404, code: "thread_not_found", message: "x", serverHash: nil, serverContent: nil))
            r.now = now
            for w in KeptWrites.left() { await r.store.resume(w) }
            XCTAssertEqual(r.tries, 0, name)
            XCTAssertNil(r.store.refusedThreadId, name)
            XCTAssertNil(r.store.waiting[id], name)
            XCTAssertEqual(KeptWrites.all(), [], name)
        }
    }

    /// Walnut away: the question stands again and says that his Acknowledge waits. The option he presses then goes in its place.
    func testAnAnswerTakesThePlaceOfAnAcknowledgeThatWaits() async throws {
        let cards = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id)
        ComposerDrafts.shared.setDraft("Only for the workshop", key: cards)
        defer { ComposerDrafts.shared.clear(cards) }
        let r = try run(away), key = try acknowledges(r)
        XCTAssertEqual(OrgDecisionAcks.shared.stages[key], .undoable)
        OrgDecisionAcks.shared.suspendForBackground()
        await until("its card does not say that it waits") { r.store.waiting[self.id]?.count == 1 && OrgDecisionAcks.shared.stages.isEmpty }
        XCTAssertEqual(r.store.threads?.first?.state, "needs", "it reads as closed")
        XCTAssertEqual(ComposerDrafts.shared.draft(cards), "Only for the workshop")
        let went = await r.store.followUp(id, sessionId: "s", text: "The tall one", asMessage: false, press: .init(ask: "ak-lamp01", pick: "The tall one"))
        XCTAssertEqual(went, .queued)
        XCTAssertEqual(KeptWrites.all().compactMap { $0.words?.text }, ["The tall one"])
        r.error = nil
        KeptWrites.wake()
        await until("his answer did not go") { r.words.count == 1 && KeptWrites.all().isEmpty }
        XCTAssertEqual(r.words.map(\.text), ["The tall one"])
        XCTAssertTrue(OrgDecisionAcks.shared.waiting.isEmpty)
    }

    /// With words of his it cannot tell him they went: they are in his field again. A try the Mac never saw left nothing in doubt.
    func testWordsWithAnAnswerGivenElsewhereComeBack() async throws {
        let key = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id)
        var t = try thread()
        t.choice = try JSONDecoder().decode(OrgThread.HeldChoice.self, from: Data(#"{"id":"c-lamp","board":"task-garden","options":[{"value":"tall","label":"The tall one"}]}"#.utf8))
        for (error, why) in [(away, OrgThreadHeld.answeredElsewhere), (offline, OrgThreadHeld.answeredUnsure)] {
            KeptWrites.eraseAll()
            defer { ComposerDrafts.shared.clear(key) }
            let first = try run(error, t)
            let press = Task { await first.store.followUp(id, sessionId: "s", text: "Neither, a new one", press: .init(ask: "ak-lamp01")) }
            await until("not on disk") { KeptWrites.all().first?.unsure == (error.isLeaderUnreachableForNow ? false : true) && first.tries > 0 }
            KeptWrites.endRun()
            _ = await press.value
            let next = try run(nil, t)
            next.now = try thread()
            for w in KeptWrites.left() { await next.store.resume(w) }
            XCTAssertEqual(next.words, [])
            XCTAssertEqual(next.store.refusedWhy, why)
            XCTAssertEqual(ComposerDrafts.shared.draft(key), "Neither, a new one")
        }
    }

    /// Watch on is on its way, he takes it off: that one waits for the first to be answered, so it can never land before it.
    func testANewerPressWaitsForTheOlderOneOnItsWay() async throws {
        let r = try run(nil)
        let gate = TestGate()
        r.holds = { await gate.wait() }
        let on = Task { await r.store.edit(id, .watch(true)) }
        await until("the first is not on its way") { gate.arrived == 1 }
        r.holds = nil
        let off = Task { await r.store.edit(id, .watch(false)) }
        await until("the second is not on disk") { KeptWrites.all().map(\.what) == [.edit(.watch(false), saw: nil)] }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(r.edits, [])
        gate.open()
        _ = await on.value
        let ok = await off.value
        XCTAssertTrue(ok)
        XCTAssertEqual(r.edits, [.watch(true), .watch(false)])
    }

    /// Every write on this phone's disk, whoever it is for.
    private var lines: [String] { DurableStore.load([String].self, key: KeptWrites.storeKey) ?? [] }
    private var folder: URL { FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("WalnutDurable") }
    /// Nothing can be written to or removed from the disk store while `run` does.
    private func withDiskShut(_ run: () async throws -> Void) async throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder.path)
        defer {
            // What was on its way to the disk meets it shut.
            _ = DurableStore.keys(withPrefix: "none")
            try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder.path)
        }
        try await run()
    }

    /// Paired with another Walnut: what was kept for the first one is not sent there, nor shown as sent.
    func testAWriteGoesOnlyToThePairingItWasMadeOn() async throws {
        let was = AppConfig.processTokenOverride
        defer { AppConfig.processTokenOverride = was }
        AppConfig.processTokenOverride = "key-one"
        let first = try run(offline)
        let press = Task { await first.store.edit(id, .watch(true)) }
        await until("not on disk") { KeptWrites.all().count == 1 }
        KeptWrites.endRun()
        _ = await press.value
        let kept = KeptWrites.all()

        AppConfig.processTokenOverride = "key-two"
        XCTAssertEqual(KeptWrites.all(), [])
        XCTAssertEqual(KeptWrites.left(), [])
        XCTAssertEqual(lines.count, 1)
        AppConfig.processTokenOverride = "key-one"
        XCTAssertEqual(KeptWrites.all(), kept)

        // While it waits.
        KeptWrites.eraseAll()
        let key = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id)
        defer { ComposerDrafts.shared.clear(key) }
        let r = try run(away)
        let went = await r.store.followUp(id, sessionId: "s", text: "First")
        XCTAssertEqual(went, .queued)
        AppConfig.processTokenOverride = "key-two"
        r.error = nil
        KeptWrites.wake()
        await until("they are shown as on their way") { ComposerDrafts.shared.draft(key) == "First" }
        XCTAssertEqual(r.words, [])

        // The request itself looks at the key it goes with.
        let trying = KeptWrites.Try(opId: "op", ago: nil, run: KeptWrites.run, pairing: .of("key-one"))
        do {
            _ = try await KeptWrites.$trying.withValue(trying) { try await WalnutAPI().orgThread(taskId: node, threadId: id) }
            XCTFail("it went")
        } catch { XCTAssertTrue(error is CancellationError, "\(error)") }
    }

    /// Disconnect wipes what was kept for that server; what could not be wiped is not sent, and goes at the next start.
    func testUnpairingWipesWhatWasKept() async throws {
        let era = UserDefaults.standard.integer(forKey: KeptWrites.Pairing.eraKey)
        defer { UserDefaults.standard.set(era, forKey: KeptWrites.Pairing.eraKey) }
        for shut in [false, true] {
            KeptWrites.eraseAll()
            let id = KeptWrites.newId(), whole = await KeptWrites.keepPictures([.init(data: "AQID", mediaType: "image/jpeg")], of: id)
            XCTAssertTrue(whole)
            _ = KeptWrites.keep(node: node, thread: self.id, .edit(.reopen, saw: nil), id: id)
            if shut {
                try await withDiskShut { KeptWrites.unpaired() }
                XCTAssertEqual(lines.count, 1)
                XCTAssertEqual(KeptWrites.left(), [], "it goes to the next server")
                let next = KeptWrites.keep(node: node, thread: "th-next", .edit(.reopen, saw: nil))
                KeptWrites.sweep()
                XCTAssertEqual(KeptWrites.all(), [next])
                XCTAssertEqual(lines.count, 1)
            } else {
                KeptWrites.unpaired()
                XCTAssertEqual(lines, [])
            }
            XCTAssertEqual(DurableStore.keys(withPrefix: KeptWrites.picturesKey("")), [])
        }
        XCTAssertTrue(LocalDataReset.keptAcrossErase.contains(KeptWrites.Pairing.eraKey))
    }

    /// A list that cannot be read is set aside as it is, never written over, and one that can be read again comes back.
    func testAListThatCannotBeReadIsSetAside() async throws {
        let file = folder.appendingPathComponent("\(KeptWrites.storeKey).json"), broken = Data("[\"half".utf8)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try broken.write(to: file)
        try await withDiskShut {
            let w = KeptWrites.keep(node: node, thread: id, .edit(.reopen, saw: nil))
            XCTAssertFalse(KeptWrites.isKept(w.id))
        }
        XCTAssertEqual(try Data(contentsOf: file), broken)

        let second = KeptWrites.keep(node: node, thread: id, .edit(.watch(true), saw: nil))
        XCTAssertEqual(KeptWrites.all(), [second])
        let aside = try XCTUnwrap(DurableStore.keys(withPrefix: "kept-writes-aside-").first)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("\(aside).json")), broken)
        KeptWrites.endRun()
        XCTAssertEqual(KeptWrites.left(), [second])
        XCTAssertEqual(DurableStore.keys(withPrefix: "kept-writes-aside-"), [aside])

        XCTAssertTrue(DurableStore.move(key: KeptWrites.storeKey, to: "kept-writes-aside-\(second.pairing.era)-b"))
        let third = KeptWrites.keep(node: node, thread: "th-other", .edit(.reopen, saw: nil))
        KeptWrites.endRun()
        XCTAssertEqual(KeptWrites.left(), [second, third])
        XCTAssertEqual(DurableStore.keys(withPrefix: "kept-writes-aside-"), [aside])
    }

    /// The disk took none of it: it goes, and what does not get there is his again at once, never "saved here".
    func testWhatIsNotOnTheDiskIsNotKept() async throws {
        let key = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), picture = SelectedImage(jpegData: Data([1, 2, 3]), thumbnail: UIImage())
        defer { ComposerDrafts.shared.clear(key) }
        try await withDiskShut {
            let r = try run(away)
            r.store.pause = { _ in XCTFail("it waits") }
            ComposerDrafts.shared.setDraft("Like this", key: key)
            let went = await r.store.followUp(id, sessionId: "s", text: "Like this", images: [picture])
            XCTAssertEqual(went, .notSent(nil))
            XCTAssertEqual(r.tries, 1)
            XCTAssertEqual(ComposerDrafts.shared.draft(key), "Like this")
            XCTAssertNil(r.store.waiting[id])
            XCTAssertNil(r.store.busyThreadId)
            let option = await r.store.followUp(id, sessionId: "s", text: "The tall one", marksCard: true, asMessage: false, press: .init(ask: "ak-lamp01", pick: "The tall one"))
            XCTAssertEqual(option, .notSent(nil))
            XCTAssertEqual(r.store.refusedWhy, OrgThreadsStore.notTakenWords)
            r.error = nil
            let there = await r.store.followUp(id, sessionId: "s", text: "Like this", images: [picture])
            XCTAssertEqual(there, .taken)
            XCTAssertEqual(r.pictures.map(\.count), [1])
        }
    }

    /// A restart cut them halfway: words go again under the id they had, also when he sends them himself after it.
    func testWordsKeepTheirIdThroughARestart() async throws {
        let cut = APIError.server(status: 409, code: "op_cut_by_restart", message: "x", serverHash: nil, serverContent: nil)
        let r = try run(cut)
        var id = ""
        r.store.pause = { [weak r] _ in id = KeptWrites.all().first?.id ?? ""; r?.error = nil }
        let went = await r.store.followUp(self.id, sessionId: "s", text: "First")
        XCTAssertEqual(went, .taken)
        XCTAssertEqual(r.ids, [id])

        r.error = cut
        r.store.pause = { _ in id = KeptWrites.all().first?.words?.messageId ?? "" }
        let key = OrgThreadFollowUpDraft.key(nodeId: node, threadId: self.id)
        defer { ComposerDrafts.shared.clear(key) }
        _ = await r.store.followUp(self.id, sessionId: "s", text: "Second")
        await until("it is asked for ever") { r.store.refusedThreadId == self.id }
        XCTAssertEqual(ComposerDrafts.shared.draft(key), "Second")
        r.error = nil
        let again = await r.store.followUp(self.id, sessionId: "s", text: "Second")
        XCTAssertEqual(again, .taken)
        XCTAssertEqual(r.words.last?.messageId, id)
    }

    /// The reply that asks the question is the decision's own box: his answer typed there comes back there while it is still asked.
    func testARefusedAnswerComesBackUnderTheReplyThatAsks() async throws {
        let card = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), drafts = ComposerDrafts.shared, t = try thread(oneCard: true)
        let box = try XCTUnwrap(OrgThreadReads(thread: t, shared: [], now: Date()).boxes(byReply: false, sent: [])?.decision, "it asks nothing")
        XCTAssertEqual(box.key, "tm-1")
        let under = OrgThreadFollowUpDraft.boxKey(card: card, box: box.key)
        defer { for key in [card, under] { drafts.clear(key); OrgThreadFollowUpDraft.setLock(nil, card: key) } }
        let r = try run(away, t)
        let went = await r.store.followUp(id, sessionId: "s", text: "The short one", draftKey: under, press: .init(ask: "ak-lamp01"))
        XCTAssertEqual(went, .queued)
        r.error = APIError.server(status: 409, code: "session_gone", message: "Not sent: the chat is over.", serverHash: nil, serverContent: nil)
        KeptWrites.wake()
        await until("the card says nothing") { r.store.refusedThreadId == self.id }
        XCTAssertEqual(drafts.draft(under), "The short one")
        XCTAssertEqual(drafts.draft(card), "")
    }

    /// The file of its picture is gone at the next start: the words do not go without it.
    func testWordsNeverGoWithoutTheirPicture() async throws {
        let key = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id)
        defer { ComposerDrafts.shared.clear(key) }
        let first = try run(offline)
        let press = Task { await first.store.followUp(id, sessionId: "s", text: "Like this", images: [SelectedImage(jpegData: Data([1, 2, 3]), thumbnail: UIImage())]) }
        await until("not on disk") { KeptWrites.all().count == 1 }
        KeptWrites.endRun()
        _ = await press.value
        let kept = try XCTUnwrap(KeptWrites.left().first)
        try Data("broken".utf8).write(to: folder.appendingPathComponent("\(KeptWrites.picturesKey(kept.id)).json"))
        let next = try run(nil)
        await next.store.resume(kept)
        XCTAssertEqual(next.words, [])
        XCTAssertEqual(ComposerDrafts.shared.draft(key), "Like this")
        XCTAssertEqual(ComposerDrafts.shared.returnNote(key), OrgThreadsStore.pictureLost)
        XCTAssertEqual(next.store.refusedWhy, OrgThreadsStore.pictureLost)
        XCTAssertEqual(next.store.sent(on: try thread()), [])
        XCTAssertEqual(KeptWrites.all(), [])
    }

    /// Refused for good: back in the box he typed them in while the card draws it, else in the card's own field, with their picture
    /// on disk till they are sent or removed.
    func testRefusedWordsAreWhereHeSeesThem() async throws {
        let card = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), under = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-1"), drafts = ComposerDrafts.shared
        let onDisk = { DurableStore.keys(withPrefix: "draft-picture-").count }
        defer { for key in [card, under] { drafts.clear(key); OrgThreadFollowUpDraft.setLock(nil, card: key) } }
        for closed in [false, true] {
            for key in [card, under] { drafts.clear(key); OrgThreadFollowUpDraft.setLock(nil, card: key) }
            let r = try run(away), before = onDisk()
            let went = await r.store.followUpBox(id, sessionId: "s", box: .init(re: "tm-1", at: "2026-12-29T09:01:00.000Z"), draftKey: under, text: "How tall?",
                                                 images: [SelectedImage(jpegData: Data([1, 2, 3]), thumbnail: UIImage())])
            XCTAssertEqual(went, .queued)
            if closed {
                var over = try thread()
                over.closed = .init(how: "acked", at: "2026-12-29T09:30:00.000Z", by: "human")
                r.listed = over
                await r.store.load()
            }
            r.error = APIError.server(status: 409, code: "session_gone", message: "Not sent: the chat is over.", serverHash: nil, serverContent: nil)
            KeptWrites.wake()
            await until("the card says nothing") { r.store.refusedThreadId == self.id }
            let key = closed ? card : under
            XCTAssertEqual(drafts.draft(key), "How tall?")
            XCTAssertEqual(drafts.draft(closed ? under : card), "")
            XCTAssertEqual(drafts.returnNote(key), "Not sent: the chat is over.")
            XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: card), closed ? "tm-1" : nil, "they answer what is asked there now")
            XCTAssertEqual(onDisk(), before + 1)
            XCTAssertEqual(DurableStore.keys(withPrefix: KeptWrites.picturesKey("")), [])

            // The app ended: they are there again.
            let later = ComposerDrafts()
            await until("its picture is lost") { later.images(key).map(\.jpegData) == [Data([1, 2, 3])] }
            XCTAssertEqual(later.returnNote(key), "Not sent: the chat is over.")

            // Moved into another field, they keep both; removed, the picture leaves the disk.
            OrgThreadFollowUpDraft.rehome([key], into: card)
            XCTAssertEqual(drafts.returnNote(card), "Not sent: the chat is over.")
            XCTAssertEqual(onDisk(), before + 1)
            drafts.setDraft("", key: card)
            XCTAssertNotNil(drafts.returnNote(card), "its picture is there still")
            drafts.setImages([], key: card)
            XCTAssertNil(drafts.returnNote(card))
            XCTAssertEqual(onDisk(), before)
        }
    }

    private func shut(_ on: Bool) { try? FileManager.default.setAttributes([.posixPermissions: on ? 0o500 : 0o755], ofItemAtPath: folder.path) }

    /// The disk does not take his newer press: the older one stays there, and goes no more in this run, unless the newer one got there.
    func testAnOlderPressLeavesTheDiskOnlyForANewerOneThatIsThere() async throws {
        let later = OrgThreadModel.stamp(Date().addingTimeInterval(3_600))
        for taken in [false, true] {
            KeptWrites.eraseAll()
            let r = try run(away)
            let first = Task { await r.store.edit(id, .acknowledge) }
            await until("not on disk") { KeptWrites.all().first?.unsure == false && r.tries > 0 }
            let older = try XCTUnwrap(KeptWrites.all().first)
            try await withDiskShut {
                if taken {
                    r.error = nil
                    r.holds = { [self] in shut(false) }
                }
                let before = r.tries
                let newer = await r.store.edit(id, .snooze(later))
                XCTAssertEqual(newer, taken)
                XCTAssertEqual(r.tries, before + 1, "one that is not kept went more than once")
            }
            _ = await first.value
            r.error = nil
            XCTAssertEqual(KeptWrites.left(), [])
            KeptWrites.wake()
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(r.edits, taken ? [.snooze(later)] : [], "the older press went after the newer one")
            KeptWrites.endRun()
            XCTAssertEqual(KeptWrites.left().map(\.id), taken ? [] : [older.id])
        }
    }

    /// The field holds what he began on something else: words that come back stand on the card by themselves, with their picture,
    /// also after the app ended, till he puts them back or removes them.
    func testRefusedWordsNeverJoinADraftForSomethingElse() async throws {
        let card = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), drafts = ComposerDrafts.shared
        let refusal = APIError.server(status: 409, code: "session_gone", message: "Not sent: the chat is over.", serverHash: nil, serverContent: nil)
        defer { drafts.clear(card); OrgThreadFollowUpDraft.setLock(nil, card: card) }
        for (removes, unwritten) in [(false, false), (true, false), (false, true)] {
            KeptWrites.eraseAll()
            drafts.clear(card)
            OrgThreadFollowUpDraft.setLock(nil, card: card)
            let r = try run(away)
            let went = await r.store.followUp(id, sessionId: "s", text: "The tall one", images: [SelectedImage(jpegData: Data([1, 2, 3]), thumbnail: UIImage())], press: .init(ask: "ak-lamp01"))
            XCTAssertEqual(went, .queued)
            if !unwritten {
                OrgThreadFollowUpDraft.setLock("tm-1", card: card)
                drafts.setDraft("Another thing", key: card)
            }
            r.error = refusal
            if unwritten {
                // Its picture cannot be written beside a draft: the record stays the one place that has it.
                try await withDiskShut {
                    KeptWrites.wake()
                    await until("the card says nothing") { r.store.refusedThreadId == self.id }
                    XCTAssertEqual(drafts.draft(card), "")
                    XCTAssertEqual(KeptBacks.shared.on(node: node, thread: id).count, 1)
                }
                XCTAssertEqual(KeptWrites.left(), [], "it goes again")
            } else {
                KeptWrites.wake()
                await until("the card says nothing") { r.store.refusedThreadId == self.id }
                XCTAssertEqual(drafts.draft(card), "Another thing")
                XCTAssertEqual(KeptWrites.all(), [])
                KeptWrites.endRun()
                XCTAssertEqual(KeptWrites.left(), [])
            }
            let w = try XCTUnwrap(KeptBacks.shared.on(node: node, thread: id).first, "they are lost")
            XCTAssertEqual(w.back?.why, "Not sent: the chat is over.")
            XCTAssertEqual(OrgBackLines.said(w), "The tall one\nWith a picture")
            XCTAssertEqual(w.words?.press, .init(ask: "ak-lamp01"))
            XCTAssertEqual(DurableStore.keys(withPrefix: KeptWrites.picturesKey("")).count, 1)
            if removes { KeptBacks.shared.remove(w.id) } else {
                if !unwritten {
                    XCTAssertFalse(r.store.takesBack(w))
                    await r.store.putsBack(w)
                    XCTAssertEqual(drafts.draft(card), "Another thing")
                    drafts.setDraft("", key: card)
                }
                XCTAssertTrue(r.store.takesBack(w))
                await r.store.putsBack(w)
                XCTAssertEqual(drafts.draft(card), "The tall one")
                XCTAssertEqual(drafts.images(card).map(\.jpegData), [Data([1, 2, 3])])
                XCTAssertEqual(drafts.returnNote(card), "Not sent: the chat is over.")
                XCTAssertNil(OrgThreadFollowUpDraft.lock(card: card))
            }
            XCTAssertEqual(KeptBacks.shared.all, [])
            XCTAssertEqual(lines, [])
            XCTAssertEqual(DurableStore.keys(withPrefix: KeptWrites.picturesKey("")), [])
        }
    }

    /// Words that came back to a box the card draws no more: with the card's field in use for something else, they stand by themselves.
    func testWordsThatCameBackNeverMoveIntoAnotherDraft() async throws {
        let card = OrgThreadFollowUpDraft.key(nodeId: node, threadId: id), under = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-1"), drafts = ComposerDrafts.shared
        defer { for key in [card, under] { drafts.clear(key); OrgThreadFollowUpDraft.setLock(nil, card: key) } }
        OrgThreadFollowUpDraft.setLock("tm-1", card: under)
        drafts.setDraft("How tall?", key: under)
        drafts.setReturnNote("Not sent: the chat is over.", key: under)
        OrgThreadFollowUpDraft.setLock("card", card: card)
        drafts.setDraft("Another thing", key: card)
        OrgThreadFollowUpDraft.rehome([under], into: card)
        await until("they are lost") { KeptBacks.shared.on(node: node, thread: id).map { $0.words?.typed } == ["How tall?"] }
        XCTAssertEqual(drafts.draft(card), "Another thing")
        XCTAssertEqual(drafts.draft(under), "")
        XCTAssertEqual(KeptWrites.backs().first?.words?.began, "tm-1")
        XCTAssertEqual(KeptWrites.left(), [])
    }

    /// Unpaired while his words wait: nothing of them is sent any more, to whatever server the phone is paired with next.
    func testNothingGoesOnceThePhoneWasUnpaired() async throws {
        let r = try run(away)
        _ = await r.store.followUp(id, sessionId: "s", text: "First")
        OrgThreadsStore.eraseAll()
        DurableStore.remove(key: KeptWrites.storeKey)
        r.error = nil
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(r.words, [])
        XCTAssertEqual(KeptWrites.left(), [])
    }
}
