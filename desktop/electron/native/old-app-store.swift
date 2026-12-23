// Writes what the installed Mac app keeps in its browser store (unsent drafts above all) to one file.
//
//   old-app-store --page move-page.js --out <file>     exports
//   old-app-store --page move-page.js --dry-run        prints counts and sizes, writes nothing
//   ... --parent <pid>    the app that asks, which may carry the old app's bundle id itself
//
// It asks WebKit, never the files: WebKit finds an app's store by its bundle id, and this program
// carries the old app's in its own binary (build-old-app-store.sh). A hidden web view then shows an
// empty page at the console's address, with no server asked, and src/move/page.ts reads the store
// there. Nothing is written to that store, and nothing is shown on the screen.
//
// Exit: 0 written, 2 wrong use, 3 the old app is open, 4 it has no store here, 5 written but some
// entries could not be read, 1 anything else. stdout: one line of JSON, counts and sizes, no words.
import AppKit
import CryptoKit
import WebKit

func fail(_ code: Int32, _ why: String) -> Never {
    FileHandle.standardError.write(Data((why + "\n").utf8))
    exit(code)
}

/// The process that started this one: 0 when it is gone or not ours to ask about.
func parent(of pid: pid_t) -> pid_t {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? pid_t(info.pbi_ppid) : 0
}

/// The old app runs, with its store open. Not counted: this program, the app that asks (it keeps the
/// old one's bundle id) with every process it started, and the old app's programs without a window
/// (`Walnut --session-host`), which outlive it and never open the store.
func isOpen(_ id: String, asking: pid_t?) -> Bool {
    NSRunningApplication.runningApplications(withBundleIdentifier: id).contains { other in
        if other.isTerminated || other.activationPolicy == .prohibited { return false }
        var pid = other.processIdentifier
        for _ in 0..<32 where pid > 1 {
            if pid == getpid() || pid == asking { return false }
            pid = parent(of: pid)
        }
        return true
    }
}

/// The console's addresses in the store: the usual ones, and any other port one was ever shown at
/// (each site's folder has a small `origin` file that names it).
func consoleOrigins(in store: URL) -> [String] {
    var ports = Set<Int>()
    let files = FileManager.default.enumerator(at: store, includingPropertiesForKeys: nil)
    while let file = files?.nextObject() as? URL {
        guard file.lastPathComponent == "origin", let data = try? Data(contentsOf: file) else { continue }
        for host in ["localhost", "127.0.0.1"] {
            var from = data.startIndex
            while let hit = data.range(of: Data(host.utf8), in: from..<data.endIndex) {
                from = hit.upperBound
                // After the host: a byte that says a port follows, then the port, low byte first.
                guard data.endIndex - from >= 3, data[from] == 1 else { continue }
                ports.insert(Int(data[from + 1]) | Int(data[from + 2]) << 8)
            }
        }
    }
    return ports.union([3456, 4567]).sorted().flatMap { ["http://localhost:\($0)", "http://127.0.0.1:\($0)"] }
}

@MainActor
final class Exporter: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private let page: String
    private let web: WKWebView
    private var loaded: CheckedContinuation<Void, Error>?
    private var sum = SHA256()
    private let file: FileHandle?
    private(set) var entries = 0
    private(set) var unreadable = 0

    init(page: String, file: FileHandle?) {
        self.page = page
        self.file = file
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 100, height: 100), configuration: config)
        super.init()
        web.navigationDelegate = self
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "line")
    }

    func write(_ line: String) throws {
        let data = Data((line + "\n").utf8)
        sum.update(data: data)
        try file?.write(contentsOf: data)
    }
    func end() throws {
        let digest = sum.finalize().map { String(format: "%02x", $0) }.joined()
        try file?.write(contentsOf: Data("{\"end\":true,\"entries\":\(entries),\"unreadable\":\(unreadable),\"sha256\":\"\(digest)\"}\n".utf8))
        try file?.synchronize()
    }

    /// What one address holds, as the page counts it.
    func export(_ origin: String) async throws -> [String: Any] {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            loaded = c
            web.loadHTMLString("<!doctype html><title>walnut-move-out</title>", baseURL: URL(string: origin + "/"))
        }
        _ = try await web.evaluateJavaScript(page + ";0")
        let answer = try await web.callAsyncJavaScript(
            "if (location.origin !== origin) throw new Error('the page is not at ' + origin);" +
            "return await walnutMove.send((text) => webkit.messageHandlers.line.postMessage(text))",
            arguments: ["origin": origin], contentWorld: .page)
        guard let counts = answer as? [String: Any], let n = counts["entries"] as? Int, let bad = counts["unreadable"] as? Int else {
            throw NSError(domain: "walnut", code: 1, userInfo: [NSLocalizedDescriptionKey: "the page gave no count"])
        }
        entries += n
        unreadable += bad
        return counts
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let line = message.body as? String else { return (nil, "not a line") }
        do { try write(line); return (true, nil) } catch { return (nil, "not written: \(error.localizedDescription)") }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded?.resume(); loaded = nil }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { loaded?.resume(throwing: error); loaded = nil }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { loaded?.resume(throwing: error); loaded = nil }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail(1, "the page's process stopped") }
}

