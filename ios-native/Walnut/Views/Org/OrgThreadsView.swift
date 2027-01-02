import SwiftUI

/// An Org node's Threads on the phone: the user's own requests to Main or a VP, one card per
/// subject, as the web's Threads view (`web/src/components/org/OrgThreads.tsx`). What is for him
/// now leads; snoozed, in progress and closed threads wait behind one quiet line each.
struct OrgThreadsView: View {
    let store: OrgThreadsStore
    /// The node's name ("Walnut VP", "CEO").
    let name: String
    /// The node's chat, for Follow up; nil when it has none yet.
    let sessionId: String?
    /// The thread a push or a link asked for, by request: shown open, scrolled to and marked
    /// for a moment, once per request (`OrgThreadRevealModel`).
    var focus: OrgThreadFocus? = nil
    /// The request already revealed; the node's page keeps it, so a tab switch does not scroll again.
    var revealedAt: Binding<Date?> = .constant(nil)
    /// What the node's page shows over itself. A card asks for a task's session here and the
    /// page presents it, so a request the page takes can take it down.
    let cover: Binding<OrgNodePageCover?>

    /// How many threads the node's own status counts for him (`user_status.threads.shown`).
    var nodeShown: Int? = nil
    /// Where each card sits on screen, for the Threads only page's flights (`ThreadsOnlyPlaces`).
    var flightPlaces: ThreadsOnlyPlaces? = nil
    /// Threads only: his messages Walnut has not filed yet, drawn first in Pending triage (the page's last group).
    var pending: [ThreadsOnlySend] = []
    /// Threads only: his taps on group heads are kept under this key (one per task), so each task's
    /// folds are independent of the others' and are restored when its layout is opened again.
    /// Nil: kept per node (`keptKey`).
    var foldMemoryKey: String? = nil
    /// Cards lit for a moment where they are (his message landed in a thread he had), no scroll.
    var lit: Set<String> = []
    /// Each new time (his send) opens Pending triage for the visit and brings it into view.
    var topAt: Date? = nil
    /// What the page keeps of this list while he looks at something else on it (nil: nothing).
    var visit: OrgListVisit? = nil
    /// Told which card he reads once its title is scrolled away, for the page's bar.
    var readingCard: OrgThreadReading? = nil
    /// Closes the sheet it is in, for the lighter page's own bar (`OrgLight`).
    var onClose: (() -> Void)? = nil

    var focusThreadId: String? { activeFocus?.threadId }
    /// That request has not brought its card into view yet.
    var owesFocus: Bool { OrgThreadRevealModel.owes(activeFocus, revealedAt: revealedAt.wrappedValue) }
    /// A card's parent line was tapped: the parent's card comes into view as a push brings one.
    @State var ownFocus: OrgThreadFocus?
    /// Taps on each card's parent line, by thread and parent id: where its next tap goes (`OrgThreadLayers.target`).
    @State private var parentClicks: [String: Int] = [:]
    /// The newer of the page's request (a push, a link) and a parent line's tap.
    var activeFocus: OrgThreadFocus? {
        [focus, ownFocus].compactMap { $0 }.max { $0.at < $1.at }
    }

    /// The groups opened for this visit only, per node ("<node>/<group>"): a card brought into view
    /// (a push, an approval, a parent line, his send) opens its group without touching his choice.
    private var openFolds: Set<String> {
        get { stay.folds }
        nonmutating set { stay.folds = newValue }
    }
    var stay: OrgListVisit { visit ?? ownVisit }
    @State private var ownVisit = OrgListVisit()
    /// His own taps on group heads, kept per node (`OrgThreadGroupFolds`; 2026-12-06, every group
    /// folds, Needs you (and Done) open at first, and what he chose is kept).
    @State private var keptFolds = OrgThreadGroupFolds.Kept()
    @State private var keptLoaded = false
    /// His kept choices, read from the phone's store until this view took them in (no flash).
    private var kept: OrgThreadGroupFolds.Kept {
        keptLoaded ? keptFolds : Self.readKept(keptKey)
    }
    /// Every group folds (`OrgThreadGroupFolds`, the web's switch `threads_fold_by_state`).
    private var foldsOn: Bool { lightOn || ServerClientSettings.shared.isOn(OrgThreadGroupFolds.experimentID) }
    /// Where his taps are kept: under `foldMemoryKey` (Threads only, per task), else per node; with
    /// the switch off, elsewhere only the finished kind's Done, under the web's `threads.showDone` key.
    private var keptKey: String { foldMemoryKey ?? (foldsOn ? OrgThreadGroupFolds.pageKey + store.taskId : OrgThreadDoneKind.foldKey) }
    private func keeps(_ id: String) -> Bool { foldsOn || foldMemoryKey != nil || id == Fold.finished.rawValue }
    private static func readKept(_ key: String) -> OrgThreadGroupFolds.Kept {
        let d = UserDefaults.standard
        var opened = Set(d.stringArray(forKey: key) ?? [])
        // The finished kind's Done was kept page-wide under the web's `threads.showDone` key before.
        if key.hasPrefix("org.threads.folds."), d.stringArray(forKey: key) == nil,
           d.stringArray(forKey: OrgThreadDoneKind.foldKey)?.contains(Fold.finished.rawValue) == true {
            opened.insert(Fold.finished.rawValue)
        }
        return OrgThreadGroupFolds.Kept(opened: opened, closed: Set(d.stringArray(forKey: key + ".closed") ?? []))
    }
    /// When a merged record leaves Pending triage, the page draws again (`OrgThreadTriage.nextEnd`).
    @State private var triageNow: Date?
    /// The list's clock: it moves a minute at a time (`body`).
    @State private var minuteClock = Date()
    /// The approvals ("<node>/<approval id>") whose thread's fold was opened for them already: a
    /// fold he closes again stays closed until another approval comes (`approvalFolds`).
    @State private var approvalsShown: Set<String> = []
    @Environment(TasksStore.self) var tasks
    /// The card just revealed, marked until a moment after (`highlightSeconds`).
    @State private var highlight: OrgThreadFocus?
    /// DEBUG: the card the UI tests read as just revealed (`testMarkSeconds`).
    @State private var testMark: OrgThreadFocus?
    /// The thread asked for is not on the page any more.
    @State private var missingShown = false
    /// The thread asked for is not on the list, and its read by id failed.
    @State private var uncheckedShown = false
    /// Cards have been in sight on this view, so a later reveal scrolls in view instead of hiding them.
    @State private var cardsShown = false
    /// The jump to the thread of a view that has not shown its cards yet is under way.
    @State private var scrolling = false
    /// The hold for a reveal ran its limit (`holdSeconds`); the cards show whatever the read does.
    @State private var holdExpired = false
    /// Where the requested thread's card sits in the list's viewport, and that viewport's height:
    /// a reveal checks the jump landed (`land`). The card's place is kept in a plain object: it
    /// changes on every frame he scrolls, and a state of this view written that often marked the
    /// whole list for update on each frame (2026-12-09, measured in a time profile of a heavy page).
    @State private var focusTop = OrgThreadFocusTop()
    /// What `content(now:proxy:)` works out once for all the cards it draws (`OrgThreadsDrawn`).
    @State var drawn = OrgThreadsDrawn()
    @State private var listHeight: CGFloat = 0
    /// Where the open conversations end, and the hold that keeps one just opened at its newest.
    @State private var ends = OrgThreadConversationEnds()
    /// What a card's opened Conversation calls (`OrgThreadConversationOpener`).
    @State private var conversationOpener = OrgThreadConversationOpener()
    @State private var keepingEnd: Task<Void, Never>?
    /// What he took back on this page, by thread: said on its card until the page is opened anew.
    @State private var changesUndone: [String: OrgThread.Undoable] = [:]
    /// Threads with parents (experiment threads_layers): a branch's card names its parent in one line.
    private var layersOn: Bool { ServerClientSettings.shared.isOn(OrgThreadLayers.experimentID) }
    private var layersAutoOn: Bool { ServerClientSettings.shared.isOn(OrgThreadLayers.autoExperimentID) }
    /// The finished kind's switches (threads_close_settled, threads_done_group): its own folded Done, Done reading "Needs you".
    var doneKinds: OrgThreadDoneKind.Switches { OrgThreadDoneKind.Switches(ServerClientSettings.shared.isOn) }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// A card he acknowledges stays greyed in place until the list's one timer runs out (`OrgAckStay`).
    private var ackStaysOn: Bool { lightOn || OrgAckStay.inForce(ServerClientSettings.shared.isOn) }
    /// The lighter page (`OrgLight`), where it is in force.
    @State var lightPage = OrgLightPage()
    /// Its visits after the first: he came back to the app.
    @State var lightVisit = 0
    var lightPageOn: Bool { OrgLight.inForce(ServerClientSettings.shared.isOn) }
    /// Its rules hold on that page, and in the Card view (`OrgCardFlow`) whatever the page's switch says.
    var lightOn: Bool { lightPageOn || cardOn }
    /// The way he looks at them, kept for every node (`ViewMemory`), and where he is in the Card view (`OrgCardFlow`).
    @State var look = ViewMemory.read("org", "threads.look", initial: OrgThreadsLook.list)
    var cardPage: OrgCardPage { .of(store.taskId) }
    /// This page showed the Card view already.
    @State var cardOpened = false
    /// The list's greyed cards and the presses that set its timer.
    @State var ackStays = OrgAckStay.Stays()
    /// The timer ran out: these greyed cards, and boxes (`"<thread id>\n<ack id>"`), fade together before they go.
    @State private var ackFading: Set<String> = []
    @State private var ackFadingBoxes: Set<String> = []
    /// What this page drew whole stays so (threads_keys_below).
    @State var drawnOpen = OrgDrawnOpen()
    /// Where the reader's focus goes after a press greys a card whole (`orgAckFocusCard`).
    @State private var ackFocusCard: String?
    @State var ackFocusCount = 0
    /// Where the reader's focus goes after his Undo put a box back live: `"<thread id>\n<ack id>#<n>"`.
    @State var ackRestoreFocus: String?
    @Environment(\.scenePhase) private var scenePhase
    /// A list that never jumps (threads_feed_stable): each group newest first, kept
    /// as drawn for the visit, a new card waiting behind a dot where it would push what he sees, and
    /// the screen held still (`OrgThreadFeed`, `OrgThreadFeedHold`).
    var feedOn: Bool { lightOn || ServerClientSettings.shared.isOn(OrgThreadFeed.flagID) }
    @State var feed = OrgThreadFeedHold()
    @Environment(\.barGround) private var barGround
    /// The cards built now: those near his screen (`OrgCardWindow`).
    @State var cardWindow = OrgCardWindow()
    /// Bumped when the cards waiting or the top dot change: the list draws again.
    @State private var feedTick = 0
    /// The list as last worked out while he scrolls it; the tick asks for it anew once it stands still.
    @State private var rest = OrgListRest()
    @State private var restTick = 0
    /// The list's first draw, a few cards a frame until it is whole (`OrgThreadsFirstDraw`).
    @State private var firstDraw = OrgThreadsFirstDraw()
    /// The list went back to where he left it (`OrgListVisit`; a page opened anew, to the card
    /// `OrgThreadsStore.leftAt`), once per list made.
    @State var cameBack = false
    /// Which places the list shows (`OrgThreadPlaces`), kept per node; nil until he chose on this page.
    @State private var placesChoice: OrgThreadPlaces.Choice?
    @State private var placesMemory = OrgThreadPlaces.Memory()

    typealias Fold = OrgThreadRevealModel.Fold

    /// Each waiting approval whose thread a fold hides, to that fold: the fold opens once for it, so
    /// the approval on the card is in sight (the web's useRevealApprovalThreads).
    private func approvalFolds(_ sections: OrgThreadModel.Sections, all: [OrgThread]) -> [String: Fold] {
        OrgThreadApprovalsModel.folds(sections, all: all, approvals: ApprovalCenter.shared.pending) { id in
            tasks.taskRows.row(id)?.parentTaskId
        }
    }

    /// A group (its id: a `Fold`'s, or one of `OrgThreadGroupFolds`') as his tap opens and folds it, kept (`keptKey`).
    func foldBinding(_ id: String) -> Binding<Bool> {
        let visit = "\(store.taskId)/\(id)"
        return Binding(
            get: { (lightOn && id == Fold.waiting.rawValue && !kept.closed.contains(id)) || OrgThreadGroupFolds.isOpen(id, kept: kept, visit: openFolds.contains(visit) ? [id] : [], on: foldsOn, oneForHim: doneKinds.groupShown) },
            set: { on in
                OrgHisScroll.pressed()
                if on { openFolds.insert(visit) } else { openFolds.remove(visit) }
                guard keeps(id) else { return }
                if !keptLoaded { keptFolds = kept; keptLoaded = true }
                keptFolds = OrgThreadGroupFolds.set(id, open: on, kept: keptFolds, oneForHim: doneKinds.groupShown)
                UserDefaults.standard.set(keptFolds.opened.sorted(), forKey: keptKey)
                UserDefaults.standard.set(keptFolds.closed.sorted(), forKey: keptKey + ".closed")
            }
        )
    }
    private func foldBinding(_ fold: Fold) -> Binding<Bool> { foldBinding(fold.rawValue) }

    /// The list's clock is behind `threads` at `at`: one of them changed a minute or more after it
    /// (its times would read "in 1 min"; under a minute they read "now", `RelativeTime.short`), or a
    /// snooze ran out between the clock and `at`. Pure.
    static func clockBehind(_ threads: [OrgThread], clock: Date, at: Date) -> Bool {
        threads.contains { t in
            if let changed = WalnutTask.parseISO(t.updatedAt), changed.timeIntervalSince(clock) >= 60 { return true }
            if let until = t.snoozed.flatMap({ WalnutTask.parseISO($0.until) }), until > clock, until <= at { return true }
            return false
        }
    }

    /// The list's clock to this moment, when it is older than `seconds`.
    private func moveClock(ifOlderThan seconds: TimeInterval) {
        if Date().timeIntervalSince(minuteClock) > seconds { minuteClock = Date() }
    }

    /// A group a card brought into view opens for this visit only, never in his kept choice.
    private func revealFold(_ id: String) {
        // The jump to the card waits for this group to be drawn, never for the list to stand still.
        OrgHisScroll.pressed()
        openFolds.insert("\(store.taskId)/\(id)")
    }
    private func revealFold(_ fold: Fold) { revealFold(fold.rawValue) }

