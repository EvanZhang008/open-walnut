import Foundation

/// The main thread's stack: how big it is, and the deepest it has been.
///
/// Every SwiftUI draw runs on it, and SwiftUI copies whole view values into its frames, so a card with
/// many inputs, nested a few views deep, takes hundreds of kilobytes. iOS gives an app 1 MB unless its
/// binary asks for more, and a full stack kills the app with a bare signal 11: on 2026-12-29 a thread
/// card's draw did. The app asks for 8 MB (`MAIN_STACK` in project.yml), what a Mac gives. The
/// simulator gives that to any build, so it never showed this; the log says both numbers for a phone.
enum MainStack {
    struct Usage { let size: Int; let deepest: Int }

    /// Nil off the main thread. A page once used stays with the process, so the lowest page in use is
    /// the deepest point since launch.
    static func usage() -> Usage? {
        guard pthread_main_np() != 0 else { return nil }
        let main = pthread_self()
        let top = UInt(bitPattern: pthread_get_stackaddr_np(main))
        let size = pthread_get_stacksize_np(main)
        let page = Int(getpagesize())
        guard size > page, top > UInt(size), let bottom = UnsafeRawPointer(bitPattern: top - UInt(size)) else { return nil }
        var pages = [CChar](repeating: 0, count: size / page)
        guard mincore(bottom, pages.count * page, &pages) == 0 else { return nil }
        // In memory, or written out to make room: used. Other bits only say what kind of memory it is.
        let used = CChar(MINCORE_INCORE | MINCORE_PAGED_OUT)
        guard let lowest = pages.firstIndex(where: { $0 & used != 0 }) else { return nil }
        return Usage(size: size, deepest: size - lowest * page)
    }

    /// For a log line; empty when it cannot be read.
    static var logFields: [String: String] {
        guard let usage = usage() else { return [:] }
        return ["stackKB": String(usage.size / 1024), "stackDeepestKB": String(usage.deepest / 1024)]
    }
}
