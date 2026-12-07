import Foundation

/// What the phone's plugin Apps page loads and what it lets the page do (PluginAppsView.swift).
///
/// The page is the paired Walnut's own web launcher, `/popout?view=phone-apps`
/// (web/src/popout/PopoutPhoneApps.tsx): every App a plugin added, read from the same App
/// Registry the console's Apps page reads, and a tap opens the App alone in the same page. The
/// plugin's web module runs there as it does in the console, so a plugin works on the phone with
/// no phone code of its own.
///
/// The page signs in as this phone: before any of its script runs, a user script puts the
/// phone's device token where the web app keeps a signed-in browser's (`walnut.deviceToken` in
/// localStorage, web/src/api/device-token.ts), and marks it as one the server does not renew
/// (`walnut.deviceTokenUntil = never`), so the page never trades the phone's pairing for a
/// browser sign-in. The script writes only on the paired server's own origin, the web view's
/// store is non-persistent (nothing stays on disk), and the page may navigate only inside that
/// origin: a link elsewhere opens in Safari. On Walnut Connect (a port of this phone's own
/// 127.0.0.1) the page keeps no `walnut_device` cookie: a cookie ignores ports, so any image
/// pointed at another local port would carry the token to whatever app listens there (as
/// HTMLFilePreview, which sets none there either).
///
/// No file or network, so unit tests pin each rule (PluginAppsPageTests).
enum PluginAppsPage {
    /// The launcher's address on the paired server, or nil when the base cannot take a path.
    static func launcherURL(base: URL) -> URL? {
        guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        // A base that carries a path prefix (a proxy that serves Walnut under /walnut) keeps it.
        let prefix = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.path = prefix + "/popout"
        components.queryItems = [URLQueryItem(name: "view", value: "phone-apps")]
        components.fragment = nil
        return components.url
    }

    /// `scheme://host[:port]` of a URL, as `location.origin` reads it, or nil without a host.
    static func origin(of url: URL) -> String? {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
        let defaultPort = scheme == "https" ? 443 : scheme == "http" ? 80 : nil
        let shownHost = host.contains(":") ? "[\(host)]" : host
        if let port = url.port, port != defaultPort { return "\(scheme)://\(shownHost):\(port)" }
        return "\(scheme)://\(shownHost)"
    }

    /// Whether `target` is on the same origin as the page the phone opened.
    static func isSameOrigin(_ target: URL?, as page: URL) -> Bool {
        guard let target, let a = origin(of: target), let b = origin(of: page) else { return false }
        return a == b
    }

    /// What a main-frame navigation does: stay in the page, open in Safari, or nothing.
    enum Navigation: Equatable { case allow, openOutside(URL), cancel }

    static func navigation(to target: URL?, from page: URL, linkActivated: Bool) -> Navigation {
        guard let target else { return .cancel }
        if target.scheme == "about" { return .allow }
        if isSameOrigin(target, as: page) { return .allow }
        // A real tap on a link elsewhere is the person's own move: Safari (or Mail, Phone,
        // Messages) takes it. A script's redirect or a form post elsewhere never carries the page
        // (and its token) away.
        if linkActivated, let scheme = target.scheme?.lowercased(), outsideSchemes.contains(scheme) {
            return .openOutside(target)
        }
        return .cancel
    }

    static let outsideSchemes: Set<String> = ["https", "http", "mailto", "tel", "sms"]

