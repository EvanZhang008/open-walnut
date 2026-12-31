import SwiftUI

/// The letter reader: header, one-click decision buttons, the document body,
/// the thread, and a reply box.
///
/// Two rules the design leans on. First, the body is rendered, never
/// paraphrased: HTML goes through the locked-down `LetterHTMLBody`, markdown
/// through `LetterMarkdownBody` (the app's `MarkdownView` plus the same
/// no-remote-subresource rule), so a letter reads the same here as in the
/// console and neither format can phone home. Second, an answer is recorded
/// before it is delivered — a 200
/// always means "on record", and the delivery line says how far it got toward
/// the agent, so the human is never left guessing whether their decision stuck.
struct LetterReaderView: View {
    let letterId: String

    @Environment(InboxStore.self) private var inbox
    @Environment(TasksStore.self) private var tasks
    /// Another tab is in front (`MainTabView`): the reply box is off screen.
    @Environment(\.composerCovered) private var tabHidden

    @State private var letter: Letter?
    @State private var loadError: String?
    @State private var loading = false
    /// Free-text note attached to a decision ("option B, after the tests pass").
    private var decisionNote: String {
        get { replies.draft(for: LetterReplyStore.noteKey(letterId)) }
        nonmutating set { replies.setDraft(newValue, for: LetterReplyStore.noteKey(letterId)) }
    }
    /// Pictures going with the choice, beside the note (`ReplyPictures`).
    private var decisionPictures: [SelectedImage] {
        get { replies.images(for: LetterReplyStore.noteKey(letterId)) }
        nonmutating set { replies.setImages(newValue, for: LetterReplyStore.noteKey(letterId)) }
    }
    private var noteDraft: Binding<String> { Binding(get: { decisionNote }, set: { decisionNote = $0 }) }
    private var notePictures: Binding<[SelectedImage]> { Binding(get: { decisionPictures }, set: { decisionPictures = $0 }) }
    @State private var decisionPictureNotice: String?
    @State private var replyPictureNotice: String?
    @State private var busyActionId: String?
    /// The decision card folded by its X to one line: the letter still asks, and its options open
    /// again with a tap (the note and pictures kept).
    @State private var decisionFolded = false
    /// The answered card's X: the record went from this page; the answer stands.
    @State private var answeredClosed = false
    /// A problem that belongs to no single reply (a decision the server refused),
    /// shown non-blocking under the thread. A reply's own outcome is on its
    /// status line instead (`LetterReplyStatus`).
    @State private var deliveryNote: String?
    /// Drafts and replies on their way live in the app-wide store, so leaving the
    /// letter can never lose them.
    private let replies = LetterReplyStore.shared
    @State private var replyField = LetterReplyFieldController()
    @State private var replyFocused = false
    /// The reply's `@` (a task or a session) and `/` (the asking session's commands) lists,
    /// the same as every composer's (`ComposerSuggestController`).
    @State private var suggest = ComposerSuggestController()
    /// True from the Send tap until the reply is handed to the store: the commit
    /// step waits on the input session, and a second tap in that window is the
    /// same send.
    @State private var committingSend = false
    /// Walnut's own speech-to-text, the one the chat composer uses.
    @State private var voice = VoiceRecorder()
    /// The reply's Send waits for words still being spoken or transcribed into
    /// the reply box (`DictationSendGate`). The decision note is not under it:
    /// its choices are held while it records.
    @State private var sendGate = DictationSendGate()
    /// The decision note's own recorder, a separate box from the reply: its
    /// takes are stamped with their own surface, so neither box's words ever
    /// land in the other.
    @State private var decisionVoice = VoiceRecorder()
    /// The decision note has the keyboard: the document scroll keeps the note's
    /// whole box above the reply bar while it does (`DecisionNoteReveal`).
    @FocusState private var decisionNoteFocused: Bool
    /// The note box's bottom and the document's visible bottom, on screen.
    @State private var decisionGeometry = DecisionNoteGeometry()
    /// The session a status line opened.
    @State private var openedSession: WalnutSession?
    @State private var openedTask: TaskOpenTarget?
    /// Sessions a status line names that the tasks store does not hold, looked
    /// up by id: found ones open, the rest make the line plain text, so a tap
    /// never ends in "couldn't open that session".
    @State private var lookedUpSessions: [String: WalnutSession] = [:]
    @State private var unopenableSessions: Set<String> = []
    /// Bumped by each Send (and a Retry of the newest reply): the letter scrolls
    /// that reply into view wherever the reader was.
    @State private var followTick = 0
    /// A take's words landed in the reply: the box comes into view again (the
    /// field kept its focus, so `replyFocused` does not change and say so).
    @State private var insertTick = 0
    /// From a Send at the accessibility sizes until its keyboard is asked to
    /// leave (see `handOver`); the letter's scroll for that Send waits for it.
    @State private var keyboardLeavesAfterSend = false
    /// The page's visible height (between the navigation bar and the reply box)
    /// and the letter's own height: together they size the conversation box.
    @State private var pageVisibleHeight: CGFloat = 0
    @State private var documentContentHeight: CGFloat = 0
    /// The reply box's height: with the page's, the height the reply field's cap is taken from.
    @State private var composerHeight: CGFloat = 0
    @State private var draftGrowth = DraftGrowthFollow()
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// The one re-read a thread signal started; a newer signal replaces it.
    @State private var threadReread: Task<Void, Never>?
    /// Which of the overlapping reads (open, pull, thread signals) is newest.
    @State private var reads = ReadOrder()
    /// Read only to state the navigation bar's appearance (`toolbarColorScheme`).
    @Environment(\.colorScheme) private var colorScheme

    /// The reader's title: the letter's kind until it is answered, then the same
    /// "Answered" or "Replied" the inbox row shows. "Action needed" over a letter whose action
    /// was already taken told the reader to do something already done.
    static func title(for letter: Letter?) -> String {
        guard let letter else { return "Letter" }
        return letter.endedWord ?? letter.kind.label
    }

    var body: some View {
        panes
        // A reply on record whose delivery is still running: re-read the letter
        // until the outcome is in, so "Sending" turns into what happened.
        .modifier(LetterDeliveryWatch(
            waitingKey: deliveryWaitKey,
            lateKey: deliveryLateKey,
            reload: { await load(markingRead: false) },
            giveUp: { replies.markDeliveryUnconfirmed(letterId: letterId, entries: turnsAwaitingDelivery) }
        ))
        // The agent answers in the thread while the letter is open, and nothing pushes
        // letter changes to the app. Re-read on the two signals the app does get, never
        // on a timer: the session that wrote the letter changed state (its turn is where
        // the reply is written), or the inbox list already holds more of this thread
        // (App Store gate, 2026-10-05: a reply showed only after a reopen).
        .onChange(of: senderSessionKey) { old, new in
            if LetterLiveThread.sessionChangeRereads(old: old, new: new) { rereadThread("session") }
        }
        .onChange(of: inbox.letter(id: letterId)?.threadEntries.count) { _, count in
            if LetterLiveThread.storeRowRereads(storeCount: count, readerCount: letter?.threadEntries.count) {
                rereadThread("inbox-row")
            }
        }
        .onChange(of: inbox.itemAccess[letterId]?.servedFrom) { _, _ in
            InboxItemStore.shared.setAccess(letterId: letterId, response: inbox.itemAccess[letterId])
        }
        .navigationTitle(Self.title(for: letter))
        .navigationBarTitleDisplayMode(.inline)
        // The letter's lines read through the inline title on iOS 26, as the inbox
        // list's did: the page runs up behind the bar, and the bar's colour scheme
        // is stated.
        .barPage(Color(uiColor: .systemBackground))
        .toolbarColorScheme(colorScheme, for: .navigationBar)
        .toolbar { toolbarButtons }
        .safeAreaInset(edge: .bottom) {
            composer
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerHeight = $0 }
                // A docked preview's seat sits above the reply box, never on its Send.
                .previewDockFloor(key: "letter-reply:\(letterId)")
                // Under a session it opened, or on a tab out of sight, the reply
                // box is off screen and leaves the send gate (`composerCovered`).
                .environment(\.composerCovered, tabHidden || openedSession != nil)
        }
        .navigationDestination(item: $openedSession) { session in
            SessionConversationView(session: session)
        }
        .panel(item: $openedTask) { destination in
            TaskSessionSheet(target: destination)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .freezeScreen("inbox-letter")
        .task { await load() }
        .task(id: sessionsToLookUp) { await lookUpSessions(sessionsToLookUp) }
        .onAppear { attachVoice() }
        // The note joins the reply, and what found no room there joins the next one once that reply went.
        // His Acknowledge that waited, also one pressed before Walnut ended, was answered.
        .onChange(of: OrgDecisionAcks.shared.waiting[OrgDecisionAck.letterKey(letterId)] != nil) { _, waits in
            if !waits { Task { await load(markingRead: false) } }
        }
        .onChange(of: noteLeft) { _, left in if left { replies.joinNote(letterId) } }
        .onChange(of: noteLeft && !replyHolds) { _, free in if free { replies.joinNote(letterId) } }
        .onDisappear {
            threadReread?.cancel()
            // Opening a reply's session pushes over the reader, which stays in the
            // stack: its streamed document must still be on disk on the way back.
            if openedSession == nil { LetterBodyDownload.clearCache(owner: letterId) }
            // Same rule as the chat composer: a view the user left must not keep
            // the mic open. The take is PRESERVED, never deleted, and comes back
            // as the saved-recording row.
            if voice.state == .recording { voice.preserveAndStop(reason: "view-dismissed") }
        }
    }

