import SwiftUI
import UIKit
import WebKit

/// Settings › Apps: the Apps the paired Walnut's plugins add, run on the phone.
///
/// Shown only while the experiment `phone_plugin_apps` is on (src/core/experimental.ts) and
/// never in the demo, which has no server to run a plugin. The row opens `PluginAppsView` full
/// screen: a plugin App often draws or drags, and a sheet's swipe-down would fight it. The page
/// that holds the List presents it (`pluginAppsCover`): a cover attached to a Section inside a
/// List never came up when its row was tapped (GitHub runner run 47976107506).
struct PluginAppsSettingsSection: View {
    @Binding var open: Bool

    var body: some View {
        Section {
            Button {
                open = true
            } label: {
                HStack {
                    Label("Apps", systemImage: "square.grid.2x2")
                        .foregroundStyle(Color.primary)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .accessibilityIdentifier("settings.pluginApps")
        } footer: {
            Text("Apps your plugins add to Walnut, on this phone.")
        }
    }
}

extension View {
    /// The plugin Apps page, full screen, presented by the page that holds the Settings List.
    func pluginAppsCover(isPresented: Binding<Bool>) -> some View {
        fullScreenCover(isPresented: isPresented) { PluginAppsView() }
    }
}

/// The plugin launcher and the App opened from it, in one web view signed in as this phone
/// (PluginAppsPage.swift says what it loads and what it may do). Back goes from an App to the
/// list (the page's own history); Done closes the page.
///
/// The page lives only as long as its address is the one this phone uses now: a route switch
/// (home Wi-Fi to Walnut Connect) draws it again on the new address, and on Walnut Connect,
/// whose address is a port of this phone's own 127.0.0.1, the page is dropped while the app is
/// in the background (iOS may hand the port to another app then) and drawn again, through the
/// check that this app holds the port, when it comes back. Before it is dropped the page gets a
/// moment to save what it has not saved yet, and it comes back where it was, not on the list.
struct PluginAppsView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(ConnectionStore.self) private var connection
    @State private var loader: PluginAppsLoader?
    @State private var unavailable: String?
    /// Where a page drawn again opens (`PluginAppsPage.place`), and the export it offered.
    @State private var resumePlace: String?
    @State private var keptFile: URL?

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(loader.map { PluginAppsPage.barTitle(documentTitle: $0.title) } ?? "Apps")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        if let loader, loader.canGoBack {
                            Button {
                                loader.goBack()
                            } label: {
                                Label("Back", systemImage: "chevron.left")
                            }
                            .accessibilityIdentifier("pluginApps.back")
                        }
                    }
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if let file = loader?.savedFile {
                            ShareLink(item: file) {
                                Label("Share \(file.lastPathComponent)", systemImage: "square.and.arrow.up")
                            }
                            .accessibilityIdentifier("pluginApps.share")
                        }
                        Button("Done") { dismiss() }
                            .accessibilityIdentifier("pluginApps.done")
                    }
                }
        }
        .task { open() }
        .onChange(of: connection.serverURL) { _, _ in
            // Another route answers now: the page's address is the old one.
            guard let current = loader, current.base != AppConfig.serverURL else { return }
            drop(current)
            open()
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background:
                guard let current = loader, WalnutConnect.shared.isConnectURL(current.url) else { return }
                // The port is still this app's while it finishes in the background: let the page
                // save, then drop it before iOS can hand the port to another app.
                let task = UIApplication.shared.beginBackgroundTask(withName: "plugin-apps-settle")
                Task { @MainActor in
                    await current.settle()
                    if loader === current { drop(current) }
                    UIApplication.shared.endBackgroundTask(task)
                }
            case .active:
                if loader == nil { open() }
            default:
                break
            }
        }
    }

    private func drop(_ current: PluginAppsLoader) {
        resumePlace = PluginAppsPage.place(of: current.webView.url, base: current.base) ?? resumePlace
        keptFile = current.savedFile ?? keptFile
        loader = nil
    }

    private func open() {
        guard loader == nil else { return }
        guard let base = AppConfig.serverURL, let token = AppConfig.token, !token.isEmpty,
              let launcher = PluginAppsPage.launcherURL(base: base) else {
            unavailable = "Pair this phone with Walnut first."
            return
        }
        unavailable = nil
        let resumed = resumePlace.flatMap { PluginAppsPage.url(of: $0, base: base) }
        loader = PluginAppsLoader(base: base, url: launcher, startAt: resumed, token: token, savedFile: keptFile)
    }

    @ViewBuilder
    private var content: some View {
        if let unavailable {
            WalnutEmptyState(title: "Apps are not available", hint: unavailable, systemImage: "square.grid.2x2")
        } else if let loader {
            ZStack {
                // Inside the safe area: an App's own bottom bar stays clear of the home indicator.
                PluginAppsWebView(webView: loader.webView)
                    .accessibilityIdentifier("pluginApps.web")
                switch loader.phase {
                case .loading:
                    ProgressView()
                        .accessibilityIdentifier("pluginApps.loading")
                case .shown:
                    EmptyView()
                case .failed(let message):
                    WalnutEmptyState(title: "Could not open Apps", hint: message, systemImage: "wifi.exclamationmark",
                                     actionTitle: "Try again", actionIdentifier: "pluginApps.retry",
                                     action: { loader.reload() })
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(uiColor: .systemBackground))
                }
            }
        } else {
            ProgressView()
        }
    }
}

