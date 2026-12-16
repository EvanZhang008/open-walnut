import Foundation
import SafariServices

/// The Walnut extension in Safari (dist/extension/safari, the same one Chrome and Firefox run) talks
/// to Walnut over HTTP like theirs, never through the app: this answers Safari's native-messaging
/// door with nothing, which Safari requires every web extension's app extension to have.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: [String: String]()]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
