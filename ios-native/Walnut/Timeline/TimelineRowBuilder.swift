import UIKit

/// Shared layout metrics — the ONE place cell padding lives, so the actor's
/// measurement and the cells' rendering can never drift apart.
enum TimelineMetrics {
    /// One line of a reply's task pills (`aboutRow`): its height is each pill's tap
    /// target, so it never drops below this at small type sizes.
    static let aboutLineHeight: CGFloat = 30
    /// Horizontal page margin (mirrors the SwiftUI rows' 16pt).
    static let hMargin: CGFloat = 16
    /// Vertical padding around a text row (SwiftUI rows used 2).
    static let textVPad: CGFloat = 2
    /// Trailing gap reserved beside assistant text (Spacer(minLength: 32)).
    static let assistantTrailingGap: CGFloat = 32
    /// Leading gap reserved beside a user bubble (Spacer(minLength: 48)).
    static let bubbleLeadingGap: CGFloat = 48
    static let bubbleHPad: CGFloat = 14
    static let bubbleVPad: CGFloat = 10
    static let bubbleCorner: CGFloat = 20
    static let codePadding: CGFloat = 12
    /// Width added past an unwrapped block's widest line, so TextKit never wraps
    /// a line `codeSize` measured as fitting (cell and builder both use it).
    static let codeUnwrappedSlack: CGFloat = 2
    /// A code block's header strip (language label, Wrap, Copy) above its text.
    static let codeHeaderHeight: CGFloat = 36
    /// Width a WRAPPED code block's text is laid out at, for row width `width`.
    static func codeTextWidth(_ width: CGFloat) -> CGFloat {
        max(40, width - hMargin * 2 - codePadding * 2)
    }
    static let codeVMargin: CGFloat = 4
    static let chipVPad: CGFloat = 4
    static let chipHPad: CGFloat = 10
    static let chipRowVMargin: CGFloat = 1
    /// Gap between a stacked chip's name line and its detail line.
    static let chipStackSpacing: CGFloat = 1
    /// A step row of a turn (a call, reasoning, a run or fold line, a message received,
    /// a lifted refusal): no capsule, the web's density (rows about 26pt apart). Its
    /// vertical padding, its icon column's width (scaled with `.caption2`, the icon's
    /// font), the gap from that column to the text, and the gap between two step rows
    /// (`TimelineLayout`; any other pair keeps `rowSpacing`).
    static let stepVPad: CGFloat = 3
    static let stepIconBox: CGFloat = 16
    static let stepIconSpacing: CGFloat = 6
    static let stepRowGap: CGFloat = 2
    /// Vertical padding inside a tool chip's subagent badge (its own capsule,
    /// nested in the chip's) — the term the chip's height formula used to omit.
    static let badgeVPad: CGFloat = 2
    /// Card geometry, shared by the live thinking preview and the activity
    /// drawer's sections so the builder's arithmetic and the cells' padding
    /// cannot drift. `expandCardPadding` is the card's inner inset,
    /// `expandCardGap` the gap between the capsule and the card,
    /// `expandLabelGap` the gap under a section's "Input"/"Result" label,
    /// `expandSectionSpacing` the gap between two sections.
    static let expandCardPadding: CGFloat = 10
    static let expandCardGap: CGFloat = 4
    static let expandLabelGap: CGFloat = 2
    static let expandSectionSpacing: CGFloat = 6
    /// The LIVE thinking row's preview cap, in WRAPPED lines. It is on screen for
    /// the whole turn and must not push the reply off the phone, so it stays
    /// tight — the WHOLE reasoning is one tap away in the drawer, which is why a
    /// tight preview costs the reader nothing. The window it bounds is cut from
    /// the NEWEST end, in this same unit — see `TimelineLiveThinkingWindow`.
    ///
    /// There is deliberately NO history counterpart any more. A collapsed
    /// history row shows no excerpt at all (one capsule, fixed word), and the
    /// drawer that replaced the inline expansion scrolls, so nothing needs a
    /// line cap: the old `expandThinkingMaxLines = 48` existed only to stop an
    /// inline card growing without bound, and it truncated the tail of any
    /// reasoning longer than itself with no way to reach the rest.
    static let liveThinkingMaxLines = 8
    static let imageSlotHeight: CGFloat = 220
    static let localImageSide: CGFloat = 120
    static let activityHeight: CGFloat = 28
    static let failedNoticeHeight: CGFloat = 24
    static let notSentWords = "Not sent. Tap to retry."

    /// The not-sent line's row: one line at the usual sizes (24 pt), as many as its
    /// words take at the larger ones, measured narrower than drawn so it never clips.
    static func failedNoticeRowHeight(_ notice: String?, width: CGFloat) -> CGFloat {
        let font = TimelineTextStyler.captionFont
        let column = max(40, width - hMargin * 2 - font.lineHeight * 1.6 - 12)
        let lines = TimelineFileChip.lines(notice ?? notSentWords, font: font, width: column, max: 8)
        return max(failedNoticeHeight, hostedTextHeight(lines: lines, font: font) + 8)
    }
    static let loadEarlierHeight: CGFloat = 36
    static let notificationPadding: CGFloat = 12
    static let notificationVMargin: CGFloat = 3
    static let tablePadding: CGFloat = 12
    static let tableRowSpacing: CGFloat = 6
    static let tableColSpacing: CGFloat = 16
    static let maxRenderedTableRows = 60
    /// Vertical padding around a rich-HTML row. A little more than the code
    /// card's, because a card's neighbours are often other rounded containers:
    /// at 4pt a `<details>` border landed ~2pt from a chip row's outline, and two
    /// rounded boxes almost touching reads as a rendering bug.
    static let richVMargin: CGFloat = 6
    /// A rich card can never be shorter than this — a document that measures
    /// near zero (all-CSS, an image still decoding) must still be a visible,
    /// tappable row rather than a 1pt sliver.
    static let richMinHeight: CGFloat = 40
    /// …nor taller than this, and past it the cell hands scrolling back to the
    /// web view so nothing is unreachable. Deliberately far above the web
    /// console's 1600pt island cap: a nested scroller is much worse on a phone
    /// than in a mouse-driven pane (a vertical pan that starts inside the card
    /// steals the transcript's own scroll), so the cap is set past what almost
    /// any card reaches and a tall card scrolls WITH the conversation. A row's
    /// markup is clipped server-side at 48K characters (the window the live row
    /// already renders), so a very long card can still pass it; the nested-scroll
    /// path is the backstop for that one.
    static let richMaxHeight: CGFloat = 4000
    /// Height of the "building interactive block…" placeholder shown while an
    /// island is still arriving.
    static let richIslandBuildingHeight: CGFloat = 34

    /// One line of SwiftUI `Text` at `font`, which is TALLER than `UIFont`'s own
    /// line height (measured off `UIHostingController.sizeThatFits`: caption 13.67
    /// against 13.13, subheadline 19.33 against 17.02).
    ///
    /// It matters because the SwiftUI-hosted rows get their height from a FORMULA
    /// on the layout actor while SwiftUI lays their content out for real, and the
    /// two rounding in opposite directions is not symmetric: a row taller than its
    /// content adds a hair of space nobody sees, while a row SHORTER than its
    /// content has its ink shaved off (the cell clips — see
    /// TimelineCollectionController's dequeue). So a formula modelling another
    /// layout engine rounds UP, and by how much is measured, not derived —
    /// TimelineHostedHeightParityTests pins both directions.
    static func hostedLineHeight(_ font: UIFont) -> CGFloat { font.lineHeight + 2.5 }

    /// ONE line of hosted `Text`, tight. Measured through
    /// `UIHostingController` at the default text size: a caption line renders at
    /// `lineHeight + 0.54`, so +1 rounds up without the ~2pt cushion
    /// `hostedLineHeight` carries. The cushion is right for a row whose whole
    /// height IS that one line (a capsule) and wrong for a line that is one term
    /// of a sum, where it is pure reserved emptiness.
    static func hostedTightLine(_ font: UIFont) -> CGFloat { font.lineHeight + 1 }

    /// Height a hosted, WRAPPED `Text` of `lines` lines occupies.
    ///
    /// Deliberately NOT `lines * hostedLineHeight(font)`. That constant's slack is
    /// per-row, so multiplying it by a line count multiplies the slack too, and an
    /// 8-line caption body came out 23pt taller than SwiftUI laid it out — a
    /// visible band of nothing under the text.
    ///
    /// SwiftUI stacks the SECOND line onward at `lineHeight + leading` and the
    /// first at `lineHeight`, then rounds the total up to the display grid.
    /// Measured through `UIHostingController` on `Text(…).font(.caption)`, 1 / 2 /
    /// 8 lines: 14.33 / 30.33 / 126.33 at the default text size (lineHeight 14.32,
    /// leading 1.68), 13.33 / 26.33 / 104.33 at extraSmall (13.13, -0.13) and
    /// 51.33 / 102.33 / 408.33 at AccessibilityXXXL (51.31, -0.31). The +1 covers
    /// that grid round-up, which is the only part of the sum this cannot name.
    ///
    /// `leading` is why the per-line term has to come off the FONT rather than
    /// being a flat cushion: it is positive at the default caption size and
    /// negative at extraSmall and at the accessibility sizes, so any one constant
    /// shaves ink at one end of the range while reserving dead space at the other.
    static func hostedTextHeight(lines: Int, font: UIFont) -> CGFloat {
        guard lines > 0 else { return 0 }
        return CGFloat(lines) * font.lineHeight + CGFloat(lines - 1) * font.leading + 1
    }

    /// Width available to assistant text at a given page width.
    static func assistantTextWidth(_ pageWidth: CGFloat, fills: Bool = false) -> CGFloat {
        max(40, pageWidth - hMargin * 2 - (fills ? 0 : assistantTrailingGap))
    }

    /// Width the content of an expanded card (tool sections, reasoning excerpt)
    /// wraps at: the page minus the row margins minus the card's own padding.
    static func expandCardContentWidth(_ pageWidth: CGFloat) -> CGFloat {
        max(40, pageWidth - hMargin * 2 - expandCardPadding * 2)
    }

    /// Width a rich card's web view gets at a given page width — the width its
    /// measured height is keyed on, so the builder's lookup and the cell's
    /// report have to agree on exactly this expression.
    static func richContentWidth(_ pageWidth: CGFloat) -> CGFloat {
        max(40, pageWidth - hMargin * 2)
    }

    /// Width a markdown table's columns get at a given page width (inside its
    /// card's padding); a table wider than this scrolls sideways.
    static func tableContentWidth(_ pageWidth: CGFloat) -> CGFloat {
        max(40, pageWidth - hMargin * 2 - tablePadding * 2)
    }

    /// Width available to user-bubble text.
    static func bubbleTextWidth(_ pageWidth: CGFloat) -> CGFloat {
        max(40, pageWidth - hMargin * 2 - bubbleLeadingGap - bubbleHPad * 2)
    }
}

/// ChatMessage / live state → measured `TimelineRow`s. Pure CPU: runs on the
/// TimelineLayoutActor, never the main thread. Owns the (actor-confined)
/// TextKit measurer.
final class TimelineRowBuilder {
    private let measurer = TimelineTextMeasurer()
    /// `TimelineInput.wrappedCodeKeys` of the build in progress, set by the
    /// layout actor before each build (which also drops the memo of the
    /// messages a changed key is in).
    var wrappedCodeKeys: Set<String> = []
    /// `TimelineInput.cards` of the build in progress, set by the layout actor (nil: no card is drawn).
    var cards: TimelineCards?
    /// The finished parts of a live reply with cards, as laid out (`liveCardRows`).
    var livePieces: [String: [TimelineRow]] = [:]
    /// The words being laid out take the whole width of their row (`TimelineCards.light`).
    var fillsText = false

