import SwiftUI

/// Tasks like the one being typed (experiment `project_first_start`), the web's DraftTaskMatches
/// (web/src/components/sessions/DraftTaskMatches.tsx): while he writes a new task, the sheet
/// searches the tasks with the Tasks tab's own search (its quick lane on what the phone holds and
/// the server's `GET /v1/search`, arranged by `SearchArrangement`, the web board's rules) and lists
/// the few that match in the places' slot, right over the Where block. A tap opens that task the
/// way a board row does (`TaskSessionRouter`). The user, 11-24: "I want this to be abel to serach
/// also, user teh same search of the walniut, also I can click and jump to the task, maybe be shift
/// enter".
///
/// The first line of the text is the query, from 3 characters on. Literal hits come first and
/// never move when the search answers; the server's hits that show the words fill the slots left.
/// Hidden (×) until the first line changes. Shift+Enter is the web's alone: the phone's composer
/// takes no key commands.
enum NewTaskMatches {
    /// Rows shown at most.
    static let shown = 4
    /// The query starts at this many characters.
    static let minChars = 3

    /// The first line of the composer text, trimmed: what the search reads ("" below 3 characters).
    static func query(_ text: String) -> String {
        let first = String(text.prefix(while: { !$0.isNewline })).trimmingCharacters(in: .whitespacesAndNewlines)
        return first.count >= minChars ? first : ""
    }

    /// The tasks to show, by the Tasks tab's search rules: literal hits (the query in a title,
    /// project or tag) first, open before done, at most three done inline, then the server's open
    /// hits that show the words; nothing the semantic lane alone found. With none of those, the
    /// done hits that show the words (the web's fold that answers when nothing leads). At most
    /// `shown`.
    ///
    /// The rows the phone found itself are pinned: the server's answer only fills the slots after
    /// them, so a row he is about to tap never moves or goes when the search answers (a task
    /// finished weeks ago, which only the server holds, would otherwise sort into the same three
    /// done slots).
    static func pick(query: String, answer: GlobalSearchResponse?, storeTasks: [WalnutTask]) -> [SearchHit] {
        guard !query.isEmpty else { return [] }
        let local = Array(lead(query, nil, storeTasks).prefix(shown))
        guard let answer else { return local }
        let pinned = Set(local.map(\.id))
        let more = lead(query, answer, storeTasks).filter { !pinned.contains($0.id) }
        return local + more.prefix(shown - local.count)
    }

    private static func lead(_ query: String, _ answer: GlobalSearchResponse?, _ storeTasks: [WalnutTask]) -> [SearchHit] {
        // The quick lane reads every task the phone holds: nothing of the board is above here.
        let arranged = SearchArrangement.arrange(
            query: query, serverRows: answer?.results, responseTasks: answer?.tasks ?? [],
            storeTasks: storeTasks, localDone: storeTasks, visibleTaskIds: [], nothingAbove: false
        )
        return arranged.primary.isEmpty ? arranged.completed : arranged.primary
    }

    /// How many rows fit `room` whole: their height (at least the first row's, which then takes
    /// what it needs), and whether more are below, to scroll to. Never a row cut through its words.
    static func visibleRows(_ heights: [CGFloat], room: CGFloat) -> (height: CGFloat, more: Bool) {
        var height: CGFloat = 0
        var count = 0
        for row in heights {
            if count > 0 && height + row > room { break }
            height += row
            count += 1
        }
        return (height, count < heights.count)
    }

    /// Rows not yet in sight under `visibleBottom` (the list's visible foot, in its own space):
    /// how many, and the first of them, which the header's "N more" scrolls up into sight.
    static func hiddenBelow(_ heights: [CGFloat], visibleBottom: CGFloat) -> (count: Int, first: Int?) {
        var bottom: CGFloat = 0
        var count = 0
        var first: Int?
        for (index, row) in heights.enumerated() {
            bottom += row
            guard bottom > visibleBottom + 0.5 else { continue }
            count += 1
            if first == nil { first = index }
        }
        return (count, first)
    }

    /// A row's words: the task's title (a hit the phone holds no task for: its search row's).
    static func title(_ hit: SearchHit) -> String {
        let title = hit.task?.title ?? hit.row?.title ?? ""
        return title.isEmpty ? "Untitled" : title
    }