    // MARK: - The page and its conversation box

    /// One page scroll: the letter, and once it has a thread, the conversation
    /// in a box under it (`LetterConversationBox`). The box scrolls on its own
    /// and opens at its newest turn; scrolled to the end of the page, it fills
    /// the screen between the navigation bar and the reply box. A short letter
    /// and its box share one screen, so nothing needs scrolling.
    ///
    /// Until 2026-10-26 two panes split by a bar shared the screen, which looked
    /// poor, and before that one scroll held both, which put a long
    /// document between the reader and the newest reply (2026-10-25).
    @ViewBuilder
    private var panes: some View {
        let boxed = letter.map(hasThread) ?? false
        ScrollViewReader { page in
            ScrollView {
                // One structure either way, so the document is never rebuilt (its
                // place and its rendered body kept) when the first reply adds the box.
                VStack(spacing: 0) {
                    VStack(alignment: .leading, spacing: 14) {
                        if let letter {
                            documentContent(letter)
                            if !boxed, let note = deliveryNote { deliveryLine(note) }
                        } else if loading {
                            ProgressView("Opening…").controlSize(.large)
                                .frame(maxWidth: .infinity, minHeight: 200)
                        } else if let loadError {
                            ContentUnavailableView {
                                Label("Could not open this letter", systemImage: "envelope.badge.shield.half.filled")
                            } description: {
                                Text(loadError)
                            } actions: {
                                Button("Try again") { Task { await load() } }
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, boxed ? 16 : 24)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { documentContentHeight = $0 }
                    if let letter, boxed {
                        conversationBox(letter)
                            .id(Self.boxId)
                    }
                }
            }
            // The page's frame is what shows: it starts under the navigation bar
            // and ends at the reply box (and the keyboard). Its safe-area insets,
            // and the scroll geometry's content insets, still report the bar and
            // the reply box: taking them off again made the box half the screen
            // (611pt of page, a 348pt box).
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { pageVisibleHeight = $0 }
            // Dragging the letter down puts the keyboard away, as in a chat.
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await refresh() }
            // Where the document's visible part ends: above the reply bar
            // and the keyboard.
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.frame(in: .global).maxY - proxy.safeAreaInsets.bottom
            } action: { decisionGeometry.visibleBottom = $0 }
            .modifier(DecisionNoteReveal(
                proxy: page, revealID: Self.decisionNoteRevealId,
                focused: decisionNoteFocused, recording: decisionVoice.state == .recording,
                note: decisionNote, typeSize: dynamicTypeSize,
                geometry: decisionGeometry
            ))
            .accessibilityIdentifier("inbox.letter.document")
            // Writing a reply or sending one brings the whole box into view.
            .onChange(of: replyFocused) { _, focused in
                if focused, boxed { showBox(page) }
            }
            .onChange(of: followTick) { _, _ in
                if boxed { showBox(page) }
            }
            .onChange(of: insertTick) { _, _ in
                if boxed { showBox(page) }
            }
            // A draft growing a line takes that height from the page: keep the
            // box where the writer sees it, not slid under the reply box. Only
            // for an edit (a keyboard being dragged away also resizes the reply
            // box, every frame, and the page must not fight the finger), and
            // once per burst of lines.
            .onChange(of: composerHeight) { old, new in
                guard new > old + 0.5, replyFocused, boxed, draftGrowth.editedRecently() else { return }
                draftGrowth.once { showBox(page) }
            }
        }
    }

    /// Scroll the page so the conversation box ends at the bottom of the screen.
    private func showBox(_ page: ScrollViewProxy) {
        Task { @MainActor in
            // After the keyboard's own layout pass, so the box's new height counts.
            try? await Task.sleep(for: .milliseconds(350))
            withAnimation(.easeOut(duration: 0.25)) { page.scrollTo(Self.boxId, anchor: .bottom) }
        }
    }

