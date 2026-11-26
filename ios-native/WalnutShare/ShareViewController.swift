import SwiftUI
import UIKit

/// The Share extension's entry (Info.plist `NSExtensionPrincipalClass`): iOS starts it when the
/// person picks Walnut in another app's share sheet, and it shows `ShareComposerView` with what
/// was shared.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let model = ShareComposerModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        let root = ShareComposerView(model: model) { [weak self] in self?.finish() }
        let host = UIHostingController(rootView: root)
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        Task { await model.start(items: items) }
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}
