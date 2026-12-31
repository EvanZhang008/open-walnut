import XCTest
@testable import Walnut

/// Acknowledge on a decision that waits for him (`OrgDecisionAck`): what goes and when, what the cards say meanwhile and
/// after, and that the words it goes as are drawn nowhere.
@MainActor
final class OrgDecisionAckTests: XCTestCase {
    private let task = "t-decision-ack", shop = "th-ad0000000001", words = "The library opens at nine."
    private var acks: OrgDecisionAcks { .shared }
    private var card: String { OrgThreadFollowUpDraft.key(nodeId: task, threadId: shop) }
    private var sent: [ChatCardAnswer] = []

    override func setUp() async throws { try knows(true) }
    override func tearDown() async throws {
        for key in acks.stages.keys { acks.undo(key) }
        KeptWrites.eraseAll()
        try knows(false)
        ComposerDrafts.shared.clear(card)
    }

    private func knows(_ on: Bool) throws {
        let json = #"{"config":{},"sendCapabilities":["thread-box-v1"\#(on ? #","decision-ack-v1""# : "")]}"#
        ServerClientSettings.shared.adopt(try JSONDecoder().decode(ServerConfigInfo.self, from: Data(json.utf8)))
    }

    private func on(_ words: String = "Which?", _ options: [String] = ["Oak", "Chestnut"]) -> OrgDecisionAck.Question { OrgDecisionAck.Question(words, options)! }
    /// A press that goes on what it was pressed on, unless `now` says another.
    private func press(_ acks: OrgDecisionAcks, _ key: String, now: OrgDecisionAck.Question?? = .none, send: @escaping @MainActor () async -> Void) {
        let asked = on()
        acks.press(key, press(on: asked, now: { now ?? asked }) { _ in await send() })
    }
    private func press(on asked: OrgDecisionAck.Question, now: @escaping @MainActor () -> OrgDecisionAck.Question?,
                       send: @escaping @MainActor (KeptWrites.Write) async -> Void) -> OrgDecisionAcks.Press {
        .init(on: asked, now: now, place: .letter(id: "lt-1"), words: { .init(sessionId: "", messageId: $0, text: OrgDecisionAck.text) }, send: send)
    }
    /// A press on a letter's page or a task's card, sent now: what came of it.
    private func sends(_ acks: OrgDecisionAcks, _ key: String) async -> OrgDecisionAck.Receipt? {
        var receipt: OrgDecisionAck.Receipt?
        let asked = on()
        acks.press(key, press(on: asked, now: { asked }) { receipt = await acks.send($0) })
        acks.suspendForBackground()
        await until { acks.stages[key] == nil && acks.waiting[key] == nil && receipt != nil }
        return receipt
    }

    private func until(_ done: () -> Bool) async { for _ in 0..<300 where !done() { try? await Task.sleep(for: .milliseconds(10)) } }

    // MARK: - The words

    func testItsWordsAreKnownBareAndAsATasksAnswerAndNothingElseIs() {
        let t = OrgDecisionAck.text
        XCTAssertTrue(OrgDecisionAck.reads(t))
        XCTAssertTrue(OrgDecisionAck.reads("  \(t.replacingOccurrences(of: ". ", with: ".\n"))\n"))
        XCTAssertTrue(OrgDecisionAck.reads(ActionNeededModel.answerMessage(summary: "Which one: \"a\": b?", words: t)))
        for other in [nil, "", "I acknowledged this question", "Oak. \(t)", "\(t) Oak.", "Answer to \"Which?\": Oak. \(t)"] { XCTAssertFalse(OrgDecisionAck.reads(other), other ?? "nil") }
        XCTAssertEqual(OrgDecisionAck.said(t), "You acknowledged this without choosing.")
        XCTAssertEqual(OrgDecisionAck.said("Oak"), "Oak")
    }

    // MARK: - The wording it closes

    /// As the server works it out: `s.replace(/\s+/g, ' ').trim()` of each line, then `slice(0, 2000)`.
    func testTheWordingItClosesIsTheServersOwnUnitForUnit() {
        XCTAssertEqual(on("Which posts?").saw, "Which posts?\nOak\nChestnut")
        XCTAssertEqual(on("Which posts?", []).saw, "Which posts?")
        XCTAssertEqual(on("  Which\t \nposts,\r\n\r\nand\u{A0}when?\u{3000}", ["\u{FEFF}Oak\u{2028}posts ", " ", "Chest\u{200B}nut"]).saw,
                       "Which posts, and when?\nOak posts\n\nChest\u{200B}nut", "a zero width space is none")
        XCTAssertEqual(on("\u{85}Which?\u{85}", []).saw, "\u{85}Which?\u{85}", "nor is a next line")
        XCTAssertEqual(on("Caf\u{65} \u{301}?", []).saw?.unicodeScalars.map(\.value), "Cafe \u{301}?".unicodeScalars.map(\.value), "a mark after a space keeps the space")
        XCTAssertNil(OrgDecisionAck.Question(" \n\u{A0}", ["Oak"]))
        XCTAssertEqual(on("Which  posts?", ["Oak ", "Chestnut"]), on("Which posts?"), "the same wording to the server")
    }

