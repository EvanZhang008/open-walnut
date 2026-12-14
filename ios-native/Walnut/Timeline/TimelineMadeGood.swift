import Foundation

/// A refused call of one of Walnut's own ops that a LATER call of the same op on the same target in
/// the same turn made good: Walnut refused it and named the fix, the session wrote it again, so the
/// refusal is no failure that keeps a turn ending on the ack line drawn. The web's rule
/// (src/lib/turn-end-marker.ts `madeGood`, `TARGET_KEYS`), read here from the row's input preview
/// (`ChatMessage.inputPreview`, the server's `key: value` lines, on a rich read only: a slim read has
/// none, and nothing is made good). A success on another target, a call that names no target, a
/// failure of any other tool are never made good. In force only while the server's
/// `threads_reminder_quiet` is on (`ServerClientSettings` sets `inForce`); off, every failure keeps
/// the turn drawn, as before. Cases: tests/web/turn-end-made-good.test.ts, TimelineMadeGoodTests.
enum TimelineMadeGood {
    static let experimentID = "threads_reminder_quiet"
    /// Set by `ServerClientSettings` from the server's switch (the layout actor reads it off main).
    nonisolated(unsafe) static var inForce = false

    static let walnutOpPrefix = "mcp__walnut__"
    /// The arguments that name what a call writes, in this order (web TARGET_KEYS).
    static let targetKeys = ["id", "thread", "thread_id", "task", "task_id", "to", "in_reply_to"]

    /// The call's target: its target arguments' values in `targetKeys` order, "" when it names none.
    /// A key's first line counts (a later line of a long value that reads like one is not it). Pure.
    static func target(_ preview: String?) -> String {
        guard let preview else { return "" }
        var first: [String: String] = [:]
        for line in preview.split(separator: "\n") {
            guard let colon = line.range(of: ": ") else { continue }
            let key = String(line[..<colon.lowerBound])
            guard targetKeys.contains(key), first[key] == nil else { continue }
            first[key] = line[colon.upperBound...].trimmingCharacters(in: .whitespaces)
        }
        return targetKeys.compactMap { first[$0].flatMap { $0.isEmpty ? nil : $0 } }.joined(separator: "\u{0}")
    }

    /// `rows[n]` is a refused Walnut op that a later row of the same op on the same target made good. Pure.
    static func madeGood(_ rows: ArraySlice<ChatMessage>, _ n: Int) -> Bool {
        let m = rows[n]
        guard TimelineFoldFailures.isFailedCall(m), m.text.hasPrefix(walnutOpPrefix) else { return false }
        let goal = target(m.inputPreview)
        guard !goal.isEmpty else { return false }
        return rows[(n + 1)...].contains { $0.kind == .tool && $0.text == m.text && $0.isError != true && target($0.inputPreview) == goal }
    }
}