    /// The conversation: a titled box with its own scroll, lifted off the page.
    private func conversationBox(_ letter: Letter) -> some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 20, topTrailingRadius: 20, style: .continuous)
        return VStack(spacing: 0) {
            conversationHeader(letter)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    thread(letter)
                    if let note = deliveryNote { deliveryLine(note) }
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 16)
                .id(Self.contentId)
            }
            .scrollDismissesKeyboard(.interactively)
            // The page already keeps the box above the reply box and the
            // keyboard (the box shrinks with them): inset again here, the
            // newest turn ended well above the box's bottom edge.
            .ignoresSafeArea(edges: .bottom)
            // On the scroll view itself: put after the modifier, the name
            // would also cover its "New reply" button.
            .accessibilityIdentifier("inbox.letter.conversation")
            // Opens at the newest turn and follows it while the reader is at
            // the end; a sent reply and its status line come into view.
            .modifier(LetterFollowsNewestStatus(
                key: newestStatusKey, target: nil, contentId: Self.contentId, sendTick: followTick,
                keyboardLeaving: keyboardLeavesAfterSend, turnCount: threadItemCount(letter)
            ))
        }
        .frame(height: LetterConversationBox.height(visible: pageVisibleHeight, document: documentContentHeight))
        .background(Color(.systemBackground), in: shape)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Color(.separator).opacity(0.6), lineWidth: 0.5) }
        .shadow(color: .black.opacity(0.10), radius: 10, y: -2)
    }

    /// The box's title row. Outside the box's own scroll, so a drag on it moves
    /// the page: a box that fills the screen never traps the reader in it.
    ///
    /// One line, its type capped at the first accessibility size as a bar's
    /// title is: at the largest size it wrapped to two lines and took 128pt of
    /// the 266 the box had with the keyboard up (2026-10-28). The thread itself
    /// keeps the full size.
    private func conversationHeader(_ letter: Letter) -> some View {
        let count = threadItemCount(letter)
        return HStack(alignment: .firstTextBaseline) {
            Text("Conversation").font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .layoutPriority(1)
            Spacer(minLength: 8)
            Text(count == 1 ? "1 reply" : "\(count) replies")
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("inbox.letter.threadBar")
    }

    /// The letter itself: everything above its conversation.
    @ViewBuilder
    private func documentContent(_ letter: Letter) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header(letter)
            if !choices(letter).isEmpty {
                AskFold(folded: $decisionFolded, accessibilityID: "inbox.letter.decision.folded") { decisionCard(letter) }
            }
            if let answer = letter.answered, !answeredClosed { answeredCard(letter, answer) }
            if noteLeft { noteKept }
            bodySection(letter)
            EmailItemsView(letterId: letterId, items: letter.items ?? [], linkSource: letter.linkSource, onOpenTask: openTask)
            taskRefs(letter)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The decision's buttons, gone once he wrote back while `threads_answer_before_ask` is on.
    private func choices(_ letter: Letter) -> [LetterAction] {
        letter.openActions(replyEnds: replyEnds)
    }
    private var replyEnds: Bool { ServerClientSettings.shared.isOn("threads_answer_before_ask") }

    private func hasThread(_ letter: Letter) -> Bool {
        !letter.threadEntries.isEmpty || !replies.pendingReplies(for: letterId).isEmpty
    }

    private func threadItemCount(_ letter: Letter) -> Int {
        letter.threadEntries.count + replies.pendingReplies(for: letterId).count
    }

    private func refresh() async {
        await refreshOnItsOwn {
            await load(markingRead: false)
            await InboxItemStore.shared.refreshVisible()
        }
    }

    // MARK: - Header

    private func header(_ letter: Letter) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            // Who it is from comes before the subject (LetterOriginBadge).
            LetterOriginBadge(origin: letter.resolvedOrigin, leadingFrom: true)
            Text(letter.subject.isEmpty ? "(no subject)" : letter.subject)
                .font(.title3.weight(.semibold))
                .textSelection(.enabled)
                .accessibilityIdentifier("inbox.letter.subject")
            // At accessibility sizes each part takes its own line: side by side,
            // the sender's name was squeezed into a column and hyphenated
            // ("Head-lines") while the task title kept the rest of the row.
            // Stacked, each wraps in full: two lines cut the task title off
            // ("Repaint the garden sh…").
            let stacked = dynamicTypeSize.isAccessibilitySize
            let line = stacked
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                : AnyLayout(HStackLayout(spacing: 6))
            // A task link takes a line of its own under the sender at every size: side by side,
            // the two cut each other ("Seed li..." beside "Paper boat race and lighthouse model ·
            // Shelf la..."), and the link is what the row is for.
            let linked = letter.taskTitle != nil
            let top = stacked || linked
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                : AnyLayout(HStackLayout(spacing: 6))
            top {
                HStack(spacing: 6) {
                    Image(systemName: letter.kind.symbol).font(.caption2)
                    Text(letter.senderName).font(.caption)
                        .lineLimit(stacked ? nil : 1)
                        .fixedSize(horizontal: false, vertical: stacked)
                }
                // The task link wins the line (it is the tap target); a long sender name
                // truncates, keeping enough to read. With the sender first it took the line
                // and squeezed a short task name into a column ("W…").
                .layoutPriority(1)
                if let title = letter.taskTitle {
                    if let id = letter.sender?.taskId, !id.isEmpty {
                        Button {
                            openTask(id, title: title)
                        } label: {
                            HStack(spacing: 4) {
                                Text(title)
                                    .lineLimit(stacked ? nil : 2)
                                    .fixedSize(horizontal: false, vertical: true)
                                Image(systemName: "chevron.right").font(.caption2)
                            }
                            .font(.caption)
                            .multilineTextAlignment(.leading)
                            .frame(minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(Theme.tint)
                        .accessibilityHint("Opens this task's conversation")
                        .accessibilityIdentifier("inbox.letter.taskTitle")
                        .layoutPriority(1)
                    } else {
                        Text(title).font(.caption)
                            .lineLimit(stacked ? nil : 2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .foregroundStyle(.secondary)
            line {
                let date = letter.createdDate?.formatted(date: .abbreviated, time: .shortened)
                if stacked {
                    Text(letter.hostLabel)
                    if let date { Text(date) }
                } else {
                    // One string, so the separator keeps one space on each side.
                    Text(date.map { "\(letter.hostLabel) \u{00B7} \($0)" } ?? letter.hostLabel)
                }
            }
            .font(.caption2)
            .foregroundStyle(Theme.secondaryOnCard)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Decision buttons

    /// One tap and the human is done. The optional note rides WITH the choice so
    /// "option B, but only after the tests pass" doesn't need a second message.
    private func decisionCard(_ letter: Letter) -> some View {
        let ack = OrgDecisionAckKeys.of(OrgDecisionAck.letterKey(letterId), on: OrgDecisionAck.question(letter, replyEnds: replyEnds)) { on in
            .init(on: on, now: { inbox.letter(id: letterId).flatMap { OrgDecisionAck.question($0, replyEnds: replyEnds) } }, place: .letter(id: letterId),
                  words: { .init(sessionId: "", messageId: $0, text: OrgDecisionAck.text, way: .letterWords(id: letterId, text: OrgDecisionAck.text)) }, send: sendAck)
        }
        let pressActs = letter.origin?.pressActs == true
        let choice = VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 6) {
                Label(pressActs ? "Your decision" : "Ask AI decision", systemImage: "hand.raised")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.warning)
                Spacer(minLength: 0)
                // Folds the card; never a choice.
                NoticeCloseButton("inbox.letter.decision.close", label: "Hide: the decision still waits") {
                    decisionFolded = true
                }
            }
            Text(pressActs
                ? "Walnut does what the button says as soon as you press it."
                : "These buttons send a request to the letter's AI. They do not directly change email or tasks.")
                .font(.caption).foregroundStyle(.secondary)
            ForEach(choices(letter)) { action in
                Button {
                    Task { await answer(action) }
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        // The option row's own words, read in full.
                        WalnutOptionLabel(label: pressActs ? action.label : InboxItemAction.aiLabel(action.label), detail: action.description, lines: nil)
                        if busyActionId == action.id { ProgressView().controlSize(.small) }
                    }
                }
                // A choice of the letter's question: the family's option row, the recommended one
                // filled in the accent.
                .buttonStyle(.walnut(.option(recommended: action.recommended == true)))
                // While the note is being spoken, a choice would go without its words.
                .disabled(busyActionId != nil || decisionVoice.state != .idle)
                .accessibilityIdentifier("inbox.letter.action.\(action.id)")
            }
            // One microphone at a time on this screen: the reply's mic is off
            // while this one records, and this one while the reply's records.
            VoiceDictationField(
                text: noteDraft, surface: "letter-decision:\(letterId)", box: "letter-decision",
                blocked: voice.state != .idle || busyActionId != nil, recorder: decisionVoice,
                refocus: { decisionNoteFocused = true },
                revealID: Self.decisionNoteRevealId
            ) {
                // The message box (MessageBox), as the reply box under it; its picture key sits
                // inside the box, so the recording ring around the field follows the box's corner.
                HStack(alignment: .center, spacing: 2) {
                    TextField("Add a note (optional)", text: noteDraft, axis: .vertical)
                        .lineLimit(1...3)
                        .font(.callout)
                        .padding(.vertical, 10)
                        .focused($decisionNoteFocused)
                        .accessibilityIdentifier("inbox.letter.decisionNote")
                    ReplyPictureButton(
                        images: notePictures, notice: $decisionPictureNotice,
                        idPrefix: "inbox.letter.decision", disabled: busyActionId != nil,
                        onWillPresent: { decisionNoteFocused = false }
                    )
                }
                .padding(.leading, 12)
                .padding(.trailing, 4)
                .frame(minHeight: MessageBox.lineHeight)
                .background(MessageBox.ground, in: MessageBox.shape)
            }
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: {
                decisionGeometry.boxBottom = $0
                decisionGeometry.boxMoved?()
            }
            ReplyPictureStrip(
                images: notePictures, notice: $decisionPictureNotice, idPrefix: "inbox.letter.decision"
            )
        }
        return VStack(alignment: .leading, spacing: 10) {
            choice.modifier(OrgAckStayInert()).environment(\.orgAckStayed, ack?.stage != nil)
            if let ack {
                OrgDecisionAckKey(keys: ack, disabled: busyActionId != nil)
                if ack.waits { OrgKeptHereLine() }
            }
        }
        .padding(12)
        .background(Theme.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Theme.warning.opacity(0.35), lineWidth: 1)
        }
    }

    /// His Acknowledge of the decision goes as a reply goes, and leaves the reply he was writing in its box.
    private func sendAck(_ w: KeptWrites.Write) async {
        deliveryNote = nil
        switch await OrgDecisionAcks.shared.send(w, letter: adopt) {
        case .taken, .queued: break
        case .failed: deliveryNote = OrgDecisionAck.notSent
        case .elsewhere: await load(markingRead: false)
        }
    }

    /// The decision's box is gone with a note of his still in it: the note is a reply he has not sent.
    private var noteLeft: Bool {
        letter.map { choices($0).isEmpty } == true && busyActionId == nil && !(decisionNote.isEmpty && decisionPictures.isEmpty)
    }

    private var replyHolds: Bool { !replies.draft(for: letterId).isEmpty || !replies.images(for: letterId).isEmpty }

    /// What of the note found no room in the reply.
    private var noteKept: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("The rest of your note. It joins your next reply.").font(.caption).foregroundStyle(.secondary)
            if !decisionNote.isEmpty { Text(decisionNote).font(.callout).textSelection(.enabled) }
            ReplyPictureStrip(images: notePictures, notice: $decisionPictureNotice, idPrefix: "inbox.letter.note")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox.letter.note")
    }

    private func answeredCard(_ letter: Letter, _ answer: LetterAnswer) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 6) {
                Label("Answered", systemImage: "checkmark.circle.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.success)
                Spacer(minLength: 0)
                NoticeCloseButton("inbox.letter.answered.close") { answeredClosed = true }
            }
            Text(answer.label ?? answer.actionId)
                .font(.callout.weight(.medium))
            if let by = answer.by {
                // The name in semibold, so the line does not run into the note under it.
                Text("by \(Text(by.displayName).fontWeight(.semibold))")
                    .font(.caption).foregroundStyle(.secondary)
                    .lineLimit(2)
                    .accessibilityIdentifier("inbox.letter.answeredBy")
            }
            if let note = answer.freeText, !note.isEmpty {
                Text(note).font(.caption).foregroundStyle(.secondary)
            }
            if let when = answer.date {
                Text(when.formatted(date: .abbreviated, time: .shortened))
                    .font(.caption2).foregroundStyle(Theme.secondaryOnCard)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.success.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        // A container, so its lines keep their own identifiers ("by" included).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox.letter.answered")
    }

    // MARK: - Body

    @ViewBuilder
    private func bodySection(_ letter: Letter) -> some View {
        if letter.bodyMissing == true {
            Text(letter.displayBody.isEmpty ? "This letter's body is no longer on disk." : letter.displayBody)
                .font(.callout)
                .foregroundStyle(.secondary)
        } else if letter.isBodyDeferred {
            // Streamed to a file, never held as a String: a 100MB digest costs one copy chunk.
            LetterRoutedHTMLBody(letterId: letterId, inline: nil, route: letter.bodyRouteURL(), sizeBytes: letter.bodyBytes,
                                 linkSource: letter.linkSource)
        } else if letter.body == nil && loading {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity)
        } else if letter.displayBody.isEmpty {
            if letter.previewLine.isEmpty {
                Text("This letter has no body.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            } else {
                // The agent's preview, through the shared inline renderer and its links.
                Text(MarkdownParser.inline(letter.previewLine))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .handlingFilePathLinks(source: letter.linkSource)
            }
        } else if letter.isHTMLBody {
            LetterRoutedHTMLBody(letterId: letterId, inline: letter.displayBody, route: letter.bodyRouteURL(),
                                 linkSource: letter.linkSource)
        } else {
            // Not MarkdownView directly: a markdown body needs the same
            // no-remote-subresource floor the html body's CSP gives it.
            LetterMarkdownBody(markdown: letter.displayBody)
                .linked(from: letter.linkSource)
                .accessibilityIdentifier("inbox.letter.markdownBody")
        }
        if letter.bodyWasClipped {
            Text("Only the first \(Letter.phoneBodyCap / 1000)K characters are shown here. Open this letter in the web console for the whole document.")
                .font(.caption2)
                .foregroundStyle(Theme.secondaryOnCard)
        }
    }

    @ViewBuilder
    private func taskRefs(_ letter: Letter) -> some View {
        let refs = letter.taskRefs ?? []
        if !refs.isEmpty {
            VStack(alignment: .leading, spacing: 5) {
                Text("Tasks").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                ForEach(refs, id: \.self) { ref in
                    Button {
                        openTask(ref, title: taskLabel(ref))
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "checklist").font(.caption2)
                            Text(taskLabel(ref)).font(.caption).lineLimit(2)
                            Image(systemName: "chevron.right").font(.caption2)
                        }
                        .multilineTextAlignment(.leading)
                    }
                    // A key that opens the task: round, as every key.
                    .buttonStyle(.walnut(.secondary, size: .small))
                    .foregroundStyle(Theme.tint)
                    .accessibilityHint("Opens task details")
                    .accessibilityIdentifier("inbox.letter.taskRef.\(ref)")
                }
            }
        }
    }

    /// A cited task shows its title when the Tasks tab already knows it; the raw
    /// id is a poor label, but inventing one would be worse.
    private func taskLabel(_ id: String) -> String {
        tasks.tasks.first { $0.id == id }?.title
            ?? (letter?.sender?.taskId == id ? letter?.taskTitle : nil)
            ?? id
    }

    private func openTask(_ id: String, title: String?) {
        if voice.state == .recording { voice.preserveAndStop(reason: "task-opened") }
        if decisionVoice.state == .recording { decisionVoice.preserveAndStop(reason: "task-opened") }
        replyField.endEditing()
        openedTask = TaskOpenTarget(id: id, title: title)
    }

    private func deliveryLine(_ note: String) -> some View {
        Text(note)
            .font(.caption)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("inbox.letter.delivery")
    }

    // MARK: - Thread + reply status

    private func thread(_ letter: Letter) -> some View {
        let recipient = recipientName(letter)
        return LetterThreadView(
            letter: letter,
            pending: replies.pendingReplies(for: letterId),
            status: { entry in turnStatus(entry, recipient: recipient) },
            pendingStatus: { reply in pendingStatus(reply, recipient: recipient) },
            onOpenSession: openSession,
            onRetryTurn: { entry in
                // The newest reply is scrolled into view; an older one is where
                // the finger that tapped Retry already is.
                if newestReplyItem?.id == LetterThreadItem.turn(entry).id {
                    followTick += 1
                }
                Task {
                    if let result = await replies.retryRecordedTurn(letterId: letterId, entry: entry) {
                        adopt(result)
                    } else {
                        await recheckIfUnconfirmed()
                    }
                }
            },
            onRetryPending: { clientId in retryPending(clientId) },
            onEditPending: { clientId in
                replyField.endEditing()
                replies.edit(letterId: letterId, clientId: clientId)
                // Its references read as tokens again in the box, and go as the same tags.
                replies.setDraft(suggest.adopt(replies.draft(for: letterId)), for: letterId)
                replyFocused = true
            },
            onOpenTask: openTask,
            pictures: { clientId in replies.images(ofReply: clientId) },
            turnPictures: { entry in replies.images(ofTurn: entry) }
        )
    }

    static let contentId = "letter.content"
    static let decisionNoteRevealId = "letter.decisionNote.reveal"
    static let boxId = "letter.conversationBox"

    /// The thread's newest reply (recorded or pending), in the order it renders.
    private var newestReplyItem: LetterThreadItem? {
        guard let letter else { return nil }
        return LetterThreadItem.ordered(entries: letter.threadEntries, pending: replies.pendingReplies(for: letterId))
            .last(where: \.isHuman)
    }

    /// Changes whenever the newest reply's status line appears or its words
    /// change: what `LetterFollowsNewestStatus` scrolls into view.
    private var newestStatusKey: String {
        guard let letter, let item = newestReplyItem else { return "" }
        let recipient = recipientName(letter)
        let line: LetterReplyStatus?
        switch item {
        case .pending(let reply): line = pendingStatus(reply, recipient: recipient)
        case .turn(let entry): line = turnStatus(entry, recipient: recipient)
        }
        return "\(item.id)|\(line?.text ?? "")|\(line?.offersRetry == true)|\(line?.isBusy == true)"
    }

    /// The line under a reply the server does not have yet. A reply whose answer
    /// was lost reads as on its way while the letter is re-read to find out
    /// (showing "Not confirmed" for the length of that read was a flash of a
    /// state that is usually not true), and a Retry, being a new send, reads as
    /// on its way like any other.
    private func pendingStatus(_ reply: LetterReplyStore.PendingReply, recipient: String) -> LetterReplyStatus {
        let unsettled = reply.state == .sending || (reply.mayHaveArrived && replies.isRechecking(letterId: letterId))
        if unsettled { return .sending(recipient: recipient) }
        if case .failed(let sentence) = reply.state {
            return reply.mayHaveArrived ? .unconfirmed(recipient: recipient) : .sendFailed(sentence)
        }
        return .sending(recipient: recipient)
    }

    /// The line under one recorded human turn, or nil when there is nothing true
    /// to say (an older server that recorded no delivery, and no response of
    /// this app session that carried one).
    private func turnStatus(_ entry: LetterThreadEntry, recipient: String) -> LetterReplyStatus? {
        guard var line = recordedTurnStatus(entry, recipient: recipient) else { return nil }
        // A Retry on its way, or one whose answer was lost while the letter is
        // re-read: the line it was tapped on stays, busy.
        let retryUnsettled = replies.isRechecking(letterId: letterId)
            && replies.retryError(letterId: letterId, entry: entry)?.mayHaveArrived == true
        if replies.isRetrying(letterId: letterId, entry: entry) || retryUnsettled { line = line.busy(recipient: recipient) }
        // Tappable only into a session this phone can open.
        if let sessionId = line.sessionId, session(for: sessionId) == nil { line = line.withoutSession() }
        return line
    }

    private func recordedTurnStatus(_ entry: LetterThreadEntry, recipient: String) -> LetterReplyStatus? {
        let when = entry.date ?? entry.delivery?.at.map { Date(timeIntervalSince1970: $0 / 1000) }
        if replies.isHeldForMac(letterId: letterId, entry: entry) {
            return .heldForMac(recipient: recipient, at: when)
        }
        if replies.awaitsDelivery(letterId: letterId, entry: entry) {
            return replies.isDeliveryUnconfirmed(letterId: letterId, entry: entry)
                ? .unconfirmed(recipient: recipient, canRetry: entry.clientId != nil)
                : .sending(recipient: recipient)
        }
        guard let delivery = replies.delivery(letterId: letterId, entry: entry) else { return nil }
        if delivery.status == "failed", let failure = replies.retryError(letterId: letterId, entry: entry) {
            return failure.mayHaveArrived
                ? .unconfirmed(recipient: recipient)
                : .retryFailed(recipient: recipient, at: when, sessionId: delivery.sessionId)
        }
        return .recorded(delivery, recipient: recipient, at: when, canRetry: entry.clientId != nil)
    }

    /// Recorded turns still waiting for their delivery outcome and not yet given
    /// up on: what `LetterDeliveryWatch` re-reads the letter for.
    /// The state of the session that wrote this letter, as the events feed keeps it.
    private var senderSessionKey: String {
        LetterLiveThread.sessionKey(sessionId: letter?.sender?.sessionId, sessions: tasks.sessions)
    }

    private func rereadThread(_ signal: String) {
        threadReread?.cancel()
        AppLog.info("inbox", "open letter re-read for its thread", ["letterId": letterId, "signal": signal])
        threadReread = Task { await load(markingRead: false) }
    }

    private var turnsAwaitingDelivery: [LetterThreadEntry] {
        guard let letter else { return [] }
        return letter.threadEntries.filter { entry in
            replies.awaitsDelivery(letterId: letterId, entry: entry)
                && !replies.isDeliveryUnconfirmed(letterId: letterId, entry: entry)
                && !replies.isHeldForMac(letterId: letterId, entry: entry)
        }
    }

    private var deliveryWaitKey: String {
        turnsAwaitingDelivery.map { LetterThreadItem.turn($0).id }.joined(separator: ",")
    }

    /// What is still unknown after the backoff: recorded turns shown as "Not
    /// confirmed", and a reply whose answer was lost. `LetterDeliveryWatch`
    /// re-reads slowly for these, so a late outcome still shows on its own.
    private var deliveryLateKey: String {
        guard let letter else { return "" }
        // Held for the Mac too: it may be hours, so the slow re-read (and one on
        // returning to the app) is what turns it into "Sent".
        var parts = letter.threadEntries.filter { entry in
            (replies.awaitsDelivery(letterId: letterId, entry: entry)
                && replies.isDeliveryUnconfirmed(letterId: letterId, entry: entry))
                || replies.isHeldForMac(letterId: letterId, entry: entry)
        }.map { LetterThreadItem.turn($0).id }
        if replies.needsRecheck(letterId: letterId) { parts.append("lost-answer") }
        return parts.joined(separator: ",")
    }

    /// The session behind a status line, when this phone can open it.
    private func session(for id: String) -> WalnutSession? {
        tasks.sessions.first { $0.id == id } ?? lookedUpSessions[id]
    }

    /// Session ids the thread's status lines name that are neither in the tasks
    /// store nor looked up yet.
    private var sessionsToLookUp: [String] {
        guard let letter else { return [] }
        var ids: [String] = []
        for entry in letter.threadEntries where entry.isHuman {
            guard let id = replies.delivery(letterId: letterId, entry: entry)?.sessionId, !id.isEmpty,
                  !ids.contains(id), !unopenableSessions.contains(id), session(for: id) == nil else { continue }
            ids.append(id)
        }
        return ids
    }

    /// The by-id lookup the board uses, once per session per appearance.
    private func lookUpSessions(_ ids: [String]) async {
        guard !ids.isEmpty else { return }
        let task = letter?.sender?.taskId.flatMap { id in tasks.tasks.first { $0.id == id } }
        var found: [String: WalnutSession] = [:]
        var missing: Set<String> = []
        for id in ids {
            if let session = await tasks.resolveSession(id: id, task: task) { found[id] = session } else { missing.insert(id) }
        }
        // One write, so the lookup does not restart itself halfway through.
        lookedUpSessions.merge(found) { _, new in new }
        unopenableSessions.formUnion(missing)
    }

    /// Who a reply goes to, in the words the Tasks tab uses: the origin task's
    /// title from the tasks store, else the title stamped on the letter, else
    /// "the agent".
    private func recipientName(_ letter: Letter) -> String {
        let sessionId = letter.sender?.sessionId
        let session = sessionId.flatMap { sid in tasks.sessions.first { $0.id == sid } }
        let taskId = letter.sender?.taskId ?? session?.taskId
        let storeTitle = taskId.flatMap { id in tasks.tasks.first { $0.id == id }?.title } ?? session?.taskTitle
        return LetterReplyStatus.recipientName(storeTitle: storeTitle, stampedTitle: letter.taskTitle)
    }

    /// Open the session a status line names. A line is only tappable once the
    /// session is in hand (`session(for:)`), so there is no failure to report.
    private func openSession(_ sessionId: String) {
        guard let session = session(for: sessionId) else { return }
        deliveryNote = nil
        openedSession = session
    }

    // MARK: - Toolbar + composer

    @ToolbarContentBuilder
    private var toolbarButtons: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                if let letter {
                    if let id = letter.sender?.taskId, !id.isEmpty {
                        Button {
                            openTask(id, title: letter.taskTitle)
                        } label: {
                            Label("View Task", systemImage: "checklist")
                        }
                        .accessibilityIdentifier("inbox.letter.viewTask")
                        Divider()
                    }
                    Button {
                        Task { await inbox.setPinned(id: letter.id, pinned: !letter.isPinned) }
                    } label: {
                        Label(letter.isPinned ? "Unpin" : "Pin", systemImage: letter.isPinned ? "pin.slash" : "pin")
                    }
                    Button {
                        inbox.mark(id: letter.id, read: false)
                    } label: {
                        Label("Mark Unread", systemImage: "envelope.badge")
                    }
                    Button {
                        Task { await inbox.setArchived(id: letter.id, archived: !letter.isArchived) }
                    } label: {
                        Label(
                            letter.isArchived ? "Unarchive" : "Archive",
                            systemImage: letter.isArchived ? "tray.and.arrow.up" : "archivebox"
                        )
                    }
                }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityIdentifier("inbox.letter.menu")
        }
    }

    /// The reply box: voice notices, then either the recording row or the field
    /// with the mic and send beside it (mic just left of send, as in the chat
    /// composer).
    private var composer: some View {
        VStack(spacing: 0) {
            ComposerSuggestList(controller: suggest, onPick: pickSuggestion, maxHeight: 200)
                .padding(.horizontal, 10)
                .padding(.top, suggest.isOpen ? 8 : 0)
            VoiceNoticeRows(voice: voice, idPrefix: "inbox.letter") { text in insertTranscript(text) }
            ReplyPictureStrip(images: replyPictures, notice: $replyPictureNotice, idPrefix: "inbox.letter.reply")
                .padding(.horizontal, 12)
                .padding(.top, 8)
            if voice.state == .recording {
                VoiceRecordingBar(
                    voice: voice, idPrefix: "inbox.letter",
                    onCancel: { voice.cancel() },
                    onStop: {
                        Task { if let text = await voice.stopAndTranscribe() { insertTranscript(text) } }
                    },
                    onSend: gatedSend
                )
            } else {
                HStack(alignment: .bottom, spacing: 4) {
                    ReplyPictureButton(
                        images: replyPictures, notice: $replyPictureNotice, idPrefix: "inbox.letter.reply",
                        disabled: committingSend, onWillPresent: { replyField.endEditing() }
                    )
                    LetterReplyField(
                        text: replyDraft, isFocused: $replyFocused, controller: replyField,
                        // The page and the reply box share this height; the box
                        // growing takes it from the page, so the sum holds still.
                        maxHeight: LetterConversationBox.replyFieldCap(shared: pageVisibleHeight + composerHeight),
                        onPasteImages: { images in pasteReplyPictures(images) },
                        onCaretChange: { text, caret in suggest.update(text: text, caret: caret) }
                    )
                    // A UIKit view has no width of its own to offer the row: take
                    // what is left beside the mic and send.
                    .frame(maxWidth: .infinity)
                    .overlay(alignment: .topLeading) {
                        // The long placeholder does not fit at the largest
                        // sizes, and an ellipsis in a placeholder reads as a bug.
                        //
                        // Always drawn, hidden by a clear colour. A view that
                        // appears (inserted, or back from opacity 0, which drops
                        // it from what is drawn) starts at its FINAL place, so
                        // when the Send that emptied the field also moved the box
                        // (the keyboard leaving) the placeholder showed at the
                        // bottom while the box was still sliding down to it
                        // (2026-09-29 films, round 4: opacity popped too, a clear
                        // colour slides with the box).
                        Text(dynamicTypeSize.isAccessibilitySize ? "Reply" : "Reply to the agent")
                            .lineLimit(1)
                            .foregroundStyle(
                                replyDraft.wrappedValue.isEmpty ? AnyShapeStyle(.tertiary) : AnyShapeStyle(Color.clear)
                            )
                            .padding(.horizontal, 12)
                            .padding(.vertical, LetterReplyField.verticalInset)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                    .background(
                        Color(.secondarySystemBackground),
                        in: MessageBox.shape
                    )
                    VoiceMicButton(voice: voice, identifier: "inbox.letter.mic")
                        .disabled(decisionVoice.state != .idle)
                    LetterSendButton(
                        enabled: canSend || sendGate.isDictating || sendGate.isWaiting,
                        waiting: sendGate.isWaiting, action: gatedSend
                    )
                }
                .padding(.leading, 4)
                .padding(.trailing, 6)
                .padding(.vertical, 6)
            }
        }
        .frame(maxWidth: .infinity)
        .background(.bar)
        .joinsSendGate(sendGate, voice: voice, key: letterId) { text in insertTranscript(text, focus: false) }
        .onAppear { scopeSuggest() }
        .onChange(of: letter?.sender) { _, _ in scopeSuggest() }
        .onChange(of: letterId) { _, _ in scopeSuggest() }
        // The sender's session can reach the phone after the letter: its folder names the `/` list.
        .onChange(of: senderSessionCwd) { _, _ in scopeSuggest() }
        // The `/` list is read once the box is used.
        .onChange(of: replyFocused) { _, focused in if focused { suggest.prefetchCommands() } }
        // A group, so the children keep their own identifiers.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox.letter.composer")
    }

    /// `@` never offers the task that wrote the letter; `/` lists the commands of the session
    /// that wrote it (in its folder, on its host).
    private var senderSessionCwd: String? {
        guard let sid = letter?.sender?.sessionId else { return nil }
        return tasks.sessions.first { $0.id == sid }?.cwd
    }

    /// The draft key the reply's references are kept under (`ComposerDrafts.refs`), beside the
    /// words `LetterReplyStore` keeps.
    static func replyRefsKey(_ letterId: String) -> String { "letter-reply:\(letterId)" }

    private func scopeSuggest() {
        suggest.store = tasks
        suggest.attach(draftKey: Self.replyRefsKey(letterId))
        let sender = letter?.sender
        let session = sender?.sessionId.flatMap { id in tasks.sessions.first { $0.id == id } }
        suggest.scope = .init(
            selfTaskId: sender?.taskId, commands: sender?.sessionId?.isEmpty == false,
            commandsCwd: session?.cwd, commandsHost: session?.host ?? sender?.host
        )
    }

    private func pickSuggestion(_ suggestion: ComposerSuggestion) {
        let current = replies.draft(for: letterId)
        guard let result = suggest.pick(suggestion, currentText: current, caret: replyField.caret(in: current)) else { return }
        replyField.replace(with: result.text, caret: result.caret)
        if !replyFocused { replyFocused = true }
    }

    /// This letter's draft, held by the app-wide store.
    private var replyDraft: Binding<String> {
        Binding(
            get: { replies.draft(for: letterId) },
            set: {
                draftGrowth.edited()
                replies.setDraft($0, for: letterId)
            }
        )
    }

    /// This letter's picked pictures, held by the store beside the draft.
    private var replyPictures: Binding<[SelectedImage]> {
        Binding(
            get: { replies.images(for: letterId) },
            set: { replies.setImages($0, for: letterId) }
        )
    }

    private var canSend: Bool {
        guard !committingSend else { return false }
        return !replies.draft(for: letterId).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !replies.images(for: letterId).isEmpty
    }

    /// Paste in the reply field with pictures on the clipboard: they join the
    /// reply under the chat's limits.
    private func pasteReplyPictures(_ images: [UIImage]) {
        Task { @MainActor in
            let outcome = ComposerBar.attach(await ReplyPictures.make(images), to: replies.images(for: letterId))
            replies.setImages(outcome.images, for: letterId)
            if let notice = outcome.notice { replyPictureNotice = notice }
            AppLog.info("inbox", "letter reply pictures pasted", [
                "letterId": letterId, "count": String(outcome.images.count),
            ])
        }
    }

    // MARK: - Actions

    /// Paint from the row we already have, then read the full letter. Opening
    /// marks THIS letter read (and nothing else), at the open itself, as the
    /// console's reader does: waiting for the body kept the row and the badge
    /// unread for as long as a slow relay took to deliver it.
    private func load(markingRead: Bool = true) async {
        if letter == nil { letter = inbox.letter(id: letterId) }
        // Only the open reads the letter: a re-read must not undo the menu's Mark Unread.
        if markingRead { inbox.markReadOnOpen(id: letterId) }
        // Only a letter not yet on screen shows its progress: a re-read writes no
        // view state before its answer, since a redraw cancels a pull's task.
        let showsProgress = letter == nil || letter?.body == nil
        if showsProgress { loading = true }
        defer { if showsProgress { loading = false } }
        let started = Date()
        let read = reads.begin()
        do {
            let loaded = try await inbox.detail(id: letterId)
            // A slower read started earlier must not put back an older thread.
            guard reads.accept(read) else {
                AppLog.info("inbox", "letter read answered after a newer one, dropped", [
                    "letterId": letterId, "turns": String(loaded.threadEntries.count),
                ])
                return
            }
            // A reply whose response was lost but which the server recorded shows
            // once, as the recorded turn; one it does not hold gets Edit back.
            replies.reconcile(letterId: letterId, with: loaded, readStartedAt: started)
            InboxItemStore.shared.seedLetter(loaded)
            InboxItemStore.shared.setAccess(letterId: letterId, response: inbox.itemAccess[letterId])
            letter = loaded
            loadError = nil
        } catch {
            AppLog.info("inbox", "letter read failed", [
                "letterId": letterId, "error": String(describing: error),
                "ms": String(Int(Date().timeIntervalSince(started) * 1000)),
            ])
            if let apiError = error as? APIError, apiError.isCancelled { return }
            // The letter is gone from the server: so are its saved words.
            if let apiError = error as? APIError, case .server(404, _, _, _, _) = apiError {
                replies.forget(letterId: letterId)
            }
            // A failed re-read must not blank a letter already on screen.
            if letter == nil { loadError = error.localizedDescription }
        }
    }

    private func answer(_ action: LetterAction) async {
        guard busyActionId == nil else { return }
        busyActionId = action.id
        defer { busyActionId = nil }
        // The note field has the same input session hazard as the reply box: end
        // editing first so a composition or dictation is committed before it is read.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        try? await Task.sleep(for: .milliseconds(150))
        let note = decisionNote.trimmingCharacters(in: .whitespacesAndNewlines)
        let pictures = decisionPictures
        switch await inbox.answer(
            id: letterId, actionId: action.id, freeText: note.isEmpty ? nil : note, images: pictures
        ) {
        case .success(let result):
            decisionNote = ""
            decisionPictures = []
            decisionPictureNotice = nil
            deliveryNote = nil
            replies.noteAnswerDelivery(result, letterId: letterId)
            // Before the letter is adopted, so its answer turn draws the thumbnails at once.
            replies.rememberAnswerPictures(pictures.map(\.jpegData), result: result)
            adopt(result)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .failure(let error):
            // 409 = someone answered from another surface. The buttons must not
            // stay armed over a decision that is already made, so re-read instead.
            if let apiError = error as? APIError, apiError.isConflict {
                deliveryNote = "This letter was already answered somewhere else."
                await load()
                return
            }
            deliveryNote = error.localizedDescription
        }
    }

    /// Send what the field shows, then empty it for good.
    ///
    /// The order is the fix for the reply that stayed in the box after it was
    /// sent (see `LetterReplyField`): end the input session FIRST, so marked text
    /// (an IME composition, dictation still publishing) is committed as shown;
    /// read the committed words; hand them to the store, which empties the draft
    /// and shows them as a pending reply in the thread; then clear the view
    /// itself and guard it against the session writing them back.
    ///
    /// All of that happens in the tap's own run-loop turn unless dictation is
    /// running (only dictation can still change the words after Send), so the
    /// field never shows the sent words for a frame after the tap.
    /// Send, or wait for the reply box's words first (`DictationSendGate`). After
    /// a wait the field was redrawn under the recording row, so the store's draft
    /// (which the transcript was just added to) is what is sent.
    private func gatedSend() {
        sendGate.send { waited in
            if waited { handOver(replies.draft(for: letterId)) } else { sendTapped() }
        }
    }

    private func sendTapped() {
        guard !committingSend, canSend else { return }
        if let shown = replyField.readNow(fallback: replies.draft(for: letterId)) {
            handOver(shown)
            return
        }
        committingSend = true
        Task { @MainActor in
            let shown = await replyField.commitAndRead(fallback: replies.draft(for: letterId))
            committingSend = false
            handOver(shown)
        }
    }

    private func handOver(_ shown: String) {
        let text = shown.trimmingCharacters(in: .whitespacesAndNewlines)
        let pictures = replies.images(for: letterId)
        guard !text.isEmpty || !pictures.isEmpty else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        AppLog.info("inbox", "letter reply sent from the reader", [
            "letterId": letterId, "chars": "\(text.count)", "pictures": "\(pictures.count)",
        ])
        replyPictureNotice = nil
        replyField.clear(sent: text)
        // The message carries each picked reference as its tag; the box starts over.
        let message = suggest.outgoing(text)
        suggest.reset()
        // The keyboard stays up for a follow-up, as in the chat composer,
        // except after a committed composition (its input session must end, so
        // it leaves now, after the field is cleared) and at the accessibility
        // sizes, where the keyboard leaves too little room to show the reply and
        // what happened to it. There it leaves once the reply's line says what
        // happened, or after `keyboardOutcomeWait`, and the letter moves once,
        // with the keyboard, to the reply and that line. Leaving at once moved
        // it twice whenever the answer landed while the keyboard went (film,
        // 2026-09-29): down with the reply box, then up to the taller line.
        let leavesWithOutcome = dynamicTypeSize.isAccessibilitySize && !replyField.committedComposition
        if replyField.committedComposition { replyField.endEditing() }
        guard let clientId = replies.beginSend(
            letterId: letterId, text: message, images: pictures, afterTurns: letter?.threadEntries.count
        ) else {
            if leavesWithOutcome { replyField.endEditing() }
            return
        }
        if leavesWithOutcome {
            keyboardLeavesAfterSend = true
            Task { @MainActor in
                try? await Task.sleep(for: Self.keyboardOutcomeWait)
                keyboardLeavesWithTheOutcome()
            }
        }
        // Wherever the reader was, the reply they just sent comes into view.
        followTick += 1
        Task { @MainActor in
            if let result = await replies.deliver(letterId: letterId, clientId: clientId) {
                adopt(result)
                keyboardLeavesWithTheOutcome()
            } else {
                keyboardLeavesWithTheOutcome()
                await recheckIfUnconfirmed()
            }
        }
    }

    /// The longest the keyboard waits for a reply's answer after a Send at the
    /// accessibility sizes. Answers usually take a tenth of that; a slower one
    /// updates the line later, and the letter follows it then.
    static let keyboardOutcomeWait: Duration = .milliseconds(500)

    /// The keyboard held after a Send at the accessibility sizes leaves now,
    /// unless a follow-up is already being typed into the field.
    private func keyboardLeavesWithTheOutcome() {
        guard keyboardLeavesAfterSend else { return }
        keyboardLeavesAfterSend = false
        if !replyField.holdsWords { replyField.endEditing() }
    }

    /// Retry a refused reply. It is a new send (`LetterReplyStore.beginRetry`):
    /// it moves after everything on record, reading "Sending", and the letter
    /// follows it there as it does after a Send, so its line ends on screen. The
    /// move is animated: in one frame it left the finger's view (r4 gate, P1).
    private func retryPending(_ clientId: String) {
        let moved = withAnimation(.easeInOut(duration: LetterThreadView.moveDuration)) {
            replies.beginRetry(letterId: letterId, clientId: clientId, afterTurns: letter?.threadEntries.count)
        }
        guard moved else { return }
        // A reply that may already be on record kept its slot: the letter stays
        // where the finger is unless that slot is the newest.
        if newestReplyItem?.id == "reply-\(clientId)" { followTick += 1 }
        Task { @MainActor in
            if let result = await replies.deliver(letterId: letterId, clientId: clientId) {
                adopt(result)
            } else {
                await recheckIfUnconfirmed()
            }
        }
    }

    /// The answer to a reply was lost, so it may be on record: read the letter
    /// again, which shows it as recorded if the server has it, or gives Edit
    /// back if it does not.
    private func recheckIfUnconfirmed() async {
        guard replies.needsRecheck(letterId: letterId) else { return }
        AppLog.info("inbox", "letter reply unconfirmed, re-reading the letter", ["letterId": letterId])
        replies.beginRecheck(letterId: letterId)
        await load()
        replies.endRecheck(letterId: letterId)
    }

    /// A transcript lands after what is already in the field, editable before
    /// sending (the chat composer's rule), and the keyboard comes back for it.
    private func insertTranscript(_ text: String, focus: Bool = true) {
        replyField.endEditing()
        replies.appendToDraft(text, for: letterId)
        // A Send waiting for these words sends them next: no keyboard for that.
        if focus { replyFocused = true }
        insertTick &+= 1
    }

    /// Voice wiring, once per appearance. The recorder speaks for THIS letter's
    /// box: an automatic drain only recovers takes spoken here.
    private func attachVoice() {
        voice.surface = "letter:\(letterId)"
        voice.ownsOrphanTakes = false
        voice.onAutoStopText = { text in insertTranscript(text) }
        voice.onDrainedText = { text in insertTranscript(text) }
        voice.refreshPending()
        voice.drainPending(trigger: "letter-appear")
    }

    /// Adopt the server's letter, but never trade a body-inlined document for a
    /// payload that lost it (an older/relayed response), because the reader would
    /// blank the letter the human is reading. Keep what's on screen and re-read.
    private func adopt(_ result: LetterActionResult) {
        inbox.adopt(result)
        guard let updated = result.letter else {
            Task { await load() }
            return
        }
        replies.reconcile(letterId: letterId, with: updated)
        if updated.body != nil || letter?.body == nil {
            letter = updated
        } else {
            Task { await load() }
        }
    }
}