    func testTheWordingIsCutWhereTheServerCutsIt() {
        func a(_ n: Int) -> String { String(repeating: "a", count: n) }
        XCTAssertEqual(on(a(2000), []).saw, a(2000))
        XCTAssertEqual(on(a(2000)).saw, a(2000), "its choices are past the cut")
        XCTAssertEqual(on(a(1996)).saw, a(1996) + "\nOak")
        XCTAssertEqual(on(a(1999)).saw, a(1999) + "\n")
        // An emoji is two units: whole before the cut, or past it, it is as the server has it. Cut in two, nothing is said.
        XCTAssertEqual(on(a(1998) + "\u{1F333}b", []).saw, a(1998) + "\u{1F333}")
        XCTAssertEqual(on(a(2000) + "\u{1F333}", []).saw, a(2000))
        XCTAssertNil(on(a(1999) + "\u{1F333}", []).saw)
        // Two scalars drawn as one letter are cut between them, as units are.
        XCTAssertEqual(on(a(1999) + "e\u{301}", []).saw?.utf16.count, 2000)
    }

    func testAQuestionTheServerNamesNoWordsOfSaysNoWording() throws {
        let own = OrgDecisionAck.question(.init(id: "ask-2"), on: try questions())
        XCTAssertEqual(own?.saw, "Which posts?\nOak\nChestnut")
        var bare = try questions()
        bare.messages[0].replies?.list[0].ask = nil
        let asked = OrgDecisionAck.question(.init(id: "ask-1", to: .init(re: "tm-1", at: nil, reply: "A1")), on: bare)
        XCTAssertEqual(asked, on("Morning or evening?", ["Morning", "Evening"]))
        XCTAssertNil(asked?.saw)
    }

