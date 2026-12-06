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
struct PluginAppsView: View {
    @Environment(\.dismiss) private var dismiss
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
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { dismiss() }
                            .accessibilityIdentifier("pluginApps.done")
                    }
                }
        }
        .task {
            guard loader == nil, unavailable == nil else { return }
            guard let base = AppConfig.serverURL, let token = AppConfig.token, !token.isEmpty,
                  let url = PluginAppsPage.launcherURL(base: base) else {
                unavailable = "Pair this phone with Walnut first."
                return
            }
            loader = PluginAppsLoader(url: url, token: token)
        }
    }

    @ViewBuilder
    private var content: some View {
        if let unavailable {
            ContentUnavailableView("Apps are not available", systemImage: "square.grid.2x2", description: Text(unavailable))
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
                    VStack(spacing: 12) {
                        ContentUnavailableView("Could not open Apps", systemImage: "wifi.exclamationmark", description: Text(message))
                        Button("Try again") { loader.reload() }
                            .buttonStyle(.borderedProminent)
                            .accessibilityIdentifier("pluginApps.retry")
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(uiColor: .systemBackground))
                }
            }
        } else {
            ProgressView()
        }
    }
}

/// Owns the one web view of the page: its sign-in script, its navigation rules, and what the
/// bar reads (title, whether Back has somewhere to go, whether the page loaded).
@MainActor
@Observable
final class PluginAppsLoader: NSObject {
    enum Phase: Equatable { case loading, shown, failed(String) }

    let url: URL
    let webView: WKWebView
    private(set) var phase: Phase = .loading
    private(set) var title: String?
    private(set) var canGoBack = false
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var documentNavigation: WKNavigation?

    init(url: URL, token: String) {
        self.url = url
        let config = WKWebViewConfiguration()
        // Its own store, never written to disk: the token the page holds goes when the page does.
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.allowsInlineMediaPlayback = true
        if let origin = PluginAppsPage.origin(of: url),
           let script = PluginAppsPage.signInScript(token: token, origin: origin) {
            config.userContentController.addUserScript(
                WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        AudioSilence.install(on: config)
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.allowsBackForwardNavigationGestures = true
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

    func reload() {
        phase = .loading
        if webView.url == nil { load() } else { webView.reload() }
    }

    private func load() {
        phase = .loading
        documentNavigation = webView.walnutLoad(URLRequest(url: url))
    }

    fileprivate func finished(_ navigation: WKNavigation?) {
        if phase == .loading { phase = .shown }
    }

    fileprivate func failed(_ error: Error) {
        let ns = error as NSError
        // A navigation this page cancelled itself (a link handed to Safari) is no failure.
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
        phase = .failed(ns.localizedDescription)
    }
}

extension PluginAppsLoader: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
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
            decisionHandler(.cancel)
        }
    }

    /// `window.open` and `target="_blank"`: a page of this Walnut opens here, anything else in Safari.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let target = navigationAction.request.url {
            switch PluginAppsPage.navigation(to: target, from: url, linkActivated: true) {
            case .allow: webView.load(URLRequest(url: target))
            case .openOutside(let outside): UIApplication.shared.open(outside)
            case .cancel: break
            }
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finished(navigation)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    /// The page's process ended (memory pressure while in the background): draw it again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        reload()
    }
}

private struct PluginAppsWebView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
