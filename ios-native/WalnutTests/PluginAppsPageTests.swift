import XCTest
@testable import Walnut

/// Settings › Apps (PluginAppsView): what the page loads, how it signs in as this phone, and
/// where it may go (PluginAppsPage). 2026-12-06, the user: "the plugin, it can be used on the
/// phone too".
final class PluginAppsPageTests: XCTestCase {
    func testLauncherIsThePairedServersPhoneLauncher() {
        XCTAssertEqual(PluginAppsPage.launcherURL(base: URL(string: "http://192.168.1.20:3456")!)?.absoluteString,
                       "http://192.168.1.20:3456/popout?view=phone-apps")
        XCTAssertEqual(PluginAppsPage.launcherURL(base: URL(string: "https://walnut.example.com/")!)?.absoluteString,
                       "https://walnut.example.com/popout?view=phone-apps")
        // A server behind a path prefix keeps it.
        XCTAssertEqual(PluginAppsPage.launcherURL(base: URL(string: "https://example.com/walnut")!)?.absoluteString,
                       "https://example.com/walnut/popout?view=phone-apps")
    }

    func testOriginReadsAsTheBrowserReadsIt() {
        XCTAssertEqual(PluginAppsPage.origin(of: URL(string: "http://127.0.0.1:52011/popout?view=phone-apps")!), "http://127.0.0.1:52011")
        XCTAssertEqual(PluginAppsPage.origin(of: URL(string: "https://Walnut.Example.com:443/x")!), "https://walnut.example.com")
        XCTAssertEqual(PluginAppsPage.origin(of: URL(string: "http://100.64.0.2:80/")!), "http://100.64.0.2")
    }

    func testThePageStaysOnItsOwnServer() {
        let page = URL(string: "http://192.168.1.20:3456/popout?view=phone-apps")!
        // Inside the page: the App, a deep link, the console a link leaves to.
        XCTAssertEqual(PluginAppsPage.navigation(to: URL(string: "http://192.168.1.20:3456/popout?view=app&app=walnut-drawing:main"), from: page, linkActivated: false), .allow)
        XCTAssertEqual(PluginAppsPage.navigation(to: URL(string: "http://192.168.1.20:3456/apps/walnut-drawing:main"), from: page, linkActivated: true), .allow)
        XCTAssertEqual(PluginAppsPage.navigation(to: URL(string: "about:blank"), from: page, linkActivated: false), .allow)
        // Another port of the same machine is another origin.
        XCTAssertEqual(PluginAppsPage.navigation(to: URL(string: "http://192.168.1.20:8080/"), from: page, linkActivated: false), .cancel)
        // A tapped link elsewhere goes to Safari; a script's redirect elsewhere goes nowhere.
        let outside = URL(string: "https://example.com/docs")!
        XCTAssertEqual(PluginAppsPage.navigation(to: outside, from: page, linkActivated: true), .openOutside(outside))
        XCTAssertEqual(PluginAppsPage.navigation(to: outside, from: page, linkActivated: false), .cancel)
        XCTAssertEqual(PluginAppsPage.navigation(to: URL(string: "javascript:alert(1)"), from: page, linkActivated: true), .cancel)
        XCTAssertEqual(PluginAppsPage.navigation(to: nil, from: page, linkActivated: true), .cancel)
    }

    func testSignInScriptWritesTheTokenOnlyOnItsOrigin() throws {
        let token = "abc\"def\\</script>\u{2028}"
        let script = try XCTUnwrap(PluginAppsPage.signInScript(token: token, origin: "http://127.0.0.1:52011"))
        XCTAssertTrue(script.contains("window.location.origin !== \"http:\\/\\/127.0.0.1:52011\"") || script.contains("window.location.origin !== \"http://127.0.0.1:52011\""))
        XCTAssertTrue(script.contains("'walnut.deviceToken'"))
        // Never renewed as a browser's sign-in: the phone's pairing stays the phone's.
        XCTAssertTrue(script.contains("setItem('walnut.deviceTokenUntil', 'never')"))
        // The token is a quoted literal: its quote and backslash cannot end the string.
        XCTAssertFalse(script.contains("abc\"def"))
        XCTAssertEqual(PluginAppsPage.jsonString(token).flatMap { try? JSONSerialization.jsonObject(with: Data("[\($0)]".utf8)) as? [String] }, [token])
        XCTAssertNil(PluginAppsPage.signInScript(token: nil, origin: "http://127.0.0.1:1"))
        XCTAssertNil(PluginAppsPage.signInScript(token: "", origin: "http://127.0.0.1:1"))
    }

    func testOnWalnutConnectThePageKeepsNoDeviceCookie() throws {
        // A cookie ignores ports: on this phone's own 127.0.0.1 it would reach any local port.
        let connect = try XCTUnwrap(PluginAppsPage.signInScript(token: "t", origin: "http://127.0.0.1:52011", keepsNoCookie: true))
        XCTAssertTrue(connect.contains("walnut_device="))
        XCTAssertTrue(connect.contains("Object.defineProperty(document, 'cookie'"))
        let lan = try XCTUnwrap(PluginAppsPage.signInScript(token: "t", origin: "http://192.168.1.20:3456"))
        XCTAssertFalse(lan.contains("defineProperty"))
    }

