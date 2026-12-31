import SwiftUI
import UIKit

/// Which conversation a row belongs to, folded into every row id.
///
/// WHY THIS EXISTS: `/api/v1/conversations/:id/messages` numbers a
/// conversation's messages POSITIONALLY ("m0", "m1", …), so two different
/// conversations of the same length hand the builder byte-identical message
/// ids. With unscoped row ids ("<messageID>#<block>"), P's rows and Q's rows are
/// identical strings; the diff finds a full common prefix, reports no changes,
/// and the controller's `if diff.isEmpty { return }` fast path bails BEFORE
/// swapping its data source. The previous conversation then stays on screen
/// under the new one's title.
///
/// Scoping the id makes a conversation switch a full delete+insert, which is
/// what it always was semantically. It also un-collides three other things that
/// were keyed on the row id and shared one host across conversations: the
/// expanded-row set, the rich-document height cache's per-row fallback, and the
/// unpinned reader's viewport anchor.
enum TimelineScope {
    /// Scope/message-id separator. `sanitize` guarantees a scope never contains
    /// one, so the message id is always recoverable by cutting at the FIRST.
    static let separator: Character = "|"
    /// Stable token for "no conversation yet" (New chat / draft). A sentinel
    /// rather than "unscoped": a draft's own rows must still diff against
    /// themselves while the user types.
    static let draft = "draft"
    /// Direct builder use (unit tests, the DEBUG harness) — ids come out
    /// exactly as they did before scoping existed.
    static let unscoped = ""

    static func sanitize(_ raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return draft }
        guard raw.contains(separator) else { return raw }
        return raw.replacingOccurrences(of: String(separator), with: "_")
    }

    /// The id namespace one message's rows live in: "<scope>|<messageID>",
    /// or the bare message id when unscoped.
    static func namespace(_ scope: String, _ messageID: String) -> String {
        scope.isEmpty ? messageID : "\(scope)\(separator)\(messageID)"
    }

    /// Drop the leading scope from a row id (no-op on an unscoped id).
    static func stripScope(_ rowID: String) -> String {
        guard let cut = rowID.firstIndex(of: separator) else { return rowID }
        return String(rowID[rowID.index(after: cut)...])
    }
}

/// Immutable, pre-laid-out row of the chat timeline. Produced on the
/// background TimelineLayoutActor (parse + attribution + height measurement
/// all happen there); the main thread only ever ATTACHES these to cells —
/// O(1) per visible cell, by construction.
///
/// One ChatMessage maps to 1..n rows: an assistant markdown reply splits into
/// block groups (text run / code / image / table) so each heavy construct gets
/// a purpose-built cell and an exact height.
struct TimelineRow {
    /// Stable identity across rebuilds: "<scope>|<message stable id>#<block
    /// index>" (see `TimelineScope`; store ids are content-derived, so an
    /// unchanged message diffs to a no-op). Live rows use fixed message ids
    /// ("live-head", "live-tail", …) inside the same scope.
    let id: String
    /// Cheap content-change detector for same-id rows (live tail, expanded
    /// tool chips): differing revision ⇒ reload the cell.
    let revision: Int
    let content: TimelineRowContent
    /// Full cell height at the build width, including the row's own vertical
    /// padding. The layout NEVER self-sizes.
    let height: CGFloat
    /// Digest of what this row actually RENDERS, computed once at build time
    /// (never per diff tick) so the diff can catch a row whose id, revision and
    /// height all match but whose content is different text.
    ///
    /// Two situations produce exactly that: an id space shared by two
    /// conversations (see `TimelineScope`) and a server-side transcript re-cut,
    /// after which a positional id points at a different message. Height is a
    /// line-count product, so equal-length text gives an equal height and the
    /// row would never be handed to its cell.
    let contentKey: Int
    /// The thread card this row stands in ("On, as cards"); nil: none.
    let card: TimelineCardPlace?

    /// Same signature the memberwise init had — the key is derived, never
    /// passed, so no construction site can forget it or get it wrong.
    init(id: String, revision: Int, content: TimelineRowContent, height: CGFloat, card: TimelineCardPlace? = nil) {
        self.id = id
        self.revision = revision
        self.content = content
        self.height = height
        self.card = card
        guard let card else { self.contentKey = content.contentKey; return }
        var hasher = Hasher()
        hasher.combine(content.contentKey)
        hasher.combine(card)
        self.contentKey = hasher.finalize()
    }

    /// The same row, standing in a card.
    func inCard(_ card: TimelineCardPlace) -> TimelineRow {
        TimelineRow(id: id, revision: revision, content: content, height: height, card: card)
    }

    /// Row ids are "<scope>|<messageID>#<block>"; actions carry the MESSAGE id.
    /// Shared so every action site (bubble context menu, hosted failed-notice
    /// button) strips scope and suffix the same way — a raw row id would never
    /// match a store message and the retry would silently no-op.
    static func messageID(fromRowID id: String) -> String {
        let unscoped = TimelineScope.stripScope(id)
        return unscoped.range(of: "#", options: .backwards)
            .map { String(unscoped[..<$0.lowerBound]) } ?? unscoped
    }
}

