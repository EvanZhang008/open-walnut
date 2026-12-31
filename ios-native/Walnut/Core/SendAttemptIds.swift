import CryptoKit
import Foundation

/// One id per send the person may try again, kept on disk until the server took it, so a
/// retry after a lost answer is the same send (the server runs an id once) and never a
/// second message: also after the page was left and opened again, or Walnut was relaunched
/// (its words: pictures the box no longer holds make another send).
///
/// 2026-12-02: the Needs you answers kept their id in a view's `@State` and a thread's Follow
/// up minted one per try, so leaving the page (or tapping Send again) after an answer the
/// phone never got sent the same words twice. A send is one `key` (where it is typed: an
/// ask, a thread's box) and its `fingerprint` (its words and pictures): the same words and
/// pictures again under the key are a retry; other ones are a new send with a new id.
enum SendAttemptIds {
    struct Kept: Codable, Equatable {
        var id: String
        var fingerprint: String
        var at: Date
    }

    static let storageKey = "walnut.sendAttemptIds"
    /// A long-lived install keeps no more than this many unanswered sends.
    static let maxKept = 60
    /// An attempt older than this is forgotten: a send that old is the person's to look at.
    static let keepFor: TimeInterval = 7 * 24 * 3600

    /// The words and pictures of one send, as one stable string (the same on every launch).
    static func fingerprint(_ text: String, images: [ImagePayload] = []) -> String {
        var hash = SHA256()
        hash.update(data: Data(text.utf8))
        for image in images {
            hash.update(data: Data([0]))
            hash.update(data: Data(image.mediaType.utf8))
            hash.update(data: Data(image.data.utf8))
        }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// The id for this send under `key`: the kept one while its words and pictures are the
    /// same, else a new one (`mint`), kept until `taken(key)`.
    static func id(
        _ key: String, fingerprint: String, defaults: UserDefaults = AppPrefs.defaults,
        now: Date = Date(), mint: () -> String = SendRetryPolicy.newMessageId
    ) -> String {
        var kept = read(defaults, now: now)
        if let old = kept[key], old.fingerprint == fingerprint { return old.id }
        let id = mint()
        kept[key] = Kept(id: id, fingerprint: fingerprint, at: now)
        if kept.count > maxKept {
            for (k, _) in kept.sorted(by: { $0.value.at < $1.value.at }).prefix(kept.count - maxKept) { kept[k] = nil }
        }
        write(kept, defaults)
        return id
    }

    /// The server took the send `id` under `key`: the next send there is a new one. Only that
    /// id goes: another send on the key meanwhile (other words on the same ask) keeps its own.
    static func taken(_ key: String, id: String, defaults: UserDefaults = AppPrefs.defaults) {
        var kept = read(defaults, now: Date())
        guard kept[key]?.id == id else { return }
        kept[key] = nil
        write(kept, defaults)
    }

    /// The try of `id` under `key` failed with `error`. An answer that settles the id for good
    /// (a refusal; a 409 that it was settled before, `not_sent`, `send_expired`,
    /// `delivery_unknown`) spends it, so the next try is a new send and never refused again
    /// under it. No answer, a "not now" (`SendRetryPolicy.isRetryable`) or a 5xx keeps it: the
    /// server may have it, and the retry must be the same send.
    static func settle(_ key: String, id: String, after error: Error, defaults: UserDefaults = AppPrefs.defaults) {
        guard spends(error) else { return }
        taken(key, id: id, defaults: defaults)
    }

    /// The server answered this try for good (see `settle`).
    static func spends(_ error: Error) -> Bool {
        if SendRetryPolicy.isRetryable(error) { return false }
        switch error as? APIError {
        // A restart cut that try halfway: the server may have it, and joins the same id.
        case .server(409, "op_cut_by_restart", _, _, _)?: return false
        case .server(let status, _, _, _, _)?: return status < 500
        case .unauthorized?: return true
        default: return false
        }
    }

    private static func read(_ defaults: UserDefaults, now: Date) -> [String: Kept] {
        guard let data = defaults.data(forKey: storageKey),
              let kept = try? JSONDecoder().decode([String: Kept].self, from: data) else { return [:] }
        return kept.filter { now.timeIntervalSince($0.value.at) < keepFor }
    }

    private static func write(_ kept: [String: Kept], _ defaults: UserDefaults) {
        if kept.isEmpty { defaults.removeObject(forKey: storageKey); return }
        if let data = try? JSONEncoder().encode(kept) { defaults.set(data, forKey: storageKey) }
    }
}
