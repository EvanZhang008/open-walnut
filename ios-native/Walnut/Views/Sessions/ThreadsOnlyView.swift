import SwiftUI

/// Threads only on the phone (experiment threads_modes, `WalnutTask.threadsOnly`). The session page
/// is the task's Threads view itself, in one column, the design the user picked on 2026-12-01
/// ("one column of threads, the chat at the bottom", design 1 of ten): the same cards and groups as
/// the Threads sheet and the Org page (`OrgThreadsView`), and the page's own box under them.
///
/// A message he sends is a card at once, first in Pending triage (2026-12-01, the user: "it shoud
/// immediately show up ... a new category, Pending triage", "put it first in pending triage not in
/// working"): his words fly from above the box into it. Once Walnut filed it, a new subject's thread
/// takes that place and waits there until the agent places it (`OrgThreadTriage`); words filed into
/// a thread he already had light that card where it is, nothing scrolling under him ("so anooyin
/// ever time create a new thread it open in progress"). A thread merged into another, both cards in
/// sight, flies as a card into that one; its record stays in Pending triage a minute. The folds he
/// opens are his, kept for this task. Reduce Motion: no flight.
struct ThreadsOnlyView: View {
    let store: OrgThreadsStore
    /// The task's name, for the cards' words.
    let name: String
    let sessionId: String
    /// What the box sent and Walnut has not filed yet (the session page writes, this page drops).
    @Binding var sends: [ThreadsOnlySend]
    /// The thread a push or a link asked for, once per request.
    var focus: OrgThreadFocus? = nil
    /// The thread the page last brought forward, for the box's short remark rule.
    var onOpen: (ThreadsOnlyOpen?) -> Void = { _ in }
    /// The page took `focus`: the session page drops it, so a rebuilt page does not replay it.
    var onFocusTaken: () -> Void = {}

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The thread a push asked for: revealed (its group opened, scrolled to, flashed).
    @State private var pageFocus: OrgThreadFocus?
    @State private var revealedAt: Date?
    @State private var cover: OrgNodePageCover?
    @State private var flights: [ThreadsOnlyFlight] = []
    @State private var places = ThreadsOnlyPlaces()
    /// Cards lit where they are for a moment (his words landed there).
    @State private var lit: Set<String> = []
    /// Brings the top (Pending triage) into view when he sends.
    @State private var topAt: Date?
    /// The thread his last message went to, or the push's, whichever came last.
    @State private var latest: String?
    /// A read from the server came in on this visit: a merge before it (the copy on the phone
    /// against the first read) is not one he saw happen.
    @State private var live = false
    /// The sends this page has taken in (each once).
    @State private var launched: Set<UUID> = []

    /// An unfiled message's card goes after this long (the message itself is in the chat, Show Chat).
    private static let pendingMaxSeconds = 60.0
    private static let flightSeconds = 0.55
    /// How long a bubble waits for its card to come to rest in sight.
    private static let aimSeconds = 2.5
    private static let litSeconds = 2.5

    private var open: ThreadsOnlyOpen? {
        guard let id = latest, let t = store.threads?.first(where: { $0.id == id }), t.closed == nil else { return nil }
        return ThreadsOnlyOpen(id: id, needs: t.state == "needs")
    }