/// Where a tool row's call is in its life. It is what the activity drawer needs
/// to be HONEST about an empty Result section, and it replaces a lone `running`
/// flag because that flag could only say two of the three things (2026-09-16
/// report: a finished live Bash row said "No output" while the tool had produced
/// plenty, because the output simply had not been relayed yet).
///
/// One enum rather than a `running` + `live` pair: of the pair's four
/// combinations one is nonsense (a transcript row is a call that ALREADY
/// RETURNED, so it can never be running), and the impossible state should not be
/// constructible.
enum TimelineToolPhase: Hashable, Sendable {
    /// A live call whose own `tool-result` has not landed. The chip breathes.
    case running
    /// A live call that returned. Its output is on the phone only if the server
    /// sent `resultPreview`, so an empty Result here means "not relayed yet".
    case liveFinished
    /// A transcript row: always returned, and an empty Result there really is no
    /// output, because the whole turn is on disk by then.
    case transcript
    /// A transcript row whose call returned an error: the chip says so itself, so
    /// an opened "1 failed" run shows WHICH call failed.
    case failed
}

/// A notification card's colour (its accent bar, header and glyph).
enum TimelineNoticeTone: Hashable, Sendable {
    /// Walnut's own notices: the app tint.
    case info
    /// A session or agent error: the danger red.
    case error
    /// Claude Code's own error reply ("Claude Code: Prompt is too long"): its "!" amber and its
    /// words grey, the web console's line for it.
    case warning
}

