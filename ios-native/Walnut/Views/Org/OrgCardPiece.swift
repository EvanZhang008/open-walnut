import SwiftUI

/// One Request in front of him: its words, turned by More where they are too long, and under them its options, the field for his
/// own words, and Acknowledge where it only asks to be read. One he handled stands greyed, with its Undo, while another beside it waits.
struct OrgCardPiece: View {
    let part: OrgCardFlow.Part
    /// Its title; nil: the card's own says it.
    let headline: String?
    let page: OrgCardPage
    let now: Date
    /// How tall it may be.
    let room: CGFloat
    /// It has the card alone: its options stand at the bottom.
    let fills: Bool
    let acts: OrgCardActs
    /// He types on it.
    let onEnter: () -> Void

    /// How tall its pieces are, and where its words stand.
    private struct Tall: Equatable { var words: CGFloat = 0, options: CGFloat = 0, rest: CGFloat = 0, whole: CGFloat = 0, seen: CGFloat = 0, at: CGFloat = 0, field: CGFloat = 0 }
    @State private var tall = Tall()
    @State private var turns = false
    @State private var place = ScrollPosition(edge: .top)
    /// All its words on a page of their own.
    @State private var whole = false

    private var done: OrgCardFlow.Done? { page.flow.done.first { $0.id == part.id } }
    /// He came back to it: what he chose is marked, and another can take its place.
    private var visited: OrgCardFlow.Done? { page.flow.visited.flatMap { $0.id == part.id ? $0 : nil } }
    private var changes: Bool { visited != nil && acts.changes(part) }
    /// It was closed or handled elsewhere: it stands greyed and takes no press, and what he writes on it stays his.
    private var over: Bool { page.flow.isOver(part.id) || (part.unsent != nil && done == nil) }
    @State private var wrote = false
    @State private var mic = 0
    private var follows: Bool { OrgCardPaging.follows(words: tall.words, options: tall.options, rest: tall.rest + 44, room: room) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let headline {
                Text(MarkdownParser.inline(headline)).font(.headline).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader).accessibilityIdentifier("org.card.title")
            }
            words
            if turns { HStack(spacing: 8) { more; readsWhole } }
            if !follows, !answers { options }
            foot.fixedSize(horizontal: false, vertical: true).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall.rest = $0 - (answers && !follows ? tall.options : 0) }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxHeight: fills ? .infinity : nil, alignment: .top)
        .onAppear { acts.opens(part) }
        .onChange(of: page.listens, initial: true) { _, _ in
            guard page.listens(part.id), visited == nil, done == nil, !over else { return }
            // Once its field is drawn.
            Task { @MainActor in mic += 1 }
        }
        .panel(isPresented: $whole) { OrgCardWhole(part: part, now: now, acts: acts).presentationDragIndicator(.visible) }
        .modifier(OrgWholeWords(thread: part.thread, wants: part.rows.contains(where: \.box.cut), onWhole: { await acts.whole(part) }))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.card.request")
    }

    // MARK: - Its words

    private var words: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                OrgCardWords(part: part, now: now, acts: acts)
                    .opacity(done == nil && !over ? 1 : 0.45)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall.words = $0 }
                if follows { options }
            }
            // The page turns by More alone; a wide table or code in it is still his to move.
            .scrollDisabled(false)
            .environment(\.movesSideways, page.movesInner)
        }
        .scrollDisabled(true)
        .scrollIndicators(.hidden)
        .scrollPosition($place)
        .onScrollGeometryChange(for: [CGFloat].self) { [$0.contentSize.height, $0.containerSize.height, $0.contentOffset.y] } action: { _, g in
            tall.whole = g[0]; tall.seen = g[1]; tall.at = g[2]
            // The key takes room of its own: it does not come and go for that alone.
            turns = OrgCardPaging.turns(whole: g[0], seen: g[1] + (turns ? 52 : 0))
        }
        .frame(maxHeight: fills ? .infinity : max(1, tall.words + (follows ? tall.options + 12 : 0)))
        .mask {
            // A line cut in two at the end of a page fades: there is more.
            VStack(spacing: 0) { Color.black; LinearGradient(colors: [.black, turns && !atEnd ? .clear : .black], startPoint: .top, endPoint: .bottom).frame(height: 28) }
        }
        .accessibilityIdentifier("org.card.words")
    }

    private var atEnd: Bool { OrgCardPaging.atEnd(tall.at, whole: tall.whole, seen: tall.seen) }

    private var more: some View {
        Button { place.scrollTo(y: OrgCardPaging.next(tall.at, whole: tall.whole, seen: tall.seen)) } label: {
            Text(OrgCardPaging.moreWords(end: atEnd, follows: follows)).font(.subheadline).foregroundStyle(OrgLightLook.quiet).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("org.card.more")
    }

    private var readsWhole: some View {
        Button("Read whole") { whole = true }.buttonStyle(.orgLight(.tinted)).fixedSize().accessibilityIdentifier("org.card.whole")
    }

    // MARK: - What he can do

    /// The choices stand in one list with the row for his own answer, over the keys: the question waits, and its words leave the room.
    private var answers: Bool { done == nil && !over && part.question?.decision != nil && acts.draft(part) != nil }

    @ViewBuilder
    private var options: some View {
        if let d = part.question?.decision, !d.options.isEmpty || part.asks != nil {
            VStack(alignment: .leading, spacing: 8) {
                OrgCardQuestion(part: part)
                if !d.options.isEmpty { OrgLightOptions(choices: d.options, answered: chosen != nil, taken: taken, changes: changes, disabled: done != nil || over, idPrefix: "org.card.option", onPick: pick) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { optionsTake($0) }
        }
    }

    /// The same list with the field in its last row. With the choices under the words that row stands alone, and it is the same field.
    private func list(_ d: OrgLightCard.Decision, _ draft: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !follows { OrgCardQuestion(part: part) }
            OrgLightOptions(choices: follows ? [] : d.options, answered: chosen != nil, taken: taken, changes: changes, idPrefix: "org.card.option", onPick: pick) {
                field(draft, edge: .bare).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall.field = max(44, $0) }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if !follows { optionsTake($0 - tall.field) } }
    }
    /// A hair of difference between its two places never moves it from one to the other and back.
    private func optionsTake(_ height: CGFloat) { if abs(height - tall.options) > 8 { tall.options = height } }

    private var chosen: String? { (visited ?? done)?.said }
    private var taken: String? { OrgOptionButtons.taken(part.question?.decision?.options ?? [], answered: chosen, picked: nil) }

    @ViewBuilder
    private var foot: some View {
        if over {
            let writes = wrote || part.unsent != nil || acts.draft(part).map(ComposerDrafts.shared.holds) == true
            VStack(alignment: .leading, spacing: 8) {
                Text(OrgCardFlow.overWords(closed: acts.closed(part.thread.id))).font(.subheadline).foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.card.over")
                if writes, let draft = acts.draft(part) { field(draft) }
            }
            .frame(minHeight: 44)
        } else if let done {
            HStack(spacing: 8) {
                Text(done.words).font(.subheadline).foregroundStyle(OrgLightLook.quiet).frame(maxWidth: .infinity, alignment: .leading)
                if acts.canUndo(done) { OrgAckUndoPress { acts.undo(done) } key: { Button(OrgAckStay.undoWord, action: $0) }.id(done.id).buttonStyle(.orgLight(.tinted)).accessibilityIdentifier("org.card.undo") }
            }
            .frame(minHeight: 44)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                if let visited { Text(visited.words).font(.subheadline).foregroundStyle(OrgLightLook.quiet) }
                if let why = page.flow.why[part.id] {
                    // The field says it itself for words that came back from the server.
                    if acts.draft(part).flatMap(ComposerDrafts.shared.returnNote) != why {
                        Text(why).font(.footnote).foregroundStyle(Theme.needsText).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("org.card.why")
                    }
                    if let draft = acts.draft(part) { OrgCardTake(surface: draft) }
                }
                // Words of his on this thread that Walnut did not take and that have no field to go back to.
                OrgBackLines(node: acts.node, thread: part.thread.id)
                if let draft = acts.draft(part) { if let d = part.question?.decision { list(d, draft) } else { field(draft) } }
                if visited == nil, Self.acks(part, acts) {
                    Button("Acknowledge", action: acknowledge)
                        .buttonStyle(.walnut(part.decides ? .secondary : .ink, fullWidth: true))
                        .accessibilityHint(part.decides ? OrgDecisionAckKey.hint : "")
                        .accessibilityIdentifier("org.card.ack")
                }
            }
        }
    }

    /// Acknowledge stands on it: it only asks to be read, or its question can be closed with nothing chosen.
    static func acks(_ part: OrgCardFlow.Part, _ acts: OrgCardActs) -> Bool { !part.decides || (part.question != nil && acts.ackDecision != nil) }

    private func field(_ draft: String, edge: MessageBoxEdge = .outlined) -> some View {
        let hint = part.decides ? OrgLight.ownAnswer : "Reply"
        return ReplyBox(placeholder: hint, draftKey: draft, idPrefix: "org.card.reply", scope: acts.scope, fieldLabel: "\(hint): \(part.name)", voiceBox: "thread-card",
                        draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept), requiresWords: false, edge: edge,
                        micRequest: mic, micItself: true, onEnter: { wrote = true; onEnter() }, onMic: { page.speaks = $0 }, answers: page.fields,
                        drew: { part.thread.drawn_to }, handsOver: { page.speech = $0 }) { words, images in
            acts.words(part, words, images)
            // They left the draft with the press, or do once what he said is words too: the next card is there already.
            return false
        }
    }

    /// The words in the field go with his press.
    private func pick(_ option: OrgThread.Option) {
        guard page.goes() else { return }
        page.fields.press([acts.draft(part)].compactMap { $0 }) { words, images, _ in
            acts.pick(part, option, words, images)
            return false
        }
    }

    private func acknowledge() {
        guard page.presses() else { return }
        OrgThreadsPerf.tapped()
        page.fields.press([acts.draft(part)].compactMap { $0 }) { words, images, _ in
            if words.isEmpty, images.isEmpty, page.speech == nil {
                // What he has not had to its end is not read by it: the next of its words come in.
                if !(part.decides ? acts.ackDecision?(part) ?? true : acts.ack(part)) { place.scrollTo(y: OrgCardPaging.next(tall.at, whole: tall.whole, seen: tall.seen)) }
            } else { acts.words(part, words, images) }
            return false
        }
    }
}

