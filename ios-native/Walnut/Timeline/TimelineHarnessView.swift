#if DEBUG
import SwiftUI

/// DEBUG-only engine harness: hosts the real TimelineHost over a synthetic
/// field-scale transcript with a scripted live stream — lets Maestro drive a
/// real scroll + streaming session in the simulator WITHOUT a server, before
/// the engine is adopted by the product pages.
///
/// Launch with `--timeline-harness` (RootView checks the argument), or push
/// it from any DEBUG navigation.
///
/// Every control is driven by ACCESSIBILITY IDENTIFIER, so the ids are a contract
/// with the flows that tap them, not labels: no id may be contained in another
/// (`TimelineHarnessIdentifierTests` pins that, and says which tap it cost).
struct TimelineHarnessView: View {
    @State private var store = TimelineHarnessStore()
    /// The activity drawer, presented here for the same reason the product pages
    /// present it: the host only REPORTS the tap. Without this the drawer was the
    /// one part of the engine no device pass could reach — the states worth looking
    /// at (a section wider than the render window, so the footer has to state the
    /// numbers and carry `Show more`) need text no live server sends today.
    @State private var activityDetail: TimelineActivityDetail?
    /// The Tables fixtures inside a letter, so `MarkdownView`'s table (letters,
    /// sheets) can be looked at beside the chat's.
    @State private var showsTableLetter = false

    var body: some View {
        VStack(spacing: 0) {
            controls
            Divider()
            TimelineHost(
                messages: store.messages,
                streaming: store.streaming,
                liveText: store.liveText,
                liveTextTruncated: false,
                liveThinking: store.liveThinking,
                liveTools: store.liveTools,
                activity: store.activity,
                scope: "harness",
                showWalnutAdditions: store.showWalnutAdditions,
                showHiddenLines: store.showHiddenLines,
                // The harness has no server and so no experiments: the switch's default.
                listHidden: false,
                scrollToBottomSignal: store.scrollToBottomSignal,
                isPinned: { store.bottomPinned },
                setPinned: { store.bottomPinned = $0 },
                geometryFrozen: { false },
                onAction: { action in
                    if case .openActivity(let detail) = action { activityDetail = detail }
                    // An island's "Send to AI": recorded, not sent anywhere, and
                    // answered as taken so the strip turns to "Sent to the AI".
                    if case .sendIslandResult(let text, let reply) = action {
                        store.islandSends.append(text)
                        reply(true)
                    }
                }
            )
            .accessibilityIdentifier("harness.timeline")
        }
        .navigationTitle("Timeline Harness")
        .navigationBarTitleDisplayMode(.inline)
        .panel(item: $activityDetail) { detail in
            TimelineActivitySheet(detail: detail)
        }
        .panel(isPresented: $showsTableLetter) {
            ScrollView {
                LetterMarkdownBody(markdown: store.tableLetter)
                    .padding(16)
            }
            .accessibilityIdentifier("harness.letterSheet")
        }
    }