enum TimelineRowContent {
    /// Assistant / notification prose: pre-styled attributed text, rendered
    /// by a TextKit cell. `selectable` keeps UITextView selection on.
    case text(NSAttributedString)
    /// Right-aligned user bubble. `width` is the measured text width so the
    /// bubble hugs its content like the SwiftUI original.
    /// `added`: the long-press item that shows or hides what Walnut added to this
    /// message (`TimelineTurnFold`), nil when there is none to offer.
    /// `reactions`: the emoji hanging under it (`MessageReactionLook`), their room in the row's height.
    case userBubble(text: NSAttributedString, textSize: CGSize, failed: Bool, pending: Bool,
                    added: TimelineAddedMenu? = nil, reactions: [MessageReaction] = [])
    case peerMessage(PeerMessageDescription)
    /// Undelivered-send row under a failed bubble. `notice` non-nil = an
    /// automatic retry is still pending ("Waiting for Mac… retrying"); nil =
    /// the terminal "Not sent — tap to retry". Either way tapping retries now.
    case failedNotice(notice: String?)
    /// Banked-send row under a queued bubble: the `Queued` badge plus a way to
    /// take it back. Its own row rather than an adornment inside the bubble, for
    /// the reason `failedNotice` is one: the bubble cell is TextKit-measured from
    /// its text alone, and a control inside it would have no height of its own.
    ///
    /// `delivering` is a POST already out for this message. The badge changes and
    /// the Withdraw control is GONE — not disabled, gone — because there is nothing
    /// left that could take it back, and a control that silently does nothing is
    /// worse than no control.
    ///
    /// `waits`: "Waiting for <name>" while something keeps it, in place of `Queued`.
    case queuedNotice(delivering: Bool, stacked: Bool, delivered: Bool = false, waits: String? = nil)
    /// Code fence: header (language, Wrap, Copy), colored monospace text that
    /// scrolls sideways, or wraps when its Wrap is on (per block).
    case code(TimelineCodeBlock)
    /// Inline image (assistant output or historical user image send).
    /// Fixed-height slot; the cell aspect-fits the loaded image. `spoken`: what
    /// VoiceOver says for it, set for the user's own photo (nil: as before).
    /// `mine`: the user's own picture, drawn on their side like their bubble.
    case image(raw: String, alt: String, spoken: String? = nil, mine: Bool = false)
    /// Local (just-sent) user image thumbnails — JPEG datas from the picker.
    case localImages(datas: [Data], dimmed: Bool)
    /// A file the user attached (a video, a PDF): the sent message's own, or
    /// one still uploading (`TimelineFileChip`).
    case fileAttachment(TimelineFileChip)
    /// Markdown table — hosted grid (rare; bounded by maxRenderedTableRows), laid
    /// out for the page width: column widths and row heights (`TimelineTable`).
    case table(TimelineTable)
    /// Tool call chip. ONE line, always: tapping it opens the shared activity
    /// drawer (`TimelineActivityDetail`) with the full Input and Result, rather
    /// than growing the row in place.
    ///
    /// WHY A DRAWER AND NOT AN INLINE CARD (2026-09-11): an inline card can only
    /// show as much as fits a phone row, so its Input/Result sections were capped
    /// (320pt / 200pt) with a nested horizontal scroller inside the transcript's
    /// own scroller. The reader tapped to READ the output and got a clipped
    /// window — and the reasoning row next to it had a second, different
    /// expansion mechanism with a third truncation rule. One tap, one drawer, no
    /// cap: the row keeps exactly one pre-measured height, and the two surfaces
    /// cannot drift because they share this case.
    ///
    /// `running` is a LIVE-turn fact (this call's `tool-result` has not landed
    /// yet), never a history one: a transcript row is always finished, and a row
    /// with no `resultPreview` there produced no output rather than being in
    /// flight. The chip breathes while it is true, which is the only thing that
    /// tells a running call from a finished one in a column of chips.
    ///
    /// `stacked` puts the detail on its OWN LINE under the name. It rides in the row
    /// rather than being decided by the cell from the environment, because the row's
    /// HEIGHT is a formula computed here and the cell must render exactly the shape
    /// that formula reserved — a cell reading the environment could stack a row
    /// measured for one line during the frames after a text-size change.
    case toolChip(name: String, detail: String?, inputPreview: String?,
                  resultPreview: String?, agent: String?, phase: TimelineToolPhase,
                  detailRef: String?, stacked: Bool, sentTo: [SentTarget] = [])
    /// Thinking row: a grey capsule reading the fixed word "Thinking" FOLLOWED BY
    /// the server's collapsed reasoning line, with the FULL reasoning behind a tap
    /// (same drawer the tool row opens).
    ///
    /// The capsule WORD is fixed and lives in the cell, not in this payload, so
    /// live and history rows always use the same name for reasoning. A constant
    /// cannot drift.
    ///
    /// `line` is the row's CONTENT next to that constant, exactly the way a tool
    /// row prints its `detail` next to its name. Without it, stacked reasoning
    /// rows all read `Thinking ›`, and finding the right one means opening every
    /// drawer. One vocabulary and one legible line are not in tension.
    ///
    ///  - `preview == nil`: one line, tap for everything. History rows and the
    ///    live turn's reasoning both draw this way (the live row closed by
    ///    default since 2026-10-04, with no `line`).
    ///  - `preview != nil`: the newest `maxLines` wrapped lines under the capsule
    ///    (see `TimelineLiveThinkingWindow`). It is a PREVIEW, never the whole
    ///    text: `fullText` is the entire accumulation and the drawer shows that.
    ///    No builder emits it now; the cell still draws it.
    ///
    /// `maxLines` bounds the preview only (0 when there is none); the drawer has
    /// no cap because it scrolls.
    case thinking(line: String?, preview: String?, fullText: String,
                  maxLines: Int, detailRef: String?, stacked: Bool)
    /// The folded tool run: ONE muted line, "Ran 3 commands, read a file ›", standing
    /// for consecutive tool and thinking rows (see `TimelineToolRunFold`). Tapping
    /// it toggles `expanded`, and the actor then lays the member rows out under it
    /// (`toggleExpanded`, the notification card's mechanism); it never grows in
    /// place, so it keeps exactly one pre-measured height in both states.
    ///
    /// `failures` is the red badge ("2 failed · 3 errors", `TimelineFoldFailures`); `running` pulses the line while a
    /// member is still receiving tokens. The phrase is the web console's, word for
    /// word (`TimelineToolRunPhrase`), so a turn reads the same on both.
    /// Every such line reads the same way, chevron first (the web's run line and its
    /// `ProcessFoldRow`), the failures inline after the words; `lead` is a turn fold's
    /// "Worked for 2m 16s" / "Working" before the steps, nil for a run, a labelled fold
    /// or a fold with no time known.
    case toolRun(phrase: String, failures: TimelineFoldFailures, running: Bool, expanded: Bool, lead: String?)
    /// A call that stopped on the person (a permission rule refused it), above the
    /// fold its turn folded into: one red line naming the call, and the first line
    /// of why under it (the web's `LiftedStep`). A tap opens the step in the drawer
    /// (`step`), where the whole reason is.
    case liftedStep(label: String, why: String?, step: TimelineActivityDetail)
    /// Small grey capsule (generic one-line status capsules).
    case chip(icon: String, text: String)
    /// Notification card (session error / cron / …). Collapse mirrors the
    /// SwiftUI card; both heights pre-measured. `collapsedLimit` caps the folded
    /// line's wrap (nil: it wraps whole). `tone` colours its bar and header.
    case notification(badge: String, icon: String, tone: TimelineNoticeTone,
                      body: NSAttributedString, collapsedLine: String, collapsedLimit: Int?,
                      collapsible: Bool, expanded: Bool)
    /// Raw-HTML run from a rich reply, rendered as ONE self-contained web
    /// document. Nothing is stripped from the markup: the document runs with
    /// scripting off under a no-network CSP, so a `<script>` in it is inert —
    /// markup that WANTS to run arrives as `.richIsland` instead. `key` is the
    /// content digest the measured height is banked under; `streaming` marks a
    /// still-growing tail so the cell throttles its reloads.
    case richHTML(html: String, key: String, streaming: Bool)
    /// ```html-app island: its own sandboxed document, scripts allowed.
    /// `complete == false` renders a placeholder — mounting a half-written
    /// island would run half a script (same rule as the web console).
    case richIsland(html: String, key: String, complete: Bool)
    /// "Earlier output hidden while streaming" chip on the live row.
    case truncationChip
    /// Shimmering activity row while the agent thinks / runs tools.
    case activity(String?)
    /// The activity row's place once its turn is over: as high, empty (the web's LineRoom).
    case activityRoom
    /// "Load earlier messages" button above the oldest row held (the Personal
    /// AI chat, and a session transcript the server pages).
    case loadEarlier(TimelineLoadEarlierState)
    /// A thread card's head, its foot, or the one line it folds to ("On, as cards", `TimelineCardRow`).
    case threadCard(TimelineCardRow)
}

/// The bubble's "Show what Walnut added (N)" / "Hide what Walnut added" item: the
/// count it names, whether the additions show now, and the row id its tap toggles
/// in `expandedRowIDs` (`TimelineTurnFold.revealRowID`).
struct TimelineAddedMenu: Hashable {
    let count: Int
    let shown: Bool
    let toggleRowID: String

    var title: String { shown ? "Hide what Walnut added" : "Show what Walnut added (\(count))" }
}

/// What the Load earlier row says. One height for all of them, so a tap never
/// moves the rows below it. `needsMac`: the server said the older page is read
/// from the Mac, which it cannot reach now (503 page_unavailable). `machineAway`: the
/// session's own machine is away (503 host_reconnecting), in the server's words for it.
enum TimelineLoadEarlierState: Hashable {
    case ready, loading, failed, needsMac
    case machineAway(String)
}

