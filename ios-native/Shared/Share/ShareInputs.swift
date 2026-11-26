import UIKit
import UniformTypeIdentifiers

/// What another app handed the share sheet: pictures (a photo, a screenshot), a link, words.
struct ShareInputs {
    var images: [SelectedImage] = []
    /// A shared link or words, put into the message box for the person to keep or change.
    var text: String = ""
    /// Pictures that could not be read, or were too large even after shrinking.
    var skipped = 0

    /// The most pictures one message takes (`POST /quick/send`, api-v1.md); the extension's
    /// activation rule offers Walnut for at most this many.
    static let maxImages = 5

    static func load(_ items: [NSExtensionItem]) async -> ShareInputs {
        var out = ShareInputs()
        var words: [String] = []
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                guard out.images.count < maxImages else { out.skipped += 1; continue }
                if let image = await picture(provider) { out.images.append(image) } else { out.skipped += 1 }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                if let url = await item(provider, UTType.url) as? URL, !url.isFileURL { words.append(url.absoluteString) }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                if let text = await item(provider, UTType.plainText) as? String { words.append(text) }
            }
        }
        out.text = joined(words)
        return out
    }

    /// Pure: the shared words and links, each once, one per line.
    static func joined(_ words: [String]) -> String {
        var seen = Set<String>()
        return words.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert($0).inserted }
            .joined(separator: "\n")
    }

    /// A picture as the composer's attachment (shrunk to 1568 px, JPEG), read off the main
    /// thread: its bytes when the app gives a file or data, else the image object it gives.
    private static func picture(_ provider: NSItemProvider) async -> SelectedImage? {
        // A file first (a photo): shrunk straight from the file, never read whole into memory.
        if let made = await fromFile(provider), case .ok(let image) = made { return image }
        if let data = await data(provider, UTType.image) {
            let made = await Task.detached(priority: .userInitiated) { SelectedImage.make(from: data) }.value
            if case .ok(let image) = made { return image }
        }
        let object = await item(provider, UTType.image)
        let image: UIImage?
        if let ui = object as? UIImage {
            image = ui
        } else if let url = object as? URL, let data = try? Data(contentsOf: url) {
            image = UIImage(data: data)
        } else if let data = object as? Data {
            image = UIImage(data: data)
        } else {
            image = nil
        }
        guard let image else { return nil }
        let made = await Task.detached(priority: .userInitiated) { SelectedImage.make(from: image) }.value
        if case .ok(let selected) = made { return selected }
        return nil
    }

    /// The file iOS hands over lives only during its callback, so it is shrunk there.
    private static func fromFile(_ provider: NSItemProvider) async -> SelectedImage.LoadResult? {
        await withCheckedContinuation { done in
            _ = provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                done.resume(returning: url.map { SelectedImage.make(fromFileAt: $0) })
            }
        }
    }

    private static func data(_ provider: NSItemProvider, _ type: UTType) async -> Data? {
        await withCheckedContinuation { done in
            _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in done.resume(returning: data) }
        }
    }

    private static func item(_ provider: NSItemProvider, _ type: UTType) async -> NSSecureCoding? {
        await withCheckedContinuation { done in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in done.resume(returning: item) }
        }
    }
}
