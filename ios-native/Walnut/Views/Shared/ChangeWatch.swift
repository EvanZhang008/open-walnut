import SwiftUI

extension View {
    /// `.onChange(of:)` for a value of a store that the page itself does not show. Read in the page's own body,
    /// each change of it draws the whole page again: with a long Threads list on it that is a long frame, also
    /// when nothing on the page is different. Here `value` is read in a view of its own.
    func onChange<Value: Equatable>(beside value: @escaping @MainActor () -> Value, initial: Bool = false,
                                    _ action: @escaping @MainActor (Value, Value) -> Void) -> some View {
        background { ChangeWatch(value: value, initial: initial, action: action) }
    }

    /// `drag` beside whatever scrolls or is tapped under it. `over` runs when its touch is over, also of a drag the
    /// system took away, which never ends. That the touch is down is known here alone: every drag on the page
    /// is one, and as the page's own state it drew the page twice in each scroll.
    func simultaneousDrag(_ drag: some Gesture, over: @escaping @MainActor () -> Void) -> some View {
        modifier(DragBeside(drag: drag, over: over))
    }
}

/// A part of a page that follows a store the rest of the page does not show: what `content` reads draws this alone.
struct DrawnApart<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View { content() }
}

private struct ChangeWatch<Value: Equatable>: View {
    let value: @MainActor () -> Value
    let initial: Bool
    let action: @MainActor (Value, Value) -> Void

    var body: some View {
        Color.clear
            .onChange(of: value(), initial: initial) { action($0, $1) }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct DragBeside<Drag: Gesture>: ViewModifier {
    let drag: Drag
    let over: @MainActor () -> Void
    @GestureState private var down = false

    func body(content: Content) -> some View {
        content
            .simultaneousGesture(drag.updating($down) { _, down, _ in down = true })
            .onChange(of: down) { _, down in if !down { over() } }
    }
}
