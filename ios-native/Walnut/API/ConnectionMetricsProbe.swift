import Foundation

/// Logs each request of the API clients that had to set up a connection of its own, with what the
/// setup took: `network: new connection` (dnsMs, connectMs, tlsMs, waitMs from the fetch start to
/// the request going out, the protocol). A request on a connection the session already held logs
/// nothing, so the line is rare and each one is a first read that paid for a connection.
///
/// A client that builds its own URLSession pays for a new connection on its first read, so that
/// request can leave the device much later than one on a connection already open; the clients share
/// one session for this reason (`WalnutAPI.sharedSession`). This line says what such a wait is made
/// of on the device itself.
final class ConnectionMetricsProbe: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = ConnectionMetricsProbe()

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        guard let meta = Self.meta(metrics, url: task.originalRequest?.url) else { return }
        AppLog.info("network", "new connection", meta)
    }

    /// The fields of a request's last transaction when it set up its own connection; nil when it
    /// reused one or never went to the network.
    static func meta(_ metrics: URLSessionTaskMetrics, url: URL?) -> [String: String]? {
        guard let t = metrics.transactionMetrics.last, t.resourceFetchType == .networkLoad,
              !t.isReusedConnection else { return nil }
        return [
            "path": coarsePath(url),
            "dnsMs": ms(t.domainLookupStartDate, t.domainLookupEndDate),
            "connectMs": ms(t.connectStartDate, t.connectEndDate),
            "tlsMs": ms(t.secureConnectionStartDate, t.secureConnectionEndDate),
            "waitMs": ms(t.fetchStartDate, t.requestStartDate),
            "protocol": t.networkProtocolName ?? "-",
        ]
    }

    private static func ms(_ start: Date?, _ end: Date?) -> String {
        guard let start, let end else { return "-" }
        return String(Int((end.timeIntervalSince(start) * 1_000).rounded()))
    }

    /// The route's first three segments ("/api/v1/sessions"): never an id.
    private static func coarsePath(_ url: URL?) -> String {
        guard let url else { return "/" }
        return "/" + url.path.split(separator: "/").prefix(3).joined(separator: "/")
    }
}
