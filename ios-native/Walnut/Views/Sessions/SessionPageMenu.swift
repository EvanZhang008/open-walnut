import SwiftUI
import UIKit

/// THE toolbar entry: one ellipsis menu, grouped by object like the web
/// session menu, so both clients list the same things together. First level: the linked
/// task, the controls, the queue, the plan and the files; then two groups that
/// open as submenus, "Session" (Restart, Retry, Rename, Archive) and "Copy &
/// Open" (the facts and what copies the session elsewhere); Terminate last.
/// The web menu's Debug group has no phone item. Side questions, the note and
/// fork are in the composer's `+`. Retry only shows for error/stopped sessions
/// (the server 400s otherwise).
///
/// Compared by what it lists, so a page that is laid out again leaves an open menu alone. SwiftUI builds
/// the menu anew with each pass of the view that holds it, and an open one then jumps back to its top:
/// with voice mode on, whose bar changes height as it listens and reads, the rows under the fold of a long
/// menu would be out of reach at the largest text sizes.
struct SessionPageMenu: View, Equatable {
    enum Choice {
        case task, instructions, onlyChat, leaveThreadsOnly, threads, threadsOff
        case controls, transfer, earlier, queue, plan, changes, files
        case restart, retry, rename(String), archive, info, terminate
    }

    enum Threads: Equatable {
        /// Threads only: the chat is the session's raw record, shown in the threads' place.
        case only(chatShown: Bool)
        case beside(kept: Bool)
    }

    let taskId: String?
    let hasInstructions: Bool
    let threads: Threads?
    /// It was moved here from another session, which is still there to be read.
    let hasEarlier: Bool
    let canRetry: Bool
    let copies: [SessionCopyItem]
    let title: String
    /// Not compared: it acts on the page's own state, whichever pass made it.
    let pick: (Choice) -> Void

    static func == (a: Self, b: Self) -> Bool {
        a.taskId == b.taskId && a.hasInstructions == b.hasInstructions && a.threads == b.threads
            && a.hasEarlier == b.hasEarlier && a.canRetry == b.canRetry && a.copies == b.copies && a.title == b.title
    }

    var body: some View {
        Menu {
            if taskId != nil {
                row("Task Details", "checklist", "session.taskDetails", .task)
                // One line at the default text size: the longer name wrapped and pushed Terminate off the menu.
                if hasInstructions { row("Core Instructions", "brain", "session.memoryInstructions", .instructions) }
                switch threads {
                case .only(let chatShown):
                    row(chatShown ? "Show Threads" : "Show Chat",
                        chatShown ? "bubble.left.and.text.bubble.right" : "text.bubble", "session.onlyChat", .onlyChat)
                    row("Turn Off Threads", "bubble.left.and.bubble.right", "session.threadsOff", .leaveThreadsOnly)
                case .beside(let kept):
                    row(kept ? "Threads" : "Turn On Threads", "bubble.left.and.text.bubble.right", "session.threads", .threads)
                    if kept { row("Turn Off Threads", "bubble.left.and.bubble.right", "session.threadsOff", .threadsOff) }
                case nil: EmptyView()
                }
            }
            row("Session Controls", "slider.horizontal.3", "session.controls", .controls)
            if taskId != nil { row("Transfer Harness/Host", "arrow.left.arrow.right", "session.transfer", .transfer) }
            Divider()
            row("Queued Messages", "tray.full", "session.queue", .queue)
            row("View Plan", "list.bullet.clipboard", "session.plan", .plan)
            row("Changed Files", "plus.forwardslash.minus", "session.changes", .changes)
            row("Browse Files", "folder", "session.files", .files)
            Divider()
            Menu {
                if hasEarlier { row("Earlier Chat", "clock.arrow.circlepath", "session.earlier", .earlier) }
                row("Restart", "arrow.clockwise", "session.restart", .restart)
                if canRetry { row("Retry", "arrow.uturn.forward", "session.retry", .retry) }
                row("Rename", "pencil", "session.rename", .rename(title))
                row("Archive", "archivebox", "session.archive", .archive)
            } label: {
                Label("Session", systemImage: "rectangle.stack")
            }
            .accessibilityIdentifier("session.lifecycleMenu")
            Menu {
                row("Session Info", "info.circle", "session.info", .info)
                ForEach(copies) { item in
                    Button {
                        UIPasteboard.general.string = item.value
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    } label: {
                        Label(item.title, systemImage: item.systemImage)
                    }
                    .accessibilityIdentifier(item.id)
                }
            } label: {
                Label("Copy & Open", systemImage: "doc.on.doc")
            }
            .accessibilityIdentifier("session.copyOpenMenu")
            Divider()
            Button(role: .destructive) { pick(.terminate) } label: { Label("Terminate", systemImage: "stop.circle") }
                .accessibilityIdentifier("session.terminate")
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityIdentifier("session.menu")
    }

    private func row(_ title: String, _ icon: String, _ id: String, _ choice: Choice) -> some View {
        Button { pick(choice) } label: { Label(title, systemImage: icon) }
            .accessibilityIdentifier(id)
    }
}