/// The reply box's send button: a round glyph that grows with the text size up
/// to 44pt, inside a 44pt target.
/// Where the decision note's box and the document's visible part end, on
/// screen. A plain class written from layout callbacks: as state, every
/// scrolled frame (the box moves with the letter) re-rendered the whole letter.
@MainActor
final class DecisionNoteGeometry {
    var boxBottom: CGFloat = 0
    var visibleBottom: CGFloat = .infinity
    /// Set by `DecisionNoteReveal`, called after the box moved.
    var boxMoved: (() -> Void)?
    var active = false
    /// A finger is on the letter, or it still glides from a flick.
    var scrolling = false
}

/// Keeps the decision note's whole box (the field, its mic and the recording
/// outline) above the reply bar and the keyboard after it takes the keyboard,
/// starts recording, grows a line, or the text size changes. The system
/// scrolls a focused field only until its caret shows, which left a grown
/// note's last line and the outline's bottom edge under the reply bar, and at
/// the largest sizes the whole note (2026-10-26 gate).
///
/// Never during a drag and never on the visible edge moving: an interactive
/// keyboard dismissal moves that edge under the finger, and a reveal there
/// left the keyboard stuck halfway with the reply bar over the letter (v6
/// gate, 7 of 7). Focus, a take and a text size change wait for the keyboard
/// to settle before reading the edge: read mid-animation, a fully visible note
/// looked cut and the letter jumped 124pt.
private struct DecisionNoteReveal: ViewModifier {
    let proxy: ScrollViewProxy
    let revealID: String
    let focused: Bool
    let recording: Bool
    let note: String
    let typeSize: DynamicTypeSize
    let geometry: DecisionNoteGeometry

