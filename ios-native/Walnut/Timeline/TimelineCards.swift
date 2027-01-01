import UIKit

/// What the chat knows of a thread it draws a card of ("On, as cards"): read from the task's threads on
/// the main actor (`ChatCardsModel`), handed to the layout actor as plain values.
struct ChatCardFact: Hashable, Sendable {
    /// The thread as it is now: one merged away answers under the thread it went into.
    let threadId: String
    let title: String
    /// Its status word, as its card on the Threads page reads.
    let word: String
    /// Its answers, open and behind Earlier: which of them a reply's part is, is `part(words:at:)`.
    var answers: [Answer] = []
    /// Words typed under it may go as a plain reply (false: they would answer the decision it waits on).
    var takesWords = true
    /// The new look's: the title of the Request of his newest message with no answer, which what is written now answers.
    var writing: String?

    /// One answer of the thread's (`OrgThreadBoxes.Box`), as far as a card in the chat needs it.
    struct Answer: Hashable, Sendable {
        let key: String
        /// Its words, every run of white space one space.
        let words: String
        /// When it was written, in milliseconds; nil: no time.
        let at: Int?
        /// It answers a message of his (its time is the reply's own), not the thread's summary.
        var answersHim = false
        /// The list read cut its words.
        var cut = false
        /// What its Acknowledge reads: the time it drew. Nil: it has none.
        var ackAt: String?
        /// He is through with it.
        var acknowledged = false
        /// The server has it as his to read or to decide still, whatever he pressed here.
        var unread = false
        /// The last of a Request that is worked on (`OrgThreadBoxes.Box.wip`).
        var wip = false
        /// What it says where it asks him no more and he did nothing on it (`OrgThreadBoxes.Box.asksNoMore`).
        var over: String?
        /// It is the question the thread waits on him with; the question's own words, where these do not say it.
        var decides = false
        var question: String?
        /// What he can answer it with, while it waits and for the rest of the visit he answered it in.
        var choice: Choice?

        // The new look's (`TimelineCards.light`).
        /// The title of its Request; nil: it has none, or the thread's own.
        var request: String?
        /// His messages it answers, and those he wrote on it, by time.
        var asked: [Said] = []
        var after: [Said] = []
        /// Put aside until then.
        var snoozed: String?
        /// What a Snooze of it names.
        var reply: String?
        /// It asks him too, while the thread's one question is another: that is answered in the thread.
        var asksToo = false
        /// It only tells how the work goes.
        var tells = false
    }

    /// A decision to answer on its card: by an option (`OrgOptionButtons`; it may offer none) or in his own words.
    struct Choice: Hashable, Sendable {
        /// The question, by its id and its words. Another question is another choice.
        let ask: String
        /// The words of the answer that asks (`Answer.words`): what its card is known by once he answered.
        let words: String
        /// `Answer.question`: it stays on the card under his answer.
        var question: String? = nil
        let options: [OrgThread.Option]
        /// The option he pressed here, and what the card says of his answer ("Chose ...", "Replied").
        var picked: String?
        /// Those he took together, in place of one.
        var ticked: [String] = []
        var word: String?
    }

    static func milliseconds(_ iso: String?) -> Int? {
        iso.flatMap(WalnutTask.parseISO).map { Int(($0.timeIntervalSince1970 * 1000).rounded()) }
    }

    /// Which answer the part `words` of a reply written at `at` is: the one filed at the reply's own time, else
    /// the one with these very words (or their start, where the list cut them). An answer to a message of his
    /// from before the reply is another reply's, the same words or not. Nil: none. Pure.
    func part(words: String, at: String) -> Answer? {
        let said = OrgThreadEntries.flat(words), row = Self.milliseconds(at)
        guard !said.isEmpty else { return nil }
        let same = answers.filter { Self.says($0, said) }
        if let row {
            if let timed = same.first(where: { $0.at == row }) { return timed }
            let filed = answers.filter { $0.answersHim && $0.at == row }
            if filed.count == 1 { return filed[0] }
        }
        guard let row else { return same.count == 1 ? same[0] : nil }
        let mine = same.filter { !$0.answersHim || ($0.at ?? .min) >= row }
        return mine.filter { ($0.at ?? .min) >= row }.min { ($0.at ?? 0) < ($1.at ?? 0) } ?? mine.max { ($0.at ?? 0) < ($1.at ?? 0) }
    }

    private static func says(_ a: Answer, _ said: String) -> Bool {
        if a.words == said { return true }
        guard a.cut || a.words.hasSuffix("\u{2026}") else { return false }
        let head = a.words.hasSuffix("\u{2026}") ? String(a.words.dropLast()).trimmingCharacters(in: .whitespaces) : a.words
        return head.count >= 12 && said.hasPrefix(head)
    }
}

