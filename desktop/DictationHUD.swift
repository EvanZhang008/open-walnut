import Cocoa

/**
 * Floating status panel at the bottom of the active screen (with a small gap),
 * where macOS's own dictation pill lives — that is where users' eyes already go.
 * While recording it is a dark pill with live waveform bars driven by the mic's
 * metering (DictationPillView.swift); every other state is a notice card.
 *
 * It is a non-activating panel on purpose: dictation is used while another app
 * has focus, and stealing focus to say "Listening…" would defeat the point.
 *
 * The recording pill carries one control, a round close button at its right end (2026-12-04,
 * the user: "should have some button for me to close"). A click on it reaches the app without
 * bringing it forward and without taking the keyboard from the app in front; `onClose` is what
 * it does (GlobalDictation ends the take with nothing typed). Every other click on the pill
 * goes through to the app under it, and the message card takes no clicks at all.
 */
final class DictationHUD {
    enum Style {
        case recording, working, done, error
    }

    private var panel: NSPanel?
    /// The recording pill; a message shows in `noticeCard` (NoticeCardView).
    private var pill: DictationPillView?
    private var hideWork: DispatchWorkItem?
    private var noticeCard: NoticeCardView?
    /// The pill's close button was pressed.
    var onClose: (() -> Void)?

    private let messageSize = NSSize(width: 380, height: 44)
    /// Gap between the HUD and the bottom edge of the visible screen area.
    private let bottomGap: CGFloat = 26

    // MARK: Waveform mode (recording)

    func showWaveform() {
        buildIfNeeded()
        hideWork?.cancel()
        guard let p = panel, let pill = pill else { return }
        pill.reset()
        if p.contentView !== pill { p.contentView = pill }
        var frame = p.frame
        frame.size = DictationPillView.size
        p.setFrame(frame, display: false)
        layout()
        followPointer()
        p.orderFrontRegardless()
    }

    /// Feed one metering sample (0…1) to the pill while it is the one showing.
    func pushLevel(_ level: CGFloat) {
        guard let pill = pill, panel?.contentView === pill else { return }
        pill.pushLevel(level)
        followPointer()
    }

    /// The pill takes a click only on its close button: everywhere else a click goes through to
    /// the app under it, as it always did (the pill sits over the bottom of the front window,
    /// where a message box often is). A window takes the mouse or ignores it as a whole, so the
    /// pill looks where the pointer is on every meter tick (20 a second) and takes the mouse
    /// only while it is over the button; the same look tells the button to brighten.
    private func followPointer() {
        guard let p = panel, let pill = pill, p.contentView === pill else { return }
        // The pill fills the panel, so the panel's coordinates are the pill's.
        let over = pill.closeButtonTakes(p.convertPoint(fromScreen: NSEvent.mouseLocation))
        if p.ignoresMouseEvents == over { p.ignoresMouseEvents = !over }
        pill.closeButton.pointerIsOver(over)
    }

    func hide() {
        hideWork?.cancel()
        panel?.orderOut(nil)
    }

    // MARK: Message mode (transcribing / done / error)

    func show(_ message: String, style: Style, autoHide: TimeInterval?) {
        buildIfNeeded()
        guard let p = panel else { return }
        p.ignoresMouseEvents = true
        // A message is a notice: the same card as every Walnut notice (NoticeCardView), at the
        // bottom left where every notice shows. Only the live waveform stays a pill of its own.
        let card: NoticeCardView
        if let made = noticeCard {
            card = made
        } else {
            card = NoticeCardView(blending: .behindWindow)
            // Its width is the HUD's; its height follows its words (one or two lines).
            card.widthAnchor.constraint(equalToConstant: messageSize.width).isActive = true
            noticeCard = card
        }
        let face = Self.face(of: message, style: style)
        card.set(title: "Dictation", status: face.status, tone: face.tone, line: face.line, symbol: face.symbol)
        let width = messageSize.width
        card.layoutSubtreeIfNeeded()
        let fit = card.fittingSize
        if p.contentView !== card { p.contentView = card }
        let height = max(44, ceil(fit.height))
        p.setFrame(NSRect(x: p.frame.minX, y: p.frame.minY, width: width, height: height), display: false)
        layout(bottomLeft: true)
        p.orderFrontRegardless()
        hideWork?.cancel()
        guard let seconds = autoHide else { return }
        let work = DispatchWorkItem { [weak self] in self?.panel?.orderOut(nil) }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    /// How a dictation message reads on the card: "Inserted: words" is the status "Inserted" and the
    /// words; a step on its way is its own status; a failure says so and why.
    static func face(of message: String, style: Style) -> (status: String, line: String, tone: NoticeCardView.Tone, symbol: String) {
        switch style {
        case .recording: return ("Listening", "", .live, "mic.fill")
        case .working: return (message, "", .live, "waveform")
        case .done:
            if let r = message.range(of: ": ") {
                return (String(message[..<r.lowerBound]), String(message[r.upperBound...]), .ok, "checkmark")
            }
            return ("Done", message, .ok, "checkmark")
        case .error: return ("Not done", message, .warn, "exclamationmark.triangle.fill")
        }
    }

    // MARK: Plumbing

    private func buildIfNeeded() {
        guard panel == nil else { return }
        let p = NSPanel(contentRect: NSRect(origin: .zero, size: messageSize),
                        styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
        p.isFloatingPanel = true
        p.level = .statusBar
        p.hidesOnDeactivate = false
        p.isOpaque = false
        p.backgroundColor = .clear
        p.ignoresMouseEvents = true
        // A click on the close button never makes the panel key: the keyboard stays where it was.
        p.becomesKeyOnlyIfNeeded = true
        // The pill shows while another app is the active one: its button's hint must show then too.
        p.allowsToolTipsWhenApplicationIsInactive = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

        let made = DictationPillView()
        made.closeButton.onPress = { [weak self] in self?.onClose?() }
        pill = made
        panel = p
    }

    /// On whichever screen has the mouse, so it shows where the user is working on a
    /// multi-display setup: the live waveform bottom-centre (as the system's own dictation pill),
    /// a message card at the bottom left, where every Walnut notice shows.
    private func layout(bottomLeft: Bool = false) {
        guard let p = panel else { return }
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main
        guard let frame = screen?.visibleFrame else { return }
        let size = p.frame.size
        p.setFrameOrigin(bottomLeft
            ? NoticeCardView.bottomLeftOrigin(in: frame)
            : NSPoint(x: frame.midX - size.width / 2, y: frame.minY + bottomGap))
    }
}
