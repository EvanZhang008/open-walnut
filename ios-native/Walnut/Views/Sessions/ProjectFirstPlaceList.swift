import SwiftUI

/// The places used before, on the new-task sheet's page right over the Where block (experiment
/// `project_first_start`), the web's DraftRecentList as the phone draws it:
///
///   [Recent | Most used]                              (Browse folders)
///   [⑂]  Pebble                                                [Mac]
///        Auto · New worktree                          2 minutes ago
///   [▭]  notes                                                 [Mac]
///        ~/notes                                          yesterday
///   …always five rows high; Most used says the starts instead of the time
///
/// The list shows at least 5 places, laid out cleanly, and offers a most-used order as well as the
/// recent one. A project's row names the place its pick restores, a folder's row that folder; one row
/// at most reads picked (`ProjectFirstDraft.placeRows`). Recent / Most used is one kept choice
/// (`ProjectFirst.PlaceOrder`) the Where sheet's folders follow too; Browse folders opens it.
struct ProjectFirstPlaceList: View {
    let rows: [ProjectFirst.PlaceRow]
    @Binding var order: ProjectFirst.PlaceOrder
    let onPick: (ProjectFirst.RecentPlace) -> Void
    let onBrowse: () -> Void

    /// A row of two lines: a finger's 44 pt and room to breathe.
    static let rowHeight: CGFloat = 52

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.sm) {
            // One row while both fit at their own width; at the accessibility sizes the button
            // takes its own line, where it broke "Browse folders" mid-word in a narrow column
            // beside the switch (largest-type run, 2026-12-04).
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.Space.md) {
                    orderSwitch
                    Spacer(minLength: 0)
                    browseButton
                }
                // Wide enough apart that a tap in the switch's reach under its drawing (6.5 pt)
                // lies nearer the switch than the button: at 8 pt a tap 4 pt under Most used was
                // halfway between and opened Browse folders (largest-type run, 2026-12-04).
                VStack(alignment: .leading, spacing: Theme.Space.lg) {
                    orderSwitch
                    browseButton
                }
            }
            VStack(spacing: 0) {
                ForEach(rows) { row in
                    Button { onPick(row.place) } label: { rowView(row) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(row.accessibilityLabel)
                        .accessibilityAddTraits(row.picked ? [.isSelected] : [])
                        .accessibilityIdentifier("newTask.place")
                }
            }
            // Always five rows high: an order with fewer places moves nothing under it.
            .frame(minHeight: Self.rowHeight * CGFloat(ProjectFirst.placeRowCount), alignment: .top)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("newTask.places")
        }
    }

    private var orderSwitch: some View {
        ProjectFirstPlaceOrderSwitch(order: $order, identifier: "newTask.placeOrder")
    }

    private var browseButton: some View {
        Button("Browse folders", action: onBrowse)
            .buttonStyle(.walnut(.secondary, size: .small))
            .accessibilityIdentifier("newTask.browseFolders")
            .accessibilityHint("Every folder on every host")
    }

    private func rowView(_ row: ProjectFirst.PlaceRow) -> some View {
        HStack(spacing: Theme.Space.md) {
            Image(systemName: row.icon)
                .font(Theme.Glyph.md.font(.medium))
                .foregroundStyle(.secondary)
                .frame(width: 32, height: 32)
                .background(Color(.tertiarySystemFill), in: Theme.Radius.shape(Theme.Radius.sm))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                // The name is read whole (it wraps); only the path, metadata, is cut, at its head.
                Text(row.name)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(row.line)
                    .font(Theme.TextSize.sm.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .trailing, spacing: Theme.Space.xxs) {
                WalnutBadge(text: row.hostLabel)
                Text(row.meta)
                    .font(Theme.TextSize.xs)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, Theme.Space.sm)
        .padding(.vertical, Theme.Space.xs)
        .frame(minHeight: Self.rowHeight)
        // The place in use: the picked row's soft fill, as the Where sheet marks Auto.
        .background(row.picked ? Theme.tintSoft : Color.clear, in: Theme.Radius.shape(Theme.Radius.sm))
        .contentShape(Theme.Radius.shape(Theme.Radius.sm))
    }
}

/// Recent / Most used: the one switch of the sheet's list and the Where sheet's folders.
struct ProjectFirstPlaceOrderSwitch: View {
    @Binding var order: ProjectFirst.PlaceOrder
    let identifier: String

    var body: some View {
        WalnutSegmentedPicker("Which places", selection: $order,
                              items: ProjectFirst.PlaceOrder.allCases.map { ($0, $0.title) }, identifier: identifier,
                              compact: true)
    }
}