    /// When the note last changed: the box growing right after it is that
    /// change being laid out, which the scroll follows at once.
    @State private var noteChangedAt: Date?
    @State private var settling: Task<Void, Never>?

    /// When a settled check reads the edge, after the event: past the keyboard's
    /// animation, then once more for a slow one.
    static let settleDelays: [Duration] = [.milliseconds(450), .milliseconds(450)]

    private var active: Bool { focused || recording }

    func body(content: Content) -> some View {
        content
            .onChange(of: active, initial: true) { geometry.active = active }
            .onScrollPhaseChange { _, phase in
                let scrolling = phase != .idle && phase != .animating
                geometry.scrolling = scrolling
                if scrolling {
                    settling?.cancel()
                    noteChangedAt = nil
                }
            }
            .onChange(of: focused) { _, now in if now { checkWhenSettled() } }
            .onChange(of: recording) { _, now in if now { checkWhenSettled() } }
            .onChange(of: typeSize) { if active { checkWhenSettled() } }
            .onChange(of: note) {
                guard active else { return }
                noteChangedAt = .now
                check()
            }
            .onAppear {
                geometry.boxMoved = {
                    if let noteChangedAt, Date.now.timeIntervalSince(noteChangedAt) < 1 { check() }
                }
            }
            .onDisappear {
                settling?.cancel()
                geometry.boxMoved = nil
            }
    }

