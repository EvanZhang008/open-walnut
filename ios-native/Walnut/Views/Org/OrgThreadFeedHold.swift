import Combine
import SwiftUI
import UIKit

/// The memory of one visit of a Threads list that never jumps (experiment `threads_feed_stable`,
/// `OrgThreadFeed`): the order each group was drawn in, what each open group drew, the cards
/// waiting behind a dot, where everything was laid out, and the scroll keeper. A reference, written
/// as the list draws and lays out, so a write never redraws the list (the list draws again only when
/// `changed` says the waiting cards or the top dot changed). Gone with the screen: a fresh open
/// draws the server's order.
@MainActor
final class OrgThreadFeedHold {
    /// The coordinate space of the list's content (its padded stack): frames there move only when
    /// the layout does, never with his scroll.
    static let space = "org.threads.feed"
    /// The key a group head's frame is kept under (its cards are kept under their thread ids).
    static func headKey(_ section: String) -> String { "head|\(section)" }

    /// The order this visit drew each section in (`keptOrder`), waiting cards included.
    private var kept: [String: [String]] = [:]
    /// What each card was placed by (`OrgThreadFeed.placeKey`): new content makes it enter its group
    /// again, once he does not see it (he may be reading it, or typing in it).
    private var placed: [String: String] = [:]
    /// What the last live draw drew in each open section; nil before the first one he sees (the
    /// cards hidden, the phone's own copy before a read: nothing waits on the first draw).
    private var drawn: [String: Set<String>]?
    private var open: Set<String> = []
    /// The sections in the order the list draws them.
    private var sectionOrder: [String] = []
    /// Cards he landed himself (a dot, a jump to one), drawn on the next draw.
    private(set) var free: Set<String> = []
    /// When he last acted on each card (an answer, an Acknowledge, his words): for `actedSeconds`
    /// after, it is never held behind a dot (its own act may move it into a group he sees).
    private var actedAt: [String: Date] = [:]
    static let actedSeconds: TimeInterval = 10
    /// The cards waiting now, at their places.
    private(set) var waiting: [(id: String, place: OrgThreadFeed.Place)] = []
    /// Cards for him that landed above the view, not in view since (the top dot names the first).
    private(set) var unseen: [String] = []
    /// What each card asked him to decide at the last draw (`question`).
    private var asked: [String: String] = [:]
    /// The cards of `unseen` there for a new question of theirs, not as new cards.
    private var asking: Set<String> = []
    /// Cards whose new question came at a top he could see: laid out, it may have come in over what he sees
    /// (his field holds the screen), and only then is it known. Till he scrolls himself.
    private var askedInSight: Set<String> = []
    /// How each entering card last landed, so a landing is logged once, not once a frame.
    private var logged: [String: OrgThreadFeed.Landing] = [:]

    /// One row as laid out, in the content's space, and the view that reported it (a card can be
    /// drawn twice for a moment, as it leaves one group and enters another).
    private struct Row { let by: UUID; let frame: CGRect }
    /// Every row he reads by: each card under its id (a copy, under its own key), each group head
    /// under `headKey`.
    private var rows: [String: Row] = [:]
    /// Where the list's rows end (its stack, less its padding).
    private var contentEnd: CGFloat?
    /// The part of the content he sees (above the bars drawn over it); nil before the first reading.
    private var view: ClosedRange<CGFloat>?
    private var offset: CGFloat = 0
    weak var scroll: UIScrollView?
    /// Where the pinned rows of a tall card stand (`OrgCardPins`).
    let pins = OrgPinBand()
    /// The field of a card he last typed in (`OrgThreadFeedScrollProbe` tells it).
    /// What he saw as he went into it he has seen: the keyboard that pushes it up makes it no news.
    weak var field: UIView? { didSet { askedInSight = [] } }
    /// The cards' boxes he speaks into now, till their words are in (`ReplyBox` tells it).
    private var dictating: Set<ObjectIdentifier> = []
    /// He stopped typing or speaking in a card: what waited may show (`isDue`).
    let freed = PassthroughSubject<Void, Never>()
    /// The order drawn is not the list's true one (a card kept its place this visit).
    private var behind = false
    /// He left the app; back in it, the first news read soon after is drawn in its true order too.
    private(set) var away = false
    private var backUntil = Date.distantPast
    static let backSeconds: TimeInterval = 10

