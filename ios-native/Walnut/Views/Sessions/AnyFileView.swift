import QuickLook
import SwiftUI
import UniformTypeIdentifiers

/// Files that hold no text: opened whole, by the system's own viewer.
///
/// An explicit list, not UTType: the system reads `.ts` as a video stream, and in this app it is
/// source code. An ending that is not here is read as text first, and the server's `binary` answer
/// brings it to the same view (`SessionFileViewer`), so the list only saves that first read.
enum DocumentFile {
    private static let extensions: Set<String> = [
        "pdf", "doc", "docx", "xls", "xlsx", "xlsm", "xlsb", "ppt", "pptx", "ods", "odt", "odp", "rtfd",
        "pages", "numbers", "key", "epub", "zip", "gz", "tgz", "tar", "7z", "rar", "usdz",
        "ttf", "otf", "woff", "woff2", "sqlite", "db", "psd", "ai", "dmg", "pkg", "ipa", "apk",
    ]

    static func isDocument(_ path: String) -> Bool {
        extensions.contains((path as NSString).pathExtension.lowercased())
    }
}

extension SessionMediaLoader {
    /// A loader for a file of any type, asked for as a download: only then does the server send
    /// the exact bytes of a type it does not know, instead of reading them as text.
    static func anyFile() -> SessionMediaLoader {
        SessionMediaLoader(makeRequest: SessionMediaDownload.fileRequest, accepts: { _ in true })
    }

    /// The same for a file a note names by its own short path: the server finds the one nearest `note`.
    static func noteFile(note: String) -> SessionMediaLoader {
        SessionMediaLoader(makeRequest: { path, _ in
            guard let url = WalnutAPI.attachmentURL(rawPath: path, notePath: note) else { throw APIError.notConfigured }
            return try SessionMediaDownload.authorized(url)
        }, accepts: { _ in true })
    }
}

/// Any file, shown by the system's viewer (PDF, Office, iWork, archives and more). A type it cannot
/// draw is still on the phone by then, so it is offered to save or to open in another app.
struct AnyFileView: View {
    let path: String
    let host: String?
    /// Finds the file when it is not at `path` (it moved, or the path was written from elsewhere).
    let resolve: SessionMediaLoader.Resolve?

    @State private var loader: SessionMediaLoader
    @State private var shared: SharedFile?

    init(path: String, host: String?, resolve: SessionMediaLoader.Resolve? = nil,
         loader: SessionMediaLoader? = nil) {
        self.path = path
        self.host = host
        self.resolve = resolve
        _loader = State(initialValue: loader ?? .anyFile())
    }

    private var targetID: String { "\(host ?? "")\u{1}\(path)" }

