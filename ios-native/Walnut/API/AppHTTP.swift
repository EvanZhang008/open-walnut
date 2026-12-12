import Foundation

/// The app keeps no HTTP cache. Every answer it loads is a paired server's (API replies, letter
/// bodies, recordings, session files, attachments), and what it keeps it keeps in its own stores,
/// which Disconnect erases (`LocalDataReset`). A response in `URLCache` was one more copy for the
/// erase to chase: a transfer that finished around the erase wrote its response after it, and on
/// the iOS 26.0 simulator `removeAllCachedResponses()` left such a response readable (2026-11-15,
/// `PostEraseLogTests`). `tests/web/ios-no-http-cache-guard.test.ts` keeps every session here.
extension URLSessionConfiguration {
    /// No cache to write to, and no cached answer read for a request.
    func keepingNoHTTPCache() -> URLSessionConfiguration {
        urlCache = nil
        requestCachePolicy = .reloadIgnoringLocalCacheData
        return self
    }
}

enum AppHTTP {
    /// The shared cache, the one left that the app's code does not build: a framework that loads
    /// through `URLSession.shared` writes there. It keeps nothing, in memory or on disk, because
    /// a response that had been in its memory a moment could not be taken out again: on the iOS
    /// 26.2 simulator one stored 300 ms or more before `removeCachedResponse(for:)`,
    /// `removeAllCachedResponses()`, `removeCachedResponses(since:)` or a memory capacity of zero
    /// and back was still served 2 s after each (2026-12-12; not measured on a device), so one
    /// written just after Disconnect outlived every pass of the erase (`PostEraseLogTests`, 18
    /// runs in 30). Called first thing at launch, before anything can load. What an older version
    /// left in the default cache's database on disk is removed first, through the cache that
    /// owns it: the erase's passes reach only the cache that replaces it.
    static func keepNoSharedCache() {
        URLCache.shared.removeAllCachedResponses()
        URLCache.shared = URLCache(memoryCapacity: 0, diskCapacity: 0, directory: nil)
    }

    /// The session for the loads that used `URLSession.shared` (the log upload, letter bodies,
    /// recordings, session media): the same defaults, keeping no cache, with the demo's protocol.
    static let session = URLSession(configuration: DemoMode.configured(URLSessionConfiguration.default.keepingNoHTTPCache()))
}
