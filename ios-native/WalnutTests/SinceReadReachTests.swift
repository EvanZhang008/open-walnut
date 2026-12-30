import XCTest
@testable import Walnut

/// The seam between the rows a session page holds and the answer to a `since` read
/// (`SessionSinceRead`).
///
/// 2026-12-14 and 12-16, a phone with the Mac away: the app came back to the foreground,
/// read with `since`, and a page of 146 rows became 11. The replica had answered from
/// the tail of the session's file; its rows were all later than `since`, so the page
/// took the answer for a window past a hole and replaced itself with it.
///
/// The class: whichever computer answers and however it stamps a reply's rows, a read
/// never leaves the page with fewer of the session's rows than it could have, and never
/// draws a row twice. `testEveryPairingOfBuildersLeavesThePageWhole` walks the pairings;
/// a new way of building or stamping a page joins its lists. Every row here is made up.
@MainActor
final class SinceReadReachTests: XCTestCase {
    typealias Message = SessionTranscript.Message

    // MARK: - A made-up session, as two builders write it

    /// `again`: a tool call that reads the same wherever it stands (the same command run again).
    private enum Part { case thinking, tool, again, text }
    private enum Entry {
        case user
        case reply([Part])
    }

    private static let base = Date(timeIntervalSince1970: 1_797_400_000)
    private static let formatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private func iso(_ second: Double) -> String {
        Self.formatter.string(from: Self.base.addingTimeInterval(second))
    }

    /// One session: each entry ten seconds after the last, each line of a reply 0.3 s
    /// after the one before. Every row's words name its place, so a row drawn twice or
    /// out of order shows.
    private struct Script {
        var entries: [Entry]
    }

    /// As the leader builds it: every row of a reply carries the time of its first line.
    private func leaderRows(_ script: Script) -> [Message] {
        var rows: [Message] = []
        for (i, entry) in script.entries.enumerated() {
            let at = Double(i) * 10
            switch entry {
            case .user:
                rows.append(Message(role: "user", text: "Ask \(i).", timestamp: iso(at), kind: nil))
            case .reply(let parts):
                for (j, part) in parts.enumerated() { rows.append(row(part, entry: i, line: j, at: at)) }
            }
        }
        return rows
    }

    /// As a replica builds it from the tail of the session's file: each row carries the
    /// time of its own line, and the reasoning gives no row.
    private func tailRows(_ script: Script) -> [Message] {
        var rows: [Message] = []
        for (i, entry) in script.entries.enumerated() {
            let at = Double(i) * 10
            switch entry {
            case .user:
                rows.append(Message(role: "user", text: "Ask \(i).", timestamp: iso(at), kind: nil))
            case .reply(let parts):
                for (j, part) in parts.enumerated() where part != .thinking {
                    rows.append(row(part, entry: i, line: j, at: at + Double(j) * 0.3))
                }
            }
        }
        return rows
    }

    private func row(_ part: Part, entry: Int, line: Int, at: Double) -> Message {
        switch part {
        case .thinking:
            return Message(role: "assistant", text: "Weighing \(entry).\(line).", timestamp: iso(at), kind: "thinking")
        case .tool:
            return Message(role: "assistant", text: "Bash", timestamp: iso(at), kind: "tool", detail: "step \(entry).\(line)")
        case .again:
            return Message(role: "assistant", text: "Bash", timestamp: iso(at), kind: "tool", detail: "git status")
        case .text:
            return Message(role: "assistant", text: "Answer \(entry).\(line).", timestamp: iso(at), kind: nil)
        }
    }

    private func key(_ m: ChatMessage) -> String { "\(m.kind?.rawValue ?? "text")|\(m.text)|\(m.detail ?? "")" }
    private func key(_ m: Message) -> String { "\(m.kind ?? "text")|\(m.text)|\(m.detail ?? "")" }

    /// The rows a reader follows: everything but the reasoning lines, which only one
    /// builder writes.
    private func read(_ rows: [ChatMessage]) -> [String] { rows.filter { $0.kind != .thinking }.map { key($0) } }
    private func read(_ rows: [Message]) -> [String] { rows.filter { $0.kind != "thinking" }.map { key($0) } }

