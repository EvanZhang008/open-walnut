import Foundation
import Security

/// Where this phone reaches its Walnut, for an extension: the addresses best first and the device
/// token. The app keeps the copy (`ExtensionPairing.save`); the AutoFill extension and the Share
/// extension read it, since iOS starts them in their own process, which cannot read the app's own
/// defaults or Keychain.
struct ExtensionLink: Equatable, Sendable {
    /// Never empty: the app's current address first, then its other routes that reach Walnut
    /// without the app running (Walnut Connect's route is this app's own port, so it is left out).
    var origins: [URL]
    var token: String

    var primary: URL { origins[0] }
}

/// The app's pairing, mirrored into the app group while the phone is paired: the addresses in the
/// group's defaults, the token in the group's Keychain under its own service (Passwords' Remove
/// from this iPhone deletes every vault item, and must not take the Share extension's link with it).
enum ExtensionPairing {
    /// The first address. The key Passwords' copy used, so an AutoFill extension started before the
    /// app ran again after an update still finds it.
    private static let urlKey = "walnut.vault.serverURL"
    private static let moreKey = "walnut.ext.moreURLs"
    private static let tokenAccount = "device-token"

    /// The service the token is kept under: its own beside the vault's, and a test run's own
    /// beside a person's (`VaultShared.useTestKeychain`).
    private static var service: String { VaultShared.keychainService + ".pairing" }

    static func save(_ link: ExtensionLink) {
        guard !link.origins.isEmpty, !link.token.isEmpty else { return }
        // The token first: a reader between the two writes finds the new token with the old
        // addresses (the same Walnut), never the addresses without a token.
        let data = Data(link.token.utf8)
        if VaultKeychain.getPlain(account: tokenAccount, service: service) != data {
            // Readable after the first unlock, while the phone is locked too, as Passwords' copy was.
            try? VaultKeychain.setPlain(data, account: tokenAccount, service: service, accessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly)
        }
        let defaults = VaultShared.defaults
        defaults.set(link.primary.absoluteString, forKey: urlKey)
        defaults.set(link.origins.dropFirst().map(\.absoluteString), forKey: moreKey)
    }

    static func load() -> ExtensionLink? {
        let defaults = VaultShared.defaults
        guard let raw = defaults.string(forKey: urlKey), let first = URL(string: raw) else { return nil }
        let more = (defaults.stringArray(forKey: moreKey) ?? []).compactMap(URL.init(string:))
        // The vault service's copy: where an older app kept the token, until it runs again.
        guard let data = VaultKeychain.getPlain(account: tokenAccount, service: service) ?? VaultKeychain.getPlain(account: VaultKeychain.tokenAccount),
              let token = String(data: data, encoding: .utf8), !token.isEmpty else { return nil }
        return ExtensionLink(origins: unique([first] + more), token: token)
    }

    static func clear() {
        VaultShared.defaults.removeObject(forKey: urlKey)
        VaultShared.defaults.removeObject(forKey: moreKey)
        VaultKeychain.delete(account: tokenAccount, service: service)
        VaultKeychain.delete(account: VaultKeychain.tokenAccount)
    }

    /// Pure: the addresses in order, each once (same scheme, host and port).
    static func unique(_ urls: [URL]) -> [URL] {
        var seen = Set<String>()
        return urls.filter { seen.insert(key($0)).inserted }
    }

    private static func key(_ url: URL) -> String {
        "\(url.scheme?.lowercased() ?? "")://\(url.host?.lowercased() ?? ""):\(url.port ?? -1)\(url.path)"
    }
}
