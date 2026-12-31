import XCTest
@testable import Walnut

/// A reply the page still draws from its stream never stands below what came after it,
/// and a saved reply reads the same whoever parsed it. Otherwise, in a large session on a
/// remote host while the Mac is off, a sent message shows briefly and then disappears
/// until the turn ends and the Mac answers.
///
/// The stream can send the page the last turn again, so the page draws its reply as a
/// provisional row. The replica's reads come from the host's stream file through the slim
/// parser, which keeps the lines Walnut hides from a reply (with Threads, a card line
/// opens and ends the reply). A raw text comparison then never finds the reply's words and
/// the row stays owed. If every read put an owed row after all saved rows, the row of the
/// next sent message would land above a screen of old reply.
///
/// The class has two halves, each with its list here: a read is asked whether it holds a
/// streamed reply by the words the page draws of its rows (`SessionOwedRows.words`, every
/// case of the shared internal-lines fixture), and `SessionOwedRows.placing` keeps an owed
/// row above the turns that began after it (`laterReads`, a retried send, a peer's turn).
/// The scan at the end fails when the store builds its rows another way.
@MainActor
final class OwedReplyPlaceTests: XCTestCase {
    private typealias Message = SessionTranscript.Message

    private func event(_ name: String, _ payload: [String: String] = [:]) -> SSEEvent {
        let data = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data("{}".utf8)
        return SSEEvent(id: nil, event: name, data: String(decoding: data, as: UTF8.self))
    }

    private func store(_ tag: String) -> (SessionConversationStore, MockSessionSendTransport) {
        let transport = MockSessionSendTransport()
        return (SessionConversationStore(session: ScriptedSSE.session(id: "owed-\(tag)"), transport: transport), transport)
    }

    /// A read the leader did not build (the replica's own, a slim poll, the saved copy).
    private func read(_ store: SessionConversationStore, _ rows: [Message]) {
        store.reconcile(SessionTranscript(sessionId: "owed", exportedAt: "x", truncated: false, messages: rows), leaderBuilt: false)
    }

    private func stream(_ store: SessionConversationStore, reply: String) {
        store.handle(event("turn-start"))
        store.handle(event("text-delta", ["delta": reply]))
        store.flushPendingDelta()
        store.handle(event("turn-end"))
    }

    private func shape(_ store: SessionConversationStore) -> [String] {
        store.messages.map { $0.kind == .tool ? "tool:\($0.detail ?? "")" : "\($0.role):\($0.text)" }
    }

    private static let words = "The shed is painted. The seed list is sorted."
    /// The reply as the session wrote it: Threads' card lines around its words.
    private static let written = "<walnut-card open=\"th-0a1b2c3d\"/>\n\(words)\n"
        + "<walnut-card thread=\"th-0a1b2c3d\" state=\"answered\" latest=\"The shed is painted\"/>"

    private static func tool(_ detail: String, at time: String) -> Message {
        Message(role: "assistant", text: "Bash", timestamp: time, kind: "tool", detail: detail)
    }

    private static func mine(_ text: String, id: String, at time: String) -> Message {
        Message(role: "user", text: text, timestamp: time, kind: nil, sentBy: "person", walnutMessageId: id)
    }

    /// The newest rows of a busy session as its host's file holds them: a turn nobody on
    /// this page began, its reply with the lines the slim parser leaves in.
    private static func tail(reply: String) -> [Message] {
        [
            tool("one", at: "2026-12-11T17:34:21.809Z"),
            tool("two", at: "2026-12-11T17:34:53.601Z"),
            Message(role: "assistant", text: reply, timestamp: "2026-12-11T17:35:00.395Z", kind: nil),
        ]
    }

    // MARK: - A saved reply that keeps Walnut's lines