    // MARK: - A server over that session

    /// How the newest page of a `since` read is built.
    private enum Newest: CaseIterable {
        /// The leader's own page, back to `since`.
        case leader
        /// A replica's tail page that reached `since`, and says so.
        case tailReached
        /// A replica's tail page of a few rows that did not reach `since`, and says so.
        case tailShortSaysSo
        /// The same page from a replica that predates the field.
        case tailShortSilent
    }

    /// How the page above a short answer is built.
    private enum Above: CaseIterable {
        /// The session's host builds it as the leader does.
        case host
        /// The replica reads it from the file's tail.
        case tail
        /// It does not come (the replica's window holds no older page).
        case none
    }

    private final class Server {
        var leader: [Message]
        var tail: [Message]
        var newest: Newest = .leader
        var above: Above = .host
        var short = 3
        /// Rows a page above holds at most.
        var pageRows = 60
        /// Why a page above does not come, and how many times before it does (`above` none: never).
        var failure = "The session could not be read right now"
        var failuresLeft = 0
        init(leader: [Message], tail: [Message]) { self.leader = leader; self.tail = tail }

        /// As the route says it: the short page reached `since` when the row before it is older.
        func reaches(_ since: String) -> Bool {
            let start = max(0, tail.count - short)
            return start == 0 || tail[start - 1].timestamp < since
        }

        func answer(_ read: MockSessionSendTransport.PageRead) -> SessionTranscript {
            if let before = read.before {
                let rows = (above == .tail ? tail : leader).filter { $0.timestamp < before }
                let page = Array(rows.suffix(pageRows))
                return SessionTranscript(sessionId: "s", exportedAt: "x", truncated: page.count < rows.count,
                                         messages: page, pageable: true, rich: above == .tail ? false : nil)
            }
            guard let since = read.since else {
                return SessionTranscript(sessionId: "s", exportedAt: "x", truncated: leader.count > 100,
                                         messages: Array(leader.suffix(100)), pageable: true)
            }
            switch newest {
            case .leader:
                let page = leader.filter { $0.timestamp >= since }
                return SessionTranscript(sessionId: "s", exportedAt: "x", truncated: page.count < leader.count,
                                         messages: page, pageable: true, sinceReached: true)
            case .tailReached:
                let page = tail.filter { $0.timestamp >= since }
                return SessionTranscript(sessionId: "s", exportedAt: "x", truncated: page.count < tail.count,
                                         messages: page, pageable: true, rich: false, sinceReached: true)
            case .tailShortSaysSo, .tailShortSilent:
                let page = Array(tail.suffix(short))
                let reached: Bool? = newest == .tailShortSilent ? nil : reaches(since)
                return SessionTranscript(sessionId: "s", exportedAt: "x", truncated: page.count < tail.count,
                                         messages: page, pageable: true, rich: false, sinceReached: reached)
            }
        }
    }

    private func waitUntil(_ what: String, timeout: Double = 5, _ condition: () -> Bool,
                           file: StaticString = #filePath, line: UInt = #line) async {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("timed out waiting for \(what)", file: file, line: line)
    }

    private func opened(_ server: Server) async -> (SessionConversationStore, MockSessionSendTransport, ManualStreamClock) {
        let transport = MockSessionSendTransport()
        transport.transcript = SessionTranscript(sessionId: "s", exportedAt: "x", truncated: server.leader.count > 100,
                                                 messages: Array(server.leader.suffix(100)))
        transport.pages = { server.answer($0) }
        transport.pageFailure = { read in
            guard read.before != nil else { return nil }
            if server.above != .none {
                guard server.failuresLeft > 0 else { return nil }
                server.failuresLeft -= 1
            }
            return APIError.server(status: 503, code: "page_unavailable", message: server.failure,
                                   serverHash: nil, serverContent: nil)
        }
        let clock = ManualStreamClock()
        let store = SessionConversationStore(
            session: ScriptedSSE.session(id: "since-\(UUID().uuidString)"), transport: transport,
            clock: clock, resumeIDs: SessionStreamResumeIDs(defaults: nil))
        await store.open()
        store.bottomPinned = true
        return (store, transport, clock)
    }