    // MARK: - Message rows

    /// Rows for one message. `expandedRowIDs` selects the pre-measured
    /// expanded height for expandable rows (tool chips, notification cards).
    ///
    /// `scope` is the conversation the message belongs to and rides in every row
    /// id it produces — the server numbers messages positionally, so the message
    /// id alone is NOT unique across conversations (see `TimelineScope`).
    func rows(for message: ChatMessage, width: CGFloat,
              expandedRowIDs: Set<String>,
              scope: String = TimelineScope.unscoped,
              queued: QueuedSend.Status? = nil,
              showAbout: Bool = false,
              showHiddenLines: Bool = false, listHidden: Bool) -> [TimelineRow] {
        let namespace = TimelineScope.namespace(scope, message.id)
        switch message.kind {
        case .tool:
            return [toolChipRow(message, namespace: namespace)]
        case .thinking:
            return [thinkingRow(message, namespace: namespace, width: width)]
        case .notification:
            return [notificationRow(message, namespace: namespace, width: width,
                                    expandedRowIDs: expandedRowIDs)]
        case .injected:
            return injectedRows(message, namespace: namespace, expandedRowIDs: expandedRowIDs, width: width)
        case nil:
            if message.isUser {
                // His Acknowledge of a question is a press, never words of his: the question says it.
                if OrgDecisionAck.reads(message.text) { return [] }
                return userRows(message, namespace: namespace, width: width, queued: queued, scope: scope)
            }
            // The agent acknowledgement line never prints (TimelineTurnMarker).
            let shown = TimelineTurnMarker.strip(message.text, listHidden: listHidden)
            let carded = cardRows(for: message, namespace: namespace, width: width, expandedRowIDs: expandedRowIDs, listHidden: listHidden)
            var rows = carded?.rows ?? assistantRows(shown == message.text ? message : message.replacingText(shown),
                                                     width: width, idPrefix: namespace)
            // What Walnut hid from the reply, for a developer (the server's ui.show_hidden_lines):
            // one closed row under the words, opening to the lines as the session wrote them.
            if showHiddenLines, !rows.isEmpty {
                rows += hiddenLinesRows(Self.hiddenLines(of: message, listHidden: listHidden), namespace: namespace,
                                        expandedRowIDs: expandedRowIDs, width: width)
            }
            // The thread the reply answers (experiment reply_thread_line), in place of
            // the About pills; else, in Main's or a lead's chat, the tasks a reply is about,
            // under it (MessageAboutTag): the server's, else the row's own line while fresh.
            if let thread = message.thread, !rows.isEmpty {
                // A thread drawn as a card above names itself there.
                if carded?.threads.contains(thread.id) != true {
                    rows.append(threadRow(id: "\(namespace)#thread", thread: thread, mine: false, width: width))
                }
            } else if showAbout, !rows.isEmpty {
                let ids = MessageAboutTag.rowAbout(message.about, text: message.text)
                if !ids.isEmpty { rows.append(aboutRow(id: "\(namespace)#about", ids: ids, width: width)) }
            }
            // The reply the cloud companion computed while the Mac was out of
            // reach says so, under the reply, live and after a reload alike (both
            // arrive here as `answeredBy`, see ChatStore.finalizeTurn and
            // CloudAnswerMarks). A reply the Mac computed carries nothing.
            if message.answeredOnCloud {
                rows.append(chipRow(
                    id: "\(namespace)#answeredBy", icon: "cloud",
                    text: Self.answeredOnCloudCaption, width: width
                ))
            }
            return rows
        }
    }

    /// The tasks a reply is about, as the timeline's task links: each a status dot
    /// in its task's live color and its live title, one tap opening the task (the
    /// `walnut-task://` link every mention uses). One text row, so it wraps and is
    /// measured like any prose; it re-renders when a title or a shown state moves
    /// (`TaskMentionResolver.version`).
    func aboutRow(id: String, ids: [String], width: CGFloat) -> TimelineRow {
        let resolver = TaskMentionResolver.shared
        let caption = TimelineTextStyler.captionFont
        let label = UIFont.systemFont(ofSize: TimelineTextStyler.caption2Font.pointSize, weight: .semibold)
        let pill = UIFont.systemFont(ofSize: TimelineTextStyler.footnoteFont.pointSize, weight: .semibold)
        let lead = Self.aboutLabel + "   "
        // Each line is a tap target of its own height (the link's hit area is its line),
        // and a wrapped line starts under the first pill, not under "About".
        let line = max(TimelineMetrics.aboutLineHeight, ceil(pill.lineHeight * 1.5))
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = line
        paragraph.maximumLineHeight = line
        paragraph.headIndent = ceil((lead as NSString).size(withAttributes: [.font: label]).width)
        let lift = (line - pill.lineHeight) / 3
        let text = NSMutableAttributedString(string: lead, attributes: [
            .font: label, .foregroundColor: ReadableText.secondaryUIColor, .baselineOffset: lift,
        ])
        var drawnStates: [String] = []
        var spoken: [String] = []
        for (index, taskID) in ids.enumerated() {
            let state = resolver.state(for: taskID).flatMap(UserState.init(rawValue:))
            drawnStates.append(state?.rawValue ?? "")
            let title = resolver.title(for: taskID) ?? taskID
            spoken.append(state.map { "\(title), \($0.label)" } ?? title)
            if index > 0 { text.append(NSAttributedString(string: "    ", attributes: [.font: caption])) }
            // The dot and the title are one link, so a tap on either opens the task;
            // the no-break space keeps the dot on its title's line.
            let link = TaskMentionLink.url(for: taskID)
            var dot: [NSAttributedString.Key: Any] = [
                .font: caption, .foregroundColor: Self.aboutDotColor(state), .baselineOffset: lift,
            ]
            var name: [NSAttributedString.Key: Any] = [
                .font: pill, .foregroundColor: Theme.Chat.accentColor, .baselineOffset: lift,
            ]
            if let link { dot[.link] = link; name[.link] = link }
            text.append(NSAttributedString(string: "\u{25CF}\u{00A0}", attributes: dot))
            text.append(NSAttributedString(string: title, attributes: name))
        }
        let whole = NSRange(location: 0, length: text.length)
        text.addAttribute(.paragraphStyle, value: paragraph, range: whole)
        // VoiceOver reads the states as words: a dot alone says "black circle".
        text.addAttribute(.timelineSpoken, value: "\(Self.aboutLabel): " + spoken.joined(separator: ". "), range: whole)
        // A dot's color is the one thing here the row's plain text (its contentKey)
        // does not carry: the states ride the revision, so a moved task reloads the cell.
        return textRow(id: id, revision: drawnStates.joined(separator: ",").hashValue,
                       attributed: text, width: width)
    }

    /// The thread a message went to, one line of the bubble's small gray type under it
    /// (experiment reply_thread_line; web `reply-thread-line.tsx`): a curved arrow and the
    /// title, right under his bubble, left under the answer. Not a link here yet: the web opens it.
    func threadRow(id: String, thread: ReplyThread, mine: Bool, width: CGFloat) -> TimelineRow {
        let title = thread.title ?? "A thread"
        let font = TimelineTextStyler.caption2Font
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = mine ? .right : .left
        let attributes: [NSAttributedString.Key: Any] = [
            .font: font, .foregroundColor: ReadableText.secondaryUIColor, .paragraphStyle: paragraph,
        ]
        let text = NSMutableAttributedString(attributedString: Self.replyArc(font: font))
        text.append(NSAttributedString(string: " " + title, attributes: attributes))
        text.addAttributes([.paragraphStyle: paragraph], range: NSRange(location: 0, length: text.length))
        return textRow(id: id, revision: title.hashValue, attributed: text, width: width)
    }