extension TimelineRowContent {
    /// What VoiceOver says for a row that draws no text of its own: the user's own
    /// photos. A photo sent with no words drew no text, so its rows had no
    /// accessibility element and VoiceOver went past the user's own message (App
    /// Store r7 gate, finding 11). nil for every other row.
    var spokenLabel: String? {
        switch self {
        case .image(_, _, let spoken, _): return spoken
        case .localImages(let datas, _): return TimelineRowBuilder.sentPhotosLabel(count: datas.count)
        case .fileAttachment(let chip): return chip.spokenLabel
        default: return nil
        }
    }

    /// Cell-reuse bucket.
    var reuseKind: String {
        switch self {
        case .text: return "text"
        case .userBubble: return "bubble"
        case .peerMessage: return "peerMessage"
        case .failedNotice: return "failedNotice"
        case .queuedNotice: return "queuedNotice"
        case .code: return "code"
        case .image: return "image"
        case .localImages: return "localImages"
        case .fileAttachment: return "fileAttachment"
        case .table: return "table"
        case .toolChip: return "toolChip"
        case .thinking: return "thinking"
        case .toolRun: return "toolRun"
        case .liftedStep: return "liftedStep"
        case .chip: return "chip"
        case .notification: return "notification"
        case .richHTML: return "richHTML"
        case .richIsland: return "richIsland"
        case .truncationChip: return "truncationChip"
        case .activity: return "activity"
        case .activityRoom: return "activityRoom"
        case .loadEarlier: return "loadEarlier"
        case .threadCard: return "threadCard"
        }
    }

    /// Digest of everything this row DRAWS (see `TimelineRow.contentKey`).
    ///
    /// Computed once per built row, on the layout actor — a memoized row carries
    /// its key along in the struct, so the diff never pays for this. Deliberately
    /// cheap where the payload is unbounded: a rich document hashes its `key`
    /// (already a digest of its markup) and image rows hash byte COUNTS, never
    /// bytes. Attributed text hashes its plain string: styling is derived from
    /// that text, so an attributes-only change with identical characters and an
    /// identical height cannot exist.
    var contentKey: Int {
        var hasher = Hasher()
        hasher.combine(reuseKind)
        switch self {
        case .text(let attributed):
            hasher.combine(attributed.string)
            Self.combineLinks(of: attributed, into: &hasher)
        case .userBubble(let text, _, let failed, let pending, let added, let reactions):
            hasher.combine(text.string)
            Self.combineLinks(of: text, into: &hasher)
            hasher.combine(failed)
            hasher.combine(pending)
            // Drawn in the long-press menu (its title flips Show/Hide) under an
            // unchanged id and height: without it the cell would keep the old menu.
            hasher.combine(added)
            hasher.combine(reactions)
        case .peerMessage(let description):
            hasher.combine(description.sender)
            hasher.combine(description.title)
        case .failedNotice(let notice):
            hasher.combine(notice)
        case .queuedNotice(let delivering, let stacked, let delivered, let waits):
            hasher.combine(waits)
            hasher.combine(delivering)
            hasher.combine(delivered)
            // Drawn AND measured: a text-size change that only flips this must still
            // reload the cell.
            hasher.combine(stacked)
        case .code(let block):
            hasher.combine(block.text)
            hasher.combine(block.label)
            // Drawn AND measured: flipping wrap must reload the cell.
            hasher.combine(block.wrapped)
        case .image(let raw, let alt, let spoken, let mine):
            hasher.combine(raw)
            hasher.combine(alt)
            hasher.combine(spoken)
            hasher.combine(mine)
        case .localImages(let datas, let dimmed):
            hasher.combine(datas.count)
            for data in datas { hasher.combine(data.count) }
            hasher.combine(dimmed)
        case .fileAttachment(let chip):
            hasher.combine(chip)
        case .table(let table):
            hasher.combine(table)
        case .toolChip(let name, let detail, let inputPreview, let resultPreview,
                       let agent, let phase, let detailRef, let stacked, let sentTo):
            hasher.combine(name)
            hasher.combine(detail)
            hasher.combine(inputPreview)
            hasher.combine(resultPreview)
            hasher.combine(agent)
            // The phase is DRAWN (a running chip breathes) and it decides the
            // drawer's Result note, so a chip whose call just finished must be
            // handed to its cell even though everything else about the row is
            // byte-identical at that moment.
            hasher.combine(phase)
            hasher.combine(detailRef)
            // Drawn AND measured: a text-size change that only flips this must still
            // reload the cell.
            hasher.combine(stacked)
            // The drawer lists them, so a send whose names resolved later reloads.
            hasher.combine(sentTo)
        case .thinking(let line, let preview, let fullText, let maxLines, let detailRef,
                       let stacked):
            hasher.combine(line)
            hasher.combine(preview)
            hasher.combine(fullText)
            hasher.combine(maxLines)
            hasher.combine(detailRef)
            hasher.combine(stacked)
        case .toolRun(let phrase, let failures, let running, let expanded, let lead):
            hasher.combine(phrase)
            hasher.combine(failures)
            hasher.combine(running)
            hasher.combine(lead)
            // Drawn (the chevron turns) under a stable id and an unchanged height:
            // without it the toggle would never reach the cell.
            hasher.combine(expanded)
        case .chip(let icon, let text):
            hasher.combine(icon)
            hasher.combine(text)
        case .liftedStep(let label, let why, let step):
            hasher.combine(label)
            hasher.combine(why)
            hasher.combine(step.id)
            hasher.combine(step.body)
        case .notification(let badge, let icon, let tone, let body,
                           let collapsedLine, let collapsedLimit, let collapsible, let expanded):
            hasher.combine(badge)
            hasher.combine(icon)
            hasher.combine(tone)
            hasher.combine(body.string)
            Self.combineLinks(of: body, into: &hasher)
            hasher.combine(collapsedLine)
            hasher.combine(collapsedLimit)
            hasher.combine(collapsible)
            hasher.combine(expanded)
        case .richHTML(_, let key, let streaming):
            hasher.combine(key)
            hasher.combine(streaming)
        case .richIsland(_, let key, let complete):
            hasher.combine(key)
            hasher.combine(complete)
        case .truncationChip, .activityRoom:
            break // constant content
        case .loadEarlier(let state):
            hasher.combine(state)
        case .activity(let label):
            hasher.combine(label)
        case .threadCard(let row):
            hasher.combine(row)
        }
        return hasher.finalize()
    }