/// What a Request says, as the list's own box has it. `options`: with its choices under it, for its height.
struct OrgCardWords: View {
    let part: OrgCardFlow.Part
    let now: Date
    var options = false
    let acts: OrgCardActs

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch part.kind {
            case .approval: OrgThreadApprovals(thread: part.thread, mine: acts.approvals(part))
            case .ack, .words where part.rows.isEmpty:
                if let words = OrgThreadEntries.latestLine(part.thread) ?? part.thread.description {
                    Text(MarkdownParser.inline(words)).handlingFilePathLinks().frame(maxWidth: .infinity, alignment: .leading)
                }
            case .request, .words:
                ForEach(part.rows) { r in
                    OrgLightBox(thread: part.thread, row: r, now: now, taskOf: acts.taskOf, acts: OrgLightActs(), bare: true)
                }
            }
            if options { OrgCardQuestion(part: part) }
            if options, let all = part.question?.decision?.options, !all.isEmpty { OrgLightOptions(choices: all, idPrefix: "org.card.measured") { _ in } }
        }
        .environment(\.orgFeedRow, part.id)
    }
}

/// What it asks, in its own words, right over what he can answer.
private struct OrgCardQuestion: View {
    let part: OrgCardFlow.Part
    var body: some View {
        if let words = part.asks {
            Text(MarkdownParser.inline(words)).font(.headline).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                .handlingFilePathLinks().accessibilityIdentifier("org.card.question")
                .modifier(OrgSightMark(part.thread.id, part.question.flatMap { OrgHadOnScreen.Reply($0.box, on: part.thread.id) }))
        }
    }
}

