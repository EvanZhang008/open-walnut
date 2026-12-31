import SwiftUI

/// The Threads list as it was last worked out, kept while it moves under a finger. Working it out takes the
/// main thread for several frames, and many things ask for it: a read, the answer to an Acknowledge or a reply,
/// the clock's minute, the greyed cards leaving. Each came as one long frame when it fell into a scroll. So
/// they wait here, all in one place whatever asks, and the list takes them together once it stands still.
/// A press of his own shows at once.
@MainActor
final class OrgListRest {
    /// A list held in the hand longer than this takes the news all the same.
    static let longest: TimeInterval = 8

    private var last: Any?
    private var draws = 0
    private var gone = false
    private var presses = 0
    private var waitsFrom: CFTimeInterval?
    private var waiting: Task<Void, Never>?
    /// The last one worked out is a whole list he sees: only such a one is kept.
    var stands = false
    private let moving: @MainActor () -> Bool

    init(moving: @escaping @MainActor () -> Bool = { OrgHisScroll.isOn }) { self.moving = moving }

    /// The list: `make`'s, or while it moves the one made last. `again` asks for this once more when it stands still.
    /// `keeps` false: a card he asked for (a push, a link) is still to be shown, which waits for nothing.
    func list<V: View>(keeps: Bool = true, again: @escaping @MainActor () -> Void, _ make: () -> V) -> EquatableView<OrgKeptList<V>> {
        if keeps, stands, presses == OrgHisScroll.presses, waitsMore, moving(), let last = last as? OrgKeptList<V> {
            if waitsFrom == nil { waitsFrom = CACurrentMediaTime() }
            if waiting == nil {
                waiting = Task { [weak self] in
                    while let self, waitsMore, moving() { try? await Task.sleep(for: .milliseconds(50)) }
                    guard let self else { return }
                    waiting = nil
                    if waitsFrom != nil { again() }
                }
            }
            return last.equatable()
        }
        waitsFrom = nil
        presses = OrgHisScroll.presses
        draws += 1
        let made = OrgKeptList(draw: draws, list: make())
        last = gone ? nil : made
        return made.equatable()
    }

    /// Off the screen it keeps nothing: the kept list holds the page that holds this.
    func shown(_ on: Bool) {
        gone = !on
        if gone { last = nil }
    }

    private var waitsMore: Bool { waitsFrom.map { CACurrentMediaTime() - $0 < Self.longest } ?? true }

    /// Returns once no list moves under his finger, or it was held for `longest`.
    static func stillness() async {
        let from = CACurrentMediaTime()
        while OrgHisScroll.isOn, !Task.isCancelled, CACurrentMediaTime() - from < longest {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }
}

/// One working out of the list. The same one again costs nothing: without this SwiftUI went through every text
/// of every card once more, though each was as before.
struct OrgKeptList<List: View>: View, Equatable {
    let draw: Int
    let list: List

    var body: some View { list }

    nonisolated static func == (a: Self, b: Self) -> Bool { a.draw == b.draw }
}