/// Owns the one web view of the page: its sign-in script, its navigation rules, its downloads,
/// and what the bar reads (title, whether Back has somewhere to go, whether the page loaded).
@MainActor
@Observable
final class PluginAppsLoader: NSObject {
    enum Phase: Equatable { case loading, shown, failed(String) }

    /// The server address the page was opened on.
    let base: URL
    /// The launcher's address: the page's origin, and where Try again goes.
    let url: URL
    let webView: WKWebView
    /// Where the first load goes: the launcher, or the place a page drawn again was at.
    private let startAt: URL
    private(set) var phase: Phase = .loading
    private(set) var title: String?
    private(set) var canGoBack = false
    /// The last file the App saved (an export): the bar offers to share it.
    private(set) var savedFile: URL?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var documentNavigation: WKNavigation?
    /// Each download's file, from where WebKit was told to write it.
    @ObservationIgnored private var downloads: [ObjectIdentifier: URL] = [:]
    @ObservationIgnored private var connectRetry: Task<Void, Never>?
    @ObservationIgnored private var cookieGuard: ConnectCookieGuard?
    /// The page's device cookie, set before each load; nil on Walnut Connect.
    @ObservationIgnored private let deviceCookie: HTTPCookie?
    /// Counts loads, so a cookie that lands after a newer load began does not load the old target.
    @ObservationIgnored private var loadCount = 0

