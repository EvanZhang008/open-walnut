import SwiftUI

/// The approvals a thread's work waits on, on the thread's card (2026-11-29, the user: "在这个
/// thread 里面直接 hyperlink 这个 approval ... 我也可以在这里面 approve，那也可以在正常的 approval
/// 里面 approve，都可以"). Twin of web/src/components/approvals/ThreadApprovals.tsx: the same
/// matching, its line opens the whole request in the approval sheet, and Deny / Approve answer it
/// here through the one ApprovalCenter, so an answer here or in the sheet takes it off both.
enum OrgThreadApprovalsModel {
    /// Each waiting approval on at most one open thread: one whose tasks hold the task that asked,
    /// else the nearest task above it that a thread's tasks hold; of several, the thread that
    /// changed last. Thread id to its approvals, in the order given. Pure.
    static func byThread(_ threads: [OrgThread], approvals: [Approval], parentOf: (String) -> String?) -> [String: [Approval]] {
        let open = threads.filter { $0.closed == nil && !($0.tasks ?? []).isEmpty }
        var out: [String: [Approval]] = [:]
        guard !open.isEmpty else { return out }
        for a in approvals {
            var id = a.requester.taskId
            var seen = Set<String>()
            while let at = id, !seen.contains(at) {
                seen.insert(at)
                let hits = open.filter { ($0.tasks ?? []).contains(at) }
                if let pick = hits.max(by: { $0.updatedAt < $1.updatedAt }) {
                    out[pick.id, default: []].append(a)
                    break
                }
                id = parentOf(at)
            }
        }
        return out
    }

    /// Each waiting approval whose card a fold hides (Working, Waiting...), to that fold: the fold
    /// opens once for it (OrgThreadsView). The web's useRevealApprovalThreads. Pure.
    static func folds(_ sections: OrgThreadModel.Sections, all: [OrgThread], approvals: [Approval],
                      parentOf: (String) -> String?) -> [String: OrgThreadRevealModel.Fold] {
        let byThread = byThread(all, approvals: approvals, parentOf: parentOf)
        guard !byThread.isEmpty else { return [:] }
        var out: [String: OrgThreadRevealModel.Fold] = [:]
        for f in OrgThreadRevealModel.Fold.allCases {
            for t in f.threads(in: sections) {
                for a in byThread[t.id] ?? [] { out[a.id] = f }
            }
        }
        return out
    }

    /// Each waiting approval whose card is in Needs you, To review or Pending triage, to that group's
    /// id (`OrgThreadGroupFolds`): since 2026-12-06 he can fold those too, and the group opens once
    /// for it, as a fold does (the web's threadsToReveal covers every card). Pure.
    static func groups(_ sections: OrgThreadModel.Sections, all: [OrgThread], approvals: [Approval], now: Date,
                       parentOf: (String) -> String?) -> [String: String] {
        var out: [String: String] = [:]
        for (thread, list) in byThread(all, approvals: approvals, parentOf: parentOf) {
            guard let g = OrgThreadGroupFolds.openGroupOf(thread, sections: sections, now: now) else { continue }
            for a in list { out[a.id] = g }
        }
        return out
    }

    /// "1 approval waits for you": the web's waitingWords (thread-approvals.ts).
    static func waitingWords(_ n: Int) -> String {
        n == 1 ? "1 approval waits for you" : "\(n) approvals wait for you"
    }

    /// The empty list's title: with approvals waiting on cards in the folds below it says so, never
    /// that nothing is for him. Pure.
    static func emptyTitle(quiet: Bool, waiting: Int) -> String {
        waiting > 0 ? "\(waitingWords(waiting)) below" : quiet ? "Nothing for you now" : "No open threads"
    }
}

struct OrgThreadApprovals: View {
    let thread: OrgThread
    let all: [OrgThread]

    @Environment(TasksStore.self) private var tasks
    @State private var center = ApprovalCenter.shared
    /// An answer on its way from this card, by approval id.
    @State private var working: [String: String] = [:]
    @State private var failed: [String: String] = [:]

    private var mine: [Approval] {
        guard thread.closed == nil else { return [] }
        let list = all.isEmpty ? [thread] : all
        let byThread = OrgThreadApprovalsModel.byThread(list, approvals: center.pending) { id in
            tasks.tasks.first { $0.id == id }?.parentTaskId
        }
        return byThread[thread.id] ?? []
    }

    var body: some View {
        let list = mine
        if !list.isEmpty {
            // No container of its own around the rows: a lone row's container (its id) folded into it.
            VStack(alignment: .leading, spacing: 8) {
                ForEach(list) { a in row(a) }
            }
        }
    }

    private func row(_ a: Approval) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Label("Approve?", systemImage: "checkmark.shield")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.tint)
                Spacer(minLength: 0)
                if a.untilBack == true {
                    Text("Waits for you").font(.caption).foregroundStyle(.secondary)
                }
            }
            // The request's line is the link to the whole of it: the sheet, with Approve there too.
            Button { Task { await center.open(id: a.id) } } label: {
                Text(a.lead.text)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.tint)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens the whole request")
            .accessibilityIdentifier("org.thread.approval.open")
            // Under it, whole, as the sheet and the web's card have them: the asker's why, or the
            // request's own line under Walnut's summary, and the request in words (2026-11-14, the
            // user: "summayr一直都显示不需要点detail").
            ForEach(Array(a.underLead.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("org.thread.approval.under")
            }
            Text(a.requesterLine)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            if let why = failed[a.id] {
                Text(why).font(.caption).foregroundStyle(Theme.needsText).accessibilityIdentifier("org.thread.approval.error")
            }
            HStack(spacing: 10) {
                Button(role: .destructive) { answer(a, "deny") } label: {
                    Text(working[a.id] == "deny" ? "Denying\u{2026}" : "Deny").lineLimit(1)
                }
                .buttonStyle(.walnut(.destructive, size: .small))
                .accessibilityIdentifier("org.thread.approval.deny")
                Button { answer(a, "approve") } label: {
                    Text(working[a.id] == "approve" ? "Approving\u{2026}" : "Approve").lineLimit(1)
                }
                .buttonStyle(.walnut(.primary, size: .small))
                .accessibilityIdentifier("org.thread.approval.approve")
            }
            .disabled(working[a.id] != nil)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        // A plain tinted box, no coloured bar down one side (the web's no-side-bars rule): its
        // "Approve?" label in the tint says what it is.
        .background(Color(uiColor: .tertiarySystemGroupedBackground), in: Theme.Radius.shape(Theme.Radius.md))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.approval.\(a.id)")
    }

    private func answer(_ a: Approval, _ decision: String) {
        working[a.id] = decision
        failed[a.id] = nil
        Task {
            do {
                _ = try await center.answer(a, decision: decision)
            } catch {
                failed[a.id] = "Not answered: \(error.localizedDescription)"
                await center.refresh()
            }
            working[a.id] = nil
        }
    }
}