    /// Where the text's links are and where they go. The one attributes-only change
    /// text can make: a task mention whose `<task-ref/>` label already equals the
    /// task's title becomes a link when the task list loads, with every character
    /// unchanged (`TaskMentions`). Without this the cell kept the dead label.
    private static func combineLinks(of text: NSAttributedString, into hasher: inout Hasher) {
        guard text.length > 0 else { return }
        var links: [String] = []
        text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { value, range, _ in
            guard let value else { return }
            let target = (value as? URL)?.absoluteString ?? (value as? String) ?? ""
            links.append("\(range.location):\(range.length):\(target)")
        }
        hasher.combine(links)
    }

    /// Is this row a CHIP the reader taps (to open the activity drawer, or to open
    /// a folded run)?
    ///
    /// Drives the cell's hit-target expansion (`TimelineHostedRowCell`), which is
    /// the one thing a chip row needs and no other hosted row does: the capsule is
    /// ~21pt of ink inside a ~27pt cell on a ~37pt pitch, so a thumb landing
    /// between two chips used to hit nothing at all.
    var isTappableChip: Bool {
        switch self {
        case .toolChip, .thinking, .toolRun, .liftedStep: return true
        case .threadCard(let row):
            if case .acks = row.part { return true }
            return row.part == .line
        default: return false
        }
    }

    /// Is this row a step of a turn (`TimelineChipRow`'s quiet line): two of them in a
    /// row sit `TimelineMetrics.stepRowGap` apart, the web's density, not `rowSpacing`.
    var isStepRow: Bool {
        switch self {
        case .toolChip, .toolRun, .liftedStep, .peerMessage: return true
        case .thinking(_, let preview, _, _, _, _): return preview == nil
        default: return false
        }
    }

    /// Does this row's height come from a WKWebView measurement rather than
    /// from the actor's own arithmetic? The layout actor memoizes rows per
    /// message, and only these rows can have their height revised after the
    /// fact — so only these memo entries need dropping when a measurement
    /// lands (see TimelineLayoutActor's rich invalidation).
    var isRichDocument: Bool {
        switch self {
        case .richHTML, .richIsland: return true
        default: return false
        }
    }
}