    func testAReplyTheReplicaSavedWithWalnutsLinesIsTheReplyTheStreamDrew() async throws {
        let (store, sends) = store("cards")
        // The page opens: the stream sends the last turn again before any read lands.
        stream(store, reply: Self.written)
        XCTAssertEqual(shape(store), ["assistant:\(Self.words)"])
        read(store, Self.tail(reply: Self.written))
        // The saved row keeps its text; every place that draws it hides Walnut's lines.
        let opened = ["tool:one", "tool:two", "assistant:\(Self.written)"]
        XCTAssertEqual(shape(store), opened, "the saved reply is the one reply on the page")
        XCTAssertFalse(store.messages.contains { $0.id.hasPrefix("provisional-") }, "the read holds the reply the stream drew")

        // He sends; the next read carries the message's own row.
        let sent = await store.send("Check the pool again")
        XCTAssertTrue(sent)
        let id = try XCTUnwrap(sends.messageIds.compactMap { $0 }.first)
        store.handle(event("turn-start"))
        read(store, Self.tail(reply: Self.written) + [Self.mine("Check the pool again", id: id, at: "2026-12-11T17:43:35.869Z")])
        XCTAssertEqual(shape(store), opened + ["user:Check the pool again"])
        XCTAssertEqual(store.messages.last?.text, "Check the pool again", "the message he sent is the last thing on the page")
    }

    // MARK: - An owed reply stays above what came after it

    /// Reads that never hold the stream's reply (its saved row says other words), and what
    /// they bring after it. A new thing that can come after an owed reply is a new row here.
    private static func laterReads(sent id: String) -> [(what: String, rows: [Message], after: [String])] {
        let old = tail(reply: "The shed is painted, with other words in the saved copy.")
        let message = mine("Check the pool again", id: id, at: "2026-12-11T17:43:35.869Z")
        return [
            ("the message's own row", old + [message], ["user:Check the pool again"]),
            ("the message's row and the first call of its turn",
             old + [message, tool("three", at: "2026-12-11T17:43:45.303Z")],
             ["user:Check the pool again", "tool:three"]),
            ("a window that moved past every row the page held",
             [message, tool("three", at: "2026-12-11T17:43:45.303Z")],
             ["user:Check the pool again", "tool:three"]),
            ("a late row of the reply's own turn, then the message",
             old + [tool("late", at: "2026-12-11T17:35:01.000Z"), message],
             ["user:Check the pool again"]),
        ]
    }

    func testAMessageSentAfterAnOwedReplyStaysBelowItOnEveryRead() async throws {
        for index in Self.laterReads(sent: "x").indices {
            let (store, sends) = store("later-\(index)")
            let old = Self.tail(reply: "The shed is painted, with other words in the saved copy.")
            stream(store, reply: Self.words)
            read(store, old)
            XCTAssertEqual(store.messages.last?.text, Self.words, "the reply no read holds stays, last")
            let sent = await store.send("Check the pool again")
            XCTAssertTrue(sent)
            let id = try XCTUnwrap(sends.messageIds.compactMap { $0 }.first)
            store.handle(event("turn-start"))
            let later = Self.laterReads(sent: id)[index]
            for round in 1...2 {
                read(store, later.rows)
                let drawn = shape(store)
                let reply = try XCTUnwrap(drawn.firstIndex(of: "assistant:\(Self.words)"), "\(later.what), read \(round): the owed reply stays")
                XCTAssertEqual(Array(drawn[(reply + 1)...]), later.after, "\(later.what), read \(round): what came after it is below it")
                XCTAssertEqual(drawn.filter { $0 == "user:Check the pool again" }.count, 1, "\(later.what), read \(round)")
            }
        }
    }

    /// Rows of the owed reply's own turn that a read brings late stay above it, before the
    /// sent message's row is read and after.
    func testALateRowOfTheRepliesOwnTurnStaysAboveIt() async throws {
        let (store, sends) = store("late")
        let old = Self.tail(reply: "The shed is painted, with other words in the saved copy.")
        stream(store, reply: Self.words)
        read(store, old)
        let sent = await store.send("Check the pool again")
        XCTAssertTrue(sent)
        let id = try XCTUnwrap(sends.messageIds.compactMap { $0 }.first)
        let late = Self.tool("late", at: "2026-12-11T17:35:01.000Z")
        read(store, old + [late])
        XCTAssertEqual(Array(shape(store).suffix(3)), ["tool:late", "assistant:\(Self.words)", "user:Check the pool again"])
        read(store, old + [late, Self.mine("Check the pool again", id: id, at: "2026-12-11T17:43:35.869Z")])
        XCTAssertEqual(Array(shape(store).suffix(3)), ["tool:late", "assistant:\(Self.words)", "user:Check the pool again"])
    }

