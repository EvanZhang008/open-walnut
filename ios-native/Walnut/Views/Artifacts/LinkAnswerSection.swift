import SwiftUI

/// What a search that is one link says before its rows (experiment `artifacts_shown`; the web's LinkAnswer.tsx): which task made
/// it, by the record alone, the threads that work is in, and apart from them the tasks that changed it or only hold it.
/// It stands from the first key on, its maker blank till the server answered, so the answer pushes no row aside.
struct LinkAnswerSection: View {
    let query: String
    let search: GlobalSearchModel
    let onTask: (GlobalSearchResult) -> Void

    var body: some View {
        switch LinkAnswer.of(query, answer: search.answer(for: query), searching: search.searching, failed: search.failed) {
        case .none:
            EmptyView()
        case .asking:
            Section { name(query, icon: nil); ArtifactFact(label: "Made by", lines: [.init(id: "asking", title: " ")]) }
        case .failed:
            Section { name(query, icon: nil); ArtifactFact(label: "Made by", lines: [.init(id: "failed", title: "Couldn't look it up just now")]) }
        case .noRecord:
            Section { name(query, icon: nil); ArtifactFact(label: "Made by", lines: [.init(id: "none", title: ArtifactRow.noMaker)]) }
        case .found(let links):
            ForEach(links) { link in Section { found(link) } }
        }
    }

    @ViewBuilder
    private func found(_ link: LinkFound) -> some View {
        let row = ArtifactRow(target: link.target, group: LinkAnswer.group(link.kind), name: LinkAnswer.label(link.target))
        ArtifactOpenKey(target: link.target) { name(row.name, icon: TaskTagPills.icon(row.group.rawValue)) }
            .accessibilityHint("Opens the link")
            .modifier(ArtifactFileOpening(row: row, holder: link.madeBy?.id ?? ""))
        ArtifactFact(label: "Made by", lines: link.madeBy.map { [line($0)] } ?? [.init(id: "none", title: ArtifactRow.noMaker)])
        if let also = link.alsoChangedBy, !also.isEmpty { ArtifactFact(label: "Also changed by", lines: also.map(line)) }
        if let threads = link.threads, !threads.isEmpty {
            ArtifactFact(label: threads.count == 1 ? "Thread" : "Threads", lines: threads.map { t in
                .init(id: t.id, title: t.title) { ThreadDeepLink.openThread(taskId: t.node, threadId: t.id, title: t.title) }
            })
        }
        if let on = link.linkedOn, !on.isEmpty { ArtifactFact(label: "Linked on", lines: on.map(line)) }
    }

    private func name(_ words: String, icon: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icon ?? TaskTagPills.icon("link")).font(.caption.weight(.bold)).foregroundStyle(Theme.secondaryOnCard).accessibilityHidden(true)
            Text(words).font(.subheadline.weight(.semibold)).accessibilityIdentifier("search.link.name")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func line(_ h: LinkFound.Holder) -> ArtifactFact.Line {
        .init(id: h.id, title: h.title, at: h.at) { onTask(GlobalSearchResult(type: "task", resultId: h.id, title: h.title, snippet: nil, score: nil)) }
    }
}

/// How a search for one link stands, and how the phone names a link the search answers with. Pure.
enum LinkAnswer: Equatable {
    /// The query is no link, or the server answers none.
    case none
    case asking, failed, noRecord
    case found([LinkFound])

    static func of(_ query: String, answer: GlobalSearchResponse?, searching: Bool, failed: Bool) -> LinkAnswer {
        if let links = answer?.links?.filter({ !$0.target.isEmpty }) {
            return !links.isEmpty ? .found(links) : namesALink(query) ? .noRecord : .none
        }
        guard answer == nil, namesALink(query) else { return .none }
        return failed ? .failed : searching ? .asking : .none
    }

    /// A URL, or a number only a link has (`CR-1000001`, `app#12`): worth saying that nothing is on record for it. A word such
    /// as `gpt-5` is a search as any other.
    static func namesALink(_ query: String) -> Bool {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
            .range(of: #"^(?:https?://\S+|[Cc][Rr]-\d{3,}|[A-Z][A-Z0-9]*-\d{3,}|[\w./-]+#\d+)$"#, options: .regularExpression) != nil
    }

    /// The tasks it names: they are not listed once more under it.
    static func tasks(_ answer: GlobalSearchResponse?) -> Set<String> { Set((answer?.links ?? []).flatMap(\.holders).map(\.id)) }

    /// The kind of thing a link's key says it is (server link-tags.ts linkKindGroup).
    static func group(_ kind: String) -> ArtifactRow.Group {
        switch kind {
        case "pr", "mr", "cr", "review", "code-review", "diff", "commit", "change": .review
        case "ticket", "issue", "incident", "bug", "sim", "task": .ticket
        case "thread", "chat", "slack", "message", "email", "mail": .thread
        case "link", "url", "site", "page", "dashboard": .link
        default: .doc
        }
    }

    /// `app#12` for a pull request or an issue, a tracker's or a review's number, else the last part of the path, else the host.
    static func label(_ target: String) -> String {
        let url = URL(string: target), web = target.lowercased().hasPrefix("http")
        let parts = (web ? url?.path ?? "" : target).split(separator: "/").map(String.init)
        for i in parts.indices.dropFirst().dropLast() where ["pull", "pulls", "issues", "merge_requests"].contains(parts[i]) && parts[i + 1].allSatisfy(\.isNumber) {
            let repo = parts[i - 1] == "-" && i > 1 ? parts[i - 2] : parts[i - 1]
            return "\(repo)#\(parts[i + 1])"
        }
        if web, let id = parts.last(where: { $0.range(of: #"^[A-Za-z][A-Za-z0-9]*-\d+$"#, options: .regularExpression) != nil }) { return id }
        return parts.last { !["edit", "view", "preview", "files", "comments"].contains($0.lowercased()) } ?? url?.host() ?? target
    }
}
