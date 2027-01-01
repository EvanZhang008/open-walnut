import UIKit

/// The rows of one card in the new look (`TimelineCards.light`): its Request, his question, the answer, the line of
/// the time and the keys, what he wrote on it, the box. Every row keeps its height when he presses: only its ink and
/// its keys change, till words of his own stand on the card.
extension TimelineRowBuilder {
    func lightCard(_ id: String, fact: ChatCardFact, answer: ChatCardFact.Answer?, words: String, message: ChatMessage, closed: Bool, note: String?,
                   namespace: String, from next: inout Int, width: CGFloat, expanded: Set<String>) -> [TimelineRow] {
        let keys = cards ?? TimelineCards(), key = TimelineCards.foldKey(fact.threadId, answer?.key)
        let done = answer?.folds == true && keys.folded.contains(key)
        let since = done || note != nil ? nil : keys.since[key]
        let place = TimelineCardPlace(id: id, greyed: false, light: .init(key: key, done: done, since: answer?.folds == true ? since : nil, waits: answer?.waits == true))
        // With no key it is grey: he is through with it, or it only tells.
        let ink = TimelineCardPlace(id: id, greyed: answer.map { !$0.waits } == true, light: place.light)
        let inner = TimelineCardLook.lightWidth(width)

        var rows = [lightHead(place, fact: fact, answer: answer, at: message.createdAt, width: width)]
        rows += (answer?.asked ?? []).map { saidRow(place, $0, fact: fact, answer: answer, asked: true, width: inner, expanded: expanded) }

        fillsText = true
        var body = wordRows(words, width: inner, namespace: namespace, from: next)
        if let question = answer?.choice?.question ?? (answer?.decides == true || answer?.asksToo == true ? answer?.question : nil) {
            body += wordRows(Self.bold(question), width: inner, namespace: namespace, from: next + body.count)
        }
        fillsText = false
        next += body.count
        rows += body.map { $0.inCard(ink) }
        guard closed else { return rows }

        var foot = foot(place, fact: fact, answer: answer, message: message, words: words, note: note)
        foot.request = answer?.request
        if done, foot.key != .openThread { foot.key = .none }
        if answer?.snoozed != nil { foot.key = .undo }
        if answer?.asksToo == true { foot.key = .openThread }
        if note == nil {
            let why = answer?.snoozed.map { OrgStatusWords.snoozedUntil($0, now: AppClock.now()) } ?? answer?.over
            foot.line = [Self.clock(message.createdAt), why ?? ""].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
        }
        var light = TimelineCardLight(keys: true, lines: TimelineCardLook.keyLines(stacked: foot.stacked, room: inner - TimelineMetrics.hMargin * 2), since: since, copies: words)
        light.did = answer?.handled == true && answer?.over == nil && answer?.snoozed == nil && !done && note == nil
        light.folds = answer?.folds == true
        light.snoozes = answer?.waits == true || answer?.snoozed != nil ? answer?.reply : nil
        if let choice = answer?.choice, !choice.options.isEmpty {
            light.list = choice
            light.heights = choice.options.map { optionHeight($0, width: inner) }
        }
        let after = (answer?.after ?? []).map { saidRow(place, $0, fact: fact, answer: answer, asked: false, width: inner, expanded: expanded) }
        light.own = light.list != nil && foot.takesWords && after.isEmpty
        if light.own { return rows + [endRow(place, foot, light, fact: fact, box: true)] }
        rows.append(endRow(place, foot, light, fact: fact, box: false))
        rows += after
        if foot.takesWords { rows.append(endRow(place, foot, TimelineCardLight(box: true), fact: fact, box: true)) }
        return rows
    }

    private func endRow(_ place: TimelineCardPlace, _ foot: TimelineCardFoot, _ light: TimelineCardLight, fact: ChatCardFact, box: Bool) -> TimelineRow {
        var foot = foot
        foot.light = light
        return TimelineRow(id: "\(place.id)\(box ? "foot" : "end")", revision: 0,
                           content: .threadCard(TimelineCardRow(part: box ? .foot(foot) : .end(foot), threadId: fact.threadId, title: fact.title, word: "")),
                           height: TimelineCardLook.footHeight(foot), card: place)
    }