/// Everything the layout actor needs to build a full snapshot — a plain value
/// snapshot of the store's observable state, taken on the MainActor in
/// TimelineHost.updateUIViewController and shipped to the actor.
struct TimelineInput: Equatable {
    var messages: [ChatMessage]
    var streaming: Bool
    var liveText: String
    var liveTextTruncated: Bool
    /// Reasoning the agent has emitted during the IN-FLIGHT turn, accumulated
    /// (bounded) by the stores' shared `LiveAgentActivity`. Empty = it is not
    /// reasoning right now. Optional-with-default because every existing caller
    /// predates it; `scope` above stays required for the opposite reason (a
    /// defaulted scope is how a caller silently gets another conversation's
    /// rows).
    ///
    /// Deliberately NOT in `TimelineLayoutActor.cacheKey`: that memo is keyed
    /// per MESSAGE and this is not a message — it only ever feeds `liveRows`,
    /// which is rebuilt from scratch on every streaming tick. It IS covered by
    /// the diff, through the `contentKey` arm of the `.thinking` row it produces.
    var liveThinking: String = ""
    /// Every tool call the IN-FLIGHT turn has made, running and finished alike, as
    /// name + one-line detail rather than as the folded "name · detail" label
    /// `activity` carries one at a time.
    ///
    /// WHY BOTH EXIST: the live tool used to reach the timeline only as that
    /// folded string, which became a shimmering `.activity` row — so a `Bash`
    /// mid-turn had no input, no result, no tap and a different shape from the
    /// `.toolChip` the same call renders as once the transcript lands. The phone
    /// showed a tool while it ran, then lost it. Keeping the parts separate is
    /// what lets `liveRows` build REAL tool chips for them.
    ///
    /// WHY IT IS A LIST: one slot meant a finished call was dropped the instant
    /// its `tool-result` arrived, so the chip vanished mid-turn and only came back
    /// as a history row at turn end. See `LiveToolCall`.
    var liveTools: [LiveToolCall] = []
    var activity: String?
    var showLoadEarlier: Bool
    /// What the Load earlier row says while it shows. Defaulted: a surface
    /// that never pages passes nothing.
    var loadEarlierState: TimelineLoadEarlierState = .ready
    /// `messages` reach back to the conversation's first row, so the message that started it
    /// can be told. Apart from `showLoadEarlier`: older rows can exist with no way to page to them.
    var fromStart = true
    /// Content width the rows must be measured at.
    var width: CGFloat
    /// Row ids whose expandable content is currently open (tool chips,
    /// notification cards) — owned by the controller, echoed through builds.
    var expandedRowIDs: Set<String>
    /// Where each banked message is in its life, by message id.
    ///
    /// An input rather than a flag on `ChatMessage`: queue membership is store state
    /// that changes without the message changing, and it is the store that owns the
    /// answer. Defaulted empty, so every surface that has no queue (the session
    /// transcript, the DEBUG harness) is unaffected.
    var queuedMessageStates: [String: QueuedSend.Status] = [:]
    /// Messages drawn below the live region rather than where they are in
    /// `messages`: a session's message sent mid-turn whose place in the turn the
    /// page can no longer tell (`SessionSentRuns.reseeded`). Defaulted empty.
    var afterLiveMessageIDs: Set<String> = []
    /// Which conversation these messages belong to (see `TimelineScope`). Every
    /// UI surface passes one; the default is the unscoped id space, for direct
    /// builder/actor use in tests and the DEBUG harness.
    var scope: String = TimelineScope.unscoped
    /// Text size every height in this build was measured at.
    ///
    /// WHY IT IS AN INPUT: the layout NEVER self-sizes, so a Dynamic Type change
    /// moves every measured height at once — and the SwiftUI-hosted cells adopt
    /// the new size immediately while the memo still holds the old numbers, which
    /// is rows overlapping and labels sliced (a fresh launch at XXXL was always
    /// correct, so this was invalidation, never layout). Carrying it here makes it
    /// invalidate exactly like `width`, on the same line, in the same place.
    /// `.unspecified` = "whatever the system says", the default for direct
    /// builder/actor use in tests.
    var sizeCategory: UIContentSizeCategory = .unspecified
    /// The server's `ui.show_walnut_additions`: what Walnut added to a person's
    /// message shows on every message, with no long-press step
    /// (`TimelineTurnFold.Additions`). Defaulted off, the server's own default.
    var showWalnutAdditions: Bool = false
    /// The chat of Main or a lead: every reply shows the tasks it is about under it
    /// (`MessageAboutTag`, the web's MessageAboutContext). Off everywhere else.
    var showMessageAbout: Bool = false
    /// The server's `ui.show_hidden_lines`: a reply shows what Walnut hid from it as one
    /// closed "Hidden by Walnut" row under it (a developer switch). Defaulted off.
    var showHiddenLines: Bool = false
    /// The switch of a retired experiment (threads_list_hidden), which changes nothing (`InternalLines.strip`).
    var listHidden: Bool
    /// How the lines voice mode read aloud here open (`ReadAloudRows`): their rows never fold.
    var readAloud: [String] = []
    /// The threads this chat draws the parts of its replies as cards of ("On, as cards"). Nil: the choice
    /// is off, and the chat is laid out as it always was.
    var cards: TimelineCards?
    /// Keys of the code blocks wrapped in this timeline (`TimelineCodeBlock.key`).
    /// A changed key moves its block's height, so the memo drops the messages
    /// that hold one.
    var wrappedCodeKeys: Set<String> = []
}

/// A code fence as one timeline row: everything the cell draws, measured by
/// the builder (the cell never sizes itself).
struct TimelineCodeBlock {
    /// The code as written: what Copy puts on the pasteboard.
    let text: String
    /// Colored text the cell draws (`CodeHighlighter`).
    let attributed: NSAttributedString
    /// Header label: the language or the file the fence named ("" = none).
    let label: String
    /// Size of the text: its widest line unwrapped, or wrapped at the card's width.
    let contentSize: CGSize
    let wrapped: Bool
    /// What its Wrap state hangs on (`CodeHighlighter.blockKey`).
    var key: String = ""
    /// Unwrapped, every line fits the card: Wrap would do nothing, so the cell
    /// does not show it.
    var fits: Bool = false
}

/// The actor's output: a complete row array (never a delta — latest wins).
struct TimelineSnapshot {
    let rows: [TimelineRow]
    let width: CGFloat
    /// Monotonic build counter, for latest-wins ordering on the main side.
    let generation: Int
    /// The rows that stand in one line of what he is through with, and those that will (`TimelineCardFold`).
    var folds = TimelineCardFold.Kept()
}

/// What the activity drawer shows for ONE tapped row (a thinking row or a tool
/// row). The whole payload rides the action, so the sheet needs no store lookup:
/// a row id would have to be resolved back to a message, and the live rows have
/// no message to resolve to.
///
/// ONE type for both row kinds on both surfaces — the chat and the session pass
/// it to the same `TimelineActivitySheet`, which is what makes "tap to see it
/// all" behave identically everywhere instead of being implemented twice.
struct TimelineActivityDetail: Identifiable, Equatable {
    enum Kind: Equatable {
        /// Reasoning: prose, WRAPPED and selectable.
        case thinking
        /// A tool call: monospaced Input and Result sections.
        case tool
    }

