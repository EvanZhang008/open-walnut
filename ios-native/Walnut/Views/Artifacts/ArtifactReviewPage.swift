import SwiftUI

/// One review: where it is, who made it, in which thread, and its link.
struct ArtifactReviewPage: View {
    let row: ArtifactRow
    let known: Bool
    let threads: [ArtifactThread]
    let onTask: (ArtifactRow.By) -> Void
    let onThread: (ArtifactThread) -> Void

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text(row.title ?? row.name).font(.headline).accessibilityIdentifier("artifact.review.title")
                    if let s = row.status { ArtifactStatus(status: s).accessibilityIdentifier("artifact.review.status") }
                }
            }
            Section {
                ArtifactFact(label: "Made by", lines: made)
                if row.how == .linked, row.by != nil || row.byUser {
                    ArtifactFact(label: "Linked by", lines: [row.by.map(line) ?? .init(id: "you", title: "You", at: row.at)])
                }
                if !threads.isEmpty {
                    ArtifactFact(label: threads.count == 1 ? "Thread" : "Threads", lines: threads.map { t in .init(id: t.id, title: t.title) { onThread(t) } })
                }
            }
            Section {
                ArtifactOpenKey(target: row.target) {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Open \(row.name)").font(.subheadline.weight(.medium)).foregroundStyle(Theme.tint)
                            Text(row.target).font(.footnote).foregroundStyle(Theme.secondaryOnCard)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "arrow.up.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.tint).accessibilityHidden(true)
                    }
                    .multilineTextAlignment(.leading)
                }
                .accessibilityAddTraits(.isLink)
                .accessibilityIdentifier("artifact.review.open")
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(row.name)
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("artifact.review")
    }

    /// Only the record names a maker; before the server answered there is none to read, so it says nothing.
    private var made: [ArtifactFact.Line] {
        if row.how == .made, let by = row.by { return [line(by)] }
        return [.init(id: "none", title: known ? ArtifactRow.noMaker : " ")]
    }
    private func line(_ by: ArtifactRow.By) -> ArtifactFact.Line { .init(id: by.id, title: by.title, at: row.at) { onTask(by) } }
}

/// "Made by" over who did; each name that leads somewhere is a key. On a review's page and in a search's answer.
struct ArtifactFact: View {
    struct Line: Identifiable {
        let id: String
        let title: String
        var at: String? = nil
        var open: (() -> Void)? = nil
    }
    let label: String
    let lines: [Line]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.footnote).foregroundStyle(Theme.secondaryOnCard)
            ForEach(lines) { line in
                if let open = line.open {
                    Button(action: open) { words(line, tinted: true).walnutTouchTarget(.gaps(vertical: 8)) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("artifact.fact.\(line.id)")
                } else {
                    words(line, tinted: false)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    private func words(_ line: Line, tinted: Bool) -> some View {
        (Text(line.title).foregroundStyle(tinted ? AnyShapeStyle(Theme.tint) : AnyShapeStyle(.primary))
            + Text(ArtifactRow.day(line.at).map { " \u{00B7} \($0)" } ?? "").foregroundStyle(Theme.secondaryOnCard))
            .font(.subheadline)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
    }
}