    /// The page held only older rows when the stream sent it the last turn again, and he
    /// sent before a read caught up: the read that brings that turn's own message and
    /// calls (a copy saved while it still ran) puts them above its reply, never below.
    func testTheRepliesOwnTurnReadAfterTheSendStaysAboveIt() async throws {
        let (store, sends) = store("lagging")
        let earlier = [Message(role: "assistant", text: "Earlier answer", timestamp: "2026-12-11T17:20:00.000Z", kind: nil)]
        read(store, earlier)
        stream(store, reply: Self.words)
        let sent = await store.send("Check the pool again")
        XCTAssertTrue(sent)
        let id = try XCTUnwrap(sends.messageIds.compactMap { $0 }.first)
        let asked = Message(role: "user", text: "A peer's question", timestamp: "2026-12-11T17:34:00.000Z", kind: nil, sentBy: "agent")
        let turn = earlier + [asked, Self.tool("one", at: "2026-12-11T17:34:21.809Z")]
        read(store, turn)
        XCTAssertEqual(shape(store), ["assistant:Earlier answer", "user:A peer's question", "tool:one",
                                      "assistant:\(Self.words)", "user:Check the pool again"])
        read(store, turn + [Self.mine("Check the pool again", id: id, at: "2026-12-11T17:43:35.869Z")])
        XCTAssertEqual(shape(store), ["assistant:Earlier answer", "user:A peer's question", "tool:one",
                                      "assistant:\(Self.words)", "user:Check the pool again"])
    }

    /// A read whose newest reply is nothing but lines Walnut hides holds no streamed reply
    /// through it: the words are never looked for in the rows before such a row.
    func testAReplyOfOnlyHiddenLinesHoldsNothing() {
        let (store, _) = store("only-hidden")
        let old = [Message(role: "assistant", text: "Done.", timestamp: "2026-12-11T17:20:00.000Z", kind: nil)]
        read(store, old)
        stream(store, reply: "Done.")
        let only = Message(role: "assistant", text: "<walnut-card thread=\"th-0a1b2c3d\" state=\"working\" latest=\"On it\"/>",
                           timestamp: "2026-12-11T17:36:00.000Z", kind: nil)
        read(store, old + [only])
        XCTAssertEqual(store.messages.filter { $0.text == "Done." }.count, 2, "the streamed reply was retired by a row that does not hold it: \(shape(store))")
    }

    /// A send after an owed reply that is refused and sent again under the same id: its row
    /// is below the reply, as a first send's is. (A reply that streams while a failed bubble
    /// is on the page is a run of that bubble, `SessionSentRuns`, never an owed row.)
    func testAMessageSentAgainAfterAnOwedReplyStaysBelowIt() async throws {
        let (store, sends) = store("retry")
        let old = Self.tail(reply: "The shed is painted, with other words in the saved copy.")
        read(store, old)
        stream(store, reply: Self.words)
        read(store, old)
        sends.permanentError = APIError.server(status: 400, code: "bad_request", message: "refused", serverHash: nil, serverContent: nil)
        let refused = await store.send("Check the pool again")
        XCTAssertFalse(refused)
        let bubble = try XCTUnwrap(store.messages.first { $0.isUser && $0.failed == true }, "the refused send left no failed bubble")
        sends.permanentError = nil
        await store.retry(bubble)
        let id = try XCTUnwrap(sends.messageIds.compactMap { $0 }.last)
        read(store, old + [Self.mine("Check the pool again", id: id, at: "2026-12-11T17:43:35.869Z")])
        XCTAssertEqual(Array(shape(store).suffix(2)), ["assistant:\(Self.words)", "user:Check the pool again"], "\(shape(store))")
    }