    /// The list is drawn in its true order now, new cards in it (`OrgThreadFeed.showsNewAtTop`).
    private var showsNew: Bool {
        OrgThreadFeed.showsNewAtTop(atTop: (view?.lowerBound ?? .infinity) <= 1, typing: typing)
    }
    var isWriting: Bool { typing }
    private var typing: Bool { field?.isFirstResponder == true || !dictating.isEmpty }
    func dictates(_ box: AnyObject, _ on: Bool) {
        if on { dictating.insert(ObjectIdentifier(box)); pickAnchor() } else if dictating.remove(ObjectIdentifier(box)) != nil { freed.send() }
    }
    /// The cards he wrote or spoke in this visit: each stands where it stood then, whatever the server says
    /// of its thread, till he puts it away (Clear all, Snooze), comes back to the app, or opens the page anew.
    /// Words a card kept from another visit are none of this: he is not in its field.
    private(set) var wrote: Set<String> = []
    /// The last of them.
    private var wroteLast: String?
    /// The sections as last drawn.
    private var last: OrgThreadModel.Sections?
    /// The card he is in now.
    private var writingIn: String? { typing ? wroteLast : nil }
    func isWriting(in id: String) -> Bool { writingIn == id }
    /// The keyboard, or his voice, is in card `id`.
    /// `row`: the field's own row (`fieldKey`), which holds the screen meanwhile.
    func writes(in id: String, row: String) { wrote.insert(id); wroteLast = id; fieldRow = row; pickAnchor() }
    /// The row of the field he last wrote in.
    private var fieldRow: String?
    /// A field's key among the rows: no card's, so only his typing in it makes it hold the screen.
    static func fieldKey(_ id: String) -> String { "field|\(id)" }
    /// Card `id` stands where it is as well: he goes on with it there (his Reopen).
    func stands(_ id: String) { wrote.insert(id) }
    /// `s` with the cards he wrote in where they stood (`OrgThreadFeed.keep`); one that is gone from `s`
    /// goes once he is out of it.
    func keep(_ s: OrgThreadModel.Sections, now: Date) -> OrgThreadModel.Sections {
        guard !wrote.isEmpty, let last else { last = s; return s }
        let there = Set(OrgThreadFeed.parts.flatMap { s[keyPath: $0] }.map(\.id))
        let here = writingIn
        let kept = OrgThreadFeed.keep(wrote.filter { there.contains($0) || $0 == here }, in: s, as: last, now: now)
        self.last = kept
        return kept
    }
    /// These go to their own groups now, never the one he is in.
    func letGo(where goes: (String) -> Bool) { let here = writingIn; wrote = wrote.filter { $0 == here || !goes($0) } }

    /// The list should draw again: it shows new cards now, and does not yet.
    var isDue: Bool { showsNew && (behind || !waiting.isEmpty) }

    /// The row the screen is held by, the view that reported it and where its top was laid out.
    private var anchor: (key: String, by: UUID, y: CGFloat)?
    /// The offset his last scroll report read (apart from `offset`, which a draw's reading moves too).
    private var scrolledAt: CGFloat?
    /// A scroll the page runs (a reveal, a fold's, a dot's jump) or a pull to refresh: never corrected
    /// mid-way; the row at the top is picked again once it ends.
    private var quietUntil = Date.distantPast
    /// It moved the scroll itself by so much, so that what he sees stays: no speed of his.
    var shifted: (CGFloat) -> Void = { _ in }
    /// A glide the list runs (rows leaving): the first correction meanwhile glides with it.
    private var glide: (until: Date, seconds: TimeInterval)?

    var waitingIDs: Set<String> { Set(waiting.map(\.id)) }
    var dots: [OrgThreadFeed.Dot] { OrgThreadFeed.dots(waiting) }
    /// A decision goes before a card that is only new.
    var topDot: String? { unseen.first { asked[$0] != nil } ?? unseen.first }
    var topDotWord: String { OrgThreadFeed.topDotWord(decision: topDot.map { asked[$0] != nil } == true) }
    var topDotLabel: String { topDot.map(asking.contains) == true ? OrgThreadFeed.topQuestionLabel : OrgThreadFeed.topDotLabel }

    /// The decision card `t` puts to him, as it is worded; nil: none. Pure.
    static func question(_ t: OrgThread) -> String? {
        t.state == "needs" && t.closed == nil ? ([t.ask ?? ""] + (t.options ?? []).map(\.label)).joined(separator: "\n") : nil
    }

