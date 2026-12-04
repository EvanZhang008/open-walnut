import Cocoa
import WebKit

/**
 * Settings > Voice asks the app for the dictation key and changes it
 * (web/src/utils/dictation-shortcut.ts): the page posts `{op}` to the `walnutDictation`
 * handler and gets a promise.
 *
 *   {op: "get"}                     the key now
 *   {op: "set", chord, code}        a key press the page read: `chord` as web/src/keyboard/chords.ts
 *                                   writes it ("Cmd+Shift+D"), `code` the physical key ("KeyD")
 *   {op: "reset"}                   back to Control-Option-Command-D
 *
 * Every answer is `{chord, defaultChord, isDefault, registered, error?}`: `registered` is false
 * when macOS did not give the app the key, `error` says why a change was refused, and `chord`
 * is then the key that still works.
 *
 * Only Walnut's own page may ask, never a frame inside it (a preview, a plugin's page).
 */
final class DictationBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "walnutDictation"

    private let dictation: () -> GlobalDictation?
    private let isOwnPage: (WKScriptMessage) -> Bool
    /// Called after the key changed, so the menu shows the new one.
    private let changed: () -> Void

    init(dictation: @escaping () -> GlobalDictation?, isOwnPage: @escaping (WKScriptMessage) -> Bool, changed: @escaping () -> Void) {
        self.dictation = dictation
        self.isOwnPage = isOwnPage
        self.changed = changed
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.name == Self.handlerName, isOwnPage(message), let dictation = dictation() else {
            replyHandler(nil, "dictation is not available here")
            return
        }
        // The requests and their answers are DictationShortcut.answer (tested natively).
        let answer = DictationShortcut.answer(
            to: message.body as? [String: Any] ?? [:],
            now: { GlobalDictation.shortcut },
            registered: { !dictation.hotKeyRefused },
            set: { wanted in
                let error = dictation.setShortcut(wanted)
                changed()
                return error
            })
        guard let answer else { replyHandler(nil, "unknown dictation request"); return }
        replyHandler(answer, nil)
    }
}
