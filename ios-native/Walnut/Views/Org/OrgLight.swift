import CoreGraphics
import Foundation

/// The lighter Threads page of the phone (experiment `threads_phone_light`, 2026-12-27, the design he picked):
///
///   [ X ]  [ 4 to decide · 2 to acknowledge v ]        the one count, a tap lists them
///   the card's heading, while its title is above
///   the reply he is at, whole, its keys at its end
///                                  [ Go to Acknowledge v ] or [ Next ]
///
/// Here is every rule the page asks: which replies wait and what they are called, which one he is at, what the one
/// floating key says, where Next goes, where the page opens. Pure, over the replies in the order the page draws them
/// and the frames they were laid out at. What a reply asks is the server's word (`status5`), read by `OrgLightCard`.
enum OrgLight {
    static let experimentID = "threads_phone_light"

    /// In force on cards drawn with their keys at the bottom.
    static func inForce(_ isOn: (String) -> Bool) -> Bool { isOn(experimentID) && OrgKeysBelow.inForce(isOn) }

    static let ownChoice = "\nown"
    static let ownAnswer = "Write my own answer"
    /// Over the choices, once another one he took did not go: the one before it stands again.
    static let changeRefused = "Decided \u{00B7} Change not sent"

    /// What the key of a reply says while words of his wait in it: `notSent`, a send of theirs that did not go.
    static func draftWord(notSent: Bool) -> String { notSent ? "Not sent" : "Draft" }