    /// A question that comes to a card he reads or types in stands at the card's top: with that top above what
    /// he sees, the top dot says so (2026-12-24: it came while he typed further down, and nothing showed it).
    private func noteQuestions(_ all: [OrgThread], forHim: (OrgThread) -> Bool) {
        for t in all where drawn != nil {
            guard let q = Self.question(t), q != asked[t.id], forHim(t), !unseen.contains(t.id) else { continue }
            if !noteAbove(t.id) { askedInSight.insert(t.id) }
        }
        asked = Dictionary(all.compactMap { t in Self.question(t).map { (t.id, $0) } }) { a, _ in a }
        // Answered lower in the card, taken back, closed: nothing to go to.
        let over = asking.filter { asked[$0] == nil }
        unseen.removeAll { over.contains($0) }
        askedInSight = askedInSight.filter { asked[$0] != nil }
    }
    /// The question of card `id` is over what he sees, the card itself still in sight: the top dot says so.
    private func noteAbove(_ id: String) -> Bool {
        guard let view, let r = rows[id], r.frame.minY < view.lowerBound - 1, r.frame.maxY > view.lowerBound + 1 else { return false }
        unseen.append(id)
        asking.insert(id)
        return true
    }

    /// How many cards of section `key` wait (its head counts them).
    func waitingCount(_ key: String) -> Int { waiting.filter { $0.place.section == key }.count }

    /// The dot that sits under card `id` (it is the card before the place), over it (the card after,
    /// with none before), or under the section head `key` (no card drawn around the place).
    func dot(after id: String) -> OrgThreadFeed.Dot? { dots.first { $0.place.after == id } }
    func dot(before id: String) -> OrgThreadFeed.Dot? { dots.first { $0.place.after == nil && $0.place.before == id } }
    func dot(underHead key: String) -> OrgThreadFeed.Dot? {
        dots.first { $0.place.section == key && $0.place.after == nil && $0.place.before == nil && rows[Self.headKey(key)] != nil }
    }
    /// The dots of sections none of whose rows is drawn (Needs you (or Done) empty till now): each
    /// at the height its section will start, in the content's space (web FeedDots' root layer).
    var layerDots: [(dot: OrgThreadFeed.Dot, y: CGFloat)] {
        dots.compactMap { d in
            guard d.place.after == nil, d.place.before == nil, rows[Self.headKey(d.place.section)] == nil,
                  let y = start(of: d.place.section) else { return nil }
            return (d, y)
        }
    }

    /// The section card `id` is kept in this visit (the top dot opens it when it is folded).
    func section(of id: String) -> String? { kept.first { $0.value.contains(id) }?.key }
    /// The cards of the section holding `id` in the order they are drawn, the waiting ones out.
    func drawnOrder(containing id: String) -> [String]? {
        guard let key = section(of: id), let list = kept[key] else { return nil }
        let wait = waitingIDs
        return list.filter { !wait.contains($0) }
    }

    // MARK: - Drawing

