import Cocoa
import CryptoKit
import JavaScriptCore
import WebKit

/// The unsent words of the edition of this app on Chromium, taken in before the console opens, when the person
/// came back to this one. That app leaves them in `words-back/export.jsonl`, in the data folder both share
/// (desktop/electron/src/move/kept-file.ts).
///
/// The rules are not here. They are the ones of the move the other way, one set for both, in one script
/// (Resources/words-back.js, made by build-words-back.mjs): the steps run in a bare JavaScript context, and their
/// page half in an empty web view at the console's address. This file gives them files, a hash and that view
/// (move/swift/host.ts), and keeps the console from opening beside them, for ten seconds at most. What it
/// decides of its own is in WordsBackDecisions.swift. With nothing to take in it is one `stat` and nothing else.
///
/// The script has a queue of its own: a large file is read and gone through there, never on the main thread.
/// `js`, `script`, `calls` and `lastCall` are touched on that queue only, everything else on the main thread only.
final class WordsBack: NSObject, WKNavigationDelegate {
    static let shared = WordsBack(folder: configFilePath().deletingLastPathComponent())

    static let longest: TimeInterval = 10
    /// The window waits this long for the server's drafts, once after each move.
    static let serverWait: TimeInterval = 4
    private static let savedKey = "walnutWordsBack"

    private let folder: URL
    private var back: String { folder.appendingPathComponent("words-back").path }
    private var decisions: WordsBackDecisions

    private let queue = DispatchQueue(label: "com.local.walnut-desktop.words-back", qos: .userInitiated)
    private var js: JSContext?
    private var script = ""
    /// What waits for the page, by number: opened, or the answer to a call.
    private var calls: [Int: JSValue] = [:]
    private var lastCall = 0

    private weak var window: NSWindow?
    private var waiting: (port: Int, open: () -> Void)?
    private var until: Date?
    /// Past the deadline: the script gets no page any more, so it writes no word.
    private var stopped = false
    private var web: WKWebView?
    private var call: Int?

    init(folder: URL) {
        self.folder = folder
        let saved = UserDefaults.standard.data(forKey: Self.savedKey).flatMap { try? JSONDecoder().decode(WordsBackDecisions.Saved.self, from: $0) }
        decisions = WordsBackDecisions(saved ?? .init())
    }

    private func save() { UserDefaults.standard.set(try? JSONEncoder().encode(decisions.saved), forKey: Self.savedKey) }

    /// The export by its size and time; nil when there is none.
    static func sign(_ path: String) -> String? {
        var s = stat()
        guard stat(path, &s) == 0 else { return nil }
        return "\(s.st_size) \(s.st_mtimespec.tv_sec).\(String(format: "%09d", s.st_mtimespec.tv_nsec))"
    }

