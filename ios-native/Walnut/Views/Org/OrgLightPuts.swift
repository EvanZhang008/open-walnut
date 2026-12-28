import Foundation

/// His Snoozes of replies and their Undos on their way to the server, by the reply's id. A late answer to an earlier press never
/// undoes a later one: only the failure of the newest puts something back, the last that the server took, else what stood before.
struct OrgLightPuts {
    enum Shown: Equatable { case back(String?) }
    private struct One {
        var last = 0, out = 0
        /// What the server holds, and which press put it there.
        var held: String?
        var by = 0
        var failed = false
    }
    private var all: [String: One] = [:]

    /// He presses on `reply`, put aside until `was` as he does. The press's number.
    mutating func press(_ reply: String, was: String?) -> Int {
        var one = all[reply] ?? One()
        if one.out == 0 { one.held = was; one.by = one.last }
        one.last += 1
        one.out += 1
        one.failed = false
        all[reply] = one
        return one.last
    }

    /// The server took press `n` (`ok`), which put the reply aside until `put`, or did not. What the card shows instead of what he
    /// pressed; nil: as it is.
    mutating func answered(_ reply: String, _ n: Int, ok: Bool, put: String?) -> Shown? {
        guard var one = all[reply] else { return nil }
        one.out -= 1
        if ok, n > one.by { one.held = put; one.by = n }
        if n == one.last { one.failed = !ok }
        all[reply] = one
        return one.failed ? .back(one.held) : nil
    }
}