    /// `lists` (each section by the server's key, in the list's order; `open`: the sections whose
    /// cards are drawn), kept in this visit's order and with the cards that wait taken out. `live`:
    /// he sees this draw (the cards shown, a read in), else nothing waits and it is no first draw yet.
    /// `order`: every head the list draws, in its order (Watching and Pending triage too, which hold
    /// no feed section), else the sections'. `forHim`: a card the server shows him
    /// (one landing above the view is marked by the top dot). `focus`: a card opened from elsewhere lands first.
    func arrange(_ lists: [(key: String, cards: [OrgThread])], open: Set<String>, live: Bool, focus: String?,
                 order: [String]? = nil, forHim: (OrgThread) -> Bool) -> [String: [OrgThread]] {
        if let focus { free.insert(focus) }
        readView()
        if live, showsNew {
            startOver()
            unseen = []
        } else if live, Date() < backUntil, !typing, Set(lists.flatMap(\.cards).map(OrgThreadFeed.placeKey)) != Set(placed.values) {
            startOver()
            backUntil = .distantPast
        }
        var out: [String: [OrgThread]] = [:]
        var now: [String: String] = [:]
        var stays: Set<String> = []
        for t in lists.flatMap(\.cards) {
            let key = OrgThreadFeed.placeKey(t)
            if let was = placed[t.id], was != key, inView(t.id) { now[t.id] = was; stays.insert(t.id) } else { now[t.id] = key }
        }
        for (key, list) in lists {
            out[key] = OrgThreadFeed.keptOrder(list, drawn: kept[key]?.map { placed[$0] ?? $0 }, key: { now[$0.id] ?? $0.id }, held: stays)
        }
        let again = Set(now.filter { placed[$0.key] != nil && placed[$0.key] != $0.value }.keys)
        drawn = drawn?.mapValues { $0.subtracting(again) }
        placed = now
        kept = out.mapValues { $0.map(\.id) }
        behind = lists.contains { $0.cards.map(\.id) != kept[$0.key] }
        sectionOrder = order ?? lists.map(\.key)
        self.open = open
        guard live else {
            drawn = nil
            waiting = []
            free = []
            return out
        }
        let decided = decide()
        let wait = Set(decided.waiting.map(\.id))
        waiting = decided.waiting
        let all = lists.flatMap(\.cards)
        for (id, how) in decided.landed where how == .above && !unseen.contains(id) {
            if let t = all.first(where: { $0.id == id }), forHim(t) { unseen.append(id) }
        }
        noteQuestions(all, forHim: forHim)
        let present = Set(all.map(\.id))
        unseen.removeAll { !present.contains($0) }
        asking.formIntersection(unseen)
        logged = logged.filter { wait.contains($0.key) }
        // What he landed is drawn now: from here on it is a card like the rest (web useFeedHold).
        free = []
        var next: [String: Set<String>] = [:]
        for key in open { next[key] = Set((out[key] ?? []).map(\.id)).subtracting(wait) }
        drawn = next
        return out.mapValues { $0.filter { !wait.contains($0.id) } }
    }

    /// Where section `key` starts: under its head; a section not drawn yet (Needs you was empty) just
    /// above the next one drawn (web placeY).
    private func start(of key: String) -> CGFloat? {
        if let head = rows[Self.headKey(key)] { return head.frame.maxY }
        guard let i = sectionOrder.firstIndex(of: key) else { return nil }
        for next in sectionOrder[(i + 1)...] {
            if let head = rows[Self.headKey(next)] { return head.frame.minY - 4 }
        }
        return nil
    }

    /// Of the sections, the cards new to an open section the last draw drew and how each lands now.
    private func decide() -> (waiting: [(id: String, place: OrgThreadFeed.Place)], landed: [(String, OrgThreadFeed.Landing)]) {
        guard let drawn else { return ([], []) }
        var waiting: [(id: String, place: OrgThreadFeed.Place)] = []
        var landed: [(String, OrgThreadFeed.Landing)] = []
        var end: CGFloat = contentEnd ?? 0
        for r in rows.values where r.frame.maxY > end { end = r.frame.maxY }
        let view = self.view ?? 0...0
        for key in sectionOrder where open.contains(key) {
            guard let list = kept[key], let before = drawn[key] else { continue }
            let keptHere = before.intersection(list)
            for id in list where !before.contains(id) {
                let place = OrgThreadFeed.place(of: id, in: list, drawn: keptHere, section: key)
                let how: OrgThreadFeed.Landing
                if free.contains(id) || actedLately(id) || self.view == nil {
                    how = .now
                } else {
                    let y = OrgThreadFeed.placeY(place, frame: { self.rows[$0]?.frame }, start: start(of: key))
                    how = OrgThreadFeed.landing(y: y, view: view, rowAbove: y.map { rowAbove($0, top: view.lowerBound) } ?? false, contentEnd: end)
                    if logged[id] != how {
                        logged[id] = how
                        AppLog.info("org", "feed card enters", ["threadId": id, "section": key, "landing": "\(how)",
                                                                "y": y.map { "\(Int($0))" } ?? "none",
                                                                "view": "\(Int(view.lowerBound))...\(Int(view.upperBound))", "end": "\(Int(end))"])
                    }
                }
                if how == .wait { waiting.append((id, place)) } else { landed.append((id, how)) }
            }
        }
        return (waiting, landed)
    }

    /// He sees some of card `id`.
    private func inView(_ id: String) -> Bool {
        guard let view, let f = rows[id]?.frame else { return false }
        return f.maxY > view.lowerBound + 1 && f.minY < view.upperBound - 1
    }