    /// The mark in front of a thread line: one smooth quarter curve ending in a small arrowhead,
    /// in the line's own gray, drawn for light and dark (web `ReplyArc`, the same 12-unit path).
    /// A curve, not a right-angle corner, which looks rigid.
    static func replyArc(font: UIFont) -> NSAttributedString {
        let side = (font.capHeight * 1.35).rounded(.up)
        let size = CGSize(width: side, height: side)
        let asset = UIImageAsset()
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            let color = ReadableText.secondaryUIColor.resolvedColor(with: traits)
            let image = UIGraphicsImageRenderer(size: size).image { _ in
                let u = side / 12
                color.setStroke()
                let curve = UIBezierPath()
                // The web's path (reply-thread-line.tsx ReplyArc): one round stroke, no corner.
                curve.move(to: CGPoint(x: 2.4 * u, y: 1.2 * u))
                curve.addCurve(to: CGPoint(x: 6 * u, y: 9.8 * u),
                               controlPoint1: CGPoint(x: 2 * u, y: 6.2 * u),
                               controlPoint2: CGPoint(x: 2.9 * u, y: 9.7 * u))
                curve.addCurve(to: CGPoint(x: 10 * u, y: 9.7 * u),
                               controlPoint1: CGPoint(x: 7.3 * u, y: 9.9 * u),
                               controlPoint2: CGPoint(x: 8.5 * u, y: 9.8 * u))
                let head = UIBezierPath()
                head.move(to: CGPoint(x: 8.4 * u, y: 8.1 * u))
                head.addLine(to: CGPoint(x: 10.1 * u, y: 9.7 * u))
                head.addLine(to: CGPoint(x: 8.4 * u, y: 11.2 * u))
                for path in [curve, head] {
                    path.lineWidth = max(1, 1.3 * u)
                    path.lineCapStyle = .round
                    path.lineJoinStyle = .round
                    path.stroke()
                }
            }
            asset.register(image, with: traits)
        }
        let attachment = NSTextAttachment()
        attachment.image = asset.image(with: UITraitCollection.current)
        // Sits on the baseline like the web mark (vertical-align a little under it).
        attachment.bounds = CGRect(x: 0, y: font.descender * 0.6, width: side, height: side)
        return NSAttributedString(attachment: attachment)
    }

    /// The word in front of a reply's task pills (the web's "About").
    static let aboutLabel = "About"

    /// A pill's dot: its task's user state, grey while the phone does not know it.
    static func aboutDotColor(_ state: UserState?) -> UIColor {
        guard let state else { return .systemGray3 }
        return state == .waiting ? .systemGray : UIColor(UserStatePill.color(state))
    }

    /// Caption under a reply the cloud companion answered on its own.
    static let answeredOnCloudCaption = "Answered on Cloud"

    /// VoiceOver's name for the user's own photos in a sent message.
    static func sentPhotosLabel(count: Int) -> String {
        count == 1 ? "Photo you sent" : "\(count) photos you sent"
    }

    // MARK: - User bubble

    private func userRows(_ message: ChatMessage, namespace: String,
                          width: CGFloat, queued: QueuedSend.Status? = nil,
                          scope: String = TimelineScope.unscoped) -> [TimelineRow] {
        let addedMenu = message.walnutAddedToggle.map {
            TimelineAddedMenu(count: $0.count, shown: $0.shown,
                              toggleRowID: TimelineTurnFold.revealRowID(scope: scope, key: $0.key))
        }
        var rows: [TimelineRow] = []
        var index = 0
        func nextID() -> String { defer { index += 1 }; return "\(namespace)#\(index)" }

        if let images = message.localImages, !images.isEmpty {
            rows.append(TimelineRow(
                id: nextID(), revision: images.count,
                content: .localImages(datas: images, dimmed: message.pending == true),
                height: TimelineMetrics.localImageSide + 4
            ))
        }
        // Files still on this phone: one card each, with the upload's progress.
        let localFiles = message.localFiles ?? []
        // A recorded video's stills are part of its card.
        for file in localFiles where !file.isStill {
            let chip = TimelineFileChip.local(file, held: message.uploadHeld?[file.id],
                                              pending: message.pending == true, failed: message.failed == true,
                                              failedHere: message.uploadFailedID == file.id,
                                              stillFailed: ComposerFile.isStill(message.uploadFailedID, of: file.id, in: localFiles),
                                              caption: ComposerFile.clipCaption(for: file, in: localFiles))
            rows.append(TimelineRow(
                id: nextID(), revision: 0, content: .fileAttachment(chip),
                height: chip.height(rowWidth: width)
            ))
        }
        // A message this phone composed is the user's own words, never an envelope.
        let locallyComposed = message.failed == true || message.pending == true || queued != nil
            || message.clientMessageId != nil || message.messageId != nil
        let segments = locallyComposed ? [.text(message.text)]
            : PeerMessagePresentation.segments(message.text, received: message.sentBy == "agent")
                ?? [.text(message.text)]
        for segment in segments {
            switch segment {
            case .message(let description):
                rows.append(peerMessageRow(id: nextID(), description: description, width: width))
            case .text(let rawText):
                let sent = AttachmentHeaders.split(rawText)
                if let sent {
                    // A file that is a picture shows as one, like the photos above it,
                    // unless it never reached the host: then its card says why.
                    let pictures = sent.imagePaths + sent.filePaths.filter {
                        MarkdownParser.isImagePath($0) && sent.copyFailures[$0] == nil
                    }
                    for path in pictures {
                        rows.append(TimelineRow(
                            id: nextID(), revision: 0,
                            content: .image(raw: path, alt: (path as NSString).lastPathComponent,
                                            spoken: Self.sentPhotosLabel(count: 1), mine: true),
                            height: TimelineMetrics.imageSlotHeight
                        ))
                    }
                    for path in sent.filePaths where !MarkdownParser.isImagePath(path) || sent.copyFailures[path] != nil {
                        let chip = TimelineFileChip.sent(path: path, copyFailure: sent.copyFailures[path],
                                                         caption: sent.clipCaption(forPath: path))
                        rows.append(TimelineRow(
                            id: nextID(), revision: 0,
                            content: .fileAttachment(chip),
                            height: chip.height(rowWidth: width)
                        ))
                    }
                }
                let displayText = sent?.text ?? rawText
                guard !displayText.isEmpty else { continue }
                let failed = message.failed == true
                let text = TimelineTextStyler.bubbleText(displayText)
                let size = measurer.measure(text, width: TimelineMetrics.bubbleTextWidth(width))
                let height = size.height + TimelineMetrics.bubbleVPad * 2 + TimelineMetrics.textVPad * 2
                rows.append(TimelineRow(
                    id: nextID(),
                    // Flags mutate on the same optimistic id — carry them in the
                    // revision so the cell reloads when pending settles / fails.
                    revision: (failed ? 2 : 0) + (message.pending == true ? 1 : 0),
                    content: .userBubble(text: text, textSize: size, failed: failed,
                                         pending: message.pending == true, added: addedMenu),
                    height: height
                ))
            }
        }
        wear(message.reactions, on: &rows, nextID: nextID)
        if let thread = message.thread, message.failed != true {
            rows.append(threadRow(id: nextID(), thread: thread, mine: true, width: width))
        }
        if message.failed == true {
            // Revision distinguishes the waiting copy from the terminal one so
            // the cell reloads when the automatic ladder gives up.
            rows.append(TimelineRow(
                id: nextID(), revision: message.retryNotice == nil ? 0 : 1,
                content: .failedNotice(notice: message.retryNotice),
                height: TimelineMetrics.failedNoticeRowHeight(message.retryNotice, width: width)
            ))
        } else if let queued, queued != .undecided {
            // Never both. A banked message has not been posted, so it cannot also
            // have failed to post — and an `undecided` entry is the failed bubble
            // above, which is why it is excluded here rather than badged.
            let delivering = queued == .processing
            let delivered = queued == .delivered
            let waits = delivering || delivered ? nil : message.waitsNote
            // Side by side at ordinary text sizes, stacked once the user asks for
            // accessibility text: MEASURED on the pinned simulator, one row could not
            // hold both controls at accessibility-XXXL (the two of them want ~410pt of
            // a 313pt track) and SwiftUI answered by wrapping to 104pt against a row
            // reserving 58pt, which on a hosted cell is 46pt of ink drawn over the
            // next message.
            let stacked = TimelineTextStyler.adoptedCategory.isAccessibilityCategory
            rows.append(TimelineRow(
                id: nextID(), revision: (delivering ? 1 : 0) + (stacked ? 2 : 0) + (delivered ? 4 : 0) + (waits != nil ? 8 : 0),
                content: .queuedNotice(delivering: delivering, stacked: stacked, delivered: delivered, waits: waits),
                height: Self.queuedNoticeHeight(delivering: delivering || delivered, stacked: stacked)
            ))
        }
        return rows
    }

    /// A received row this build cannot take apart still reads as one line, never
    /// as its raw markup or an expandable card.
    func peerMessageRow(id: String, description: PeerMessageDescription, width: CGFloat) -> TimelineRow {
        TimelineRow(id: id, revision: 0, content: .peerMessage(description),
                    height: peerMessageHeight(description, width: width))
    }

    /// How many lines of the opening message show before "Show more" (the web's dozen).
    static let openingLines = 12

    /// The words' own row, above the "Show more" row `id`.
    static func openingTextID(_ id: String) -> String { "\(id)#text" }

    /// The words of the message that started the session, under its description: at most
    /// `openingLines` lines, then a "Show more" row that opens the rest in place (its open
    /// state is the row id's, in `expandedRowIDs`), so a long hand-over never fills the screen.
    func openingWordsRows(_ words: String, id: String, expanded: Bool, width: CGFloat) -> [TimelineRow] {
        func styled(_ s: String) -> NSAttributedString {
            TimelineTextStyler.bubbleText(s, font: TimelineTextStyler.subheadlineFont)
        }
        let textWidth = TimelineMetrics.assistantTextWidth(width)
        func fits(_ s: String) -> Bool { measurer.lineCount(styled(s), width: textWidth) <= Self.openingLines }
        // No line holds more than this many characters, so what is measured stays small.
        let head = String(words.prefix(Self.openingLines * 120))
        let whole = head.count == words.count && fits(words)
        var shown = words
        if !whole, !expanded {
            let points = Array(head)
            var low = 0, high = points.count
            while low < high {
                let mid = (low + high + 1) / 2
                if fits(String(points[..<mid]) + "…") { low = mid } else { high = mid - 1 }
            }
            shown = String(points[..<low]).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
        }
        var hasher = Hasher()
        hasher.combine(shown)
        var rows = [textRow(id: Self.openingTextID(id), revision: hasher.finalize(), attributed: styled(shown), width: width)]
        if !whole {
            rows.append(foldRow(id: id, phrase: expanded ? "Show less" : "Show more", failures: .none,
                                expanded: expanded, width: width))
        }
        return rows
    }

    /// A received message is a step row like every other step (the web's design 1):
    /// who sent it and its title on one line, or, at an accessibility size, the title
    /// on a line of its own under the sender (`PeerMessageDescriptionView`).
    private func peerMessageHeight(_ description: PeerMessageDescription, width: CGFloat) -> CGFloat {
        Self.stepRowHeight(stacked: TimelineChipLayout.stacksDetail(TimelineTextStyler.adoptedCategory))
    }

    // MARK: - Assistant markdown

    /// `cache` routing mirrors ChatMarkdownBody: history rows go through the
    /// shared parse cache; the live tail must skip it.
    ///
    /// `idPrefix` is the row-id namespace, already scoped to the conversation by
    /// the caller (`TimelineScope.namespace`); omitting it falls back to the bare
    /// message id, which is the unscoped id space direct callers use.
    func assistantRows(
        _ message: ChatMessage, width: CGFloat,
        idPrefix: String? = nil, cache: MarkdownParser.CacheMode = .shared,
        clipOversized: Bool = true, revision: Int = 0, firstIndex: Int = 0
    ) -> [TimelineRow] {
        let prefix = idPrefix ?? message.id
        let text = message.text
        if RichHTMLSegments.isRich(text) {
            return richRows(text, width: width, idPrefix: prefix, cache: cache,
                            clipOversized: clipOversized, revision: revision, firstIndex: firstIndex)
        }

        var rows: [TimelineRow] = []
        var index = firstIndex
        func nextID() -> String { defer { index += 1 }; return "\(prefix)#\(index)" }

        if ChatMarkdownBody.isBlockMarkdown(text) || ChatMarkdownBody.containsImageRef(text) {
            appendBlockRows(text, width: width, revision: revision, cache: cache,
                            clipOversized: clipOversized, nextID: nextID, into: &rows)
        } else if !text.isEmpty {
            rows.append(textRow(id: nextID(), revision: revision,
                                attributed: TimelineTextStyler.inlineText(text, lineBreakTags: true),
                                width: width))
        }
        return rows
    }

    /// Rows for a reply that carries raw HTML: markdown runs stay native text
    /// rows, html runs become web documents, in source order.
    ///
    /// ONE id counter across the whole reply, so a card appearing between two
    /// paragraphs doesn't renumber (and therefore re-create) the rows after it.
    ///
    /// Split out from `assistantRows` so a caller that ALREADY classified the
    /// text can come straight here: the live path re-classifies its whole window
    /// every tick, and paying that scan twice per tick bought nothing.
    private func richRows(_ text: String, width: CGFloat, idPrefix: String,
                          cache: MarkdownParser.CacheMode, clipOversized: Bool,
                          revision: Int, firstIndex: Int = 0) -> [TimelineRow] {
        var rows: [TimelineRow] = []
        var index = firstIndex
        func nextID() -> String { defer { index += 1 }; return "\(idPrefix)#\(index)" }

        // `cache == .skip` is this builder's existing "you are looking at the
        // live tail" signal (liveRows routes the live window that way), which is
        // exactly what the segmenter needs to know: a card the model is still
        // writing must not be frozen as a finished segment.
        let live = cache == .skip
        let segments = RichHTMLSegments.segments(text, streaming: live)
        for (position, segment) in segments.enumerated() {
            // Only the LAST segment can still grow — every earlier one is frozen
            // byte-for-byte once emitted (the segmenter's prefix invariant). So
            // "churning" is a property of the trailing run, not of the message:
            // flagging a settled card as streaming would make its cell throttle
            // reloads it is never going to get, and spending the caller's
            // per-tick revision on a frozen run reloads a cell whose content
            // cannot have changed.
            let churning = live && position == segments.count - 1
            switch segment {
            case .markdown(let markdown):
                appendBlockRows(markdown, width: width, revision: churning ? revision : 0,
                                cache: cache, clipOversized: clipOversized,
                                nextID: nextID, into: &rows)
            case .html(let html, let key):
                // A segment with nothing to draw gets no row at all. While
                // streaming, a `<style>` block the model writes before its card is
                // its own segment, and rendering it produced an empty 40pt box
                // above the card the reader is watching. Its rules still reach the
                // card: the segmenter copies every message-level `<style>` into
                // every html segment.
                guard RichHTMLSegments.hasRenderableContent(html: html) else { continue }
                rows.append(richRow(id: nextID(), html: html, key: key,
                                    streaming: churning, width: width))
            case .island(let html, let key, let complete):
                rows.append(islandRow(id: nextID(), html: html, key: key,
                                      complete: complete, width: width))
            }
        }
        return rows
    }

    /// The block pipeline (parse → styled pieces → one row per piece). Factored
    /// out because a rich reply runs it once per markdown run: two copies would
    /// drift, and the copy the rich path used would be the one nobody notices
    /// is out of date.
    private func appendBlockRows(
        _ text: String, width: CGFloat, revision: Int,
        cache: MarkdownParser.CacheMode, clipOversized: Bool,
        nextID: () -> String, into rows: inout [TimelineRow]
    ) {
        let blocks = MarkdownParser.parse(text, cache: cache, clipOversized: clipOversized)
        for piece in TimelineTextStyler.pieces(from: blocks) {
            switch piece {
            case .text(let attributed):
                rows.append(textRow(id: nextID(), revision: revision,
                                    attributed: attributed, width: width))
            case .code(let code, let language):
                rows.append(codeRow(id: nextID(), revision: revision, code: code,
                                    language: language, width: width))
            case .image(let raw, let alt):
                rows.append(TimelineRow(
                    id: nextID(), revision: revision,
                    content: .image(raw: raw, alt: alt),
                    height: TimelineMetrics.imageSlotHeight
                ))
            case .table(let header, let tableRows):
                rows.append(tableRow(id: nextID(), revision: revision,
                                     header: header, rows: tableRows, width: width))
            }
        }
    }

    /// One fenced block: header + colored text, unwrapped (its widest line, the
    /// cell scrolls sideways) or wrapped at the card's width.
    func codeRow(id: String, revision: Int, code rawCode: String, language: String?,
                 width: CGFloat) -> TimelineRow {
        // A fence still streaming ends in the newline of the line just written:
        // not a line to draw, and not something Copy should hand a terminal.
        var trimmed = Substring(rawCode)
        while trimmed.last == "\n" { trimmed = trimmed.dropLast() }
        let code = String(trimmed)
        let key = CodeHighlighter.blockKey(code: code, language: language)
        let codeWrap = wrappedCodeKeys.contains(key)
        let font = TimelineTextStyler.codeFont
        let fence = CodeHighlighter.fence(language)
        let colored = CodeHighlighter.attributed(code, grammar: fence.grammar, font: font)
        let attributed = codeWrap ? CodeHighlighter.hangingIndents(colored, font: font) : colored
        // The cell draws through a TextKit text view, so both shapes are measured
        // by the same TextKit stack (a line is lineHeight plus leading there,
        // not the bare lineHeight, which would clip the last line).
        let size: CGSize
        var fits = false
        if code.isEmpty {
            fits = !codeWrap
            size = CGSize(width: codeWrap ? TimelineMetrics.codeTextWidth(width) : 0, height: ceil(font.lineHeight))
        } else if codeWrap {
            let textWidth = TimelineMetrics.codeTextWidth(width)
            size = CGSize(width: textWidth, height: measurer.height(attributed, width: textWidth))
        } else {
            // Widest line, plus the cell's 2pt of slack so no line wraps.
            let widest = measurer.codeSize(code, font: font).width
            fits = widest <= TimelineMetrics.codeTextWidth(width)
            size = CGSize(width: widest, height: measurer.height(attributed, width: widest + TimelineMetrics.codeUnwrappedSlack))
        }
        return TimelineRow(
            // A flip reloads the cell even when no line was long enough to
            // change the height: its Wrap button shows the state.
            id: id, revision: codeWrap ? ~revision : revision,
            content: .code(TimelineCodeBlock(text: code, attributed: attributed, label: fence.label,
                                             contentSize: size, wrapped: codeWrap, key: key, fits: fits)),
            height: TimelineMetrics.codeHeaderHeight + size.height + TimelineMetrics.codePadding * 2
                + TimelineMetrics.codeVMargin * 2
        )
    }

    private func textRow(id: String, revision: Int, attributed: NSAttributedString,
                         width: CGFloat) -> TimelineRow {
        let h = measurer.height(attributed, width: TimelineMetrics.assistantTextWidth(width, fills: fillsText))
        return TimelineRow(id: id, revision: revision, content: .text(attributed),
                           height: h + TimelineMetrics.textVPad * 2)
    }

    // MARK: - Rich HTML rows

    /// One web document.
    ///
    /// `revision` rides the document key's hash rather than the caller's
    /// revision: a streaming card keeps the SAME row id across ticks (that is
    /// what stops the cell from being torn down and losing `<details>` state),
    /// so without a content-derived revision the diff would see "same id, same
    /// height" and never hand the cell the markup that just arrived.
    private func richRow(id: String, html: String, key: String,
                         streaming: Bool, width: CGFloat) -> TimelineRow {
        let displayedKey = RichHTMLDocument.contentKey(body: html, key: key)
        return TimelineRow(
            id: id, revision: displayedKey.hashValue,
            content: .richHTML(html: html, key: displayedKey, streaming: streaming),
            height: richRowHeight(id: id, html: html, key: displayedKey, width: width)
        )
    }

    private func islandRow(id: String, html: String, key: String,
                           complete: Bool, width: CGFloat) -> TimelineRow {
        // An incomplete island is drawn as a script-free preview of the markup so
        // far (the cell's `.islandPreview`), sized like a streaming card from its
        // own measurement, and the finished island takes that same height. Only
        // while nothing in it would draw is it the constant-height label. The
        // estimate reads the PREVIEW body, so script text still to run is not
        // counted as prose to lay out.
        let height: CGFloat
        if complete {
            height = islandRowHeight(id: id, html: html, key: key, width: width)
        } else {
            // No result strip: a preview runs no code, so it has none to offer.
            height = RichHTMLDocument.islandPreviewDraws(html)
                ? richRowHeight(id: id, html: RichHTMLDocument.islandPreviewBody(html), key: key, width: width)
                : TimelineMetrics.richIslandBuildingHeight + TimelineMetrics.richVMargin * 2
        }
        return TimelineRow(
            // Completion must be visible to the diff even if the html between
            // the last building tick and the closing fence is byte-identical.
            id: id, revision: key.hashValue &+ (complete ? 1 : 0),
            content: .richIsland(html: html, key: key, complete: complete),
            height: height
        )
    }

    /// A rich row's FULL height: best-known document height, clamped, plus the
    /// row's own margins. One formula, shared by the first build and by a
    /// re-bank — a second copy would drift the moment the clamps move.
    private func richRowHeight(id: String, html: String, key: String,
                               width: CGFloat) -> CGFloat {
        documentHeight(id: id, html: html, key: key, width: width)
            + TimelineMetrics.richVMargin * 2
    }

    /// A complete island's row: its document, plus the result strip under it when the
    /// island has offered the AI a result (`IslandResultStrip`; the cell lays the strip
    /// out with the same function). A strip that comes or goes reports the document's
    /// identity as moved, so `rebankRichHeights` lands here again.
    private func islandRowHeight(id: String, html: String, key: String,
                                 width: CGFloat) -> CGFloat {
        richRowHeight(id: id, html: html, key: key, width: width)
            + IslandResultStrip.rowExtra(
                storeKey: IslandStateStore.storeKey(rowID: id, islandKey: key),
                width: TimelineMetrics.richContentWidth(width))
    }

    /// The height-cache identities the rich rows in `rows` read: a rich row's
    /// height comes from its DOCUMENT key or, mid-stream, from its ROW id, so a
    /// measurement that moves either one moves this row. Empty means "no row
    /// here can be revised after the fact", which is how the actor knows a memo
    /// entry (or the live head) is none of a measurement's business.
    static func richIdentities(in rows: [TimelineRow]) -> Set<String> {
        var identities: Set<String> = []
        for row in rows {
            switch row.content {
            case .richHTML(_, let key, _), .richIsland(_, let key, _):
                identities.insert(RichHTMLHeightCache.documentIdentity(key))
                identities.insert(RichHTMLHeightCache.rowIdentity(row.id))
            default:
                continue
            }
        }
        return identities
    }

    /// Re-resolve the heights of exactly the rich rows whose banked height just
    /// moved, leaving every other row — and the markdown parse behind it —
    /// alone.
    ///
    /// A measurement changes a HEIGHT, never markup, so the alternative (throw
    /// the memo entry away and rebuild the message) re-segmented the reply and
    /// re-parsed its markdown to arrive at byte-identical rows. On a reply that
    /// segments into many documents that is once per card as the cards measure
    /// themselves one by one; here it is two dictionary lookups per moved row.
    func rebankRichHeights(_ rows: [TimelineRow], width: CGFloat,
                           changed: Set<String>) -> [TimelineRow] {
        var out = rows
        for (index, row) in rows.enumerated() {
            switch row.content {
            case .richHTML(let html, let key, _):
                guard Self.moved(row.id, key, changed) else { continue }
                out[index] = TimelineRow(
                    id: row.id, revision: row.revision, content: row.content,
                    height: richRowHeight(id: row.id, html: html, key: key, width: TimelineCardLook.width(of: row, page: width)),
                    card: row.card)
            case .richIsland(let html, let key, let complete):
                // A building island with nothing to draw yet is a fixed-height
                // label, never a measured document: re-banking it would hand the
                // label the height of the card it is going to become. One that
                // draws is a preview, measured like any card.
                guard Self.moved(row.id, key, changed),
                      complete || RichHTMLDocument.islandPreviewDraws(html) else { continue }
                let at = TimelineCardLook.width(of: row, page: width)
                out[index] = TimelineRow(
                    id: row.id, revision: row.revision, content: row.content,
                    height: complete
                        ? islandRowHeight(id: row.id, html: html, key: key, width: at)
                        : richRowHeight(id: row.id, html: RichHTMLDocument.islandPreviewBody(html),
                                        key: key, width: at),
                    card: row.card)
            default:
                continue
            }
        }
        return out
    }

    private static func moved(_ rowID: String, _ key: String, _ changed: Set<String>) -> Bool {
        changed.contains(RichHTMLHeightCache.documentIdentity(key))
            || changed.contains(RichHTMLHeightCache.rowIdentity(rowID))
    }

    /// Height for a rich document, best source first: the exact measurement
    /// banked for this document at this width → whatever this ROW last
    /// measured → a rough estimate.
    ///
    /// The per-ROW fallback is not only for streaming. A `<style>` block the
    /// model writes LATE is harvested into every earlier html segment (the
    /// alternative being a permanently unstyled card), so a settled card's key
    /// can change once, late. Keyed on the row instead, its height survives
    /// that: without the fallback a finished card would visibly jump back to
    /// the estimate and then re-measure.
    ///
    /// Clamped HERE as well as in the cell: an estimate or a stale row height
    /// must never claim more room than the cell will ever report, or the card
    /// keeps a permanent gap underneath it.
    private func documentHeight(id: String, html: String, key: String,
                                width: CGFloat) -> CGFloat {
        let contentWidth = TimelineMetrics.richContentWidth(width)
        let cache = RichHTMLHeightCache.shared
        let height = cache.height(key: key, width: contentWidth)
            ?? cache.lastHeight(rowID: id)
            ?? RichHTMLHeightCache.estimate(html: html, width: contentWidth)
        return min(TimelineMetrics.richMaxHeight, max(TimelineMetrics.richMinHeight, height))
    }

    // MARK: - Live turn (LiveMarkdownWindow semantics)

    /// Rows for the streaming live turn. Head rows are byte-stable across
    /// ticks (LiveMarkdownWindow quantization) — the actor caches them keyed
    /// on the head string; only the tail re-parses/re-measures per tick.
    ///
    /// A RICH window is the one exception: it is rendered whole (see below), so
    /// there is no head to memoize while the model is writing markup.
    ///
    /// The live rows are scoped like every other row: a live turn belongs to ONE
    /// conversation, and an unscoped "live-tail#0" would diff clean against the
    /// previous conversation's live tail.
    func liveRows(
        liveText: String, storeTruncated: Bool, activity: String?,
        width: CGFloat, tailRevision: Int,
        cachedHead: (key: String, rows: [TimelineRow])?,
        scope: String = TimelineScope.unscoped,
        liveThinking: String = "",
        liveTools: [LiveToolCall] = [],
        expandedRowIDs: Set<String> = [],
        runFoldedElsewhere: Bool = false,
        showHiddenLines: Bool = false,
        listHidden: Bool
    ) -> (rows: [TimelineRow], headCache: (key: String, rows: [TimelineRow])?) {
        var rows: [TimelineRow] = []
        var headCache = cachedHead
        let rawLive = liveText
        // The acknowledgement line never prints, not even half-written.
        let liveText = TimelineTurnMarker.stripLive(liveText, listHidden: listHidden)
        // Once the turn has called a tool, its reasoning rides that call's run
        // (`liveToolRows`), the way the transcript folds it: one collapsed line
        // for everything the turn did. Before that it is the thought's own fold
        // line, "> Thinking", above the live text. Either way it disappears the moment the store
        // clears its accumulation (a canonical history load lands), which is the
        // same instant the fetched `kind:"thinking"` rows appear, so the same
        // reasoning is never on screen twice.
        let thinkingRidesRun = liveTools.contains { Self.liveCallFolds($0) }
        let thinkingRows = thinkingRidesRun ? [] : loneLiveThinkingRows(
            liveThinking: liveThinking, width: width, scope: scope,
            expandedRowIDs: expandedRowIDs, running: true)
        rows.append(contentsOf: thinkingRows)
        if !liveText.isEmpty {
            let seg = LiveMarkdownWindow.segments(liveText)
            if seg.omittedPrefix || storeTruncated {
                rows.append(TimelineRow(id: TimelineScope.namespace(scope, "live-truncated"),
                                        revision: 0,
                                        content: .truncationChip, height: 26))
            }
            // The text LiveMarkdownWindow decided to render, as one string. The
            // head/tail pair is a MEMOIZATION device, not a rendering boundary;
            // `head + tail` is the window by construction, and is `liveText`
            // itself whenever nothing was dropped (so an ordinary tick copies
            // nothing).
            let window = seg.omittedPrefix ? seg.head + seg.tail : liveText
            if let carded = liveCardRows(rawLive, width: width, scope: scope, revision: tailRevision, listHidden: listHidden) {
                headCache = nil
                rows.append(contentsOf: carded)
            } else if RichHTMLSegments.isRich(window) {
                // A rich window is segmented WHOLE, never split into head and
                // tail. `safeBoundary` balances code fences and nothing else, so
                // it happily cuts on a blank line at HTML depth 1. Measured on a
                // 12K card-shaped reply whose card straddles the boundary: the
                // head document ended mid-`<div>`, and the tail — whose own depth
                // scan starts at zero — then cut the remainder at every blank line
                // inside the card, turning ONE card into eight documents, the last
                // of them nothing but the orphaned `</div>`. None of them carried
                // the harvested `<style>` either, because the harvest is
                // MESSAGE-scoped inside the segmenter and a second call cannot see
                // the first call's CSS: the reader watched the bottom of a card
                // render naked until the turn settled and the finalized message
                // was segmented in one piece. Both halves of that are structural —
                // one document needs one segmentation over one text — so the split
                // has to go rather than be repaired.
                //
                // The cost this gives up is the head's parse memo, and it stays
                // bounded because the WINDOW is bounded (`windowKeep`) — which is
                // the guarantee LiveMarkdownWindow actually makes. Per-tick work
                // is O(window), never O(reply), which is the 0x8BADF00D bug class
                // the window exists to close.
                //
                // ONE id namespace for the whole window, too: a card keeps its
                // row id (and therefore its banked height and its `<details>`
                // state) as the window slides, where the two-prefix split
                // renumbered every tail row and changed its prefix each time the
                // head boundary advanced a quantum.
                headCache = nil
                rows.append(contentsOf: richRows(
                    window, width: width,
                    idPrefix: TimelineScope.namespace(scope, "live"), cache: .skip,
                    clipOversized: false, revision: tailRevision
                ))
            } else {
                if !seg.head.isEmpty {
                    if let cached = cachedHead, cached.key == seg.head {
                        rows.append(contentsOf: cached.rows)
                    } else {
                        let headRows = assistantRows(
                            ChatMessage(id: "live-head", role: "assistant", text: seg.head,
                                        createdAt: "", kind: nil),
                            width: width,
                            idPrefix: TimelineScope.namespace(scope, "live-head"),
                            cache: .shared, clipOversized: false
                        )
                        headCache = (seg.head, headRows)
                        rows.append(contentsOf: headRows)
                    }
                } else {
                    headCache = nil
                }
                if !seg.tail.isEmpty {
                    rows.append(contentsOf: assistantRows(
                        ChatMessage(id: "live-tail", role: "assistant", text: seg.tail,
                                    createdAt: "", kind: nil),
                        width: width,
                        idPrefix: TimelineScope.namespace(scope, "live-tail"),
                        cache: .skip, clipOversized: false, revision: tailRevision
                    ))
                }
            }
        } else {
            headCache = nil
        }
        // What Walnut hides from the reply so far, under it as the saved reply will have it; the reply's
        // open end (its last line, a card or tasks tag still being written) is held back until it closes
        // (CardLinesOut.liveHiddenLines).
        if showHiddenLines, !liveText.isEmpty {
            rows += hiddenLinesRows(CardLinesOut.liveHiddenLines(raw: rawLive, shown: liveText),
                                    namespace: TimelineScope.namespace(scope, "live"),
                                    expandedRowIDs: expandedRowIDs, width: width)
        }
        // This turn's tool calls under the reply, all of them folded into one run
        // row with the turn's reasoning (see `liveToolRows`).
        // `runFoldedElsewhere`: the run and its reasoning ride the received
        // message's fold above (`liveRunMembers`), only the calls kept out of runs stay here.
        rows.append(contentsOf: liveToolRows(liveTools, width: width, scope: scope,
                                             expandedRowIDs: expandedRowIDs,
                                             liveThinking: thinkingRidesRun ? liveThinking : "",
                                             includeRun: !runFoldedElsewhere))
        // The shimmer is the FALLBACK pulse and never a second copy of a row above
        // it. Two ways it used to duplicate one:
        //  - a RUNNING tool chip names the call and breathes, and `activity` is
        //    that very pair folded into "name · detail" — one call printed twice,
        //    once as a row that opens and once as a status line that does not;
        //  - a label-less shimmer renders "Thinking…", which is exactly what the
        //    live Thinking capsule beside it already says (the 2026-09-12 gate's
        //    "two Thinkings at once").
        // A status only this surface has ("Starting session…") is duplicated by
        // nothing, so it still gets the line.
        let running = liveTools.contains { !$0.finished }
        if !running && !(activity == nil && !thinkingRows.isEmpty) {
            rows.append(TimelineRow(
                id: TimelineScope.namespace(scope, "live-activity"),
                revision: (activity ?? "").hashValue,
                content: .activity(activity),
                height: TimelineMetrics.activityHeight
            ))
        }
        return (rows, headCache)
    }

    // MARK: - Chips / tool / notification

    /// Generic one-line capsule. Kept as the constructor for `.chip`, the
    /// plain non-expandable capsule; reasoning rows have their own builder
    /// below because they carry a second, pre-measured height.
    private func chipRow(id: String, icon: String, text: String, width: CGFloat) -> TimelineRow {
        TimelineRow(
            id: id, revision: 0, content: .chip(icon: icon, text: text),
            height: Self.capsuleRowHeight(badged: false)
        )
    }

    /// Height of a one-line capsule row (a thinking chip, a tool chip's own
    /// capsule). `badged` covers the subagent badge, which is a SECOND capsule
    /// nested inside this one and therefore the tallest thing on the line — the
    /// formula omitted it entirely, so every delegated tool row was 4pt short of
    /// what SwiftUI laid out.
    /// `stacked` adds the detail's own line under the first one (see
    /// `TimelineChipLayout`): one TIGHT caption line plus the stack's spacing, because
    /// the cushion in `hostedLineHeight` belongs to a row whose whole height is one
    /// line, not to each term of a sum.
    private static func capsuleRowHeight(badged: Bool, stacked: Bool = false) -> CGFloat {
        let line = TimelineMetrics.hostedLineHeight(TimelineTextStyler.captionFont)
        let badge = TimelineMetrics.hostedLineHeight(TimelineTextStyler.caption2Font)
            + TimelineMetrics.badgeVPad * 2
        let second = stacked
            ? TimelineMetrics.hostedTightLine(TimelineTextStyler.captionFont)
                + TimelineMetrics.chipStackSpacing
            : 0
        return max(line, badged ? badge : 0) + second
            + TimelineMetrics.chipVPad * 2 + TimelineMetrics.chipRowVMargin * 2
    }

    /// Height of a step row (`TimelineChipRow`): one caption line (or the subagent
    /// badge, when taller), the second line when `stacked`, the step padding. No row
    /// margin: two steps sit `stepRowGap` apart in the layout.
    static func stepRowHeight(badged: Bool = false, stacked: Bool = false) -> CGFloat {
        let line = TimelineMetrics.hostedLineHeight(TimelineTextStyler.captionFont)
        let badge = TimelineMetrics.hostedLineHeight(TimelineTextStyler.caption2Font)
            + TimelineMetrics.badgeVPad * 2
        let second = stacked
            ? TimelineMetrics.hostedTightLine(TimelineTextStyler.captionFont)
                + TimelineMetrics.chipStackSpacing
            : 0
        return max(line, badged ? badge : 0) + second + TimelineMetrics.stepVPad * 2
    }

    /// The icon column's width at the adopted text size, as the cell's
    /// `@ScaledMetric(relativeTo: .caption2)` resolves it.
    static var stepIconColumn: CGFloat {
        ceil(TimelineTextStyler.scaled(TimelineMetrics.stepIconBox, relativeTo: .caption2))
            + TimelineMetrics.stepIconSpacing
    }

    /// Badge + withdraw row under a banked bubble.
    ///
    /// DERIVED FROM THE FONTS, not a constant, for the reason `capsuleRowHeight` is:
    /// the row is a `.caption2` capsule beside a `.caption` button, and both move
    /// with Dynamic Type while a constant does not. Measured on the pinned simulator,
    /// the shipped constant (30pt) was right at the default size and short by ~26pt
    /// at accessibility-XXXL, where the badge and the withdraw control both clip —
    /// and a hosted row that needs more height than the row it was given does not
    /// truncate, it draws over its neighbour.
    ///
    /// `max` of the two while they sit side by side, their SUM once the row stacks
    /// (see the `stacked` comment at the call site). A delivering row has no button
    /// at all, so it is the capsule either way.
    ///
    /// Which line constant applies follows the rule the two above state: the row
    /// that IS one line takes `hostedLineHeight`'s cushion, and a line that is one
    /// term of a SUM takes the tight line, or the cushion is counted twice and the
    /// row reserves a band of nothing (measured on the pinned simulator: 113.05
    /// reserved against 108.33 laid out at accessibility-XXXL, which is outside the
    /// parity gate's upper bound).
    ///
    /// Both terms are ONE line by construction: the cell caps the badge and the
    /// button at `lineLimit(1)`, which is what makes this arithmetic exact instead of
    /// a guess about where SwiftUI would break a word.
    static func queuedNoticeHeight(delivering: Bool, stacked: Bool) -> CGFloat {
        guard !delivering else {
            return TimelineMetrics.hostedLineHeight(TimelineTextStyler.caption2Font)
                + TimelineMetrics.chipVPad * 2
        }
        guard stacked else {
            let capsule = TimelineMetrics.hostedLineHeight(TimelineTextStyler.caption2Font)
                + TimelineMetrics.chipVPad * 2
            // The button is padded like the capsule, so it is the taller of the two.
            let button = TimelineMetrics.hostedLineHeight(TimelineTextStyler.captionFont)
                + TimelineMetrics.chipVPad * 2
            return max(capsule, button)
        }
        return TimelineMetrics.hostedTightLine(TimelineTextStyler.caption2Font)
            + TimelineMetrics.chipVPad * 2
            + TimelineMetrics.chipStackSpacing
            + TimelineMetrics.hostedTightLine(TimelineTextStyler.captionFont)
            + TimelineMetrics.chipVPad * 2
    }

    /// History thinking row: ONE capsule reading the fixed word "Thinking", with
    /// the whole reasoning behind a tap.
    ///
    /// The row has exactly one height, and no expansion state, so nothing about
    /// it can disagree with the cell — which is the point. The two things it
    /// replaces both truncated: the capsule printed the server's collapsed ≤160
    /// line (so the row's own text was already a fragment), and expanding grew an
    /// inline card capped at 48 wrapped lines with no way to reach the tail.
    ///
    /// `fullText` prefers the server's fuller `thinkingText` excerpt and falls
    /// back to `text` — an older server sends no excerpt, and on that server the
    /// collapsed line IS everything there is, so the drawer still has content and
    /// the tap is still honest.
    private func thinkingRow(_ message: ChatMessage, namespace: String,
                             width: CGFloat) -> TimelineRow {
        let excerpt = message.thinkingText?.trimmingCharacters(in: .whitespacesAndNewlines)
        let full = (excerpt?.isEmpty == false ? excerpt! : message.text)
        // `message.text` IS the server's collapsed one-line reasoning
        // (`thinkingLine`, whitespace-folded and clipped) — the row's content next
        // to the fixed word, exactly as `detail` sits next to a tool's name. It was
        // dropped for one round and a column of reasoning rows became five
        // identical `Thinking ›` capsules.
        let line = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        // Same rule as a tool chip's detail: at accessibility sizes the line gets its
        // own row inside the capsule. Single-line, this chip degraded to "Thinking A
        // s…" at XXXL while tool chips beside it stayed readable (2026-09-12 gate).
        let stacked = Self.stacksDetail(line.isEmpty ? nil : line)
        return TimelineRow(
            id: "\(namespace)#0", revision: 0,
            content: .thinking(line: line.isEmpty ? nil : line, preview: nil,
                               fullText: full, maxLines: 0,
                               detailRef: message.activityDetailRef, stacked: stacked),
            height: Self.stepRowHeight(stacked: stacked)
        )
    }

    /// The reasoning row on its own (0 or 1 rows). Reachable from outside
    /// `liveRows` because it OUTLIVES `streaming`: a turn that has just ended
    /// keeps its reasoning until the canonical `kind:"thinking"` rows land, which
    /// is what stops the row from blinking out for the length of the refetch —
    /// and from staying blank if that refetch fails.
    func liveThinkingRows(liveThinking: String, width: CGFloat,
                          scope: String = TimelineScope.unscoped) -> [TimelineRow] {
        liveThinkingRow(liveThinking,
                        id: TimelineScope.namespace(scope, "live-thinking"),
                        width: width).map { [$0] } ?? []
    }

    /// The live reasoning drawn ON ITS OWN (no run carries it): the thought's fold
    /// line (`thoughtFoldRows`), breathing while the turn streams.
    func loneLiveThinkingRows(liveThinking: String, width: CGFloat,
                              scope: String = TimelineScope.unscoped,
                              expandedRowIDs: Set<String>, running: Bool) -> [TimelineRow] {
        let id = TimelineScope.namespace(scope, Self.liveThoughtFoldID)
        return thoughtFoldRows(liveThinkingRows(liveThinking: liveThinking, width: width, scope: scope),
                               id: id, expanded: expandedRowIDs.contains(id), running: running, width: width)
    }

    /// Message id of the live turn's lone thought line (scoped by the caller).
    static let liveThoughtFoldID = "live-thinking-fold"

    /// The fold line's id for a saved thought drawn on its own.
    static func thoughtFoldID(scope: String, messageID: String) -> String {
        "\(TimelineScope.namespace(scope, messageID))#thought"
    }

    /// A thought drawn on its own, outside an opened fold or run, is the line every
    /// fold is: the chevron, then "Thinking", no icon and no first line. Its thinking
    /// row (the icon, the line, the tap that opens the whole thought) is inside, laid
    /// out under the line once it is opened (the web's `SessionThinking` outside a step
    /// list), so a lone thought folds the same way as everything else.
    /// A thought inside an opened fold or run is
    /// its thinking row, as before, and never goes through here.
    func thoughtFoldRows(_ thought: [TimelineRow], id: String, expanded: Bool,
                         running: Bool = false, width: CGFloat = 0) -> [TimelineRow] {
        guard !thought.isEmpty else { return [] }
        let line = foldRow(id: id, phrase: Self.thoughtPhrase, failures: .none,
                           expanded: expanded, running: running, width: width)
        return expanded ? [line] + thought : [line]
    }

    /// The word a thought's own fold line reads.
    static let thoughtPhrase = "Thinking"

    /// The IN-FLIGHT turn's reasoning: the same collapsed "Thinking" capsule a
    /// history row shows, and nothing under it. It used to preview the newest
    /// wrapped lines in a card below the capsule, which kept the reasoning open on
    /// screen for the whole turn; the reader wants it closed by default
    /// (2026-10-04), and the tap still opens all of it.
    ///
    /// The row carries the FULL accumulation as `fullText`: the tap has to answer
    /// "show me all of it".
    private func liveThinkingRow(_ text: String, id: String, width: CGFloat) -> TimelineRow? {
        let full = TimelineLiveThinkingWindow.normalized(text)
        guard !full.isEmpty else { return nil }
        return TimelineRow(
            // ONE id across the whole turn (reloaded, not re-created, per tick). The
            // revision follows the text's length, which grows with every delta and
            // costs nothing to read: hashing the accumulation per tick would not.
            id: id, revision: full.utf8.count,
            // No `line` and no `detailRef`: a live turn's reasoning is not in any
            // transcript the server can be asked for yet, so `fullText` IS
            // everything there is.
            content: .thinking(line: nil, preview: nil, fullText: full, maxLines: 0,
                               detailRef: nil, stacked: false),
            height: Self.stepRowHeight()
        )
    }

    /// Tool row: ONE capsule, one height, tap opens the drawer with the full
    /// Input and Result.
    ///
    /// Nothing here measures an expanded state any more. The inline card it
    /// replaces had to model its own SwiftUI subtree as arithmetic (a second
    /// description of the same layout, pinned by a parity test) and still capped
    /// both sections — so "what did it run?" was answered with a clipped window.
    private func toolChipRow(_ message: ChatMessage, namespace: String) -> TimelineRow {
        let stacked = Self.stacksDetail(message.detail)
        return TimelineRow(
            id: "\(namespace)#0", revision: 0,
            // `.transcript` unconditionally: a history row is a call that ALREADY
            // RETURNED, and one with no `resultPreview` there produced no output.
            // Only the live region knows a call still in flight, or one whose
            // output has not been relayed yet.
            content: .toolChip(name: TimelineTurnFold.sendLabel(message) ?? TimelineTurnFold.toolLabel(message.text),
                               detail: message.detail,
                               inputPreview: message.inputPreview,
                               resultPreview: message.resultPreview,
                               agent: message.agent,
                               phase: TimelineFoldFailures.isFailedCall(message) ? .failed : .transcript,
                               detailRef: message.activityDetailRef, stacked: stacked,
                               sentTo: TimelineTurnFold.isOutbound(message) ? (message.sentTo ?? []) : []),
            height: Self.stepRowHeight(badged: message.agent?.isEmpty == false, stacked: stacked)
        )
    }

    /// The folded run's own row (see `TimelineToolRunFold`): the same line as a turn
    /// fold's, chevron first, so one timeline never shows two styles (the web's run
    /// line, 2026-11-11).
    ///
    /// Its height is one step row while the phrase fits one line, in both states:
    /// opening a run does not grow THIS row, it makes the actor lay the member rows
    /// out after it. The revision is content-derived because the id is stable while
    /// the run grows (a live turn folds each finished call into the same first-member
    /// id). `width` 0 (a caller that has none) is one line.
    func toolRunRow(id: String, members: [TimelineToolRunPhrase.Member], failures: TimelineFoldFailures,
                    running: Bool, expanded: Bool, width: CGFloat = 0) -> TimelineRow {
        foldRow(id: id, phrase: TimelineToolRunPhrase.phrase(members), failures: failures,
                expanded: expanded, running: running, width: width)
    }

    /// A run or fold line's height: one step row, or every line the words wrap into
    /// (the row wraps rather than truncating, so a fold's line stays readable at
    /// accessibility sizes; it read "Show 2 hidden… ›"). The words are the line
    /// (`runLineText`: its lead, the steps, the failures inline after them), beside the
    /// icon column the chevron stands in.
    private func runRowHeight(line: String, failures: TimelineFoldFailures, width: CGFloat) -> CGFloat {
        let oneLine = Self.stepRowHeight()
        guard width > 0, !line.isEmpty else { return oneLine }
        let caption = TimelineTextStyler.captionFont
        let textWidth = width - TimelineMetrics.hMargin * 2 - TimelineMetrics.chipHPad * 2 - Self.stepIconColumn
        let lines = measurer.lineCount(Self.runLineText(line, failures: failures, pointSize: caption.pointSize),
                                       width: max(40, textWidth))
        guard lines > 1 else { return oneLine }
        // The one-line row's cushion (`hostedLineHeight` over a tight line) kept.
        let cushion = TimelineMetrics.hostedLineHeight(caption) - TimelineMetrics.hostedTextHeight(lines: 1, font: caption)
        return TimelineMetrics.hostedTextHeight(lines: lines, font: caption) + cushion + TimelineMetrics.stepVPad * 2
    }

    /// The words a run or fold line draws and is measured by: the line in the medium
    /// caption, then its red failures inline after a space, in the semibold caption
    /// (`TimelineToolRunView` concatenates the same two runs).
    static func runLineText(_ line: String, failures: TimelineFoldFailures, pointSize: CGFloat) -> NSAttributedString {
        let out = NSMutableAttributedString(string: TimelineFoldSteps.wrapping(line), attributes: [
            .font: UIFont.systemFont(ofSize: pointSize, weight: .medium),
        ])
        if !failures.isEmpty {
            out.append(NSAttributedString(string: " " + TimelineFoldSteps.wrapping(TimelineChipAccessibility.failedBadge(failures)),
                                          attributes: [.font: UIFont.systemFont(ofSize: pointSize, weight: .semibold)]))
        }
        return out
    }

    /// A fold's own row: a run's, a labelled fold's ("Walnut added", a loaded skill)
    /// or a turn fold's (`TimelineTurnFold`), all one line style, chevron first; a turn
    /// fold's `lead` says how long it worked, "Worked for 2m 16s · Ran 3 tools" (the
    /// web's `ProcessFoldRow`). Opening it lays the members out after it. `running`
    /// breathes the row while a live call inside it runs.
    func foldRow(id: String, phrase: String, failures: TimelineFoldFailures, expanded: Bool,
                 running: Bool = false, width: CGFloat = 0, lead: String? = nil) -> TimelineRow {
        var hasher = Hasher()
        hasher.combine(phrase)
        hasher.combine(failures)
        hasher.combine(expanded)
        hasher.combine(running)
        hasher.combine(lead)
        return TimelineRow(
            id: id, revision: hasher.finalize(),
            content: .toolRun(phrase: phrase, failures: failures, running: running, expanded: expanded, lead: lead),
            height: runRowHeight(line: TimelineFoldSteps.line(lead: lead, phrase: phrase), failures: failures, width: width)
        )
    }

    /// A call a permission rule refused, above its turn's fold (`TimelineTurnFold.Part.lifted`):
    /// one red line, the call and what it touched, and the first line of why under it,
    /// each one line (the web's `.step-lifted-why`, cut with an ellipsis), so the row is
    /// the stacked step row's height. A tap opens the step, the whole reason in it.
    func liftedStepRow(id: String, message: ChatMessage) -> TimelineRow {
        let name = TimelineTurnFold.toolLabel(message.text)
        let target = (message.detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let label = target.isEmpty ? name : "\(name) \(target)"
        let why = (message.resultPreview ?? "").split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty }
        let step = TimelineActivityDetail.tool(
            id: id, name: name, detail: message.detail,
            input: message.inputPreview?.isEmpty == false ? message.inputPreview : nil,
            result: message.resultPreview?.isEmpty == false ? message.resultPreview : nil,
            agent: message.agent, phase: .failed, detailRef: message.activityDetailRef)
        return TimelineRow(
            id: id, revision: 0, content: .liftedStep(label: label, why: why, step: step),
            height: Self.stepRowHeight(stacked: why != nil)
        )
    }

    /// What Walnut added to a person's message, shown (`TimelineTurnFold.Part.added`):
    /// a fold row reading "Walnut added: Rich output · Context", and,
    /// open, one text row per item under it with the item's label and its whole
    /// text. The fold row is the turn fold's capsule (same look, same wrapping
    /// height); each item is a TextKit text row, measured by the measurer the text
    /// cell lays it out with, so neither can draw past the height reserved for it.
    func addedRows(id: String, items: [WalnutAddedItem], expanded: Bool, width: CGFloat) -> [TimelineRow] {
        labelledFoldRows(id: id, phrase: TimelineTurnFold.addedPhrase(items),
                         items: items.map { ($0.label, $0.text) }, expanded: expanded, width: width)
    }

    /// A line the CLI put into the conversation (`ChatMessage.Kind.injected`): the
    /// same closed row as "Walnut added", reading its label ("Loaded skill
    /// release-notes", "Added by the SessionStart hook"), which opens to the label
    /// and the line's whole text. Its open state is the row id's, in `expandedRowIDs`.
    private func injectedRows(_ message: ChatMessage, namespace: String,
                              expandedRowIDs: Set<String>, width: CGFloat) -> [TimelineRow] {
        let id = "\(namespace)#0"
        let label = Self.injectedLabel(message)
        return labelledFoldRows(id: id, phrase: label, items: [(label, message.text)],
                                expanded: expandedRowIDs.contains(id), width: width)
    }

    /// The phrase of the row that holds what Walnut hid from a reply (the web's HiddenLinesFold).
    static let hiddenLinesPhrase = "Hidden by Walnut"

    /// The lines Walnut hid from a reply (`ChatMessage.hidden`: its status lines, and the
    /// turn-end marker this view strips), as the turn fold's closed capsule; open, one row of
    /// the lines as written. None when nothing was hidden.
    private func hiddenLinesRows(_ text: String, namespace: String,
                                 expandedRowIDs: Set<String>, width: CGFloat) -> [TimelineRow] {
        guard !text.isEmpty else { return [] }
        let id = "\(namespace)#hidden"
        var rows = [foldRow(id: id, phrase: Self.hiddenLinesPhrase, failures: .none,
                            expanded: expandedRowIDs.contains(id), width: width)]
        guard expandedRowIDs.contains(id) else { return rows }
        let attributed = NSAttributedString(string: text, attributes: [
            .font: TimelineTextStyler.footnoteFont,
            .foregroundColor: UIColor.secondaryLabel,
        ])
        var hasher = Hasher()
        hasher.combine(text)
        rows.append(textRow(id: "\(id)#0", revision: hasher.finalize(), attributed: attributed, width: width))
        return rows
    }

    /// Every line Walnut hid from a reply: the server's (`hidden`), then every line this view
    /// takes out of the text as it shows it (`TimelineTurnMarker.strip`: a status report a parse
    /// that keeps no `hidden` left in, an Org chat's tasks line, the turn-end marker), as the web's
    /// fold reads them (`hiddenLinesOf`, ported in HiddenLines).
    static func hiddenLines(of message: ChatMessage, listHidden: Bool) -> String {
        hiddenLines(server: message.hidden, raw: message.text, shown: TimelineTurnMarker.strip(message.text, listHidden: listHidden))
    }

    static func hiddenLines(server: String?, raw: String, shown: String) -> String {
        [server?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "", HiddenLines.of(raw: raw, shown: shown)]
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
    }

    /// What an injected row reads; the server always names it, its own "Injected context" if not.
    static func injectedLabel(_ message: ChatMessage) -> String {
        let label = (message.detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return label.isEmpty ? "Injected context" : label
    }

    /// The turn fold's capsule reading `phrase` (same look, same wrapping height,
    /// read by VoiceOver as the phrase and its open state, opened by a tap), and,
    /// open, one text row per item under it with the item's label and its whole
    /// text, measured by the measurer the text cell lays it out with.
    private func labelledFoldRows(id: String, phrase: String, items: [(label: String, text: String)],
                                  expanded: Bool, width: CGFloat) -> [TimelineRow] {
        var rows = [foldRow(id: id, phrase: phrase, failures: .none, expanded: expanded, width: width)]
        guard expanded else { return rows }
        for (n, item) in items.enumerated() {
            let text = Self.addedItemText(label: item.label, text: item.text)
            var hasher = Hasher()
            hasher.combine(text.string)
            rows.append(textRow(id: "\(id)#\(n)", revision: hasher.finalize(), attributed: text, width: width))
        }
        return rows
    }

    /// One added item as the opened row draws it: its label on a line of its own,
    /// then its words, in the footnote styles the rest of the row uses.
    static func addedItemText(_ item: WalnutAddedItem) -> NSAttributedString {
        addedItemText(label: item.label, text: item.text)
    }

    static func addedItemText(label: String, text: String) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.paragraphSpacing = 2
        let out = NSMutableAttributedString(string: label, attributes: [
            .font: UIFont.systemFont(ofSize: TimelineTextStyler.footnoteFont.pointSize, weight: .semibold),
            .foregroundColor: UIColor.label,
            .paragraphStyle: paragraph,
        ])
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty {
            out.append(NSAttributedString(string: "\n" + words, attributes: [
                .font: TimelineTextStyler.footnoteFont,
                .foregroundColor: UIColor.label,
            ]))
        }
        return out
    }

    /// Where a turn inside an opened fold ended with the acknowledgement line alone.
    func ackRow(id: String) -> TimelineRow {
        chipRow(id: id, icon: "checkmark", text: Self.acknowledgedCaption, width: 0)
    }

    static let acknowledgedCaption = "Acknowledged"

    /// Does this chip's detail need its own line? The rule lives in
    /// `TimelineChipLayout`; the CATEGORY comes from the styler the actor has already
    /// adopted for this build, so the height computed here and the shape the cell
    /// draws are answers to the same question.
    static func stacksDetail(_ detail: String?) -> Bool {
        guard let detail, !detail.trimmingCharacters(in: .whitespaces).isEmpty else {
            return false
        }
        return TimelineChipLayout.stacksDetail(TimelineTextStyler.adoptedCategory)
    }

    /// The tool running RIGHT NOW, as a real tool row.
    ///
    /// WHY THIS EXISTS: the live stream's `tool` event carries only `{name,
    /// detail}`, and that pair used to reach the timeline folded into ONE string
    /// on the shimmering `.activity` row. So a `Bash` mid-turn rendered as a
    /// status line with no input, no result and no tap — a different shape from
    /// the `.toolChip` the very same call becomes once the transcript lands, and
    /// on the Personal AI chat (whose history carried no tool rows at all) it was
    /// the ONLY form the tool ever took, which is why it vanished at turn end.
    ///
    /// The rows are deliberately built from the same case the transcript uses, so
    /// a poorer payload shows up as an empty Result rather than as a
    /// different-looking row.
    ///
    /// The wire now carries the SAME two previews the transcript rows do
    /// (`tool { inputPreview }`, `tool-result { resultPreview }`), so a live row
    /// answers "what did it run?" with the command and "what came back?" with the
    /// output. On a server that sends neither, `detail` is still all the input
    /// there is, and the missing result is reported as pending rather than as "No
    /// output" (that pair is exactly the 2026-09-16 report: a finished Bash row
    /// whose drawer showed its DESCRIPTION as the input and claimed no output).
    ///
    /// EVERY call the turn made gets a row, finished ones included. A finished call
    /// used to be dropped by its own `tool-result`, so the chip appeared and then
    /// vanished mid-turn, reappearing only when the whole turn ended and the
    /// transcript landed (sampled once a second by the 2026-09-12 gate). A call is
    /// on screen continuously from `tool` to history; the result frame changes the
    /// chip's STATE, not whether it exists.
    ///
    /// Row ids are ordinal, not id-derived: `toolUseId` is absent on older servers,
    /// and a stable position is what keeps a chip's cell from being re-created on
    /// every tick. Since the list only ever grows within a turn (and its head is
    /// dropped only past `maxLiveTools`), position is stable in practice.
    ///
    /// FOLDED like the transcript (`TimelineToolRunFold`): EVERY call collapses into
    /// one "Ran 3 commands ›" run row the moment it starts, the one in flight
    /// included, and the row breathes while any call is running. A call used to
    /// stay a chip of its own until its result landed, so each new command showed
    /// up opened under the run and folded away a few seconds later; the reader
    /// asked for the run to stay closed whatever arrives (2026-10-04). The turn's
    /// reasoning rides the same run (`liveThinking`, its first member when open).
    /// The calls the web never folds (`TimelineToolRunFold.staysOutOfRuns`) stay
    /// rows of their own. The run keeps ONE id for the whole turn, so a reader who
    /// opened it keeps it open as calls join.
    ///
    /// The live run never reports failures: the `tool-result` frame carries no
    /// error flag, and a wrong zero is better than a guessed count. The transcript
    /// row that replaces it at turn end has `isError` and counts them.
    func liveToolRows(_ tools: [LiveToolCall], width: CGFloat,
                      scope: String = TimelineScope.unscoped,
                      expandedRowIDs: Set<String> = [],
                      liveThinking: String = "", includeRun: Bool = true) -> [TimelineRow] {
        let chips: [(call: LiveToolCall, row: TimelineRow)] = tools.enumerated().compactMap { index, call in
            guard !call.name.isEmpty else { return nil }
            return (call, liveToolChip(call, index: index, scope: scope))
        }
        let folded = chips.filter { Self.liveCallFolds($0.call) }
        var rows: [TimelineRow] = []
        if includeRun, !folded.isEmpty {
            let runID = TimelineScope.namespace(scope, Self.liveRunID)
            let expanded = expandedRowIDs.contains(runID)
            rows.append(toolRunRow(
                id: runID,
                members: folded.map { TimelineToolRunPhrase.Member(name: $0.call.name,
                                                                   detail: $0.call.detail) },
                failures: .none, running: folded.contains { !$0.call.finished }, expanded: expanded,
                width: width
            ))
            if expanded {
                rows.append(contentsOf: liveThinkingRows(liveThinking: liveThinking,
                                                         width: width, scope: scope))
                rows.append(contentsOf: folded.map(\.row))
            }
        }
        rows.append(contentsOf: chips.filter { !Self.liveCallFolds($0.call) }.map(\.row))
        return rows
    }

    /// What the live run holds when it rides a received message's fold: the
    /// turn's reasoning, then every call that folds, as the run would open to.
    /// `skipping`: indexes of calls already drawn from history rows (a mid-turn
    /// refetch); the others keep their ordinal ids.
    func liveRunMembers(_ tools: [LiveToolCall], liveThinking: String, width: CGFloat,
                        scope: String, skipping: Set<Int> = []) -> [TimelineRow] {
        liveThinkingRows(liveThinking: liveThinking, width: width, scope: scope)
            + tools.enumerated().compactMap { index, call in
                Self.liveCallFolds(call) && !skipping.contains(index)
                    ? liveToolChip(call, index: index, scope: scope) : nil
            }
    }

    /// Does this live call ride the turn's run? Every named call does, running or
    /// not, except the ones the web keeps out of runs.
    static func liveCallFolds(_ call: LiveToolCall) -> Bool {
        !call.name.isEmpty && !TimelineToolRunFold.staysOutOfRuns(
            name: call.name, detail: call.detail, inputPreview: call.inputPreview)
    }

    /// Message id of the live turn's folded run (scoped by the caller).
    static let liveRunID = "live-run"

    /// The live run is ONE id per conversation, reused by every turn. Once the
    /// turn's calls are gone (it ended, or the next one has called nothing yet)
    /// the reader's "open" is forgotten, or every later turn's run would arrive
    /// already open. The lone thought's line is one id per conversation too, and
    /// is forgotten once the turn's reasoning is gone (`liveThinking` empty).
    static func forgettingEndedLiveRun(_ expanded: Set<String>, liveTools: [LiveToolCall],
                                       liveThinking: String = "", scope: String) -> Set<String> {
        var kept = expanded
        if liveTools.isEmpty { kept.remove(TimelineScope.namespace(scope, liveRunID)) }
        if liveThinking.isEmpty { kept.remove(TimelineScope.namespace(scope, liveThoughtFoldID)) }
        return kept
    }

    private func liveToolChip(_ call: LiveToolCall, index: Int, scope: String) -> TimelineRow {
        let stacked = Self.stacksDetail(call.detail)
        // The relayed input if there is one, `detail` otherwise: on an older
        // server the one-line detail is the only input that exists, and an
        // empty Input section would be worse than a description.
        let input = call.inputPreview ?? call.detail
        // Content-derived, over EVERY field that can move under this stable id:
        // the call finishing, its output landing, its input being re-relayed.
        // The row id is ordinal, so a revision that missed the result meant the
        // drawer kept serving the payload from before it arrived.
        var hasher = Hasher()
        hasher.combine(call.detail)
        hasher.combine(input)
        hasher.combine(call.resultPreview)
        hasher.combine(call.finished)
        return TimelineRow(
            id: TimelineScope.namespace(scope, "live-tool-\(index)"),
            revision: hasher.finalize(),
            content: .toolChip(name: TimelineTurnFold.toolLabel(call.name), detail: call.detail,
                               inputPreview: input,
                               resultPreview: call.resultPreview,
                               agent: nil,
                               phase: call.finished ? .liveFinished : .running,
                               detailRef: nil, stacked: stacked),
            height: Self.stepRowHeight(stacked: stacked)
        )
    }

    /// How many lines SwiftUI will wrap `text` into at `width` — a TextKit line
    /// COUNT, deliberately not a TextKit height.
    ///
    /// The distinction is the whole point: SwiftUI's line box is TALLER than
    /// `UIFont.lineHeight` (see `TimelineMetrics.hostedLineHeight`), so handing a
    /// TextKit height straight to a hosted row leaves it a few points short per
    /// line — and the cell clips, so those points are shaved INK. Counting lines
    /// and then paying SwiftUI's line height per line rounds the right way.
    /// Not private: the live-reasoning tests assert against the count the row was
    /// built from, and a second implementation in the test would be free to agree
    /// with the assertion while disagreeing with the row.
    func wrappedLineCount(_ text: String, font: UIFont, width: CGFloat) -> Int {
        guard !text.isEmpty else { return 0 }
        // Counted, never divided out of a height: TextKit stacks its line
        // fragments at `lineHeight + leading` (16.0 for the default caption,
        // whose lineHeight is 14.32), so `height / lineHeight` reads 5 lines as 6
        // and 8 as 9 — and every extra line is a line of reserved emptiness under
        // the card. No lineSpacing in the attributes either: the count has to be
        // the one SwiftUI will wrap this text into, and a styled paragraph's
        // extra leading is not part of that question.
        let attributed = NSAttributedString(string: text, attributes: [.font: font])
        return wrappedLineCount(attributed, width: width)
    }
    /// The same of words in several fonts.
    func wrappedLineCount(_ text: NSAttributedString, width: CGFloat) -> Int { max(1, measurer.lineCount(text, width: max(40, width))) }

    private func notificationRow(_ message: ChatMessage, namespace: String, width: CGFloat,
                                 expandedRowIDs: Set<String>) -> TimelineRow {
        let id = "\(namespace)#0"
        let styled = NotificationStyling(message: message)
        let collapsible = styled.isCollapsible
        let expanded = !collapsible || expandedRowIDs.contains(id)
        let bodyWidth = width - TimelineMetrics.hMargin * 2
            - TimelineMetrics.notificationPadding * 2 - 3 - 10 // accent bar + gap
        // The header is one caption2 line (glyphs inside its Text) and one term of
        // a sum: the tight line, not the capsule's cushion (3pt of blank per card).
        let headerHeight = TimelineMetrics.hostedTightLine(TimelineTextStyler.caption2Font) + 6
        let body = TimelineTextStyler.inlineText(styled.displayText,
                                                 font: TimelineTextStyler.subheadlineFont,
                                                 color: styled.tone == .warning ? ReadableText.secondaryUIColor : .label)
        let bodyHeight: CGFloat
        if expanded {
            // The card renders the body as a SwiftUI `Text`, which ignores the
            // paragraph style's 3pt line spacing that a TextKit height pays on every
            // line: a 2,300-character card came out ~185pt taller than its text.
            // So count the lines TextKit wraps it into (fonts kept, spacing dropped)
            // and pay SwiftUI's line height per line, as hosted text does elsewhere.
            let unspaced = NSMutableAttributedString(attributedString: body)
            unspaced.removeAttribute(.paragraphStyle, range: NSRange(location: 0, length: unspaced.length))
            let lines = measurer.lineCount(unspaced, width: max(40, bodyWidth))
            // A blank line between paragraphs lays out a little taller in SwiftUI
            // than TextKit counts it: ten of them clipped 3.8pt off a long card at
            // AX-XXXL once the header no longer carried a cushion.
            let breaks = styled.displayText.components(separatedBy: "\n\n").count - 1
            bodyHeight = TimelineMetrics.hostedTextHeight(lines: max(1, lines),
                                                          font: TimelineTextStyler.subheadlineFont)
                + CGFloat(breaks) * TimelineTextStyler.scaled(0.25, relativeTo: .subheadline)
        } else {
            // The folded line at the lines it wraps into, never a reserved second
            // line: a one-line heading over a two-line slot left an empty band under
            // every folded card. Counted as the expanded body is (fonts
            // kept, spacing dropped, SwiftUI's line height per line).
            let folded = NSMutableAttributedString(attributedString: TimelineTextStyler.inlineText(
                styled.collapsedLine, font: TimelineTextStyler.subheadlineFont))
            folded.removeAttribute(.paragraphStyle, range: NSRange(location: 0, length: folded.length))
            var lines = max(1, measurer.lineCount(folded, width: max(40, bodyWidth)))
            if let limit = styled.collapsedLimit { lines = min(lines, limit) }
            bodyHeight = TimelineMetrics.hostedTextHeight(lines: lines,
                                                          font: TimelineTextStyler.subheadlineFont)
        }
        return TimelineRow(
            id: id, revision: expanded ? 1 : 0,
            content: .notification(
                badge: styled.badgeLabel, icon: styled.iconName, tone: styled.tone,
                body: body, collapsedLine: styled.collapsedLine,
                collapsedLimit: styled.collapsedLimit,
                collapsible: collapsible, expanded: expanded
            ),
            height: headerHeight + bodyHeight + TimelineMetrics.notificationPadding * 2
                + TimelineMetrics.notificationVMargin * 2
        )
    }

    // MARK: - Table

    private func tableRow(id: String, revision: Int, header: [AttributedString],
                          rows: [[AttributedString]], width: CGFloat) -> TimelineRow {
        let table = TimelineTable.layout(header: header, rows: rows, width: width) { text, w in
            measurer.lineCount(text, width: w)
        }
        return TimelineRow(
            id: id, revision: revision, content: .table(table),
            height: table.gridHeight + TimelineMetrics.tablePadding * 2 + TimelineMetrics.codeVMargin * 2
        )
    }

    /// Utility row (load-earlier button).
    func loadEarlierRow(scope: String = TimelineScope.unscoped,
                        state: TimelineLoadEarlierState = .ready) -> TimelineRow {
        TimelineRow(id: TimelineScope.namespace(scope, "load-earlier"), revision: state.hashValue,
                    content: .loadEarlier(state), height: TimelineMetrics.loadEarlierHeight)
    }
}