/// All a Request says, to read down: what a page of the card cannot hold, every row of a long table with it.
private struct OrgCardWhole: View {
    let part: OrgCardFlow.Part
    let now: Date
    let acts: OrgCardActs
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                OrgCardWords(part: part, now: now, acts: acts)
                OrgCardQuestion(part: part)
            }
            .padding(16)
        }
        .environment(\.markdownWhole, true)
        .background(OrgLightLook.card)
        .accessibilityIdentifier("org.card.wholeWords")
    }
}

/// The recording that is kept of what he said to the field `surface`, to hear again. Its Retry stands on the field (`VoiceDictationNotices`).
private struct OrgCardTake: View {
    let surface: String
    @State private var take: VoiceHistoryDetailModel?

    var body: some View {
        HStack {
            if let take {
                Button(take.playing ? "Stop" : "Play recording", systemImage: take.playing ? "stop.fill" : "play.fill") { Task { await take.togglePlayback() } }
                    .buttonStyle(.orgLight(.tinted))
                    .accessibilityIdentifier("org.card.play")
            }
        }
        .task(id: ComposerDrafts.shared.draft(surface)) {
            let kept = await VoicePendingScans.shared.pending(in: .shared).filter { $0.surface == surface }.max { $0.createdAt < $1.createdAt }
            if take?.entry.id != kept?.id { take?.stop(); take = kept.map { .init(entry: .init(id: $0.id, local: $0, remote: nil)) } }
        }
        .onDisappear { take?.stop() }
    }
}
