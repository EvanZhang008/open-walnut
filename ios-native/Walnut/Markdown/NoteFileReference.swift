import Foundation
import SwiftUI

/// The files a note names that are not pictures: `![[plan.pdf]]`, `[[plan.pdf]]`, `[the plan](files/plan.pdf)`.
/// A picture draws itself in the note, and a name with no ending is another note.
enum NoteFileReference {
    private static let pattern = try? NSRegularExpression(
        pattern: #"!?\[\[([^\]\n|]+)(?:\|[^\]\n]*)?\]\]|(?<!!)\[[^\]\n]*\]\(([^)\n]+)\)"#)

    /// The types the server's note attachment route serves (ATTACHMENT_MIME in src/web/routes/notes-v2.ts), pictures aside.
    private static let served: Set<String> = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx"]

    /// A link to such a file, for the note's inline parser: no groups, and matched before the
    /// underscores in a file's name can read as italics.
    static let linkPattern: String = {
        let ext = #"\.(?:"# + served.sorted { $0.count > $1.count }.joined(separator: "|") + ")"
        return #"\[\[[^\]\n|]+"# + ext + #"(?:\|[^\]\n]*)?\]\]|\[[^\]\n]*\]\([^)\n]+"# + ext + #"\)"#
    }()

    static func isFile(_ raw: String) -> Bool {
        served.contains((raw as NSString).pathExtension.lowercased())
    }

    /// The file named by the text at `index`, or nil.
    static func at(_ index: Int, in text: String) -> String? {
        let ns = text as NSString
        guard index >= 0, index < ns.length else { return nil }
        return references(in: text, range: ns.lineRange(for: NSRange(location: index, length: 0)))
            .first { NSLocationInRange(index, $0.range) }?.file
    }

    /// Every file the text names, in order, each once.
    static func all(in text: String) -> [String] {
        var seen = Set<String>()
        return references(in: text, range: NSRange(location: 0, length: (text as NSString).length))
            .map(\.file).filter { seen.insert($0).inserted }
    }

    private static func references(in text: String, range: NSRange) -> [(range: NSRange, file: String)] {
        guard let pattern else { return [] }
        let ns = text as NSString
        return pattern.matches(in: text, range: range).compactMap { match in
            let inner = match.range(at: 1).location != NSNotFound
            let raw = ns.substring(with: match.range(at: inner ? 1 : 2)).trimmingCharacters(in: .whitespaces)
            // A web address opens as one; its ending says nothing about a file in the vault.
            guard !raw.contains("://") else { return nil }
            let path = inner ? raw : raw.removingPercentEncoding ?? raw
            return isFile(path) ? (match.range, path) : nil
        }
    }
}

/// A file a note names, over the note.
struct NoteFileSheet: View {
    struct Target: Identifiable, Equatable {
        let file: String
        let note: String
        var id: String { "\(note)\u{1}\(file)" }
    }

    let target: Target
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            AnyFileView(path: target.file, host: nil, loader: .noteFile(note: target.note))
                .navigationTitle((target.file as NSString).lastPathComponent)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } }
                }
        }
    }
}
