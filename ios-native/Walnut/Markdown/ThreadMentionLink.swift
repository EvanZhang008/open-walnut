import Foundation

/// `walnut-thread://thread/<id>`: "open this thread". Made by `MarkdownParser.linkifyThreadIDs` from
/// a thread id an agent wrote in text (`th-3fa9c01b7e22`), while the server's experiment
/// thread_id_links is on (`ThreadLinkFacts.linksOn`). The id names no task: a tap asks
/// the server once where the thread lives (`ThreadLinkOpener`) and opens that task's Threads at
/// the card, as the web does (web/src/utils/thread-link-open.ts). The web's markdown link form
/// `[words](thread:<id>)` (src/lib/thread-id-shape.ts THREAD_HREF_SRC) is read as the same link.
enum ThreadMentionLink {
    /// The server's switch (src/core/experimental.ts).
    static let experimentID = "thread_id_links"
    static let scheme = "walnut-thread"
    /// The web's `thread:<id>` link destination.
    static let markdownScheme = "thread"

    /// The two lengths the stores write (src/lib/thread-id-shape.ts THREAD_ID_BODY).
    static let bodyPattern = "th-(?:[0-9a-f]{24}|[0-9a-f]{12})"

    /// A thread id standing alone in text: the server's THREAD_ID_SRC, its `\w` spelled out
    /// as ASCII (ICU's is Unicode and would treat CJK prose around an id as a word): not after
    /// a word character, `.`, `/` or `-` (a longer token, a path or URL segment), not before a
    /// word character or `-`.
    static let tokenPattern = #"(?<![A-Za-z0-9_./\-])"# + bodyPattern + #"(?![A-Za-z0-9_\-])"#

    static let tokenRegex = try? NSRegularExpression(pattern: tokenPattern)
    private static let exactRegex = try? NSRegularExpression(pattern: #"\A"# + bodyPattern + #"\z"#)

    /// A whole string that is a linkable thread id.
    static func isThreadID(_ s: String) -> Bool {
        guard let exactRegex else { return false }
        return exactRegex.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }

    /// The link for a thread id; nil for anything that is not one.
    static func url(for threadId: String) -> URL? {
        guard isThreadID(threadId) else { return nil }
        var components = URLComponents()
        components.scheme = scheme
        components.host = "thread"
        components.path = "/" + threadId
        return components.url
    }

    /// The thread id a thread link carries (`walnut-thread://thread/<id>` or the web's
    /// `thread:<id>`); nil for any other URL, and for one whose id is not a linkable one.
    static func threadID(from url: URL) -> String? {
        let id: String
        switch url.scheme {
        case scheme:
            guard url.host == "thread" else { return nil }
            id = String(url.path(percentEncoded: false).drop(while: { $0 == "/" }))
        case markdownScheme:
            // Read from the link's own text, as LetterMentionLink does: an opaque URL's host and
            // path are not promised to read back the same from every builder.
            let prefix = markdownScheme + ":"
            let raw = url.relativeString.hasPrefix(prefix) ? url.relativeString : url.absoluteString
            guard raw.hasPrefix(prefix) else { return nil }
            id = String(raw.dropFirst(prefix.count))
        default:
            return nil
        }
        return isThreadID(id) ? id : nil
    }
}