    var body: some View {
        Group {
            switch loader.phase {
            case .idle, .downloading:
                VStack(spacing: Theme.Space.sm) {
                    ProgressView()
                    Text("Downloading…").foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("session.file.loading")
            case .failed(let failure):
                WalnutEmptyState(
                    title: failure.title, hint: failure.message, systemImage: failure.icon, size: .pane,
                    actionTitle: failure.isRetryable ? "Try Again" : nil,
                    actionIdentifier: "session.file.retry", action: { start() })
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .ready(let url):
                VStack(spacing: 0) {
                    if let healed = loader.healedPath {
                        Label("The path in the message wasn't there, so \(healed) opened instead.",
                              systemImage: "arrow.triangle.branch")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .padding(12)
                    }
                    if SystemFilePreview.canShow(url) {
                        SystemFilePreview(url: url)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("session.file.preview")
                    } else {
                        WalnutEmptyState(
                            title: "No preview for this file",
                            hint: "\(url.lastPathComponent) is downloaded. Save it, or open it in another app.",
                            systemImage: "doc", size: .pane, titleIdentifier: "session.file.noPreview",
                            actionTitle: "Save or Share", actionIdentifier: "session.file.save",
                            action: { shared = SharedFile(url: url) })
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .toolbar {
            if case .ready(let url) = loader.phase {
                ToolbarItem(placement: .topBarLeading) {
                    FileShareButton(busy: false) { shared = SharedFile(url: url) }
                }
            }
        }
        .background(ShareSheetAnchor(file: $shared))
        .task(id: targetID) { start() }
    }

    private func start() {
        loader.start(path: path, host: host, resolve: resolve)
    }
}

/// The system's file viewer, embedded.
struct SystemFilePreview: UIViewControllerRepresentable {
    let url: URL

    /// Never a recording or a video: under the system viewer's own player a tap on Done or Share does
    /// nothing, and the reader cannot leave. `SessionMediaView` plays those.
    static func canShow(_ url: URL, viewerTakes: @MainActor (URL) -> Bool = { QLPreviewController.canPreview($0 as NSURL) }) -> Bool {
        if UTType(filenameExtension: url.pathExtension)?.conforms(to: .audiovisualContent) == true { return false }
        return viewerTakes(url)
    }

    final class Source: NSObject, QLPreviewControllerDataSource {
        var url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }

    func makeCoordinator() -> Source { Source(url: url) }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {
        guard context.coordinator.url != url else { return }
        context.coordinator.url = url
        controller.reloadData()
    }
}

// MARK: - Save or share

/// A file on this phone, ready for the system's share sheet.
struct SharedFile: Equatable {
    let id = UUID()
    let url: URL
}

struct FileShareButton: View {
    let busy: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            if busy { ProgressView() } else { Image(systemName: "square.and.arrow.up") }
        }
        .disabled(busy)
        .accessibilityLabel(busy ? "Downloading the file" : "Save or share the file")
        .accessibilityIdentifier("session.file.share")
    }
}

/// Presents the system's share sheet for `file`, then clears it.
///
/// Not `ShareLink`: that needs the file before the tap, and a viewer of text, a web page or a
/// picture has no file on the phone until the user asks for one.
struct ShareSheetAnchor: UIViewControllerRepresentable {
    @Binding var file: SharedFile?

    final class Coordinator { var presented: UUID? }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIViewController(context: Context) -> UIViewController {
        let controller = UIViewController()
        controller.view.isUserInteractionEnabled = false
        controller.view.isAccessibilityElement = false
        return controller
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        guard let file, context.coordinator.presented != file.id else { return }
        context.coordinator.presented = file.id
        // Next runloop: a presentation inside a view update is refused.
        Task { @MainActor in
            let sheet = UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
            sheet.completionWithItemsHandler = { _, _, _, _ in self.file = nil }
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = controller.view
                popover.sourceRect = CGRect(x: controller.view.bounds.minX + 32, y: controller.view.bounds.minY, width: 1, height: 1)
            }
            controller.present(sheet, animated: true)
        }
    }
}

/// The share button of a viewer that shows a file without having it on the phone (text, a web page,
/// a picture): the tap downloads the file, then the share sheet opens with it.
private struct FileShareModifier: ViewModifier {
    let path: String
    let host: String?
    let enabled: Bool

    @State private var loader = SessionMediaLoader.anyFile()
    @State private var shared: SharedFile?
    @State private var failure: FileReadFailure?

    func body(content: Content) -> some View {
        content
            .toolbar {
                if enabled {
                    ToolbarItem(placement: .topBarLeading) {
                        FileShareButton(busy: loader.phase == .downloading, action: share)
                    }
                }
            }
            .background(ShareSheetAnchor(file: $shared))
            .onChange(of: loader.phase) { _, phase in
                switch phase {
                case .ready(let url): shared = SharedFile(url: url)
                case .failed(let why): failure = why
                case .idle, .downloading: break
                }
            }
            // Another file in the same viewer: the last one's download is not its own.
            .onChange(of: "\(host ?? "")\u{1}\(path)") { loader.teardown() }
            .alert(failure?.title ?? "", isPresented: Binding(
                get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure?.message ?? "")
            }
    }

    private func share() {
        // Read again each time: the file may have changed on its machine since the last share.
        loader.start(path: path, host: host)
    }
}

extension View {
    /// Adds the button that saves or shares the file at `path` on `host`.
    func fileShareButton(path: String, host: String?, enabled: Bool = true) -> some View {
        modifier(FileShareModifier(path: path, host: host, enabled: enabled))
    }
}