    private func checkWhenSettled() {
        settling?.cancel()
        settling = Task { @MainActor in
            for delay in Self.settleDelays {
                try? await Task.sleep(for: delay)
                if Task.isCancelled { return }
                check()
            }
        }
    }

    private func check() {
        guard geometry.active, !geometry.scrolling else { return }
        guard geometry.boxBottom + voiceDictationRevealMargin > geometry.visibleBottom else { return }
        // Animated: the reveal runs after the keyboard settles, and a jump of
        // up to ~90pt in one frame read as the letter lurching (v7 gate).
        withAnimation(.easeOut(duration: 0.25)) { proxy.scrollTo(revealID, anchor: .bottom) }
    }
}

/// A reply box's Send: the letter reader's and every ask card's (`ReplyBox`).
struct LetterSendButton: View {
    let enabled: Bool
    /// Waiting for dictated words (`DictationSendGate`): a spinner in the key,
    /// and a tap cancels the wait.
    var waiting = false
    var identifier = "inbox.letter.send"
    let action: () -> Void
    @ScaledMetric(relativeTo: .body) private var seat: CGFloat = MessageBox.keySize

    var body: some View {
        let size = VoiceGlyphSeat(scaled: seat)
        Button(action: action) {
            Group {
                if waiting {
                    ProgressView()
                        .controlSize(.small)
                        .tint(Theme.onTint)
                } else {
                    Image(systemName: "arrow.up")
                        .font(.system(size: size.glyphSize * 1.1, weight: .semibold))
                }
            }
                .frame(width: size.diameter, height: size.diameter)
                // The colours change in the frame the field empties, never on
                // an animation: a Send that also moves the reply box (the
                // keyboard leaving) ran inside that move, and the arrow stayed
                // brown for 3 frames after the field was empty (r4 gate, P2-5).
                // Scoped to these two modifiers, so the button still slides
                // with the box.
                .animation(nil) { glyph in
                    glyph
                        .foregroundStyle(enabled ? Theme.onTint : Color(.tertiaryLabel))
                        .background(enabled ? Theme.accent : Color(.tertiarySystemFill), in: MessageBox.keyShape)
                }
                .frame(width: size.target, height: size.target)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityLabel(waiting ? DictationSendGate.waitingLabel : "Send")
        .accessibilityIdentifier(identifier)
    }
}