    /// A row he sees ends at or above `y` (web landingAt).
    private func rowAbove(_ y: CGFloat, top: CGFloat) -> Bool {
        rows.values.contains { $0.frame.maxY > top + 1 && $0.frame.maxY <= y + 1 }
    }

    /// He acted on card `id` (an answer, an Acknowledge, his words).
    func acted(_ id: String) { actedAt[id] = Date(); OrgHisScroll.pressed() }
    private func actedLately(_ id: String) -> Bool {
        guard let at = actedAt[id] else { return false }
        return Date().timeIntervalSince(at) < Self.actedSeconds
    }

    /// His tap on a dot: these cards are drawn now, under the row above the dot, which holds the screen
    /// (held by the one below it, they would land above what he sees).
    func land(_ ids: [String]) {
        free.formUnion(ids)
        guard let place = waiting.first(where: { ids.contains($0.id) })?.place,
              let y = OrgThreadFeed.placeY(place, frame: { self.rows[$0]?.frame }, start: start(of: place.section)),
              let above = rows.filter({ $0.value.frame.height > 0 && $0.value.frame.maxY <= y + 1 }).max(by: { $0.value.frame.maxY < $1.value.frame.maxY })
        else { return }
        anchor = (above.key, above.value.by, above.value.frame.minY)
    }
    /// The next draw is in the list's true order with every card in it, as a fresh open.
    private func startOver() {
        kept = [:]
        placed = [:]
        drawn = nil
    }
    /// The app went to the background (never a glance at the notifications).
    func left() { away = true }
    /// He is back in the app: true order again (the row he was at still holds the screen), and so is the
    /// news it reads now, unless he types in a card. Returns whether the list should draw again.
    func returned() -> Bool {
        guard away else { return false }
        away = false
        guard !typing else { return false }
        backUntil = Date().addingTimeInterval(Self.backSeconds)
        let stood = !wrote.isEmpty
        wrote = []
        guard behind || stood || !waiting.isEmpty else { return false }
        startOver()
        return true
    }
    /// He reached the card the top dot named.
    func seen(_ id: String) { unseen.removeAll { $0 == id } }

    // MARK: - Layout and the scroll keeper

    /// Row `key` was laid out at `frame` (the content's space) by view `by`: when it is the row the
    /// screen is held by and it moved, the content above it changed, so the scroll moves with it and
    /// every row he sees keeps its place on screen (web useScrollAnchor `still`); at the very top, where
    /// new cards show, the list stays at its top.
    func laidOut(_ key: String, by: UUID, frame: CGRect) {
        rows[key] = Row(by: by, frame: frame)
        guard let a = anchor else { if view != nil { pickAnchor() }; return }
        guard a.key == key else { return }
        // Another view reports the held row's key (the card drawn again in another group): that is
        // no move of the content above it; the screen is held by the row at the top now instead.
        guard a.by == by else { pickAnchor(); return }
        guard abs(frame.minY - a.y) > 0.5 else { return }
        anchor = (key, by, frame.minY)
        shift(by: frame.minY - a.y)
    }

    /// The content above what holds the screen changed by `dy`: the scroll moves with it.
    private func shift(by dy: CGFloat) {
        guard !showsNew, let scroll, scroll.window != nil, !quiet(scroll) else { return }
        // Never above the content's top; its end may not be measured yet in this pass, so never clamped there.
        let y = max(scroll.contentOffset.y + dy, -scroll.adjustedContentInset.top)
        let moved = y - scroll.contentOffset.y
        offset = y
        if let v = view { view = (v.lowerBound + moved)...(v.upperBound + moved) }
        shifted(moved)
        let to = CGPoint(x: scroll.contentOffset.x, y: y)
        if let g = glide, g.until > Date() {
            // The rows above glide away (SwiftUI easeInOut): the scroll glides with them, so what he
            // sees stays. Only this one correction: a later one comes from something else.
            glide = nil
            UIView.animate(withDuration: g.seconds, delay: 0, options: [.curveEaseInOut, .allowUserInteraction, .beginFromCurrentState]) {
                scroll.contentOffset = to
            }
        } else {
            scroll.contentOffset = to
        }
    }

    /// The view that reported row `key` is gone; a frame a newer view reported stays.
    func gone(_ key: String, by: UUID) {
        guard rows[key]?.by == by else { return }
        rows[key] = nil
        if anchor?.key == key { anchor = nil; pickAnchor() }
    }