    /// A turn ends: the page reads from its newest row, and the read is applied.
    /// `above`: how many times the read is expected to ask for the page above its answer
    /// (twice when the first ask fails with a reason that may pass).
    private func readAgain(_ store: SessionConversationStore, _ transport: MockSessionSendTransport,
                           _ clock: ManualStreamClock, above: Int = 0,
                           file: StaticString = #filePath, line: UInt = #line) async {
        let since = transport.pageReads.filter { $0.since != nil }.count
        let older = transport.pageReads.filter { $0.before != nil }.count
        store.handle(SSEEvent(id: nil, event: "turn-end", data: "{}"))
        await clock.advance(by: 2)
        await waitUntil("the since read", { transport.pageReads.filter { $0.since != nil }.count > since },
                        file: file, line: line)
        for ask in 0..<above {
            await waitUntil("ask \(ask + 1) for the page above",
                            { transport.pageReads.filter { $0.before != nil }.count > older + ask },
                            file: file, line: line)
            // The pause before the second ask.
            if ask + 1 < above { await clock.advance(by: SessionConversationStore.pageAboveRetryPause) }
        }
        await waitUntil("the read to be applied", { !store.transcriptRefreshPending }, file: file, line: line)
        await clock.settle()
        XCTAssertEqual(transport.pageReads.filter { $0.before != nil }.count, older + above,
                       "asks for the page above", file: file, line: line)
    }

    // MARK: - The class

    /// The replies a page can end on, by the order of their lines.
    private static let lastReplies: [[Part]] = [
        [.thinking, .tool, .text],
        [.thinking, .text],
        [.text, .tool],
        [.tool, .text],
        [.tool, .thinking, .text],
        [.thinking, .tool, .tool, .text],
        [.thinking, .again, .text],
        [.again, .text],
        [.text],
    ]

    /// Each pairing has a server, a page and a clock of its own and mostly waits for them to settle, so a
    /// few run side by side.
    func testEveryPairingOfBuildersLeavesThePageWhole() async throws {
        var pairings: [(last: [Part], newest: Newest, above: Above, more: Int, pageRows: Int, what: String)] = []
        for (r, last) in Self.lastReplies.enumerated() {
            for newest in Newest.allCases {
                for above in Above.allCases {
                    for more in [0, 1, 4] {
                        // The page above matters only to a short answer.
                        let short = newest == .tailShortSaysSo || newest == .tailShortSilent
                        if !short, above != .host { continue }
                        // A page above of a few rows starts inside the session, often inside a reply.
                        for pageRows in short && above != .none ? [60, 7, 4] : [60] {
                            pairings.append((last, newest, above, more, pageRows,
                                             "reply \(r), \(newest), above \(above) of \(pageRows), \(more) turns after"))
                        }
                    }
                }
            }
        }
        try await sideBySide(pairings, lanes: 4) { [self] p in
            await pairing(last: p.last, newest: p.newest, above: p.above, more: p.more, pageRows: p.pageRows, p.what)
        }
    }