/// Notification badge/icon/text derivation — mirror of NotificationCard's
/// private helpers (kept as data-only logic so the actor can pre-compute).
struct NotificationStyling {
    let message: ChatMessage
    private static let collapseThreshold = 280

    var isCollapsible: Bool { message.text.count > Self.collapseThreshold }

    var isError: Bool {
        message.source == "session-error" || message.source == "agent-error"
            || message.isCliError
            || message.text.contains("**Session Error**")
            || message.text.contains("**Subagent Error**")
    }

    /// Claude Code's own error reply is an error (it ends the turn unanswered) drawn in the
    /// web console's quiet tone: amber "!", grey words. Every other error is red.
    var tone: TimelineNoticeTone {
        if message.isCliError { return .warning }
        return isError ? .error : .info
    }

    var iconName: String {
        switch message.source {
        case ChatMessage.cliErrorSource: return "exclamationmark.circle"
        case "session-error", "agent-error": return "exclamationmark.triangle.fill"
        case "cron": return "clock.badge.checkmark"
        case "compaction": return "arrow.down.right.and.arrow.up.left"
        case "session": return "checkmark.seal"
        case "interrupt": return "stop.circle"
        default: return isError ? "exclamationmark.triangle.fill" : "bell"
        }
    }

    var badgeLabel: String {
        switch message.source {
        case "session-error": return "Session error"
        case "agent-error": return "Agent error"
        case "cron": return "Scheduled"
        case "compaction": return "Compacted"
        case "session": return "Session result"
        case "subagent": return "Subagent"
        case "interrupt": return "Interrupted"
        case ChatMessage.cliErrorSource: return "Error"
        default: return "Notification"
        }
    }

