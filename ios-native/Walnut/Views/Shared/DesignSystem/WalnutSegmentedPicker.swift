import SwiftUI

/// The app's segmented switch (Chats | Org, Threads | Tasks | Brief, Local | <service>, ...): SwiftUI's
/// own segmented `Picker`, which keeps a 44 pt touch (standard.md "Sizes", iOS column).
///
/// The system control draws about 32 pt tall (31 on iOS 26) and takes taps only inside that; no hit
/// shape reaches into it (2026-12-01: the phone's seven segmented switches, a tap 4 pt below Tasks on
/// the Org page did nothing). So a clear layer behind it reaches past the drawing by its touch reach
/// (`WalnutTouchTarget.reach`, within the row's `walnutTouchRoom`): a tap on the drawing still goes to
/// the system control in front, and a tap in the band above or below lands on the layer, which picks
/// the segment under it. The control itself is untouched: its font follows Dynamic Type, it animates
/// and reads to VoiceOver and XCUITest as before.
///
/// Its words never cut (standard.md: "The words that tell one item from another never cut"): the
/// system control gives every segment the widest one's width and truncates when they do not all
/// fit, so the switch is drawn only where its whole width fits (`ViewThatFits`, which measures it
/// unconstrained). Where it does not (six Permission Modes on a phone, any switch at the largest
/// text sizes), it collapses to one full-width key naming the value shown, whose menu lists them
/// all: the Org page's look for its own bar at large type. 2026-12-01: "Don't…" and "Acce…" on the
/// New Session sheet.
struct WalnutSegmentedPicker<Value: Hashable>: View {
    let title: String
    @Binding var selection: Value
    let items: [(value: Value, label: String)]
    let identifier: String?
    /// Draws at its own width instead of the width it is offered (a switch beside a label).
    let compact: Bool

    @Environment(\.walnutTouchRoom) private var room
    @Environment(\.isEnabled) private var enabled
    @State private var drawn = CGSize(width: 320, height: 32)

    init(_ title: String, selection: Binding<Value>, items: [(Value, String)], identifier: String? = nil,
         compact: Bool = false) {
        self.title = title
        self._selection = selection
        self.items = items.map { (value: $0.0, label: $0.1) }
        self.identifier = identifier
        self.compact = compact
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            segmented
            collapsed
        }
        // Beside a Spacer an HStack offers a compact switch only its share of the row; measured
        // first, it gets the room it needs and collapses only when the row cannot give it.
        .layoutPriority(compact ? 1 : 0)
    }

    private var segmented: some View {
        // A segmented switch is wider than a finger: it reaches only up and down.
        let reach = WalnutTouchTarget.reach(for: CGSize(width: WalnutTouchTarget.minimum, height: drawn.height), room: room)
        return named(Picker(title, selection: $selection) {
            ForEach(items.indices, id: \.self) { i in Text(items[i].label).tag(items[i].value) }
        }
        .pickerStyle(.segmented)
        .fixedSize(horizontal: compact, vertical: false))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { drawn = $0 }
        .background {
            Color.clear
                .padding(EdgeInsets(top: -reach.top, leading: 0, bottom: -reach.bottom, trailing: 0))
                .contentShape(Rectangle())
                .onTapGesture(coordinateSpace: .local) { point in
                    guard enabled, let index = Self.segment(atX: point.x, width: drawn.width, count: items.count),
                          items[index].value != selection else { return }
                    selection = items[index].value
                }
                .accessibilityHidden(true)
        }
    }

    /// The switch that did not fit: one key naming the value shown (its words wrap, never cut),
    /// whose menu holds every value with a check by the one picked. It keeps the switch's
    /// identifier, so a test finds the one control either way (a button, not a segmented control).
    private var collapsed: some View {
        let shown = items.first { $0.value == selection }?.label ?? title
        return named(Menu {
            Picker(title, selection: $selection) {
                ForEach(items.indices, id: \.self) { i in Text(items[i].label).tag(items[i].value) }
            }
        } label: {
            HStack(spacing: 8) {
                Text(shown).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                if !compact { Spacer(minLength: 0) }
                Image(systemName: "chevron.up.chevron.down").font(.footnote).accessibilityHidden(true)
            }
            .font(.body.weight(.medium))
            .foregroundStyle(.primary)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: WalnutTouchTarget.minimum)
            .background(Color(uiColor: .tertiarySystemFill).opacity(0.6), in: WalnutButtonStyle.optionShape)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title): \(shown)"))
    }

    @ViewBuilder
    private func named(_ picker: some View) -> some View {
        if let identifier { picker.accessibilityIdentifier(identifier) } else { picker }
    }

    /// The segment under `x` (from the leading edge, in points) of a switch `width` wide with `count`
    /// segments of even width (the system control's default), or nil off it.
    static func segment(atX x: CGFloat, width: CGFloat, count: Int) -> Int? {
        guard count > 0, width > 0, x >= 0, x <= width else { return nil }
        return min(count - 1, Int(x / (width / CGFloat(count))))
    }
}
