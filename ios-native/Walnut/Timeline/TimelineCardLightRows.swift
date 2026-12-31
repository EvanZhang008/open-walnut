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
        let place = TimelineCardPlace(id: id, greyed: false, light: .init(key: key, done: done, since: since, waits: answer?.waits == true))
        // With no key it is grey: he is through with it, or it only tells.
        let ink = TimelineCardPlace(id: id, greyed: answer.map { !$0.waits } == true, light: place.light)
        let inner = TimelineCardLook.lightWidth(width)

        var rows = [lightHead(place, fact: fact, answer: answer, width: width)]
        rows += (answer?.asked ?? []).map { saidRow(place, $0, fact: fact, asked: true, width: inner, expanded: expanded) }

        fillsText = true
        var body = wordRows(words, width: inner, namespace: namespace, from: next)
        if let question = answer?.choice?.question ?? (answer?.decides == true ? answer?.question : nil) {
            body += wordRows(Self.bold(question), width: inner, namespace: namespace, from: next + body.count)
        }
        fillsText = false
        next += body.count
        rows += body.map { $0.inCard(ink) }
        guard closed else { return rows }

        var foot = foot(place, fact: fact, answer: answer, message: message, words: words, note: note)
        if done, foot.key != .openThread { foot.key = .none }
        if answer?.snoozed != nil { foot.key = .undo }
        if answer?.asksToo == true { foot.key = .openThread }
        if note == nil {
            let why = answer?.snoozed.map { OrgStatusWords.snoozedUntil($0, now: AppClock.now()) } ?? answer?.over
            foot.line = [Self.clock(message.createdAt), why ?? ""].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
        }
        var light = TimelineCardLight(keys: true, since: since, copies: words)
        light.did = answer?.handled == true && answer?.over == nil && answer?.snoozed == nil && !done && note == nil
        light.snoozes = answer?.waits == true || answer?.snoozed != nil ? answer?.reply : nil
        if let choice = answer?.choice, !choice.options.isEmpty {
            light.list = choice
            light.heights = choice.options.map { optionHeight($0, width: inner) }
        }
        let after = (answer?.after ?? []).map { saidRow(place, $0, fact: fact, asked: false, width: inner, expanded: expanded) }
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

    /// The Request's title, over the thread's; the thread's alone where there is none.
    func lightHead(_ place: TimelineCardPlace, fact: ChatCardFact, answer: ChatCardFact.Answer?, width: CGFloat) -> TimelineRow {
        let row = TimelineCardRow(part: .name(request: answer?.request, waits: answer?.waits == true), threadId: fact.threadId, title: fact.title, word: "")
        let bold = TimelineCardLook.optionName, small = TimelineTextStyler.footnoteFont
        let room = TimelineCardLook.lightWidth(width) - TimelineMetrics.hMargin * 2
        func tall(_ words: String, _ font: UIFont) -> CGFloat {
            ceil(TimelineMetrics.hostedTextHeight(lines: max(1, wrappedLineCount(words, font: font, width: room)), font: font))
        }
        return TimelineRow(id: place.id, revision: 0, content: .threadCard(row),
                           height: answer?.request.map { tall($0, bold) + 2 + tall(fact.title, small) } ?? tall(fact.title, bold), card: place)
    }

    /// Words of his: the emoji under them hangs in room that is always there.
    private func saidRow(_ place: TimelineCardPlace, _ said: ChatCardFact.Said, fact: ChatCardFact, asked: Bool, width: CGFloat, expanded: Set<String>) -> TimelineRow {
        let id = "\(place.id)\(asked ? "asked" : "after")-\(said.id)", look = TimelineCardLook.self, font = TimelineTextStyler.bodyFont
        let room = width - TimelineMetrics.hMargin * 2, gap = ceil(room * 0.18)
        let lines = wrappedLineCount(said.words, font: font, width: room - gap - look.bubblePad.side * 2)
        let cut = asked && lines > 1, open = expanded.contains(id)
        let line = [Self.clock(said.at), said.stage ?? ""].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
        let height = look.bubbleMargin.top + look.bubblePad.top + TimelineMetrics.hostedTextHeight(lines: cut && !open ? 1 : max(1, lines), font: font)
            + TimelineMetrics.hostedLineHeight(TimelineTextStyler.captionFont) + look.bubblePad.bottom + look.bubbleMargin.bottom
        let part = TimelineCardSaid(said: said, line: line, asked: asked, cut: cut, open: open, gap: gap)
        return TimelineRow(id: id, revision: open ? 1 : 0, content: .threadCard(TimelineCardRow(part: .said(part), threadId: fact.threadId, title: fact.title, word: "")),
                           height: ceil(height), card: place)
    }

    /// An option as its words make it: one run of two inks beside its number.
    private func optionHeight(_ o: OrgThread.Option, width: CGFloat) -> CGFloat {
        let look = TimelineCardLook.self, (name, detail) = look.optionWords(o), font = TimelineTextStyler.bodyFont
        let words = NSMutableAttributedString(string: name, attributes: [.font: look.optionName])
        if !detail.isEmpty { words.append(NSAttributedString(string: "  \(detail)", attributes: [.font: font])) }
        let room = width - TimelineMetrics.hMargin * 2 - look.optionPad.side * 2 - look.numberWidth() - look.numberGap
        let lines = wrappedLineCount(words, width: room)
        return max(look.keyHeight, ceil(TimelineMetrics.hostedTextHeight(lines: lines, font: look.optionName)) + look.optionPad.vertical * 2)
    }

    /// The one line of what he is through with.
    func acksRow(id: String, open: Bool) -> TimelineRow {
        TimelineRow(id: id, revision: open ? 1 : 0,
                    content: .threadCard(TimelineCardRow(part: .acks(open: open), threadId: "", title: "", word: OrgStatusWords.acknowledged)),
                    height: ceil(TimelineMetrics.hostedLineHeight(TimelineTextStyler.footnoteFont)) + 12)
    }

    /// Markdown for one bold line; words that hold marks of their own stay as they are.
    private static func bold(_ words: String) -> String {
        words.contains(where: { "*_`\n".contains($0) }) ? words : "**\(words)**"
    }
}
