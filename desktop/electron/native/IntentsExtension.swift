/**
 * The Electron app's Spotlight and Shortcuts actions: an App Intents extension that holds
 * desktop/WalnutIntents.swift, because the app's own program has no Swift for the system to run.
 * It is built by build-intents-extension.sh, and only for the app that takes the place of the
 * installed one (src/flavor.json).
 *
 * It is a process of its own, sandboxed, and the system starts it without starting the app. So it
 * finds the server, starts the app and opens a task by itself.
 */
import AppIntents
import Cocoa
import ExtensionFoundation

@main
struct WalnutIntentsExtension: AppIntentsExtension {}

enum WalnutIntentsHost {
    /// The app this extension is inside: Walnut.app/Contents/Extensions/<this>.appex.
    private static let app = Bundle.main.bundleURL
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    /// The port in the running server's own lock file (src/core/instance-lock.ts), the one file of
    /// the user's the sandbox lets this process read (intents-extension.entitlements). nil: no
    /// server has started, or its data is in another folder; the usual port is asked then.
    static func port() -> Int? {
        // In a sandbox the home folder the system names is the process's own container.
        guard let user = getpwuid(getuid()), let home = user.pointee.pw_dir,
              let data = FileManager.default.contents(atPath: String(cString: home) + "/.open-walnut/server.lock.json"),
              let lock = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let port = lock["port"] as? Int, (1...65535).contains(port) else { return nil }
        return port
    }

    /// Nothing listens: start the app, out of sight, as the system does for actions that live in the
    /// app, since the app is what starts a server. One that runs already is left alone.
    @MainActor static func serverRefused() async {
        guard let id = Bundle.main.bundleIdentifier?.split(separator: ".").dropLast().joined(separator: "."),
              NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty else { return }
        let quietly = NSWorkspace.OpenConfiguration()
        quietly.activates = false
        quietly.hides = true
        _ = try? await NSWorkspace.shared.openApplication(at: app, configuration: quietly)
    }

    /// To this app by name: another copy of Walnut may answer the same links.
    @MainActor static func open(_ link: URL) async throws {
        _ = try await NSWorkspace.shared.open([link], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
    }
}