    /// At the app's start, before any page. The server may start meanwhile: only its page waits.
    func begin() {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let before = decisions.saved
        let starts = decisions.begin(sign: Self.sign(back + "/export.jsonl"), version: version, folder: back)
        // Before it runs: one that ends the app counts as well.
        if decisions.saved != before { save() }
        guard starts else { return }
        guard let url = Bundle.main.url(forResource: "words-back", withExtension: "js") else {
            DesktopLogger.shared.log("words_back_not_in_app")
            return decisions.ended()
        }
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            self.decisions.quits()
            self.save()
        }
        queue.async { [self] in load(url) }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.longest) { [weak self] in
            guard let self, self.decisions.running else { return }
            DesktopLogger.shared.log("words_back_took_too_long")
            self.stopped = true
            self.close()
            self.ask("stop", [])
            self.decisions.tooLong()
            self.goOn()
        }
    }

    /// On the queue.
    private func load(_ url: URL) {
        guard let source = try? String(contentsOf: url, encoding: .utf8), let js = JSContext() else { return DispatchQueue.main.async { self.scriptEnded() } }
        var failed = false
        js.exceptionHandler = { _, error in
            failed = true
            DesktopLogger.shared.log("words_back_failed", fields: ["error": String((error?.toString() ?? "").prefix(300))])
        }
        self.js = js
        js.setObject(host(in: js), forKeyedSubscript: "walnutHost" as NSString)
        js.evaluateScript(source)
        script = js.objectForKeyedSubscript("walnutPage")?.toString() ?? ""
        js.objectForKeyedSubscript("walnutWords")?.invokeMethod("begin", withArguments: [folder.path])
        // It threw, so it says nothing: nobody waits for it.
        if failed { DispatchQueue.main.async { self.scriptEnded() } }
    }

    private func scriptEnded() {
        decisions.ended()
        goOn()
    }

    // MARK: The console waits

    /// True while the console has to wait; `open` then runs once it may load. What the person has to know is shown over it.
    func holdsConsole(port: Int, window: NSWindow?, open: @escaping () -> Void) -> Bool {
        self.window = window
        if decisions.next(port: port) == .open {
            decisions.opens()
            // Once it is there.
            DispatchQueue.main.async { self.showNotice() }
            return false
        }
        waiting = (port, open)
        if until == nil {
            let end = Date().addingTimeInterval(Self.longest)
            until = end
            // Whatever hangs, the console opens.
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.longest) { [weak self] in
                guard let self, self.until == end else { return }
                self.decisions.waitedLongEnough()
                self.goOn()
            }
        }
        goOn()
        return true
    }

    private func goOn() {
        showNotice()
        guard let (port, open) = waiting else { return letGoOfScript() }
        switch decisions.next(port: port) {
        case .wait: return
        case .open:
            waiting = nil
            until = nil
            // It asks holdsConsole again, and is let through.
            open()
        case .ask(let server):
            decisions.asks(port: port)
            guard server else { return ask("beforeConsole", [port, NSNull()]) }
            // Half a second is left for the files, before the console opens whatever hangs.
            serverDrafts(port, within: min(Self.serverWait, (until?.timeIntervalSinceNow ?? 0) - 0.5)) { [weak self] text in self?.ask("beforeConsole", [port, text as Any? ?? NSNull()]) }
        }
    }

    private func serverDrafts(_ port: Int, within left: TimeInterval, _ done: @escaping (String?) -> Void) {
        guard left > 0, let url = URL(string: "http://localhost:\(port)/api/drafts") else { return done(nil) }
        let config = URLSessionConfiguration.ephemeral
        // The whole answer within that time, not only its next byte.
        config.timeoutIntervalForResource = left
        let session = URLSession(configuration: config)
        var once: ((String?) -> Void)? = { text in session.invalidateAndCancel(); done(text) }
        let answered: (String?) -> Void = { text in let first = once; once = nil; first?(text) }
        session.dataTask(with: url) { data, response, _ in
            let text = (response as? HTTPURLResponse)?.statusCode == 200 ? data.flatMap { String(data: $0, encoding: .utf8) } : nil
            DispatchQueue.main.async { answered(text) }
        }.resume()
        DispatchQueue.main.asyncAfter(deadline: .now() + left) { answered(nil) }
    }

    /// Where things stand, after each thing asked for (app.ts).
    private func said(_ json: String) {
        guard let said = try? JSONDecoder().decode(WordsBackDecisions.Said.self, from: Data(json.utf8)) else { return DesktopLogger.shared.log("words_back_not_understood") }
        decisions.heard(said)
        save()
        goOn()
    }

    private func showNotice() {
        // Nobody sees a dialog of a test copy; the next start says it again.
        guard let window, ProcessInfo.processInfo.environment["WALNUT_DESKTOP_E2E_BACKGROUND"] != "1", let notice = decisions.toShow() else { return }
        let alert = NSAlert()
        alert.messageText = notice.message
        alert.informativeText = notice.detail
        alert.addButton(withTitle: "OK")
        if notice.show != nil { alert.addButton(withTitle: "Show Files") }
        alert.beginSheetModal(for: window) { [weak self] pressed in
            guard let self else { return }
            let files = pressed == .alertSecondButtonReturn
            if let id = self.decisions.answered(notice, pressed: files || pressed == .alertFirstButtonReturn) { self.ask("seen", [id]) }
            self.save()
            if files, let folder = notice.show { NSWorkspace.shared.open(URL(fileURLWithPath: folder)) }
            self.goOn()
        }
    }

    /// The rest of this start asks nothing more of it. After what was asked before: the queue is in order.
    private func letGoOfScript() {
        guard decisions.done else { return }
        queue.async { self.calls = [:]; self.js = nil }
    }

    private func ask(_ name: String, _ arguments: [Any]) {
        queue.async { self.js?.objectForKeyedSubscript("walnutWords")?.invokeMethod(name, withArguments: arguments) }
    }

    // MARK: The empty page

    private func open(_ origin: String, _ id: Int) {
        close()
        guard !stopped else { return answer(id, "stopped") }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 100, height: 100), configuration: config)
        web.navigationDelegate = self
        self.web = web
        call = id
        // No server is asked: the store is the address's, the page is ours.
        web.loadHTMLString("<!doctype html><title>walnut-words-back</title>", baseURL: URL(string: origin + "/"))
    }

    private func run(_ code: String, _ id: Int) {
        guard let web else { return answer(id, "the page is closed") }
        call = id
        web.callAsyncJavaScript("return JSON.stringify((await (\(code))) ?? null)", arguments: [:], in: nil, in: .page) { [weak self, weak web] result in
            guard let self, let web, web === self.web else { return }
            switch result {
            case .success(let value): self.answered(nil, value as? String)
            case .failure(let error): self.answered((error as NSError).localizedDescription)
            }
        }
    }

    private func answered(_ error: String?, _ value: String? = nil) {
        guard let id = call else { return }
        call = nil
        answer(id, error, value)
    }
    private func answer(_ id: Int, _ error: String?, _ value: String? = nil) {
        queue.async { self.calls.removeValue(forKey: id)?.call(withArguments: [error as Any? ?? NSNull(), value as Any? ?? NSNull()]) }
    }

    private func close() {
        guard let old = web else { return }
        web = nil
        old.navigationDelegate = nil
        old.stopLoading()
        WebContentProcess.close(old)
        answered("the page was closed")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // The page's half is with the script.
        queue.async { [self] in
            let code = script + ";0"
            DispatchQueue.main.async { [self] in
                guard webView === web else { return }
                webView.evaluateJavaScript(code) { [weak self] _, error in
                    guard let self, webView === self.web else { return }
                    self.answered(error.map { ($0 as NSError).localizedDescription })
                }
            }
        }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { answered(error.localizedDescription) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { answered(error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { close() }

    // MARK: Files

    /// On the queue: `done` stays here, and the main thread has its number.
    private func onMain(_ done: JSValue, _ work: @escaping (WordsBack, Int) -> Void) {
        lastCall += 1
        let id = lastCall
        calls[id] = done
        DispatchQueue.main.async { work(self, id) }
    }

    /// What the script asks of the app (host.ts). Runs on the queue.
    private func host(in js: JSContext) -> JSValue {
        let read: @convention(block) (String, Bool) -> [String: Any] = { path, latin1 in
            Self.answer {
                let data = try Data(contentsOf: URL(fileURLWithPath: path))
                return latin1 ? String(data: data, encoding: .isoLatin1) : String(decoding: data, as: UTF8.self)
            }
        }
        let write: @convention(block) (String, String, Bool) -> [String: Any] = { path, text, append in Self.answer { try Self.write(path, text, append: append); return nil } }
        let rename: @convention(block) (String, String) -> [String: Any] = { from, to in Self.answer { try Self.check(Darwin.rename(from, to)); return nil } }
        let remove: @convention(block) (String) -> [String: Any] = { path in Self.answer { try FileManager.default.removeItem(atPath: path); return nil } }
        let makeFolder: @convention(block) (String) -> [String: Any] = { path in
            Self.answer { try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]); return nil }
        }
        let list: @convention(block) (String) -> [String: Any] = { path in Self.answer { try FileManager.default.contentsOfDirectory(atPath: path) } }
        let facts: @convention(block) (String) -> [String: Any] = { path in
            Self.answer {
                var s = stat()
                try Self.check(stat(path, &s))
                return ["size": Double(s.st_size), "mtimeMs": Double(s.st_mtimespec.tv_sec) * 1000]
            }
        }
        let sha256: @convention(block) (String) -> String = { text in SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined() }
        let uuid: @convention(block) () -> String = { UUID().uuidString }
        let open: @convention(block) (String, JSValue) -> Void = { [weak self] origin, done in self?.onMain(done) { $0.open(origin, $1) } }
        let call: @convention(block) (String, JSValue) -> Void = { [weak self] code, done in self?.onMain(done) { $0.run(code, $1) } }
        let close: @convention(block) () -> Void = { [weak self] in DispatchQueue.main.async { self?.close() } }
        let log: @convention(block) (String, String) -> Void = { event, detail in DesktopLogger.shared.log(event, fields: ["detail": detail]) }
        let said: @convention(block) (String) -> Void = { [weak self] json in DispatchQueue.main.async { self?.said(json) } }
        let host = JSValue(newObjectIn: js)!
        /// A block goes over as the object it is.
        func give<Block>(_ name: String, _ block: Block) { host.setObject(unsafeBitCast(block, to: AnyObject.self), forKeyedSubscript: name as NSString) }
        give("read", read)
        give("write", write)
        give("rename", rename)
        give("remove", remove)
        give("makeFolder", makeFolder)
        give("list", list)
        give("facts", facts)
        give("sha256", sha256)
        give("uuid", uuid)
        give("open", open)
        give("call", call)
        give("close", close)
        give("log", log)
        give("said", said)
        return host
    }

    private static func answer(_ value: () throws -> Any?) -> [String: Any] {
        do { return ["value": try value() ?? NSNull()] } catch {
            let e = error as NSError
            let missing = (e.domain == NSPOSIXErrorDomain && e.code == Int(ENOENT)) || (e.domain == NSCocoaErrorDomain && [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(e.code))
            return ["error": "\(e.domain) \(e.code)", "code": missing ? "ENOENT" : "EIO"]
        }
    }

    private static func check(_ result: Int32) throws { if result != 0 { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) } }

    /// On the disk when it returns, readable by this person only.
    static func write(_ path: String, _ text: String, append: Bool) throws {
        let fd = Darwin.open(path, O_WRONLY | O_CREAT | (append ? O_APPEND : O_TRUNC), 0o600)
        guard fd >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        defer { Darwin.close(fd) }
        try Data(text.utf8).withUnsafeBytes { bytes in
            var from = 0
            while from < bytes.count {
                let n = Darwin.write(fd, bytes.baseAddress! + from, bytes.count - from)
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
                from += n
            }
        }
        if fcntl(fd, F_FULLFSYNC) != 0 { try check(fsync(fd)) }
    }
}
