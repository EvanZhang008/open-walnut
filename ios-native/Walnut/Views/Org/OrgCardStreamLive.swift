import SwiftUI

/// A thread's card shows its reply as it is written (experiment `threads_card_stream`), the phone's
/// side of the web's `web/src/components/org/card-stream.ts`.
///
///   session stream (SessionConversationStore: snapshot / turn-start / text-delta / tool /
///         |  turn-end / error / status, after its replay gate and replay twin)
///         v
///   OrgCardTurnFeed: the live turn, one text per message, read once per change (OrgCardTurnFeed.swift)
///         |  any frame schedules one read (`streamReadMs`), so a burst is read once
///         v
///   OrgCardStream.watchStep -> cards -> one `Slot` per thread (its words, whether written)
///         v
///   OrgThreadCard asks `liveFor(thread)`; only the live words view reads a slot's words, so a
///   delta redraws that view alone, never a sibling card or the list.
///
/// The surfaces that hold the session's chat give it to their Threads (`OrgCardStreamHost`: the
/// Threads sheet over a chat, Threads only). The feed follows every frame, the switch on or off, so
/// where a turn stands is never lost; reads run only with the switch on and a surface on screen,
/// and leaving it forgets the watch, as the web's store dies with its surface. Nothing is written
/// and nothing is polled. The stored card takes the words' place the moment it answers anew after
/// their end line came, or the server says the turn's lines are written and gave this thread
/// nothing (`storedTookOver`, from what the card answered when the words first showed: recorded as
/// they first come, from the thread store, so a card first drawn later knows it too); words the
/// server never spoke for go `endWaitMs` after the turn ended; an error turn ends them at once.
@MainActor
@Observable
final class OrgCardStreamLive {
    /// One thread's live words. Observed on its own: the words view reads `words`, the card `writing`.
    @MainActor
    @Observable
    final class Slot {
        fileprivate(set) var words: String
        fileprivate(set) var writing: Bool
        init(words: String, writing: Bool) { self.words = words; self.writing = writing }
    }

    /// What a boxed card draws: the slot, whether still written, his message the words answer.
    struct BoxLive {
        let slot: Slot
        let writing: Bool
        let his: OrgThreadMessage?
        let sid: String
    }

    let sessionId: String
    /// The turn the words are of, counted up per turn this page saw stream.
    private(set) var turn = 0
    /// The threads with live words now (changes only when the set does).
    private(set) var liveIDs: Set<String> = []

    /// The node's threads as the surface holds them (`OrgCardStreamHost`), for what each card
    /// answers when its words first show.
    @ObservationIgnored var threadsNow: () -> [OrgThread] = { [] }
    @ObservationIgnored private var slots: [String: Slot] = [:]
    @ObservationIgnored private var feed = OrgCardTurnFeed()
    @ObservationIgnored private var watch = OrgCardStream.TurnWatch.new
    @ObservationIgnored private var status: String?
    @ObservationIgnored private var viewers = 0
    @ObservationIgnored private var readTask: Task<Void, Never>?
    @ObservationIgnored private var dropTask: Task<Void, Never>?
    /// What the feed and the status were at the last read: a read with nothing new is skipped.
    @ObservationIgnored private var readAt: (rev: Int, status: String?)?
    /// What each thread's stored card answered with when its words of this turn first showed.
    @ObservationIgnored private var starts: [String: (sig: String, read: Int)] = [:]
    @ObservationIgnored private var startsTurn = -1

    init(sessionId: String) { self.sessionId = sessionId }

    private var on: Bool { OrgCardStream.inForce(ServerClientSettings.shared.isOn) }
    private static func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

    // MARK: - The stream's frames (SessionConversationStore), followed with the switch off too

    func feedTurnStart() { feed.turnStarted(); soon() }
    func feedSeed(_ seed: OrgCardTurnFeed.Seed, streaming: Bool) { feed.seeded(seed, streaming: streaming, keep: on); soon() }
    func feedDelta(_ delta: String) { feed.delta(delta, keep: on); soon() }
    func feedTool() { feed.toolStarted() }
    func feedSentBack(_ words: String) { feed.tookBack(words); soon() }
    func feedTurnEnd() { feed.ended(); soon() }
    func feedStatus(_ s: String) { guard !s.isEmpty else { return }; status = s; soon() }
    /// An error turn writes no card: its words go at once.
    func feedError() {
        feed.ended()
        guard viewers > 0, on else { return }
        watch.endedAt = Self.nowMs()
        put(.none)
    }

    // MARK: - On screen

    func attach() {
        viewers += 1
        if viewers == 1, on { read() }
    }

    /// The last surface left: the watch starts over next time (an old turn's words never show on a mount).
    func detach() {
        viewers = max(0, viewers - 1)
        guard viewers == 0 else { return }
        readTask?.cancel(); readTask = nil
        dropTask?.cancel(); dropTask = nil
        watch = .new
        readAt = nil
        starts = [:]
        put(.none)
    }