    func testATurnThatBeginsAfterAnOwedReplyHasItsRowsBelowIt() {
        let (store, _) = store("turn")
        let old = Self.tail(reply: "The shed is painted, with other words in the saved copy.")
        read(store, old)
        stream(store, reply: Self.words)
        read(store, old)
        // A turn this page did not send for (a peer's message): its rows arrive by reads.
        store.handle(event("turn-start"))
        let peer = Message(role: "user", text: "A peer's note", timestamp: "2026-12-11T17:50:00.000Z", kind: nil, sentBy: "agent")
        read(store, old + [peer, Self.tool("three", at: "2026-12-11T17:50:04.000Z")])
        let drawn = shape(store)
        XCTAssertEqual(Array(drawn.suffix(3)), ["assistant:\(Self.words)", "user:A peer's note", "tool:three"])

        // A turn begun on a hidden line has no message row: its first row says so.
        let (hidden, _) = self.store("hidden-turn")
        read(hidden, old)
        stream(hidden, reply: Self.words)
        read(hidden, old)
        hidden.handle(event("turn-start"))
        let first = Message(role: "assistant", text: "Bash", timestamp: "2026-12-11T17:50:04.000Z", kind: "tool", detail: "three", opensTurn: true)
        read(hidden, old + [first])
        XCTAssertEqual(Array(shape(hidden).suffix(2)), ["assistant:\(Self.words)", "tool:three"])
    }

    // MARK: - The places, one by one

    func testPlaces() {
        func row(_ id: String, at time: String, sent: String? = nil) -> ChatMessage {
            var m = ChatMessage(id: id, role: sent == nil ? "assistant" : "user", text: id, createdAt: time, kind: nil)
            m.walnutMessageId = sent
            return m
        }
        let saved = [row("a", at: "1"), row("b", at: "2"), row("mine", at: "3", sent: "qm-1"), row("c", at: "4")]
        let owed = [row("provisional-reply-1", at: "9"), row("provisional-reply-2", at: "9")]
        func ids(_ places: [String: SessionOwedRows.Place], bubbles: Set<String> = []) -> [String] {
            SessionOwedRows.placing(owed, in: saved, places: places, bubbles: bubbles).map(\.id)
        }
        let one = "provisional-reply-1", two = "provisional-reply-2"
        XCTAssertEqual(ids([:]), ["a", "b", "mine", "c", one, two], "nothing came after them: the end")
        XCTAssertEqual(ids([one: .init(afterID: "a", afterTime: "1", beforeSend: "qm-1")]), ["a", "b", one, "mine", "c", two],
                       "the sent message's row is the first thing after it")
        XCTAssertEqual(ids([one: .init(afterID: "a", afterTime: "1", beforeSend: "qm-bubble")], bubbles: ["qm-bubble"]),
                       ["a", "b", "mine", "c", one, two], "its message is still a bubble: the end, the bubble below it")
        XCTAssertEqual(ids([one: .init(afterID: "a", afterTime: "1", beforeSend: "qm-unnamed")]), ["a", "b", one, "mine", "c", two],
                       "its message's row names no id (an older host): before the first turn begun since")
        XCTAssertEqual(ids([one: .init(afterID: "a", afterTime: "1", beforeSend: nil)]), ["a", "b", one, "mine", "c", two],
                       "before the first row that begins a turn after its place, past its own turn's late rows")
        XCTAssertEqual(ids([one: .init(afterID: "gone", afterTime: "2", beforeSend: nil)]), ["a", "b", one, "mine", "c", two],
                       "that row left the page: the rows the server's times put after it")
        XCTAssertEqual(ids([one: .init(afterID: "gone", afterTime: "3", beforeSend: nil)]), ["a", "b", "mine", "c", one, two],
                       "no turn began after it: the end")
        XCTAssertEqual(ids([one: .init(afterID: nil, afterTime: nil, beforeSend: nil)]), ["a", "b", "mine", "c", one, two],
                       "the page held nothing then: the end")
        XCTAssertEqual(ids([one: .init(afterID: "a", afterTime: "1", beforeSend: nil), two: .init(afterID: "b", afterTime: "2", beforeSend: nil)]),
                       ["a", "b", one, two, "mine", "c"], "two with one place keep their order")
        var hidden = row("d", at: "5")
        hidden.opensTurn = true
        XCTAssertEqual(SessionOwedRows.placing(owed, in: saved + [hidden], places: [one: .init(afterID: "c", afterTime: "4", beforeSend: nil)], bubbles: []).map(\.id),
                       ["a", "b", "mine", "c", one, "d", two], "a turn begun on a hidden line begins at its first row")
        XCTAssertEqual(SessionOwedRows.placing([], in: saved, places: [:], bubbles: []).map(\.id), saved.map(\.id))
    }