    /// The row that raised it. Identity for `.sheet(item:)`, so tapping a
    /// different row while the drawer is open re-presents it with new content.
    let id: String
    let kind: Kind
    /// Drawer title: "Thinking", or the tool's name.
    let title: String
    /// Tool rows only — the one-line detail from the capsule ("npm test").
    let subtitle: String?
    /// Tool rows only — the full input.
    let input: String?
    /// Thinking: the reasoning EXCERPT the list payload carried. Tool: the clipped
    /// result (nil = none yet). Either can be a server-clipped prefix — the drawer
    /// shows it immediately and then replaces it with the full text it fetches
    /// (`TimelineActivityFullText`), never a spinner in place of text it has.
    let body: String?
    /// Tool rows only — the subagent this call belongs to.
    let agent: String?
    /// Tool rows only: where this call is in its life, which is the ONLY thing
    /// that makes an empty Result section honest (see `TimelineToolPhase` and
    /// `TimelineExpandSection.resultNote`). `.transcript` for a thinking row,
    /// where it is never read.
    let phase: TimelineToolPhase
    /// Opaque server token for "read this row's WHOLE text", or nil when the
    /// excerpt IS the whole thing (and on any box that does not send the field
    /// yet). nil is the NORMAL case, not a failure: the drawer shows everything
    /// it holds and offers no fetch at all.
    let detailRef: String?
    /// Tool rows only: the tasks a send reached, as the server named them
    /// (`ChatMessage.sentTo`). The chip names the first; the drawer lists every one
    /// as a link to its task.
    var sentTo: [SentTarget] = []

    static func thinking(id: String, text: String, detailRef: String? = nil) -> Self {
        Self(id: id, kind: .thinking, title: TimelineActivityVocabulary.thinking,
             subtitle: nil, input: nil, body: text, agent: nil, phase: .transcript,
             detailRef: detailRef)
    }

    static func tool(id: String, name: String, detail: String?, input: String?,
                     result: String?, agent: String?, phase: TimelineToolPhase,
                     detailRef: String? = nil, sentTo: [SentTarget] = []) -> Self {
        Self(id: id, kind: .tool, title: name, subtitle: detail, input: input,
             body: result, agent: agent, phase: phase, detailRef: detailRef, sentTo: sentTo)
    }

    /// The payload a `.toolChip` row opens with, and nil for any other row.
    ///
    /// WHY IT TAKES THE ROW: this mapping (an empty preview is NO section, the
    /// phase rides through untouched) used to live inside the cell's tap closure,
    /// where only a real device could reach it, so a drawer showing a Bash row's
    /// description as its Input, and "No output" under a tool that had produced
    /// output, was findable by hand and by nothing else. Now the row a test builds
    /// and the payload the sheet receives are one call apart.
    static func tool(row: TimelineRow) -> Self? {
        guard case .toolChip(let name, let detail, let inputPreview, let resultPreview,
                             let agent, let phase, let detailRef, _, let sentTo) = row.content else {
            return nil
        }
        return tool(id: row.id, name: name, detail: detail,
                    input: inputPreview?.isEmpty == false ? inputPreview : nil,
                    result: resultPreview?.isEmpty == false ? resultPreview : nil,
                    agent: agent, phase: phase, detailRef: detailRef,
                    sentTo: sentTo.filter { $0.taskId?.isEmpty == false })
    }
}

/// The ONE word the UI uses for reasoning, on every surface and in both the
/// collapsed capsule and the drawer title.
///
/// It is a constant and not a literal because the drift it fixes was two
/// literals: the live row said "Reasoning", a history row said whatever the
/// server put in `text`, and the same turn showed both.
enum TimelineActivityVocabulary {
    static let thinking = "Thinking"
}

/// What VoiceOver says for the two chip rows.
///
/// Pure functions so the spoken text is testable without rendering SwiftUI, and so
/// each chip has exactly ONE description. Both chips used to expose their icon,
/// their text and their chevron as three separate elements with no button trait, so
/// VoiceOver read SF Symbol names out loud — measured in the real hierarchy:
/// "wrench.and.screwdriver", "Sparkle", "Forward".
///
/// Composed from the same values the row DRAWS, in reading order, so a chip that
/// looks distinguishable sounds distinguishable: the reasoning line and the tool's
/// detail are exactly what tells one row from the next.
enum TimelineChipAccessibility {
    /// "Thinking" alone when the row has no line — which is only the live row,
    /// whose preview card is its own element.
    static func thinking(line: String?) -> String {
        guard let line = line?.trimmingCharacters(in: .whitespacesAndNewlines),
              !line.isEmpty else { return TimelineActivityVocabulary.thinking }
        return "\(TimelineActivityVocabulary.thinking), \(line)"
    }

    /// Name first (it is what the reader is looking for), then the delegation, the
    /// detail, and finally the state — "running" only while the call is in flight,
    /// because a chip that has returned says nothing about state at all.
    static func tool(name: String, detail: String?, agent: String?,
                     running: Bool, failed: Bool = false) -> String {
        var parts = [name]
        if failed { parts.append("failed") }
        if let agent = agent?.trimmingCharacters(in: .whitespacesAndNewlines),
           !agent.isEmpty {
            parts.append("delegated to \(agent)")
        }
        if let detail = detail?.trimmingCharacters(in: .whitespacesAndNewlines),
           !detail.isEmpty {
            parts.append(detail)
        }
        if running { parts.append("running") }
        return parts.joined(separator: ", ")
    }

    /// The red badge on a folded run, as drawn: "2 failed", "3 errors", "2 failed · 3 errors".
    static func failedBadge(_ failures: TimelineFoldFailures) -> String {
        failures.words
    }

    /// The phrase, the failures when there are any, then the state: a folded run
    /// says what will happen on the tap ("collapsed" opens it), the same way the
    /// chevron's direction does for a sighted reader.
    static func toolRun(phrase: String, failures: TimelineFoldFailures, expanded: Bool) -> String {
        var parts = [phrase]
        if !failures.isEmpty { parts.append(failedBadge(failures)) }
        parts.append(expanded ? "expanded" : "collapsed")
        return parts.joined(separator: ", ")
    }
}

