/**
 * The program macOS starts as Walnut on Chromium (CFBundleExecutable). It is two things at once:
 *
 *  - Walnut's own programs without a window, the same ones and the same words as the Swift app
 *    (the end of desktop/main.swift): a server runs this file with `--session-host`,
 *    `--calendar-bridge`, `--reader-bridge` or `--desktop-update-bridge`. A server finds them by
 *    reading the flags out of this file (src/providers/desktop-app.ts), so they must be in it.
 *  - Electron, for every other launch.
 *
 * It calls into Electron's framework in this same process, which is all that Electron's own small
 * program does (shell/app/electron_main_mac.cc). It does not `execv` that program: macOS grants
 * the microphone, the calendar and Full Disk Access to the running program's signature, and the
 * update check compares it with the app on disk (DesktopUpdateBridge.probe). One file, one
 * signature, for the window and for every mode.
 *
 * ELECTRON_RUN_AS_NODE is not honoured, unlike in Electron's program: with it, any script on this
 * Mac would run with what the person granted to Walnut.
 */
import Darwin
import Foundation

// First, before any window code: a mode never becomes an app.
runSessionHostIfRequested()
runCalendarBridgeIfRequested()
runReaderBridgeIfRequested()
runDesktopUpdateBridgeIfRequested()

private func refuse(_ why: String) -> Never {
    FileHandle.standardError.write(Data("Walnut could not start: \(why)\n".utf8))
    exit(1)
}

// Electron expects 0, 1 and 2 to be open: a file it opened there would get its output.
for fd in Int32(0)...2 where fcntl(fd, F_GETFD) == -1 && errno == EBADF {
    // `open` takes the lowest free number, and those below this one are open by now.
    _ = open("/dev/null", fd == 0 ? O_RDONLY : O_WRONLY)
}

private let framework = Bundle.main.bundlePath + "/Contents/Frameworks/Electron Framework.framework/Electron Framework"
guard let handle = dlopen(framework, RTLD_NOW | RTLD_GLOBAL) else { refuse(String(cString: dlerror())) }
guard let entry = dlsym(handle, "ElectronMain") else { refuse("Electron has no ElectronMain") }
private typealias ElectronMain = @convention(c) (Int32, UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Int32
exit(unsafeBitCast(entry, to: ElectronMain.self)(CommandLine.argc, CommandLine.unsafeArgv))