    /// The page holds a session that ends on `last`, built by the leader. `more` turns
    /// happen, then the page reads from its newest row and `newest` answers.
    private func pairing(last: [Part], newest: Newest, above: Above, more: Int, pageRows: Int, _ what: String) async {
        var script = Script(entries: [.user, .reply([.thinking, .tool, .again, .text]),
                                      .user, .reply([.again, .text]), .user, .reply(last)])
        let server = Server(leader: leaderRows(script), tail: tailRows(script))
        let (store, transport, clock) = await opened(server)
        let held = read(store.messages)
        XCTAssertEqual(held, read(server.leader), what)

        for _ in 0..<more { script.entries += [.user, .reply([.thinking, .again, .tool, .tool, .text])] }
        server.leader = leaderRows(script)
        server.tail = tailRows(script)
        server.newest = newest
        server.above = above
        server.pageRows = pageRows
        // A short answer starts past the page when its first row is later than the
        // newest row held (the last reply, stamped by the leader at 50 s).
        let tailShort = Array(server.tail.suffix(server.short))
        let past = (newest == .tailShortSaysSo || newest == .tailShortSilent)
            && (tailShort.first?.timestamp ?? "") > iso(50)
        // ... and is joined with the page above it unless the server says it reached the page.
        let joins = past && !(newest == .tailShortSaysSo && server.reaches(iso(50)))
        // The page above is read only for an answer that does not reach the page, and
        // asked once more when it does not come.
        await readAgain(store, transport, clock, above: !joins ? 0 : (above == .none ? 2 : 1))

        let all = read(server.leader)
        let shown = read(store.messages)
        XCTAssertEqual(shown, Array(all.suffix(shown.count)), "\(what): the session's newest rows, each once, in order")
        XCTAssertEqual(Set(store.messages.map(\.id)).count, store.messages.count, what)
        let thinking = store.messages.filter { $0.kind == .thinking }.map { key($0) }
        XCTAssertEqual(Set(thinking).count, thinking.count, "\(what): no line of reasoning twice")

        // The page above reaches the page held when its first row is no later than the
        // newest row held (50 s): then the two are stitched and nothing is gone.
        let pageAbove = (above == .tail ? server.tail : server.leader)
            .filter { $0.timestamp < (tailShort.first?.timestamp ?? "") }.suffix(pageRows)
        if joins, above == .none {
            // The server said rows are missing above the answer (or could not say) and the
            // page above cannot be read: the newest rows are the page, as before.
            XCTAssertEqual(shown, read(tailShort), what)
        } else if joins, (pageAbove.first?.timestamp ?? "") > iso(50) {
            // A gap wider than one page: the page is the answer with the page above it.
            XCTAssertGreaterThan(shown.count, read(tailShort).count, what)
            XCTAssertTrue(store.showsLoadEarlier, "\(what): the rest is one Load earlier away")
        } else {
            XCTAssertEqual(shown, all, "\(what): nothing the page held is gone")
        }
        store.close()
    }

    // MARK: - The field cases, one by one

