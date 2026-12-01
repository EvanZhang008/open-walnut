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
struct WalnutSegmentedPicker<Value: Hashable>: View {
    let title: String
    @Binding var selection: Value
    let items: [(value: Value, label: String)]
    let identifier: String?

    @Environment(\.walnutTouchRoom) private var room
    @Environment(\.isEnabled) private var enabled
    @State private var drawn = CGSize(width: 320, height: 32)

    init(_ title: String, selection: Binding<Value>, items: [(Value, String)], identifier: String? = nil) {
        self.title = title
        self._selection = selection
        self.items = items.map { (value: $0.0, label: $0.1) }
        self.identifier = identifier
    }

    var body: some View {
        // A segmented switch is wider than a finger: it reaches only up and down.
        let reach = WalnutTouchTarget.reach(for: CGSize(width: WalnutTouchTarget.minimum, height: drawn.height), room: room)
        named(Picker(title, selection: $selection) {
            ForEach(items.indices, id: \.self) { i in Text(items[i].label).tag(items[i].value) }
        }
        .pickerStyle(.segmented))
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
