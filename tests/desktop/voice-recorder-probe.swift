// Runs voice-recorder-page.ts in the system's own WKWebView, the engine of the Mac app, and writes
// what it recorded: voice-recorder-probe <page.js> <out.json>. No microphone, and no sound: the page's
// voice goes to a stream, never to an output.
import Cocoa
import WebKit

final class Probe: NSObject, WKScriptMessageHandler {
    let out: String
    init(out: String) { self.out = out }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let text = message.body as? String else { exit(3) }
        do { try text.write(toFile: out, atomically: true, encoding: .utf8) } catch { print("write failed: \(error)"); exit(4) }
        exit(0)
    }
}

let arguments = CommandLine.arguments
guard arguments.count == 3, let script = try? String(contentsOfFile: arguments[1], encoding: .utf8) else {
    print("usage: voice-recorder-probe <page.js> <out.json>")
    exit(64)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let probe = Probe(out: arguments[2])
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.mediaTypesRequiringUserActionForPlayback = []
config.userContentController.add(probe, name: "voiceClips")
config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
// In a window on screen: a page nobody can see has its timers slowed.
let window = QuietKeyWindow(contentRect: NSRect(x: 0, y: 0, width: 320, height: 200), styleMask: [.borderless], backing: .buffered, defer: false)
let web = WKWebView(frame: window.contentLayoutRect, configuration: config)
window.contentView = web
window.orderFrontRegardless()
web.loadHTMLString("<!doctype html><title>voice recorder</title>", baseURL: URL(string: "http://localhost/"))
DispatchQueue.main.asyncAfter(deadline: .now() + 180) { print("the page recorded nothing in 180 s"); exit(2) }
app.run()