    /// One read `streamReadMs` after the first frame since the last read. Every frame waits the same
    /// moment (a turn's start and end too, where the web reads at once): a cloud replica replays its
    /// ring to a new connection in one burst, and a burst read as one sees only where it ends (an
    /// old turn that ended shows nothing), never an old turn's words for a moment.
    private func soon() {
        guard viewers > 0, on, readTask == nil else { return }
        readTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(OrgCardStream.streamReadMs))
            guard !Task.isCancelled, let self else { return }
            self.readTask = nil
            self.read()
        }
    }

    private func read() {
        if let at = readAt, at.rev == feed.rev, at.status == status { return }
        readAt = (feed.rev, status)
        var f = feed
        let r = OrgCardStream.watchStep(watch, stream: (isStreaming: f.isStreaming, completedLen: f.completedLen),
                                        status: status, now: Self.nowMs()) { _, ended in f.cards(ended: ended) }
        feed = f
        watch = r.w
        if r.newTurn { turn += 1; dropTask?.cancel(); dropTask = nil }
        if let cards = r.cards { put(cards) }
        // Ended: the words wait the server's bound at most; `liveFor` swaps in the stored card sooner.
        if r.ended {
            dropTask?.cancel()
            dropTask = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(OrgCardStream.endWaitMs))
                guard !Task.isCancelled else { return }
                self?.put(.none)
            }
        }
    }

    /// Put the turn's cards: an unchanged slot is not written, so its readers do not redraw. A
    /// thread live for the first time this turn has what its stored card answers now recorded.
    private func put(_ cards: OrgCardStream.LiveCards) {
        syncTurn()
        var ids = Set<String>()
        var threads: [OrgThread]?
        for c in cards.list {
            ids.insert(c.thread)
            if starts[c.thread] == nil {
                if threads == nil { threads = threadsNow() }
                if let t = threads?.first(where: { $0.id == c.thread || $0.was?.contains(c.thread) == true }) { record(c.thread, t) }
            }
            if let s = slots[c.thread] {
                if s.words != c.words { s.words = c.words }
                if s.writing != c.writing { s.writing = c.writing }
            } else {
                slots[c.thread] = Slot(words: c.words, writing: c.writing)
            }
        }
        for k in slots.keys where !ids.contains(k) { slots[k] = nil }
        if ids != liveIDs { liveIDs = ids }
    }

    private func syncTurn() {
        if startsTurn != turn { starts = [:]; startsTurn = turn }
    }

    private func record(_ key: String, _ t: OrgThread) {
        starts[key] = (OrgCardStream.answerSig(t), OrgCardStream.cardsReadOf(t, sid: sessionId))
    }

    // MARK: - A card's read

    /// Thread `t`'s live words now, nil once the stored card took their place, for a card first
    /// drawn after that moment (`OrgCardStream.showsLive`), or with the switch off. Reads the card's
    /// own slice (the set of live threads, its slot's `writing`, the turn), never the words.
    func liveFor(_ t: OrgThread) -> BoxLive? {
        guard on else { return nil }
        let ids = liveIDs
        _ = turn
        // Under its id, or an id a merge put under it (its `was`).
        guard let key = ([t.id] + (t.was ?? [])).first(where: { ids.contains($0) }), let slot = slots[key] else { return nil }
        syncTurn()
        let writing = slot.writing
        let sig = OrgCardStream.answerSig(t)
        let read = OrgCardStream.cardsReadOf(t, sid: sessionId)
        let start = starts[key]
        guard OrgCardStream.showsLive(writing: writing, turnEnded: watch.endedAt != nil, start: start, sigNow: sig, readNow: read) else { return nil }
        if start == nil { starts[key] = (sig, read) }
        return BoxLive(slot: slot, writing: writing, his: OrgCardStream.answeredByLive(t)?.m, sid: sessionId)
    }
}

extension EnvironmentValues {
    /// The live cards of the session whose chat this surface holds (nil: none, as on the Org page).
    @Entry var orgCardStream: OrgCardStreamLive? = nil
}

/// A surface that holds a session's chat gives its Threads that session's live cards while it is on
/// screen, and the node's threads they are matched with.
struct OrgCardStreamHost: ViewModifier {
    let live: OrgCardStreamLive
    let threads: OrgThreadsStore

    func body(content: Content) -> some View {
        content
            .environment(\.orgCardStream, live)
            .onAppear {
                live.threadsNow = { threads.threads ?? [] }
                live.attach()
            }
            .onDisappear { live.detach() }
    }
}

/// The words being written, whole, as the box draws an answer (no inner scroll; a reply past the
/// chat's own live bound shows its newest part, as the chat does). The only view that reads them,
/// so a delta redraws it alone. One element for VoiceOver while written, which says it changes.
struct OrgCardLiveWords: View {
    let slot: OrgCardStreamLive.Slot
    let sid: String
    var font = Font.subheadline

    var body: some View {
        let words = LiveMarkdownWindow.boundedTail(slot.words).text
        // Streaming, as the web's live answer (ThreadReviewSidebar withLiveAnswers): Walnut's lines out of the
        // whole text, before the tail cut, so a lead-in above the cut still keeps a list it introduces.
        let shown = LiveMarkdownWindow.boundedTail(TimelineTurnMarker.stripLive(slot.words, listHidden: ServerClientSettings.shared.listHidden)).text
        // Parsed each delta, never cached: a new text every 150 ms (`LetterMarkdownBody.blocks`).
        LetterMarkdownBody(markdown: shown, cache: .skip)
            .linked(from: OrgThreadModel.answerSource(.init(text: words, at: "", sid: sid)))
            .markdownBodyFont(font)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: slot.writing ? .combine : .contain)
            .accessibilityAddTraits(.updatesFrequently)
            .accessibilityIdentifier("org.thread.box.live")
    }
}