    // MARK: - The same reply, whoever parsed it

    private struct Case: Decodable {
        let label: String
        let text: String
        let streaming: Bool?
    }

    /// Every line Walnut hides from a reply (the shared fixture the server's parse and
    /// `InternalLines` both run): a read whose saved row still has it holds the stream's
    /// copy of that reply, which has it taken out.
    func testAReadHoldsTheStreamsCopyForEveryLineWalnutHides() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/internal-lines/cases.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: url)).filter { $0.streaming != true }
        XCTAssertGreaterThan(cases.count, 20)
        func held(_ raw: String) -> Bool {
            let drawn = SessionConversationStore.provisionalReply(raw, truncated: false, listHidden: false).text
            let row = SessionConversationStore.row(from: Message(role: "assistant", text: raw, timestamp: "2026-12-11T17:35:00.395Z", kind: nil))
            return SessionConversationStore.carried([StreamDrawn(text: drawn)], brought: [row], merged: [row], leaderBuilt: false, listHidden: false) == 1
        }
        var changed = 0
        for c in cases {
            let drawn = SessionConversationStore.provisionalReply(c.text, truncated: false, listHidden: false).text
            guard !drawn.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            XCTAssertTrue(held(c.text), c.label)
            if drawn != c.text { changed += 1 }
        }
        XCTAssertGreaterThan(changed, 10, "the fixture no longer holds lines Walnut hides")
        XCTAssertTrue(held("Done.\n<walnut-about tasks=\"task-abc\"/>"), "the line naming what a reply is about")
        XCTAssertTrue(held(Self.written), "a thread's card lines")
        // A saved row keeps the text it came with: only the question of holding reads its words.
        let row = SessionConversationStore.row(from: Message(role: "assistant", text: Self.written, timestamp: "2026-12-11T17:35:00.395Z", kind: nil))
        XCTAssertEqual(row.text, Self.written)
    }

    // MARK: - One way to build the page's rows

    /// A tripwire on the store's source, beside the behaviour tests above: owed rows are put
    /// among the saved ones only through `SessionOwedRows.placing`, a streamed reply's
    /// words are read only through `SessionOwedRows.words`, and every send goes out
    /// through `closeRun`, which notes where the owed rows stand.
    func testTheStoreBuildsItsRowsOneWay() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Walnut/Stores/SessionConversationStore.swift")
        let source = try String(contentsOf: url, encoding: .utf8)
        func count(_ needle: String) -> Int { source.components(separatedBy: needle).count - 1 }
        XCTAssertEqual(count("stable + owed"), 0, "owed rows are appended after every saved row again")
        // A read's merge and an older page: each places the owed rows among the rows it assigns.
        XCTAssertEqual(count("let next = SessionOwedRows.placing("), 2)
        XCTAssertEqual(count("assignStableIDs(older + historyMessages)"), 0, "an older page turns owed rows into saved ones again")
        // Every send goes out through the one place that notes where the owed rows stand.
        XCTAssertEqual(count("pinOwedRows(beforeSend: messageID)"), 1)
        XCTAssertEqual(count("closeRun(before:"), 2, "a new way to send: it must go through closeRun, with the message's id")
        XCTAssertEqual(count("InternalLines.strip("), 0, "a reply's words are read through SessionOwedRows.words")
    }
}
