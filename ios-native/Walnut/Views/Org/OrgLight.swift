import CoreGraphics
import Foundation

/// The lighter Threads page of the phone (experiment `threads_light_card`): a card reads like a chat, its Requests one under
/// the other, each with its own box to write in.
///
///   [ X ]  [ 1 to decide v ] [ 2 to acknowledge v ]     each goes to the next one that waits
///   the card's heading, while its title is above
///   the Requests of the card, what was handled in each behind one line
///
/// Here is every rule the page asks: which replies wait and what they are called, which one the reader is at, where a key of the
/// bar goes, where the page opens, how a long answer is cut. Pure, over the replies in the order the page draws them
/// and the frames they were laid out at. What a reply asks is the server's word (`status5`), read by `OrgLightCard`.
enum OrgLight {
    /// What the server calls `threads_light_card` to a phone that draws this look right. The names builds before it read are off for
    /// every phone (server console-v1.ts PHONE_LIGHT_CARD_BEFORE): 430 pins a heading over the middle of the page, and 431 stands
    /// still for seconds while a long page is flung.
    static let experimentID = "threads_light_card_phone_2"

    /// In force on cards drawn with their keys at the bottom.
    static func inForce(_ isOn: (String) -> Bool) -> Bool { isOn(experimentID) && OrgKeysBelow.inForce(isOn) }

    static let ownAnswer = "Write my own answer"
    /// Under the choices, when a changed choice could not be sent: the one before it stands again.
    static let changeRefused = "Change not sent"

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
        /// It stands behind a line of handled ones.
        var folded = false
        /// It came while its card was in front of him and is not drawn yet.
        var held = false

        var id: String { OrgLight.id(card, box) }
        var waits: Bool { asks != nil }
    }

    static func id(_ card: String, _ box: String) -> String { "\(card)\n\(box)" }

    // MARK: - The bar

    static let quietTitle = "Nothing needs you"

    /// How many of `replies` ask for a decision (`decides`), or only to be read.
    static func count(_ replies: [Reply], decides: Bool) -> Int { replies.filter { $0.asks?.decides == decides }.count }
    static func words(_ n: Int, decides: Bool) -> String { "\(n) to \(decides ? "decide" : "acknowledge")" }

    // MARK: - Where he is

    /// A reply as it is laid out, in the content's space.
    struct Frame: Equatable {
        let id: String
        var top: CGFloat = 0
        var bottom: CGFloat = 0
    }

    /// The part of the content he sees: under the bar, and above the page's end (`free`). `head`: how much of it a card's
    /// pinned heading takes.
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

    /// Where a key of the bar goes: the first reply of its kind (`decides`) below the one he is at (`id`), that one too while its
    /// start is not where he is taken to; past the end, from the top again. `top`: where that reply begins.
    static func next(_ id: String?, in replies: [Reply], decides: Bool, top: CGFloat? = nil, in v: View = View()) -> String? {
        let at = replies.firstIndex { $0.id == id } ?? -1, all = replies.enumerated().filter { $0.element.asks?.decides == decides }
        let own = top.map { $0 > v.under + View.gap + Held.slack } ?? false
        return (all.first { $0.offset > at || (own && $0.offset == at) } ?? all.first)?.element.id
    }

    /// The next reply that waits after `id`, from the end back to the first.
    static func after(_ id: String?, in replies: [Reply]) -> String? {
        let at = replies.firstIndex { $0.id == id } ?? -1
        let waits = replies.enumerated().filter { $0.element.waits && $0.element.id != id }
        return (waits.first { $0.offset > at } ?? waits.first)?.element.id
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

    // MARK: - A long answer

    /// The start of a long answer, and how many lines more there are.
    struct Long: Equatable { let start: String; let more: Int }
    /// About how many columns a line of a card holds, and how many lines an answer may take before it is cut.
    private static let columns = 42, lines = 9
    /// It is cut only where that leaves out at least this many lines.
    private static let least = 4

    /// Nil: it stands whole.
    static func long(_ text: String) -> Long? {
        let all = tall(text)
        guard all >= lines + least, let start = OrgThreadModel.preview(text, budget: lines * columns) else { return nil }
        let more = all - tall(start)
        return more >= least ? Long(start: start, more: more) : nil
    }
    private static func tall(_ text: String) -> Int {
        text.components(separatedBy: "\n").reduce(0) { n, line in
            let w = OrgThreadModel.width(line.trimmingCharacters(in: .whitespaces))
            return w == 0 ? n : n + max(1, (w + columns - 1) / columns)
        }
    }

    /// What words written on reply `b` name: a question he answered names itself too, and is read by none of them.
    static func ref(_ b: OrgThreadBoxes.Box, reads: Bool) -> OrgThreadBoxes.Ref {
        if OrgThreadBoxes.ref(b) == nil, let n = b.named { return .init(re: n.re, at: nil, reply: n.reply) }
        return OrgKeysBelow.replyRef(b, reads: reads)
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