    /// The list's rows end at `y`.
    func laidOut(contentEnd y: CGFloat) { contentEnd = y }

    /// He taps group head `key` to open or fold it: the screen is held by that head, so what opens
    /// opens under it and nothing he tapped moves (web: a fold keeps its clicked row in place).
    func hold(head key: String) {
        if let r = rows[Self.headKey(key)] { anchor = (Self.headKey(key), r.by, r.frame.minY) }
    }

    /// He opens or folds something in the card of row `id` (Earlier, a conversation, its Description, a Reply): that card
    /// holds the screen by its own top until he scrolls, so it opens under what he pressed. Held by the card
    /// below, the page went along with it to the end of what he had opened (2026-12-23). A field he types in
    /// goes first.
    func hold(card id: String?) {
        guard let id, let r = rows[id] else { return }
        if typing, let field = fieldRow, inView(field) { return }
        anchor = (id, r.by, r.frame.minY)
    }

    /// His words leave field `row` for the card over it: the field holds the screen.
    func hold(field row: String) { if inView(row), let r = rows[row] { anchor = (row, r.by, r.frame.minY) } }

    /// The list glides for `seconds` (greyed cards leaving together): the first
    /// correction meanwhile glides too.
    func gliding(_ seconds: TimeInterval) { glide = (Date().addingTimeInterval(seconds), seconds) }

    /// A conversation of card `key`, all of it above what he sees, grew by `dy`. The card stands where
    /// it was, so when the screen is held by it alone its own report says nothing of it.
    func grewAbove(in key: String, by dy: CGFloat) {
        guard anchor?.key == key, abs(dy) > 0.5 else { return }
        shift(by: dy)
    }

    /// The page scrolls itself now (`pageScrolls`): nothing holds the screen.
    var isPaging: Bool { Date() < quietUntil }

    /// The page scrolls itself for a moment (a reveal, a dot's jump): no correction meanwhile.
    func pageScrolls(_ seconds: TimeInterval = 0.6) { quietUntil = max(quietUntil, Date().addingTimeInterval(seconds)) }

    private func quiet(_ s: UIScrollView) -> Bool {
        if s.refreshControl?.isRefreshing == true { return true }
        if s.contentOffset.y < -s.adjustedContentInset.top - 0.5 { return true }
        return Date() < quietUntil
    }

    /// The scroll view's own reading when it is found: its content offset and the insets of the bars
    /// drawn over it (the header, the composer, the tab bar), in the content's own space.
    private func readView() {
        guard let s = scroll, s.window != nil else { return }
        offset = s.contentOffset.y
        let top = s.contentOffset.y + s.adjustedContentInset.top
        view = top...max(top, s.contentOffset.y + s.bounds.height - s.adjustedContentInset.bottom)
    }

    /// His scroll (or the page's own): the view moved, so the screen is held by the row now at its
    /// top. Returns whether the list should draw again (he is back at the very top, a waiting card's
    /// place left the view, or the card the top dot names came into view).
    func scrolled(offset: CGFloat, view: ClosedRange<CGFloat>) -> Bool {
        let ours = self.offset
        if let s = scroll, s.window != nil {
            readView()
        } else {
            self.offset = offset
            self.view = view
        }
        // Moved since his last scroll report (a draw's own reading in between notwithstanding).
        let moved = scrolledAt.map { abs(self.offset - $0) > 0.5 } ?? true
        scrolledAt = self.offset
        // Not his finger and not our own write: the page scrolls itself; hold off till it ends.
        if moved, abs(self.offset - ours) > 0.5, let s = scroll, s.window != nil, !s.isTracking, !s.isDecelerating, !OrgThreadsPerf.movesAsHis { pageScrolls(0.3) }
        if moved || anchor == nil { pickAnchor() }
        // His own scroll: from here on he reads, and nothing he sees moves.
        if scroll?.isTracking == true { backUntil = .distantPast }
        if isDue { return true }
        if scroll?.isTracking == true { askedInSight = [] }
        let above = askedInSight.filter(noteAbove)
        askedInSight.subtract(above)
        if !above.isEmpty { return true }
        guard !waiting.isEmpty || !unseen.isEmpty, let view = self.view else { return false }
        let before = waiting.map(\.id)
        let now = decide().waiting.map(\.id)
        let saw = unseen.filter { id in rows[id].map { $0.frame.minY >= view.lowerBound - 1 && $0.frame.minY < view.upperBound - 1 } ?? false }
        unseen.removeAll { saw.contains($0) }
        return before != now || !saw.isEmpty
    }

