import Foundation
import Observation

/// One row a view names by id, watched on its own: a view that reads `row` redraws when THAT row
/// changes, never when another row of the list does.
@Observable
@MainActor
final class WatchedRow<Row: Equatable> {
    fileprivate(set) var row: Row?
    fileprivate init(_ row: Row?) { self.row = row }
}

/// The rows of a store's list that views look up by id (`TasksStore.taskRows`, `sessionRows`).
///
/// 2026-12-17: a view that finds a row with `store.tasks.first { $0.id == id }` reads the whole
/// list, so every change to any of its 825 tasks (a busy account's feed brings about 40 a minute)
/// redrew every thread card on the Threads page, each card measuring its reply fields again: the
/// page lagged while he scrolled and typed. Looking a row up here reads only that row's watch.
///
/// It keeps no copy of the list (a second reference would make each in-place edit of the store's
/// array copy all of it): `update` walks the list the store just wrote, and a watch made for an id
/// seen the first time takes its row from `source`, the store's list (that one read, in the draw
/// that made the watch, is the only time a view reads the whole list).
@MainActor
final class RowWatches<Row: Equatable> {
    private let id: (Row) -> String
    private var watches: [String: WatchedRow<Row>] = [:]
    /// The store's list as it is now (set by the store once it exists).
    var source: () -> [Row] = { [] }

    init(id: @escaping (Row) -> String) { self.id = id }

    /// The list as the store holds it now; only the watches whose row changed are written.
    func update(_ list: [Row]) {
        guard !watches.isEmpty else { return }
        var seen = Set<String>()
        seen.reserveCapacity(watches.count)
        for row in list {
            let key = id(row)
            guard let watch = watches[key], seen.insert(key).inserted else { continue }
            if watch.row != row { watch.row = row }
        }
        for (key, watch) in watches where !seen.contains(key) && watch.row != nil { watch.row = nil }
    }

    /// The row with this id, as a view reads it: only this row's changes redraw that view.
    func row(_ key: String) -> Row? { watch(key).row }

    func watch(_ key: String) -> WatchedRow<Row> {
        if let watch = watches[key] { return watch }
        let watch = WatchedRow<Row>(source().first { id($0) == key })
        watches[key] = watch
        return watch
    }

    /// How many rows are watched (tests).
    var watchedCount: Int { watches.count }
}