    var body: some View {
        // A minute's tick in this view's state, never a TimelineView around the list (2026-12-09,
        // measured on a heavy page): a TimelineView from `.now` gave each redraw a new date, so every
        // card drew again on every redraw, and any TimelineView ties what it holds to the frame
        // clock, so the whole list was marked for update on every frame he scrolled.
        let now = max(minuteClock, triageNow ?? .distantPast).addingTimeInterval(AppClock.demoOffset)
        Group {
            if cardOn { cardScreen(now: now) } else {
                // All the list reads is read inside this one closure, so nothing it reads can go round `rest`.
                ScrollViewReader { proxy in
                    let _ = restTick
                    rest.list(keeps: !owesFocus, again: { restTick += 1 }) { content(now: now, proxy: proxy) }
                }
                .onAppear { rest.shown(true) }
                .onDisappear { rest.shown(false) }
            }
        }
        .modifier(OrgThreadArtifacts(store: store, tags: !cardOn && (lightPageOn || OrgThreadDescriptionRow.inForce(ServerClientSettings.shared.isOn)), cover: cover))
        .onChange(beside: { CardWords(list: !cardOn && store.threads != nil, back: cardPage.flow.why) }, initial: true) { _, now in if now.list { cardGivesToList() } }
        .task {
            // Back on screen after a while: the times move on at once (a fresh one draws nothing again).
            moveClock(ifOlderThan: 5)
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                if !Task.isCancelled { minuteClock = Date() }
            }
        }
        // A read that answered moves the times on when the clock is behind it: what it brought would
        // read "in 1 min", or a snooze ran out since the clock moved. Only then: moving it draws
        // every card again (each card's times), and most reads (his own Acknowledge's) need none.
        .onChange(of: store.lastRead) { _, read in
            if read?.failed == false, Self.clockBehind(store.threads ?? [], clock: minuteClock.addingTimeInterval(AppClock.demoOffset),
                                                                at: Date().addingTimeInterval(AppClock.demoOffset)) { minuteClock = Date() }
        }
        .task(id: keptKey) {
            keptLoaded = false
            keptFolds = Self.readKept(keptKey); keptLoaded = true
        }
    }

    // MARK: - Chosen by place (`OrgThreadPlaces`)

    /// The lighter page has a bar of its own and no key for this; the Card view goes through what the list it was opened from shows.
    private var placesOn: Bool { !lightPageOn && ServerClientSettings.shared.isOn(OrgThreadPlaces.experimentID) }

    /// nil: off, nothing read yet, or the phone does not know yet what the node is (its levels go by that).
    func placesNow(_ all: [OrgThread], sections: OrgThreadModel.Sections) -> OrgThreadPlaces.Now? {
        guard placesOn, store.threads != nil, let node = tasks.taskRows.row(store.taskId) else { return nil }
        let now = OrgThreadPlaces.now(
            all, sections: sections, viewer: OrgThreadPlaces.viewer(orgRole: node.orgRole), name: name, choice: placesChoice ?? placesMemory.kept(store.taskId),
            asked: owesFocus ? focusThreadId : nil, his: lit, greyed: ackStaysOn ? ackStays.greyedIDs : [], memory: placesMemory)
        if now.widened { Task { @MainActor in keepPlaces(now.choice) } }
        return now
    }

    private func keepPlaces(_ c: OrgThreadPlaces.Choice) {
        guard placesChoice != c else { return }
        placesChoice = c
        OrgThreadPlaces.keep(c, store.taskId)
    }

    /// His choice: the cards it brings are drawn at once (none waits behind a dot), and the list stands at its start. `proxy` nil: in
    /// the Card view.
    func choosePlaces(_ c: OrgThreadPlaces.Choice, from now: OrgThreadPlaces.Now, proxy: ScrollViewProxy?) {
        OrgHisScroll.pressed()
        endLanding()
        keepingEnd?.cancel(); keepingEnd = nil
        landFeed(now.brings(c))
        keepPlaces(c)
        if let proxy { feed.pageScrolls(); proxy.scrollTo(Self.topAnchor, anchor: .top) }
    }

    /// The list's keys on one row: what it shows at the left, the other way to look at it at the right. The lighter page has its own bar.
    @ViewBuilder
    private func topKeys(_ places: OrgThreadPlaces.Now?, proxy: ScrollViewProxy) -> some View {
        let card = store.threads?.isEmpty == false ? toCard : nil
        if !lightOn, card != nil || places?.offered == true {
            HStack(spacing: 8) {
                if let places, places.offered { OrgThreadPlacesKey(places: places) { choosePlaces($0, from: places, proxy: proxy) } }
                Spacer(minLength: 0)
                if let card { OrgCardViewKey(action: card).fixedSize() }
            }
        }
    }

    @ViewBuilder
    private func placesNote(_ note: OrgThreadPlaces.Now.Note?, from places: OrgThreadPlaces.Now?, proxy: ScrollViewProxy) -> some View {
        if let note, let places {
            HStack(spacing: 8) {
                Text(note.words).font(.footnote).foregroundStyle(.secondary)
                Button(note.key) { choosePlaces(note.choice, from: places, proxy: proxy) }.buttonStyle(.walnut(.tool)).accessibilityIdentifier(note.id)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// The threads this page is about, in both of its looks (`content`, `cardScreen`), before his choice of places (`placesNow`). Each
    /// greyed card as it stood at his press, in its group and place (`OrgAckStay`).
    var listed: [OrgThread] { ackStaysOn || cardOn ? ackStays.drawn(store.threads ?? []) : store.threads ?? [] }

    @ViewBuilder
    private func content(now: Date, proxy: ScrollViewProxy) -> some View {
        let _ = OrgThreadsPerf.count(.list)
        let _ = { OrgHisScroll.draws += 1 }()
        let _ = OrgHisScroll.isOn ? OrgThreadsPerf.count(.listInScroll) : ()
        // The rules read threads_holding_ack's moment (`OrgHoldingAck`); read here so a new one redraws.
        let _ = ServerClientSettings.shared.holdingAckSince
        let _ = ServerClientSettings.shared.heldReadFrom
        let all = listed
        let shared = OrgThreadModel.sharedAnswers(all)
        let everything = OrgThreadModel.sections(all, now: now, doneKinds: doneKinds, shared: shared)
        // What his choice of places leaves of them (`OrgThreadPlaces`): the lists draw only that.
        let places = placesNow(all, sections: everything)
        let grouped = places?.sections ?? everything
        // The card he writes in stays where it stands, whatever its thread became meanwhile.
        let byServer = feedOn ? feed.keep(grouped, now: now) : grouped
        // What the read brought, waiting cards included (threads_feed_stable holds some back from the draw).
        let broughtNone = OrgThreadRevealModel.broughtNone(
            threads: store.threads, sections: everything, serverCount: store.shownCount, nodeCount: nodeShown)
        let key = revealKey(byServer, broughtNone: broughtNone)
        let forHimNone = grouped.open.isEmpty && byServer.open.isEmpty && byServer.triage.isEmpty && pending.isEmpty
        let parents = layersOn ? OrgThreadLayers.parentLines(all, walnutOn: layersAutoOn) : [:]
        // A view opened for a thread keeps its cards out of sight until it can show that thread,
        // so it does not show other cards first and then jump (2026-11-06 gate). A read that
        // brought none of his threads shows its retry at once, as a failed one shows its error.
        let hides = OrgThreadRevealModel.hidesCards(
            owes: owesFocus, outcome: key.outcome,
            lastReadFailed: (store.lastRead?.failed ?? false) || broughtNone, scrolling: scrolling, cardsShown: cardsShown,
            waitedTooLong: holdExpired)
        // Nothing waits on a draw he does not see (the cards hidden, the phone's copy before a read).
        let sections = feedOn && !lightOn ? arrangeFeed(byServer, now: now, live: !hides && store.lastRead != nil) : byServer
        // Worked out once for every card of this draw: each card's own approvals (a card compares
        // only its own, never the whole list) and where the node's chat runs.
        let _ = drawn.set(
            all: store.threads ?? [],
            approvals: OrgThreadApprovalsModel.byThread(store.threads ?? [], approvals: ApprovalCenter.shared.pending) { id in
                tasks.taskRows.row(id)?.parentTaskId
            },
            place: nodeSessionPlace)
        let light = lightOn ? lightCards(sections, shared: shared, now: now) : LightCards()
        let folded = approvalFolds(sections, all: all)
        // Made again while he looked at the chat: seen once it stands where he left it.
        let opensAt = lightOn && !cameBack && !owesFocus ? lightPage.opening(store.lightLeft) : nil
        let backTo = feedOn && !lightOn && !cameBack && !owesFocus ? stay.place(store.taskId) : nil
        let comesBack = store.threads != nil && (backTo ?? opensAt?.place)?.rows.isEmpty == false
        // The lighter page works out what it shows as he scrolls; a list still being laid out goes on with it.
        let _ = { rest.stands = !lightOn && store.threads != nil && firstDraw.whole && !hides && !comesBack }()
        let approvalGroups = OrgThreadApprovalsModel.groups(sections, all: all, approvals: ApprovalCenter.shared.pending, now: now) { id in
            tasks.taskRows.row(id)?.parentTaskId
        }
        // The first draw lays out a few cards a frame (`OrgThreadsFirstDraw`); drawn whole, every card.
        let _ = {
            guard feedOn else { return }
            if !firstDraw.whole { cardWindow.opens = true }
            cardWindow.isPaging = { [weak feed] in feed?.isPaging == true }
            cardWindow.leaves = { [weak cardWindow, stay, node = store.taskId, store, page = lightOn ? lightPage : nil] in
                if let page { store.lightLeft = page.left }
                if let cardWindow { stay.leaves(node, cardWindow) }
            }
            feed.shifted = { [weak cardWindow, page = lightPage] in cardWindow?.shifted(by: $0); page.shifted(by: $0) }
            cardWindow.grewAbove = { [weak feed] in feed?.grewAbove(in: $0, by: $1) }
        }()
        let first = firstDraw.draw(firstDraw.whole ? [] : lightOn ? light.lead.map(\.thread.id) : firstDrawOrder(sections, now: now), focus: cameBack || owesFocus ? focusThreadId : (backTo ?? opensAt?.place).map { $0.rows.first?.thread } ?? store.leftAt ?? focusThreadId)
        let fillKey = store.threads != nil && first.fills ? first : nil
        let _ = conversationOpener.use { id in keepAtNewest(id, proxy: proxy) }
        // In three parts: as one expression it is more than Xcode 26 can type-check.
        let list = ScrollView {
            // A plain stack: only the open cards render (the rest sit behind folds), and a
            // lazy stack re-measuring folded Markdown as cards came into view never settled.
            VStack(alignment: .leading, spacing: Self.cardSpacing) {
                topKeys(places, proxy: proxy)
                if missingShown {
                    revealNotice(OrgThreadRevealModel.missingText, detail: OrgThreadRevealModel.missingDetail,
                                 symbol: "tray", id: "org.threads.missing") { missingShown = false }
                }
                if uncheckedShown {
                    revealNotice(OrgThreadRevealModel.uncheckedText, detail: nil,
                                 symbol: "wifi.exclamationmark", id: "org.threads.unchecked") { uncheckedShown = false }
                }
                if let error = store.error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(Theme.needsText)
                        .accessibilityIdentifier("org.threads.error")
                }
                // Nothing read and no copy on the phone (offline on a first visit): the thread
                // the notification named, in its own words.
                if store.threads == nil, store.error != nil, let focus = activeFocus,
                   let preview = OrgNodeLink.shared.preview(focus.threadId) {
                    pushPreview(title: preview.title, ask: preview.ask)
                }
                if store.threads == nil {
                    if store.error == nil {
                        ProgressView("Loading threads…")
                            .frame(maxWidth: .infinity)
                            .padding(.top, 40)
                    }
                } else if forHimNone, let expected = OrgThreadModel.unreadCount(serverCount: store.shownCount, nodeCount: nodeShown, read: (grouped.part ? everything : byServer).open.count) {
                    unreadable(expected)
                } else if forHimNone, let places, grouped.part {
                    placesNote(places.emptyNote(waiting: folded.count), from: places, proxy: proxy)
                } else if forHimNone {
                    emptyText(sections, waiting: folded.count)
                }
                // The groups in the page's one order (`OrgThreadGroupFolds.drawOrder`). The switch on:
                // Needs you (and Done) open at first, each under its head with its count, as the
                // web draws them; Watching, its own category (2026-11-23); the folds, each folded to
                // its name and count until he taps its head; Pending triage last, folded at first
                // (since 2026-12-06). Off: Pending triage first, Watching, Needs you (and Done)
                // always open, then the folds.
                if lightOn {
                    lightList(light, sections: sections, shared: shared, now: now, proxy: proxy, parents: parents, first: first)
                } else {
                    ForEach(OrgThreadGroupFolds.drawOrder(on: foldsOn), id: \.self) { key in
                        if key == OrgThreadGroupFolds.triage {
                            triageGroup(sections, shared: shared, now: now, proxy: proxy, parents: parents, first: first)
                        } else if key == OrgThreadGroupFolds.watching {
                            watchingGroup(sections, shared: shared, now: now, proxy: proxy, first: first)
                        } else if let g = OrgThreadModel.Group(rawValue: key), OrgThreadModel.openGroups.contains(g) {
                            openGroup(g, sections: sections, shared: shared, now: now, proxy: proxy, parents: parents, first: first)
                        } else if let f = Fold(rawValue: key) {
                            foldGroup(f, sections: sections, shared: shared, now: now, proxy: proxy, parents: parents, first: first)
                        }
                    }
                }
                placesNote(places?.hiddenNote, from: places, proxy: proxy)
            }
            .padding(.horizontal, lightOn ? 10 : 16)
            .padding(.vertical, 12)
            // The content's own space (its frames move with the layout, never his scroll), and
            // the scroll view the keeper moves (threads_feed_stable).
            .coordinateSpace(.named(OrgThreadFeedHold.space))
            .background { if feedOn { OrgThreadFeedScrollProbe(hold: feed).frame(width: 0, height: 0) } }
            .background { OrgCardWindowProbe(window: cardWindow).frame(width: 0, height: 0) }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if feedOn { feed.laidOut(contentEnd: $0 - 12) }; readingCard?.at(feed.cardPastItsTitle) }
            .overlay(alignment: .top) {
                // A section none of whose rows is drawn yet: its dot where it will start.
                if feedOn, feedTick >= 0 {
                    ForEach(feed.layerDots, id: \.dot.place) { d in
                        OrgThreadFeedDot(dot: d.dot) { landFeed(d.dot.ids) }.offset(y: d.y - 22)
                    }
                }
            }
            .id(Self.topAnchor)
            // Room under the last section, so a fold opened or a thread revealed near the end
            // can come to the top, and nothing ends under the floating tab bar.
            .padding(.bottom, lightOn ? 0 : 240)
            .opacity(hides || comesBack ? 0 : 1)
        }
        // Pulled down with the list, as in the letters; a scroll above it leaves it up while he types.
        .scrollDismissesKeyboard(.interactively)
        .environment(\.orgThreadConversationEnds, ends)
        .environment(\.orgThreadConversationOpened, conversationOpener)
        .coordinateSpace(.named(Self.scrollSpace))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 }
        .onScrollGeometryChange(for: OrgThreadFeedView.self) { g in
            OrgThreadFeedView(offset: g.contentOffset.y, top: g.contentOffset.y + g.contentInsets.top,
                              bottom: g.contentOffset.y + g.containerSize.height - g.contentInsets.bottom)
        } action: { _, v in
            cardWindow.scrolled()
            if OrgPins.on { feed.pins.read(feed.scroll) }
            // Kept also before the switch is read: the first draw with it on knows where he is.
            // Drawn again after this layout pass, never inside it (ScrollBottomTracking.swift).
            if feed.scrolled(offset: v.offset, view: v.top...max(v.top, v.bottom)), feedOn { Task { @MainActor in feedTick += 1 } }
            if lightOn { lightPage.scrolled(v.top...max(v.top, v.bottom)) }
            readingCard?.at(feed.cardPastItsTitle)
        }
        .overlay(alignment: .top) {
            // Something for him landed above the view, not seen since: said at the bar's lower edge, on the
            // bar's own ground, as if the bar were a row taller. Never an inset: that pushed the field he
            // was typing in down by the row's height (2026-12-26).
            if feedOn, !lightOn, let id = (feedTick >= 0 ? feed.topDot : nil) {
                OrgThreadFeedDot(label: feed.topDotLabel, identifier: "org.threads.feedTopDot", above: feed.topDotWord) { goToTopDot(id, proxy: proxy) }
                    // Its touch reaches past the row, which is no taller than it has to be.
                    .padding(.vertical, -4)
                    .padding(.trailing, 16)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .background(barGround)
            }
        }
        .overlay(alignment: .top) {
            if hides {
                ProgressView()
                    .padding(.top, 40)
                    .accessibilityIdentifier("org.threads.opening")
            }
        }
        // The store's refresh reads what its cards show from the sheet's center too, both
        // out of the pull's task, so the pull ending cancels neither (OrgThreadsStore.refresh).
        .refreshable { await store.refresh() }
        // The approvals its cards show (OrgThreadApprovals) as the server has them now.
        .task { await ApprovalCenter.shared.refresh() }
        .onScrollPhaseChange { _, phase in
            if phase == .idle, feedOn, cameBack { store.leftAt = feed.topCard }
            guard phase == .interacting else { return }
            cameBack = true
            lightPage.touched()
            // He scrolls: a reveal still checking its jump stops putting the thread back, and a
            // conversation just opened stops keeping its newest in view.
            // Each cleared only when set: every scroll starts here, and the mark is drawn.
            endLanding()
            if let k = keepingEnd { k.cancel(); keepingEnd = nil }
            #if DEBUG
            if testMark != nil { testMark = nil }
            #endif
        }
        // Made again (he looked at Tasks or the chat): back where he left it. On a page opened anew, the
        // card he left it at comes to the top. A thread asked for since wins; one shown before is where he
        // left it (`reveal`).
        // The lighter page opens once more when the first read takes the place of the phone's own copy, and when he is
        // back in the app.
        .task(id: store.threads == nil ? 0 : lightOn && !store.fromCache ? 2 + lightVisit : 1) {
            if lightOn { if store.threads != nil { lightOpen() }; return }
            guard store.threads != nil, !cameBack else { return }
            if let backTo {
                stay.ride.start { await stay.comeBack(to: backTo, cardWindow, feed) { if !cameBack { cameBack = true } } }
                return
            }
            defer { cameBack = true }
            guard feedOn, !owesFocus, let id = store.leftAt else { return }
            // The group a push opened for its card is folded again on a list made anew.
            if id == focusThreadId {
                if let fold = Fold.allCases.first(where: { $0.threads(in: sections).contains { $0.id == id } }) { revealFold(fold) }
                else if let group = OrgThreadGroupFolds.openGroupOf(id, sections: sections, now: now) { revealFold(group) }
            }
            try? await Task.sleep(for: OrgThreadsFirstDraw.frameGap)
            guard !Task.isCancelled, !cameBack else { return }
            feed.pageScrolls(); proxy.scrollTo(id, anchor: .top)
        }
        let page = lightFrame(list, shown: !(hides || comesBack), all: all, now: now)
        let brought = followsReveals(page, key: key, hides: hides, sections: sections, all: all, now: now, proxy: proxy)
        followsPresses(brought, folded: folded, approvalGroups: approvalGroups, fillKey: fillKey)
        #if DEBUG
        // The last reveal, kept until the next one (`DebugRevealRecord`).
        .overlay(alignment: .topLeading) { DebugRevealRecord.Marker() }
        .background(alignment: .topLeading) { if OrgThreadsPerf.on { OrgThreadsPerf.Probe().frame(width: 1, height: 1) } }
        #endif
        // A container, so the list's identifier does not replace those inside it (the cards' and folds').
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.threads")
    }

    /// The list with what brings a card into view, and what its groups gave up.
    private func followsReveals(_ list: some View, key: RevealKey, hides: Bool, sections: OrgThreadModel.Sections, all: [OrgThread],
                                now: Date, proxy: ScrollViewProxy) -> some View {
        list
        // Each request once: when it comes, and again as reads land until one has it.
        .onChange(of: key, initial: true) { _, key in
            reveal(key, sections: sections, now: now, proxy: proxy)
        }
        .onChange(of: topAt) { _, at in
            guard at != nil else { return }
            endLanding()
            guard foldsOn else {
                feed.pageScrolls(); withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(Self.topAnchor, anchor: .top) }
                return
            }
            // His send shows at once: its card is in Pending triage, opened for this visit and
            // brought into view.
            revealFold(OrgThreadGroupFolds.triage)
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(150))
                feed.pageScrolls(); withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo("fold.\(OrgThreadGroupFolds.triage)", anchor: .top) }
            }
        }
        // What it drew in Pending triage: a merged record keeps that place only for one that was there.
        .onChange(of: sections.triage.filter { $0.closed == nil }.map(\.id), initial: true) { _, ids in
            OrgThreadTriage.seen.note(ids)
        }
        .task(id: OrgThreadTriage.nextEnd(all, now: now)) {
            guard let end = OrgThreadTriage.nextEnd(all, now: now) else { return }
            try? await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow) + 0.05))
            if !Task.isCancelled { triageNow = Date() }
        }
        .onChange(of: hides, initial: true) { _, hidden in
            if !hidden { cardsShown = true }
            if hidden { ackStays.clear(); drawnOpen.startOver(); stay.startOver(store.taskId); changesUndone = [:]; ackFading = []; ackFadingBoxes = [] }
        }
    }

    /// The list with what follows his presses, his coming and going, and the approvals waiting on its cards.
    func followsPresses(_ list: some View, folded: [String: Fold], approvalGroups: [String: String], fillKey: OrgThreadsFirstDraw.Draw?) -> some View {
        list
        .environment(\.orgAckFocusCard, ackFocusCard)
        .environment(\.orgAckRestoreFocus, ackRestoreFocus)
        .environment(\.orgFeedHold, feedOn ? feed : nil)
        .environment(\.orgDrawnOpen, drawnOpen)
        .environment(\.orgListVisit, stay)
        .environment(\.orgCardWindow, cardWindow)
        .environment(\.orgLightPage, lightOn ? lightPage : nil)
        .environment(\.orgPinBand, feedOn && OrgPins.on ? feed.pins : nil)
        // His presses meet the list's reads: a press it shows greys its card; news on a greyed card
        // draws it as the list holds it (`OrgAckStay.Stays.settle`).
        .onChange(of: ackStaysOn ? store.threads ?? [] : []) { _, threads in
            guard !ackStays.isEmpty else { return }
            // Listed for him as the list reads it (inView), not only the server's own word.
            let shared = OrgThreadModel.sharedAnswers(threads)
            let kinds = doneKinds
            ackStays.settle(threads, place: placeOf(threads, shared: shared)) { OrgThreadModel.inView($0, shared: shared, now: Date(), doneKinds: kinds) }
        }
        // The list's one timer (`ackEnd`): when it runs out every greyed card leaves together, in one motion.
        // A press while they fade restarts it (this task is cancelled) and they stay.
        .task(id: ackEnd) {
            guard let end = ackEnd else { return }
            try? await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            // Seen late (back from the background or a sleep): simply gone, never a motion half run.
            let late = Date().timeIntervalSince(end) > 1
            // Their motion is seen once he stops scrolling.
            await OrgListRest.stillness()
            // Something greyed meanwhile has its own minute: the list, drawn again, starts that timer.
            guard !Task.isCancelled, ackEnd == end else { return }
            await releaseAckStays(animated: !late && !reduceMotion, end: end)
        }
        // The phone's last copy may show as unread what he read elsewhere: the first read says what is.
        .onChange(of: store.fromCache) { was, now in if was, !now { drawnOpen.startOver(keeping: Set(ackStays.stays.keys)) } }
        // R5: back in the app, the list is in its true order again (he was away).
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { feed.left() }
            guard feedOn, phase == .active else { return }
            let away = feed.away, moved = feed.returned()
            if lightOn { if away { lightReturned() } } else if moved { feedTick += 1 }
        }
        // Done typing or speaking at the list's very top: what waited shows.
        .onReceive(feed.freed) { _ in
            Task { @MainActor in if feedOn, feed.isDue { feedTick += 1 } }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, ackFading.isEmpty, ackFadingBoxes.isEmpty, let end = ackEnd, Date() >= end else { return }
            Task { await releaseAckStays(animated: false) }
        }
        // A thread whose work waits on his approval: its fold opens, once per approval.
        .onChange(of: folded, initial: true) { _, folded in
            // On the lighter page that card stands open by itself.
            for (id, f) in folded where !lightOn && !approvalsShown.contains("\(store.taskId)/\(id)") {
                approvalsShown.insert("\(store.taskId)/\(id)")
                revealFold(f)
            }
        }
        // The same for a card in a group he folded (Needs you (and Done), Pending triage).
        .onChange(of: approvalGroups, initial: true) { _, groups in
            for (id, g) in groups where !approvalsShown.contains("\(store.taskId)/\(id)") {
                approvalsShown.insert("\(store.taskId)/\(id)")
                revealFold(g)
            }
        }
        .task {
            try? await Task.sleep(for: .seconds(OrgThreadRevealModel.holdSeconds))
            holdExpired = true
        }
        // Each frame of the first draw adds the next few cards, until the list is whole.
        .task(id: fillKey) { if let fillKey { await fillFirstDraw(fillKey) } }
    }

    func card(_ t: OrgThread, shared: Set<String>, now: Date, snoozed: Bool, compact: Bool = false,
              parent: OrgThreadLayers.Parent? = nil, feedKey: String? = nil, light: OrgLightCard? = nil) -> some View {
        let focused = t.id == focusThreadId
        let stayed = ackStaysOn && ackStays.greyed(t.id)
        // Its boxes greyed after his Acknowledge of each alone, and those fading.
        let boxIDs = { (keys: Set<String>) in Set(keys.compactMap { k -> String? in
            let p = k.split(separator: "\n", maxSplits: 1).map(String.init)
            return p.count == 2 && p[0] == t.id ? p[1] : nil
        }) }
        let sent = OrgKeysBelow.inForce(ServerClientSettings.shared.isOn) ? store.sent(on: t) : []
        // The card asks one question: with its own put aside, the one that waits beside it. The lighter page draws each by itself.
        let (asks, asked) = light == nil ? OrgThreadItems.asking(t) : (t, OrgThreadAsked(id: t.askId))
        let ack = light == nil ? decisionAck(t, asked) : nil, acked = ack?.stage != nil
        let drawnCard = OrgThreadCard(
            thread: OrgThreadSent.drawn(asks, sent), all: drawn.all, shared: shared, name: name, now: now, snoozed: snoozed,
            busy: store.busyThreadId == t.id, canFollowUp: sessionId != nil,
            opensAt: t.id == focusThreadId && activeFocus?.at != store.spentFocus ? activeFocus?.at : nil, compact: compact,
            followUpSentAt: sent.contains { $0.filed == nil } ? nil : store.followUpSent(t, drawsHis: OrgThreadBoxes.inForce(ServerClientSettings.shared.isOn)), sent: sent,
            followUpKey: OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id), nodeTaskId: store.taskId, nodeSessionId: sessionId,
            nodeSessionPlace: drawn.place,
            approvals: drawn.approvals[t.id] ?? [],
            highlighted: highlight?.threadId == t.id || lit.contains(t.id),
            highlightFocus: highlight?.threadId == t.id ? highlight : nil,
            testMarked: testMark?.threadId == t.id,
            refused: store.refusedThreadId == t.id,
            refusedWords: store.refusedThreadId == t.id ? store.refusedWhy ?? OrgThreadsStore.refusedWords : OrgThreadsStore.refusedWords,
            keptHere: store.waiting[t.id] != nil || OrgDecisionAcks.shared.waits(on: t),
            parent: parent,
            onOpenParent: parent.flatMap { p in OrgThreadLayers.target(p, click: 0) == nil ? nil : { openParent(t, p) } },
            onUndoChange: { undoChange(t, $0) },
            undoneChange: changesUndone[t.id],
            ackStayed: stayed,
            ackStayedBoxes: (ackStaysOn ? ackStays.greyedBoxes(t.id) : []).union(acked ? [OrgAckStay.decisionBox] : []),
            ackFadingBoxes: ackStaysOn ? boxIDs(ackFadingBoxes) : [],
            ackFollowedBoxes: ackStaysOn && !stayed ? ackStays.followedBoxes(t.id) : [],
            ackChoseWord: ackStaysOn ? ackStays.choseWord(t.id) : nil,
            ackChoseBoxWord: acked ? OrgStatusWords.acknowledged : ackStaysOn ? ackStays.choseWord(t.id, box: true) : nil,
            decisionAck: ack,
            ackSnoozedWord: ackStaysOn ? ackStays.stays[t.id]?.snoozed?.word : nil,
            ackUndoCard: ackStaysOn && stayed && (ackStays.undoOf(t.id) != nil || ackStays.stays[t.id].map { $0.snoozed != nil && !$0.pending } == true),
            ackUndoBoxes: ackStaysOn && !stayed ? ackStays.undoBoxes(t.id) : [],
            onAckUndo: { OrgHisScroll.pressed(); undoPress(t, box: $0) },
            onDescribe: { await store.edit(t.id, .describe($0)) },
            onClearAll: ackStaysOn && stayed && clearsHimself
                ? { Task { await releaseAckStays(animated: !reduceMotion, but: ackStays.unanswered.union(store.writing), clears: true) } } : nil,
            onEdit: { sendEdit(t, $0, card: false, stayed: stayed) },
            onCardAck: { sendEdit(t, $0, card: true, stayed: stayed) },
            onOpenTask: { cover.wrappedValue = .task($0) },
            onFollowUp: { await followUp(t, $0, images: $1, decision: $2, asked: asked, draftKey: $3, stayed: stayed) },
            onBoxFollowUp: { await boxFollowUp(t, $0, draftKey: $1, text: $2, images: $3, stayed: stayed) },
            onPick: { await pick(t, $0, asked: asked, stayed: stayed).went },
            onWhole: { await store.loadWhole(t.id) },
            light: light, lightDoes: light == nil ? .init() : lightActs(t)
        )
        // Its views only while it is near his screen (`OrgCardWindow`).
        let brought = focused || highlight?.threadId == t.id
        return OrgWindowed(window: cardWindow, key: feedKey ?? t.id, thread: t.id, shows: t, held: brought, identifier: "org.thread.\(t.id)") {
            // Drawn again only when what it shows changed (`OrgThreadCardEquality.swift`).
            drawnCard.equatable().environment(\.orgCardID, t.id)
                .environment(\.orgFeedRow, feedKey ?? t.id)
        }
        .onChange(of: brought, initial: true) { _, on in if on { cardWindow.keep(t.id) } }
        // Fading as the timer ends (greyed, its controls take no touch: `OrgAckStayHidden`).
        // A copy in Watching stays there when the timer ends: only its grey goes.
        .opacity(ackFading.contains(t.id) && !compact ? 0 : 1)
        .modifier(ThreadsOnlyPlaceMark(places: flightPlaces, threadId: t.id))
        // Where it was laid out and the dot of new cards waiting beside it. A copy (Watching's) is a
        // row under its own key; a card's grey box is the card's row (a card is never drawn twice).
        .orgThreadFeedMark(feedOn ? feed : nil, id: t.id, key: feedKey, spacing: Self.cardSpacing) { landFeed($0) }
        // The requested card's place in the viewport, for the reveal to check its jump. Measured
        // by a background only the requested card draws: a place in the viewport moves with every
        // frame he scrolls, so no other card watches one (2026-12-09, a time profile of a heavy page).
        .background {
            if focused {
                Color.clear.onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(Self.scrollSpace)).minY } action: { top in
                    focusTop.value = .init(id: t.id, top: top)
                }
            }
        }
    }

    /// Every card the list draws now, in the order it draws them (a group he folded draws none):
    /// what the first draw counts its batches in (`OrgThreadsFirstDraw`).
    private func firstDrawOrder(_ sections: OrgThreadModel.Sections, now: Date) -> [String] {
        return OrgThreadsFirstDraw.order(foldsOn: foldsOn, isOpen: { foldBinding($0).wrappedValue }) { key in
            if key == OrgThreadGroupFolds.watching { return sections.watching.map(\.id) }
            if let f = Fold(rawValue: key) { return f.threads(in: sections).map(\.id) }
            if key == OrgThreadGroupFolds.triage { return sections.triage.map(\.id) }
            return OrgThreadModel.openGroups.first { $0.rawValue == key }.map { OrgThreadModel.openCards($0, in: sections, now: now).map(\.id) } ?? []
        }
    }

    /// One frame of the first draw: draw `d` had its frame, so the next cards come in (the probe
    /// notes the first batch and the whole list).
    private func fillFirstDraw(_ d: OrgThreadsFirstDraw.Draw) async {
        if let step = firstDraw.noteStep(d) { OrgThreadsPerf.step(step) }
        guard d.fills else { return }
        try? await Task.sleep(for: OrgThreadsFirstDraw.frameGap)
        guard !Task.isCancelled else { return }
        firstDraw.grow(after: d)
        // Whole now: the next draw has no fill frame, so the probe notes it here.
        if firstDraw.whole {
            if let step = firstDraw.noteStep(d) { OrgThreadsPerf.step(step) }
            // Every card has its place: one that comes from now on is laid out as it comes.
            Task { try? await Task.sleep(for: .milliseconds(500)); cardWindow.opens = false }
        }
    }

    /// Where the node's chat runs, for the cards' `/` lists (read once a draw: `drawn`).
    var nodeSessionPlace: OrgThreadSessionPlace {
        let session = sessionId.flatMap { id in tasks.sessionRows.row(id) }
        return OrgThreadSessionPlace(cwd: session?.cwd, host: session?.host)
    }

    /// His edit on card `t` (`card`: from the card's own Acknowledge, else a box's, an entry's or a tool's).
    /// `then`: told how it went; false also where the words he read had changed under his press.
    func sendEdit(_ t: OrgThread, _ edit: OrgThreadEdit, card: Bool, stayed: Bool, then: (@MainActor (Bool) -> Void)? = nil) {
        guard !stayed else { return }
        feed.acted(t.id)
        // Reopened, it is his to go on with where he pressed it. The lighter page keeps every card he pressed on in its place.
        if case .reopen = edit { feed.stands(t.id) } else if lightOn { feed.stands(t.id) }
        // It goes where his press sends it; one that greys where it stands goes with its grey.
        let snoozed = snoozeStay(t, edit)
        let sent = if case .snooze = edit { snoozed == nil } else { !ackStaysOn && OrgAckStay.isAcknowledge(edit) }
        if sent { feed.letGo { $0 == t.id } }
        // The server gets it at once; the card greys where it stands when his press takes it from
        // its group, else the boxes it read grey in it (`OrgAckStay`).
        let press = snoozed ?? (ackStaysOn && OrgAckStay.isAcknowledge(edit) ? pressStay(t, edit, card: card) : nil)
        if lightOn, let press, let key = press.key { ackStays.sends(t.id, boxes: press.whole ? [] : press.ids, whole: press.whole, key: key) }
        Task {
            var answer: OrgThreadWriteAnswer?, ok = false
            // An Undo he pressed meanwhile goes now that it can name the press; one of a press that was refused has nothing to undo.
            defer { if let key = press?.key, let undo = ackStays.answered(key), ok { undoPress(t, box: undo.box) } }
            ok = await store.edit(t.id, edit, tells: snoozed == nil) { answer = $0 }
            then?(ok && answer?.skipped.isEmpty != false)
            guard let press, let key = press.key else { return }
            // That very press: refused, its grey goes (the rest stays); taken, the server's
            // word on where the card stands settles whole or boxes.
            if !ok { ackStays.refuse(t.id, boxes: press.whole ? nil : press.ids, press: key); return }
            // Words that changed as he pressed stay his to read: their grey goes.
            if let skipped = answer?.skipped, press.ids.contains(where: skipped.contains) {
                ackStays.refuse(t.id, boxes: press.whole ? nil : skipped, press: key)
                return
            }
            let threads = store.threads ?? []
            ackStays.landed(t.id, press: key, live: threads.first { $0.id == t.id }, place: placeOf(threads)(t.id))
            // The server's record of this very press (the last one, naming exactly what it sent): its Undo.
            if let record = answer.flatMap({ OrgAckStay.filedPress($0.ackUndo, boxes: press.ids) }) {
                ackStays.pressFiled(t.id, record, key: key)
            }
        }
    }

    /// His Undo on card `t` (`box` nil) or on its box `box`: the last filed press that greyed it goes
    /// back to the server (`unack`). The grey stays until it answers; done, the thread is drawn as the
    /// server returned it and that press's grey ends (the card's, then the boxes it named); refused as
    /// too late, the grey stays with no Undo for that press and the card says so.
    func undoPress(_ t: OrgThread, box: String?) {
        if ackStays.undoesLater(t.id, box: box) { return store.undoesLater(t.id, box: box) }
        if box == nil, let s = ackStays.stays[t.id], let snoozed = s.snoozed {
            guard !s.pending, !s.undoing else { return }
            ackStays.beginUndo(t.id)
            // The time it had before may have passed meanwhile: then it is not snoozed at all.
            let was = WalnutTask.parseISO(snoozed.was).map { $0 > Date() } == true ? snoozed.was : ""
            Task {
                let ok = await store.edit(t.id, .snooze(was), tells: false)
                if ok { ackStays.unsnoozed(t.id) } else { ackStays.undoFailed(t.id) }
                cardPage.undone(t.id, box: nil, ok, why: store.refusedWhy)
                ackFocusCount += 1
                if ok { ackFocusCard = "\(t.id)#\(ackFocusCount)" }
                else { AccessibilityNotification.Announcement(store.refusedWhy ?? OrgThreadsStore.refusedWords).post() }
            }
            return
        }
        // One at a time: another waits for the one on its way (`nextUndo`).
        guard let press = ackStays.undoOf(t.id, box: box) else { return cardPage.undone(t.id, box: box, false) }
        guard ackStays.undoes(t.id, .init(press: press, box: box)) else { return }
        Task {
            var next: OrgAckStay.WantsUndo? = .init(press: press, box: box), why: String?
            while let undo = next {
                let outcome = await store.undo(t.id, at: undo.press.at, boxes: undo.press.boxes)
                switch outcome {
                case .done:
                    ackStays.undone(t.id, undo.press)
                    // The reader's focus goes to what is live again: the box's Acknowledge, else the card's head.
                    ackFocusCount += 1
                    if let box = undo.box { ackRestoreFocus = "\(t.id)\n\(box)#\(ackFocusCount)" } else { ackFocusCard = "\(t.id)#\(ackFocusCount)" }
                case .gone: ackStays.pressGone(t.id, undo.press)
                case .failed: ackStays.undoFailed(t.id)
                }
                // Refused: the card's line says why, and a screen reader hears it where the focus is.
                if outcome != .done {
                    why = store.refusedWhy ?? OrgThreadsStore.refusedWords
                    AccessibilityNotification.Announcement(why!).post()
                }
                cardPage.undone(t.id, box: undo.box, outcome == .done, why: store.refusedWhy)
                next = ackStays.nextUndo(t.id)
            }
            // The line stays though a later one went.
            if let why { store.refuses(t.id, why) }
        }
    }

    /// The list's viewport, for the cards' places in it.
    static let scrollSpace = "org.threads.scroll"
    private static let topAnchor = "org.threads.top"
    /// The room between cards (and groups) in the list.
    static let cardSpacing: CGFloat = 12

    /// Each group as this visit drew it, the cards that would push what he sees taken out to wait
    /// behind a dot (threads_feed_stable, `OrgThreadFeedHold.arrange`). Read in the body: the
    /// list as the last layout placed it is where a new card would land.
    private func arrangeFeed(_ s: OrgThreadModel.Sections, now: Date, live: Bool) -> OrgThreadModel.Sections {
        _ = feedTick
        let lists: [(key: String, cards: [OrgThread])] = [
            (OrgThreadModel.Group.needs.rawValue, OrgThreadModel.openCards(.needs, in: s, now: now)),
            (OrgThreadModel.Group.read.rawValue, OrgThreadModel.openCards(.read, in: s, now: now)),
        ] + Fold.allCases.map { ($0.rawValue, $0.threads(in: s)) }
        let open = Set(lists.map(\.key).filter { foldBinding($0).wrappedValue })
        let kinds = doneKinds
        // Every head in the order the list draws them (Watching and Pending triage hold no feed section).
        let order = OrgThreadGroupFolds.drawOrder(on: foldsOn)
        let out = feed.arrange(lists, open: open, live: live, focus: activeFocus?.threadId, order: order) {
            OrgThreadModel.serverShows($0, doneKinds: kinds)
        }
        var r = s
        r.open = (out[OrgThreadModel.Group.needs.rawValue] ?? []) + (out[OrgThreadModel.Group.read.rawValue] ?? [])
        r.working = out[Fold.working.rawValue] ?? []
        r.waitingFold = out[Fold.waiting.rawValue] ?? []
        r.known = out[Fold.known.rawValue] ?? []
        r.finished = out[Fold.finished.rawValue] ?? []
        r.closed = out[Fold.closed.rawValue] ?? []
        r.archived = out[Fold.archived.rawValue] ?? []
        return r
    }

    /// His tap on the top dot: to the card it names, its fold opened first when he folded it.
    private func goToTopDot(_ id: String, proxy: ScrollViewProxy) {
        OrgHisScroll.pressed()
        endLanding()
        // The card may be past the first draw's reach: every card draws before the jump.
        firstDraw.drawWhole()
        feed.seen(id)
        feedTick += 1
        let section = feed.section(of: id)
        let folded = section.map { !foldBinding($0).wrappedValue } ?? false
        if folded, let section { revealFold(section) }
        Task { @MainActor in
            if folded { try? await Task.sleep(for: .milliseconds(150)) }
            feed.pageScrolls()
            withAnimation(reduceMotion ? nil : .snappy) { proxy.scrollTo(id, anchor: .top) }
        }
    }

    /// His tap on a dot: the cards waiting there are drawn now.
    private func landFeed(_ ids: [String]) {
        OrgHisScroll.pressed()
        feed.land(ids)
        feedTick += 1
    }

    /// How many cards of section `key` wait behind a dot (its head counts them).
    private func feedWaiting(_ key: String) -> Int { feedOn ? feed.waitingCount(key) : 0 }

    private struct RevealKey: Equatable {
        let focus: OrgThreadFocus?
        let outcome: OrgThreadRevealModel.Outcome?
    }

    private func revealKey(_ sections: OrgThreadModel.Sections, broughtNone: Bool) -> RevealKey {
        RevealKey(focus: activeFocus, outcome: activeFocus.map {
            OrgThreadRevealModel.outcome($0, threads: store.threads, sections: sections, lastRead: store.lastRead,
                                         broughtNone: broughtNone, probe: store.probes[$0.threadId],
                                         byIdOnly: store.byIdOnly)
        })
    }

    /// The notification's words for a thread the page cannot read yet.
    private func pushPreview(title: String?, ask: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("From the notification")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            if let title { Text(title).font(.headline) }
            if let ask { Text(ask).font(.subheadline) }
            Text("The whole thread shows when Walnut can be reached.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.tint, lineWidth: 1.5))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("org.threads.pushPreview")
    }

    /// What became of the thread a push asked for, when it is not on the page: a card at the top
    /// of the list, in words, with a close button (2026-11-08 review: one grey footnote was easy
    /// to miss, and said nothing of why).
    private func revealNotice(_ text: String, detail: String?, symbol: String, id: String,
                              close: @escaping () -> Void) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol)
                .font(.body)
                .foregroundStyle(Theme.tint)
                .padding(.top, 2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(text)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            NoticeCloseButton("\(id).close") { withAnimation(reduceMotion ? nil : .snappy) { close() } }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.tintSoft.opacity(0.7), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.tint.opacity(0.35), lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
        .id(Self.noticeAnchor)
    }

    /// Where a reveal notice sits, so a page scrolled down brings it into view.
    private static let noticeAnchor = "reveal.notice"

    private func scrollToNotice(_ proxy: ScrollViewProxy) {
        // The answer to what he asked for: drawn now, or the jump finds no notice.
        OrgHisScroll.pressed()
        DispatchQueue.main.async {
            feed.pageScrolls(); withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(Self.noticeAnchor, anchor: .top) }
        }
    }

    /// The requested thread: the fold it sits in opens first, then it scrolls to the top and is
    /// marked for a moment. A thread a fresh read no longer has gets one line saying so.
    private func reveal(_ key: RevealKey, sections: OrgThreadModel.Sections, now: Date, proxy: ScrollViewProxy) {
        guard let focus = key.focus, let outcome = key.outcome,
              OrgThreadRevealModel.owes(focus, revealedAt: revealedAt.wrappedValue) else { return }
        switch outcome {
        case .wait:
            // An earlier request's "no longer open" is not this one's.
            missingShown = false
            uncheckedShown = false
            return
        case .probe:
            missingShown = false
            uncheckedShown = false
            // Not on the list: asked by its id; the answer comes back through the store.
            Task { await store.probe(focus.threadId) }
            return
        case .unchecked:
            // Not marked revealed: a pull that reads the list again asks for it again.
            endLanding()
            missingShown = false
            uncheckedShown = true
            scrollToNotice(proxy)
            AccessibilityNotification.Announcement(OrgThreadRevealModel.uncheckedText).post()
        case .missing:
            endLanding()
            revealedAt.wrappedValue = focus.at
            testMark = nil
            missingShown = true
            uncheckedShown = false
            scrollToNotice(proxy)
            AccessibilityNotification.Announcement(OrgThreadRevealModel.missingText).post()
        case .show(let fold):
            revealedAt.wrappedValue = focus.at
            if lightOn { lightPage.brought() }
            store.leftAt = focus.threadId
            missingShown = false
            uncheckedShown = false
            if let fold { revealFold(fold) } else if let g = OrgThreadGroupFolds.openGroupOf(focus.threadId, sections: sections, now: now) { revealFold(g) }
            // Cards not in sight yet: the jump is instant and they show once it has landed.
            let instant = !cardsShown
            if instant { scrolling = true }
            DispatchQueue.main.async {
                feed.pageScrolls(); withAnimation(reduceMotion || instant ? nil : .default) { proxy.scrollTo(focus.threadId, anchor: .top) }
                land(focus, instant: instant, proxy: proxy)
            }
            // The keyboard goes, as the Follow up sheet once closed: a box he was writing in on
            // another card keeps its words in its draft, and the thread asked for is in sight.
            if !focus.keepsKeyboard {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            withAnimation(reduceMotion ? nil : .easeIn(duration: 0.2)) { highlight = focus }
            testMark = focus
            #if DEBUG
            DebugRevealRecord.shared.revealed(focus)
            #endif
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(OrgThreadRevealModel.testMarkSeconds))
                if testMark == focus { testMark = nil }
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(OrgThreadRevealModel.highlightSeconds))
                guard highlight == focus else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.6)) { highlight = nil }
            }
        }
    }

    /// Checks the jump to `focus` landed, and jumps again until it has: a jump made while the
    /// list was not laid out yet in its place (a page going up as a sheet left) was undone by the
    /// layout that followed, and the list showed its top with the thread far below (2026-11-08
    /// fleet run: "frame y 3835, viewport 187 to 791"). Done once the card has been in view on
    /// two checks in a row, or after `landSeconds`; his own scroll or jump ends it at once.
    private func land(_ focus: OrgThreadFocus, instant: Bool, proxy: ScrollViewProxy) {
        stay.ride.start {
            let deadline = Date().addingTimeInterval(OrgThreadRevealModel.landSeconds)
            // An animated jump is left to finish before it is judged.
            if !instant { try? await Task.sleep(for: .milliseconds(500)) }
            var inView = 0
            var previous: OrgThreadRevealModel.CardTop?
            while !Task.isCancelled, Date() < deadline {
                let now = focusTop.value
                if OrgThreadRevealModel.landed(now, threadId: focus.threadId, viewport: listHeight, previous: previous) {
                    inView += 1
                    if scrolling { scrolling = false }
                    if inView >= 2 { break }
                } else {
                    inView = 0
                    feed.pageScrolls()
                    proxy.scrollTo(focus.threadId, anchor: .top)
                }
                previous = now
                try? await Task.sleep(for: .milliseconds(60))
            }
            guard !Task.isCancelled else { return }
            if scrolling { scrolling = false }
        }
    }

    /// A conversation he just opened: the list goes down just until its newest message is in view,
    /// and keeps it there while it grows (a picture loading) for `settleSeconds`, until he scrolls.
    private func keepAtNewest(_ threadId: String, proxy: ScrollViewProxy) {
        endLanding()
        keepingEnd?.cancel()
        keepingEnd = Task { @MainActor in
            let deadline = Date().addingTimeInterval(OrgThreadConversationEnds.settleSeconds)
            while !Task.isCancelled, Date() < deadline {
                try? await Task.sleep(for: .milliseconds(60))
                guard !Task.isCancelled else { return }
                if OrgThreadConversationEnds.scrollNeeded(bottom: ends.bottom(threadId), viewport: listHeight) != nil {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                        feed.pageScrolls()
                        proxy.scrollTo(OrgThreadConversationEnds.endId(threadId), anchor: .bottom)
                    }
                }
            }
            keepingEnd = nil
        }
    }

    private func endLanding() {
        stay.ride.stop()
        if scrolling { scrolling = false }
    }

    /// Every closed thread the server counts but the ones under Closed: the Archived fold's number.
    func archivedTotal(_ s: OrgThreadModel.Sections) -> Int {
        if s.part { return s.archived.count + feedWaiting(Fold.archived.rawValue) }
        // Cards waiting behind a dot are still the server's (threads_feed_stable).
        return max((store.closedCount ?? 0) - s.closed.count - feedWaiting(Fold.closed.rawValue),
            s.archived.count + feedWaiting(Fold.archived.rawValue))
    }

    /// Watching: every thread he watches, oldest watch first, each a row that opens in place; Move up
    /// and Move down (its context menu) place it, as the web's drag does. Folded at first.
    @ViewBuilder
    private func watchingGroup(_ sections: OrgThreadModel.Sections, shared: Set<String>, now: Date, proxy: ScrollViewProxy,
                               first: OrgThreadsFirstDraw.Draw) -> some View {
        let list = sections.watching
        let open = foldBinding(OrgThreadGroupFolds.watching)
        if !list.isEmpty {
            let acked = greyedIn(list)
            groupFoldHead(OrgThreadGroupFolds.watching, label: "Watching", count: list.count - acked.total, acked: acked, dot: hasNews(list, shared),
                          open: open, proxy: proxy, identifier: "org.threads.group.watching")
            if open.wrappedValue {
                ForEach(Array(list.enumerated()).filter { first.shows($0.element.id) }, id: \.element.id) { i, t in
                    card(t, shared: shared, now: now, snoozed: sections.snoozed.contains { $0.id == t.id }, compact: true, feedKey: "watching|\(t.id)")
                        .contextMenu {
                            if i > 0 { Button("Move up") { move(list, from: i, to: i - 1) } }
                            if i < list.count - 1 { Button("Move down") { move(list, from: i, to: i + 1) } }
                        }
                        .id("watching-\(t.id)")
                }
            }
        }
    }

    func move(_ list: [OrgThread], from: Int, to: Int) {
        guard let at = OrgThreadModel.watchPlace(list, from: from, to: to, now: Date()) else { return }
        let id = list[from].id
        Task { await store.edit(id, .watchAt(at)) }
    }

    /// Pending triage (`OrgThreadTriage`), last and folded at first: his messages Walnut has not filed
    /// yet (the moment he sends: his send opens it for the visit), then the threads not placed yet,
    /// and a merged record for its minute.
    @ViewBuilder
    private func triageGroup(_ sections: OrgThreadModel.Sections, shared: Set<String>, now: Date, proxy: ScrollViewProxy,
                             parents: [String: OrgThreadLayers.Parent], first: OrgThreadsFirstDraw.Draw) -> some View {
        let unfiled = pending.reversed()
        let open = foldBinding(OrgThreadGroupFolds.triage)
        if !sections.triage.isEmpty || !unfiled.isEmpty {
            let acked = greyedIn(sections.triage, of: sections)
            groupFoldHead(OrgThreadGroupFolds.triage, label: OrgThreadTriage.label, count: sections.triage.count - acked.total + unfiled.count,
                          acked: acked, dot: hasNews(sections.triage, shared), open: open, proxy: proxy, identifier: "org.threads.group.triage")
            if open.wrappedValue {
                ForEach(Array(unfiled)) { send in
                    ThreadsOnlyPendingCard(send: send, name: name)
                        .modifier(ThreadsOnlyPlaceMark(places: flightPlaces, threadId: ThreadsOnlyPendingCard.placeKey(send.id)))
                }
                ForEach(sections.triage.filter { first.shows($0.id) }) { t in
                    card(t, shared: shared, now: now, snoozed: false, parent: parents[t.id]).id(t.id)
                }
            }
        }
    }

    /// Needs you (or Done): open at first, its head, then its cards while open; nothing when it has none.
    @ViewBuilder
    private func openGroup(_ g: OrgThreadModel.Group, sections: OrgThreadModel.Sections, shared: Set<String>, now: Date,
                           proxy: ScrollViewProxy, parents: [String: OrgThreadLayers.Parent], first: OrgThreadsFirstDraw.Draw) -> some View {
        let list = OrgThreadModel.openCards(g, in: sections, now: now)
        let open = foldBinding(g.rawValue)
        if !list.isEmpty {
            let acked = greyedIn(list, of: sections)
            groupFoldHead(g.rawValue, label: g.label(doneKinds), count: list.count - acked.total + feedWaiting(g.rawValue), acked: acked, dot: hasNews(list, shared),
                          open: open, proxy: proxy, identifier: "org.threads.group.\(g.rawValue)")
            if open.wrappedValue {
                ForEach(list.filter { first.shows($0.id) }) { t in card(t, shared: shared, now: now, snoozed: false, parent: parents[t.id]).id(t.id) }
            }
        }
    }

    /// Some card of a group has news for him: its folded head carries the unread dot.
    private func hasNews(_ list: [OrgThread], _ shared: Set<String>) -> Bool {
        let card = OrgThreadEntries.inForce(ServerClientSettings.shared.isOn)
        // A greyed card is no news: he acknowledged it (`OrgAckStay`).
        let greyed = ackStaysOn ? ackStays.greyedIDs : []
        // A card with greyed boxes is drawn with their reads undone: its news is read on the live row.
        let live = ackStaysOn && !ackStays.isEmpty ? store.threads ?? [] : []
        return list.contains { t in
            guard !greyed.contains(t.id) else { return false }
            let row = ackStays.greyedBoxes(t.id).isEmpty ? t : live.first { $0.id == t.id } ?? t
            return OrgThreadGroupFolds.hasNews(row, shared: shared, replyIsCard: card)
        }
    }

    /// How many cards of a group (as drawn) stand greyed: its head counts them out and says so.
    private func greyedIn(_ list: [OrgThread], of sections: OrgThreadModel.Sections? = nil) -> OrgAckStay.Greyed {
        let greyed = ackStaysOn ? ackStays.greyedIDs : [], handled = ackStaysOn ? ackStays.handledIDs : []
        let ids = list.map(\.id).filter { greyed.contains($0) }
        let byChoice = ids.filter { handled.contains($0) }.count
        return .init(acked: ids.count - byChoice, handled: byChoice, moved: sections.map { movedIn(list, of: $0, but: greyed) } ?? 0)
    }
    /// The cards of `list` that only stand there for this visit: he wrote or followed up in them, and the
    /// server has them in another group.
    private func movedIn(_ list: [OrgThread], of sections: OrgThreadModel.Sections, but greyed: Set<String>) -> Int {
        let held = (feedOn ? feed.wrote : []).union(ackStaysOn ? ackStays.releasedIDs : []).subtracting(greyed)
        let here = list.map(\.id).filter { held.contains($0) }
        guard !here.isEmpty else { return 0 }
        let now = Date(), live = OrgThreadModel.sections(store.threads ?? [], now: now, doneKinds: doneKinds)
        return here.filter { OrgThreadModel.head(of: $0, in: live, now: now) != OrgThreadModel.head(of: $0, in: sections, now: now) }.count
    }

    /// The section each card of `threads` is drawn in (`OrgAckStay.place`), read once.
    func placeOf(_ threads: [OrgThread], shared: Set<String>? = nil) -> (String) -> String? {
        let sections = OrgThreadModel.sections(threads, now: Date(), doneKinds: doneKinds, shared: shared)
        return { OrgAckStay.place($0, in: sections) }
    }

    /// His Acknowledge on `t` (as the list draws it): it greys the card whole when it takes the card
    /// from where it stands (closed, or moved to another group: the list's own prediction), else the
    /// boxes it read grey in the card, which stays for him. Either restarts the list's one timer.
    /// `card`: the card's own key (its "Acknowledge all" names every entry, as a box's names one).
    private func pressStay(_ t: OrgThread, _ edit: OrgThreadEdit, card: Bool) -> (whole: Bool, ids: [String], key: String?) {
        let threads = store.threads ?? []
        let now = Date()
        let ids = OrgAckStay.ackIDs(edit)
        // On the lighter page a press greys what it read alone, and the card's own Acknowledge its own row.
        let takes = lightOn ? card : takesAway(t, .edit(edit), threads: threads, now: now)
        let owes = lightOn ? !card : ServerClientSettings.shared.isOn(OrgKeysBelow.experimentID) && OrgThreadEntries.owesHim(t, now: now)
        let pressed = ackStays.acknowledge(t, ids: ids, card: card, takesAway: takes, owes: owes, place: placeOf(threads)(t.id), at: now)
        if pressed.whole {
            if t.id == focusThreadId { store.spentFocus = activeFocus?.at }
            focusAfter(t, in: threads)
        }
        return (pressed.whole, ids, pressed.key)
    }

    /// His Snooze of `t`, where he puts the greyed cards away himself: it greys in place, saying until when,
    /// with its Undo. Nil: it is not one, or it goes where it is sent (its Unsnooze).
    private func snoozeStay(_ t: OrgThread, _ edit: OrgThreadEdit) -> (whole: Bool, ids: [String], key: String?)? {
        guard ackStaysOn, clearsHimself, ServerClientSettings.shared.isOn(OrgKeysBelow.experimentID),
              case .snooze(let until) = edit, !until.isEmpty else { return nil }
        let threads = store.threads ?? [], now = Date()
        let word = OrgStatusWords.snoozedUntil(until, now: now)
        let key = ackStays.snooze(t, word: word, was: OrgThreadModel.snoozedNow(t, now: now) ? t.snoozed?.until ?? "" : "", until: WalnutTask.parseISO(until), at: now)
        focusAfter(t, in: threads)
        return (true, [], key)
    }

    /// His words from box `seen`'s own field were taken: that box greys "Replied", the card never
    /// whole; when his words take the card away (its last unread box: the node's turn, the store's
    /// own prediction of them) the card keeps its place till the timer. The focus stays in a field
    /// (onward is his Acknowledge's only).
    func pressFollowed(_ t: OrgThread, _ seen: OrgThreadAckSeen, reach: OrgThreadItems.Reach?) -> (whole: Bool, ids: [String], key: String?) {
        let threads = store.threads ?? []
        let now = Date()
        let last = takesAway(t, .boxFollowUp(seen, reach: reach), threads: threads, now: now)
        return (false, [seen.id], ackStays.pressFollowed(t, id: seen.id, place: placeOf(threads)(t.id), last: last, at: now))
    }

    /// His choice on the decision of `t` (as the list draws it): the card is drawn as it stands now
    /// for the whole stay, greyed whole, or only its decision box while another box drawn on it still
    /// shows its own Acknowledge (`owed`, read from the boxes the card draws; nil: it draws none, so
    /// its row's unread answers decide, web othersWait / unreadAnswerLeft). Returns its undo, for a
    /// write the server refuses. What his answer to `ask` reads beside it (`reach`) greys with it.
    func holdChoice(_ t: OrgThread, word: String, owed: Bool?, ask: String?, reach: OrgThreadItems.Reach?) -> () -> Void {
        let beside = OrgThreadItems.besides(ask, reach, on: t)
        let t = beside.isEmpty ? t : OrgThreadItems.reading(t, ids: beside, now: OrgThreadModel.stamp(Date()), how: "reply")
        let left = beside.isEmpty || OrgThreadItems.of(t)?.contains { $0.status == "read" } == true
        let owes = lightOn || (left && owed ?? OrgAckStay.unreadAnswerLeft(t))
        let was = ackStays.stays[t.id]
        if !owes { focusAfter(t, in: store.threads ?? []) }
        let key = ackStays.choose(t, word: word, owed: owes, at: Date())
        return { ackStays.refuseChoice(t.id, was: was, press: key) }
    }

    /// His `change` takes `t` from where it stands: it closes it, or moves it to another group by the
    /// list's own prediction (`OrgThreadModel.optimistic`).
    private func takesAway(_ t: OrgThread, _ change: OrgThreadChange, threads: [OrgThread], now: Date) -> Bool {
        let live = threads.first { $0.id == t.id } ?? t
        let after = OrgThreadModel.optimistic(live, change, now: now)
        // Moved by the phone's own rule against itself: the prediction drops the server's group, so
        // the card's place before is read without it too (a card the server keeps for a reply is
        // no move).
        var bare = live
        bare.group = nil
        bare.stands = nil
        // A press on one reply keeps the status the server gave the rest (`OrgThreadItems`).
        if after.status5?.boxes == nil { bare.status5?.boxes = nil }
        let moved = placeOf(threads.map { $0.id == t.id ? after : $0 })(t.id) != placeOf(threads.map { $0.id == t.id ? bare : $0 })(t.id)
        return (after.closed != nil && live.closed == nil) || moved
    }

    /// His press greyed `t` whole (its controls hidden): the reader's focus goes to the next card of
    /// its group that is not greyed, as the web's does.
    private func focusAfter(_ t: OrgThread, in threads: [OrgThread]) {
        let s = OrgThreadModel.sections(threads, now: Date(), doneKinds: doneKinds)
        let groups = [s.triage, s.open, s.snoozed, s.working, s.waiting, s.known, s.finished, s.closed, s.archived].map { $0.map(\.id) }
        // The list with threads_feed_stable on: its group as drawn (this visit's order, Waiting and
        // Snoozed as one, the cards waiting behind a dot out).
        guard let group = (feedOn ? feed.drawnOrder(containing: t.id) : nil) ?? groups.first(where: { $0.contains(t.id) }),
              let at = group.firstIndex(of: t.id) else { return }
        let greyed = ackStays.greyedIDs
        guard let next = group[(at + 1)...].first(where: { !greyed.contains($0) }) else { return }
        ackFocusCount += 1
        ackFocusCard = "\(next)#\(ackFocusCount)"
    }

    /// The list's timer ran out: every greyed card and box fades together (230 ms), then they go and
    /// the cards below glide once, with no grey box (they stood already); `animated` false (seen late,
    /// Reduce Motion): they go at once. A press meanwhile cancels the task: they stay, faded back in.
    /// `but`: the cards that stay (his Clear all lets go of none whose write is still on its way).
    /// `clears`: his Clear all, which folds what he read too (`OrgDrawnOpen`). `end`: the timer that ran out;
    /// one started again while they fade keeps them, also when he scrolls and the list has not cancelled this yet.
    func releaseAckStays(animated: Bool, but kept: Set<String> = [], clears: Bool = false, end: Date? = nil) async {
        let ids = Set(ackStays.stays.keys).subtracting(kept)
        // Greyed whole: these fade. One kept in its place by his words holds his new question and
        // maybe his focus: it goes from its place with them, unfaded.
        let whole = ackStays.greyedIDs.intersection(ids)
        let boxes = ackStays.greyedBoxKeys.filter { ids.contains(String($0.prefix { $0 != "\n" })) }
        // A conversation he read stays where it stands: only its grey goes.
        let stands = ServerClientSettings.shared.isOn(OrgKeysBelow.experimentID) && !clears
        let go = {
            if clears { OrgHisScroll.pressed() }
            ackStays.release(ids)
            if clears { drawnOpen.clear(ids); stay.putAway(ids) }
            feed.letGo { clears ? !kept.contains($0) : ids.contains($0) }
            ackFading = []
            ackFadingBoxes = []
        }
        guard animated, !ids.isEmpty else { go(); return }
        if clears { OrgHisScroll.pressed() }
        withAnimation(.easeOut(duration: OrgAckStayMotion.fadeSeconds)) { ackFading = whole; ackFadingBoxes = stands ? [] : boxes }
        try? await Task.sleep(for: .seconds(OrgAckStayMotion.fadeSeconds))
        guard !Task.isCancelled, end == nil || ackEnd == end else {
            withAnimation(.easeOut(duration: OrgAckStayMotion.fadeSeconds)) { ackFading = []; ackFadingBoxes = [] }
            return
        }
        if feedOn { feed.gliding(OrgAckStayMotion.glideSeconds) }
        withAnimation(.easeInOut(duration: OrgAckStayMotion.glideSeconds)) { go() }
    }

    /// A card's parent line, tapped: the parent's own card comes into view (its fold opens for the
    /// visit, as a push opens one) and is marked a moment; a parent this list does not hold takes him
    /// to the other cards under it, one per tap, round again (`OrgThreadLayers.target`).
    private func openParent(_ t: OrgThread, _ p: OrgThreadLayers.Parent) {
        // Counted per card and parent: a card moved under another parent starts at its first card.
        let key = "\(t.id) \(p.id)"
        let click = parentClicks[key] ?? 0
        guard let to = OrgThreadLayers.target(p, click: click) else { return }
        parentClicks[key] = click + 1
        ownFocus = OrgThreadFocus(threadId: to, at: Date(), fromPage: true)
    }

    /// His Undo of what an agent or Walnut did to the thread; what came of it is told to the reader.
    private func undoChange(_ t: OrgThread, _ c: OrgThread.Undoable) {
        Task {
            let outcome = await store.undoChange(t, c) {
                changesUndone[t.id] = c
                feed.acted(t.id)
            }
            // The key he pressed is gone: the reader's focus goes to the card's head.
            if outcome == .done { ackFocusCount += 1; ackFocusCard = "\(t.id)#\(ackFocusCount)" }
            AccessibilityNotification.Announcement(outcome == .done ? OrgThreadUndoable.words(c).undone : store.refusedWhy ?? OrgThreadsStore.refusedWords).post()
        }
    }

    /// A folded group: its head, and its cards while he has it open.
    @ViewBuilder
    private func foldGroup(_ f: Fold, sections: OrgThreadModel.Sections, shared: Set<String>, now: Date, proxy: ScrollViewProxy,
                           parents: [String: OrgThreadLayers.Parent] = [:], first: OrgThreadsFirstDraw.Draw) -> some View {
        let list = f.threads(in: sections)
        // Archived: the server's count of every closed one but Closed's; the fold lists the newest the read brought.
        let acked = greyedIn(list, of: sections)
        let count = f == .archived ? archivedTotal(sections) : list.count - acked.total + feedWaiting(f.rawValue)
        let open = foldBinding(f)
        fold(f, count: count, acked: acked, dot: hasNews(list, shared), open: open, proxy: proxy)
        if open.wrappedValue {
            ForEach(list.filter { first.shows($0.id) }) { t in
                card(t, shared: shared, now: now, snoozed: sections.snoozed.contains { $0.id == t.id }, compact: true,
                     parent: parents[t.id]).id(t.id)
            }
            if f == .archived, count > list.count + feedWaiting(f.rawValue) {
                Text("The newest \(list.count) are here; all \(count) are on the web.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("org.threads.closed.more")
            }
        }
    }

    /// A fold's head (`groupFoldHead`). A group with no thread draws nothing.
    @ViewBuilder
    private func fold(_ f: Fold, count: Int, acked: OrgAckStay.Greyed = .init(), dot: Bool, open: Binding<Bool>, proxy: ScrollViewProxy) -> some View {
        if count > 0 || acked.total > 0 {
            groupFoldHead(f.rawValue, label: f.group.label(doneKinds), count: count, acked: acked, dot: dot, open: open, proxy: proxy,
                          identifier: "org.threads.fold.\(f.rawValue)")
        }
    }

    /// A group's head: its name and count, a row he taps to open or fold it (2026-11-04 review: not
    /// a caption; 2026-12-06: every group folds). Folded with news for him inside, the one unread dot
    /// follows its name (no word, no number), its name for a screen reader says so.
    @ViewBuilder
    private func groupFoldHead(_ id: String, label: String, count: Int, acked: OrgAckStay.Greyed = .init(), dot: Bool, open: Binding<Bool>,
                               proxy: ScrollViewProxy, identifier: String) -> some View {
        Group {
            if !foldsOn && OrgThreadGroupFolds.foldOnlyWhenOn.contains(id) {
                staticHead(label, count: count, acked: acked, eye: id == OrgThreadGroupFolds.watching, identifier: identifier)
            } else {
                foldHead(id, label: label, count: count, acked: acked, dot: dot, open: open, proxy: proxy, identifier: identifier)
            }
        }
        .modifier(OrgThreadFeedHeadMark(hold: feedOn ? feed : nil, key: id, spacing: Self.cardSpacing) { landFeed($0) })
    }

    private var clearsHimself: Bool { lightOn || ServerClientSettings.shared.isOn(OrgAckClearKey.experimentID) }
    /// When the greyed cards leave by themselves. Nil where he has Clear all: the page stays still, and
    /// they go at his key alone (web useAckStay).
    private var ackEnd: Date? { clearsHimself ? nil : ackStays.end }

    /// While a group holds greyed cards (`OrgAckStay`): "· 2 acknowledged, 1 handled" and the timer's pie.
    @ViewBuilder
    private func ackedNote(_ acked: OrgAckStay.Greyed) -> some View {
        if acked.total > 0 { OrgAckStayCount(greyed: acked, end: ackEnd) }
    }

    /// The head of a group always open (the switch off): its name and count, never a button.
    private func staticHead(_ label: String, count: Int, acked: OrgAckStay.Greyed, eye: Bool, identifier: String) -> some View {
        HStack(spacing: 6) {
            if eye {
                Image(systemName: "eye.fill")
                    .font(.footnote)
                    .foregroundStyle(Theme.tint)
            }
            Text(label)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
            Text("\(count)")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            ackedNote(acked)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(identifier)
    }

    private func foldHead(_ id: String, label: String, count: Int, acked: OrgAckStay.Greyed, dot: Bool, open: Binding<Bool>, proxy: ScrollViewProxy,
                          identifier: String) -> some View {
        Button {
            OrgThreadsPerf.tapped()
            endLanding()
            let opening = !open.wrappedValue
            // What opens or folds does so under the head he tapped: the keeper holds that head.
            if feedOn { feed.hold(head: id) }
            withAnimation(.snappy) { open.wrappedValue.toggle() }
            // Opened near the bottom, its cards would start under the tab bar and the tap look
            // like nothing (the web's 2026-11-21 review): the head goes to the top, its cards
            // under it, once they have laid out (scrolled at once, a short group stayed put).
            guard opening else { return }
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(150))
                feed.pageScrolls(); withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo("fold.\(id)", anchor: .top) }
            }
        } label: {
            HStack(spacing: 6) {
                Text(label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                if dot && !open.wrappedValue { OrgUnreadDot().accessibilityHidden(true) }
                Spacer(minLength: 0)
                Text("\(count)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                ackedNote(acked)
                Image(systemName: open.wrappedValue ? "chevron.down" : "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.6), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(label), \(count)\(dot && !open.wrappedValue ? ", unread" : "")\(acked.total > 0 ? ", \(OrgAckStay.stayedWords(acked))" : "")")
        .accessibilityValue(open.wrappedValue ? "Shown" : "Hidden")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(identifier)
        .id("fold.\(id)")
    }

    /// The node's own status counts threads for him that this read did not bring: never "No open
    /// threads" then (2026-11-06: a header counting four over an empty page), but that they could
    /// not be read, with a retry.
    private func unreadable(_ expected: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Couldn't read the threads")
                .font(.headline)
            Text("\(name) has \(expected) \(expected == 1 ? "thread" : "threads") for you, but this read brought none. Try again in a moment.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button("Try Again") { Task { await store.load() } }
                .buttonStyle(.walnut(.secondary))
                .accessibilityIdentifier("org.threads.retry")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 24)
        .accessibilityIdentifier("org.threads.unreadable")
    }

    /// `waiting`: the approvals waiting on cards the folds below hold (`approvalFolds`).
    private func emptyText(_ s: OrgThreadModel.Sections, waiting: Int) -> some View {
        let quiet = !s.working.isEmpty || !s.waiting.isEmpty || !s.snoozed.isEmpty || !s.known.isEmpty || !s.finished.isEmpty
        return VStack(alignment: .leading, spacing: 6) {
            Text(OrgThreadApprovalsModel.emptyTitle(quiet: quiet, waiting: waiting))
                .font(.headline)
            Text(quiet
                 // Snoozed and Done are on nobody's hands; the words are web OrgThreadsFlat.tsx's.
                 ? s.working.isEmpty ? "Each one below comes back here when there is news." : "\(name) is on the ones below. Each comes back here when there is news."
                 : "Each request you send \(name) becomes a thread here. Asks about the same thing stay in one thread.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 24)
        .accessibilityIdentifier("org.threads.empty")
    }
}

/// One thread: its state and title, the node's summary, its tasks the summary does not name, the
/// answers he has not reacted to, the whole conversation one tap away, and what he can do.
struct OrgThreadCard: View {
    @Environment(\.orgAckFocusCard) private var focusCard
    @AccessibilityFocusState var titleFocus: Bool
    let thread: OrgThread
    let all: [OrgThread]
    let shared: Set<String>
    let name: String
    let now: Date
    let snoozed: Bool
    let busy: Bool
    let canFollowUp: Bool
    /// The request (a push, a link) it opens for, by its time.
    var opensAt: Date?
    /// A thread with nothing for him (in progress, closed): one row until he taps it open.
    var compact = false
    /// His last Follow up on it from this phone, said on the card for a few minutes while its words are not on it.
    var followUpSentAt: Date? = nil
    /// What he sent from here this visit: drawn as his messages till the thread holds them (`filed`).
    var sent: [OrgThreadSent] = []
    /// This thread's Follow up draft (`OrgThreadFollowUpDraft.key`).
    var followUpKey = ""
    /// The node's own task (left out of `@`) and its chat (whose commands `/` lists).
    var nodeTaskId: String? = nil
    var nodeSessionId: String? = nil
    /// Where the node's chat runs (its folder and machine), for the `/` list: read by the list, so a
    /// card never watches every session of the app (each session's change redrew every card).
    var nodeSessionPlace = OrgThreadSessionPlace()
    /// The approvals its work waits on (`OrgThreadApprovalsModel.byThread`, worked out by the list).
    var approvals: [Approval] = []
    /// Just revealed for a push or a link: marked for a moment so the eye finds it.
    var highlighted = false
    /// The reveal `highlighted` is for (DEBUG: noted once its outline is drawn).
    var highlightFocus: OrgThreadFocus? = nil
    /// DEBUG: wears the UI tests' reveal mark.
    var testMarked = false
    /// Its last change was refused: back where it was, the card says why (`OrgThreadsStore.refusedThreadId`).
    var refused = false
    /// What it says then.
    var refusedWords = OrgThreadsStore.refusedWords
    /// What he pressed or wrote on it waits on this phone for Walnut to be back (`OrgThreadsStore.waiting`).
    var keptHere = false
    /// The thread it hangs under (threads_layers): one line under its title, the parent's title,
    /// tapped to bring the parent's card into view (nil for a named parent, which has no card).
    var parent: OrgThreadLayers.Parent? = nil
    var onOpenParent: (() -> Void)? = nil
    /// His Undo of what an agent or Walnut did to it (`OrgThreadUndoable`).
    var onUndoChange: (OrgThread.Undoable) -> Void = { _ in }
    /// The one he took back here: its line stays and says what the thread is now.
    var undoneChange: OrgThread.Undoable? = nil
    /// He acknowledged it and it stays greyed in place until the list's timer (`OrgAckStay`): its
    /// words still read, its controls hidden with their room kept, "Acknowledged" where they were.
    var ackStayed = false
    /// The boxes (or entries) greyed after his Acknowledge of each alone, by what each read, those
    /// fading as the timer ends, and those whose going is the timer's (`OrgAckStay`).
    var ackStayedBoxes: Set<String> = []
    var ackFadingBoxes: Set<String> = []
    /// The greyed boxes his Follow up from their own field read ("Replied").
    var ackFollowedBoxes: Set<String> = []
    /// His choice on its decision greyed it whole (`OrgAckStay.Stays.choose`): what it says
    /// ("Chose <label>", "Replied"), where its choices were and, as one word, in its head.
    var ackChoseWord: String? = nil
    /// His choice greyed only its decision box (another box still waits for him): what that box says.
    var ackChoseBoxWord: String? = nil
    /// The Acknowledge of the question it asks (`OrgDecisionAck`); nil: the server knows none.
    var decisionAck: OrgDecisionAckKeys? = nil
    /// Greyed whole by his Snooze: what it says ("Snoozed until ...").
    var ackSnoozedWord: String? = nil
    /// His Undo can take back the press that greyed it whole (`OrgAckStayUndo`), and the boxes whose
    /// greying press it can take back; `onAckUndo` sends it (nil box: the card's).
    var ackUndoCard = false
    var ackUndoBoxes: Set<String> = []
    var onAckUndo: (String?) -> Void = { _ in }
    /// His words for its Description; whether the server took them.
    var onDescribe: (String) async -> Bool = { _ in false }
    /// Every greyed card of the list goes now (`OrgAckClearKey`).
    var onClearAll: (() -> Void)?

    /// A thread card's corners, which every card of the list wears (a parent's card, a message on
    /// its way to its thread), so they read as one family.
    static let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    let onEdit: (OrgThreadEdit) -> Void
    /// The card's own Acknowledge (also "Acknowledge all"), told apart from a box's (nil: `onEdit`).
    var onCardAck: ((OrgThreadEdit) -> Void)? = nil
    /// A task chip was tapped: the node's page opens its session over itself.
    let onOpenTask: (TaskOpenTarget) -> Void
    /// His Follow up from the box on the card, into the node's chat filed under this thread:
    /// true once the server took it. On a card waiting on his decision the words answer it
    /// (`DecisionAnswer`), else nil.
    /// The last: the draft they were typed in, when it is not the card's own field's.
    var onFollowUp: (String, [SelectedImage], DecisionAnswer?, String?) async -> Bool = { _, _, _, _ in false }
    /// His Follow up from one box's own field (threads_box_input): the box it names, the box's key,
    /// his words and pictures; how it went.
    var onBoxFollowUp: (OrgThreadBoxes.Ref, String, String, [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome = { _, _, _, _ in .notSent(nil) }
    /// A choice of a thread waiting on him was tapped (`Pick`): true once the server took it.
    var onPick: (Pick) async -> Bool = { _ in false }

    /// His choice: its label with the words and pictures he typed for it, whether another box drawn on
    /// the card still waits for him (`othersWait`), and the draft those words are in (nil: he typed none).
    struct Pick { let label: String; let words: String; let images: [SelectedImage]; let owed: Bool?; let draftKey: String? }

    /// His words answer the card's decision: whether another box drawn on it still waits for him
    /// (nil: the card draws no boxes).
    struct DecisionAnswer { let owed: Bool? }
    /// Read this thread whole: its list read cut answers he already reacted to (`clipped`).
    var onWhole: () async -> Void = {}
    /// The card as the lighter page draws it (`OrgLight`), and what he does on it. Nil: as below.
    var light: OrgLightCard? = nil
    var lightDoes = OrgLightActs()

    @Environment(TasksStore.self) var tasks
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var colorScheme
    /// What he opened in it.
    @OrgOpened var his
    private var conversation: Bool {
        get { his[.conversation] }
        nonmutating set { his[.conversation] = newValue }
    }
    var chipsOpen: Bool {
        get { his[.chips] }
        nonmutating set { his[.chips] = newValue }
    }
    @Environment(\.orgThreadConversationOpened) private var conversationOpened
    /// The session's live cards, where the surface holds its chat (threads_card_stream, OrgCardStreamLive.swift).
    @Environment(\.orgCardStream) private var cardStream
    @Environment(\.orgDrawnOpen) private var drawnOpen
    @Environment(\.orgFeedHold) var list
    @Environment(\.orgChatJump) var chatJump
    @Environment(\.orgFeedRow) var row
    /// A card that folds (`folds`): opened by him, folded by him, or as it comes (nil).
    private var opened: Bool? {
        get { his.opened }
        nonmutating set { his.opened = newValue }
    }
    @State private var holdsWords = false
    /// Its boxes and entries, worked out once per thread as drawn (`OrgThreadCardMemo`).
    @State private var memo = OrgThreadCardMemo()
    @State private var pickedKey: String? = nil
    /// The option he took last.
    @State private var pickedId: String? = nil
    @State private var answerFields = AnswerFields()
    /// The words of the card's own field that went with an option he pressed, and the line under it then: they
    /// stand there while his choice holds the card greyed, so his press changes no height.
    @State private var sentWords: String?
    @State private var sentLine: String?
    /// The height of the line under the field, kept over the keyboard with it.
    @State private var lineHeight: CGFloat = 0
    /// The tallest its last row was this visit (`lastRow`).
    @State private var lastRowKept: CGFloat = 0
    /// Why a box's last send was not sent, in the server's words, by box key.
    @State private var boxRefusals: [String: String] = [:]
    /// The keys at the bottom (`OrgKeysBelow`): the conversation the card's own field files his words
    /// under, held from his first word (or his Reply) to the send, and that field's focus requests.
    @State private var fieldLock: String? = nil
    @State private var fieldFocus = 0

    var t: OrgThread { thread }
    var closed: Bool { t.closed != nil }
    var watched: Bool { OrgThreadModel.watchedNow(t) }
    /// What it reads off its thread (`OrgThreadReads`).
    var reads: OrgThreadReads { OrgThreadReads(thread: t, shared: shared, now: now) }
    var known: Bool { reads.known }
    var replyAfterAck: Bool { reads.replyAfterAck }
    private var replyIsCard: Bool { reads.replyIsCard }
    private var doneKinds: OrgThreadDoneKind.Switches { reads.doneKinds }
    private var entries: OrgThreadEntries.Body? {
        guard replyIsCard, !closed, !known, t.askedIn == nil else { return nil }
        return memo.entries(.init(thread: t, shared: shared, now: now)) { reads.entries() }
    }
    /// A stack of boxes, one per follow-up of his (experiment threads_card_boxes, with the reply as the card).
    private var boxed: Bool { replyIsCard && OrgThreadBoxes.inForce(ServerClientSettings.shared.isOn) }
    /// With it on: the card's boxes; nil when the card draws none (acknowledged, asked in a task, nothing to draw).
    /// A card whose body is its acknowledgement or the task that asks it keeps its words behind Earlier.
    private var boxes: OrgThreadBoxes.Boxes? {
        guard boxed else { return nil }
        if let light { return light.boxes }
        let byReply = ServerClientSettings.shared.acksByReply
        return memo.boxes(.init(thread: t, shared: shared, now: now, decision: waitsOnHim, bodyless: reads.bodyless, byReply: byReply, sent: sent, unlisted: reads.unlisted)) {
            reads.boxes(byReply: byReply, sent: sent)
        }
    }
    /// The keys of each conversation at its bottom (threads_keys_below).
    private var keysBelow: Bool { boxed && ServerClientSettings.shared.isOn(OrgKeysBelow.experimentID) }

    /// Another box drawn on the card, besides its decision, still shows its own Acknowledge (the
    /// boxes he greyed in this stay left out): his choice then greys only the decision box. Read from
    /// the boxes the card draws, never its row's read marks (web othersWait). Nil: it draws no boxes.
    private var othersWait: Bool? { OrgAckStay.othersWait(boxes, greyed: ackStayedBoxes) }
    /// His choice on its decision is held greyed (the card whole, or its decision box).
    private var choiceHeld: Bool { ackChoseWord != nil || ackChoseBoxWord != nil }
    /// Its choices are drawn (a tap on one is his choice).
    private var drawsChoices: Bool { waitsOnHim && canFollowUp && !choices.isEmpty }
    /// What his choice says where the choices were (nil: drawn live, or no choices to stand in for).
    /// With the keys at the bottom its conversation says it, choices or none.
    private var choseWhereChoices: String? { drawsChoices || (keysBelow && boxes?.decision != nil) ? ackChoseWord ?? ackChoseBoxWord : nil }
    /// His choice stands on the card with the choices still drawn, the one he took marked.
    private var choicesStay: Bool { keysBelow && choiceHeld }
    /// The Acknowledge of its question where no box of it draws one: under the choices, else among its keys.
    private var ownDecisionAck: OrgDecisionAckKeys? { waitsOnHim && canFollowUp && !(keysBelow && boxes?.decision != nil) ? decisionAck : nil }

    /// Boxed: the words its session writes for it now, until the stored card holds them (nil with threads_card_stream off).
    var live: OrgCardStreamLive.BoxLive? { boxed && !closed ? cardStream?.liveFor(t) : nil }
    /// One line under the title saying what is newest (the server's `latest`), with the switch on.
    var latestLine: String? { replyIsCard ? OrgThreadEntries.latestLine(t) : nil }
    private var inView: Bool { reads.inView }

    var body: some View {
        let _ = OrgThreadsPerf.count(.card)
        // The holding rule's moments (`OrgHoldingAck`): a card kept from an earlier draw
        // (`OrgThreadCardEquality.swift`) draws again when they move.
        let _ = ServerClientSettings.shared.holdingAckSince
        let _ = ServerClientSettings.shared.heldReadFrom
        let status = keysBelow && light == nil ? cardStatus : nil
        Group {
            if let light {
                lightCard(light)
            } else if !isLine(status) {
                card
            } else if keysBelow {
                OrgFoldedThread(title: t.title, latest: latestLine, status: status, note: lineNote(status), greyed: ackStayed,
                                greyedWord: keptHere ? KeptWrites.waitingShort : ackSnoozedWord ?? OrgStatusWords.acknowledged, lit: highlighted,
                                focus: $titleFocus, onUndo: ackStayed && ackUndoCard ? { onAckUndo(nil) } : nil) { show() }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("org.thread.\(t.id)")
            } else {
                compactRow
            }
        }
        // Words he left unsent, in any of its fields, keep it open.
        .background {
            if keysBelow, light == nil {
                wordsWatch.onChange(of: closed, initial: true) { _, closed in
                    if closed, !OrgThreadFollowUpSends.shared.inFlight.contains(followUpKey) { OrgThreadFollowUpDraft.closes(card: followUpKey) }
                }
            }
        }
        .onChange(of: opensAt) { _, at in if at != nil { opened = nil } }
        // It asks him again: his fold was of what it said before, and his next press folds nothing.
        .onChange(of: folds(status)) { _, folds in if !folds, opened == false { opened = nil } }
        // The card before it greyed whole after his Acknowledge: the reader's focus comes here.
        .onChange(of: focusCard) { _, key in if let key, key.hasPrefix("\(thread.id)#") { titleFocus = true } }
    }

    private var wordsWatch: some View {
        OrgDraftWatch(keys: wordKeys) { holds in
            // Words kept in a line open it, and it stays open when he empties them.
            if holds, folds(cardStatus) { opened = true }
            holdsWords = holds
        }
    }
    /// Where words that came back stand: the card's own field, or its decision's till they are moved there (`rehomeAnswer`).
    private var backKeys: [String] { [followUpKey, OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: OrgThreadBoxes.decisionKey)] }

    private var startsOpen: Bool { opensAt != nil }

    /// It is one line: it folds, he did not open it, no push or link asked for it, and it was not drawn
    /// whole here before (his press only greys it).
    private func isLine(_ status: OrgKeysBelow.Status?) -> Bool {
        guard keysBelow, !compact else { return folds(status) && !(opened ?? startsOpen) }
        return drawnOpen.isLine(t.id, folds: folds(status), own: opened, asked: startsOpen)
    }

    /// It asks nothing of him.
    private func folds(_ status: OrgKeysBelow.Status?) -> Bool {
        if !KeptBacks.shared.on(node: nodeTaskId ?? "", thread: t.id).isEmpty { return false }
        guard keysBelow else { return compact }
        if holdsWords || refused { return false }
        if compact { return true }
        if !approvals.isEmpty { return false }
        return ackStayed ? !choiceHeld : OrgKeysBelow.lineCard(status, answered: choiceHeld || followedAll, writing: live != nil)
    }

    private func show() {
        OrgThreadsPerf.tapped()
        list?.hold(card: row)
        withAnimation(.snappy) { opened = true }
    }

    /// The card's status: the server's, agreeing with its conversations. Nil when the server serves none.
    private var cardStatus: OrgKeysBelow.Status? {
        OrgKeysBelow.headStatus(served: t.status5?.thread, boxes: boxes, closed: closed, snoozed: snoozed, cardKey: keyBesideBoxes,
                                decided: keysBelow && choiceHeld, acked: [ackChoseWord, ackChoseBoxWord].contains(OrgStatusWords.acknowledged), whole: t.status5?.boxes != nil, followed: followedAll)
    }
    /// A key that ends "Needs you" outside its boxes: the card's own Acknowledge, an approval's, and with the card drawn without boxes an entry's.
    private var keyBesideBoxes: Bool {
        cardAck != nil || !approvals.isEmpty || (boxes == nil && entries.map { OrgThreadEntries.ackKeys($0, thread: t) > 0 } == true)
    }
    /// His Follow up answered the last of its conversations that asked for him; greyed, it keeps its place.
    private var followedAll: Bool { !(keysBelow ? ackStayedBoxes : ackFollowedBoxes).isEmpty && othersWait == false }

    /// Where its line says more than its status: what he did waits on this phone, when a snoozed one comes back, or an older server's word.
    private func lineNote(_ status: OrgKeysBelow.Status?) -> String? {
        if keptHere { return KeptWrites.waitingShort }
        if snoozed, let s = t.snoozed { return OrgStatusWords.snoozedUntil(s.until, now: now) }
        return status == nil ? OrgThreadTriage.tagLabel(t, inView: inView, now: now, doneKinds: doneKinds) : nil
    }

    /// Every field of the card he may have left words in.
    private var wordKeys: [String] {
        let own = [OrgThreadDescriptionRow.draftKey(card: followUpKey)]
        guard canFollowUp else { return own }
        return own + [followUpKey] + ((boxes?.open ?? []) + (boxes?.earlier ?? []) + [boxes?.decision].compactMap { $0 }).map { OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: $0.key) }
    }

    /// A folded row's second line: when a snoozed thread comes back, else its state and age.
    private var rowLine: String {
        if keptHere { return KeptWrites.waitingShort }
        if snoozed, let sn = t.snoozed { return OrgStatusWords.snoozedUntil(sn.until, now: now) }
        return "\(watched ? "Watching · " : "")\(OrgThreadTriage.tagLabel(t, inView: inView, now: now, doneKinds: doneKinds)) · \(timeAgo)"
    }

    private var compactRow: some View {
        Button(action: show) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                // A closed thread wears a check; one still in progress its state's dot.
                Image(systemName: closed ? "checkmark.circle.fill" : "circle.fill")
                    .font(closed ? .footnote : .caption2)
                    .foregroundStyle(closed ? Theme.doneText : stateColor)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(t.title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                    if let latest = latestLine {
                        Text(MarkdownParser.inline(latest))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .handlingFilePathLinks()
                            .accessibilityIdentifier("org.thread.latest")
                    }
                    Text(rowLine)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                // One rule with the section rows: ">" folded, "v" open (r9 review).
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows the whole thread")
        .accessibilityIdentifier("org.thread.row")
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if keysBelow, ServerClientSettings.shared.isOn(OrgThreadDescriptionRow.experimentID) {
                OrgThreadDescriptionRow(text: t.description, canEdit: !closed,
                                        draftKey: OrgThreadDescriptionRow.draftKey(card: followUpKey), thread: t, onSave: onDescribe)
                    .padding(.horizontal, 4)
            }
            if snoozed, let s = t.snoozed {
                Label(OrgStatusWords.snoozedUntil(s.until, now: now), systemImage: "moon.zzz")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("org.thread.snoozedUntil")
            }
            if let follows = t.follows, let earlier = all.first(where: { $0.id == follows }) {
                Text("Asks again about \u{201C}\(earlier.title)\u{201D}")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if !replyAfterAck, let line = OrgThreadModel.ackCardLine(t) {
                // His Acknowledge: the AI is deciding, or where it went and why.
                Text(line)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("org.thread.ackLine")
            }
            if known && OrgThreadModel.placedSinceAck(t) == nil {
                // In Acknowledged: the line says it all until it is placed.
                EmptyView()
            } else if known {
                // Placed in Working or Waiting: what it waits on, in place of the summary.
                OrgThreadKnownBlock(thread: t, name: name)
            }
            if keysBelow, let b = boxes ?? (live != nil ? OrgThreadBoxes.Boxes() : nil) {
                // Each conversation with its own status, choices, Reply and Acknowledge at its bottom.
                OrgThreadBoxStack(thread: t, boxes: b, name: name, now: now, busy: busy,
                                  taskOf: handedTask, onEdit: onEdit, onWhole: onWhole,
                                  choices: b.decision != nil && drawsChoices ? AnyView(optionButtons) : nil, live: live,
                                  stayedBoxes: ackStayedBoxes, fadingBoxes: ackFadingBoxes,
                                  followedBoxes: ackFollowedBoxes, choseWord: choseWhereChoices, below: boxBelow,
                                  wrote: sent.compactMap(\.filed))
            } else if let b = boxes ?? (live != nil ? OrgThreadBoxes.Boxes() : nil) {
                // Its follow-ups as boxes, each answer whole with its own Acknowledge (OrgThreadBoxViews.swift);
                // a decision's choices in its own box.
                let fields = boxFieldsOn ? OrgThreadBoxes.inputBoxes(b).map(\.key) : []
                OrgThreadBoxStack(thread: t, boxes: b, name: name, now: now, busy: busy,
                                  taskOf: handedTask, onEdit: onEdit, onWhole: onWhole,
                                  choices: b.decision != nil && drawsChoices ? AnyView(optionButtons) : nil, live: live,
                                  stayedBoxes: ackStayedBoxes, fadingBoxes: ackFadingBoxes,
                                  followedBoxes: ackFollowedBoxes, choseWord: choseWhereChoices,
                                  field: fields.isEmpty ? nil : { boxField($0, greyed: $1, focus: $2, send: $3, newest: $0.key == fields.last) })
                .onChange(of: fields) { was, now in
                    // A box that draws its field no more (read, behind Earlier) hands his unsent words
                    // to the newest box, never hides them; with no box field left they stay in their
                    // own (never the card's field: on a card waiting on his decision those words would
                    // answer it). Not while a send of this card is out (the words that went are still
                    // in its box until it answers).
                    guard let into = now.last, !OrgThreadFollowUpSends.shared.inFlight.contains(followUpKey) else { return }
                    OrgThreadFollowUpDraft.rehome(was.filter { !now.contains($0) }.map { OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: $0) },
                                                  into: OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: into))
                }
            } else if known {
                EmptyView()
            } else if !conversation, let parts = entries {
                // The reply is the card: each answer whole under the title, never a short version over it.
                OrgThreadEntriesBlock(thread: t, parts: parts, name: name, now: now, busy: busy, taskOf: handedTask, onEdit: onEdit,
                                      stayed: ackStayedBoxes, fading: ackFadingBoxes)
            } else if let reply = (replyIsCard ? OrgThreadEntries.descriptionOf(t) : t.reply?.trimmingCharacters(in: .whitespacesAndNewlines)), !reply.isEmpty {
                OrgFoldedMarkdown(markdown: reply, budget: OrgThreadCardLayout.summaryBudget, id: "org.thread.summary", source: OrgThreadModel.summarySource(t))
            }
            chips
            // An approval its work waits on, answered here or in the sheet (OrgThreadApprovals.swift).
            OrgThreadApprovals(thread: t, mine: approvals)
            if !conversation, entries == nil, boxes == nil {
                let unread = OrgThreadModel.unread(t, shared: shared)
                ForEach(unread) { x in OrgThreadAnswer(exchange: x, name: name, now: now, quote: x.opener == nil) }
            }
            // Held as at his choice: no "sent" line is added to it; the server's record shows after the stay.
            if let sent = followUpSentAt, !choiceHeld, now.timeIntervalSince(sent) < 600 {
                Label("Follow up sent \u{00B7} \(RelativeTime.short(date: sent, relativeTo: max(now, sent)))", systemImage: "checkmark.circle.fill")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.doneText)
                    .accessibilityIdentifier("org.thread.followUp.sent")
            }
            // Boxed: every follow-up is on the card already, behind Earlier when read; no Conversation.
            if boxes == nil { conversationToggle().modifier(OrgAckStayInert()) }
            if conversation, boxes == nil {
                OrgThreadConversation(thread: t, shared: shared, name: name, now: now)
                // A conversation that runs screens long closes from its end too.
                if OrgThreadCardLayout.closesFromEnd(t) { conversationToggle(atEnd: true).modifier(OrgAckStayInert()) }
            }
            // Its choices and keys first, the box under them, then Snooze and the watch eye at the
            // right of the last line, all in the phone's one button family.
            if boxes?.decision == nil {
                optionButtons.modifier(OrgAckStayHidden())
                    .environment(\.orgAckStayed, !choicesStay && (ackStayed || ackChoseBoxWord != nil))
                    // His choice held: what he chose where the choices were, their room kept.
                    .overlay(alignment: .topLeading) { if !choicesStay, let w = choseWhereChoices { OrgChoseHere(word: w) } }
            }
            if refused {
                Label(refusedWords, systemImage: "exclamationmark.circle")
                    .font(.footnote)
                    .foregroundStyle(Theme.needsText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("org.thread.refused")
            }
            // Greyed after his Acknowledge (`OrgAckStay`): its controls hidden with their room kept,
            // "Acknowledged" at the start of its last row instead.
            if !keysBelow { keys.modifier(OrgAckStayHidden()) }
            if keysBelow {
                // Its own field and keys stay in sight while the card runs past the screen (OrgCardPins.swift).
                VStack(alignment: .leading, spacing: 10) { fieldAndKeys }
                    .orgPinned(.foot, edge: 10) { OrgKeysBelowLook.card }
            } else {
                fieldAndKeys
            }
            OrgBackLines(node: nodeTaskId ?? "", thread: t.id)
            if keptHere { OrgKeptHereLine() }
        }
        .environment(\.orgAckStayed, ackStayed)
        .environment(\.orgAckSnoozed, ackSnoozedWord != nil)
        // A greyed box's Undo key (OrgAckStayKeyRoom reads these).
        .environment(\.orgAckUndoBoxes, ackUndoBoxes)
        .environment(\.orgAckUndo, onAckUndo)
        .environment(\.orgDecisionAck, decisionAck)
        // Greyed: every word at 68 % over the grey ground, the quieter ones in the card's darker
        // secondary (4.5:1 on it), no colour.
        .modifier(OrgAckStayInk(on: ackStayed, onGrey: keysBelow))
        .padding(keysBelow ? 10 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        // The reveal's tint sits behind the text and buttons, never over them: a tint on top
        // made the card read as disabled for its 2.5 s (2026-11-06 gate). Only the outline is
        // drawn over the card.
        .background {
            ZStack {
                Self.shape.fill(keysBelow ? OrgKeysBelowLook.card : Color(uiColor: .secondarySystemGroupedBackground))
                // Greyed after his Acknowledge: the text colour mixed into the card's ground (with its
                // keys at the bottom the card is grey already: its conversations grey on it).
                if ackStayed, !keysBelow { Self.shape.fill(Color.primary.opacity(OrgAckStayLook.ground(colorScheme))) }
                if highlighted {
                    Self.shape.fill(Theme.tintSoft.opacity(OrgThreadRevealModel.highlightTint))
                }
            }
        }
        .overlay {
            if highlighted {
                Self.shape.strokeBorder(Theme.tint, lineWidth: 2.5)
                    .allowsHitTesting(false)
            } else if t.state == "needs" && !closed && !ackStayed {
                Self.shape.strokeBorder(Theme.danger.opacity(0.45), lineWidth: 1)
            }
        }
        #if DEBUG
        // The reveal mark, for the UI tests to read (draws nothing).
        .overlay(alignment: .topTrailing) { if testMarked { DebugRevealMarker(threadId: t.id) } }
        // The outline itself, while it is drawn (the tests check the eye's mark, not only theirs).
        .overlay(alignment: .topLeading) { if highlighted { DebugRevealMarker(threadId: t.id, visible: true, outlineOf: highlightFocus) } }
        #endif
        .opacity(closed ? 0.75 : 1)
        // Boxed, every follow-up is on the card: nothing to open (and nothing to spring open later).
        .onAppear { if startsOpen, !boxed, OrgThreadModel.unread(t, shared: shared).isEmpty { conversation = true } }
        // Opened (its Conversation, or a folded row) with a cut answer in it: the whole thread.
        // Keyed by the cut too: a refresh that brings the cut copy back while it is open reads it whole again.
        .task(id: "\(conversation || opened == true)-\(t.messages.filter { $0.answer?.clipped == true }.count)-\(replyIsCard && OrgThreadEntries.descriptionCut(t))") {
            if conversation || opened == true, OrgThreadModel.hasCutAnswer(t) { await onWhole() }
            // The reply's part is longer than the list read carries: read the thread whole once (its `replyWhole`).
            else if replyIsCard, OrgThreadEntries.descriptionCut(t) { await onWhole() }
        }
        // Asked for while its card is already on the page (a push for the page that is up).
        .onChange(of: startsOpen) { _, open in
            if open, !boxed, OrgThreadModel.unread(t, shared: shared).isEmpty { conversation = true }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.\(t.id)")
        .orgPinnedCard()
    }

    /// The card's own field, then its last row.
    @ViewBuilder
    private var fieldAndKeys: some View {
        // Each live box has its own field instead (threads_box_input): the card draws none of its own, but for words that came back.
        // A card waiting on his decision: this field is the decision's, inert while his choice holds.
        if canFollowUp, !closed, !boxFieldsOn { cardField } else if canFollowUp { OrgWordsBack(keys: backKeys, closed: closed) { cardField } }
        let row = Group { if keysBelow { lastRow } else { tools } }
        // Out of the way only of the word that stands over it.
        Group { if ackStayed, choseWhereChoices == nil { row.modifier(OrgAckStayHidden()) } else { row.modifier(OrgAckStayInert()) } }
            .overlay(alignment: .leading) {
                // His choice says its word where the choices were; with none drawn, here.
                if choseWhereChoices == nil, let w = ackChoseWord ?? ackChoseBoxWord { OrgAckStayPill(word: w) }
                else if ackStayed && choseWhereChoices == nil {
                    ViewThatFits(in: .horizontal) {
                        stayKeys(ackSnoozedWord ?? OrgStatusWords.acknowledged)
                        if ackSnoozedWord != nil { stayKeys(OrgStatusWords.snoozed) }
                        stayKeys(ackSnoozedWord ?? OrgStatusWords.acknowledged, compact: true)
                    }
                }
            }
    }

    @ViewBuilder
    private var cardField: some View {
        followUpBox.modifier(OrgAckStayInert()).environment(\.orgAckStayed, (ackStayed || choiceHeld) && !keepsWords)
            .background {
                if keysBelow {
                    OrgDraftWatch(keys: [followUpKey], onChange: fieldHolds)
                        .onAppear(perform: rehomeAnswer)
                        .onChange(of: decisionLock) { _, _ in rehomeAnswer() }
                }
            }
        if keysBelow, let line = fieldLine ?? ((ackStayed || choiceHeld) && sentWords != nil ? sentLine : nil) {
            // It may quote the agent: its question, or the first words of its reply.
            Text(MarkdownParser.inline(line)).font(.caption).foregroundStyle(.secondary)
                .handlingFilePathLinks().accessibilityIdentifier("org.thread.fieldLine")
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { lineHeight = $0 }
        }
    }

    private func stayKeys(_ word: String, compact: Bool = false) -> some View {
        HStack(spacing: 8) {
            OrgAckStayPill(word: word, compact: compact)
            if ackUndoCard { OrgAckUndoKey { onAckUndo(nil) } }
            // At the far edge: his Undo comes once the press is filed, and must not push it aside.
            if let onClearAll { Spacer(minLength: 0); OrgAckClearKey(action: onClearAll) }
        }
    }

    @ViewBuilder
    private var header: some View {
        Group { if keysBelow { nameHeader.orgPinned(.head, edge: 10) { OrgKeysBelowLook.card } } else { stateHeader } }
            .overlay(alignment: .bottomTrailing) { if !closed, let boxes { OrgNewsKey(thread: t, boxes: [boxes.decision].compactMap { $0 } + boxes.open, his: his, ground: OrgKeysBelowLook.card) } }
    }

    /// The keys at the bottom: its name with its status at the right, its one line under them.
    private var nameHeader: some View {
        VStack(alignment: .leading, spacing: 2) {
            if OrgThreadCardLayout.headerStacks(typeSize) {
                HStack { headState; Spacer(minLength: 0); headerButtons }
                titleText
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    titleText.frame(maxWidth: .infinity, alignment: .leading)
                    // The fold key a greyed card gains stands in its hidden status's room: his press moves nothing.
                    headState.fixedSize().overlay(alignment: .trailing) { if ackStayed { headerButtons } }
                    if !ackStayed { headerButtons }
                }
            }
            if let latest = latestLine { latestText(latest) }
            changeLines
        }
        .padding(.horizontal, 4)
    }

    /// The card's status: the server's, agreeing with its conversations; its old word when the server serves none.
    @ViewBuilder
    private var headState: some View {
        HStack(spacing: 4) {
            if watched { Image(systemName: "eye.fill").font(.caption2).foregroundStyle(Theme.secondaryOnCard).accessibilityLabel("Watching") }
            if let s = cardStatus {
                // Greyed whole: "Acknowledged" at its keys says it, in place of the status it had.
                OrgConversationStatus(status: s).modifier(OrgAckStayHidden()).accessibilityIdentifier("org.thread.status")
            } else {
                stateText
            }
        }
    }

    private var titleText: some View {
        Text(t.title)
            .font(.headline)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("org.thread.title")
            .accessibilityFocused($titleFocus)
    }

    private func latestText(_ latest: String) -> some View {
        Text(MarkdownParser.inline(latest))
            .font(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .handlingFilePathLinks()
            .accessibilityIdentifier("org.thread.latest")
    }

    private var stateHeader: some View {
        VStack(alignment: .leading, spacing: 4) {
            if OrgThreadCardLayout.headerStacks(typeSize) {
                stackedHeaderTop
            } else {
                // One row while it fits at its natural width, else the stacked form: a row
                // squeezed to fit broke the state inside its word and cut "Opened by" short.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) {
                        stateMark
                        stateText.lineLimit(1)
                        if !meta.isEmpty {
                            Text("\u{00B7}").foregroundStyle(.tertiary).font(.caption)
                            Text(meta)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        headerButtons
                    }
                    stackedHeaderTop
                }
            }
            titleText
            if let latest = latestLine { latestText(latest) }
            changeLines
        }
    }

    /// "Parent: <parent's title>", the title always a button, as the web's thread card writes it. The
    /// word Parent says what the link is, and the card shows no description of the parent, so the
    /// line stays short. With nowhere to go it is disabled and says why.
    @ViewBuilder
    private func parentLine(_ p: OrgThreadLayers.Parent, _ c: OrgThread.Undoable?) -> some View {
        // The parent's title is never cut (it is the only name of where the link goes): a long one
        // wraps inside the card, as the web's line does.
        let words = (Text("\(OrgThreadLayers.parentLabel): ").foregroundStyle(.secondary)
            + Text(p.title)
                .foregroundStyle(onOpenParent == nil ? Color.secondary : Theme.tint)
                .fontWeight(onOpenParent == nil ? .regular : .medium))
            .font(.footnote)
            .fixedSize(horizontal: false, vertical: true)
            .multilineTextAlignment(.leading)
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 0) { parentLink(words, p); parentUndo(c) }
            VStack(alignment: .leading, spacing: 12) { parentLink(words, p); parentUndo(c, ownLine: true) }
        }
    }

    @ViewBuilder
    private func parentLink(_ words: some View, _ p: OrgThreadLayers.Parent) -> some View {
        Button(action: { onOpenParent?() }) { words.walnutTouchTarget() }
            .buttonStyle(.plain)
            .disabled(onOpenParent == nil)
            .accessibilityLabel("\(OrgThreadLayers.parentLabel): \(p.title)")
            .accessibilityHint(onOpenParent == nil ? OrgThreadLayers.noOtherUnderParent
                               : p.held ? "Shows the parent thread" : "Shows the next thread under this parent")
            .accessibilityIdentifier("org.thread.parent")
    }

    /// Where it hangs, and what an agent or Walnut did to it, each with its Undo (`OrgThreadUndoable`).
    @ViewBuilder
    var changeLines: some View {
        let l = OrgThreadUndoable.lines(t, parent: parent != nil, undone: undoneChange)
        if let parent, l.parent { parentLine(parent, l.onParent) }
        if l.undone != nil || l.change != nil {
            OrgThreadChangeSaid(change: l.change, undone: l.undone, nodeTaskId: nodeTaskId, busy: busy, underParent: l.parent, onUndo: onUndoChange)
        }
    }

    /// Who put it under its parent, and the one way out from under it.
    @ViewBuilder
    private func parentUndo(_ c: OrgThread.Undoable?, ownLine: Bool = false) -> some View {
        if let c { OrgThreadParentChange(change: c, ownLine: ownLine, nodeTaskId: nodeTaskId, busy: busy, onUndo: onUndoChange) }
    }

    /// The state on its own line beside the buttons, and when and who under it, wrapping at words.
    private var stackedHeaderTop: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                stateMark
                stateText
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutPriority(1)
                Spacer(minLength: 0)
                headerButtons
            }
            if !meta.isEmpty {
                Text(meta)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// When, and who opened it: "18m ago · Opened by Growth VP".
    private var meta: String {
        OrgThreadCardLayout.metaLine(timeAgo: timeAgo, openedBy: t.opener.map { $0.isHis ? "you" : name })
    }

    /// The same mark folded or open: a check once closed, else its state's colour.
    private var stateMark: some View {
        Image(systemName: closed ? "checkmark.circle.fill" : "circle.fill")
            .font(closed ? .caption : .system(size: 8))
            .foregroundStyle(closed ? Theme.doneText : stateColor)
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var stateText: some View {
        // A watched thread wears the eye beside its state, in its own group and in Watching.
        let group = (watched ? Text("\(Image(systemName: "eye.fill")) \(Text(verbatim: OrgThreadTriage.tagLabel(t, inView: inView, now: now, doneKinds: doneKinds)))") : Text(OrgThreadTriage.tagLabel(t, inView: inView, now: now, doneKinds: doneKinds)))
            .font(.caption.weight(.semibold))
            .foregroundStyle(t.state == "needs" && !closed ? Theme.needsText : .secondary)
        if let w = ackChoseWord {
            // Greyed by his choice, drawn as at it: never "Needs you" for a decision he answered. The
            // word takes the group word's room, so nothing beside it wraps again (web ThreadState.tsx).
            group.hidden()
                .overlay(alignment: .leading) {
                    Text(OrgAckStay.stateWord(w))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .fixedSize()
                        .accessibilityIdentifier("org.thread.state.stay")
                }
        } else {
            group
        }
    }

    @ViewBuilder
    private var headerButtons: some View {
        if folds(keysBelow ? cardStatus : nil) {
            Button { withAnimation(.snappy) { opened = false } } label: {
                Image(systemName: "chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 36, height: 28)
                    .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Fold this thread")
            .accessibilityIdentifier("org.thread.fold")
        }
    }

    /// The group's dot, as the web's GROUP_DOT (thread-badge.ts): only Needs you asks for him.
    private var stateColor: Color {
        if closed { return .secondary }
        var g = OrgThreadModel.group(t, inView: inView, now: now, doneKinds: doneKinds)
        // Kept for him for a reply he has not read: the dot of where its work stands, as its word.
        if g == .read, let s = t.stands.flatMap(OrgThreadModel.Group.init(rawValue:)), s == .working || s == .waiting { g = s }
        switch g {
        case .needs: return Theme.danger
        case .working: return Theme.success
        default: return .secondary
        }
    }

    private var timeAgo: String {
        guard let d = WalnutTask.parseISO(OrgThreadModel.shownAt(t)) else { return "" }
        return RelativeTime.short(date: d, relativeTo: now)
    }

    static let chipGap: CGFloat = 6
    /// A card with more tasks than these shows their count, not their names.
    static let chipsShown = 2

    /// A task a holding row says has his question: its title and whether it reads Working now.
    func handedTask(_ id: String) -> (title: String, working: Bool)? {
        tasks.taskRows.row(id).map {
            (AskProjectName.displayTitle($0.title, project: $0.project, orgRole: $0.orgRole), TeamStatusModel.state(of: $0) == .working)
        }
    }

    /// The tasks its words do not name. A task a handed-on row names is named there, once (web OrgThreads.tsx).
    var taskIDs: [String] {
        let named = OrgThreadModel.namedTasks(in: t.reply).union(entries?.holding.flatMap { $0.answer?.handedTo ?? [] } ?? [])
            .union((boxes.map { $0.open + $0.earlier } ?? []).flatMap { $0.handedTo ?? [] })
        return (t.tasks ?? []).filter { !named.contains($0) }
    }

    @ViewBuilder
    private var chips: some View {
        let ids = taskIDs
        // More than a line of them stood between the last answer and its field with no word of what they
        // are (2026-12-25, seven on one card): their count, which opens them.
        if ids.count > Self.chipsShown {
            Button {
                list?.hold(card: row)
                withAnimation(.snappy) { chipsOpen.toggle() }
            } label: {
                Label("\(ids.count) tasks", systemImage: chipsOpen ? "chevron.down" : "chevron.right")
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryOnCard)
                    .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(ids.count) tasks work on this")
            .accessibilityValue(chipsOpen ? "Shown" : "Hidden")
            .accessibilityIdentifier("org.thread.tasks")
        }
        if !ids.isEmpty, chipsOpen || ids.count <= Self.chipsShown {
            let titles = ids.map { id in
                tasks.taskRows.row(id).map {
                    AskProjectName.displayTitle($0.title, project: $0.project, orgRole: $0.orgRole)
                } ?? id
            }
            OrgChipFlow(spacing: Self.chipGap) {
                ForEach(ids, id: \.self) { id in
                    let task = tasks.taskRows.row(id)
                    let title = task.map { AskProjectName.displayTitle($0.title, project: $0.project, orgRole: $0.orgRole) } ?? id
                    // Two chips with one title say their state, so they can be told apart.
                    let twin = titles.filter { $0 == title }.count > 1
                    Button { onOpenTask(TaskOpenTarget(id: id, title: title)) } label: {
                        HStack(spacing: 5) {
                            if let task { Circle().fill(UserStatePill.color(TeamStatusModel.state(of: task))).frame(width: 7, height: 7) }
                            Text(title).lineLimit(1)
                            if twin, let task {
                                Text("· \(TeamStatusModel.state(of: task).label)").foregroundStyle(.secondary).fixedSize()
                            }
                        }
                        .font(.footnote)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color(uiColor: .tertiarySystemFill), in: Capsule())
                        .walnutTouchTarget()
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("org.thread.task")
                }
            }
            // The chips wrap 6 pt apart: each touch reaches half the gap toward its neighbour.
            .walnutTouchRoom(.gaps(horizontal: Self.chipGap, vertical: Self.chipGap))
        }
    }

    /// `atEnd`: the second toggle under a long open conversation (its own id, so the two are told apart).
    @ViewBuilder
    private func conversationToggle(atEnd: Bool = false) -> some View {
        let count = OrgThreadModel.numbers(t).count + (t.opener == nil ? 0 : 1)
        if count > 0 {
            Button {
                withAnimation(.snappy) { conversation.toggle() }
                // Opened: its newest message comes into view (OrgThreadOpenAtNewest.swift).
                if conversation { conversationOpened?.opened(t.id) }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: conversation ? "chevron.down" : "chevron.right")
                        .font(.caption2.weight(.semibold))
                    Text(conversation ? "Hide the conversation" : "Conversation · \(count) \(count == 1 ? "message" : "messages")")
                }
                .font(.footnote)
                .foregroundStyle(Theme.tint)
                .frame(minHeight: 32)
                // 10 pt from the card's other lines, which keep to their frames (the chips reach 3).
                .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(atEnd ? "org.thread.conversation.end" : "org.thread.conversation")
        }
    }

    private var waitsOnHim: Bool { reads.waitsOnHim }
    private var choices: [OrgThread.Option] { reads.choices }
    /// The choices one tap answered: off until they change, so a second tap never answers twice.
    private var choicesKey: String { t.id + "|" + (t.options ?? []).map { "\($0.id)=\($0.label)" }.joined(separator: "|") }

    /// The option goes with the words in whichever box answers this decision, by that box's own send.
    private func pick(_ o: OrgThread.Option) {
        let card = followUpKey, owed = othersWait, choices = choicesKey
        answerFields.press(decisionDrafts) { words, images, draft in
            // One send at a time for the card, whichever of its boxes it leaves from.
            guard OrgThreadFollowUpSends.shared.begin(card, from: draft) else { return false }
            defer { OrgThreadFollowUpSends.shared.end(card) }
            pickedKey = choices
            pickedId = o.id
            sentWords = ComposerRefs.inline(words).body
            sentLine = OrgKeysBelow.sentLine(fieldLine)
            let ok = await onPick(.init(label: o.label, words: words, images: images, owed: owed, draftKey: draft))
            // Not sent: he can press again.
            if !ok { pickedKey = nil }
            return ok
        }
    }
    /// The drafts whose words answer the open decision now: the card's own field, and the decision's Reply.
    private var decisionDrafts: [String] {
        OrgKeysBelow.decisionDrafts(card: followUpKey, field: fieldTarget, decision: boxes?.decision, open: decisionLock)
    }

    @ViewBuilder
    private var optionButtons: some View {
        if waitsOnHim, canFollowUp, !choices.isEmpty {
            VStack(alignment: .leading, spacing: OrgOptionButtons.gap) {
                OrgOptionButtons(choices: choices, answered: choicesStay ? choseWhereChoices : nil, picked: pickedId,
                                 disabled: busy || pickedKey == choicesKey, onPick: pick)
                if let ownDecisionAck { OrgDecisionAckKey(keys: ownDecisionAck, answered: choiceHeld, disabled: busy) }
            }
        }
    }

    /// Its keys: Reopen on a closed card (grey), else Acknowledge, the card's one accent key, on a
    /// card that asks no choice. From XXXL up a key takes the whole line, so no label is squeezed
    /// into its letters.
    @ViewBuilder
    var keys: some View {
        let wide = OrgThreadCardLayout.actionsStack(typeSize)
        if t.closed != nil, let into = t.mergedInto {
            // A merged record: where his words went, and the Undo that makes it a thread again.
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("Merged into \u{201C}\(into.title ?? all.first { $0.id == into.id }?.title ?? "another thread")\u{201D}\(into.by.map { $0 == "human" ? " by you" : " by \(name)" } ?? "")")
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("org.thread.mergedInto")
                if let c = OrgThreadUndoable.merged(t, undone: undoneChange) { OrgThreadChangeUndo(change: c, busy: busy, dot: false, onUndo: onUndoChange) }
            }
            .font(.footnote)
        } else if let c = t.closed {
            // Who closed it stands once: over its replies, where the lighter card says why.
            let who = OrgLight.inForce(ServerClientSettings.shared.isOn) && OrgLightCard.closedWhy(t) != nil ? "" : "\(c.how == "acked" ? OrgThreadModel.Group.done.label : "Dropped")\(c.by == "human" ? "" : " by \(name)") "
            HStack {
                Text(who + (WalnutTask.parseISO(c.at).map { RelativeTime.short(date: $0, relativeTo: now) } ?? ""))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Spacer()
                Button { onEdit(.reopen) } label: { actionLabel("Reopen", fullWidth: false) }
                    .buttonStyle(.walnut(.secondary, size: .small))
                    .disabled(busy)
                    .accessibilityIdentifier("org.thread.reopen")
            }
        } else if let ownDecisionAck, !drawsChoices {
            OrgDecisionAckKey(keys: ownDecisionAck, word: false, answered: choiceHeld, disabled: busy)
        } else if let cardAck {
            // Acknowledged already: the AI places it (server thread-known.ts), no second button; a card on
            // its way has Follow up alone. Several answers read at once ("Acknowledge all · N"), a held
            // question keeps the card open; a done thread's key is the quiet one (web OrgThreads.tsx); boxed, one plain key.
            let quiet = OrgThreadDoneKind.finished(t, doneKinds)
            if let cardAck = OrgHadOnScreen.shared.had(of: cardAck, on: t.id) {
                Button { OrgThreadsPerf.tapped(); (onCardAck ?? onEdit)(cardAck.edit) } label: { actionLabel(boxes != nil ? "Acknowledge" : cardAck.label, fullWidth: wide) }
                    .buttonStyle(.walnut(quiet ? .secondary : .primary, size: .small, fullWidth: wide))
                    .disabled(busy)
                    .accessibilityIdentifier("org.thread.ack")
            }
        }
    }

    /// The card's own Acknowledge, for words no conversation of it can read by itself.
    private var cardAck: OrgThreadEntries.CardAck? { reads.cardAckDrawn(boxes, entries: entries) }

    /// The keys at the bottom: under the card's field, its key at the left and its tools at the right;
    /// on two lines when one is too narrow.
    @ViewBuilder
    private var lastRow: some View {
        if closed {
            keys
        } else if OrgThreadCardLayout.actionsStack(typeSize) {
            VStack(alignment: .leading, spacing: 8) { cardKeys(wide: true); tools }
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { cardKeys(wide: false).fixedSize(); tools }
                VStack(alignment: .leading, spacing: 4) { cardKeys(wide: false); tools }
            }
            // "2 replies" can take two lines where "1 reply" takes one: a press never pulls up what is under it.
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { lastRowKept = max(lastRowKept, $0) }
            .frame(minHeight: lastRowKept, alignment: .top)
        }
    }

    @ViewBuilder
    private func cardKeys(wide: Bool) -> some View {
        keys
        OrgAckAllKey(thread: t.id, boxes: boxes, served: t.status5?.boxes, writing: live.flatMap { l in boxes.flatMap { OrgCardStream.liveBox(open: $0.open, his: l.his)?.key } }, closed: closed, greyed: ackStayedBoxes, busy: busy, fullWidth: wide) { seen in
            // Beside an open decision they grey each in its place, never the card whole.
            (waitsOnHim ? onEdit : onCardAck ?? onEdit)(.ackAnswers(seen))
        }
    }

    /// The last line of an open card: Snooze and the watch eye, quiet, at the right (under the box).
    @ViewBuilder
    private var tools: some View {
        if !closed {
            HStack(spacing: 4) {
                if busy { ProgressView().controlSize(.small) }
                Spacer(minLength: 0)
                snoozeMenu
                watchButton
                ArtifactCardMenu(thread: t)
            }
            .disabled(busy)
        }
    }

    private var watchButton: some View {
        Button { onEdit(.watch(!watched)) } label: {
            // Blue while it watches: the accent of a selected thing, on the family's quiet tool.
            Image(systemName: watched ? "eye.fill" : "eye")
                .foregroundStyle(watched ? Theme.tint : Theme.secondaryOnCard)
        }
        .buttonStyle(.walnut(.tool, size: .small))
        // 4 pt right of Snooze, which is wide and keeps to its frame: the rest of 44 pt on the right.
        .walnutTouchRoom(WalnutTouchRoom(leading: 4))
        .accessibilityLabel(watched ? "Stop watching" : "Watch")
        .accessibilityIdentifier("org.thread.watch")
    }

    /// An action's label: on one line, its word whole (`OrgThreadCardLayout.actionLabel`).
    private func actionLabel(_ text: String, fullWidth: Bool) -> some View {
        Text(text)
            .lineLimit(OrgThreadCardLayout.actionLabelLines)
            .minimumScaleFactor(OrgThreadCardLayout.actionLabelMinScale)
            .fixedSize(horizontal: !fullWidth, vertical: false)
            .frame(maxWidth: fullWidth ? .infinity : nil)
    }

    /// The Follow up box, always shown on an open card, so replying takes no extra tap to
    /// reveal it: the shared reply box with `@`, `/`, pictures and
    /// the mic, its own draft per thread, never focused by itself (a page shows many). One send
    /// per thread at a time, across the boxes that show it (`OrgThreadFollowUpSends`).
    var followUpScope: ComposerSuggestController.Scope {
        .init(selfTaskId: nodeTaskId, commands: nodeSessionId != nil,
              commandsCwd: nodeSessionPlace.cwd, commandsHost: nodeSessionPlace.host)
    }

    /// The Follow up box's placeholder: whole on an iPhone at the default text size.
    static let followUpPlaceholder = "Follow up\u{2026}"

    /// Each live box draws its own Follow up field (threads_box_input), and the card none of its own.
    private var boxFieldsOn: Bool {
        !keysBelow && canFollowUp && OrgThreadBoxes.drawsBoxFields(t, boxes: boxes, on: ServerClientSettings.shared.isOn(OrgThreadBoxes.boxInputID))
    }

    /// One live box's own Follow up field: slim, its own draft (the card's one field's words carried
    /// into the newest box once), named by the question it follows; greyed with its box or card it
    /// stays drawn, greyed and inert, so the card keeps its height. A send names the box.
    private func boxField(_ b: OrgThreadBoxes.Box, greyed: Bool, focus: Int, send: @escaping (OrgThreadBoxSend) -> Void, newest: Bool) -> AnyView {
        let key = OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: b.key)
        let card = followUpKey
        return AnyView(
            ReplyBox(
                placeholder: Self.followUpPlaceholder, draftKey: key, idPrefix: "org.thread.boxFollowUp.\(t.id).\(b.key)",
                scope: followUpScope,
                fieldLabel: OrgThreadBoxes.fieldLabel(b),
                voiceBox: "thread-box-follow-up",
                draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
                // One send per card at a time, from whichever box: the card's read and its state are
                // one (the store's prediction is per thread).
                busy: OrgThreadFollowUpSends.shared.inFlight.contains(card),
                failureNote: "Not sent. Your words and pictures are still here.",
                requiresWords: false,
                letsGo: greyed, slim: true, inert: greyed,
                failureWords: boxRefusals[b.key], focusRequest: focus, drew: { t.drawn_to }
            ) { text, images in
                guard let ref = OrgThreadBoxes.ref(b), OrgThreadFollowUpSends.shared.begin(card, from: key) else { return false }
                defer { OrgThreadFollowUpSends.shared.end(card) }
                boxRefusals[b.key] = nil
                send(.started)
                let outcome = await onBoxFollowUp(ref, key, text, images)
                if case .notSent(let words) = outcome {
                    boxRefusals[b.key] = words
                    send(.notRead)
                    return false
                }
                // Held by the companion: nothing is read yet, so no new box takes the focus.
                send(outcome == .taken ? .taken : .notRead)
                return true
            }
            // Never the words of a card send still on its way: they would show as unsent (a second Send, a second message).
            .onAppear { if newest, !OrgThreadFollowUpSends.shared.inFlight.contains(card) { OrgThreadFollowUpDraft.carry(card: card, into: key) } }
            .opacity(greyed ? 0.55 : 1)
            .allowsHitTesting(!greyed)
            .disabled(greyed)
            .accessibilityHidden(greyed)
        )
    }

    /// The keys at the bottom: what each conversation's Reply does.
    private var boxBelow: OrgBoxBelow {
        OrgBoxBelow(
            closed: closed,
            draftKey: { OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: $0.key) },
            holds: { b, on in
                let draft = OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: b.key)
                let began = b.kind == .decision ? asksStill ?? decisionLock.map(OrgThreadFollowUpDraft.afterChoice) ?? b.key : b.key
                OrgThreadFollowUpDraft.setLock(on ? OrgThreadFollowUpDraft.lock(card: draft) ?? began : nil, card: draft)
            },
            cardTakes: { b in
                // The card's own field answers its decision, or files under this very conversation.
                guard !closed, !ackStayed, !choiceHeld else { return false }
                switch fieldTarget {
                case .decision: guard b.kind == .decision else { return false }
                case .conversation(let to, _): guard to.key == b.key, b.kind != .decision else { return false }
                case .card: return false
                }
                // Held for it from this press, before his first word.
                fieldLock = fieldLock ?? newLock
                fieldFocus += 1
                return true
            },
            field: { b, readsNothing, ask, send in replyField(b, readsNothing: readsNothing, ask: ask, send: send) },
            canReply: canFollowUp, cardField: cardFieldBox)
    }

    /// The conversation the card's own field stands for with nothing typed in it, whatever he acknowledged since:
    /// an Acknowledge never brings another field in under his finger. Nil beside an open decision, which it answers.
    private var cardFieldBox: String? {
        guard canFollowUp, !closed, !boxFieldsOn, ServerClientSettings.shared.isOn(OrgThreadBoxes.boxInputID),
              case .conversation(let b, _) = OrgKeysBelow.fieldTarget(boxes, open: decisionLock, lock: nil, greyed: []) else { return nil }
        return b.key
    }

    /// Where the words in the card's own field go now, and what they would be fixed on if begun now.
    private var fieldTarget: OrgKeysBelow.FieldTarget {
        guard keysBelow, ServerClientSettings.shared.isOn(OrgThreadBoxes.boxInputID) else { return waitsOnHim ? .decision : .card }
        return OrgKeysBelow.fieldTarget(boxes, open: decisionLock, lock: fieldLock, greyed: ackStayedBoxes)
    }
    var decisionLock: String? { reads.decisionLock }
    /// The decision that waits for him, for a Reply under it: none once he chose, though the list still says it is open (his Mac
    /// away, it says so till the Mac is back): his words then are a reply like any other, never a second answer.
    private var asksStill: String? { ackStayed || choiceHeld ? nil : decisionLock }
    private var newLock: String {
        if case .conversation(let b, _) = OrgKeysBelow.fieldTarget(boxes, open: decisionLock, lock: nil, greyed: []) { return b.key }
        return decisionLock ?? "card"
    }
    /// Fixed as his words begin (or came back from before), let go once the field is empty.
    private func fieldHolds(_ holds: Bool) {
        fieldLock = holds ? fieldLock ?? OrgThreadFollowUpDraft.lock(card: followUpKey) ?? newLock : nil
        OrgThreadFollowUpDraft.setLock(fieldLock, card: followUpKey)
    }
    /// The card's field holds words that were not sent with the press: they stay editable and sendable on a card
    /// that press greyed, since a locked field would strand an unsent reply until the page is reopened.
    private var keepsWords: Bool {
        keysBelow && fieldLock != nil && (sentWords ?? "").isEmpty && !OrgThreadFollowUpSends.shared.takes(followUpKey, of: followUpKey)
    }
    /// Out of a question that is over, into the field he sees; never under his fingers, nor while they are on their way.
    func rehomeAnswer() {
        guard keysBelow, canFollowUp, !closed || ComposerDrafts.shared.holds(backKeys[1]), !boxFieldsOn, !OrgThreadFollowUpSends.shared.inFlight.contains(followUpKey),
              list?.isWriting(in: t.id) != true else { return }
        OrgThreadFollowUpDraft.rehomeAnswer(card: followUpKey, open: decisionLock)
    }
    private var fieldLine: String? {
        OrgKeysBelow.fieldLine(fieldTarget, lock: fieldLock, newest: newLock, question: t.ask ?? t.title, options: !choices.isEmpty)
    }

    /// The field a Reply opens under its conversation. On a closed card the words are a plain Follow up,
    /// under the open decision its answer; everywhere else they name the conversation, never the decision.
    private func replyField(_ b: OrgThreadBoxes.Box, readsNothing: Bool, ask: OrgFieldAsk, send: @escaping (OrgThreadBoxSend) -> Void) -> AnyView {
        let card = followUpKey, draft = OrgThreadFollowUpDraft.boxKey(card: card, box: b.key)
        return AnyView(
            ReplyBox(
                placeholder: "Reply\u{2026}", draftKey: draft,
                idPrefix: "org.thread.boxReply.\(t.id).\(b.key)", scope: followUpScope,
                fieldLabel: OrgThreadBoxes.replyLabel(b), voiceBox: "thread-box-follow-up",
                draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
                busy: OrgThreadFollowUpSends.shared.inFlight.contains(card),
                failureNote: "Not sent. Your words and pictures are still here.",
                requiresWords: false, failureWords: boxRefusals[b.key], focusRequest: ask.focus, micRequest: ask.mic, onEmpty: { send(.left) }, answers: answerFields, drew: { t.drawn_to }
            ) { text, images in
                guard OrgThreadFollowUpSends.shared.begin(card, from: draft) else { return false }
                defer { OrgThreadFollowUpSends.shared.end(card) }
                let answers = OrgKeysBelow.answersDecision(open: asksStill, lock: OrgThreadFollowUpDraft.lock(card: draft))
                if closed || answers {
                    let ok = await onFollowUp(text, images, answers ? DecisionAnswer(owed: othersWait) : nil, draft)
                    if ok { send(.taken) }
                    return ok
                }
                return await sendToBox(b, ref: OrgKeysBelow.replyRef(b, reads: !readsNothing), from: draft, text: text, images: images, send: send)
            })
    }

    /// Sends his words to conversation `b` from the field that keeps them under `draftKey` (the caller holds the
    /// card's one send); true once they left the field.
    private func sendToBox(_ b: OrgThreadBoxes.Box, ref: OrgThreadBoxes.Ref, from draftKey: String, text: String, images: [SelectedImage],
                           send: (OrgThreadBoxSend) -> Void = { _ in }) async -> Bool {
        boxRefusals[b.key] = nil
        if ref.at != nil { send(.started) }
        let outcome = await onBoxFollowUp(ref, draftKey, text, images)
        if case .notSent(let words) = outcome {
            boxRefusals[b.key] = words
            send(.notRead)
            return false
        }
        if outcome != .taken { send(.notRead) }
        send(.taken)
        return true
    }

    private var followUpBox: some View {
        let key = followUpKey, held = ackStayed || choiceHeld
        let target: OrgThreadBoxes.Box? = if case .conversation(let b, _) = fieldTarget { b } else { nil }
        // The web's words ("Follow up on this request") were cut on a 402 pt phone beside the
        // box's keys ("Follow up on this requ…", 2026-11-26): the short words fit whole.
        return ReplyBox(
            placeholder: Self.followUpPlaceholder, draftKey: key, idPrefix: OrgThreadFollowUpDraft.idPrefix(threadId: t.id),
            scope: followUpScope,
            fieldLabel: target.map(OrgThreadBoxes.fieldLabel) ?? "Follow up on \u{201C}\(t.title)\u{201D}",
            voiceBox: "thread-follow-up",
            draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
            busy: OrgThreadFollowUpSends.shared.inFlight.contains(key),
            failureNote: "Not sent. Your words and pictures are still here.",
            // A picture alone is a Follow up too.
            requiresWords: false,
            // Greyed: its own Follow up lets go of the keyboard; another card's he types in keeps it.
            letsGo: ackStayed && !keepsWords,
            failureWords: target.flatMap { boxRefusals[$0.key] }, focusRequest: fieldFocus,
            // Pressed Reply and left with no word: nothing is held for that conversation.
            onLeave: { if OrgThreadFollowUpDraft.lock(card: key) == nil { fieldLock = nil } },
            answers: answerFields,
            sent: held ? sentWords : nil,
            drew: { t.drawn_to },
            roomBelow: fieldLine == nil ? 0 : lineHeight + 8
        ) { text, images in
            guard OrgThreadFollowUpSends.shared.begin(key, from: key) else { return false }
            defer { OrgThreadFollowUpSends.shared.end(key) }
            if case .conversation(let b, let ref) = fieldTarget {
                sentWords = nil
                return await sendToBox(b, ref: ref, from: key, text: text, images: images)
            }
            // They stand on the card as his message.
            sentWords = nil
            return await onFollowUp(text, images, waitsOnHim ? DecisionAnswer(owed: othersWait) : nil, nil)
        }
        // They stood for that answer: a later press on the card shows none of them.
        .onChange(of: held) { _, held in if !held { sentWords = nil } }
    }

    /// "Snooze ▾" (or "Snoozed ▾"), the family's quiet tool as on the ask card.
    private var snoozeMenu: some View {
        Menu {
            snoozeChoices
            if snoozed {
                Divider()
                Button("Unsnooze") { onEdit(.snooze("")) }
            }
        } label: {
            WalnutMenuLabel(title: snoozed ? OrgStatusWords.snoozed : "Snooze")
        }
        .walnutMenuTouch()
        .buttonStyle(.walnut(.tool, size: .small))
        .accessibilityIdentifier("org.thread.snooze")
    }

    private var snoozeChoices: some View {
        ForEach(OrgThreadModel.snoozeChoices(now: now), id: \.label) { choice in
            Button(choice.label) { onEdit(.snooze(ISO8601DateFormatter().string(from: choice.until))) }
        }
    }
}