    init(base: URL, url: URL, startAt: URL? = nil, token: String, savedFile: URL? = nil) {
        self.base = base
        self.url = url
        self.startAt = startAt.flatMap { PluginAppsPage.isSameOrigin($0, as: url) ? $0 : nil } ?? url
        self.savedFile = savedFile.flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
        let config = WKWebViewConfiguration()
        // Its own store, never written to disk: the token the page holds goes when the page does.
        config.websiteDataStore = .nonPersistent()
        let onConnect = WalnutConnect.shared.isConnectURL(url)
        self.deviceCookie = PluginAppsPage.deviceCookie(base: base, token: token, onConnect: onConnect)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.allowsInlineMediaPlayback = true
        if let origin = PluginAppsPage.origin(of: url),
           let script = PluginAppsPage.signInScript(token: token, origin: origin,
                                                    keepsNoCookie: onConnect) {
            config.userContentController.addUserScript(
                WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        AudioSilence.install(on: config)
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        // No edge swipe for Back: a stroke that starts at a drawing's left edge would leave the App.
        webView.allowsBackForwardNavigationGestures = false
        #if DEBUG
        webView.isInspectable = true
        #endif
        self.webView = webView
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if onConnect {
            // Also from the store's side: a cookie a frame wrote still never stays (the script
            // guards the page itself).
            let guardian = ConnectCookieGuard()
            config.websiteDataStore.httpCookieStore.add(guardian)
            cookieGuard = guardian
        }
        if self.savedFile == nil { try? FileManager.default.removeItem(at: PluginAppsPage.exportsRoot) }
        observations = [
            webView.observe(\.title, options: [.initial, .new]) { [weak self] view, _ in
                let title = view.title
                Task { @MainActor in self?.title = title }
            },
            webView.observe(\.canGoBack, options: [.initial, .new]) { [weak self] view, _ in
                let back = view.canGoBack
                Task { @MainActor in self?.canGoBack = back }
            },
        ]
        load(self.startAt)
    }

    deinit {
        connectRetry?.cancel()
    }

    func goBack() {
        if webView.canGoBack { webView.goBack() }
    }

    /// Try again: the launcher's address afresh, never a reload of whatever the view shows.
    func reload() {
        load(url)
    }

    /// Give the page a moment to save: until nothing in it is marked unsaved
    /// (`data-walnut-unsaved`, web/src/utils/unsaved-work.ts), at most about three seconds.
    func settle() async {
        let probe = "!!document.querySelector('[data-walnut-unsaved]')"
        for _ in 0..<12 {
            let unsaved = (try? await webView.evaluateJavaScript(probe)) as? Bool ?? false
            if !unsaved { return }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
    }

    private func load(_ target: URL) {
        connectRetry?.cancel()
        loadCount += 1
        let thisLoad = loadCount
        // On Walnut Connect the page goes only to a port this app holds (walnutLoad would draw a
        // "getting ready" page instead, which reads as loaded and has no way back here).
        guard WalnutConnect.shared.maySend(to: target) else {
            documentNavigation = nil
            phase = .failed("Walnut Connect is getting ready. Try again in a moment.")
            // It usually is within a few seconds of coming back: go again by itself once it is.
            connectRetry = Task { @MainActor [weak self] in
                for _ in 0..<15 {
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    guard let self, !Task.isCancelled else { return }
                    if WalnutConnect.shared.maySend(to: target) { self.load(target); return }
                }
            }
            return
        }
        phase = .loading
        documentNavigation = nil
        // The device cookie first (not on Walnut Connect): the store answers asynchronously, and a
        // load issued before it lands sends the page's first images and frames without it.
        guard let cookie = deviceCookie else {
            documentNavigation = webView.walnutLoad(Self.request(target))
            return
        }
        webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
            guard let self, self.loadCount == thisLoad, self.phase == .loading else { return }
            self.documentNavigation = self.webView.walnutLoad(Self.request(target))
        }
    }

    fileprivate func finished(_ navigation: WKNavigation?) {
        if phase == .loading { phase = .shown }
    }

    fileprivate func failed(_ navigation: WKNavigation?, _ error: Error) {
        let ns = error as NSError
        // A navigation this page cancelled itself (a link handed to Safari, a download) is no failure.
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
        // A later move inside a page that works says nothing over it.
        guard phase == .loading || navigation === documentNavigation else { return }
        phase = .failed(ns.localizedDescription)
    }

    /// The first page went somewhere this view does not follow (another origin): say so.
    fileprivate func refusedWhileLoading() {
        if phase == .loading {
            phase = .failed("This Walnut sent the page to another address, which the phone does not open here.")
        }
    }

    /// A page request of this Walnut: marked as a test run under automation (TestRunMark), so
    /// the page a UI test opens is a test's. The page's own requests sign in with the token the
    /// sign-in script put in its storage.
    private static func request(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.markTestRun()
        return request
    }

    fileprivate func saved(_ file: URL) {
        savedFile = file
    }
}

extension PluginAppsLoader: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // An export (`<a download>`, a blob or data link): a file the bar offers to share.
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        // A frame inside the page (a plugin's own embed) loads what it loads; it cannot move the page.
        guard navigationAction.targetFrame?.isMainFrame != false else {
            decisionHandler(.allow)
            return
        }
        switch PluginAppsPage.navigation(to: navigationAction.request.url, from: url,
                                         linkActivated: navigationAction.navigationType == .linkActivated) {
        case .allow:
            decisionHandler(.allow)
        case .openOutside(let target):
            UIApplication.shared.open(target)
            decisionHandler(.cancel)
        case .cancel:
            refusedWhileLoading()
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.canShowMIMEType { decisionHandler(.allow); return }
        // The page itself answered as a file: that is no page to show (a proxy in the way).
        if navigationResponse.isForMainFrame && phase == .loading {
            phase = .failed("This Walnut answered with a file instead of the page.")
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let file = PluginAppsPage.downloadDestination(suggestedFilename: suggestedFilename)
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        } catch {
            completionHandler(nil)
            return
        }
        downloads[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) { saved(file) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        AppLog.warn("pluginApps", "export failed", ["error": error.localizedDescription])
    }

    /// `window.open` and `target="_blank"`: a page of this Walnut opens here, a web page elsewhere
    /// in Safari, and nothing else (an empty window would only blank the App).
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let target = navigationAction.request.url, PluginAppsPage.isWebURL(target) else { return nil }
        switch PluginAppsPage.navigation(to: target, from: url, linkActivated: true) {
        case .allow: webView.walnutLoad(Self.request(target))
        case .openOutside(let outside): UIApplication.shared.open(outside)
        case .cancel: break
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finished(navigation)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(navigation, error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(navigation, error)
    }

    /// The page's process ended (memory pressure while in the background): draw it again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        load(PluginAppsPage.place(of: webView.url, base: base).flatMap { PluginAppsPage.url(of: $0, base: base) } ?? url)
    }
}

/// On Walnut Connect: removes a `walnut_device` cookie the moment the page's store holds one (a
/// cookie ignores ports, so on this phone's own 127.0.0.1 it would reach any local port).
private final class ConnectCookieGuard: NSObject, WKHTTPCookieStoreObserver {
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        cookieStore.getAllCookies { cookies in
            for cookie in cookies where cookie.name == "walnut_device" { cookieStore.delete(cookie) }
        }
    }
}

private struct PluginAppsWebView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