    /// The Request's title, over the thread's; the thread's alone where there is none. `at`: when the reply was written; nil: it still
    /// is. Such a card has the second line's room from its first word on, and keeps it: saved, its words stay where they are.
    func lightHead(_ place: TimelineCardPlace, fact: ChatCardFact, answer: ChatCardFact.Answer?, at: String?, width: CGFloat) -> TimelineRow {
        let request = at == nil ? fact.writing : answer?.request
        let row = TimelineCardRow(part: .name(request: request, waits: answer?.waits == true), threadId: fact.threadId, title: fact.title, word: "", answer: answer?.key)
        let bold = OrgOptionLook.name, small = TimelineTextStyler.footnoteFont
        let room = TimelineCardLook.lightWidth(width) - TimelineMetrics.hMargin * 2
        func tall(_ words: String, _ font: UIFont) -> CGFloat {
            ceil(TimelineMetrics.hostedTextHeight(lines: max(1, wrappedLineCount(words, font: font, width: room)), font: font))
        }
        let came = at == nil || cards?.writing[fact.threadId].map { since in at.flatMap(WalnutTask.parseISO).map { $0 >= since } ?? true } == true
        let second = request != nil ? 2 + tall(fact.title, small) : came ? 2 + tall("", small) : 0
        return TimelineRow(id: place.id, revision: 0, content: .threadCard(row), height: tall(request ?? fact.title, bold) + second, card: place)
    }

    /// Words of his: the emoji under them hangs in room that is always there.
    private func saidRow(_ place: TimelineCardPlace, _ said: ChatCardFact.Said, fact: ChatCardFact, answer: ChatCardFact.Answer?, asked: Bool, width: CGFloat, expanded: Set<String>) -> TimelineRow {
        let id = "\(place.id)\(asked ? "asked" : "after")-\(said.id)", look = TimelineCardLook.self, font = TimelineTextStyler.bodyFont
        let pad = OrgLightBubble.pad
        let lines = wrappedLineCount(said.words, font: font, width: OrgLightBubble.widest(width - TimelineMetrics.hMargin * 2) - pad.side * 2)
        let cut = asked && lines > 1, open = expanded.contains(id)
        let line = [Self.clock(said.at), said.stage ?? ""].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
        let height = look.bubbleMargin.top + pad.top + TimelineMetrics.hostedTextHeight(lines: cut && !open ? 1 : max(1, lines), font: font)
            + TimelineMetrics.hostedLineHeight(TimelineTextStyler.captionFont) + pad.bottom + look.bubbleMargin.bottom
        let part = TimelineCardSaid(said: said, line: line, asked: asked, cut: cut, open: open)
        return TimelineRow(id: id, revision: open ? 1 : 0, content: .threadCard(TimelineCardRow(part: .said(part), threadId: fact.threadId, title: fact.title, word: "", answer: answer?.key)),
                           height: ceil(height), card: place)
    }

    /// An option as its words make it: one run of two inks beside its number.
    private func optionHeight(_ o: OrgThread.Option, width: CGFloat) -> CGFloat {
        let look = OrgOptionLook.self, (name, detail) = look.words(o), font = TimelineTextStyler.bodyFont
        let words = NSMutableAttributedString(string: name, attributes: [.font: look.name])
        if !detail.isEmpty { words.append(NSAttributedString(string: "  \(detail)", attributes: [.font: font])) }
        let room = width - TimelineMetrics.hMargin * 2 - look.pad.side * 2 - look.number() - look.numberGap
        let lines = wrappedLineCount(words, width: room)
        return max(look.least, ceil(TimelineMetrics.hostedTextHeight(lines: lines, font: look.name)) + look.pad.vertical * 2)
    }

    /// The one line of what he is through with.
    func acksRow(id: String, open: Bool) -> TimelineRow {
        TimelineRow(id: id, revision: open ? 1 : 0,
                    content: .threadCard(TimelineCardRow(part: .acks(open: open), threadId: "", title: "", word: OrgStatusWords.acknowledged)),
                    height: max(32, ceil(TimelineMetrics.hostedLineHeight(TimelineTextStyler.subheadlineFont)) + 12))
    }

    /// Markdown for one bold line; words that hold marks of their own stay as they are.
    private static func bold(_ words: String) -> String {
        words.contains(where: { "*_`\n".contains($0) }) ? words : "**\(words)**"
    }
}
