import SwiftUI
import UIKit
import WebKit

/// Settings › Apps: the Apps the paired Walnut's plugins add, run on the phone.
///
/// Shown only while the experiment `phone_plugin_apps` is on (src/core/experimental.ts) and
/// never in the demo, which has no server to run a plugin. The row opens `PluginAppsView` full
/// screen: a plugin App often draws or drags, and a sheet's swipe-down would fight it.
struct PluginAppsSettingsSection: View {
    @State private var open = false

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
        .fullScreenCover(isPresented: $open) {
            PluginAppsView()
        }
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
/// check that this app holds the port, when it comes back.
struct PluginAppsView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(ConnectionStore.self) private var connection
    @State private var loader: PluginAppsLoader?
    @State private var unavailable: String?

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
            loader = nil
            open()
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background:
                if let current = loader, WalnutConnect.shared.isConnectURL(current.url) { loader = nil }
            case .active:
                if loader == nil { open() }
            default:
                break
            }
        }
    }

    private func open() {
        guard loader == nil else { return }
        guard let base = AppConfig.serverURL, let token = AppConfig.token, !token.isEmpty,
              let url = PluginAppsPage.launcherURL(base: base) else {
            unavailable = "Pair this phone with Walnut first."
            return
        }
        unavailable = nil
        loader = PluginAppsLoader(base: base, url: url, token: token)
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
    let url: URL
    let webView: WKWebView
    private(set) var phase: Phase = .loading
    private(set) var title: String?
    private(set) var canGoBack = false
    /// The last file the App saved (an export): the bar offers to share it.
    private(set) var savedFile: URL?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var documentNavigation: WKNavigation?

    init(base: URL, url: URL, token: String) {
        self.base = base
        self.url = url
        let config = WKWebViewConfiguration()
        // Its own store, never written to disk: the token the page holds goes when the page does.
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.allowsInlineMediaPlayback = true
        if let origin = PluginAppsPage.origin(of: url),
           let script = PluginAppsPage.signInScript(token: token, origin: origin,
                                                    keepsNoCookie: WalnutConnect.shared.isConnectURL(url)) {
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
        load()
    }

    func goBack() {
        if webView.canGoBack { webView.goBack() }
    }

    /// Try again: the launcher's address afresh, never a reload of whatever the view shows.
    func reload() {
        load()
    }

    private func load() {
        // On Walnut Connect the page goes only to a port this app holds (walnutLoad would draw a
        // "getting ready" page instead, which reads as loaded and has no way back here).
        guard WalnutConnect.shared.maySend(to: url) else {
            documentNavigation = nil
            phase = .failed("Walnut Connect is getting ready. Try again in a moment.")
            return
        }
        phase = .loading
        documentNavigation = webView.walnutLoad(URLRequest(url: url))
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
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        completionHandler(PluginAppsPage.downloadDestination(suggestedFilename: suggestedFilename))
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let file = download.progress.fileURL { saved(file) }
    }

    /// `window.open` and `target="_blank"`: a page of this Walnut opens here, a web page elsewhere
    /// in Safari, and nothing else (an empty window would only blank the App).
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let target = navigationAction.request.url, PluginAppsPage.isWebURL(target) else { return nil }
        switch PluginAppsPage.navigation(to: target, from: url, linkActivated: true) {
        case .allow: webView.load(URLRequest(url: target))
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
        load()
    }
}

private struct PluginAppsWebView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