    /// The card at the top of what he sees, for the list to come back to; nil at the list's very top.
    var topCard: String? {
        guard let view, let s = scroll, s.contentOffset.y > -s.adjustedContentInset.top + 1 else { return nil }
        let cards = rows.filter { !$0.key.contains("|") && $0.value.frame.height > 0 && $0.value.frame.maxY > view.lowerBound + 1 }
        return cards.min { $0.value.frame.minY < $1.value.frame.minY }?.key
    }

    /// The card he reads with its title scrolled away: the page's bar says it (`TaskThreadsSheet`).
    var cardPastItsTitle: String? {
        guard let view, let id = topCard, let r = rows[id], r.frame.height > Self.lineHeight, r.frame.minY < view.lowerBound - Self.titleHeight else { return nil }
        return id
    }
    private static let titleHeight: CGFloat = 40
    /// A card folded to its line is no card he is in.
    private static let lineHeight: CGFloat = 160

    /// The row the screen is held by: the first he sees whole from its top, else the one the top
    /// edge cuts (web pickAnchor with `still`). While he types or speaks in a field in sight, that field
    /// by its top: held by a row under it, a field that grew a line slid up under the bar (2026-12-23), and
    /// one that a growing answer stands over would slide down.
    fileprivate func pickAnchor() {
        guard let view else { anchor = nil; return }
        if typing, let key = fieldRow, inView(key), let r = rows[key] { anchor = (key, r.by, r.frame.minY); return }
        var whole: (key: String, by: UUID, y: CGFloat)?
        var cut: (key: String, by: UUID, y: CGFloat)?
        for (key, r) in rows where !key.hasPrefix(Self.fieldKey("")) {
            let f = r.frame
            guard f.height > 0, f.maxY > view.lowerBound + 1, f.minY < view.upperBound - 1 else { continue }
            if f.minY >= view.lowerBound - 1 {
                if whole.map({ f.minY < $0.y }) ?? true { whole = (key, r.by, f.minY) }
            } else if cut.map({ f.minY < $0.y }) ?? true {
                cut = (key, r.by, f.minY)
            }
        }
        anchor = whole ?? cut
    }
}

/// Finds the scroll view the list is drawn in, for the scroll keeper (`OrgThreadFeedHold.scroll`), and
/// the field in it he types in (`OrgThreadFeedHold.field`).
struct OrgThreadFeedScrollProbe: UIViewRepresentable {
    let hold: OrgThreadFeedHold

    func makeUIView(context: Context) -> Probe { Probe(hold: hold) }
    func updateUIView(_ view: Probe, context: Context) { view.hold = hold }

    final class Probe: UIView {
        weak var hold: OrgThreadFeedHold?
        init(hold: OrgThreadFeedHold) {
            self.hold = hold
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            for (name, does) in [(UITextView.textDidBeginEditingNotification, #selector(began)), (UITextField.textDidBeginEditingNotification, #selector(began)),
                                 (UITextView.textDidEndEditingNotification, #selector(ended)), (UITextField.textDidEndEditingNotification, #selector(ended))] {
                NotificationCenter.default.addObserver(self, selector: does, name: name, object: nil)
            }
        }
        @objc private func ended(_ note: Notification) {
            if let field = note.object as? UIView, field === hold?.field { hold?.freed.send() }
        }
        @objc private func began(_ note: Notification) {
            guard let field = note.object as? UIView, let scroll = hold?.scroll, field.isDescendant(of: scroll) else { return }
            hold?.field = field
            hold?.pickAnchor()
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            var v = superview
            while let s = v, !(s is UIScrollView) { v = s.superview }
            MainActor.assumeIsolated { hold?.scroll = v as? UIScrollView }
            // Read once it is laid out, never inside the draw that placed it.
            if OrgPins.on, let hold { Task { @MainActor in hold.pins.read(hold.scroll) } }
        }
    }
}

/// The one plain red dot where new cards wait (rule 17: no number, no word): a button that takes no
/// room, centred across the list's width; his tap draws them there. `above`: the one for what is above.
struct OrgThreadFeedDot: View {
    let label: String
    var identifier = "org.threads.feedDot"
    /// What waits above what he sees, by its word: an arrow says where. A bare dot there read as a stain
    /// (his screenshots, 2026-12-25).
    var above: String? = nil
    let onTap: () -> Void

