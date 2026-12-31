import Foundation

/// A very long answer is read to its last word: its row holds only the first part of it (the server clips a
/// row, `detailRef` is its handle on the rest), so the rest is fetched before it is read. Without it (no
/// network, an older server) the row's own words are read.
extension VoiceModeController {
    /// The whole text behind a clipped row; nil: it could not be had.
    static let fetchWhole: (String) async -> String? = { ref in
        let wait = 10
        return await withTaskGroup(of: String?.self) { group in
            group.addTask {
                var text = "", from: Int?
                while true {
                    guard let page = try? await TimelineActivityFullText.fetch(
                        ref: ref, part: from == nil ? nil : .reasoning, offset: from).reasoning else { return nil }
                    text += page.text
                    guard let next = page.nextOffset, next > from ?? 0 else { return text }
                    from = next
                }
            }
            group.addTask {
                try? await Task.sleep(for: .seconds(wait))
                return nil
            }
            let first = (await group.next()) ?? nil
            group.cancelAll()
            return first
        }
    }

    /// What of `row` is known: the whole of it once it was fetched.
    func known(_ row: ChatMessage) -> String {
        row.activityDetailRef.flatMap { wholeAnswers[$0] } ?? row.text
    }

    /// `row` is clipped, and its whole text was neither fetched nor found missing.
    func needsWhole(_ row: ChatMessage) -> Bool {
        guard row.kind == nil, let ref = row.activityDetailRef else { return false }
        return wholeAnswers[ref] == nil && !wholeMissing.contains(ref)
    }

    /// The whole of `row`, or its own words when the rest cannot be had.
    func whole(_ row: ChatMessage) async -> String {
        guard needsWhole(row), let ref = row.activityDetailRef else { return known(row) }
        let text = await wholeText(ref)
        // Never another text's words. The row's own end with the mark of the cut.
        let own = row.text.hasSuffix("\u{2026}") ? row.text.dropLast() : Substring(row.text)
        let isIts = text.map { $0.utf16.count >= own.utf16.count && $0.hasPrefix(own.prefix(64)) } ?? false
        AppLog.info("voice-mode", "a clipped answer fetched whole", ["got": String(isIts), "chars": String(text?.count ?? 0)])
        guard isIts, let text else {
            wholeMissing.insert(ref)
            return row.text
        }
        wholeAnswers[ref] = text
        return text
    }

    /// A clipped answer about to be read, new or the rest of a turn: its whole text first, and `evaluate`
    /// again. True: it is on its way.
    func waitsForItsWhole(_ row: ChatMessage) -> Bool {
        guard !notAloud, isPresent, needsWhole(row) else { return false }
        if wholeOnItsWay == row.activityDetailRef { return true }
        // Read as it was written: `readStream` asks for the rest when there is one.
        guard !streamTurnClaims(row) else { return false }
        fetchWhole(of: row)
        return true
    }

    /// Nothing listens meanwhile (`wholeOnItsWay`).
    func fetchWhole(of row: ChatMessage) {
        guard let ref = row.activityDetailRef, wholeOnItsWay != ref else { return }
        wholeOnItsWay = ref
        Task {
            _ = await whole(row)
            if wholeOnItsWay == ref { wholeOnItsWay = nil }
            guard !isClosed else { return }
            evaluate(now: Date())
            resumeIfQuiet()
        }
    }
}
