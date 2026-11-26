import Foundation
import os

extension AppConfig {
    /// The link last written: a return to the foreground with nothing changed costs no Keychain read.
    private static let lastMirrored = OSAllocatedUnfairLock<ExtensionLink?>(initialState: nil)

    /// Writes this app's pairing into the app group for its extensions (`ExtensionPairing`): the
    /// current address first, then the other stored routes, the token beside them. Walnut
    /// Connect's route is this app's own port, which nothing answers while the app is not
    /// running, so it is left out; a share the extension then cannot send waits in the outbox
    /// for the app. Runs on every pairing, every route change and every return to the foreground.
    static func mirrorPairingForExtensions() {
        #if DEBUG
        // A hosted test process is blackholed: its pairing is no one's and must not reach the group.
        if processServerURLOverride != nil { return }
        VaultShared.useTestKeychain(KeychainHelper.namespace == .tests)
        #endif
        // The demo's made-up server is no Walnut a share could reach.
        if DemoMode.isActive { clearMirroredPairing(); return }
        guard let token, !token.isEmpty, let current = serverURL else { return }
        let origins = extensionOrigins(current: current, routes: routes)
        guard !origins.isEmpty else { return }
        let link = ExtensionLink(origins: origins, token: token)
        guard lastMirrored.withLock({ $0 }) != link else { return }
        ExtensionPairing.save(link)
        lastMirrored.withLock { $0 = link }
    }

    /// Pure: the addresses an extension tries, best first: the current one unless it is Walnut
    /// Connect's own port, then every other route but Walnut Connect's.
    static func extensionOrigins(current: URL, routes: [ServerRoute]) -> [URL] {
        let usable = routes.filter { $0.kind != .connect }.compactMap { URL(string: normalize($0.origin)) }
        let currentIsConnect = routes.contains { $0.kind == .connect && ServerRoute.sameOrigin($0.origin, current.absoluteString) }
        return ExtensionPairing.unique((currentIsConnect ? [] : [current]) + usable)
    }

    /// Disconnect: the extensions' copy goes with the pairing.
    static func clearMirroredPairing() {
        lastMirrored.withLock { $0 = nil }
        ExtensionPairing.clear()
    }
}

/// The app's half of sharing to Walnut from another app: whatever the Share extension kept goes
/// out when the app becomes active, over the app's own current route (Walnut Connect included).
@MainActor
enum ShareOutboxSender {
    private static var running = false

    static func sendKept() {
        ShareDebug.syncFromLaunchArguments()
        AppConfig.mirrorPairingForExtensions()
        guard !running, !ShareOutbox.shared.all().isEmpty,
              let url = AppConfig.serverURL, let token = AppConfig.token, !token.isEmpty else { return }
        running = true
        let client = ShareClient(link: ExtensionLink(origins: [url], token: token))
        Task {
            let (sent, refused) = await ShareDelivery.drain(client: client)
            let left = ShareOutbox.shared.all().count
            AppLog.info("share", "kept shares sent", ["sent": String(sent), "left": String(left)])
            for why in refused { AppLog.error("share", "kept share refused by Walnut", ["why": why]) }
            running = false
        }
    }
}
