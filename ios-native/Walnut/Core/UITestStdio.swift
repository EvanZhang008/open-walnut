#if DEBUG
import Darwin
import Foundation

/// A UI-test launch (`-walnut.uiTestKeychain`, UITestLaunch) writes its standard output and error to
/// a file of its own, never to the pipe the test runner holds.
///
/// Under XCUITest the app's stdout and stderr are a pipe the runner drains, and every system log line
/// is mirrored onto stderr. On a busy CI runner that pipe filled and each write waited for it: the
/// app's main thread sat in `writev` (`_os_log_impl_mirror_to_stderr`) for 2 s at a time, five times
/// in one test, and a tap 4 pt above a segmented switch was never answered (2026-12-06, CI run
/// 47651989103, SegmentedSwitchBandUITests: the app log's stall samples). A file never blocks a writer
/// for seconds. What the app logs still reaches the failure evidence through AppLog's own upload.
/// `tests/web/ios-uitest-stdio-guard.test.ts` keeps this the first thing the app does.
enum UITestStdio {
    /// A dot name: the app's erase (Disconnect, Leave demo, a demo launch) keeps dot files in tmp
    /// (`LocalDataReset.isSystemOwned`), so the file a launch writes to stays there while it runs.
    static let fileName = ".uitest-stdio.log"

    /// Where the lines go: the app's own temporary folder, emptied at each launch.
    static var fileURL: URL { FileManager.default.temporaryDirectory.appendingPathComponent(fileName) }

    /// Points stdout and stderr at `fileURL` in a UI-test launch; anything else is left alone.
    /// Returns whether it did.
    @discardableResult
    static func redirectWhenUITest(defaults: UserDefaults = .standard) -> Bool {
        guard defaults.bool(forKey: KeychainHelper.Namespace.uiTestArgument) else { return false }
        return redirect(to: fileURL.path, fds: [STDOUT_FILENO, STDERR_FILENO])
    }

    /// Points each of `fds` at the file at `path` (made or emptied first). Pure plumbing, so a
    /// unit test can aim it at descriptors of its own.
    static func redirect(to path: String, fds: [Int32]) -> Bool {
        let file = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_APPEND, 0o644)
        guard file >= 0 else { return false }
        defer { close(file) }
        fflush(stdout)
        fflush(stderr)
        var all = true
        for fd in fds where dup2(file, fd) < 0 { all = false }
        // Line by line, so a crash loses at most the line being written.
        if fds.contains(STDOUT_FILENO) { setvbuf(stdout, nil, _IOLBF, 0) }
        return all
    }
}
#endif
