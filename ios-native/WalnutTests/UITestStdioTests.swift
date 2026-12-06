import Darwin
import XCTest
@testable import Walnut

/// A UI-test launch's stdout and stderr go to a file (UITestStdio), so no write waits on the test
/// runner's pipe. The plumbing is aimed at descriptors of the test's own, never at the test process's
/// real stdout and stderr.
final class UITestStdioTests: XCTestCase {
    private func scratch(_ name: String) -> String {
        FileManager.default.temporaryDirectory.appendingPathComponent("stdio-\(name)-\(UUID().uuidString)").path
    }

    func testEveryDescriptorItIsGivenWritesIntoTheFile() throws {
        let path = scratch("out")
        defer { unlink(path) }
        // Two descriptors of the test's own, standing in for stdout and stderr: each starts on a pipe.
        var pipeA: [Int32] = [0, 0], pipeB: [Int32] = [0, 0]
        XCTAssertEqual(pipe(&pipeA), 0)
        XCTAssertEqual(pipe(&pipeB), 0)
        defer { [pipeA[0], pipeA[1], pipeB[0], pipeB[1]].forEach { close($0) } }

        XCTAssertTrue(UITestStdio.redirect(to: path, fds: [pipeA[1], pipeB[1]]))
        for (fd, line) in [(pipeA[1], "out line\n"), (pipeB[1], "err line\n")] {
            XCTAssertEqual(line.withCString { write(fd, $0, strlen($0)) }, line.utf8.count)
        }
        XCTAssertEqual(try String(contentsOfFile: path, encoding: .utf8), "out line\nerr line\n")
    }

    func testAnEarlierLaunchsLinesAreGone() throws {
        let path = scratch("old")
        defer { unlink(path) }
        try "the last launch's lines\n".write(toFile: path, atomically: true, encoding: .utf8)
        var ends: [Int32] = [0, 0]
        XCTAssertEqual(pipe(&ends), 0)
        defer { ends.forEach { close($0) } }

        XCTAssertTrue(UITestStdio.redirect(to: path, fds: [ends[1]]))
        XCTAssertEqual(try String(contentsOfFile: path, encoding: .utf8), "")
    }

    func testOnlyAUITestLaunchIsRedirected() throws {
        let suite = "stdio-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        // No UI-test argument (a hosted unit test, a person's run): stdout and stderr stay as they are.
        XCTAssertFalse(UITestStdio.redirectWhenUITest(defaults: defaults))
    }
}
