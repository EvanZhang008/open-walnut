import SwiftUI

/// What the new look of the chat's cards (`TimelineCards.light`) needs of a thread beside what every card needs: the
/// Request an answer is in, his messages it answers and those he wrote on it, a Snooze, and a question he answered with
/// its choices still on it, so its card keeps its height. All of it is the server's word. Pure.
struct ChatCardLighter {
    private let thread: OrgThread
    private let requests: OrgRequests
    private let replies: [String: OrgThreadReply]
    private let after: [String: [ChatCardFact.Said]]
    private let sending: [String: OrgThreadSent]

    init(_ t: OrgThread, boxes all: [OrgThreadBoxes.Box], sent: [OrgThreadSent]) {
        thread = t
        requests = OrgThreadHeadings.requests(of: t)
        let sending = Dictionary(sent.compactMap { s in s.message.map { ($0.id, s) } }, uniquingKeysWith: { _, b in b })
        self.sending = sending
        let named = ([t.opener?.replies] + t.messages.map(\.replies)).flatMap { $0?.list ?? [] }
            .compactMap { r in OrgThreadItems.idOf(r, first: t.opener?.id).map { ($0, r) } }
        replies = Dictionary(named, uniquingKeysWith: { a, _ in a })

        // His words that answered a question carry the time the question was acted on.
        let answered = Dictionary(named.compactMap { id, r in r.acted?.how == "reply" ? r.acted.map { ($0.at, id) } : nil }, uniquingKeysWith: { a, _ in a })
        let answers = all.filter { $0.text != nil }, picks = OrgThreadItems.picks(t)
        func under(_ m: OrgThreadMessage) -> OrgThreadBoxes.Box? {
            if let id = m.replyTo?.id ?? answered[m.at], let b = answers.first(where: { $0.named?.id == id }) { return b }
            guard let re = m.re else { return sending[m.id] == nil ? nil : answers.first { $0.kind == .decision } }
            return answers.filter { ($0.named?.re ?? $0.key) == re && ($0.answer?.at ?? $0.at) <= m.at }.max { ($0.answer?.at ?? $0.at) < ($1.answer?.at ?? $1.at) }
        }
        var after: [String: [OrgThreadMessage]] = [:]
        for m in t.messages + sent.filter({ $0.filed == nil }).compactMap(\.message) where !picks.contains(m.id) && !OrgDecisionAck.reads(m.text) {
            if let b = under(m) { after[b.key, default: []].append(m) }
        }
        self.after = after.mapValues { all in all.sorted { $0.at < $1.at }.map { Self.said($0, sending[$0.id]) } }
    }

    /// `ChatCardFact.writing`.
    var writing: String? {
        guard let i = OrgCardStream.answeredByLive(thread).flatMap({ requests.place($0.m.id) }), let title = requests.list[i].title,
              !OrgThreadRequestTitle.same(title, thread.title) else { return nil }
        return title
    }

    private static func said(_ m: OrgThreadMessage, _ sent: OrgThreadSent?) -> ChatCardFact.Said {
        .init(id: m.drawnAs ?? m.id, key: m.key ?? sent?.key ?? "", words: m.text.isEmpty ? "A picture" : m.text, at: m.at,
              reactions: m.reactions?.list ?? [], stage: sent?.stage.word)
    }

    /// `a`, which box `b` draws, with the rest of it.
    func of(_ a: ChatCardFact.Answer, _ b: OrgThreadBoxes.Box) -> ChatCardFact.Answer {
        var a = a
        let reply = b.named?.id.flatMap { replies[$0] }
        if let i = requests.answer(b) ?? b.messages.lazy.compactMap({ requests.place($0.id) }).last, let title = requests.list[i].title,
           !OrgThreadRequestTitle.same(title, thread.title) { a.request = title }
        a.asked = (b.drawn.messages.isEmpty ? question(of: b).map { [$0] } ?? [] : b.drawn.messages).map { Self.said($0, sending[$0.id]) }
        a.after = after[b.key] ?? []
        a.tells = reply?.onlyTells == true || b.answer?.interim == true
        a.over = b.asksNoMore ?? (b.did == nil ? b.over : nil)
        a.reply = b.named?.reply == nil ? nil : b.named?.id
        if b.status == "wait", let until = b.snoozedUntil { a.snoozed = until }
        a.unread = [OrgKeysBelow.Status.read.rawValue, OrgKeysBelow.Status.decide.rawValue].contains(b.status)
        if let status = b.status { a.acknowledged = status == "acknowledged" && !a.decides && a.over == nil }
        if a.tells { a.acknowledged = false }
        a.asksToo = b.status == "decide" && !a.decides
        // Another question than the thread's one: its card says what it asks, and it is answered in the thread.
        if a.asksToo { a.question = OrgThreadBoxes.ownQuestion(reply?.ask, title: thread.title, text: b.text) }
        if a.choice == nil, !a.asksToo, let r = reply, r.kind == "ask" { a.choice = Self.record(r, a, title: thread.title) }
        return a
    }

    /// What he asked that `b` answers too, where an answer before it has those words: the message the server links it to, else his last one
    /// before it in its Request. Each answer is a card of its own here, and says what it answers.
    private func question(of b: OrgThreadBoxes.Box) -> OrgThreadMessage? {
        guard b.answer != nil || b.named != nil else { return nil }
        let his = thread.messages.filter(OrgThreadBoxes.asksAnswer)
        if let re = b.named?.re, let m = his.first(where: { $0.id == re }) { return m }
        guard let i = requests.answer(b) else { return nil }
        let at = b.answer?.at ?? b.at
        return his.filter { requests.place($0.id) == i && $0.at <= at }.max { $0.at < $1.at }
    }