    /// The control bar, WRAPPED onto two rows rather than laid out on one.
    ///
    /// The horizontal scroller this replaces was worse than it looked: a scroller
    /// lays its content out at whatever width the content wants, so on a 402pt
    /// phone "Rich stream" ended at x=428 and the message counter sat entirely off
    /// screen. A tap is dispatched at a POINT, so those were controls neither a
    /// gate agent nor a human could hit at all — and the failure reads as "the
    /// harness is broken", which cost a whole gate pass.
    ///
    /// Two rows fit any phone width by construction, and a new control joins a row
    /// instead of pushing one past the edge. `lineLimit` + `minimumScaleFactor` are
    /// the floor under that: at an accessibility text size a row shrinks its own
    /// labels rather than overflowing, so every control stays on screen.
    private var controls: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Button(store.streamOn ? "Stop stream" : "Start stream") {
                    store.streamOn ? store.stopStream() : store.startStream()
                }
                .accessibilityIdentifier("harness.plainStream")
                Button("Append 50") { store.appendMessages(50) }
                    .accessibilityIdentifier("harness.append")
                Button("Bottom") { store.scrollToBottomSignal += 1 }
                    .accessibilityIdentifier("harness.bottom")
                Button("Tables") { store.replaceWithTableMessages() }
                    .accessibilityIdentifier("harness.tables")
                Spacer(minLength: 0)
                Text("\(store.messages.count) msgs")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("harness.count")
            }
            HStack(spacing: 12) {
                // Rich HTML: append every shape the rich-output skill teaches,
                // or stream one in mid-tag to watch the tail behave.
                Button("Rich") { store.appendRichMessages() }
                    .accessibilityIdentifier("harness.richMixed")
                Button("Rich only") { store.replaceWithRichMessages() }
                    .accessibilityIdentifier("harness.richOnly")
                Button(store.streamOn ? "Stop" : "Rich stream") {
                    store.streamOn ? store.stopStream() : store.startRichStream()
                }
                .accessibilityIdentifier("harness.richStream")
                // The drawer's withheld state, which needs text longer than any
                // live server sends today (see `appendWithheldMessages`).
                Button("Withheld") { store.appendWithheldMessages() }
                    .accessibilityIdentifier("harness.withheld")
                // Every turn shape (hidden, answered, riders), see TimelineTurnFixtures.
                Button("Turns") { store.replaceWithTurnMessages() }
                    .accessibilityIdentifier("harness.turnFolds")
                Button("Letter") {
                    store.replaceWithTableMessages()
                    showsTableLetter = true
                }
                .accessibilityIdentifier("harness.letterTable")
                Spacer(minLength: 0)
            }
            HStack(spacing: 12) {
                // An island that keeps its state and reports a result.
                Button("Quiz") { store.replaceWithIslandQuiz() }
                    .accessibilityIdentifier("harness.islandQuiz")
                // An island streaming in: its layout draws first, its script runs at the end.
                Button("Island stream") { store.startIslandStream() }
                    .accessibilityIdentifier("harness.islandStream")
                // Two islands streaming in, held before the turn ends (see `startIslandPair`).
                Button("Island pair") { store.startIslandPair() }
                    .accessibilityIdentifier("harness.islandPair")
                // A turn that only thinks: its reasoning streams with no reply and no
                // call, the lone thought's fold line; Stop saves it as a history thought.
                Button(store.streamOn ? "Stop" : "Thought") {
                    store.streamOn ? store.stopStream() : store.startThoughtStream()
                }
                .accessibilityIdentifier("harness.thoughtStream")
                // The stream holds mid-script and again before the turn ends, until a
                // test taps this, so a slow runner reads each stage before it moves on.
                Button("Next") { store.islandHeld = false }
                    .accessibilityIdentifier("harness.islandNext")
                    .accessibilityValue(store.islandHeld ? "held" : "running")
                Text("Sent \(store.islandSends.count)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("harness.islandSent")
                    // The last text sent, so a test can hold it against what the sheet showed.
                    .accessibilityValue(store.islandSends.last ?? "")
                Spacer(minLength: 0)
            }
        }
        .font(.footnote)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }
}

/// Synthetic data source shaped like the real stores (same field names the
/// TimelineHost consumes), fed by TranscriptFixtures-style content.
@Observable
@MainActor
final class TimelineHarnessStore {
    var messages: [ChatMessage] = []
    var streaming = false
    var liveText = ""
    var liveThinking = ""
    var liveTools: [LiveToolCall] = []
    var activity: String?
    var scrollToBottomSignal = 0
    /// Texts an island's "Send to AI" handed the page (see `onAction`).
    var islandSends: [String] = []
    /// The server's "always show what Walnut added", as
    /// `--timeline-harness-additions-shown` sets it (off: each bubble's long press).
    var showWalnutAdditions = ProcessInfo.processInfo.arguments
        .contains { $0.contains("timeline-harness-additions-shown") }
    /// The developer switch `ui.show_hidden_lines`, as `--timeline-harness-hidden-lines` sets it
    /// (with its fixture: replies whose status lines Walnut hid).
    var showHiddenLines = ProcessInfo.processInfo.arguments
        .contains { $0.contains("timeline-harness-hidden-lines") }
    @ObservationIgnored var bottomPinned = true
    @ObservationIgnored var streamOn = false
    /// The island stream waits while this is true (see `startIslandStream`).
    var islandHeld = false
    @ObservationIgnored private var streamTask: Task<Void, Never>?
    @ObservationIgnored private var counter = 0

