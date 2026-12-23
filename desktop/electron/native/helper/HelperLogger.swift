import Foundation

/// The logger the dictation files call. In the installed app it writes that app's own log
/// (desktop/DesktopDiagnostics.swift); here each entry goes to the Electron app, which has the log.
final class DesktopLogger {
    static let shared = DesktopLogger()

    func log(_ event: String, fields: [String: String] = [:]) {
        HelperOutput.write(HelperLine.event("log", ["name": event, "fields": fields]))
    }
}

/// Standard output, one whole line at a time from any thread.
enum HelperOutput {
    private static let lock = NSLock()

    static func write(_ line: Data) {
        lock.lock()
        defer { lock.unlock() }
        // The app is gone: standard input closes too, and that ends the helper (main.swift).
        try? FileHandle.standardOutput.write(contentsOf: line)
    }
}
