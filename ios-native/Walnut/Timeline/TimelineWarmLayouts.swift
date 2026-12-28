import UIKit

/// Session pages laid out before they are opened: for each copy held in memory
/// (`SessionPageCopy.held`), a layout actor whose memo already holds the copy's rows parsed and
/// measured. The page that opens takes the actor over, so its first build replays the memo.
///
/// 2026-12-23, build 333 on the phone: a page whose rows were in memory still drew them 156 ms
/// after it began to open. A new page's layout actor started empty, so every open parsed the
/// markdown and measured the text of the whole page again before its first row, against a
/// budget of 0.3 s from the tap. Guard: `TimelineWarmLayoutsTests`.
///
/// A layout ahead is only ever a head start: the actor checks width, text size, titles, switches
/// and each message as it does in an open page, and builds again whatever no longer matches.
/// One actor serves one page (`take` hands it over for good), so two timelines never share one.
@MainActor
final class TimelineWarmLayouts {
    static let shared = TimelineWarmLayouts()

    /// The titles a layout draws can move in a burst (the task list arriving): one pass after it.
    static let settleDelay: Duration = .milliseconds(500)

    private struct Page {
        let engine = TimelineLayoutActor()
        let copy: SessionPageCopy
        /// What its rows were laid out with; nil = not yet.
        var drawn: Facts?
        /// The rows that layout made.
        var ready: Ready?

        /// The titles now, and for a chat with task pills their states: a state moves every turn
        /// and only a pill draws it (the layout then builds only the replies that have one).
        var facts: Facts {
            Facts(titles: TimelineLayoutActor.mentionsVersion,
                  states: copy.showsAbout == true ? TaskMentionResolver.shared.statesVersion : 0)
        }
    }

    private struct Facts: Equatable {
        let titles: Int
        let states: Int
    }

    /// Rows laid out ahead, and the input they were made from.
    struct Ready {
        let input: TimelineInput
        let made: TimelineSnapshot
        /// `RichHTMLHeightCache.generation` when they were.
        let heights: Int

        /// The rows for a page whose input is exactly theirs, else nil: that page is built.
        @MainActor func snapshot(for input: TimelineInput) -> TimelineSnapshot? {
            guard input == self.input else { return nil }
            guard heights != RichHTMLHeightCache.shared.generation else { return made }
            return TimelineLayoutActor.atMeasuredHeights(made)
        }
    }

    /// By timeline scope; `order` newest first, at most `SessionPageCopy.heldCount`.
    private var pages: [String: Page] = [:]
    private var order: [String] = []
    /// The width the last open session page measured at; before one, the window's.
    private var lastWidth: CGFloat?
    private var worker: Task<Void, Never>?
    private var settling = false

    init() {
        NotificationCenter.default.addObserver(
            forName: TaskMentionResolver.didChange, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.titlesMoved() } }
    }

    /// Lay `copy` out in the background. `newest`: ahead of the pages waiting, else behind them.
    func warm(_ copy: SessionPageCopy, sessionId: String, newest: Bool) {
        let scope = TimelineScope.sanitize(sessionId)
        forget(sessionId: sessionId)
        guard newest || order.count < SessionPageCopy.heldCount else { return }
        pages[scope] = Page(copy: copy)
        order.insert(scope, at: newest ? 0 : order.count)
        while order.count > SessionPageCopy.heldCount { pages[order.removeLast()] = nil }
        work()
    }

    /// The layout made ahead for the page that opens now; it is that page's from here on.
    /// `ready`: its rows, when nothing they draw has moved since; else `found` says why not.
    func take(scope: String) -> (engine: TimelineLayoutActor, ready: Ready?, found: String)? {
        order.removeAll { $0 == scope }
        guard let page = pages.removeValue(forKey: scope) else { return nil }
        guard let ready = page.ready else { return (page.engine, nil, "unmade") }
        return page.drawn == page.facts ? (page.engine, ready, "ready") : (page.engine, nil, "titles")
    }

    /// An open session page measures at this width: the next ones will too.
    func measured(width: CGFloat) { lastWidth = width }

    func forget(sessionId: String) { _ = take(scope: TimelineScope.sanitize(sessionId)) }

    func forgetAll() {
        pages = [:]
        order = []
    }

    /// Tests: every layout asked for so far is made.
    func finished() async { await worker?.value }
    func engineForTesting(scope: String) -> TimelineLayoutActor? { pages[scope]?.engine }

    private func titlesMoved() {
        guard !pages.isEmpty, !settling else { return }
        settling = true
        Task {
            try? await Task.sleep(for: Self.settleDelay)
            settling = false
            work()
        }
    }

    /// One page at a time, below the work of the page on screen. A page taken meanwhile keeps
    /// its half-made layout: its own first build waits for it and goes on from there.
    private func work() {
        guard worker == nil else { return }
        worker = Task(priority: .utility) {
            while let (scope, page, input) = next() {
                let facts = page.facts
                let heights = RichHTMLHeightCache.shared.generation
                let made = await page.engine.layOutAhead(input)
                if pages[scope]?.engine === page.engine {
                    pages[scope]?.drawn = facts
                    pages[scope]?.ready = Ready(input: input, made: made, heights: heights)
                }
            }
            worker = nil
        }
    }

    private func next() -> (String, Page, TimelineInput)? {
        guard let scope = order.first(where: { pages[$0].map { $0.drawn != $0.facts } ?? false }), let page = pages[scope],
              let input = input(for: page.copy, scope: scope) else { return nil }
        return (scope, page, input)
    }

    /// The input the page's first build will have (`SessionTimelineBody`): one that differs in
    /// anything keeps the page from drawing these rows in its first frame (`Ready`).
    private func input(for copy: SessionPageCopy, scope: String) -> TimelineInput? {
        let window = UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        guard let width = lastWidth ?? window?.bounds.width, width > 0 else { return nil }
        let settings = ServerClientSettings.shared
        var input = TimelineInput(
            messages: copy.messages, streaming: false, liveText: "", liveTextTruncated: false,
            // Load earlier waits for the server to say it pages (`canPage`).
            activity: nil, showLoadEarlier: false, fromStart: !copy.olderExists,
            width: width, expandedRowIDs: [], scope: scope,
            showWalnutAdditions: settings.showAll, showMessageAbout: copy.showsAbout ?? false,
            showHiddenLines: settings.showHiddenLines, listHidden: settings.listHidden,
            readAloud: ReadAloudRows.shared.openings(in: scope))
        // The size on screen now, never one remembered: a build sets the fonts every timeline
        // measures with (`TimelineTextStyler.adopt`), the page on screen included.
        input.sizeCategory = window?.traitCollection.preferredContentSizeCategory
            ?? UIApplication.shared.preferredContentSizeCategory
        input.wrappedCodeKeys = CodeWrapMemory.shared.keys(scope: scope)
        return input
    }
}