    /// What the row does not show, for VoiceOver: its project and whether it is done.
    static func detail(_ hit: SearchHit) -> String {
        var parts: [String] = []
        if let project = hit.task?.project, !project.isEmpty { parts.append(AskProjectName.display(project)) }
        if !hit.isOpen { parts.append("Done") }
        return parts.joined(separator: ", ")
    }

    /// The task a tap opens; the router needs only its id for one the phone does not hold.
    static func task(_ hit: SearchHit) -> WalnutTask {
        hit.task ?? SessionTaskRow.placeholder(id: hit.id, title: hit.row?.type == "task" ? hit.row?.title : nil)
    }
}

/// The places' slot of the new-task page (`ProjectFirstPage`): the matches while there are some,
/// else what the slot holds today (`otherwise`: the places, or Quick chat's chips). It sits at the
/// page's foot right over the Where block, under the mode tiles, so the keyboard never covers it,
/// nothing covers the tiles, and the composer never moves. Mounted for the whole sheet, so its ×
/// and its search outlive a switch to Quick chat and back; `on` says whether it may show.
struct NewTaskMatchesSlot<Otherwise: View>: View {
    /// Start task, nothing being created, and a presenter that can open a task.
    let on: Bool
    /// The phone's tasks (the quick lane), read here so the sheet does not redraw on each change.
    let store: TasksStore?
    /// The height the card may take, header included (the page works it out).
    let room: CGFloat
    /// The card takes all of `room` (a page too short for the tiles and a row: it scrolls them away).
    var fillsRoom = false
    let onOpen: (WalnutTask) -> Void
    /// What the card shows ("" = no card), so the page can keep it in view.
    @Binding var shownKey: String
    @ViewBuilder let otherwise: () -> Otherwise

    /// The Tasks tab's server search, one per sheet.
    @State private var search = GlobalSearchModel()
    /// The query the × hid the list for, until the query changes.
    @State private var hiddenQuery: String?
    /// The row whose task is being opened (its session looked up).
    @State private var openingId: String?
    /// Each row's height as drawn (titles wrap), to fit whole rows.
    @State private var rowHeights: [String: CGFloat] = [:]
    /// The list's visible foot in its own space, as it scrolls (nil: not scrolled yet).
    @State private var visibleBottom: CGFloat?

    /// The card's own height around its rows: the header (its caption and the × square) and the
    /// padding under the last row.
    static var chrome: CGFloat { Theme.Control.target + Theme.Space.xs }

    var body: some View {
        let query = on ? NewTaskMatches.query(ComposerDrafts.shared.draft(ContentActionLink.newSessionDraftKey)) : ""
        let hits: [SearchHit] = query.isEmpty || hiddenQuery == query
            ? [] : NewTaskMatches.pick(query: query, answer: search.answer(for: query), storeTasks: store?.tasks ?? [])
        let heights: [CGFloat] = hits.map { rowHeights[$0.id] ?? Theme.Control.height }
        let fit = NewTaskMatches.visibleRows(heights, room: room - Self.chrome)
        // Tall enough for the tallest row too, where the room allows, so "N more" can bring any
        // row whole into sight; a row that peeks under the whole ones reads as more to scroll to.
        let frameHeight = max(fit.height, min(heights.max() ?? 0, room - Self.chrome))
        let ids: String = hits.map(\.id).joined(separator: ",")
        let key: String = hits.isEmpty ? "" : "\(ids)|\(Int(fit.height))"
        Group {
            if hits.isEmpty {
                otherwise()
            } else {
                card(hits, query: query, rowsHeight: frameHeight, wholeHeight: fit.height,
                     hidden: NewTaskMatches.hiddenBelow(heights, visibleBottom: visibleBottom ?? fit.height))
            }
        }
        .onChange(of: query, initial: true) { _, typed in
            // A changed line shows the list again, even one he hid earlier.
            if typed != hiddenQuery { hiddenQuery = nil }
            search.schedule(typed)
        }
        .onChange(of: key, initial: true) { _, now in shownKey = now }
    }