/// `TimelineInput.cards`: the choice is on. Nil there: the chat is laid out as it always was.
struct TimelineCards: Equatable, Sendable {
    /// The task whose threads they are.
    let taskId: String
    /// By every id a reply may name the thread by, one it was merged into included. A thread with no fact
    /// is no card: its words stay in the reply.
    let facts: [String: ChatCardFact]
    /// What he had acknowledged before this visit (`foldKey`): one line each. What he acknowledges now greys
    /// where it stands and is folded only the next time he comes, never under his finger.
    let folded: Set<String>
    /// A line of a card's foot that says how his last press went, by `foldKey`.
    let notes: [String: String]
    /// The cards whose Acknowledge he can still take back, by `foldKey`: those he pressed on this visit.
    let undoable: Set<String>
    /// The server closes a question he acknowledges (`OrgDecisionAck`).
    let acksDecisions: Bool
    /// The new look (`OrgLight.inForce`), and since when each answer he was through with on this visit is so, by `foldKey`.
    let light: Bool
    let since: [String: Date]
    /// When this visit began.
    let opened: Date
    /// The threads a card of which came in word by word on this visit, each since when: those cards keep the room of a second line in
    /// their head, which the title of a Request may take once the reply is saved (`TimelineRowBuilder.lightHead`).
    let writing: [String: Date]
    /// Of each of `facts`, all its card is drawn from. Made once here: a build asks it of every reply with cards.
    private let stamps: [String: Int]

    init(taskId: String = "", facts: [String: ChatCardFact] = [:], folded: Set<String> = [], notes: [String: String] = [:],
         undoable: Set<String> = [], acksDecisions: Bool = false, light: Bool = false, since: [String: Date] = [:], opened: Date = .distantPast, writing: [String: Date] = [:]) {
        self.taskId = taskId
        self.facts = facts
        self.folded = folded
        self.notes = notes
        self.undoable = undoable
        self.acksDecisions = acksDecisions
        self.light = light
        self.since = since
        self.opened = opened
        self.writing = writing
        stamps = facts.mapValues { fact in
            var h = Hasher()
            h.combine(fact)
            h.combine(acksDecisions)
            h.combine(light)
            h.combine(writing[fact.threadId])
            for a in fact.answers.map(\.key) + [nil] {
                let key = Self.foldKey(fact.threadId, a)
                h.combine(folded.contains(key))
                h.combine(notes[key])
                h.combine(undoable.contains(key))
                h.combine(since[key])
            }
            return h.finalize()
        }
    }

    static func foldKey(_ threadId: String, _ answer: String?) -> String { "\(threadId)|\(answer ?? "")" }

    func draftKey(_ threadId: String, _ answer: String?) -> String {
        let card = OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: threadId)
        return answer.map { OrgThreadFollowUpDraft.boxKey(card: card, box: $0) } ?? card
    }

    /// What the rows of a message with parts of `threads` were laid out with, for the row memo.
    func digest(of threads: [String]) -> Int {
        var h = Hasher()
        for id in threads {
            h.combine(id)
            h.combine(stamps[id])
        }
        return h.finalize()
    }
}

/// The card a row of the timeline stands in: the layout insets the row and draws one ground behind them all.
struct TimelineCardPlace: Hashable {
    /// The id of the card's first row.
    let id: String
    let greyed: Bool
    /// Nil: the old look.
    var light: TimelineCardLit?
}

/// A card's own rows (`TimelineRowContent.threadCard`): its head, the one line it folds to, and its foot. The words
/// between them are the chat's ordinary rows.
struct TimelineCardRow: Hashable {
    enum Part: Hashable {
        /// `folds`: it was opened from its one line, and goes back to it.
        case head(folds: Bool)
        case line
        case foot(TimelineCardFoot)
        case options(TimelineCardOptions)
        /// The new look's: the Request's title over the thread's (nil: that alone), his words, the row of the keys where the box is not in it, and the one line of what he is through with.
        case name(request: String?, waits: Bool)
        case said(TimelineCardSaid)
        case end(TimelineCardFoot)
        case acks(open: Bool)
    }
    let part: Part
    let threadId: String
    let title: String
    let word: String
    /// The word asks something of him: coloured, as on the Threads page.
    var asks = false
    /// The answer its card is, in the new look.
    var answer: String? = nil
    /// What tells its card from another of the same thread.
    var spot: String { answer.map { "\(threadId).\($0)" } ?? threadId }
}