    /// An http(s) address: what a new window may open (an empty `window.open('')` is not one).
    static func isWebURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return scheme == "https" || scheme == "http"
    }

    /// The folder the page's exports go to (emptied each time the page opens: PluginAppsLoader).
    static var exportsRoot: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("plugin-app-exports", isDirectory: true)
    }

    /// Where an App's export is kept for the share sheet: a folder of its own under `root`, under
    /// the App's own file name with any path taken off. The caller makes the folder.
    static func downloadDestination(suggestedFilename: String, root: URL = exportsRoot) -> URL {
        let name = (suggestedFilename as NSString).lastPathComponent
            .replacingOccurrences(of: "/", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        return folder.appendingPathComponent(name.isEmpty || name == "." || name == ".." ? "export" : name)
    }

    /// Where the page was, as a path and query of its server (`/popout?view=app&app=...`), so a
    /// page drawn again (a route switch, a return from the background on Walnut Connect) opens
    /// there and not on the list. nil for an address of another server or no address.
    static func place(of page: URL?, base: URL) -> String? {
        guard let page, isSameOrigin(page, as: base),
              let components = URLComponents(url: page, resolvingAgainstBaseURL: false) else { return nil }
        let prefix = base.path.hasSuffix("/") ? String(base.path.dropLast()) : base.path
        var path = components.percentEncodedPath
        if !prefix.isEmpty, path.hasPrefix(prefix) { path = String(path.dropFirst(prefix.count)) }
        guard path.hasPrefix("/") else { return nil }
        return components.percentEncodedQuery.map { "\(path)?\($0)" } ?? path
    }

    /// `place` on another base (the address this phone uses now), or nil when it is no place.
    static func url(of place: String, base: URL) -> URL? {
        guard place.hasPrefix("/"), var components = URLComponents(url: base, resolvingAgainstBaseURL: false),
              let placed = URLComponents(string: place) else { return nil }
        let prefix = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.percentEncodedPath = prefix + placed.percentEncodedPath
        components.percentEncodedQuery = placed.percentEncodedQuery
        components.fragment = nil
        return components.url
    }

    /// The user script that signs the page in, or nil when there is nothing to sign in with.
    static func signInScript(token: String?, origin: String, keepsNoCookie: Bool = false) -> String? {
        guard let token, !token.isEmpty, let tokenLiteral = jsonString(token), let originLiteral = jsonString(origin) else { return nil }
        let noCookie = keepsNoCookie ? """

          var jar = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
          if (jar && jar.get && jar.set) {
            Object.defineProperty(document, 'cookie', {
              configurable: true,
              get: function () { return jar.get.call(document); },
              set: function (line) { if (/^\\s*walnut_device=/.test(String(line))) return; jar.set.call(document, line); }
            });
          }
        """ : ""
        return """
        (function () {
          if (window.location.origin !== \(originLiteral)) return;
          try {
            window.localStorage.setItem('walnut.deviceToken', \(tokenLiteral));
            window.localStorage.setItem('walnut.deviceTokenUntil', 'never');
          } catch (e) {}\(noCookie)
        })();
        """
    }

    /// The device cookie the page's own requests sign in with from its first request on (an
    /// image or frame the first document asks for, before the web app's own boot writes the same
    /// cookie): what `deviceCookieLine` in web/src/api/device-token.ts writes, `walnut_device`
    /// for `<prefix>/api` on the server's host only, SameSite Strict, Secure on https. nil on
    /// Walnut Connect (`onConnect`): a cookie ignores ports, and there the address is this phone's
    /// own 127.0.0.1. Built by HTMLPreviewLoader.deviceCookie, the one place the app makes it.
    static func deviceCookie(base: URL, token: String?, onConnect: Bool) -> HTTPCookie? {
        guard !onConnect else { return nil }
        let prefix = base.path.hasSuffix("/") ? String(base.path.dropLast()) : base.path
        return HTMLPreviewLoader.deviceCookie(for: base, token: token, path: prefix + "/api")
    }

    /// The page's title for the bar: the document's title without the console's " · Walnut".
    static func barTitle(documentTitle: String?) -> String {
        let raw = (documentTitle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let suffix = " · Walnut"
        let title = raw.hasSuffix(suffix) ? String(raw.dropLast(suffix.count)) : raw
        return title.isEmpty || title == "Walnut" ? "Apps" : title
    }

    /// A JavaScript string literal of `value` (JSON quoting), never raw interpolation.
    static func jsonString(_ value: String) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let array = String(data: data, encoding: .utf8) else { return nil }
        // `["…"]` → `"…"`
        return String(array.dropFirst().dropLast())
    }
}
