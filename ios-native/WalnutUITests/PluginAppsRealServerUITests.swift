import XCTest

/// Settings › Apps against a real paired server with the Drawing plugin installed and the
/// `phone_plugin_apps` experiment on: the row opens the plugin launcher, a tap opens Drawing
/// inside the phone, one rectangle drawn with a finger saves to Notes on that server, Back
/// returns to the list, and Done closes the page.
///
/// Its runner hands it (as TalkRealServerUITests):
///  - `WALNUT_UITEST_SERVER` / `WALNUT_UITEST_TOKEN`: a paired test server (never the user's
///    real one), reachable from the simulator, best on a non-loopback address so the page
///    signs in with the phone's token as a phone does;
///  - `WALNUT_UITEST_REAL_SERVER=1`: the opt-in.
///
/// Without them it is skipped. Screenshots are kept every half second, so the run reads as a
/// clip. 2026-12-06, the user: "the plugin, it can be used on the phone too".
final class PluginAppsRealServerUITests: XCTestCase {
    private var env: [String: String] { ProcessInfo.processInfo.environment }
    private var frame = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard env["WALNUT_UITEST_REAL_SERVER"] == "1" else {
            throw XCTSkip("needs a paired test server (WALNUT_UITEST_REAL_SERVER=1)")
        }
        guard env["WALNUT_UITEST_SERVER"] != nil, env["WALNUT_UITEST_TOKEN"] != nil else {
            throw XCTSkip("needs WALNUT_UITEST_SERVER and WALNUT_UITEST_TOKEN")
        }
    }

    private func shot(_ name: String) {
        frame += 1
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = String(format: "frame-%04d-%@", frame, name)
        a.lifetime = .keepAlways
        add(a)
    }

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", identifier)).firstMatch
    }

    /// Screenshots every half second until `done` holds or `seconds` pass.
    private func film(_ name: String, seconds: Double, until done: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            shot(name)
            if done() { return true }
            usleep(500_000)
        }
        shot(name)
        return done()
    }

    /// Whether `element` is drawn on screen, by its frame: isHittable fails the test outright on an
    /// element that exists off screen ("Activation point invalid", run 47953187066).
    private func onScreen(_ app: XCUIApplication, _ element: XCUIElement) -> Bool {
        guard element.exists else { return false }
        let f = element.frame, w = app.windows.firstMatch.frame
        return !f.isEmpty && w.intersects(f) && f.midY > w.minY && f.midY < w.maxY
    }

    /// Text inside the web view, by its words.
    private func webText(_ web: XCUIElement, _ words: String) -> XCUIElement {
        web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch
    }

    func testDrawingOpensFromSettingsAndSavesADrawing() throws {
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, UITestLaunch.pairedServer(env["WALNUT_UITEST_SERVER"] ?? ""),
            "-walnut.deviceToken", env["WALNUT_UITEST_TOKEN"] ?? "",
        ])
        app.tab(.settings).tap()
        let row = element(app, "settings.pluginApps")
        // The row shows once Settings has read the server's experiments, low in the list. Settings
        // is a List, which makes no row that is off screen, and the server's info grows the list
        // above it once it arrives: on GitHub runner runs 47910106277 and 47910431699 the row was
        // never made, or showed under the floating tab bar and then went below the fold. So it
        // scrolls the way a person does until the row is on screen, clear of the tab bar.
        let list = app.collectionViews.firstMatch.exists ? app.collectionViews.firstMatch : app.tables.firstMatch
        let tabBar = app.tabBars.firstMatch
        // By its frame, never isHittable: on a row still off screen that fails the test ("Activation
        // point invalid", run 47953187066) instead of answering false.
        let window = app.windows.firstMatch
        let clear = {
            guard row.exists else { return false }
            let f = row.frame, w = window.frame
            // Well clear of the floating tab bar, whose touch area reaches above what it draws:
            // a tap on the row just above it opened nothing (run 47967315432).
            let bottom = min(tabBar.exists ? tabBar.frame.minY - 60 : w.maxY, w.minY + w.height * 0.7)
            return !f.isEmpty && f.minY > w.minY + 100 && f.maxY < bottom
        }
        // First a few seconds at the top for the reads to land, then short slow drags of a third of
        // the screen with no fling (a swipe flung straight past the row on run 47922615269), one
        // look after each: a drag moves less than the band between the bar and the tab bar, so
        // the row cannot skip it.
        var looks = 0
        if !film("settings", seconds: 45, until: {
            if clear() { return true }
            looks += 1
            if looks > 8 && looks % 2 == 0 {
                let from = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
                from.press(forDuration: 0.1, thenDragTo: list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)),
                           withVelocity: .slow, thenHoldForDuration: 0.3)
            }
            return clear()
        }) {
            XCTFail("Settings shows no Apps row: is phone_plugin_apps on for this server?")
            return
        }
        row.tap()

        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 20), "the Apps page opened no web view")
        let drawingRow = webText(web, "Drawing")
        // The runner's throwaway Walnut serves the console from Vite's dev server, so the page
        // fetches ~2,700 source modules before it asks for the plugin list: 6 s in WebKit on a
        // Linux dev host, over 60 s in the simulator on a GitHub macOS runner (run 47983537906
        // spun on "Loading apps" for the whole minute). A paired Walnut serves the built bundle.
        XCTAssertTrue(film("launcher", seconds: 240, until: { self.onScreen(app, drawingRow) }), "the launcher never listed Drawing")
        shot("launcher-listed")
        drawingRow.tap()

        // No drawing yet on this server: start one, as a person does.
        let newDrawing = web.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "New drawing")).firstMatch
        XCTAssertTrue(film("drawing-app", seconds: 180, until: { self.onScreen(app, newDrawing) }), "Drawing never opened")
        newDrawing.tap()

        // The editor's status line says where a first stroke goes.
        let hint = webText(web, "Saved to Notes when you draw")
        XCTAssertTrue(film("drawing-open", seconds: 120, until: { hint.exists }), "Drawing never opened")
        XCTAssertTrue(element(app, "pluginApps.back").waitForExistence(timeout: 5), "no Back from the App to the list")

        // The rectangle tool, then one drag with a finger across the canvas.
        let rectangle = web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", "Rectangle")).firstMatch
        XCTAssertTrue(rectangle.waitForExistence(timeout: 10), "no Rectangle tool")
        rectangle.tap()
        shot("rectangle-tool")
        let from = web.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
        let to = web.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.6))
        from.press(forDuration: 0.15, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.1)

        // The status line reads exactly "Saved" only once the server took the write
        // (DrawingWorkspace.tsx STATUS_TEXT). A CONTAINS match also took "Unsaved changes" and
        // passed run 47992778861 before anything was saved.
        let saved = web.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", "Saved")).firstMatch
        let unsaved = webText(web, "Unsaved changes")
        XCTAssertTrue(film("saving", seconds: 60, until: { saved.exists && !hint.exists && !unsaved.exists }), "the drawing never saved")
        shot("saved")

        // Back to the list, then Done closes the page.
        element(app, "pluginApps.back").tap()
        XCTAssertTrue(film("back-to-list", seconds: 60, until: { webText(web, "Drawing").exists && !element(app, "pluginApps.back").exists }))
        element(app, "pluginApps.done").tap()
        XCTAssertTrue(film("closed", seconds: 10, until: { self.onScreen(app, row) }))
    }
}