    var body: some View {
        OrgThreadsView(store: store, name: name, sessionId: sessionId, focus: pageFocus,
                       revealedAt: $revealedAt, cover: $cover, flightPlaces: places,
                       pending: sends, foldMemoryKey: "threadsOnly.folds.\(store.taskId)", lit: lit, topAt: topAt)
            .overlay { ThreadsOnlyFlightsLayer(flights: flights, places: places) }
            .onChange(of: sends.map(\.id), initial: true) { _, _ in launch() }
            .onChange(of: store.threads) { old, new in
                land(new ?? [])
                if live { mergedAway(old: old ?? [], new: new ?? []) }
                if store.lastRead != nil { live = true }
            }
            .onChange(of: focus, initial: true) { _, f in
                guard let f else { return }
                pageFocus = f
                latest = f.threadId
                onFocusTaken()
            }
            .onChange(of: open, initial: true) { _, o in onOpen(o) }
            .task {
                await store.hydrate()
                await store.load()
            }
            .onAppear { store.viewerAppeared() }
            .onDisappear { store.viewerLeft() }
            // A failed read is tried again while the page is up, as the Threads sheet does.
            .task(id: store.lastRead?.failed == true) {
                while store.lastRead?.failed == true, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(OrgThreadsStore.retrySeconds))
                    guard !Task.isCancelled, store.lastRead?.failed == true else { return }
                    if !store.loading { await store.load() }
                }
            }
            .sheet(item: $cover) { cover in
                switch cover {
                case .task(let target):
                    TaskSessionSheet(target: target)
                        .presentationDetents([.large])
                        .presentationDragIndicator(.visible)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("threadsOnly.view")
    }

    // MARK: - Sends

    /// Each new send: its card is drawn at the top of Pending triage at once, the top comes into
    /// view, and its words fly from above the box into that card. A send taken back (it did not go)
    /// takes its card and bubble with it.
    private func launch() {
        let live = Set(sends.map(\.id))
        flights.removeAll { f in f.sendId.map { !live.contains($0) } == true }
        for s in sends where !launched.contains(s.id) {
            let id = s.id
            launched.insert(id)
            // One sent straight to a thread (a short remark) has no card of its own: that card lights.
            if s.threadId == nil {
                topAt = Date()
                if !reduceMotion {
                    flights.append(ThreadsOnlyFlight(text: s.text, from: nil, sendId: id, mergedId: nil))
                    fly(sendId: id, toPlace: ThreadsOnlyPendingCard.placeKey(id))
                }
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(Self.pendingMaxSeconds))
                // Never filed where this page could see it: its card goes.
                sends.removeAll { $0.id == id }
            }
            // The list is read again soon after a send, as the feed may be slow to say it changed.
            Task { @MainActor in
                for wait in [1.5, 4.0, 9.0, 20.0] {
                    try? await Task.sleep(for: .seconds(wait))
                    guard sends.contains(where: { $0.id == id }) else { return }
                    if !store.loading { await store.load() }
                }
            }
        }
        if let threads = store.threads { land(threads) }
    }

    /// Each send its thread now shows: its card goes, and the thread takes over. A new subject is
    /// in Pending triage where the card was; words filed into a thread he had light it where it is.
    private func land(_ all: [OrgThread]) {
        var landed: [(send: ThreadsOnlySend, thread: String)] = []
        for s in sends {
            guard let t = ThreadsOnlyFiling.filedUnder(text: s.text, threadId: s.threadId, sentAt: s.at, in: all, known: s.known) else { continue }
            landed.append((s, t.id))
        }
        guard !landed.isEmpty else { return }
        sends.removeAll { s in landed.contains { $0.send.id == s.id } }
        latest = landed.last?.thread
        let had = Set(landed.filter { $0.send.known.contains($0.thread) || $0.send.threadId != nil }.map(\.thread))
        guard !had.isEmpty else { return }
        withAnimation(reduceMotion ? nil : .easeIn(duration: 0.2)) { lit.formUnion(had) }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(Self.litSeconds))
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.6)) { lit.subtract(had) }
        }
    }

    // MARK: - Flights

    /// Sets a bubble off once its place is at rest in sight (two looks at the same place); a place
    /// that never comes into sight takes its bubble away unflown.
    private func fly(sendId: UUID?, mergedId: String? = nil, toPlace key: String) {
        guard let flight = flights.first(where: { (sendId != nil && $0.sendId == sendId) || (mergedId != nil && $0.mergedId == mergedId) }) else { return }
        let id = flight.id
        Task { @MainActor in
            let deadline = Date().addingTimeInterval(Self.aimSeconds)
            var previous: CGRect?
            var aim: CGRect?
            while Date() < deadline {
                try? await Task.sleep(for: .milliseconds(80))
                if let now = places.visible(key) {
                    if let previous, abs(previous.minY - now.minY) < 1 { aim = now; break }
                    previous = now
                } else {
                    previous = nil
                }
            }
            guard let aim, let j = flights.firstIndex(where: { $0.id == id }) else {
                withAnimation(.easeOut(duration: 0.3)) { flights.removeAll { $0.id == id } }
                return
            }
            flights[j].to = aim
            withAnimation(.easeOut(duration: Self.flightSeconds)) { flights[j].across = true }
            withAnimation(.easeIn(duration: Self.flightSeconds)) { flights[j].down = true }
            try? await Task.sleep(for: .seconds(Self.flightSeconds))
            flights.removeAll { $0.id == id }
        }
    }

    /// A thread merged into another (the one that lists it in `was`), both cards in sight: the
    /// merged card flies from its last place into that one. Out of sight, the cards just show the
    /// merge (the page does not scroll for it); its record says where it went (Pending triage).
    private func mergedAway(old: [OrgThread], new: [OrgThread]) {
        for (gone, into) in ThreadsOnlyFiling.merges(old: old, new: new) {
            guard !reduceMotion, let rect = places.visible(gone.id), places.visible(into.id) != nil else { continue }
            flights.append(ThreadsOnlyFlight(text: gone.title, from: rect, sendId: nil, mergedId: gone.id))
            fly(sendId: nil, mergedId: gone.id, toPlace: into.id)
        }
    }
}
