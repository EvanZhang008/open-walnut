import SwiftUI

/// What an agent, or Walnut, did to a thread that the user can take back with one press. Merging,
/// splitting and moving are done by the AI only, so the card offers Undo and no other action for them. The server decides what
/// can be taken back and lists it on the row, newest first (`undoable`, src/core/org/thread-undoable.ts);
/// the card says the newest, who did it, and offers one Undo. Where a thread hangs is said on its Parent
/// line, so that change's Undo stands there. A merge is an ordinary message of the card it was made into,
/// and is taken back on the merged thread's own row (`merged`). The words are the web's (ThreadUndoLine.tsx, ThreadParentLine.tsx).
enum OrgThreadUndoable {
    /// The kinds the line under the title says (a newer server's others are left out).
    static let kinds: Set<String> = ["split", "take", "move", "out"]

    /// The split that also put the thread under the one it left: the Parent line says it. Pure.
    static func splitOfParent(_ t: OrgThread) -> OrgThread.Undoable? {
        guard let b = t.branchOf, b.via == "split" else { return nil }
        return t.undoable?.first { $0.kind == "split" && $0.at == b.at }
    }

    /// What the card draws of it. The page stays still under an Undo: the words of what the thread is now
    /// stand where the pressed line stood, in the one draw that answers the press.
    struct Lines: Equatable {
        /// The Parent line is drawn, with this change and its Undo after the title.
        var parent = false
        var onParent: OrgThread.Undoable?
        /// The one taken back here, said as the thread is now.
        var undone: OrgThread.Undoable?
        /// The newest change the Parent line does not say.
        var change: OrgThread.Undoable?
    }

    /// `parent`: the thread hangs under one as the list has it. `undone`: the one taken back on this page
    /// (on the list still until its read is in); it is said no more once a newer change of its kind came. Pure.
    static func lines(_ t: OrgThread, parent: Bool, undone was: OrgThread.Undoable?) -> Lines {
        let split = splitOfParent(t)
        let undone = was.flatMap { u in (t.undoable ?? []).contains { $0.kind == u.kind && $0.at > u.at } ? nil : u }
        var out = Lines(undone: undone)
        // Its place under the parent taken back: the words stand in the Parent line's place.
        out.parent = parent && !(undone != nil && (undone?.kind == "group" || undone == split))
        if out.parent {
            out.onParent = split ?? t.undoable?.first { $0.kind == "group" }
            // Put back under it: the Parent line itself says so.
            if undone?.kind == "out" { out.undone = nil }
        }
        if t.closed == nil {
            out.change = t.undoable?.first { kinds.contains($0.kind) && !(parent && $0 == split) && $0 != undone }
        }
        return out
    }

    /// A merged record's own merge, its Undo beside where it says it went. Pure.
    static func merged(_ t: OrgThread, undone: OrgThread.Undoable?) -> OrgThread.Undoable? {
        t.closed == nil ? nil : t.undoable?.first { $0.kind == "merge" && $0 != undone }
    }

    /// The words after who did it, and those once it is taken back. Pure.
    static func words(_ c: OrgThread.Undoable) -> (did: String, undone: String) {
        let title = c.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = !title.isEmpty ? "\u{201C}\(title)\u{201D}" : c.kind == "out" || c.kind == "group" ? "a parent" : "another thread"
        let n = c.count ?? 1
        switch c.kind {
        case "merge": return ("merged in \(name)", "\(name) is its own thread again")
        case "split": return ("split this out of \(name)", "Back in \(name)")
        case "take": return ("moved \(n > 1 ? "\(n) messages" : "1 message") here from \(name)", "\(n > 1 ? "Those messages are" : "That message is") back in \(name)")
        case "move": return ("moved this here from \(title)", "Back on \(title)")
        case "group": return ("grouped this", "No longer under \(name)")
        default: return ("took this out from under \(name)", "Back under \(name)")
        }
    }

    /// Who did it: the user, Walnut, the AI whose page this is (its name stands on the page already, and a task's
    /// whole title on every card would take several lines), or another task by its title, its opening when long. Pure.
    static func who(_ by: String, nodeTaskId: String?, title: (String) -> String?) -> String {
        if by == "human" { return "you" }
        if by == OrgThreadLayers.walnutWriter { return "Walnut" }
        guard by.hasPrefix("task:"), by != "task:\(nodeTaskId ?? "")" else { return "AI" }
        guard let name = title(String(by.dropFirst("task:".count))) else { return "another task" }
        return name.count > 24 ? name.prefix(23).trimmingCharacters(in: .whitespaces) + "\u{2026}" : name
    }
}