    private static let cjk =
        "这一轮的分析结论如下:控制面在高负载下的重列风暴会导致缓存穿透,"
        + "监控指标显示每分钟的请求量在峰值时刻翻了三倍。**关键点**:先确认限流开关。"
    private static let code = "```bash\nkubectl get pods -A | sort | uniq -c | head -20\n```"

    init() {
        // `--timeline-harness-turns` opens on the turn-shape fixture instead, and
        // `--timeline-harness-turns-live` on a live turn a received message started.
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains(where: { $0.contains("timeline-harness-island-stream") }) {
            // `--timeline-harness-island-stream` opens empty; the test starts the stream.
            messages = []
        } else if arguments.contains(where: { $0.contains("timeline-harness-island") }) {
            // `--timeline-harness-island` opens on the quiz island, with whatever it
            // saved last time; `--timeline-harness-island-fresh` forgets that first.
            if arguments.contains(where: { $0.contains("timeline-harness-island-fresh") }) {
                IslandStateStore.shared.removeAll(scope: "harness")
            }
            messages = Self.islandQuizMessages()
        } else if arguments.contains(where: { $0.contains("timeline-harness-turns-live") }) {
            let live = TimelineTurnFixtures.liveTurn()
            messages = live.messages
            liveTools = live.tools
            liveText = TimelineTurnFixtures.liveText
            streaming = true
        } else if arguments.contains(where: { $0.contains("timeline-harness-turns-arrived") }) {
            // `--timeline-harness-turns-arrived`: a delivery just landed and its turn
            // runs, with nothing called yet.
            messages = TimelineTurnFixtures.liveTurn().messages
            streaming = true
            activity = "Thinking"
        } else if arguments.contains(where: { $0.contains("timeline-harness-turns-ended") }) {
            // `--timeline-harness-turns-ended`: the live turn, which ends two seconds
            // in while the refetch has not landed (the row must keep its calls).
            let live = TimelineTurnFixtures.liveTurn()
            messages = live.messages
            liveTools = live.tools
            streaming = true
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(2))
                let ended = TimelineTurnFixtures.endedTurn()
                self?.streaming = false
                self?.liveTools = ended.tools
                self?.messages = ended.messages
            }
        } else if let said = arguments.first(where: { $0.contains("timeline-harness-said-beside") }) {
            let before = said.hasSuffix("-as-before")
            messages = said.contains("-in-one-row") ? TimelineSaidBesideFixtures.inOneRow(asBefore: before)
                : TimelineSaidBesideFixtures.messages(asBefore: before)
        } else if arguments.contains(where: { $0.contains("timeline-harness-hidden-lines") }) {
            messages = TimelineHiddenLinesFixtures.messages()
        } else if arguments.contains(where: { $0.contains("timeline-harness-turns") }) {
            messages = TimelineTurnFixtures.messages()
        } else if arguments.contains(where: { $0.contains("timeline-harness-code") }) {
            // `--timeline-harness-code`: code blocks of several languages (label,
            // colors, Copy, Wrap); `--timeline-harness-code-stream` also streams a
            // long one in, a line every 80 ms.
            messages = TimelineCodeFixtures.messages()
            if arguments.contains(where: { $0.contains("timeline-harness-code-stream") }) {
                streaming = true
                activity = "Writing"
                streamTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(2))
                    for chunk in TimelineCodeFixtures.streamingChunks() {
                        try? await Task.sleep(for: .milliseconds(80))
                        guard let self else { return }
                        self.liveText += chunk
                    }
                    guard let self else { return }
                    self.activity = nil
                    self.streaming = false
                    self.messages.append(ChatMessage(id: "h-code-live", role: "assistant", text: self.liveText,
                                                     createdAt: "2026-08-08T10:05:00Z", kind: nil))
                    self.liveText = ""
                }
            }
        } else {
            appendMessages(120)
        }
    }

    func replaceWithIslandQuiz() {
        messages = Self.islandQuizMessages()
        scrollToBottomSignal += 1
    }

    private static func islandQuizMessages() -> [ChatMessage] {
        [ChatMessage(id: "h-quiz-ask", role: "user", text: "Give me a short quiz.",
                     createdAt: "2026-08-08T07:00:00Z", kind: nil),
         ChatMessage(id: "h-quiz", role: "assistant", text: TimelineRichFixtures.islandQuiz,
                     createdAt: "2026-08-08T07:00:01Z", kind: nil)]
    }

    func replaceWithTurnMessages() {
        messages = TimelineTurnFixtures.messages()
        scrollToBottomSignal += 1
    }

    func appendMessages(_ n: Int) {
        var next = messages
        for _ in 0..<n {
            counter += 1
            let i = counter
            let ts = String(format: "2026-08-08T06:%02d:%02dZ", (i / 60) % 60, i % 60)
            switch i % 10 {
            case 0..<5:
                next.append(ChatMessage(
                    id: "h-\(i)", role: "assistant",
                    text: i % 3 == 0
                        ? "## 第 \(i) 轮结论\n\n\(Self.cjk)\n\n\(Self.code)\n\n- 项目一:验证完成\n- 项目二:等待复核"
                        : "收到,第 \(i) 步完成。The check for step \(i) passed.",
                    createdAt: ts, kind: nil
                ))
            case 5..<8:
                next.append(ChatMessage(
                    id: "h-\(i)", role: "assistant", text: ["Bash", "Read", "Task"][i % 3],
                    createdAt: ts, kind: .tool,
                    detail: "harness command \(i)",
                    resultPreview: String(repeating: "result line \(i)\n", count: 8),
                    agent: i % 6 == 5 ? "explorer" : nil
                ))
            default:
                next.append(ChatMessage(
                    id: "h-\(i)", role: "user",
                    text: "继续第 \(i) 项,注意只读操作。", createdAt: ts, kind: nil
                ))
            }
        }
        messages = next
        scrollToBottomSignal += 1
    }

    /// Append one of every rich-HTML shape (see TimelineRichFixtures) to the
    /// existing synthetic history — the mixed case, where web-view rows sit
    /// between ordinary native text and tool chips.
    func appendRichMessages() {
        var next = messages
        for (id, text) in TimelineRichFixtures.messages(startingAt: counter) {
            counter += 1
            next.append(ChatMessage(
                id: id, role: "assistant", text: text,
                createdAt: "2026-08-08T08:00:00Z", kind: nil
            ))
        }
        messages = next
        scrollToBottomSignal += 1
    }

    /// A reasoning row and a tool row whose text is WIDER THAN THE DRAWER'S RENDER
    /// WINDOW, appended at the end so a tap is one scroll away.
    ///
    /// This is the drawer's most interesting state and the hardest to reach: a live
    /// server clips a reasoning excerpt to 2,001 characters and a tool result to 700,
    /// both far under the 20,000-character window, so on real data the footer has
    /// nothing to say and the controls never appear. At an accessibility text size
    /// that mattered — the footer sat at the END of the scrolling text, 216 pages
    /// down, and the only control that could reveal the rest was unreachable
    /// (2026-09-12 gate). A fixture is the only way a device pass can look at it.
    func appendWithheldMessages() {
        var next = messages
        counter += 1
        let reasoning = Self.longText(prefix: "Reasoning step", target: 30_000)
        next.append(ChatMessage(
            id: "h-withheld-\(counter)", role: "assistant",
            text: "Weighing the two migration orders before touching the schema",
            createdAt: "2026-08-08T09:00:00Z", kind: .thinking,
            thinkingText: reasoning
        ))
        counter += 1
        next.append(ChatMessage(
            id: "h-withheld-\(counter)", role: "assistant", text: "Bash",
            createdAt: "2026-08-08T09:00:01Z", kind: .tool,
            detail: "rg --json 'migration' -g '!node_modules'",
            resultPreview: Self.longText(prefix: "match", target: 30_000),
            inputPreview: Self.longText(prefix: "argv", target: 25_000)
        ))
        messages = next
        scrollToBottomSignal += 1
    }

    /// Prose-shaped filler of a known length: sentences, so wrapping and truncation
    /// behave the way they do on real text rather than on one unbreakable word.
    private static func longText(prefix: String, target: Int) -> String {
        var out = ""
        var i = 1
        while out.count < target {
            out += "\(prefix) \(String(format: "%03d", i)) of the run held its budget "
                + "and the next one is queued behind it. "
            i += 1
        }
        return String(out.prefix(target))
    }

    /// The reported table and the wide one, as one letter (`harness.letterTable`).
    private(set) var tableLetter = ""

    /// Only markdown tables whose cells hold `<br>`, each followed by prose: the
    /// screenshot view for the 2026-10-09 report, where one `<br>` sent a whole
    /// table into a web view as raw `| a | b |` text. A row the formula
    /// under-measures draws over the prose below it, which is why prose follows.
    func replaceWithTableMessages() {
        let weekend = """
        ## Weekend draft

        | Time | Saturday 10/10 | Sunday 10/11 |
        |---|---|---|
        | Morning | 10:00 call the repair shop (most open on Saturday morning)<br>10:30-12:30 **set up the proxy on Windows** | **Climbing** |
        | Afternoon | 14:00-16:00 **launch post**: pick A or B first | **Pickleball** |
        | Evening | **finish the game**, no time limit | rest, early night |

        The prose right under the table must start below its last row.
        """
        let steps = """
        A two-line header and a three-line cell:

        | Step<br>(owner) | Status |
        |---|---|
        | Build | one<br>two<br>three |
        | Ship | done, and `<br>` in code stays literal |
        | Docs | spaced <br> break, escaped \\<br> stays |

        Nothing below this line may be covered.
        """
        // The 2026-10-27 report: a two-column table whose cells list several tasks
        // each, long English and CJK, `<br>` between them. Every row needs its own
        // separator, and a cell wraps instead of running off the right edge.
        let running = """
        | \u{5728}\u{54EA}\u{8DD1} | \u{6B63}\u{5728}\u{8DD1}\u{7684}\u{4EFB}\u{52A1} |
        |---|---|
        | devbox | Every input box keeps its unsent draft (\u{8349}\u{7A3F}\u{6C38}\u{4E45}\u{4FDD}\u{5B58},\u{6362}\u{8BBE}\u{5907}\u{4E5F}\u{5728})<br>Phones & Cloud settings confusion and QR flow<br>Reply-language line in the per-message banner<br>Notes lead (Notes VP) |
        | Mac | Main (\u{6211})<br>Walnut lead (Walnut VP)<br>iOS - \u{4E91}\u{7AEF} Walnut \u{67B6}\u{6784}\u{8BBE}\u{8BA1} \u{B7} App Store<br>iOS uploads files and videos into a session<br>Ask here \u{4E0E}\u{8F93}\u{5165}\u{6846}\u{5F15}\u{7528} \u{B7} Voice Settings<br>Walnut Demo and Promotion Campaign\u{3001}Growth: weekly report and pain map<br>\u{8FD8}\u{6709}\u{51E0}\u{4E2A}\u{6682}\u{65F6}\u{7A7A}\u{95F2}\u{7684}:\u{72B6}\u{6001}\u{548C} Board \u{91CD}\u{65B0}\u{8BBE}\u{8BA1}\u{3001}Usage & Costs \u{9875}\u{9762}\u{91CD}\u{505A} |

        Every task must sit under the right row, and nothing may be cut at the right edge.
        """
        let wide = """
        A wide table: five columns of long text cannot all fit a phone, so it scrolls sideways.

        | Host | Owner | What runs there | Why it runs there | Next step |
        |---|---|---|---|---|
        | devbox | Walnut lead | Builds, Linux tests and long gates | Always on, more cores than the Mac | Move the nightly gate there |
        | Mac | Main | The server, iOS builds and simulators | Signing and WebKit need the Mac | Keep the simulators on lane B |

        The prose after the wide table.
        """
        tableLetter = running + "\n\n" + wide
        messages = [weekend, steps, running, wide].enumerated().map { offset, text in
            ChatMessage(id: "h-table-\(offset)", role: "assistant", text: text,
                        createdAt: "2026-08-08T10:00:0\(offset)Z", kind: nil)
        }
        scrollToBottomSignal += 1
    }

    /// Only the rich fixtures, nothing else — the screenshot view, where every
    /// row on screen is one of the shapes under test.
    func replaceWithRichMessages() {
        messages = []
        appendRichMessages()
    }

    /// Stream a rich reply the way a model writes one: the tail sits mid-tag for
    /// several ticks, which is the case a naive renderer paints as half a `<div`.
    func startRichStream() {
        guard !streamOn else { return }
        streamOn = true
        streaming = true
        liveText = ""
        activity = "Thinking"
        let chunks = TimelineRichFixtures.streamingChunks()
        streamTask = Task { @MainActor [weak self] in
            for chunk in chunks {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self, self.streamOn else { return }
                self.liveText += chunk
                self.activity = "Writing"
            }
            guard let self, self.streamOn else { return }
            self.activity = nil
        }
    }

    /// Stream `TimelineRichFixtures.islandStreamChunks` (one every 600 ms), hold in the
    /// middle of the script, keep the finished reply live until it is let go again, then
    /// end the turn so the saved message replaces the live one. Each hold lasts until
    /// `harness.islandNext` is tapped: on a loaded CI runner one XCUI query took seconds,
    /// and a clocked 3 s pause was over before the test looked (2026-11-01, run 41315324674).
    func startIslandStream() {
        guard !streamOn else { return }
        IslandStateStore.shared.removeAll(scope: "harness")
        messages = [ChatMessage(id: "h-island-ask", role: "user", text: "Plan my week.",
                                createdAt: "2026-08-08T07:00:00Z", kind: nil)]
        streamOn = true
        streaming = true
        liveText = ""
        activity = "Writing"
        let chunks = TimelineRichFixtures.islandStreamChunks()
        streamTask = Task { @MainActor [weak self] in
            for (index, chunk) in chunks.enumerated() {
                if index == 10, await self?.holdIsland() != true { return }
                try? await Task.sleep(for: .milliseconds(600))
                guard let self, self.streamOn else { return }
                self.liveText += chunk
            }
            guard await self?.holdIsland() == true, let self else { return }
            self.stopStream()
        }
    }

    /// Stream `TimelineRichFixtures.islandPairChunks`, hold with the reply complete
    /// and still live, then end the turn on `harness.islandNext`, so the saved
    /// message's rows replace the live ones.
    func startIslandPair() {
        guard !streamOn else { return }
        IslandStateStore.shared.removeAll(scope: "harness")
        // A step above the reply that is gone once the turn ends, the way a
        // finished turn folds its steps: every row of the reply moves up one.
        messages = [ChatMessage(id: "h-pair-ask", role: "user", text: "Two blocks, please.",
                                createdAt: "2026-08-08T07:00:00Z", kind: nil),
                    ChatMessage(id: Self.pairStepID, role: "assistant", text: "Checking the two blocks first.",
                                createdAt: "2026-08-08T07:00:01Z", kind: nil)]
        streamOn = true
        streaming = true
        liveText = ""
        activity = "Writing"
        let chunks = TimelineRichFixtures.islandPairChunks()
        streamTask = Task { @MainActor [weak self] in
            for chunk in chunks {
                try? await Task.sleep(for: .milliseconds(600))
                guard let self, self.streamOn else { return }
                self.liveText += chunk
            }
            guard await self?.holdIsland() == true, let self else { return }
            self.stopStream()
        }
    }

    /// Wait until the island stream is let go; false when the stream stopped meanwhile.
    private func holdIsland() async -> Bool {
        islandHeld = true
        while islandHeld, streamOn, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(100))
        }
        islandHeld = false
        return streamOn && !Task.isCancelled
    }

    func startStream() {
        guard !streamOn else { return }
        streamOn = true
        streaming = true
        liveText = ""
        activity = "Thinking"
        streamTask = Task { @MainActor [weak self] in
            var tick = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(120))
                guard let self, self.streamOn else { return }
                tick += 1
                self.liveText += "流式输出第 \(tick) 段:\(Self.cjk)\n\n"
                if tick % 10 == 0 { self.liveText += Self.code + "\n\n" }
                self.activity = tick % 7 < 4 ? "Thinking" : "Bash · harness"
            }
        }
    }

    private static let pairStepID = "h-pair-step"

    /// Reasoning only, a sentence at a time, until Stop.
    func startThoughtStream() {
        guard !streamOn else { return }
        streamOn = true
        streaming = true
        liveText = ""
        liveThinking = ""
        activity = nil
        streamTask = Task { @MainActor [weak self] in
            var tick = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(600))
                guard let self, self.streamOn else { return }
                tick += 1
                self.liveThinking += (tick == 1 ? "" : " ") + "Step \(tick): weighing what the request needs before answering."
            }
        }
    }

    func stopStream() {
        streamOn = false
        streamTask?.cancel()
        streamTask = nil
        messages.removeAll { $0.id == Self.pairStepID }
        if !liveThinking.isEmpty {
            counter += 1
            messages.append(ChatMessage(
                id: "h-thought-\(counter)", role: "assistant",
                text: String(liveThinking.prefix(160)), createdAt: "2026-08-08T07:00:00Z",
                kind: .thinking, thinkingText: liveThinking
            ))
        }
        liveThinking = ""
        if !liveText.isEmpty {
            counter += 1
            messages.append(ChatMessage(
                id: "h-live-\(counter)", role: "assistant", text: liveText,
                createdAt: "2026-08-08T07:00:00Z", kind: nil
            ))
        }
        streaming = false
        liveText = ""
        activity = nil
    }
}
/// Code block fixtures for `--timeline-harness-code`.
enum TimelineCodeFixtures {
    static func messages() -> [ChatMessage] {
        let texts = [
            "Where is the object key built?",
            """
            Found it. The key is built in `Object.Key()`:

            ```go
            // pkg/remote/object.go:31-34
            func (o *Object) Key() string {
            \t// Namespace first, so keys of one namespace sort together.
            \treturn o.Namespace + "/" + o.Name
            }
            ```

            Reproduce the slow path with a long timeout:

            ```bash
            cd ~/src/marina && GOFLAGS=-count=1 go test ./pkg/remote/... -run TestObjectKey -bench BenchmarkKey -timeout 600s -v | tee /tmp/bench.log
            ```

            ```swift
            import Foundation

            /// Healthy workers per region.
            func summarize(_ workers: [Worker]) -> [String: Int] {
                var counts: [String: Int] = [:]
                for w in workers where w.healthy { counts[w.region, default: 0] += 1 }
                return counts // e.g. ["us-west-2": 112]
            }
            ```

            ```json
            { "region": "us-west-2", "healthy": 112, "drained": 3, "ok": true }
            ```

            ```
            BenchmarkKey-8   52341172   22.9 ns/op
            PASS
            ```
            """,
        ]
        return texts.enumerated().map { i, text in
            ChatMessage(id: "h-code-\(i)", role: i == 0 ? "user" : "assistant", text: text,
                        createdAt: "2026-08-08T10:00:0\(i)Z", kind: nil)
        }
    }

    /// A long TypeScript block arriving a line at a time.
    static func streamingChunks() -> [String] {
        var chunks = ["Generating the worker table:\n\n```ts\nexport const WORKERS = [\n"]
        for i in 0..<120 {
            chunks.append("  { id: \(i), name: \"worker-\(i)\", region: \"\(["us-west-2", "eu-central-1"][i % 2])\", healthy: \(i % 7 != 0) },\n")
        }
        chunks.append("];\n```\n\nAll 120 workers written.")
        return chunks
    }
}
#endif