/// When a tool chip's detail needs its own line.
///
/// At accessibility text sizes a one-line chip cannot hold both terms: measured on
/// the pinned simulator at accessibility XXXL, a detail such as "Repaint shed, then
/// finish lighthouse model" is middle-truncated to about 8 characters
/// ("Re…model"), which is noise. The
/// detail is the ONLY thing telling eight stacked `Bash` rows apart, so it gets a
/// second line rather than being squeezed to nothing (or dropped, which would put the
/// identical-rows problem straight back).
///
/// ONE rule, two spellings, because the builder speaks `UIContentSizeCategory` and
/// SwiftUI speaks `DynamicTypeSize`. They must agree for every category — the row's
/// reserved height comes from one and its shape from the other — which
/// `ChatRichnessRowTests` pins across the whole enumeration.
enum TimelineChipLayout {
    static func stacksDetail(_ category: UIContentSizeCategory) -> Bool {
        category.isAccessibilityCategory
    }

    static func stacksDetail(_ size: DynamicTypeSize) -> Bool {
        size.isAccessibilitySize
    }

    /// The `UIContentSizeCategory` spelling of a `DynamicTypeSize`, for the places that
    /// have a SwiftUI environment and need a resolved `UIFont` (see
    /// `TimelineLongText`, which measures with TextKit). Written out rather than
    /// bridged through the ambient trait collection, so a view can be hosted at a text
    /// size a test chose and still measure the font that size really draws with.
    static func category(_ size: DynamicTypeSize) -> UIContentSizeCategory {
        switch size {
        case .xSmall: return .extraSmall
        case .small: return .small
        case .medium: return .medium
        case .large: return .large
        case .xLarge: return .extraLarge
        case .xxLarge: return .extraExtraLarge
        case .xxxLarge: return .extraExtraExtraLarge
        case .accessibility1: return .accessibilityMedium
        case .accessibility2: return .accessibilityLarge
        case .accessibility3: return .accessibilityExtraLarge
        case .accessibility4: return .accessibilityExtraExtraLarge
        case .accessibility5: return .accessibilityExtraExtraExtraLarge
        @unknown default: return .large
        }
    }
}

/// User actions raised by cells, routed controller → host → store.
enum TimelineRowAction {
    /// A code block's Wrap button: flip that block's wrap (by its key,
    /// `TimelineCodeBlock.key`) and rebuild, since its height moves.
    case toggleCodeWrap(key: String)
    case retry(messageID: String)
    case discard(messageID: String)
    /// Drop one attached file from a send that has not gone yet; the rest of it
    /// is sent again.
    case removeFile(messageID: String, fileID: String)
    /// Take a banked message back before it is posted. Nothing goes on the wire.
    case withdrawQueued(messageID: String)
    case copyText(String)
    case openURL(URL)
    case tapImage(UIImage)
    /// Open a server-side file in the in-app preview (HTML → WKWebView,
    /// anything else → the text viewer, scrolled to `ref.line`). Raised when a
    /// tapped link is a FilePreviewLink rather than a web URL. Carries the whole
    /// reference, not just the path: the position the writer named is the
    /// difference between opening the file and opening the LINE.
    case previewFile(ref: FilePathRef)
    /// Open a task in the app's task sheet. Raised when a tapped link is a task
    /// mention (`TaskMentionLink`, `walnut-task://`): the hosts present
    /// `TaskSessionSheet`, the same sheet a letter's task reference opens.
    case openTask(id: String)
    /// Open a letter in the letter sheet over the timeline. Raised when a tapped
    /// link is a letter link (`LetterMentionLink`): the hosts present
    /// `LetterReaderSheet`, so the letter opens where the user is looking.
    case openLetter(id: String)
    case toggleExpanded(rowID: String)
    /// A thinking or tool row was tapped: present the activity drawer. Carries
    /// its own content (see `TimelineActivityDetail`) — the coordinator forwards
    /// it untouched, because unlike `toggleExpanded` nothing about the LAYOUT
    /// changes and the page owns sheet presentation.
    case openActivity(TimelineActivityDetail)
    /// A rich cell measured its document: the coordinator banks the height and
    /// rebuilds so the row carries the real number. Handled INSIDE the
    /// coordinator (like `toggleExpanded`) — the page never sees it.
    case richHeight(rowID: String, key: String, width: CGFloat, height: CGFloat)
    /// The user pressed "Send to AI" on an island's result (TimelineIslandResult):
    /// send `text` exactly as the user's own message in this conversation, then call
    /// `reply` with whether it was taken. Only ever raised by that press.
    case sendIslandResult(text: String, reply: IslandSendReply)
    case loadEarlier
    /// A press on a thread's card in the chat.
    case card(TimelineCardAct)
}

/// What he does on a thread's card in the chat.
enum TimelineCardAct {
    case open(threadId: String, title: String)
    case acknowledge(TimelineCardFoot, at: String)
    /// He takes that Acknowledge back.
    case undo(TimelineCardFoot)
    /// Acknowledge on the question the foot asks: nothing is chosen (`OrgDecisionAck`).
    case ackDecision(TimelineCardFoot)
    /// He pressed an option of its decision.
    case choose(TimelineCardOptions, OrgThread.Option)
    /// The words over this foot have been on his screen (`OrgHadOnScreen`).
    case saw(TimelineCardFoot)
    /// He touched the box, to type in it or to speak: the real field takes its place (the timeline's own, never the page's).
    case write(TimelineCardFoot, speaks: Bool)
    /// These (`TimelineCards.foldKey`) go into the one line of what he is through with.
    case fold([String])
    /// The answer over this foot is put aside; nil: no more.
    case snooze(TimelineCardFoot, Date?)
}

