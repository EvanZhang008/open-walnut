import SwiftUI

/// Who a share can go to: the CEO first, then every VP, then the open tasks, as Walnut's quick
/// bar lists them; words in the search field find any other task.
struct ShareRecipientList: View {
    let model: ShareComposerModel
    let pick: (ShareRecipient) -> Void

    @State private var query = ""
    @State private var found: [ShareRecipient] = []

    private var shown: [ShareRecipient] {
        let words = query.trimmingCharacters(in: .whitespaces).lowercased()
        let listed = [ShareRecipient.ceo] + model.people
        guard !words.isEmpty else { return listed }
        let local = listed.filter { $0.displayName.lowercased().contains(words) || $0.project.lowercased().contains(words) }
        var seen = Set(local.map(\.id))
        return local + found.filter { seen.insert($0.id).inserted }
    }

    var body: some View {
        List {
            if let note = model.peopleNote {
                Text(note).font(.footnote).foregroundStyle(Theme.secondaryOnCard)
                    .accessibilityIdentifier("share.picker.note")
            }
            ForEach(shown) { person in
                Button { pick(person) } label: { row(person) }
                    .accessibilityIdentifier("share.picker.row.\(person.id)")
            }
        }
        .navigationTitle("Send to")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search")
        .task(id: query) {
            let words = query
            guard !words.trimmingCharacters(in: .whitespaces).isEmpty else { found = []; return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            let hits = await model.search(words)
            if query == words { found = hits }
        }
        .refreshable { await model.refreshPeople() }
    }

    private func row(_ person: ShareRecipient) -> some View {
        HStack(spacing: Theme.Space.md) {
            RecipientMark(kind: person.kind)
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(person.displayName).foregroundStyle(.primary)
                if person.kind == .task, !person.project.isEmpty {
                    Text(person.project).font(.footnote).foregroundStyle(Theme.secondaryOnCard)
                }
            }
            Spacer(minLength: Theme.Space.sm)
            if person.id == model.recipient.id {
                Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.tint)
                    .accessibilityLabel("Chosen")
            }
        }
        .contentShape(Rectangle())
    }
}