    init(dot: OrgThreadFeed.Dot, onTap: @escaping () -> Void) {
        self.init(label: OrgThreadFeed.dotLabel(dot.ids.count), onTap: onTap)
    }

    init(label: String, identifier: String = "org.threads.feedDot", above: String? = nil, onTap: @escaping () -> Void) {
        self.label = label
        self.identifier = identifier
        self.above = above
        self.onTap = onTap
    }

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 6) {
                if above != nil { Image(systemName: "chevron.up").font(.footnote.weight(.semibold)).foregroundStyle(.primary) }
                Circle().fill(Theme.needsText).frame(width: above != nil ? 8 : 10, height: above != nil ? 8 : 10)
                if let above { Text(above).font(.footnote.weight(.semibold)).foregroundStyle(.primary).lineLimit(1) }
            }
            .padding(.horizontal, above != nil ? 12 : 0)
            .padding(.vertical, above != nil ? 6 : 0)
            .background { if above != nil { Capsule().fill(Color(uiColor: .secondarySystemFill)) } }
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }
}

extension View {
    /// The card's place for the feed (threads_feed_stable): where it was laid out (under `key`: its
    /// thread id, a copy's own key), and the dot of new cards waiting under it or over it, out of the layout.
    @ViewBuilder
    func orgThreadFeedMark(_ hold: OrgThreadFeedHold?, id: String, key: String? = nil, spacing: CGFloat, onLand: @escaping ([String]) -> Void) -> some View {
        if let hold {
            modifier(OrgThreadFeedRowMark(hold: hold, key: key ?? id))
                .overlay(alignment: .bottom) {
                    if key == nil, let d = hold.dot(after: id) { OrgThreadFeedDot(dot: d) { onLand(d.ids) }.offset(y: 22 + spacing / 2) }
                }
                .overlay(alignment: .top) {
                    if key == nil, let d = hold.dot(before: id) { OrgThreadFeedDot(dot: d) { onLand(d.ids) }.offset(y: -22 - spacing / 2) }
                }
                .zIndex(key == nil && (hold.dot(after: id) != nil || hold.dot(before: id) != nil) ? 1 : 0)
        } else {
            self
        }
    }
}

/// One row's frame for the feed, reported under `key` by this view alone: a frame a newer view
/// reported under the same key is never dropped when this one goes.
struct OrgThreadFeedRowMark: ViewModifier {
    let hold: OrgThreadFeedHold
    let key: String
    @State private var by = UUID()
    @State private var last = Last()
    /// Where it was laid out last: a page behind another tab disappears and comes back laid out as it
    /// was, which is no change of its place and reports none.
    private final class Last { var frame: CGRect? }

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(OrgThreadFeedHold.space)) } action: { last.frame = $0; hold.laidOut(key, by: by, frame: $0) }
            .onChange(of: key) { old, _ in hold.gone(old, by: by) }
            .onAppear { if let f = last.frame { hold.laidOut(key, by: by, frame: f) } }
            // The app going to the background says so too, and never that it is back.
            .onDisappear { if UIApplication.shared.applicationState != .background { hold.gone(key, by: by) } }
    }
}

/// A group head's place for the feed: where it was laid out (a card entering an empty place lands
/// under it, the screen is held by it), and the dot of new cards waiting there when no card is
/// drawn around their place.
struct OrgThreadFeedHeadMark: ViewModifier {
    let hold: OrgThreadFeedHold?
    let key: String
    let spacing: CGFloat
    let onLand: ([String]) -> Void

    func body(content: Content) -> some View {
        if let hold {
            content
                .modifier(OrgThreadFeedRowMark(hold: hold, key: OrgThreadFeedHold.headKey(key)))
                .overlay(alignment: .bottom) {
                    if let d = hold.dot(underHead: key) { OrgThreadFeedDot(dot: d) { onLand(d.ids) }.offset(y: 22 + spacing / 2) }
                }
                .zIndex(hold.dot(underHead: key) != nil ? 1 : 0)
        } else {
            content
        }
    }
}

/// What the list's scroll says, for the feed: its offset and the part of the content he sees.
struct OrgThreadFeedView: Equatable {
    let offset: CGFloat
    let top: CGFloat
    let bottom: CGFloat
}