    /// The question `r` as he left it: its choices, the one he took marked.
    private static func record(_ r: OrgThreadReply, _ a: ChatCardFact.Answer, title: String) -> ChatCardFact.Choice? {
        let offered = r.choices?.list.enumerated().map { i, c in OrgThread.Option(id: c.id ?? "\(i)", label: c.label, detail: c.detail, recommended: c.recommended) }
            ?? (r.options ?? []).enumerated().map { OrgThread.Option(id: "\($0)", label: $1) }
        guard !offered.isEmpty else { return nil }
        let all = offered.filter { $0.recommended == true } + offered.filter { $0.recommended != true }
        let picked = r.acted?.how == "choice" ? all.first { $0.label == r.acted?.pick?.label }?.id : nil
        return .init(ask: "asked\n\(r.id ?? r.at)", words: a.words, question: OrgThreadBoxes.ownQuestion(r.ask, title: title), options: all, picked: picked,
                     word: r.acted?.how == "reply" ? OrgStatusWords.replied : OrgStatusWords.acknowledged)
    }
}

/// What he is through with on this visit, and what of it stands in one line.
extension ChatCardsModel {
    var isLight: Bool { ServerClientSettings.shared.isOn(TimelineCards.lightExperiment) }
    static let notToEnd = "Scroll to its end first"

    /// Whether his Acknowledge on `box` reads it: once its last line was on the screen (`OrgHadOnScreen.reads`). Else its card says so.
    func hadToEnd(_ foot: TimelineCardFoot, _ box: OrgThreadBoxes.Box?, on t: OrgThread) -> Bool {
        guard foot.light != nil, let box, !OrgHadOnScreen.shared.reads(box, on: t.id) else { return true }
        notes[foot.foldKey] = Self.notToEnd
        AccessibilityNotification.Announcement(Self.notToEnd).post()
        return false
    }
    /// Its last line stands on the screen: the card says no more that it did not.
    func saw(_ r: OrgHadOnScreen.Reply, over foot: TimelineCardFoot) {
        OrgHadOnScreen.shared.saw(r)
        if notes[foot.foldKey] == Self.notToEnd { notes[foot.foldKey] = nil }
    }
    /// What his words from a card's box name: in the new look they read only an answer he has had to its end.
    func names(_ t: OrgThread, _ aim: Aim) -> OrgThreadBoxes.Ref? {
        let all = threads.threads ?? [], ref = Self.ref(t, aim, in: all)
        guard aim.foot.light != nil, let ref, !ref.readsNone, let box = aim.answer.flatMap({ Self.box($0, on: t, in: all) }) else { return ref }
        return OrgHadOnScreen.shared.names(ref, box, on: t.id, waits: box.ack != nil, card: aim.cardAt)
    }

    /// `OrgThreadSent` of the threads named, for the new look: his words stand on the card from his press on.
    func sending(_ named: Set<String>, in list: [OrgThread]) -> [String: [OrgThreadSent]] {
        list.reduce(into: [:]) { out, t in
            guard named.contains(t.id) || t.was?.contains(where: named.contains) == true else { return }
            let sent = threads.sent(on: t)
            if !sent.isEmpty { out[t.id] = sent }
        }
    }

    /// Goes over every answer once more: what was done before he came stands folded, but for one with words of his unsent or a
    /// press not saved; what he is through with from now on keeps its place, and the time of it is given back. One that waits
    /// for him again is neither.
    func through(_ facts: Set<ChatCardFact>, notes: [String: String]) -> [String: Date] {
        let now = AppClock.now(), drafts = TimelineCards(taskId: taskId)
        for f in facts {
            let first = met.insert(f.threadId).inserted
            OrgHadOnScreen.shared.draws(f.threadId)
            for a in f.answers {
                let key = TimelineCards.foldKey(f.threadId, a.key)
                if !a.folds { folded.remove(key) }
                guard a.ends else {
                    since[key] = nil
                    continue
                }
                guard !folded.contains(key), since[key] == nil else { continue }
                if first, a.folds, notes[key] == nil, !ComposerDrafts.shared.holds(drafts.draftKey(f.threadId, a.key)) {
                    folded.insert(key)
                } else if a.handled {
                    since[key] = first ? .distantPast : now
                }
            }
        }
        return since
    }

    /// Into their one line: he asked for it, or their minute is over with none of it on screen (`TimelineCollectionController.foldDue`).
    func fold(_ keys: [String]) {
        let new = keys.filter { !folded.contains($0) }
        guard !new.isEmpty else { return }
        folded.formUnion(new)
        for key in new { since[key] = nil }
        folds += 1
    }

    /// His Snooze of the answer over `foot`; nil: it is taken back.
    func snooze(_ foot: TimelineCardFoot, until: Date?) async {
        guard let reply = foot.light?.snoozes else { return }
        notes[foot.foldKey] = nil
        let ok = await threads.edit(foot.threadId, .snoozeReply(reply, until.map { ISO8601DateFormatter().string(from: $0) }), tells: false, waits: keptHere(foot.foldKey))
        notes[foot.foldKey] = ok ? nil : "Couldn\u{2019}t snooze. Try again."
    }
}