    func testPhoneSchemesAndNewWindows() {
        let page = URL(string: "http://192.168.1.20:3456/popout?view=phone-apps")!
        let call = URL(string: "tel:+15550100")!
        XCTAssertEqual(PluginAppsPage.navigation(to: call, from: page, linkActivated: true), .openOutside(call))
        XCTAssertEqual(PluginAppsPage.navigation(to: URL(string: "blob:http://192.168.1.20:3456/abc"), from: page, linkActivated: true), .cancel)
        // window.open('') is no page to open: it would only blank the App.
        XCTAssertFalse(PluginAppsPage.isWebURL(URL(string: "about:blank")!))
        XCTAssertTrue(PluginAppsPage.isWebURL(URL(string: "https://example.com/")!))
    }

    func testAnExportKeepsItsNameAndNoPath() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let a = PluginAppsPage.downloadDestination(suggestedFilename: "Drawing 2026-12-06.png", root: root)
        XCTAssertEqual(a.lastPathComponent, "Drawing 2026-12-06.png")
        XCTAssertTrue(a.path.hasPrefix(root.path))
        let b = PluginAppsPage.downloadDestination(suggestedFilename: "../../etc/passwd", root: root)
        XCTAssertEqual(b.lastPathComponent, "passwd")
        XCTAssertTrue(b.standardizedFileURL.path.hasPrefix(root.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: a.deletingLastPathComponent().path), "the caller makes the folder")
        XCTAssertNotEqual(a.deletingLastPathComponent(), b.deletingLastPathComponent())
        XCTAssertEqual(PluginAppsPage.downloadDestination(suggestedFilename: "  ", root: root).lastPathComponent, "export")
    }

    func testAPageDrawnAgainOpensWhereItWasOnTheNewAddress() {
        let lan = URL(string: "http://192.168.1.20:3456")!
        let connect = URL(string: "http://127.0.0.1:52011")!
        let page = URL(string: "http://192.168.1.20:3456/popout?view=app&app=walnut-drawing%3Amain")!
        let place = PluginAppsPage.place(of: page, base: lan)
        XCTAssertEqual(place, "/popout?view=app&app=walnut-drawing%3Amain")
        XCTAssertEqual(PluginAppsPage.url(of: place!, base: connect)?.absoluteString,
                       "http://127.0.0.1:52011/popout?view=app&app=walnut-drawing%3Amain")
        // A page of another server is no place to come back to.
        XCTAssertNil(PluginAppsPage.place(of: URL(string: "https://example.com/x"), base: lan))
        XCTAssertNil(PluginAppsPage.place(of: nil, base: lan))
        // A base with a path prefix keeps it on both sides.
        let proxied = URL(string: "https://example.com/walnut")!
        let p2 = PluginAppsPage.place(of: URL(string: "https://example.com/walnut/popout?view=phone-apps"), base: proxied)
        XCTAssertEqual(p2, "/popout?view=phone-apps")
        XCTAssertEqual(PluginAppsPage.url(of: p2!, base: proxied)?.absoluteString, "https://example.com/walnut/popout?view=phone-apps")
        XCTAssertNil(PluginAppsPage.url(of: "relative", base: lan))
    }

    func testTheDeviceCookieIsTheOneTheWebAppWritesAndNeverOnConnect() throws {
        // What web/src/api/device-token.ts deviceCookieLine writes: walnut_device for /api, host only, Strict.
        let lan = try XCTUnwrap(PluginAppsPage.deviceCookie(base: URL(string: "http://192.168.1.20:3456")!, token: "a b+c", onConnect: false))
        XCTAssertEqual(lan.name, "walnut_device")
        XCTAssertEqual(lan.value, "a%20b%2Bc")
        XCTAssertEqual(lan.domain, "192.168.1.20")
        XCTAssertEqual(lan.path, "/api")
        XCTAssertEqual(lan.sameSitePolicy, .sameSiteStrict)
        XCTAssertFalse(lan.isSecure)
        let tls = try XCTUnwrap(PluginAppsPage.deviceCookie(base: URL(string: "https://example.com/walnut/")!, token: "t", onConnect: false))
        XCTAssertEqual(tls.path, "/walnut/api")
        XCTAssertTrue(tls.isSecure)
        // A cookie ignores ports: on this phone's own 127.0.0.1 (Walnut Connect) there is none.
        XCTAssertNil(PluginAppsPage.deviceCookie(base: URL(string: "http://127.0.0.1:52011")!, token: "t", onConnect: true))
        XCTAssertNil(PluginAppsPage.deviceCookie(base: URL(string: "http://192.168.1.20:3456")!, token: "", onConnect: false))
        XCTAssertNil(PluginAppsPage.deviceCookie(base: URL(string: "http://192.168.1.20:3456")!, token: nil, onConnect: false))
    }

    func testBarTitleDropsTheConsoleSuffix() {
        XCTAssertEqual(PluginAppsPage.barTitle(documentTitle: "Drawing · Walnut"), "Drawing")
        XCTAssertEqual(PluginAppsPage.barTitle(documentTitle: "Apps · Walnut"), "Apps")
        XCTAssertEqual(PluginAppsPage.barTitle(documentTitle: "Walnut"), "Apps")
        XCTAssertEqual(PluginAppsPage.barTitle(documentTitle: nil), "Apps")
        XCTAssertEqual(PluginAppsPage.barTitle(documentTitle: "Rhythm"), "Rhythm")
    }
}