    func testTheFieldDecodesAndAnOlderServerLeavesItOut() throws {
        func decode(_ json: String) throws -> SessionTranscript {
            try JSONDecoder().decode(SessionTranscript.self, from: Data(json.utf8))
        }
        XCTAssertNil(try decode(#"{"sessionId":"s","exportedAt":"x","truncated":true,"messages":[]}"#).sinceReached)
        XCTAssertEqual(try decode(#"{"sessionId":"s","exportedAt":"x","truncated":true,"messages":[],"sinceReached":false}"#).sinceReached, false)
        XCTAssertEqual(try decode(#"{"sessionId":"s","exportedAt":"x","truncated":true,"messages":[],"sinceReached":true}"#).sinceReached, true)
    }

    /// The page of 146 rows that became 11: nothing new since the page's newest row, and
    /// the replica's answer is the last reply again under later stamps.
    func testAnAnswerThatIsOnlyTheLastReplyAgainChangesNothing() async {
        let script = Script(entries: [.user, .reply([.tool, .tool, .text]), .user, .reply([.thinking, .tool, .text])])
        for newest in [Newest.tailReached, .tailShortSaysSo, .tailShortSilent] {
            let server = Server(leader: leaderRows(script), tail: tailRows(script))
            server.short = 2
            let (store, transport, clock) = await opened(server)
            let before = store.messages.map { key($0) }
            server.newest = newest
            await readAgain(store, transport, clock, above: newest == .tailShortSilent ? 1 : 0)
            XCTAssertEqual(read(store.messages), read(server.leader), "\(newest)")
            XCTAssertEqual(store.messages.map { key($0) }, before, "\(newest): the same rows, none twice")
            store.close()
        }
    }

    /// A long busy stretch the page did not see, and an answer of eleven rows.
    func testAShortAnswerIsJoinedWithThePageAboveIt() async {
        var script = Script(entries: [.user, .reply([.thinking, .tool, .text])])
        let server = Server(leader: leaderRows(script), tail: tailRows(script))
        server.short = 11
        let (store, transport, clock) = await opened(server)
        // 40 turns of 7 rows: far more than one page above the answer holds.
        for _ in 0..<40 { script.entries += [.user, .reply([.tool, .tool, .tool, .tool, .tool, .text])] }
        server.leader = leaderRows(script)
        server.tail = tailRows(script)
        server.newest = .tailShortSaysSo
        server.above = .tail
        await readAgain(store, transport, clock, above: 1)

        let first = server.tail[server.tail.count - 11].timestamp
        XCTAssertEqual(transport.pageReads.last,
                       MockSessionSendTransport.PageRead(before: first, since: nil,
                                                         visible: SessionConversationStore.pageVisibleRows),
                       "the page above the answer was read")
        let shown = read(store.messages)
        XCTAssertEqual(shown.count, 71, "the answer and the page above it, not eleven rows")
        XCTAssertEqual(shown, Array(read(server.tail).suffix(71)))
        XCTAssertTrue(store.showsLoadEarlier, "what is above that is one Load earlier away")
        XCTAssertEqual(store.loadEarlierState, .ready)
        store.close()
    }

    /// The page above does not come: the answer stands alone, and the row is not marked failed.
    func testAShortAnswerWhosePageAboveDoesNotComeStandsAlone() async {
        var script = Script(entries: [.user, .reply([.thinking, .tool, .text])])
        let server = Server(leader: leaderRows(script), tail: tailRows(script))
        server.short = 11
        let (store, transport, clock) = await opened(server)
        for _ in 0..<40 { script.entries += [.user, .reply([.tool, .tool, .tool, .tool, .tool, .text])] }
        server.leader = leaderRows(script)
        server.tail = tailRows(script)
        server.newest = .tailShortSilent
        server.above = .none
        await readAgain(store, transport, clock, above: 2)
        XCTAssertEqual(read(store.messages), Array(read(server.tail).suffix(11)))
        XCTAssertEqual(store.loadEarlierState, .ready, "nobody tapped Load earlier")
        XCTAssertTrue(store.showsLoadEarlier)
        store.close()
    }

    /// A host that gave no page this time is asked once more, and the page stays whole.
    func testAPageAboveThatComesOnTheSecondAskIsJoined() async {
        var script = Script(entries: [.user, .reply([.thinking, .tool, .text])])
        let server = Server(leader: leaderRows(script), tail: tailRows(script))
        let (store, transport, clock) = await opened(server)
        for _ in 0..<3 { script.entries += [.user, .reply([.tool, .tool, .text])] }
        server.leader = leaderRows(script)
        server.tail = tailRows(script)
        server.newest = .tailShortSaysSo
        server.above = .host
        server.failuresLeft = 1
        await readAgain(store, transport, clock, above: 2)
        XCTAssertEqual(read(store.messages), read(server.leader))
        store.close()
    }

    /// A page only the Mac reads is not asked for twice.
    func testAPageAboveOnlyTheMacReadsIsAskedOnce() async {
        var script = Script(entries: [.user, .reply([.thinking, .tool, .text])])
        let server = Server(leader: leaderRows(script), tail: tailRows(script))
        let (store, transport, clock) = await opened(server)
        for _ in 0..<3 { script.entries += [.user, .reply([.tool, .tool, .text])] }
        server.leader = leaderRows(script)
        server.tail = tailRows(script)
        server.newest = .tailShortSilent
        server.above = .none
        server.failure = SessionConversationStore.pageNeedsMacPrefix + " while it is away."
        await readAgain(store, transport, clock, above: 1)
        XCTAssertEqual(read(store.messages), Array(read(server.tail).suffix(3)))
        store.close()
    }

    /// The page already holds a replica's rows (the Mac has been away for several reads):
    /// the next replica read, and the leader's once it is back, leave it whole.
    func testReadAfterReadFromAReplicaThenTheLeaderLeavesThePageWhole() async {
        var script = Script(entries: [.user, .reply([.thinking, .tool, .text])])
        let server = Server(leader: leaderRows(script), tail: tailRows(script))
        let (store, transport, clock) = await opened(server)
        for newest in [Newest.tailReached, .tailReached, .tailShortSaysSo, .leader, .tailReached] {
            script.entries += [.user, .reply([.thinking, .again, .tool, .text])]
            server.leader = leaderRows(script)
            server.tail = tailRows(script)
            server.newest = newest
            let short = Array(server.tail.suffix(server.short))
            let joins = newest == .tailShortSaysSo && (short.first?.timestamp ?? "") > (store.historyMessages.last?.createdAt ?? "")
                && !server.reaches(store.historyMessages.last?.createdAt ?? "")
            await readAgain(store, transport, clock, above: joins ? 1 : 0)
            XCTAssertEqual(read(store.messages), read(server.leader), "after \(newest), turn \(script.entries.count / 2)")
        }
        store.close()
    }

    /// An answer that overlaps the page, or reached it, asks for nothing more.
    func testAnAnswerThatReachesThePageReadsNothingMore() async {
        for newest in [Newest.leader, .tailReached] {
            var script = Script(entries: [.user, .reply([.thinking, .tool, .text])])
            let server = Server(leader: leaderRows(script), tail: tailRows(script))
            let (store, transport, clock) = await opened(server)
            script.entries += [.user, .reply([.tool, .text])]
            server.leader = leaderRows(script)
            server.tail = tailRows(script)
            server.newest = newest
            await readAgain(store, transport, clock)
            XCTAssertEqual(read(store.messages), read(server.leader), "\(newest)")
            XCTAssertFalse(transport.pageReads.contains { $0.before != nil }, "\(newest)")
            store.close()
        }
    }

    /// The leader's whole answer for a short session says it reached `since`, and
    /// overlaps everything held: the answer is the page, nothing above it twice.
    func testAWholeSessionAnswerThatReachedSinceIsThePage() {
        let script = Script(entries: [.user, .reply([.tool, .text]), .user, .reply([.thinking, .tool, .text])])
        let rows = leaderRows(script)
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "since-whole"),
                                             transport: MockSessionSendTransport())
        store.reconcile(SessionTranscript(sessionId: "s", exportedAt: "x", truncated: false, messages: Array(rows.prefix(4))))
        let since = store.historyMessages.last!.createdAt
        store.reconcile(SessionTranscript(sessionId: "s", exportedAt: "x", truncated: false, messages: rows,
                                          pageable: true, sinceReached: true), since: since)
        XCTAssertEqual(store.messages.map { key($0) }, rows.map { key($0) })
    }

    // MARK: - What the heartbeat says of the page

    /// The reading that sent this work the wrong way (2026-12-14 to 12-18): the main chat
    /// loads a moment after the session's page when the app comes back, and the
    /// heartbeat on the session's screen carried the main chat's 11 rows.
    func testTheHeartbeatCarriesThisPagesRowsWhateverTheMainChatLoads() async {
        let context = FreezeContext.shared
        context.resetForTesting()
        defer { context.resetForTesting() }
        let script = Script(entries: [.user, .reply([.tool, .text]), .user, .reply([.thinking, .tool, .text])])
        let rows = leaderRows(script)
        let session = ScriptedSSE.session(id: "gauge000-made-up")
        let transport = MockSessionSendTransport()
        transport.transcript = SessionTranscript(sessionId: "s", exportedAt: "x", truncated: false, messages: rows)
        let store = SessionConversationStore(session: session, transport: transport, clock: ManualStreamClock(),
                                             resumeIDs: SessionStreamResumeIDs(defaults: nil))
        context.setScreen(FreezeContext.Surface.session(session.id).name)
        store.reconcile(SessionTranscript(sessionId: "s", exportedAt: "x", truncated: false, messages: rows))
        XCTAssertGreaterThan(store.historyMessages.count, 0)
        context.setHistoryRows(11, on: .chat)
        context.setLiveText(chars: 40, truncated: false, on: .chat)
        var meta = context.snapshotMeta()
        XCTAssertEqual(meta["ctxHistoryRows"], String(store.historyMessages.count))
        XCTAssertEqual(meta["ctxLiveChars"], "0")
        XCTAssertEqual(meta["ctxRowsOf"], "session:gauge000")
        // A page opened again says what it holds now, not what an earlier visit left.
        context.setLiveText(chars: 96_000, truncated: true, on: .session(session.id))
        _ = await store.open()
        meta = context.snapshotMeta()
        XCTAssertEqual(meta["ctxLiveChars"], "0")
        XCTAssertEqual(meta["ctxLiveTruncated"], "0")
        XCTAssertEqual(meta["ctxHistoryRows"], String(store.historyMessages.count))
        XCTAssertEqual(meta["ctxRowsOf"], "session:gauge000")
        store.close()
    }

    // MARK: - One reply, once

    private func chat(_ m: Message) -> ChatMessage { SessionConversationStore.row(from: m) }
    private func tool(_ detail: String, at second: Double) -> ChatMessage {
        chat(Message(role: "assistant", text: "Bash", timestamp: iso(second), kind: "tool", detail: detail))
    }
    private func text(_ words: String, at second: Double, role: String = "assistant") -> ChatMessage {
        chat(Message(role: role, text: words, timestamp: iso(second), kind: nil))
    }

    /// Two held rows that read the same and one in the answer: one is brought again, one stays.
    func testEachAnswerRowStandsForOneHeldRow() {
        let held = [tool("run the check", at: 10), tool("run the check", at: 10), text("It passed twice.", at: 10)]
        let incoming = [tool("run the check", at: 10.5), text("It passed twice.", at: 10.8)]
        XCTAssertEqual(SessionSinceRead.heldAbove(held, since: iso(10), incoming: incoming).map { key($0) },
                       ["tool|Bash|run the check"])
    }

    /// A message never moves in time between builders: a second "ok" is a second message.
    func testAMessageIsNeverTakenForOneHeld() {
        let held = [text("First.", at: 0), text("ok", at: 10, role: "user")]
        let incoming = [text("ok", at: 20, role: "user"), text("Second.", at: 21)]
        XCTAssertEqual(SessionSinceRead.heldAbove(held, since: iso(10), incoming: incoming).count, 2)
    }

    /// Only the rows the answer STARTS with can be the held reply again: the same call
    /// later in the turn, or in a later turn, is another call.
    func testOnlyTheRowsTheAnswerStartsWithAreTheHeldOnes() {
        let held = [tool("git status", at: 10)]
        let nextTurn = [text("And now?", at: 20, role: "user"), tool("git status", at: 21)]
        XCTAssertEqual(SessionSinceRead.heldAbove(held, since: iso(10), incoming: nextTurn).count, 1)
        let laterInTheTurn = [tool("read the file", at: 11), tool("git status", at: 12)]
        XCTAssertEqual(SessionSinceRead.heldAbove(held, since: iso(10), incoming: laterInTheTurn).count, 1)
    }

    /// The two builders can order a reply's text and its tool call differently: the
    /// reply is still one reply.
    func testAReplyTheBuildersOrderDifferentlyIsStillOnce() {
        let held = [text("Checking the build.", at: 10), tool("run the build", at: 10)]
        let incoming = [tool("run the build", at: 10.2), text("Checking the build.", at: 10.4)]
        XCTAssertTrue(SessionSinceRead.heldAbove(held, since: iso(10), incoming: incoming).isEmpty)
    }

    /// The lines Walnut hides are not part of what a row reads as: the leader's row and
    /// a replica's copy with a hidden line are one row.
    func testARowIsTheSameWhicheverParserWroteIt() {
        let held = [text("The build is green.", at: 10)]
        let incoming = [text("The build is green.\n<walnut-card thread=\"th-000001\" state=\"done\" latest=\"green\"/>", at: 10.5)]
        XCTAssertTrue(SessionSinceRead.heldAbove(held, since: iso(10), incoming: incoming).isEmpty)
    }

    /// A slim read ends a long reply in "…": the whole reply and its clipped copy are one row.
    func testAClippedCopyIsTheSameRow() {
        let whole = String(repeating: "A long line of the answer. ", count: 300)
        let cut = String(whole.prefix(4_000)) + "\u{2026}"
        XCTAssertTrue(SessionSinceRead.heldAbove([text(whole, at: 10)], since: iso(10), incoming: [text(cut, at: 10.5)]).isEmpty)
        XCTAssertTrue(SessionSinceRead.heldAbove([text(cut, at: 10)], since: iso(10), incoming: [text(whole, at: 10.5)]).isEmpty)
        XCTAssertEqual(SessionSinceRead.heldAbove([text(whole, at: 10)], since: iso(10),
                                                  incoming: [text("Another answer.\u{2026}", at: 10.5)]).count, 1)
        // A short reply that really ends in "…" is no clipped copy of a longer one.
        XCTAssertEqual(SessionSinceRead.heldAbove([text("Let me check\u{2026}", at: 10)], since: iso(10),
                                                  incoming: [text("Let me check the logs.", at: 10.5)]).count, 1)
    }

    /// The page above a replica's answer, built by the session's host: the reply the
    /// answer begins inside is in both, and is joined once. Two pages built the same
    /// way are cut by time alone.
    func testThePageAboveAndTheAnswerShareOneReplyOnce() {
        func msg(_ m: ChatMessage) -> Message {
            Message(role: m.role, text: m.text, timestamp: m.createdAt, kind: m.kind?.rawValue, detail: m.detail)
        }
        let above = [text("Ask.", at: 0, role: "user"), tool("first", at: 10), tool("second", at: 10), text("Both ran.", at: 10)].map(msg)
        let answer = [tool("second", at: 10.3), text("Both ran.", at: 10.6)].map(msg)
        func page(_ rows: [Message], rich: Bool?) -> SessionTranscript {
            SessionTranscript(sessionId: "s", exportedAt: "x", truncated: true, messages: rows, pageable: true, rich: rich)
        }
        let (joined, headLeaderStamped) = SessionSinceRead.joined(above: page(above, rich: nil), answer: page(answer, rich: false))
        XCTAssertEqual(joined.messages.map { key($0) },
                       ["text|Ask.|", "tool|Bash|first", "tool|Bash|second", "text|Both ran.|"])
        XCTAssertEqual(joined.rich, false)
        XCTAssertNil(joined.sinceReached)
        XCTAssertTrue(headLeaderStamped, "the joined rows begin with a message the host stamped")
        let sameBuilder = SessionSinceRead.joined(above: page(above, rich: false), answer: page(answer, rich: false))
        XCTAssertEqual(sameBuilder.transcript.messages.count, 6, "cut by time alone")
        XCTAssertFalse(sameBuilder.headLeaderStamped)
        // A page above that is only the reply the answer begins inside: its start is the seam.
        let onlyTheReply = SessionSinceRead.joined(above: page(Array(above.dropFirst()), rich: nil), answer: page(answer, rich: false))
        XCTAssertEqual(onlyTheReply.transcript.messages.map { key($0) }, ["tool|Bash|first", "tool|Bash|second", "text|Both ran.|"])
        XCTAssertFalse(onlyTheReply.headLeaderStamped)
    }

    /// A replica's window that overlaps the page and begins inside a reply: the leader's
    /// copy of that reply's later rows is older than the window by its stamp, and is not
    /// kept above the window's copy.
    func testAWindowThatBeginsInsideAReplyHoldsItsLaterRowsOnce() {
        let held = [text("Ask.", at: 0, role: "user"), tool("look", at: 10), text("Found it.", at: 10),
                    text("Thanks.", at: 20, role: "user")]
        let incoming = [text("Found it.", at: 10.3), text("Thanks.", at: 20, role: "user")]
        XCTAssertEqual(SessionConversationStore.rowsBefore(iso(10.3), held: held, incoming: incoming, otherBuilder: true)
            .map { key($0) }, ["text|Ask.|", "tool|Bash|look"])
        XCTAssertEqual(SessionConversationStore.rowsBefore(iso(10.3), held: held, incoming: incoming).count, 3,
                       "one builder's window is cut by time alone")
    }

    /// One builder, a window that begins inside a run of rows sharing a timestamp: the
    /// rows it cut off stay, as before, and a row later in the window is not one of them.
    func testOneBuildersWindowKeepsTheRowsItCutOff() {
        let held = [tool("first", at: 10), tool("second", at: 10), tool("third", at: 10)]
        let incoming = [tool("third", at: 10), tool("first", at: 12)]
        XCTAssertEqual(SessionConversationStore.rowsBefore(iso(10), held: held, incoming: incoming).map { key($0) },
                       ["tool|Bash|first", "tool|Bash|second"])
        XCTAssertEqual(SessionConversationStore.rowsBefore(iso(10), held: held, incoming: incoming, otherBuilder: true)
            .map { key($0) }, ["tool|Bash|second"], "another builder's window holds the first under a later stamp")
    }
}
