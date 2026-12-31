import Foundation
import Observation

/// Words of his that Walnut, back, did not take, and that have no field to go back to now: it holds what he began on something
/// else, or a picture of theirs could not be written. They stay the kept write they were (`KeptWrites.Write.back`), with what
/// they were for and their pictures, and stand on their card by themselves till he puts them back or removes them.
@Observable
@MainActor
final class KeptBacks {
    static let shared = KeptBacks()
    private(set) var all: [KeptWrites.Write] = []
    /// The pictures of each that this run alone has: the disk did not take it.
    @ObservationIgnored private var here: [String: [ImagePayload]] = [:]
    /// Those on their way to a field.
    @ObservationIgnored private var going: Set<String> = []

    func on(node: String, thread: String) -> [KeptWrites.Write] { all.filter { $0.node == node && $0.thread == thread } }

    func stands(_ w: KeptWrites.Write, pictures: [ImagePayload]) {
        if !KeptWrites.backs().contains(where: { $0.id == w.id }) { here[w.id] = pictures }
        all = all.filter { $0.id != w.id } + [w]
    }
    /// What an ended run left, too.
    func read() {
        let disk = KeptWrites.backs(), now = disk + all.filter { w in here[w.id] != nil && !disk.contains { $0.id == w.id } }
        if now != all { all = now }
    }
    func pictures(of w: KeptWrites.Write) async -> [ImagePayload]? {
        if let here = here[w.id] { return here }
        return await KeptWrites.pictures(w)
    }
    /// `put` has them in a field when it says so: only then do they leave this place.
    func puts(_ w: KeptWrites.Write, _ put: () async -> Bool) async {
        guard all.contains(where: { $0.id == w.id }), going.insert(w.id).inserted else { return }
        defer { going.remove(w.id) }
        if await put() { remove(w.id) }
    }
    func remove(_ id: String) {
        all.removeAll { $0.id == id }
        here[id] = nil
        KeptWrites.drop(id)
    }
    /// The run ended, or this phone was unpaired.
    func clear() {
        all = []
        here = [:]
        going = []
    }
}