    /// `threadSaw` goes with his Acknowledge alone (`KeptWritesTests` sees it kept so), never with an option he picked or words of his.
    func testOnlyAnAcknowledgeSaysWhichWordingItCloses() throws {
        let asked = OrgThreadAsked(id: "ask-2"), box = OrgThreadBoxes.Ref(re: "tm-1", at: nil, reply: "A1")
        func body(_ text: String, _ press: OrgThreadPress?, box: OrgThreadBoxes.Ref? = nil) throws -> [String: String]? {
            let body = WalnutAPI.ThreadFollowUpBody(text: text, images: [], messageId: "qm-1", threadId: "th-1", box: box, press: press, drew: nil)
            return try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: String]
        }
        XCTAssertEqual(try body("Oak", asked.press("Oak")), ["text": "Oak", "messageId": "qm-1", "threadId": "th-1", "threadAsk": "ask-2", "threadPick": "Oak"])
        XCTAssertEqual(try body("Any of them.", asked.press(nil)), ["text": "Any of them.", "messageId": "qm-1", "threadId": "th-1", "threadAsk": "ask-2"])
        XCTAssertNil(OrgThreadAsked(id: "ask-2", to: box).press(nil, saw: on().saw), "it stands beside `threadAsk`")
        XCTAssertEqual(try body(OrgDecisionAck.text, asked.press(nil, saw: on().saw)),
                       ["text": OrgDecisionAck.text, "messageId": "qm-1", "threadId": "th-1", "threadAsk": "ask-2", "threadSaw": "Which?\nOak\nChestnut"])
    }

    // MARK: - The wait

    func testUndoInsideTheTimeSendsNothing() async throws {
        let one = OrgDecisionAcks(wait: 0.06)
        var went = 0
        press(one, "a") { went += 1 }
        XCTAssertEqual(one.stages["a"], .undoable)
        one.undo("a")
        XCTAssertNil(one.stages["a"])
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(went, 0)
        press(one, "a") { went += 1 }
        press(one, "a") { went += 10 }
        await until { one.stages["a"] == nil }
        XCTAssertEqual(went, 1, "pressed again it goes once")
    }

    func testLeavingWalnutSendsItAtOnceAndItCanBeTakenBackNoMore() async {
        let one = OrgDecisionAcks(wait: 600)
        let comesBack = TestGate()
        var went = 0
        press(one, "a") { went += 1; await comesBack.wait() }
        one.suspendForBackground()
        XCTAssertEqual(one.stages["a"], .sending)
        await until { comesBack.arrived == 1 }
        XCTAssertEqual(went, 1)
        one.undo("a")
        XCTAssertEqual(one.stages["a"], .sending, "it is on its way: nothing takes it back here")
        one.suspendForBackground()
        comesBack.open()
        await until { one.stages["a"] == nil }
        XCTAssertEqual(went, 1)
        XCTAssertNil(one.stages["a"])
    }

    func testNoKeyOnAServerThatDoesNotKnowIt() throws {
        func key(_ on: OrgDecisionAck.Question?) -> OrgDecisionAckKeys? { .of("a", on: on) { self.press(on: $0, now: { nil }) { _ in } } }
        XCTAssertNotNil(key(on()))
        XCTAssertNil(key(nil), "a decision whose words are not known")
        try knows(false)
        XCTAssertNil(key(on()))
    }

    /// It goes only on what he pressed on.
    func testADecisionThatAsksSomethingElseNowIsNotClosed() async {
        let one = OrgDecisionAcks(wait: 600)
        var went: [String] = []
        press(one, "same") { went.append("same") }
        press(one, "words", now: on("Which of these?")) { went.append("words") }
        press(one, "options", now: on("Which?", ["Oak"])) { went.append("options") }
        press(one, "gone", now: .some(nil)) { went.append("gone") }
        one.suspendForBackground()
        await until { one.stages.isEmpty }
        XCTAssertEqual(went, ["same"])
        XCTAssertEqual(KeptWrites.all(), [], "one that went nowhere stays on disk and goes at the next start")
    }

    func testAPressIsAsOldAsItIsWhenItGoes() async {
        let one = OrgDecisionAcks(wait: 0.06), asked = on()
        var ago: Int?
        one.post = { _, _ in ago = KeptWrites.trying?.ago; return .taken }
        one.press("a", press(on: asked, now: { asked }) { await one.send($0) })
        await until { one.stages.isEmpty }
        XCTAssertGreaterThanOrEqual(ago ?? 0, 50)
    }

    // MARK: - One decision, on every screen

    private func ask(_ id: String, _ held: String = "") throws -> OrgThread {
        let json = #"{"id":"th-1","title":"The posts","state":"needs","one_card":true,"askId":"\#(id)","ask":"Which posts?","options":[{"id":"o1","label":"Oak"}],"createdAt":"2026-12-23T08:00:00.000Z","updatedAt":"2026-12-23T09:50:00.000Z","messages":[]\#(held)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    private func letter(_ more: String = "", actions: String = #"{"id":"a","label":"Oak"}"#) throws -> Letter {
        let json = #"{"id":"lt-1","subject":"The counter","type":"action_required","bodyFormat":"markdown","createdAt":1766480000000,"read":true,"pinned":false,"archived":false,"taskRefs":[],"actions":[\#(actions)]\#(more)}"#
        return try JSONDecoder().decode(Letter.self, from: Data(json.utf8))
    }
    private func cardKey(_ kind: String, _ id: String, board: String? = nil, session: Bool = true, letter: Letter? = nil, replyEnds: Bool = true) -> String? {
        ActionNeededModel.ackKey(.init(kind: kind, id: id, summary: "Which?", board: board), taskId: "t-1", hasSession: session, letter: letter, replyEnds: replyEnds)
    }

    func testEveryScreenHoldsOneDecisionUnderOneKey() throws {
        let asks = OrgDecisionAck.key(.init(id: "ask-k3j9x2"), on: try ask("ask-k3j9x2"))
        XCTAssertEqual(asks, cardKey("ask", "ask-k3j9x2"))
        let inThread = try ask("d1", #","letter":{"id":"lt-1","task":"t-1","options":[{"id":"a","label":"Oak"}]}"#)
        XCTAssertEqual(OrgDecisionAck.key(.init(id: "d1"), on: inThread), cardKey("letter", "lt-1", letter: try letter()))
        XCTAssertEqual(OrgDecisionAck.key(.init(id: "d1"), on: inThread), OrgDecisionAck.letterKey("lt-1"))
        let choice = try ask("d1", #","choice":{"board":"t-7","id":"c-1","options":[{"value":"o","label":"Oak"}]}"#)
        XCTAssertEqual(OrgDecisionAck.key(.init(id: "d1"), on: choice), cardKey("choice", "c-1", board: "t-7"))
        // An older question of the same card is another decision, and an id of no server's making is one of its own thread.
        XCTAssertNotEqual(OrgDecisionAck.key(.init(id: nil, to: .init(re: "tm-1", at: nil, reply: "A1")), on: choice), OrgDecisionAck.key(.init(id: "d1"), on: choice))
        XCTAssertNotEqual(OrgDecisionAck.askKey("d1", in: "th-1"), OrgDecisionAck.askKey("d1", in: "th-2"))
    }

    func testItGoesUnderOneIdUntilTheServerTookIt() async {
        let one = OrgDecisionAcks(wait: 600), key = OrgDecisionAck.letterKey("lt-\(UUID().uuidString)")
        var ids: [String] = [], answers: [Result<OrgDecisionAck.Receipt, Error>] = [.failure(OrgThreadHeld.notHandedOn), .success(.queued), .success(.taken), .success(.taken)]
        one.post = { words, _ in ids.append(words.messageId); return try answers.removeFirst().get() }
        for receipt in [OrgDecisionAck.Receipt.failed, .queued, .taken, .taken] {
            let came = await sends(one, key)
            XCTAssertEqual(came, receipt)
        }
        XCTAssertEqual(ids.count, 4)
        XCTAssertEqual(ids[0], ids[1], "one the server could not hand on")
        XCTAssertEqual(ids[1], ids[2], "one it keeps for a Mac that is away")
        XCTAssertNotEqual(ids[2], ids[3], "a question asked again later")
        XCTAssertEqual(KeptWrites.all(), [])
    }

    /// On a letter's page or a task's card: the answer never came, and Walnut ended. The next start reads the decision, then sends the same.
    func testOnePressedOnALettersPageOutlivesTheApp() async throws {
        let lost = APIError.network(underlying: URLError(.timedOut)), key = OrgDecisionAck.letterKey("lt-\(UUID().uuidString)"), asked = on()
        for (now, goes) in [(asked, true), (on("Which of these?"), false), (nil, false)] as [(OrgDecisionAck.Question?, Bool)] {
            KeptWrites.eraseAll()
            let first = OrgDecisionAcks(wait: 600)
            var ids: [String] = []
            first.post = { words, _ in ids.append(words.messageId); throw lost }
            first.press(key, press(on: asked, now: { asked }) { await first.send($0) })
            first.suspendForBackground()
            await until { KeptWrites.all().first?.unsure == true && ids.count == 1 }
            let kept = try XCTUnwrap(KeptWrites.all().first)
            KeptWrites.endRun()
            await until { first.stages.isEmpty && first.waiting.isEmpty }
            XCTAssertEqual(KeptWrites.all(), [kept])

            let next = OrgDecisionAcks(wait: 600)
            var away = true
            next.asks = { _, pressed in
                XCTAssertEqual(pressed, .init(on: asked, place: .letter(id: "lt-1")))
                if away { throw lost }
                return now
            }
            next.post = { words, _ in ids.append(words.messageId); return .taken }
            let going = Task { for w in KeptWrites.left() { await next.resume(w) } }
            await until { next.waiting[key] == kept.id }
            XCTAssertEqual(next.waiting[key], kept.id, "its page says nothing")
            XCTAssertNil(next.stages[key], "it reads as acknowledged")
            // Pressed again meanwhile: it is that one.
            next.press(key, press(on: asked, now: { asked }) { await next.send($0) })
            XCTAssertEqual(KeptWrites.all().map(\.id), [kept.id])
            away = false
            KeptWrites.wake()
            await going.value
            XCTAssertEqual(ids.count, goes ? 2 : 1, "\(String(describing: now))")
            XCTAssertEqual(Set(ids).count, 1)
            XCTAssertTrue(next.waiting.isEmpty)
            XCTAssertEqual(KeptWrites.all(), [])
        }
    }

    func testAnAnswerOfHisGoesInsteadOfTheAcknowledgeThatWaits() {
        let key = OrgDecisionAck.letterKey("lt-9"), replies = LetterReplyStore()
        var went = 0
        press(acks, key) { went += 1 }
        XCTAssertNotNil(replies.beginSend(letterId: "lt-9", text: "Oak, please."))
        XCTAssertNil(acks.stages[key])
        acks.suspendForBackground()
        XCTAssertEqual(went, 0)
    }

    /// The server closes nothing that was answered meanwhile, and says so: no failure, and no second try.
    func testOneAnsweredElsewhereMeanwhileIsNoFailure() async {
        func refused(_ status: Int, _ code: String) -> APIError { .server(status: status, code: code, message: "It was answered a moment ago.", serverHash: nil, serverContent: nil) }
        let key = OrgDecisionAck.boardKey("t-7", "c-\(UUID().uuidString)")
        let one = OrgDecisionAcks(wait: 600)
        var ids: [String] = []
        for code in ["choice_answered", "already_answered", "question_changed"] {
            one.post = { words, _ in ids.append(words.messageId); throw refused(409, code) }
            let came = await sends(one, key)
            XCTAssertEqual(came, .elsewhere, code)
            XCTAssertEqual(Set(ids).count, ids.count, "its id is spent")
        }
        one.post = { _, _ in throw refused(409, "not_sent") }
        let other = await sends(one, key)
        XCTAssertEqual(other, .failed)
        XCTAssertFalse(OrgThreadsStore.FollowUpOutcome.elsewhere.went, "the card takes its grey back")
    }

    /// On record and not handed on, it answers nothing: a thread and the chat say so, and the next try is the same send.
    func testALettersWordsThatReachedNobodyAreNotSent() {
        XCTAssertEqual(OrgThreadsStore.notSentWords(OrgThreadHeld.notHandedOn), "Not sent: the task that asked could not be reached. Try again.")
        XCTAssertFalse(SendAttemptIds.spends(OrgThreadHeld.notHandedOn))
        XCTAssertFalse(OrgDecisionAck.isElsewhere(OrgThreadHeld.notHandedOn))
    }

    // MARK: - A letter's note

    private func pictures(_ count: Int) throws -> [SelectedImage] {
        let jpeg = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).jpegData(withCompressionQuality: 0.8) { $0.fill(CGRect(x: 0, y: 0, width: 4, height: 4)) }
        return try (0..<count).map { _ in try XCTUnwrap(SelectedImage(jpegData: jpeg)) }
    }

    func testANoteJoinsTheReplyAndWhatFindsNoRoomStaysTheNotes() throws {
        let store = LetterReplyStore(), note = LetterReplyStore.noteKey("lt-1"), had = try pictures(3), new = try pictures(4)
        store.setDraft("Two of them.", for: "lt-1")
        store.setImages(had, for: "lt-1")
        store.setDraft("Oak is fine. ", for: note)
        store.setImages(new, for: note)
        store.joinNote("lt-1")
        XCTAssertEqual(store.draft(for: "lt-1"), "Two of them. Oak is fine.")
        XCTAssertEqual(store.images(for: "lt-1").map(\.id), (had + new.prefix(2)).map(\.id))
        XCTAssertEqual(store.draft(for: note), "")
        XCTAssertEqual(store.images(for: note).map(\.id), new.suffix(2).map(\.id), "not lost")
        // That reply went: the rest joins the next one.
        XCTAssertNotNil(store.beginSend(letterId: "lt-1", text: "Two of them. Oak is fine.", images: store.images(for: "lt-1")))
        XCTAssertEqual(store.images(for: note).count, 2)
        store.joinNote("lt-1")
        XCTAssertEqual(store.images(for: "lt-1").map(\.id), new.suffix(2).map(\.id))
        XCTAssertTrue(store.images(for: note).isEmpty)
    }

    func testANotesWordsThatDoNotFitStayWhereTheyAre() {
        let store = LetterReplyStore(), note = LetterReplyStore.noteKey("lt-1"), long = String(repeating: "a", count: 3_990)
        store.setDraft(long, for: "lt-1")
        store.setDraft("Oak is fine.", for: note)
        store.joinNote("lt-1")
        XCTAssertEqual(store.draft(for: "lt-1"), long)
        XCTAssertEqual(store.draft(for: note), "Oak is fine.")
        store.setDraft("", for: "lt-1")
        store.joinNote("lt-1")
        XCTAssertEqual(store.draft(for: "lt-1"), "Oak is fine.")
        XCTAssertEqual(store.draft(for: note), "")
    }

    // MARK: - The lighter page

    private func reply(_ id: String, _ at: String, _ ask: String, _ options: String, more: String = "") -> String {
        #"{"id":"rp-\#(id)","name":"A1","at":"2026-12-23T\#(at):00.000Z","text":"\#(ask)","kind":"ask","from":"answer","askId":"ask-\#(id)","ask":"\#(ask)","options":[\#(options)]\#(more)}"#
    }
    private func his(_ id: String, _ at: String, _ text: String, _ req: Int?, _ replies: String = "") -> String {
        #"{"id":"tm-\#(id)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","via":"chat"\#(req.map { #","req":\#($0)"# } ?? ""),"replies":[\#(replies)]}"#
    }
    /// Two questions wait: the card's own (Which posts?) and one before it. `closed`: as the server has it once he acknowledged
    /// that one; `again`: the agent asked it once more since, under his Acknowledge.
    private func questions(closed: Bool = false, again: Bool = false) throws -> OrgThread {
        let closed = closed || again
        let acted = closed ? #","acted":{"at":"2026-12-23T09:30:00.000Z","how":"close","ended":true}"# : ""
        let json = #"{"id":"th-1","title":"The rose garden","state":"\#(closed && !again ? "answered" : "needs")","one_card":true,"askId":"ask-\#(again ? 4 : 2)","ask":"\#(again ? "Which posts, now that it rained?" : "Which posts?")","createdAt":"2026-12-23T08:00:00.000Z","#
            + #""updatedAt":"2026-12-23T09:50:00.000Z","options":[{"id":"o1","label":"Oak"},{"id":"o2","label":"Chestnut","recommended":true}],"status5":{"thread":"decide","messages":{"rp-1":"decide","rp-2":"\#(closed ? "acknowledged" : "decide")"\#(again ? #","rp-4":"decide""# : "")}},"#
            + #""messages":[\#(his("1", "09:00", "How often?", 1, reply("1", "09:05", "Morning or evening?", #""Morning","Evening""#))),"#
            + #"\#(his("2", "09:10", "And the posts?", 2, reply("2", "09:15", "Which posts?", #""Oak","Chestnut""#, more: acted)))\#(closed ? "," + his("3", "09:30", OrgDecisionAck.text, again ? 3 : nil, again ? reply("4", "09:40", "Which posts, now that it rained?", #""Oak","Chestnut""#) : "") : "")]}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    private func light(_ t: OrgThread, sent: [OrgThreadSent] = [], look: OrgLightCard.Visit = .init(), _ stay: OrgLightCard.Stay = .init()) -> OrgLightCard {
        let boxes = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Date(), byReply: true, sent: sent, aside: true)
        return OrgLightCard.of(.init(thread: t, boxes: boxes, now: Date(), sent: sent, visit: look, stay: stay))
    }

    func testOnlyTheQuestionHeAcknowledgedReadsSoFromHisPressOn() throws {
        let t = try questions()
        for (name, at) in [(OrgDecisionAck.askKey("ask-1", in: "th-1"), 0), (OrgDecisionAck.askKey("ask-2", in: "th-1"), 1)] {
            for (stage, undo) in [(OrgDecisionAcks.Stage.undoable, OrgLightCard.Undo.decision as OrgLightCard.Undo?), (.sending, nil)] {
                let rows = light(t, OrgLightCard.Stay(acks: [name: stage])).rows
                XCTAssertEqual(rows[at].state, .ended(.init(word: "Acknowledged", undo: undo)))
                XCTAssertEqual(rows[1 - at].state, .decides)
                XCTAssertNotNil(rows[at].decision, "its choices stand where they were")
            }
        }
        XCTAssertEqual(light(t).rows.map(\.state), [.decides, .decides], "taken back, or not sent, both wait")
    }

    func testEachQuestionIsNamedAsWordsForItNameIt() throws {
        let rows = light(try questions()).rows
        let own = try XCTUnwrap(rows[1].decision?.asked), older = try XCTUnwrap(rows[0].decision?.asked)
        XCTAssertEqual(own.press(nil), OrgThreadPress(ask: "ask-2", pick: nil))
        XCTAssertNil(own.to)
        XCTAssertNil(older.press(nil), "one before it goes to the reply that asks it")
        XCTAssertEqual(older.to, .init(re: "tm-1", at: nil, reply: "A1"))
        XCTAssertNotEqual(OrgDecisionAck.key(own, on: try questions()), OrgDecisionAck.key(older, on: try questions()))
    }

    func testOnceItWentTheCardSaysAcknowledgedAndNeverDrawsItsWords() throws {
        let t = try questions(), row = light(t).rows[1], look = OrgLightCard.Visit()
        // On its way: the row the send keeps is no message of his.
        let going = OrgThreadSent(OrgDecisionAck.text, on: t, ref: nil, says: OrgLightCard.on(row.box, of: t, visit: look.id), now: Date())
        let during = light(t, sent: [going], look: look)
        XCTAssertEqual(during.rows.map { $0.state.ended?.word }, [nil, "Acknowledged"])
        XCTAssertFalse(during.rows.flatMap(\.box.messages).contains { OrgDecisionAck.reads($0.text) })
        XCTAssertEqual(light(t, OrgLightCard.Stay(chose: OrgStatusWords.acknowledged)).rows[1].state, .ended(.init(word: "Acknowledged")))
        // As the server has it then.
        let after = light(try questions(closed: true))
        let all = after.rows + after.past.flatMap(\.rows)
        XCTAssertFalse(all.flatMap(\.box.messages).contains { OrgDecisionAck.reads($0.text) })
        XCTAssertEqual(all.first { $0.box.text == "Which posts?" }?.state.ended?.word, "Acknowledged")
    }

    func testDrawnAgainItIsNoMessageOfHisOnAnyCard() throws {
        for t in [try questions(closed: true), try questions(again: true)] {
            for byReply in [true, false] {
                let b = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Date(), byReply: byReply, aside: true)
                let all = b.open + b.earlier + [b.decision].compactMap { $0 }
                XCTAssertFalse(all.flatMap(\.drawn.messages).contains { OrgDecisionAck.reads($0.text) })
                for name in all.map(OrgThreadBoxes.questionName) { XCTAssertFalse(name.hasPrefix("I acknowledged"), name) }
                XCTAssertFalse(b.open.contains { $0.kind == .waiting && $0.waits && !$0.messages.contains { !OrgDecisionAck.reads($0.text) } }, "nothing waits for an answer to it")
            }
            let card = light(t)
            for r in card.rows + card.past.flatMap(\.rows) {
                XCTAssertFalse(r.name.hasPrefix("I acknowledged"), r.name)
                XCTAssertFalse(r.box.messages.contains { OrgDecisionAck.reads($0.text) })
            }
            XCTAssertEqual(OrgThreadModel.numbers(t), ["tm-1": 1, "tm-2": 2], "it is counted as no message of his")
            let his = try XCTUnwrap(t.messages.last)
            XCTAssertEqual(OrgCardStream.liveSlot(open: [], shown: [], his: his), .own(key: his.id, messages: []), "nor drawn over the answer being written")
            // What he writes later under it names no words of his.
            var later = t
            later.messages.append(OrgThreadMessage(id: "tm-9", at: "2026-12-23T10:00:00.000Z", text: "Oak after all.", via: "follow-up", re: his.id))
            let own = OrgThreadBoxes.Box(key: "tm-9", kind: .waiting, messages: [later.messages.last!], text: nil, at: "2026-12-23T10:00:00.000Z")
            XCTAssertNil(OrgKeysBelow.repliesTo(later.messages.last!, in: later, drawn: [own]))
        }
        let again = light(try questions(again: true)).rows.first { $0.state == .decides && $0.decision?.asked.id == "ask-4" }
        XCTAssertEqual(again?.box.messages, [], "the question asked again stands alone")
    }

    func testAnAcknowledgedQuestionSaysSoAndIsNoWorkOfTheAgents() throws {
        for t in [try questions(closed: true), try questions(again: true)] {
            let b = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Date(), byReply: true, aside: true)
            let it = try XCTUnwrap((b.open + b.earlier).first { $0.text == "Which posts?" })
            XCTAssertNil(it.did, "neither Replied nor Chose")
            XCTAssertEqual(OrgKeysBelow.status(it, earlier: false, closed: false, served: t.status5?.boxes).word, "Acknowledged")
        }
        func head(_ served: String, decision: Bool = true) -> OrgKeysBelow.Status? {
            let own = OrgThreadBoxes.Box(key: "decision", kind: .decision, messages: [], text: "Which posts?", at: "")
            return OrgKeysBelow.headStatus(served: served, boxes: .init(decision: decision ? own : nil, open: [], earlier: []), closed: false, snoozed: false, cardKey: false, decided: true, acked: true)
        }
        XCTAssertEqual(head("decide"), .acknowledged, "from his press on")
        XCTAssertEqual(head("done", decision: false), .done, "as the server says it then")
        // The phone's own guess, with nothing left to decide, and with a question of his that has no answer.
        let one = OrgThreadModel.optimistic(try questions(), .decisionAck(ask: "ask-1"), now: Date())
        XCTAssertEqual(OrgThreadModel.optimistic(one, .decisionAck(ask: "ask-2"), now: Date()).status5?.thread, "done")
        var owed = one
        owed.messages.append(OrgThreadMessage(id: "tm-8", at: "2026-12-23T09:40:00.000Z", text: "And the gate?", via: "chat", req: 8))
        XCTAssertEqual(OrgThreadModel.optimistic(owed, .decisionAck(ask: "ask-2"), now: Date()).status5?.thread, "wip")
    }

    func testTheSecondTapOfADoubleTapTakesNothingBack() {
        let came = Date()
        XCTAssertFalse(OrgAckStay.undoTakes(cameAt: came, now: came.addingTimeInterval(0.2)))
        XCTAssertTrue(OrgAckStay.undoTakes(cameAt: came, now: came.addingTimeInterval(0.5)))
    }

    func testThePhonesOwnGuessClosesThatQuestionAlone() throws {
        let t = try questions(), now = Date()
        let own = OrgThreadModel.optimistic(t, .decisionAck(ask: "ask-2"), now: now)
        XCTAssertEqual(own.messages[1].replies?.list[0].acted?.how, "close")
        XCTAssertNil(own.messages[0].replies?.list[0].acted)
        XCTAssertEqual(own.state, "needs", "another question waits")
        let both = OrgThreadModel.optimistic(OrgThreadModel.optimistic(t, .decisionAck(ask: "ask-1"), now: now), .decisionAck(ask: "ask-2"), now: now)
        XCTAssertEqual(both.state, "answered", "never the agent's turn to work")
        XCTAssertNil(OrgThreadItems.reach(OrgDecisionAck.text, pick: nil, on: t), "it reads nothing else of the Request")
    }

    func testAQuestionAnsweredElsewhereMeanwhileIsClosedNoSecondTime() throws {
        XCTAssertEqual(OrgDecisionAck.question(.init(id: "ask-2"), on: try questions()), on("Which posts?"))
        XCTAssertEqual(OrgDecisionAck.question(.init(id: "ask-1", to: .init(re: "tm-1", at: nil, reply: "A1")), on: try questions()), on("Morning or evening?", ["Morning", "Evening"]))
        XCTAssertNil(OrgDecisionAck.question(.init(id: "ask-2"), on: try questions(closed: true)))
        XCTAssertNil(OrgDecisionAck.question(.init(id: "ask-9"), on: try questions()), "another question of its card")
        XCTAssertNil(OrgDecisionAck.question(.init(id: "ask-2"), on: nil), "a list that does not hold it cannot tell")
    }

    // MARK: - A letter's, and a Board's

    func testALettersAndABoardsQuestionAreClosedTheirOwnWay() {
        let l = OrgThreadHeld.letter(.init(id: "lt-1", task: "t-9", options: [])), c = OrgThreadHeld.choice(.init(board: "t-7", id: "c-1", options: []))
        XCTAssertEqual(l.way(OrgDecisionAck.text, pick: nil), .letterWords(id: "lt-1", text: OrgDecisionAck.text))
        XCTAssertEqual(c.way(OrgDecisionAck.text, pick: nil), .board(owner: "t-7", id: "c-1", option: nil, text: OrgDecisionAck.text))
    }

    func testALetterHeAcknowledgedSaysSoAndOneOnlyAKeySettlesHasNone() throws {
        XCTAssertTrue(try letter("").takesAck(replyEnds: true))
        XCTAssertFalse(try letter("").takesAck(replyEnds: false), "words written back end none there")
        XCTAssertFalse(try letter(#","sender":{"pluginId":"p"}"#).takesAck(replyEnds: true))
        let closed = try letter(#","thread":[{"from":"human","text":"\#(OrgDecisionAck.text)","at":1766480100000}]"#)
        XCTAssertFalse(closed.takesAck(replyEnds: true))
        XCTAssertEqual(closed.endedWord, "Acknowledged")
    }

    // MARK: - The ask on a task

    func testOnlyADecisionOfATaskHasTheKey() throws {
        XCTAssertNotNil(cardKey("ask", "i"))
        XCTAssertNil(cardKey("ask", "i", session: false))
        XCTAssertNotNil(cardKey("choice", "i", board: "t-7", session: false))
        XCTAssertNil(cardKey("choice", "i"), "it does not say on which Board")
        for kind in ["approval", "permission", "question"] { XCTAssertNil(cardKey(kind, "i"), kind) }
        XCTAssertTrue(OrgDecisionAck.reads(ActionNeededModel.sessionMessage(.sessionAnswer, summary: "Which?", text: OrgDecisionAck.text)))
    }

    /// The task's card says of a letter what its own page says, and nothing of one it does not know.
    func testALetterHasTheKeyOnItsTasksCardAsOnItsOwnPage() throws {
        XCTAssertNil(cardKey("letter", "lt-1"), "the letter is not here to tell")
        XCTAssertNil(cardKey("letter", "lt-2", letter: try letter()))
        for one in [try letter(), try letter(#","sender":{"pluginId":"p"}"#), try letter(#","items":[{"id":"m1"}]"#), try letter(actions: ""), try letter(#","answered":{"actionId":"a"}"#)] {
            for ends in [true, false] { XCTAssertEqual(cardKey("letter", "lt-1", letter: one, replyEnds: ends) != nil, one.takesAck(replyEnds: ends)) }
        }
        XCTAssertNil(cardKey("letter", "lt-1", letter: try letter(#","sender":{"pluginId":"p"}"#)), "only its own approval ends it")
    }

    func testOnlyAnAnswerThatWentIsMarkedOnTheTasksCard() {
        func receipt(_ status: String, held: Bool? = nil) -> OrgDecisionAck.Receipt { OrgDecisionAck.receipt(.init(status: status, reason: nil, sessionId: nil, messageId: nil, held: held)) }
        XCTAssertEqual(receipt("queued"), .taken)
        XCTAssertEqual(receipt("pending", held: true), .queued, "kept for a Mac that is away: the card says it waits")
        XCTAssertEqual(receipt("failed"), .failed)
        XCTAssertNil(ActionNeededModel.line(.taken), "over: marked")
        XCTAssertEqual(ActionNeededModel.line(.queued), ActionNeededModel.heldLine, "the question stays, with the line that it waits")
        XCTAssertEqual(ActionNeededModel.line(.failed), OrgDecisionAck.notSent)
    }

    func testALateAnswerLeavesHimOnThePageHeIsOn() {
        let on = ActionNeededModel.stays(["a", "b", "c"], at: ("b", 1))
        XCTAssertEqual(on?.id, "b")
        XCTAssertEqual(on?.index, 1)
        XCTAssertEqual(ActionNeededModel.stays(["a", "b"], at: nil)?.id, "a", "the first page, never one he did not open")
        XCTAssertNil(ActionNeededModel.stays([], at: nil))
    }

    // MARK: - A session's queue

    func testInAQueueItSaysWhatItIsAndCanOnlyBeTakenBack() {
        let ask = SessionQueuedMessage(id: "q1", message: ActionNeededModel.answerMessage(summary: "Which posts?", words: OrgDecisionAck.text), status: "pending")
        let bare = SessionQueuedMessage(id: "q2", message: OrgDecisionAck.text, status: "pending"), words = SessionQueuedMessage(id: "q3", message: "Oak", status: "pending")
        XCTAssertEqual([ask, bare, words].map(\.rowText), ["Acknowledged: Which posts?", "Acknowledged", "Oak"])
        XCTAssertEqual([ask, bare, words].map(\.canEdit), [false, false, true])
        XCTAssertTrue([ask, bare].allSatisfy(\.canWithdraw))
    }

    // MARK: - The chat

    func testItsWordsAreNoBubbleInTheChat() async {
        let said = [OrgDecisionAck.text, "Oak"].enumerated().map { ChatMessage(id: "m\($0)", role: "user", text: $1, createdAt: "2026-12-29T09:00:00.000Z", kind: nil) }
        func rows(_ all: [ChatMessage]) async -> Int {
            await TimelineLayoutActor().buildSnapshot(TimelineInput(messages: all, streaming: false, liveText: "", liveTextTruncated: false, showLoadEarlier: false,
                                                                    width: 390, expandedRowIDs: [], listHidden: false, cards: nil)).rows.count
        }
        let one = await rows([said[1]]), both = await rows(said)
        XCTAssertEqual(both, one)
        XCTAssertGreaterThan(one, 0)
    }

    private func model(_ outcome: OrgThreadsStore.FollowUpOutcome) throws -> ChatCardsModel {
        let json = #"{"id":"\#(shop)","title":"Northwind workshop","state":"needs","one_card":true,"askId":"ask-1","ask":"Which colour do you want?","options":[{"id":"a","label":"Warm white","recommended":true}],"#
            + #""shown":true,"reply":"\#(words)","replyAt":"2026-12-29T09:00:00.000Z","messages":[{"id":"tm-aaaaaa","at":"2026-12-29T08:50:00.000Z","text":"When?","via":"chat","answer":{"text":"\#(words)","at":"2026-12-29T09:00:00.000Z"}}],"#
            + #""createdAt":"2026-12-29T08:50:00.000Z","updatedAt":"2026-12-29T09:05:00.000Z"}"#
        let list = [try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))]
        let store = OrgThreadsStore(taskId: task, threads: list, cache: nil, read: { OrgThreadsRead(threads: list, shownCount: nil) }, tasks: { nil }, askRead: {})
        return ChatCardsModel(taskId: task, sessionId: "s-decision-ack", threads: store) { [weak self] one in
            self?.sent.append(one)
            return outcome
        }
    }
    /// The chat's page as it is drawn now: the question of the card, whether Undo stands there, and the card's foot.
    private func drawn(_ m: ChatCardsModel) throws -> (choice: ChatCardFact.Choice, undo: Bool, foot: TimelineCardFoot) {
        var said = ChatMessage(id: "m", role: "assistant", text: words, createdAt: "2026-12-29T09:00:00.000Z", kind: nil)
        said.cards = [ReplyCardPlace(thread: shop, from: 0, to: words.utf16.count)]
        let cards = m.cards(messages: [said], liveText: ""), answer = try XCTUnwrap(cards.facts[shop]?.answers.first { $0.choice != nil })
        let key = TimelineCards.foldKey(shop, answer.key), choice = try XCTUnwrap(answer.choice)
        XCTAssertTrue(cards.acksDecisions)
        return (choice, cards.undoable.contains(key),
                TimelineCardFoot(card: "c", threadId: shop, title: "Northwind workshop", answer: answer.key, line: "", draftKey: OrgThreadFollowUpDraft.boxKey(card: card, box: answer.key),
                                 cardKey: card, said: words, rowAt: nil, asks: choice.word == nil ? choice : nil, key: .none, takesWords: true, stacked: false))
    }

    func testOnACardOfTheChatItGoesWithNoOptionAndNothingHeTyped() async throws {
        let m = try model(.taken)
        ComposerDrafts.shared.setDraft("Only for the workshop", key: card)
        m.act(.ackDecision(try drawn(m).foot))
        var now = try drawn(m)
        XCTAssertEqual(now.choice.word, "Acknowledged")
        XCTAssertTrue(now.undo)
        XCTAssertNil(OrgOptionButtons.taken(now.choice.options, answered: now.choice.word, picked: now.choice.picked), "no option reads as taken")
        // Taken back: nothing went, and it asks as before.
        await m.undo(now.foot)
        now = try drawn(m)
        XCTAssertNil(now.choice.word)
        XCTAssertTrue(sent.isEmpty)

        m.act(.ackDecision(now.foot))
        acks.suspendForBackground()
        await until { acks.stages.isEmpty }
        let one = try XCTUnwrap(sent.first)
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(one.text, OrgDecisionAck.text)
        XCTAssertEqual(one.asked.press(one.pick), OrgThreadPress(ask: "ask-1", pick: nil))
        XCTAssertTrue(one.images.isEmpty)
        XCTAssertEqual(ComposerDrafts.shared.draft(card), "Only for the workshop")
        XCTAssertNotEqual(one.draftKey, card)
        now = try drawn(m)
        XCTAssertEqual(now.choice.word, "Acknowledged")
        XCTAssertFalse(now.undo, "it went: it cannot be taken back here")
    }

    func testOneKeptForHisMacClosesNothingYetAndSaysThatItWaits() async throws {
        let m = try model(.queued), foot = try drawn(m).foot
        m.act(.ackDecision(foot))
        acks.suspendForBackground()
        await until { acks.stages.isEmpty }
        XCTAssertEqual(sent.count, 1)
        XCTAssertNil(try drawn(m).choice.word, "it reads as closed")
        XCTAssertEqual(m.notes[foot.foldKey], ChatCardsModel.queued)
    }

    /// The server has the question in other words by now: it waits again, and nothing is said of a failure.
    func testOneWhoseQuestionChangedAsksAgainAndSaysNoFailure() async throws {
        let m = try model(.elsewhere), foot = try drawn(m).foot
        m.act(.ackDecision(foot))
        acks.suspendForBackground()
        await until { acks.stages.isEmpty }
        XCTAssertEqual(sent.count, 1)
        XCTAssertNil(try drawn(m).choice.word, "it reads as closed")
        XCTAssertNil(m.notes[foot.foldKey])
    }

    func testOneThatDidNotGoAsksAgainAndSaysSo() async throws {
        let m = try model(.notSent(nil)), foot = try drawn(m).foot
        m.act(.ackDecision(foot))
        acks.suspendForBackground()
        await until { acks.stages.isEmpty }
        XCTAssertEqual(sent.count, 1)
        XCTAssertNil(try drawn(m).choice.word, "it reads as closed")
        XCTAssertEqual(m.notes[foot.foldKey], OrgDecisionAck.notSent)
    }
}