var pagePath: String?, out: String?, dry = false, asking: pid_t?
var args = CommandLine.arguments.dropFirst().makeIterator()
while let a = args.next() {
    switch a {
    case "--page": pagePath = args.next()
    case "--out": out = args.next()
    case "--dry-run": dry = true
    case "--parent":
        guard let pid = args.next().flatMap({ pid_t($0) }), pid > 1 else { fail(2, "--parent takes a process id") }
        asking = pid
    default: fail(2, "unknown argument")
    }
}
guard let pagePath, let page = try? String(contentsOfFile: pagePath, encoding: .utf8), dry != (out != nil) else {
    fail(2, "usage: old-app-store --page <move-page.js> (--out <file> | --dry-run) [--parent <pid>]")
}
guard let id = Bundle.main.bundleIdentifier, id == Bundle.main.object(forInfoDictionaryKey: "WalnutStoreOf") as? String else {
    fail(1, "this program does not carry the old app's bundle id")
}
let store = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("WebKit/\(id)")
guard FileManager.default.fileExists(atPath: store.path) else { fail(4, "no store of \(id)") }
// Two programs on one store could hold each other's writes up, and its last words may not be written yet.
if isOpen(id, asking: asking) { fail(3, "\(id) is open") }

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

Task { @MainActor in
    let temporary = out.map { $0 + ".part" }
    do {
        var file: FileHandle?
        if let temporary {
            try? FileManager.default.removeItem(atPath: temporary)
            guard FileManager.default.createFile(atPath: temporary, contents: nil, attributes: [.posixPermissions: 0o600]) else { fail(1, "cannot write \(temporary)") }
            file = FileHandle(forWritingAtPath: temporary)
        }
        let exporter = Exporter(page: page, file: file)
        try exporter.write("{\"walnutStore\":1,\"id\":\"\(UUID().uuidString)\",\"from\":\"\(id)\",\"at\":\"\(ISO8601DateFormatter().string(from: Date()))\"}")
        var origins: [String: Any] = [:]
        for origin in consoleOrigins(in: store) {
            let counts = try await exporter.export(origin)
            if let sizes = counts["sizes"] as? [String: Any], !sizes.isEmpty { origins[origin] = sizes }
        }
        try exporter.end()
        try file?.close()
        // Opened meanwhile: what it writes from here on would be missing, and nothing would say so.
        if isOpen(id, asking: asking) {
            if let temporary { try? FileManager.default.removeItem(atPath: temporary) }
            fail(3, "\(id) was opened")
        }
        if let temporary, let out, rename(temporary, out) != 0 { fail(1, "cannot write \(out)") }
        let summary = try JSONSerialization.data(withJSONObject: ["store": id, "entries": exporter.entries, "unreadable": exporter.unreadable, "written": out != nil, "origins": origins], options: [.sortedKeys, .withoutEscapingSlashes])
        print(String(decoding: summary, as: UTF8.self))
        exit(exporter.unreadable > 0 ? 5 : 0)
    } catch {
        if let temporary { try? FileManager.default.removeItem(atPath: temporary) }
        fail(1, "not exported: \(error.localizedDescription)")
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 50) { fail(1, "took too long") }
app.run()
