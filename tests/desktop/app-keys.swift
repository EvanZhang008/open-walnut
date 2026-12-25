// The keyboard and the other app of app-keys.mjs, for a CI Mac only.
//   app-keys target <file>        a window with one text box, in front; what the box holds goes to <file>
//   app-keys chord <key code>     Control-Option-Command and that key, once, for the whole Mac
//   app-keys fn                   the Fn key pressed twice
import Cocoa

let args = CommandLine.arguments
func post(_ code: CGKeyCode, _ down: Bool, _ flags: CGEventFlags, change: Bool = false) {
    guard let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down) else { exit(1) }
    if change { event.type = .flagsChanged }
    event.flags = flags
    event.post(tap: .cghidEventTap)
    usleep(60_000)
}

final class Target: NSObject, NSApplicationDelegate, NSTextViewDelegate {
    let file: String
    let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 500, height: 200))
    lazy var window = QuietKeyWindow(contentRect: text.frame, styleMask: [.titled], backing: .buffered, defer: false)
    init(_ file: String) { self.file = file }
    func write() { try? "\(NSApp.isActive ? "front" : "behind")\n\(text.string)".write(toFile: file, atomically: true, encoding: .utf8) }
    func applicationDidFinishLaunching(_ note: Notification) {
        window.contentView = text
        window.center()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(text)
        NSApp.activate(ignoringOtherApps: true)
        Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { [self] _ in write() }
    }
}

switch args.count > 1 ? args[1] : "" {
case "target" where args.count > 2:
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let target = Target(args[2])
    app.delegate = target
    app.run()
case "chord" where args.count > 2:
    guard let code = CGKeyCode(args[2]) else { exit(2) }
    // As a keyboard sends it: each modifier goes down and up by itself, so none stays held for what is typed next.
    let mods: [(CGKeyCode, CGEventFlags)] = [(59, .maskControl), (58, .maskAlternate), (55, .maskCommand)]
    var held: CGEventFlags = []
    for (key, flag) in mods { held.insert(flag); post(key, true, held, change: true) }
    post(code, true, held)
    post(code, false, held)
    for (key, flag) in mods.reversed() { held.remove(flag); post(key, false, held, change: true) }
case "fn":
    for _ in 0..<2 {
        post(63, true, .maskSecondaryFn, change: true)
        post(63, false, [], change: true)
    }
default:
    print("trusted to send keys: \(AXIsProcessTrusted())")
}
