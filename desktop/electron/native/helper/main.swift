/**
 * What the Electron app cannot do itself, in the Swift code of the Mac app (desktop/): dictation in
 * any app with its key, its double tap on Fn, its pill and its typing, and the Claude sign-in
 * window. The app starts it when one of them is needed and talks to it over standard input and
 * output (HelperLine.swift); it ends when its input closes, so it never outlives the app.
 *
 * An app of its own inside the app (LSUIElement: no Dock icon), with its own bundle id: a second
 * process under Walnut's id could be the one macOS brings forward when someone opens Walnut. The
 * app starts it directly, so what it uses (the microphone, Accessibility) is asked for and granted
 * as Walnut's.
 *
 * It takes the dictation key and the Fn gesture only once told to (`arm`). The app says so only
 * while no installed Walnut.app runs, whose keys they are.
 */
import Cocoa

final class Helper {
    /// A test copy beside the person's apps: no key, no microphone, no question, no changed choice.
    private let quiet = ProcessInfo.processInfo.environment["WALNUT_DESKTOP_E2E_BACKGROUND"] == "1"
    private let installedApp = "com.local.walnut-desktop"
    private let copiedKey = "dictationChoicesCopied"
    private var port: Int?
    private var armed = false
    /// While the keys are ours: whether the Fn gesture really listens (macOS may not allow it).
    private var fnListens: Bool?
    private lazy var dictation = GlobalDictation(portProvider: { [weak self] in self?.port })
    private lazy var signIn = ClaudeSignInBridge(consoleURL: URL(string: "http://localhost")!)

    /// The first time, the choices the person made in the installed app; from then on its own.
    func copyChoices() {
        let own = UserDefaults.standard
        guard !quiet, !own.bool(forKey: copiedKey) else { return }
        for key in GlobalDictation.choiceKeys where own.object(forKey: key) == nil {
            if let value = CFPreferencesCopyAppValue(key as CFString, installedApp as CFString) { own.set(value, forKey: key) }
        }
        own.set(true, forKey: copiedKey)
    }

    func take(_ line: String) {
        guard let request = HelperRequest.parse(line) else {
            DesktopLogger.shared.log("helper_line_unread", fields: ["bytes": String(line.utf8.count)])
            return
        }
        let done = { (value: Any?) in HelperOutput.write(HelperLine.answer(request.id, value: value)) }
        let refuse = { (why: String) in HelperOutput.write(HelperLine.refusal(request.id, why)) }
        switch request.op {
        case "ping":
            done(nil)
        case "state":
            tellState()
            done(nil)
        case "port":
            port = HelperRequest.port(request.body)
            done(nil)
        case "arm":
            arm(request.on == true)
            done(nil)
        case "toggle":
            guard armed else { return refuse("Dictation is on in the installed Walnut app.") }
            dictation.toggle()
            done(nil)
        case "choice":
            guard !quiet, let on = request.on, choose(request.fields["name"] as? String, on) else { return refuse("unknown dictation choice") }
            tellState()
            done(nil)
        case "dictation":
            let answer = DictationShortcut.answer(
                to: request.fields,
                now: { GlobalDictation.shortcut },
                registered: { [self] in !dictation.hotKeyRefused },
                set: { [self] wanted in quiet ? "A test copy keeps the shortcut as it is." : dictation.setShortcut(wanted) })
            guard let answer else { return refuse("unknown dictation request") }
            tellState()
            done(answer)
        case "sign-in":
            guard !quiet else { return refuse("A test copy opens no terminal.") }
            signIn.openSignIn { value, error in
                if let error { refuse(error) } else { done(value) }
            }
        default:
            refuse("unknown request")
        }
    }

    private func arm(_ on: Bool) {
        let wanted = on && !quiet
        guard wanted != armed else { return }
        armed = wanted
        if wanted {
            dictation.registerHotKey()
            dictation.startFnMonitorIfEnabled()
            fnListens = GlobalDictation.doubleTapFnEnabled && CGPreflightListenEventAccess()
        } else {
            dictation.releaseKeys()
            fnListens = nil
        }
        tellState()
    }

    /// The switches of the Dictation menu (toggleInsertIntoApp and the rest in desktop/main.swift).
    private func choose(_ name: String?, _ on: Bool) -> Bool {
        switch name {
        case "doubleTapFn":
            // While another app has the keys only the choice is kept.
            if armed { fnListens = dictation.setDoubleTapFn(on) } else { GlobalDictation.doubleTapFnEnabled = on; fnListens = nil }
        case "typeIntoApp":
            GlobalDictation.typeIntoAppEnabled = on
            // Typing needs Accessibility: asked now, as the person turns it on, not during a take.
            if on && !AXIsProcessTrusted() {
                AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
            }
        case "copyToClipboard":
            GlobalDictation.copyToClipboardEnabled = on
        case "polish":
            GlobalDictation.polishEnabled = on
        default:
            return false
        }
        return true
    }

    /// What the app's Dictation menu shows.
    func tellState() {
        HelperOutput.write(HelperLine.event("state", [
            "armed": armed,
            "chord": GlobalDictation.shortcut.chord,
            "doubleTapFn": fnListens ?? GlobalDictation.doubleTapFnEnabled,
            "typeIntoApp": GlobalDictation.typeIntoAppEnabled,
            "copyToClipboard": GlobalDictation.copyToClipboardEnabled,
            "polish": GlobalDictation.polishEnabled,
        ]))
    }
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let helper = Helper()
helper.copyChoices()

// A blocked read costs nothing while nobody asks. Every request runs on the main thread, in order.
Thread.detachNewThread {
    while let line = readLine() { DispatchQueue.main.async { helper.take(line) } }
    DispatchQueue.main.async { exit(0) }
}
app.run()
