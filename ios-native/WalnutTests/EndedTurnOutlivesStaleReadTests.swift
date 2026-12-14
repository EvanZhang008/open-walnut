import XCTest
@testable import Walnut

/// What the page shows of a turn stays until a transcript read holds it (2026-12-08, the
/// owner's phone: the AI's reply showed for a second and then went away, and the message
/// he had sent still read Queued).
///
/// The computer that builds the session's page was asleep, so the replica answered the
/// turn-end read from its synced copy, saved before the turn. The page took any read with
/// rows in it as the turn's own and retired what the stream had drawn: the reply went
/// away, and the sent message, which that copy does not name, kept its Queued. Only a
/// zero-row read was known to carry nothing.
///
/// The class: a read the leader did not build may be older than the page. It retires a
/// thing the stream drew only when its new rows hold that thing's words
/// (`SessionConversationStore.carried`), and it never takes away saved rows the page holds
/// past its end. `oldReads` lists the members; the scan at the end fails on a second place
/// that retires stream-drawn rows without asking.
@MainActor
final class EndedTurnOutlivesStaleReadTests: XCTestCase {
    private typealias Message = SessionTranscript.Message

    private func event(_ name: String, _ json: String = "{}") -> SSEEvent {
        SSEEvent(id: nil, event: name, data: json)
    }

