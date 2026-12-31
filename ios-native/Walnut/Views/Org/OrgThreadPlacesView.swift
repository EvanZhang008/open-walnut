import SwiftUI

/// The Filter key over a node's Threads (`OrgThreadPlaces`): it says what he chose, and its x shows everything again.
/// A tap opens the places in a sheet, level by level.
struct OrgThreadPlacesKey: View {
    let places: OrgThreadPlaces.Now
    let onChoose: (OrgThreadPlaces.Choice) -> Void
    @State private var open = false

    var body: some View {
        let choice = places.choice, words = OrgThreadPlaces.words(places.tree, choice)
        let chosen = choice.picks || OrgThreadPlaces.hiddenCount(places.tree, choice) > 0
        HStack(spacing: 4) {
            Button { open = true } label: {
                Label(words, systemImage: "line.3.horizontal.decrease").truncationMode(.tail)
            }
            .buttonStyle(.walnutChip(selected: chosen))
            .accessibilityLabel(chosen ? "Filter: \(words)" : "Filter")
            .accessibilityIdentifier("org.threads.places")
            if chosen {
                Button {
                    var c = choice
                    if c.picks { c.only = nil; c.kind = .all } else { c = .none }
                    onChoose(c)
                } label: { Image(systemName: "xmark") }
                    .buttonStyle(.walnutChip(selected: false))
                    .accessibilityLabel(choice.picks ? "Show every place again" : "Show what is hidden")
                    .accessibilityIdentifier("org.threads.places.clear")
            }
        }
        .panel(isPresented: $open) { OrgThreadPlacesSheet(model: places, onChoose: onChoose) }
    }
}

/// The places in a sheet: a name shows only its threads, "Hide some" turns the names into ticks. Only the first level
/// shows until he opens one.
struct OrgThreadPlacesSheet: View {
    let model: OrgThreadPlaces.Now
    let onChoose: (OrgThreadPlaces.Choice) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var ticks = false
    @State private var open: Set<String> = []

    private struct Row: Identifiable { let place: OrgThreadPlaces.Place; let depth: Int; var id: String { place.id } }

    private var rows: [Row] {
        func level(_ places: [OrgThreadPlaces.Place], _ depth: Int) -> [Row] {
            places.flatMap { p -> [Row] in
                // At rest a place he hid is out of the list, but for the one he looks at or into.
                if !ticks, OrgThreadPlaces.tick(p, hidden: model.choice.hidden) == .none, !(model.choice.only.map { OrgThreadPlaces.covers(p.id, $0) } ?? false) { return [] }
                return [Row(place: p, depth: depth)] + (open.contains(p.id) && OrgThreadPlaces.opens(p) ? level(p.kids, depth + 1) : [])
            }
        }
        return level(model.tree, 0)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    nameRow("All", count: model.total, picked: !model.choice.picks, id: "all") { choose { $0.only = nil; $0.kind = .all } }
                    if model.viewer != .main {
                        nameRow("To decide", count: model.decide, picked: model.choice.kind == .decide, id: "decide") { choose { $0.kind = $0.kind == .decide ? .all : .decide } }
                        nameRow("To read", count: model.read, picked: model.choice.kind == .read, id: "read") { choose { $0.kind = $0.kind == .read ? .all : .read } }
                    }
                }
                Section {
                    ForEach(rows) { row($0) }
                } header: {
                    HStack {
                        Text(ticks ? "Untick what you do not want" : model.viewer == .main ? "By VP" : model.viewer == .lead ? BoardGrouping.project.label : "By task")
                        Spacer()
                        if !ticks {
                            Button(hidden > 0 ? "\(hidden) hidden" : "Hide some") { ticks = true }
                                .buttonStyle(.walnut(.tool))
                                .accessibilityIdentifier("org.threads.places.ticks")
                        }
                    }
                    .textCase(nil)
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Filter")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    // While he ticks, it takes him back to the names.
                    Button("Done") { if ticks { ticks = false } else { dismiss() } }.accessibilityIdentifier("org.threads.places.done")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear {
            // The place he looks at is in sight: what holds it is open.
            guard let only = model.choice.only else { return }
            var at = ""
            for part in only.split(separator: "/").dropLast() { at += (at.isEmpty ? "" : "/") + part; open.insert(at) }
        }
    }

    private var hidden: Int { OrgThreadPlaces.hiddenCount(model.tree, model.choice) }

    private func choose(_ change: (inout OrgThreadPlaces.Choice) -> Void) {
        var c = model.choice
        change(&c)
        onChoose(c)
    }

    @ViewBuilder
    private func row(_ r: Row) -> some View {
        let p = r.place, tick = OrgThreadPlaces.tick(p, hidden: model.choice.hidden), picked = model.choice.only == p.id
        HStack(spacing: 0) {
            if OrgThreadPlaces.opens(p) {
                Button { if open.contains(p.id) { open.remove(p.id) } else { open.insert(p.id) } } label: {
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        .rotationEffect(.degrees(open.contains(p.id) ? 90 : 0))
                        .frame(width: 32, height: 32)
                        .walnutTouchTarget()
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(open.contains(p.id) ? "Fold" : "Open") \(p.label)")
                .accessibilityIdentifier("org.threads.places.open.\(p.id)")
            } else {
                Color.clear.frame(width: 32, height: 1)
            }
            if ticks {
                Button { onChoose(OrgThreadPlaces.ticked(model.choice, model.tree, p.id)) } label: {
                    HStack(spacing: 10) {
                        Image(systemName: tick == .all ? "checkmark.square.fill" : tick == .some ? "minus.square.fill" : "square")
                            .foregroundStyle(tick == .none ? Color.secondary : Theme.tint)
                        words(p.label, count: p.count, picked: false, quiet: tick == .none)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(said(p.label, p.count))
                .accessibilityValue(tick == .all ? "Shown" : tick == .some ? "Some shown" : "Hidden")
                .accessibilityIdentifier("org.threads.places.tick.\(p.id)")
            } else {
                Button {
                    if !picked, OrgThreadPlaces.opens(p) { open.insert(p.id) }
                    choose { $0.only = picked ? nil : p.id }
                } label: { words(p.label, count: p.count, picked: picked) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(said(p.label, p.count))
                    .accessibilityAddTraits(picked ? .isSelected : [])
                    .accessibilityIdentifier("org.threads.places.pick.\(p.id)")
            }
        }
        .padding(.leading, CGFloat(r.depth) * 16)
        .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 16))
        .listRowBackground(picked && !ticks ? Theme.tintSoft : nil)
    }

    private func nameRow(_ label: String, count: Int, picked: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { words(label, count: count, picked: picked) }
            .buttonStyle(.plain)
            .accessibilityLabel(said(label, count))
            .accessibilityAddTraits(picked ? .isSelected : [])
            .accessibilityIdentifier("org.threads.places.\(id)")
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowBackground(picked ? Theme.tintSoft : nil)
    }

    private func said(_ label: String, _ count: Int) -> String { count > 0 ? "\(label), \(count) need you" : label }

    private func words(_ label: String, count: Int, picked: Bool, quiet: Bool = false) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.subheadline.weight(picked ? .medium : .regular))
                .foregroundStyle(picked ? Theme.tint : quiet ? Color.secondary : Color.primary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if count > 0 { Text("\(count)").font(.footnote).monospacedDigit().foregroundStyle(.secondary) }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}