/// The writer's name, read from the task list by this small view alone, so a change of the list never
/// draws a card again for it.
struct OrgThreadChangeText: View {
    var prefix = ""
    let by: String
    /// What follows the name.
    var after = ""
    /// What follows the name, which then opens the line.
    var did: String? = nil
    let nodeTaskId: String?
    @Environment(TasksStore.self) private var tasks

    var body: some View {
        let who = OrgThreadUndoable.who(by, nodeTaskId: nodeTaskId) { id in
            tasks.taskRows.row(id).map { AskProjectName.displayTitle($0.title, project: $0.project, orgRole: $0.orgRole) }
        }
        Text(did.map { "\(who == "you" ? "You" : who) \($0)" } ?? prefix + who + after)
    }
}

/// The card's own line, one line however long the other thread's title is: who did what, and Undo. Taken back, the line stays where it is and says
/// what the thread is now; the next change follows under it. (A split or a move taken back leaves no thread
/// here: its card goes, its grey box saying the same.)
struct OrgThreadChangeSaid: View {
    let change: OrgThread.Undoable?
    let undone: OrgThread.Undoable?
    let nodeTaskId: String?
    let busy: Bool
    /// The Parent line's keys stand above it: a touch reaches half the way to them.
    var underParent = false
    let onUndo: (OrgThread.Undoable) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.walnutTouchRoom) private var room

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let undone {
                Text(OrgThreadUndoable.words(undone).undone).accessibilityIdentifier("org.thread.change.undone")
            }
            if let change {
                if typeSize.isAccessibilitySize {
                    // The words wrap whole, and the key goes under them.
                    VStack(alignment: .leading, spacing: 10) { words(change); OrgThreadChangeUndo(change: change, busy: busy, dot: false, onUndo: onUndo) }
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 0) {
                        words(change).lineLimit(1)
                        OrgThreadChangeUndo(change: change, busy: busy, onUndo: onUndo).layoutPriority(1)
                    }
                }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
        .multilineTextAlignment(.leading)
        .walnutTouchRoom(underParent ? WalnutTouchRoom(top: 7) : room)
        .padding(.top, underParent ? 12 : 0)
    }

    private func words(_ c: OrgThread.Undoable) -> some View {
        OrgThreadChangeText(by: c.by, did: OrgThreadUndoable.words(c).did, nodeTaskId: nodeTaskId)
            .accessibilityIdentifier("org.thread.change.words")
    }
}

/// After the parent's title: who put it there, and Undo.
struct OrgThreadParentChange: View {
    let change: OrgThread.Undoable
    /// Under a title that took the line: it opens its own, with no dot before it.
    var ownLine = false
    let nodeTaskId: String?
    let busy: Bool
    let onUndo: (OrgThread.Undoable) -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            OrgThreadChangeText(prefix: "\(ownLine ? "" : " \u{00B7} ")\(change.kind == "split" ? "split out" : "grouped") by ", by: change.by, nodeTaskId: nodeTaskId)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("org.thread.parent.by")
            OrgThreadChangeUndo(change: change, busy: busy, onUndo: onUndo)
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
}

/// " · Undo", quiet in its line of words. A greyed card keeps its room and hides it.
struct OrgThreadChangeUndo: View {
    let change: OrgThread.Undoable
    let busy: Bool
    var dot = true
    let onUndo: (OrgThread.Undoable) -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            if dot { Text(" \u{00B7} ").foregroundStyle(.secondary).accessibilityHidden(true) }
            Button(OrgAckStay.undoWord) { onUndo(change) }
                .buttonStyle(.plain)
                .foregroundStyle(busy ? Color.secondary : Theme.tint)
                .fontWeight(.medium)
                .walnutTouchTarget()
                .disabled(busy)
                .accessibilityHint("Takes back: \(OrgThreadUndoable.words(change).did)")
                .accessibilityIdentifier("org.thread.change.undo")
        }
        .font(.footnote)
        .modifier(OrgAckStayHidden())
    }
}