    private func store(_ tag: String) -> (SessionConversationStore, MockSessionSendTransport) {
        let transport = MockSessionSendTransport()
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "stale-\(tag)"), transport: transport)
        return (store, transport)
    }

    private func shape(_ messages: [ChatMessage]) -> [String] {
        messages.map { m in
            switch m.kind {
            case .tool: return "tool:\(m.text)"
            case .thinking: return "thinking"
            default: return "\(m.role):\(m.text)"
            }
        }
    }

    /// What the page holds before the turn: the copy every old read below is made from.
    private static let before: [Message] = [
        Message(role: "user", text: "Earlier question", timestamp: "2026-12-08T16:49:00.000Z", kind: nil),
        Message(role: "assistant", text: "Earlier answer", timestamp: "2026-12-08T16:49:22.562Z", kind: nil),
    ]
    private static let beforeShape = ["user:Earlier question", "assistant:Earlier answer"]

    private static func mine(_ words: String, id: String?, at time: String) -> Message {
        var row = Message(role: "user", text: words, timestamp: time, kind: nil)
        row.walnutMessageId = id
        return row
    }

    /// Reads that hold nothing of the answer to a message sent after `before`, by what a
    /// server can answer with when the leader is out of reach. `sent` is the message's id.
    /// A new way to answer with an older copy is a new row here.
    private static func oldReads(sent id: String?) -> [(what: String, rows: [Message], truncated: Bool)] {
        [
            ("a zero-row read", [], false),
            ("the whole copy saved before the turn", before, false),
            ("the newest row of that copy alone (a `since` read of it)", [before[1]], false),
            ("a cut tail of that copy", [before[1]], true),
            ("a copy saved after the message went in and before any answer",
             before + [mine("Hi", id: id, at: "2026-12-08T17:46:54.421Z")], false),
            ("a copy saved while the turn still ran, with its first words only",
             before + [mine("Hi", id: id, at: "2026-12-08T17:46:54.421Z"),
                       Message(role: "assistant", text: "Let me look.", timestamp: "2026-12-08T17:46:56.059Z", kind: nil)], false),
        ]
    }

    /// A read the leader did not build: the replica's own fallback, the saved copy, a slim poll.
    private func read(_ store: SessionConversationStore, _ rows: [Message], truncated: Bool = false,
                      leaderBuilt: Bool = false, settled: Bool = false) {
        store.reconcile(SessionTranscript(sessionId: "stale", exportedAt: "x", truncated: truncated, messages: rows),
                        leaderBuilt: leaderBuilt, settled: settled)
    }

    /// The turn as its host saved it, after `before`.
    private func savedTurn(sent id: String?, words: String = "Hi", reply: [String] = ["Here."]) -> [Message] {
        var rows = Self.before
        if let id { rows.append(Self.mine(words, id: id, at: "2026-12-08T17:46:54.421Z")) }
        for (i, text) in reply.enumerated() {
            rows.append(Message(role: "assistant", text: text, timestamp: "2026-12-08T17:46:5\(6 + i).059Z", kind: nil))
        }
        return rows
    }

    private func answer(_ store: SessionConversationStore, _ blocks: String...) {
        store.handle(event("turn-start"))
        for text in blocks.isEmpty ? ["Here."] : blocks {
            store.handle(event("text-delta", #"{"delta":"\#(text)"}"#))
        }
        store.flushPendingDelta()
        store.handle(event("turn-end"))
    }

    /// The saved rows a page shows, without the user rows a copy may or may not name.
    private func replies(_ store: SessionConversationStore) -> [String] {
        store.messages.filter { !$0.isUser }.map(\.text)
    }

    // MARK: - The owner's case: a message sent to an idle session, answered, then old reads

    func testASentMessagesAnswerOutlivesEveryReadThatDoesNotHoldIt() async throws {
        for index in Self.oldReads(sent: nil).indices {
            let (store, sends) = store("sent")
            read(store, Self.before)
            let sent = await store.send("Hi")
            XCTAssertTrue(sent)
            let id = try XCTUnwrap(sends.messageIds.compactMap { $0 }.first)
            let old = Self.oldReads(sent: id)[index]
            answer(store, "Let me look. ", "Here.")
            let reply = "Let me look. Here."
            XCTAssertEqual(shape(store.messages), Self.beforeShape + ["user:Hi", "assistant:\(reply)"])
            // The turn-end read, and the reads after it, answer from the old copy.
            for round in 1...3 {
                read(store, old.rows, truncated: old.truncated)
                XCTAssertEqual(store.messages.filter { $0.text == reply }.count, 1, "\(old.what), read \(round): the answer stays, once")
                XCTAssertEqual(store.messages.filter { $0.isUser && $0.text == "Hi" }.count, 1, "\(old.what), read \(round): the message, once")
                XCTAssertEqual(store.messages.last?.text, reply, "\(old.what), read \(round): the answer is the last thing on the page")
                XCTAssertEqual(Array(shape(store.messages).prefix(2)), Self.beforeShape, "\(old.what), read \(round)")
            }
            // The read that holds the turn replaces all of it with the saved rows, once.
            read(store, savedTurn(sent: id, reply: ["Let me look.", "Here."]))
            XCTAssertEqual(shape(store.messages), Self.beforeShape + ["user:Hi", "assistant:Let me look.", "assistant:Here."],
                           "\(old.what): then the saved rows, nothing twice")
            XCTAssertFalse(store.messages.contains { $0.id.hasPrefix("provisional-") || $0.id.hasPrefix("pending-") || $0.id.hasPrefix("sent-run") },
                           "\(old.what): every row is the transcript's own: \(store.messages.map(\.id))")
            XCTAssertEqual(store.messages.first { $0.text == "Hi" }?.walnutMessageId, id)
        }
    }

    // MARK: - A turn the page did not start (another device's message, a peer's)

    func testAnAnswerWithNoSendOfThisPageOutlivesEveryReadThatDoesNotHoldIt() {
        for old in Self.oldReads(sent: "qm-elsewhere") {
            let (store, _) = store("no-send")
            read(store, Self.before)
            answer(store, "Let me look. ", "Here.")
            let reply = "Let me look. Here."
            XCTAssertEqual(replies(store), ["Earlier answer", reply])
            for round in 1...3 {
                read(store, old.rows, truncated: old.truncated)
                XCTAssertEqual(store.messages.filter { $0.text == reply }.count, 1, "\(old.what), read \(round): the answer stays")
                XCTAssertEqual(store.messages.last?.text, reply, "\(old.what), read \(round)")
            }
            read(store, savedTurn(sent: "qm-elsewhere", reply: ["Let me look.", "Here."]))
            XCTAssertEqual(replies(store), ["Earlier answer", "Let me look.", "Here."], "\(old.what): then the saved rows, once")
            XCTAssertFalse(store.messages.contains { $0.id.hasPrefix("provisional-") })
        }
    }

    // MARK: - A message sent during the turn: every stretch of it keeps its place

    func testAMidTurnMessageAndBothStretchesOutliveEveryReadThatDoesNotHoldThem() async {
        // The copies without the message: with it, the first stretch is its saved row too.
        for old in Self.oldReads(sent: nil).prefix(4) {
            let (store, _) = store("mid-turn")
            read(store, Self.before)
            store.handle(event("turn-start"))
            store.handle(event("text-delta", #"{"delta":"Commentary one."}"#))
            store.flushPendingDelta()
            await store.send("Summarize it")
            store.handle(event("text-delta", #"{"delta":"Done."}"#))
            store.flushPendingDelta()
            store.handle(event("turn-end"))
            let drawn = Self.beforeShape + ["assistant:Commentary one.", "user:Summarize it", "assistant:Done."]
            XCTAssertEqual(shape(store.messages), drawn)
            for round in 1...2 {
                read(store, old.rows, truncated: old.truncated)
                XCTAssertEqual(shape(store.messages), drawn, "\(old.what), read \(round)")
            }
        }
    }

    // MARK: - Two turns answered while the copy stays old, then a copy with the first only

    func testACopyWithTheFirstTurnOnlyRetiresThatTurnAndKeepsTheSecond() async throws {
        let (store, sends) = store("two-turns")
        read(store, Self.before)
        await store.send("Hi")
        answer(store, "First.")
        read(store, Self.before)
        await store.send("Again")
        answer(store, "Second.")
        read(store, Self.before)
        let drawn = Self.beforeShape + ["user:Hi", "assistant:First.", "user:Again", "assistant:Second."]
        XCTAssertEqual(shape(store.messages), drawn)
        // The copy catches up with the first turn.
        let ids = sends.messageIds.compactMap { $0 }
        var first = Self.before
        first.append(Self.mine("Hi", id: ids[0], at: "2026-12-08T17:46:54.421Z"))
        first.append(Message(role: "assistant", text: "First.", timestamp: "2026-12-08T17:46:59.059Z", kind: nil))
        read(store, first)
        XCTAssertEqual(shape(store.messages), drawn, "the first turn's saved rows, once, and the second turn as drawn")
        XCTAssertEqual(store.messages.first { $0.text == "First." }?.id.hasPrefix("assistant|"), true, "the first answer is its saved row")
        // Then with the second.
        var both = first
        both.append(Self.mine("Again", id: ids[1], at: "2026-12-08T17:48:00.000Z"))
        both.append(Message(role: "assistant", text: "Second.", timestamp: "2026-12-08T17:48:05.000Z", kind: nil))
        read(store, both)
        XCTAssertEqual(shape(store.messages), drawn)
        XCTAssertFalse(store.messages.contains { $0.id.hasPrefix("sent-run") || $0.id.hasPrefix("pending-") || $0.id.hasPrefix("provisional-") })
    }

    // MARK: - Saved rows the page holds outlive an older copy too

    func testSavedRowsThePageHoldsOutliveAnOlderCopy() {
        let (store, _) = store("held")
        read(store, savedTurn(sent: "qm-a"), leaderBuilt: true)
        let held = shape(store.messages)
        for old in Self.oldReads(sent: nil).prefix(4) {
            read(store, old.rows, truncated: old.truncated)
            XCTAssertEqual(shape(store.messages), held, "\(old.what): the saved answer stays")
        }
        // The leader's own page is the session's word: rows it no longer has go.
        read(store, Self.before, leaderBuilt: true)
        XCTAssertEqual(shape(store.messages), Self.beforeShape)
    }

    // MARK: - The leader's own read is the session's word

    func testTheLeadersReadThatBringsNothingRetiresTheTurnOnceTheFileHadTimeToHoldIt() {
        let (store, _) = store("leader")
        read(store, Self.before, leaderBuilt: true)
        answer(store)
        // One that left right at the turn's end brings nothing: the answer stays.
        for _ in 1...3 { read(store, Self.before, leaderBuilt: true) }
        XCTAssertEqual(replies(store), ["Earlier answer", "Here."])
        // The replica's copy never is that word, however late.
        read(store, Self.before, leaderBuilt: false, settled: true)
        XCTAssertEqual(replies(store), ["Earlier answer", "Here."])
        // The leader's, started well after the end: the session saved no such reply.
        read(store, Self.before, leaderBuilt: true, settled: true)
        XCTAssertEqual(replies(store), ["Earlier answer"])
    }

    // MARK: - A long reply the copy keeps cut

    func testACopyThatKeepsTheReplyCutStillRetiresWhatWasDrawn() {
        let (store, _) = store("cut")
        read(store, Self.before)
        let long = (0..<900).map { "answer\($0) " }.joined() // about 9,000 characters, no stretch said twice
        answer(store, long)
        XCTAssertEqual(replies(store).count, 2)
        // The copy catches up: the reply's first 4,000 characters and the cut mark.
        let cut = String(long.prefix(4_000)) + "\u{2026}"
        read(store, savedTurn(sent: nil, reply: [cut]))
        XCTAssertEqual(replies(store), ["Earlier answer", cut], "the saved row alone, not the drawn one beside it")
    }

    func testTheLeadersReadWithTheSessionsNewRowsRetiresWhatWasDrawnWhateverItsWords() {
        let (store, _) = store("leader-words")
        read(store, Self.before, leaderBuilt: true)
        answer(store, "Here.")
        // The saved reply reads differently (the server left a line out of it).
        read(store, savedTurn(sent: nil, reply: ["Here, shortened."]), leaderBuilt: true)
        XCTAssertEqual(replies(store), ["Earlier answer", "Here, shortened."])
    }

    // MARK: - An unchanged old read does not redraw the page

    func testARepeatedOldReadLeavesThePageUntouched() async {
        let (store, _) = store("quiet")
        read(store, Self.before)
        await store.send("Hi")
        answer(store)
        read(store, Self.before)
        let ids = store.messages.map(\.id)
        var changes = 0
        withObservationTracking { _ = store.messages } onChange: { changes += 1 }
        read(store, Self.before)
        XCTAssertEqual(store.messages.map(\.id), ids, "every row keeps its identity")
        XCTAssertEqual(changes, 0, "an old read that changes nothing invalidates nothing")
    }

    // MARK: - The reasoning shown with the answer stays with it

    func testReasoningStaysWithAnAnswerTheReadDidNotHold() {
        let (store, _) = store("reasoning")
        read(store, Self.before)
        store.handle(event("turn-start"))
        store.handle(event("thinking", #"{"delta":"Weighing the options"}"#))
        store.handle(event("text-delta", #"{"delta":"Here."}"#))
        store.flushPendingDelta()
        store.handle(event("turn-end"))
        let reasoning = store.liveThinking
        XCTAssertFalse(reasoning.isEmpty, "the turn's reasoning is on the page")
        read(store, Self.before)
        XCTAssertEqual(store.liveThinking, reasoning, "an old read leaves the reasoning where it is")
        read(store, savedTurn(sent: nil))
        XCTAssertEqual(store.liveThinking, "", "the read that holds the turn takes it over")
    }

    // MARK: - The next turn does not take an owed answer for its own

    func testTheSameWordsInTheNextTurnStillGetTheirOwnRow() {
        let (store, _) = store("same-words")
        read(store, Self.before)
        answer(store, "Done.")
        read(store, Self.before)
        answer(store, "Done.")
        XCTAssertEqual(replies(store), ["Earlier answer", "Done.", "Done."], "each turn's answer is on the page")
    }

    // MARK: - What a read holds

    func testWhatAReadHoldsOfTheWordsThePageDrew() {
        func holds(_ saved: [String], _ drawn: String) -> Bool { SessionSentRuns.holds(saved, drawn: drawn) }
        XCTAssertTrue(holds(["Here."], "Here."))
        XCTAssertTrue(holds(["Let me look.", "Here."], "Let me look. Here."), "the turn's rows, one per message")
        XCTAssertTrue(holds(["Earlier answer", "Commentary one.", "Done."], "Done."), "the last stretch of a turn the read holds whole")
        XCTAssertTrue(holds(["Here is a long one\u{2026}"], "Here is a long one\u{2026}"), "both cut at the row limit")
        XCTAssertTrue(holds(["Here is a long one, and its saved row goes on"], "Here is a long one\u{2026}"), "drawn words cut, the row whole")
        XCTAssertFalse(holds([], "Here."))
        XCTAssertFalse(holds(["Let me look."], "Let me look. Here."), "a copy that stops before the last words")
        XCTAssertFalse(holds(["Here.", "Something else."], "Here."), "the saved replies do not end with them")
        XCTAssertFalse(holds(["Here."], ""), "nothing drawn is never held")
        // A row the server cut: the page drew all of the reply.
        let long = (0..<1_200).map { "word\($0) " }.joined()
        let cut = String(long.prefix(4_000)) + "\u{2026}"
        XCTAssertTrue(holds([cut], long), "the reply's first 4,000 characters")
        XCTAssertTrue(holds(["Earlier answer", "Let me look.", cut], "Let me look. " + long), "after the turn's earlier words")
        XCTAssertFalse(holds([cut], "Another reply. " + long), "the drawn words do not begin where the rows do")
        XCTAssertFalse(holds(["Wait\u{2026}"], "Wait, there is more."), "a short reply that ends in an ellipsis is no cut row")
    }

    func testHowMuchOfWhatWasDrawnAReadRetires() {
        func row(_ role: String, _ text: String, kind: ChatMessage.Kind? = nil) -> ChatMessage {
            ChatMessage(id: text, role: role, text: text, createdAt: "t", kind: kind)
        }
        /// `held` is what the page had saved, `brought` what the read adds to it.
        let earlier = [row("assistant", "Earlier answer")]
        func carried(_ drawn: [StreamDrawn], held: [ChatMessage]? = nil,
                     brought: [ChatMessage], leader: Bool = false) -> Int {
            SessionConversationStore.carried(drawn, brought: brought, merged: (held ?? earlier) + brought, leaderBuilt: leader, listHidden: false)
        }
        let run = StreamDrawn(text: nil, holdsRows: false, anchor: "pending-1")
        let reply = StreamDrawn(text: "Here.")
        let calls = StreamDrawn(text: nil, tools: ["Read"])
        // The owner's page: the message's run, then the reply.
        XCTAssertEqual(carried([run, reply], brought: []), 0, "an old copy: nothing goes, the message keeps its place")
        XCTAssertEqual(carried([run, reply], brought: [row("user", "Hi")]), 0, "the message alone is not the answer")
        XCTAssertEqual(carried([run, reply], brought: [row("user", "Hi"), row("assistant", "Here.")]), 2)
        XCTAssertEqual(carried([run, reply], held: [row("assistant", "Here.")], brought: []), 0,
                       "the turn before said the same words: an old copy still holds nothing of this one")
        XCTAssertEqual(carried([run, StreamDrawn(text: "Let me look. Here.")],
                               held: [row("assistant", "Let me look.")], brought: [row("assistant", "Here.")]), 2,
                       "words saved over two reads")
        XCTAssertEqual(carried([run, reply, run, StreamDrawn(text: "Second.")],
                               brought: [row("user", "Hi"), row("assistant", "Here.")]), 2, "the first turn only")
        // A run whose message is still a bubble keeps its place, and so does what follows it.
        var placed = run
        placed.holdsPlace = true
        XCTAssertEqual(carried([StreamDrawn(text: "Commentary one.", anchor: "pending-1", holdsPlace: true), StreamDrawn(text: "Done.")],
                               brought: [row("assistant", "Commentary one.")]), 0)
        XCTAssertEqual(carried([placed, reply], brought: [row("assistant", "Here.")]), 2, "a read that holds everything retires everything")
        // Calls with no words: only with a read that adds something of the session's and has them.
        XCTAssertEqual(carried([calls], held: [row("assistant", "Read", kind: .tool)], brought: []), 0,
                       "an old copy's own calls are an earlier turn's")
        XCTAssertEqual(carried([calls], brought: [row("assistant", "Read", kind: .tool)]), 1)
        XCTAssertEqual(carried([calls], brought: [row("assistant", "Grep", kind: .tool)]), 0)
        // Two turns that said the same words: the first one's row retires the first only.
        XCTAssertEqual(carried([run, StreamDrawn(text: "Done."), run, StreamDrawn(text: "Done.")],
                               brought: [row("user", "Hi"), row("assistant", "Done.")]), 2)
        XCTAssertEqual(carried([run, StreamDrawn(text: "Done."), run, StreamDrawn(text: "Done.")],
                               brought: [row("assistant", "Done."), row("user", "Again"), row("assistant", "Done.")]), 4)
        // Runs with nothing left in them go with any read that adds a row, never with an old copy.
        XCTAssertEqual(carried([run, run], brought: [row("user", "Hi")]), 2)
        XCTAssertEqual(carried([run, run], brought: []), 0)
        // Claude Code's own error notice: by its text among the new notices.
        let notice = StreamDrawn(text: "Claude Code: Prompt is too long", notice: true)
        XCTAssertEqual(carried([notice], brought: [ChatMessage.cliErrorNotice(text: "Claude Code: Prompt is too long", createdAt: "t", id: "n")]), 1)
        XCTAssertEqual(carried([notice], brought: [row("assistant", "Claude Code: Prompt is too long")]), 0, "a reply is not the notice")
        // The leader's page with anything of the session's: all of it.
        XCTAssertEqual(carried([run, reply], brought: [row("assistant", "Reworded.")], leader: true), 2)
        XCTAssertEqual(carried([run, reply], brought: [row("user", "Hi")], leader: true), 0, "a page from before the answer was saved")
        XCTAssertEqual(carried([], brought: [row("assistant", "x")], leader: true), 0)
    }

    /// A reconnect can replay a long ring of old turn ends, each a provisional row, in front
    /// of a first read of hundreds of rows: the count must not stall the page (it took 63 s
    /// on the main thread when every comparison read every row again).
    func testCountingWhatAReadHoldsStaysCheapOnAReplayStorm() {
        let prose = String(repeating: "The rollout reached the second wave and the canary pool drained cleanly. ", count: 6)
        let rows = (0..<300).map { i in
            ChatMessage(id: "r\(i)", role: "assistant", text: "\(i): \(prose)", createdAt: "t", kind: nil)
        }
        let drawn = (0..<120).map { _ in StreamDrawn(text: "Checking the rollout.") }
        let passes = PerfGate.passes(3) { _ in
            PerfGate.ms {
                XCTAssertEqual(SessionConversationStore.carried(drawn, brought: rows, merged: rows, leaderBuilt: false, listHidden: false), 0)
            }
        }
        XCTAssertLessThan(PerfGate.median(passes), 1_000, "one read's count took too long: \(passes) ms")
    }

    // MARK: - Guard: one place retires stream-drawn rows, and it asks what the read holds

    private static var storeSource: String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // WalnutTests
            .deletingLastPathComponent()  // ios-native
            .appendingPathComponent("Walnut/Stores/SessionConversationStore.swift")
        let text = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        return text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    func testEveryRetirementOfStreamDrawnRowsAsksWhatTheReadHolds() throws {
        let source = Self.storeSource
        XCTAssertFalse(source.isEmpty, "the store's source was not found")
        let reconcile = try XCTUnwrap(source.range(of: "private func reconcileTracked("))
        let end = try XCTUnwrap(source.range(of: "private func absorbDelivered()", range: reconcile.upperBound..<source.endIndex))
        let body = String(source[reconcile.upperBound..<end.lowerBound])
        XCTAssertTrue(body.contains("Self.carried("), "reconcile no longer asks what the read holds")
        // The settled runs: retired in reconcile only, by that count.
        XCTAssertEqual(source.components(separatedBy: ".dropSettled(").count - 1, 1,
                       "a second place retires the settled runs: route it through reconcile's `carried`")
        XCTAssertTrue(body.contains("sentRuns.dropSettled(first: carried - provisional.count)"),
                      "the settled runs no longer retire by what the read holds")
        // The provisional rows: kept past that count.
        XCTAssertTrue(body.contains("provisional.dropFirst(carried)"),
                      "the provisional rows are no longer kept through a read that does not hold them")
        // No other place takes provisional rows out of the history.
        let removals = source.components(separatedBy: "\n").filter {
            $0.contains("historyMessages") && $0.contains("removeAll") && $0.contains("isProvisional")
        }
        XCTAssertEqual(removals, [], "a second place removes provisional rows: \(removals)")
    }
}
