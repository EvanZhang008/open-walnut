import CryptoKit
import Foundation

/// The version of a text a save was made from (`expectedHash`). The server refuses a save made from
/// another text than the one it has now (409 with `serverContent`), so the phone never writes over
/// what an agent or another device wrote since the text was opened.
enum TextVersion {
    /// As the server counts it: the first 12 hex digits of the text's sha256.
    static func of(_ text: String) -> String {
        String(SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined().prefix(12))
    }

    /// Both writers' words in one text, the person's first: what an editor opens on after a refusal.
    static func both(_ typed: String, _ theirs: String) -> String {
        let end = typed.replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
        if end.isEmpty { return theirs }
        return theirs.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || theirs == typed ? typed : "\(end)\n\n\(theirs)"
    }

    /// The text the server has now, when `error` is a save refused for its version.
    static func theirs(_ error: Error) -> String? {
        guard case .server(409, "conflict", _, _, let serverContent)? = error as? APIError else { return nil }
        return serverContent
    }
}