/// The options under a decision's words.
struct TimelineCardOptions: Hashable {
    let threadId: String
    let foldKey: String
    /// `TimelineCardFoot.cardKey`: no option is pressed while a send of its thread is on its way.
    let cardKey: String
    /// `TimelineCardFoot.rowAt`.
    let rowAt: String?
    let choice: ChatCardFact.Choice
}

/// The last row of a card: a line that says when (or how his press went), then the input box with its key.
struct TimelineCardFoot: Hashable {
    enum Key: Hashable {
        case none
        /// `at`: the time of the words the card draws; a press reads those and no newer ones.
        case acknowledge(at: String)
        /// Of the question it asks (`asks`): closed, with nothing chosen.
        case acknowledgeDecision
        /// Words typed here could only answer another card's question: they are written on the Threads page.
        case openThread
        /// He acknowledged it on this visit.
        case undo
    }
    /// The card (`TimelineCardPlace.id`).
    let card: String
    let threadId: String
    let title: String
    /// The answer it is (`ChatCardFact.Answer.key`); nil: none is known.
    let answer: String?
    var line: String
    /// Where the words he types here are kept: the same draft as that answer's box on the Threads page.
    let draftKey: String
    /// The thread's own draft key: one send of a thread at a time (`OrgThreadFollowUpSends`).
    let cardKey: String
    /// The start of the card's words: what tells it is the same reply once its row is another (saved, or matched to its answer).
    let said: String
    /// When its reply was written. Nil: this phone's own guess, on a row the server has not saved yet.
    let rowAt: String?
    /// The question its box answers in his own words. Nil: a reply.
    let asks: ChatCardFact.Choice?
    var key: Key
    let takesWords: Bool
    let stacked: Bool
    /// It asked, with a key: the key's room stays when he answered, so nothing under the card moves.
    var keepsKeyRoom = false
    /// It says the words he left unsent: of the cards that share a draft, the last.
    var tellsDraft = true
    var light: TimelineCardLight?
    /// The title of the Request it is of, in the new look.
    var request: String?
    /// What tells its card from another of the same thread: for what looks for its keys, and in words for who hears them.
    var spot: String { light == nil ? threadId : answer.map { "\(threadId).\($0)" } ?? threadId }
    var name: String { request ?? title }

    /// The words of its box at rest.
    var resting: String { asks == nil ? "Reply\u{2026}" : OrgThreadBoxRow.ownAnswerLabel }
    var fieldLabel: String { asks == nil ? "Reply to \(name)" : "Write your own answer to \(name)" }

    static func said(_ words: String) -> String { String(OrgThreadEntries.flat(String(words.prefix(400))).prefix(200)) }

    var foldKey: String { TimelineCards.foldKey(threadId, answer) }
}

/// The measures of a card, one place for the builder, the layout and the cells.
enum TimelineCardLook {
    /// From the page's edge to the card's.
    static let inset: CGFloat = 8
    /// The ground's room above its first row and below its last.
    static let pad: CGFloat = 12
    /// Between two rows of one card.
    static let gap: CGFloat = 6
    static let corner: CGFloat = Theme.Radius.md
    static let greyedAlpha: CGFloat = 0.55
    /// The head's key that folds the card again.
    static let foldKey: CGFloat = 44
    static let line: CGFloat = 20
    static let rowGap: CGFloat = 6

    static func width(_ page: CGFloat) -> CGFloat { max(80, page - inset * 2) }
    static func width(of row: TimelineRow, page: CGFloat) -> CGFloat { row.card.map { $0.light == nil ? width(page) : lightWidth(page) } ?? page }

    static func titleFont() -> UIFont { .systemFont(ofSize: TimelineTextStyler.subheadlineFont.pointSize, weight: .semibold) }

    /// The key's height where it stands on a line of its own.
    static let keyHeight: CGFloat = 44
    static func boxHeight() -> CGFloat {
        max(MessageBox.lineHeight, ceil(TimelineMetrics.hostedLineHeight(TimelineTextStyler.bodyFont)) + LetterReplyField.verticalInset * 2)
    }
    static func statusHeight() -> CGFloat { max(line, ceil(TimelineMetrics.hostedLineHeight(TimelineTextStyler.footnoteFont))) }
    static func footHeight(_ foot: TimelineCardFoot) -> CGFloat {
        if let light = foot.light { return lightHeight(light) }
        let box = foot.takesWords ? boxHeight() : 0, key = foot.key == .none && !foot.keepsKeyRoom ? 0 : keyHeight
        let below = foot.stacked && box > 0 && key > 0 ? box + rowGap + key : max(box, key)
        return statusHeight() + (below > 0 ? rowGap + below : 0)
    }
}
