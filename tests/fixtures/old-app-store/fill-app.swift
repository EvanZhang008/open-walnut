// Stands for the old Mac app in old-app-store-check.sh: a real .app with a bundle id of its own,
// whose web view loads fill.html from a server, as the console is loaded, and quits.
import AppKit
import WebKit

let app = NSApplication.shared
// OPEN=1: counts as an open app, as the real one does, with no window, no Dock icon and no focus.
app.setActivationPolicy(ProcessInfo.processInfo.environment["OPEN"] == "1" ? .accessory : .prohibited)
// --run: starts that program with the arguments after it, as the app that replaces the old one starts
// the exporter, and ends as it does.
if let at = CommandLine.arguments.firstIndex(of: "--run") {
    let child = Process()
    child.executableURL = URL(fileURLWithPath: CommandLine.arguments[at + 1])
    child.arguments = CommandLine.arguments[(at + 2)...].map { $0 == "MYSELF" ? String(getpid()) : $0 }
    child.terminationHandler = { ended in exit(ended.terminationStatus) }
    // Once this app is known to macOS as running.
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { try! child.run() }
    app.run()
}
let config = WKWebViewConfiguration()
config.websiteDataStore = .default()
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 100, height: 100), configuration: config)
web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
let timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { timer in
    guard let title = web.title, title == "filled" || title.hasPrefix("failed") else { return }
    print(Bundle.main.bundleIdentifier ?? "no id", title)
    // WebKit writes localStorage to the disk a moment later.
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { exit(title == "filled" ? 0 : 1) }
    timer.invalidate()
}
DispatchQueue.main.asyncAfter(deadline: .now() + 40) { print("too slow"); exit(1) }
withExtendedLifetime(timer) { app.run() }