    /// Strip the "**Session Error** (…):" boilerplate — same logic as
    /// NotificationCard.displayText. Claude Code's error reply keeps its words whole
    /// ("Claude Code: Prompt is too long"), the line the web console draws.
    var displayText: String {
        var text = message.text
        for prefix in ["**Session Error**", "**Session Result**", "**Session Delivery Failed**",
                       "**Subagent Error**", "**Subagent Result**", "**Agent Error**", "**Cron**"] {
            if text.hasPrefix(prefix) {
                text = String(text.dropFirst(prefix.count))
                if let colon = text.firstIndex(of: ":"),
                   text.distance(from: text.startIndex, to: colon) < 120 {
                    let head = text[text.startIndex..<colon].trimmingCharacters(in: .whitespaces)
                    let rest = String(text[text.index(after: colon)...])
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    if head.isEmpty { return rest }
                    if head.hasPrefix("("), head.hasSuffix(")") {
                        let label = String(head.dropFirst().dropLast())
                        return rest.isEmpty ? label : "\(label): \(rest)"
                    }
                }
                return text.trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return text
    }

    var collapsedLine: String { NotificationCard.firstMeaningfulLine(displayText) }

    /// How many lines the folded line may wrap into: a notice keeps its two-line preview.
    var collapsedLimit: Int? { 2 }
}