    private func card(_ hits: [SearchHit], query: String, rowsHeight: CGFloat, wholeHeight: CGFloat,
                      hidden: (count: Int, first: Int?)) -> some View {
        let shape = Theme.Radius.shape(Theme.Radius.md)
        return ScrollViewReader { proxy in
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: Theme.Space.sm) {
                    Text("Tasks like this")
                        .font(Theme.TextSize.sm.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    // Always said while rows wait below: with the keyboard up the card holds one
                    // whole row, and its blank foot read as "that is all" (2026-12-01 review). In
                    // the header, the one line every card has room for.
                    if hidden.count > 0, let first = hidden.first, first < hits.count {
                        Button {
                            withAnimation(.snappy) { proxy.scrollTo(hits[first].id, anchor: .bottom) }
                        } label: {
                            HStack(spacing: Theme.Space.xxs) {
                                Text("\(hidden.count) more")
                                Image(systemName: "chevron.down").font(Theme.Glyph.xs.font(.semibold))
                                    .accessibilityHidden(true)
                            }
                        }
                        .buttonStyle(.walnut(.tool, size: .small))
                        // Half the 8 pt gap toward the × beside it.
                        .walnutTouchRoom(WalnutTouchRoom(trailing: 4))
                        .accessibilityLabel("\(hidden.count) more tasks like this")
                        .accessibilityHint("Scrolls to them")
                        .accessibilityIdentifier("newTask.matches.more")
                    }
                    NoticeCloseButton("newTask.matches.close", label: "Hide tasks like this") { hiddenQuery = query }
                }
                .padding(.horizontal, Theme.Space.md)
                // One height with "N more" or without (`chrome`): the × reaches 12 pt above and
                // below its glyph, which fills it.
                .frame(minHeight: Theme.Control.target)
                // A plain stack: at most four rows. Its height is whole rows; past them it
                // scrolls, the header says how many more and its bar flashes (no fade: it washed out the row
                // "N more" had just brought in, review 2026-12-01).
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(hits) { hit in
                            row(hit)
                                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowHeights[hit.id] = $0 }
                                .id(hit.id)
                        }
                    }
                }
                .frame(height: rowsHeight)
                .scrollBounceBehavior(.basedOnSize)
                .scrollIndicators(hidden.count > 0 ? .visible : .automatic)
                .scrollIndicatorsFlash(trigger: hidden.count > 0)
                .onScrollGeometryChange(for: CGFloat.self) { geometry in
                    geometry.visibleRect.maxY
                } action: { _, bottom in
                    visibleBottom = bottom
                }
            }
            .padding(.bottom, Theme.Space.xs)
            .frame(minHeight: fillsRoom ? room : nil, alignment: .top)
            // A menu's corner and edge, as the composer's `@` list over its box (`ComposerSuggestList`).
            .background(Color(.systemBackground), in: shape)
            .overlay(shape.strokeBorder(Color(.separator), lineWidth: 1))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Tasks like this")
            .accessibilityIdentifier("newTask.matches")
        }
    }

    /// One task: its title in full, a check when it is done; a tap opens it.
    private func row(_ hit: SearchHit) -> some View {
        let title = NewTaskMatches.title(hit)
        let detail = NewTaskMatches.detail(hit)
        return Button {
            openingId = hit.id
            AppLog.info("session", "task matches: opened an existing task", ["taskId": hit.id])
            onOpen(NewTaskMatches.task(hit))
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.sm) {
                if !hit.isOpen {
                    Image(systemName: "checkmark")
                        .font(Theme.Glyph.sm.font(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }
                Text(title)
                    .font(Theme.TextSize.lg)
                    .foregroundStyle(hit.isOpen ? Color.primary : Color.secondary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if openingId == hit.id {
                    ProgressView().controlSize(.small)
                }
            }
            .padding(.horizontal, Theme.Space.md)
            .padding(.vertical, Theme.Space.m)
            .frame(maxWidth: .infinity, minHeight: Theme.Control.height, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(detail.isEmpty ? title : "\(title), \(detail)")
        .accessibilityHint("Opens this task")
        .accessibilityIdentifier("newTask.match.\(hit.id)")
    }
}