/// One answer of the node's on a card or in the conversation: who and when, his words it answers
/// (on a card), and the answer folded to a few lines with Expand.
struct OrgThreadAnswer: View {
    let exchange: OrgThreadModel.Exchange
    let name: String
    let now: Date
    var quote: Bool
    /// Folded to its opening on a card; whole inside the open conversation, which he opened to read.
    var folded = true

    var body: some View {
        let text: String
        let at: String
        let by: String
        if let o = exchange.opener {
            text = o.text; at = o.at; by = OrgThreadModel.openedThis(o, by: name)
        } else {
            text = exchange.answer.map(OrgThreadModel.answerText) ?? ""; at = exchange.answer?.at ?? ""; by = name
        }
        let shown = TimelineTurnMarker.strip(MessageAboutTag.strip(text), listHidden: ServerClientSettings.shared.listHidden)
        let source = OrgThreadModel.source(of: exchange)
        return VStack(alignment: .leading, spacing: 4) {
            Text("\(by) · \(clock(at))")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            if quote, !exchange.messages.isEmpty {
                Text(OrgThreadModel.quote(exchange))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            if folded {
                OrgFoldedMarkdown(markdown: shown, budget: 80, id: "org.thread.answer.body", source: source)
            } else {
                LetterMarkdownBody(markdown: shown)
                    .linked(from: source)
                    .markdownBodyFont(.subheadline)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("org.thread.answer.body")
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.tintSoft.opacity(exchange.known ? 0.4 : 1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.answer")
    }

    private func clock(_ at: String) -> String {
        guard let d = WalnutTask.parseISO(at) else { return "" }
        let time = d.formatted(date: .omitted, time: .shortened)
        return Calendar.current.isDate(d, inSameDayAs: now) ? time : "\(d.formatted(.dateTime.month(.abbreviated).day())), \(time)"
    }
}

/// The whole conversation of a thread, numbered: each of his messages and the answer under it.
struct OrgThreadConversation: View {
    let thread: OrgThread
    let shared: Set<String>
    let name: String
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            messages
            // Its end, for the list to bring into view when he opens it (OrgThreadOpenAtNewest.swift).
            OrgThreadConversationEnd(threadId: thread.id, space: OrgThreadsView.scrollSpace)
        }
    }

    private var messages: some View {
        let numbers = OrgThreadModel.numbers(thread)
        return VStack(alignment: .leading, spacing: 12) {
            ForEach(OrgThreadModel.exchanges(thread)) { x in
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(x.messages) { m in
                        let number = numbers[m.id]
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(number.map(String.init) ?? "")
                                .font(.caption.monospacedDigit().weight(.semibold))
                                .foregroundStyle(.secondary)
                                .frame(minWidth: 16, alignment: .trailing)
                            VStack(alignment: .leading, spacing: 2) {
                                if number != nil, m.via == "follow-up" {
                                    Text("Follow up").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                                } else if number != nil, m.via == "letter" {
                                    Text("Answering \u{201C}\(m.about ?? "a letter")\u{201D}").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                                }
                                if !m.text.isEmpty {
                                    Text(OrgDecisionAck.said(m.text))
                                        .font(.subheadline)
                                        .foregroundStyle(number == nil ? .secondary : .primary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                // Pictures render as the chat renders them (the web card does the same).
                                ForEach(Array((m.images ?? []).enumerated()), id: \.offset) { _, path in
                                    AttachmentImageView(raw: path, alt: "")
                                        .frame(maxWidth: 220, alignment: .leading)
                                        .accessibilityIdentifier("org.thread.message.image")
                                }
                                MessageReactionChips(reactions: m.reactions)
                            }
                        }
                    }
                    if x.answer != nil || x.opener != nil {
                        OrgThreadAnswer(exchange: x, name: x.messages.contains { shared.contains($0.id) } ? "\(name) · one reply to this and another thread" : name, now: now, quote: false, folded: false)
                    }
                }
            }
        }
        .accessibilityIdentifier("org.thread.messages")
    }
}

/// Where an unsent Follow up is kept: the app's composer draft store, one draft per thread, so the
/// box on a card that scrolled away, a push that opened another thread or a page left and opened
/// again gives his words and pictures back (2026-11-08 review: a push dropped a half-written
/// Follow up). Gone once the server took it.
enum OrgThreadFollowUpDraft {
    nonisolated static let prefix = "thread-follow-up:"
    /// Drafts kept for threads he left unsent, besides the one in hand. Past it they go by their key, not their age,
    /// so it stands far over what he can leave: every box of every card keeps its own.
    nonisolated static let kept = 200

    nonisolated static func key(nodeId: String, threadId: String) -> String { "\(prefix)\(nodeId)/\(threadId)" }
    /// The thread of node `nodeId` whose card, or a conversation on it, keeps its words under `key`; nil: another's.
    nonisolated static func threadId(of key: String, nodeId: String) -> String? {
        let node = "\(prefix)\(nodeId)/"
        return key.hasPrefix(node) ? String(key.dropFirst(node.count).prefix { $0 != ":" }) : nil
    }

    /// The box's identifiers on a thread's card (`<this>.input`, `<this>.send`, ...): one per
    /// thread, so each card's field and Send are told apart.
    nonisolated static func idPrefix(threadId: String) -> String { "org.thread.followUp.\(threadId)" }
}

/// The Follow ups on their way, by draft key: one at a time per thread, across boxes (a card
/// that left the screen while its send was on its way, then came back, offered Send for the same
/// words a second time).
@Observable
@MainActor
final class OrgThreadFollowUpSends {
    static let shared = OrgThreadFollowUpSends()
    private(set) var inFlight: Set<String> = []
    /// The field whose words each takes, by its draft key; none for an option pressed alone.
    private var fields: [String: String] = [:]
    init() {}

    /// False when one is already on its way for `key`.
    func begin(_ key: String, from field: String?) -> Bool {
        guard inFlight.insert(key).inserted else { return false }
        fields[key] = field
        return true
    }
    func end(_ key: String) { inFlight.remove(key); fields[key] = nil }
    /// Waits till nothing is on its way for `key`, then takes it, for a send that comes from no field.
    func turn(_ key: String) async { while !begin(key, from: nil) { try? await Task.sleep(for: .milliseconds(200)) } }
    /// The words of `field` are on their way, not only an answer from elsewhere on its card `key`.
    func takes(_ field: String, of key: String) -> Bool { inFlight.contains(key) && fields[key] == field }
}

/// Chips that wrap onto the next line instead of running off the screen.
/// Measuring and placing break lines with ONE rule (`lines`) at the width the measure was
/// given: placing at a bounds width a fraction of a point narrower once broke a third line the
/// measure never counted, and that line sat on the team rows below it (2026-11-06, r9).
struct OrgChipFlow: Layout {
    var spacing: CGFloat = 6

    /// The chips' indices per line at `width`, a line taking a chip while it fits within half a point.
    static func lines(_ sizes: [CGSize], width: CGFloat, spacing: CGFloat) -> [[Int]] {
        var out: [[Int]] = []
        var x: CGFloat = 0
        for (i, size) in sizes.enumerated() {
            if !out.isEmpty, x > 0, x + size.width > width + 0.5 {
                out.append([i]); x = size.width + spacing
            } else {
                if out.isEmpty { out.append([]) }
                out[out.count - 1].append(i); x += size.width + spacing
            }
        }
        return out
    }

    /// The block's height: every line's tallest chip, with `spacing` between lines.
    static func height(_ sizes: [CGSize], lines: [[Int]], spacing: CGFloat) -> CGFloat {
        let rows = lines.map { $0.map { sizes[$0].height }.max() ?? 0 }
        return rows.reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
    }

    struct Cache { var width: CGFloat? = nil }

    func makeCache(subviews: Subviews) -> Cache { Cache() }

    private func sizes(_ subviews: Subviews, width: CGFloat) -> [CGSize] {
        subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        let width = proposal.width ?? .infinity
        let sizes = sizes(subviews, width: width)
        let lines = Self.lines(sizes, width: width, spacing: spacing)
        // Typed in steps: as one expression it took the compiler past its time limit on CI.
        let lineWidths: [CGFloat] = lines.map { (line: [Int]) -> CGFloat in
            let chips: CGFloat = line.map { sizes[$0].width }.reduce(0, +)
            let gaps: CGFloat = spacing * CGFloat(max(0, line.count - 1))
            return chips + gaps
        }
        let widest: CGFloat = lineWidths.max() ?? 0
        if width.isFinite { cache.width = width }
        return CGSize(width: width.isFinite ? width : widest, height: Self.height(sizes, lines: lines, spacing: spacing))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        // The width the block was measured at, so its lines are the ones its height counted.
        let width = max(bounds.width, proposal.width ?? cache.width ?? bounds.width)
        let sizes = sizes(subviews, width: width)
        var y = bounds.minY
        for line in Self.lines(sizes, width: width, spacing: spacing) {
            var x = bounds.minX
            let rowHeight = line.map { sizes[$0].height }.max() ?? 0
            for i in line {
                subviews[i].place(at: CGPoint(x: x, y: y),
                                  proposal: ProposedViewSize(width: min(sizes[i].width, width), height: sizes[i].height))
                x += sizes[i].width + spacing
            }
            y += rowHeight + spacing
        }
    }
}

/// Markdown folded to its opening paragraphs, with Expand / Collapse under it when there is
/// more (`OrgThreadModel.preview`). Folded by its text, never by a measured height: a table
/// inside a height-measured fold re-laid itself out forever (2026-11-04, a VP's 46 answers
/// with tables froze the page). A link or a task pill inside keeps its own tap.
struct OrgFoldedMarkdown: View {
    let markdown: String
    let budget: Int
    let id: String
    /// Who wrote this text: a path in it opens on that machine, never by guess.
    var source: LinkSource = .unknown
    @State private var whole = false

    var body: some View {
        let preview = OrgThreadModel.preview(markdown, budget: budget)
        VStack(alignment: .leading, spacing: 4) {
            LetterMarkdownBody(markdown: whole || preview == nil ? markdown : preview!)
                .linked(from: source)
                .markdownBodyFont(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(id)
            if preview != nil { FoldToggle(whole: $whole, id: id) }
        }
    }
}

/// Expand / Collapse under text folded by its length (`OrgThreadModel.preview`): a thread's
/// answer, an ask's why on a task row.
struct FoldToggle: View {
    @Binding var whole: Bool
    let id: String
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgFeedRow) private var row

    var body: some View {
        Button {
            OrgThreadsPerf.tapped()
            // Folded again from its end, the card under it stays where it is.
            if !whole { list?.hold(card: row) }
            withAnimation(.snappy) { whole.toggle() }
        } label: {
            HStack(spacing: 3) {
                Image(systemName: whole ? "chevron.up" : "chevron.down").font(.caption2.weight(.bold))
                Text(whole ? "Collapse" : "Expand")
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.tint)
            .frame(minHeight: 32)
            // 4 pt under the text it folds, whose links keep to their frames.
            .walnutTouchTarget(WalnutTouchRoom(top: 4))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("\(id).expand")
    }
}