    /// Words of his no one has taken yet are in the draft `key`.
    @MainActor static func hasWords(_ key: String) -> Bool {
        !ComposerDrafts.shared.draft(key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !ComposerDrafts.shared.images(key).isEmpty
    }

    // MARK: - The replies

    /// What a reply that waits asks of him.
    enum Asks: Equatable {
        case acknowledge
        /// `choices`: how many it offers, his own answer not counted; none: he writes it.
        case decide(choices: Int)
        /// Its work waits for his approval.
        case approve

        var decides: Bool { self != .acknowledge }
    }

    /// One reply of the page, waiting for him or handled.
    struct Reply: Equatable, Identifiable {
        /// The card's thread, and the reply's box there.
        let card: String
        let box: String
        /// What it is called: its Request's title, else his words.
        let name: String
        let cardTitle: String
        /// Nil: it does not wait for him.
        var asks: Asks?
        /// How a handled one that still stands where he handled it says it ended, and whether an Undo is there.
        var ended: String?
        var undo = false
        /// The choice whose row says it, by its id (`ownChoice`: his own answer's); nil: the line its keys stand in.
        var line: String?
        /// It stands folded at the card's foot.
        var folded = false

        var id: String { OrgLight.id(card, box) }
        var waits: Bool { asks != nil }
    }

    static func id(_ card: String, _ box: String) -> String { "\(card)\n\(box)" }

    // MARK: - The count and its list

    static let quietTitle = "Threads"

    /// The bar's words: what waits in all, nothing else.
    static func count(_ replies: [Reply]) -> String {
        let decide = replies.filter { $0.asks?.decides == true }.count
        let read = replies.filter { $0.asks == .acknowledge }.count
        let words = [decide > 0 ? "\(decide) to decide" : nil, read > 0 ? "\(read) to acknowledge" : nil].compactMap { $0 }
        return words.isEmpty ? quietTitle : words.joined(separator: " \u{00B7} ")
    }

    struct Listed: Equatable, Identifiable {
        let head: String
        let replies: [Reply]
        var id: String { head }
    }

    /// The list a tap on the count opens: to decide first, each in the page's order.
    static func listed(_ replies: [Reply]) -> [Listed] {
        [Listed(head: "To decide", replies: replies.filter { $0.asks?.decides == true }),
         Listed(head: "To acknowledge", replies: replies.filter { $0.asks == .acknowledge })].filter { !$0.replies.isEmpty }
    }

    /// How many of the list's rows (`ends`: where each ends in it) are under its end or under the key that says so (`key` tall).
    /// None once it is scrolled to its end: there no key stands over the last row.
    static func more(_ ends: [CGFloat], at: CGFloat, height: CGFloat, whole: CGFloat, key: CGFloat = 44) -> Int {
        whole - at - height > 1 ? ends.filter { $0 > at + height - key + 1 }.count : 0
    }

    /// A row's second line: the card's title, unless the row's own words are it.
    static func under(_ r: Reply) -> String? { OrgThreadRequestTitle.same(r.name, r.cardTitle) ? nil : r.cardTitle }

    /// The line at a card's foot.
    static func handledLine(_ n: Int) -> String { "\(n) handled \(n == 1 ? "Request" : "Requests")" }

    // MARK: - Where he is

    /// A reply as it is laid out, in the content's space.
    struct Frame: Equatable {
        let id: String
        var top: CGFloat = 0
        var bottom: CGFloat = 0
        /// Where its keys (or its choices) begin, and how far down they reach.
        var keys: CGFloat = 0
        var end: CGFloat = 0
        /// Its choices or keys, each whole or not at all beside the strip (`strip`).
        var rows: [ClosedRange<CGFloat>] = []
        /// How far down its own line that says how it ended reaches; nil: it is not laid out.
        var said: CGFloat? = nil
    }

    /// The part of the content he sees: under the bar, and above the edge the floating key begins at. `head`: how much of
    /// it a card's pinned heading takes.
    struct View: Equatable {
        var top: CGFloat = 0
        var free: CGFloat = 0
        var head: CGFloat = 43
        /// Between the heading and the start of a reply he is taken to.
        static let gap: CGFloat = 6
        /// A heading goes when only this much of its card is left, so two titles never stand together.
        static let last: CGFloat = 30
        var under: CGFloat { top + head }
    }

    /// The card whose heading is pinned: its top is above the bar's edge and enough of it is left. `cards` in the page's order.
    static func pinned(_ cards: [(id: String, top: CGFloat, bottom: CGFloat)], in v: View) -> String? {
        cards.last { $0.top < v.top && $0.bottom > v.under + View.last }?.id
    }

    /// What he was taken to, or has just answered: he is at it until he scrolls on.
    struct Held: Equatable {
        let id: String
        let at: CGFloat
        static let slack: CGFloat = 40
        func holds(_ top: CGFloat) -> Bool { abs(top - at) <= Self.slack }
    }

    /// The reply he is at: the one he is going to, else the one that holds, else the one that fills the most of what he
    /// sees, else (between two cards) the last above. `frames` in the page's order.
    static func present(_ frames: [Frame], in v: View, held: Held? = nil, going: String? = nil) -> String? {
        if let id = going ?? held.flatMap({ $0.holds(v.top) ? $0.id : nil }), frames.contains(where: { $0.id == id }) { return id }
        var best: (id: String, fills: CGFloat)?
        for f in frames {
            let fills = min(f.bottom, v.free) - max(f.top, v.under)
            if fills > 0, fills > (best?.fills ?? 0) { best = (f.id, fills) }
        }
        return best?.id ?? frames.last { $0.top < v.free }?.id ?? frames.first?.id
    }

    // MARK: - The one floating key

    enum Key: Equatable {
        case none
        /// Down to the keys of the reply he is at.
        case go(Asks)
        /// He handled it, and its own line that says so is below the edge: how it ended, its Undo, and Next when something waits.
        case ended(String, undo: Bool, next: Bool)
        case next

        /// What the key that goes down says.
        static func words(_ a: Asks) -> String {
            switch a {
            case .acknowledge: return "Go to Acknowledge"
            case .approve: return "Go to Approve"
            case .decide(let n): return n == 0 ? "Go to your answer" : "See all \(n + 1) choices"
            }
        }
    }

    /// The key for the reply he is at (`present`). One rule: its keys, or part of them, are below the edge. While a reply that
    /// waits has all its keys in sight, none stands beside them; Next is there once the reply he is at is handled, never before,
    /// so nothing that waits is skipped.
    static func key(_ replies: [Reply], _ frames: [Frame], in v: View, present: String?, going: String? = nil, pinned: Bool = true) -> Key {
        let r = replies.first { $0.id == present }
        let waiting = replies.contains(where: \.waits)
        guard let r, let f = frames.first(where: { $0.id == r.id }) else { return waiting && r?.waits != true ? .next : .none }
        if r.waits {
            let edge = pinned ? v.under : v.top
            let seen = frames.contains { f in f.keys >= edge - 1 && f.end <= v.free && replies.contains { $0.id == f.id && $0.waits } }
            guard f.end > v.free, !seen, going == nil || going == r.id, let asks = r.asks else { return .none }
            return .go(asks)
        }
        if (f.said ?? f.end) > v.free, !r.folded, let ended = r.ended { return .ended(ended, undo: r.undo, next: waiting) }
        return waiting ? .next : .none
    }

    /// The next reply that waits after `id`, from the end back to the first.
    static func after(_ id: String?, in replies: [Reply]) -> String? {
        let at = replies.firstIndex { $0.id == id } ?? -1
        let waits = replies.enumerated().filter { $0.element.waits && $0.element.id != id }
        return (waits.first { $0.offset > at } ?? waits.first)?.element.id
    }

    /// How much taller than itself the strip under a floating key stands, so that a choice or a key it would cut is under it whole.
    static func strip(_ frames: [Frame], in v: View) -> CGFloat {
        frames.flatMap(\.rows).reduce(0) { up, row in
            row.lowerBound < v.free && row.upperBound > v.free + 0.5 ? max(up, v.free - row.lowerBound) : up
        }
    }

    // MARK: - Coming and going

    /// Where he left the page: the reply he was at, and how far under the bar it began.
    struct Left: Equatable {
        let id: String
        let y: CGFloat
    }

    /// Where the page opens. `y`: how far under the bar the reply begins; nil: the page's own top.
    enum Opening: Equatable {
        case top
        case reply(String, y: CGFloat?)
    }

    /// The page opens on the first reply he has not handled; coming back, on the one he was at while it waits, else on the
    /// next that does. The first of the page's first card needs no scroll: its title stands over it.
    static func opening(_ replies: [Reply], left: Left?) -> Opening {
        if let left, replies.contains(where: { $0.id == left.id && $0.waits }) { return .reply(left.id, y: left.y) }
        guard let id = left.map({ after($0.id, in: replies) }) ?? replies.first(where: \.waits)?.id else { return .top }
        return replies.first { !$0.folded }?.id == id ? .top : .reply(id, y: nil)
    }

    /// Room under the page's end, so the last reply can begin where one he is taken to does, and no more. `rest`: from that
    /// reply's top to the end of the page; nil: the page has none.
    static func tail(rest: CGFloat?, height: CGFloat, head: CGFloat, least: CGFloat = 100) -> CGFloat {
        guard let rest else { return least }
        return max(least, (height - head - View.gap - rest).rounded(.up))
    }

    /// The page's cards in the order this visit has them: `kept` as they stood, the new ones after them, so nothing he sees moves.
    static func order(_ now: [String], kept: [String]) -> [String] {
        let here = Set(now), had = Set(kept)
        return kept.filter(here.contains) + now.filter { !had.contains($0) }
    }

    // MARK: - Writing

    /// The lines of `text` as they read, without their Markdown marks.
    private static func read(_ text: String) -> [String] {
        text.components(separatedBy: "\n").map { line in
            // A heading's, a quote's or a list's mark, never the stars of a bold word.
            let bare = line.trimmingCharacters(in: .whitespaces).replacing(/^(?:#{1,6}\s+|>\s*|[-*+]\s+)+/, with: "")
            return String(MarkdownParser.inline(bare).characters)
        }
    }

    /// The first sentence of the reply he writes on.
    static func firstSentence(_ text: String) -> String? {
        guard let line = read(text).first(where: { !$0.isEmpty }) else { return nil }
        var end = line.startIndex
        while let i = line[end...].firstIndex(where: { ".?!\u{3002}\u{FF1F}\u{FF01}".contains($0) }) {
            end = line.index(after: i)
            // A number or a name with a dot in it goes on.
            if end == line.endIndex || line[end].isWhitespace || line[i] > "\u{2E7F}" { return String(line[..<end]) }
        }
        return line
    }

    /// The question a reply puts to him: its paragraph with the last question mark, else its last one.
    static func question(in text: String) -> String? {
        let all = text.components(separatedBy: "\n\n").map { read($0).filter { !$0.isEmpty }.joined(separator: " ") }.filter { !$0.isEmpty }
        return all.last { $0.contains("?") || $0.contains("\u{FF1F}") } ?? all.last
    }

    // MARK: - Snooze

    /// The times a reply or a thread can be put aside to: the design's three, with the longer ones the page had before.
    static func snoozes(now: Date, calendar: Calendar = .current) -> [(label: String, until: Date)] {
        var out: [(String, Date)] = [("In 1 hour", now.addingTimeInterval(3600))]
        let before = OrgThreadModel.snoozeChoices(now: now, calendar: calendar)
        if let first = before.first { out.append(first) }
        if let six = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: now), six.timeIntervalSince(now) > 1800 { out.append(("Tonight", six)) }
        return out + before.dropFirst()
    }
}
