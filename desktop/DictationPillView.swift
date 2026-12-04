import Cocoa

/**
 * The recording pill of the dictation HUD (DictationHUD.swift): a dark, fully round pill with
 * a red dot, the live waveform, and a round close button at its right end (2026-12-04, the
 * user: "should have some button for me to close").
 *
 * A view of its own, with no window in it, so tests/desktop/dictation-pill-tests.swift lays it
 * out, presses its button and draws it to a picture without putting anything on a screen.
 */
final class DictationPillView: NSView {
    static let barCount = 26
    private static let barWidth: CGFloat = 3
    private static let barGap: CGFloat = 2.5
    private static let height: CGFloat = 36
    /// The dot's part of the pill, from its left edge to the first bar.
    private static let dotSpan: CGFloat = 24
    private static let barsSpan = CGFloat(barCount) * (barWidth + barGap) - barGap
    /// Clear space between the last bar and the button's circle; with the half point the bars
    /// end on, the pill's width and the circle land on whole points.
    private static let closeGap: CGFloat = 9.5
    /// The button is the pill's whole round end (a square as tall as the pill), with its circle
    /// drawn in the middle: the same distance from the pill's top, bottom and right.
    private static let closeInset = (height - DictationCloseButton.discSize) / 2
    static let size = NSSize(width: dotSpan + barsSpan + closeGap + DictationCloseButton.discSize + closeInset, height: height)

    let closeButton = DictationCloseButton()
    private let dot = NSView()
    private let wave = NSView()
    private var bars: [CALayer] = []
    private var levels = Array(repeating: CGFloat(0), count: DictationPillView.barCount)

    init() {
        super.init(frame: NSRect(origin: .zero, size: Self.size))
        wantsLayer = true
        // Dark pill reads as "live" and matches the system dictation indicator.
        layer?.cornerRadius = Self.height / 2
        layer?.borderWidth = 1
        layer?.backgroundColor = NSColor.black.withAlphaComponent(0.82).cgColor
        layer?.borderColor = NSColor.white.withAlphaComponent(0.12).cgColor
        layer?.shadowOpacity = 0.22
        layer?.shadowRadius = 10
        layer?.shadowOffset = CGSize(width: 0, height: -2)

        dot.frame = NSRect(x: 12, y: (Self.height - 9) / 2, width: 9, height: 9)
        dot.wantsLayer = true
        dot.layer?.cornerRadius = 4.5
        dot.layer?.backgroundColor = NSColor.systemRed.cgColor
        addSubview(dot)

        wave.frame = NSRect(x: Self.dotSpan, y: 0, width: Self.barsSpan, height: Self.height)
        wave.wantsLayer = true
        addSubview(wave)
        bars = (0..<Self.barCount).map { _ in
            let bar = CALayer()
            bar.backgroundColor = NSColor.white.withAlphaComponent(0.92).cgColor
            bar.cornerRadius = Self.barWidth / 2
            wave.layer?.addSublayer(bar)
            return bar
        }

        closeButton.frame = NSRect(x: Self.size.width - Self.height, y: 0, width: Self.height, height: Self.height)
        addSubview(closeButton)
        renderBars()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// Whether a click at `point` (the pill's coordinates) is the close button's: anywhere in
    /// the pill's round end, which is a half circle, never the corners of the square around it
    /// (those are the app under the pill).
    func closeButtonTakes(_ point: NSPoint) -> Bool {
        let radius = Self.height / 2
        let centre = NSPoint(x: Self.size.width - radius, y: radius)
        return hypot(point.x - centre.x, point.y - centre.y) <= radius
    }

    /// The part of the pill the bars are drawn in, for the test of what the button stays clear of.
    var waveFrame: NSRect { wave.frame }

    /// A new take starts from a flat line, and a button nobody points at.
    func reset() {
        levels = Array(repeating: 0, count: Self.barCount)
        renderBars()
        closeButton.rest()
    }

    /// Feed one metering sample (0…1). The history scrolls left so the pill
    /// reads as a live waveform, not a symmetric VU meter.
    func pushLevel(_ level: CGFloat) {
        levels.removeFirst()
        levels.append(level)
        renderBars()
    }

    private func renderBars() {
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.05)
        for (i, bar) in bars.enumerated() {
            let height = 3 + levels[i] * (Self.height - 16)
            bar.frame = CGRect(x: CGFloat(i) * (Self.barWidth + Self.barGap),
                               y: (Self.height - height) / 2,
                               width: Self.barWidth,
                               height: height)
        }
        CATransaction.commit()
    }
}

/**
 * The round close button at the end of the recording pill: a quiet circle with a cross, a
 * shade brighter under the pointer. Its view is the pill's whole round end, so the place to
 * click is as big as the end while the circle stays small. The HUD tells it when the pointer
 * is over it (the pill lets every other click through to the app under it), it takes the
 * first click though the app is not in front, and VoiceOver and automation can press it by name.
 */
final class DictationCloseButton: NSView {
    /// The circle that is drawn.
    static let discSize: CGFloat = 20
    static let label = "Close dictation"
    /// Says what closing does, since it is not the same as stopping with the key.
    static let hint = "Close without typing. The recording stays in Settings, Voice."

    var onPress: (() -> Void)?
    private let disc = CALayer()
    private let cross = CAShapeLayer()
    private(set) var hovered = false { didSet { if hovered != oldValue { paint() } } }
    private(set) var pressed = false { didSet { if pressed != oldValue { paint() } } }

    init() {
        super.init(frame: .zero)
        wantsLayer = true
        disc.cornerRadius = Self.discSize / 2
        layer?.addSublayer(disc)
        // The cross is two strokes, drawn here rather than a symbol image: the same on every macOS.
        let centre = Self.discSize / 2, arm: CGFloat = 3.5
        let path = CGMutablePath()
        path.move(to: CGPoint(x: centre - arm, y: centre - arm))
        path.addLine(to: CGPoint(x: centre + arm, y: centre + arm))
        path.move(to: CGPoint(x: centre - arm, y: centre + arm))
        path.addLine(to: CGPoint(x: centre + arm, y: centre - arm))
        cross.path = path
        cross.lineWidth = 1.6
        cross.lineCap = .round
        cross.fillColor = nil
        disc.addSublayer(cross)
        toolTip = Self.hint
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(Self.label)
        setAccessibilityHelp(Self.hint)
        paint()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// Where the circle is drawn, in the view's own coordinates: its middle.
    var discFrame: NSRect {
        NSRect(x: (bounds.width - Self.discSize) / 2, y: (bounds.height - Self.discSize) / 2, width: Self.discSize, height: Self.discSize)
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        // Placed here, not in layout(): a view with no window (the test's) is never laid out.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        disc.frame = discFrame
        cross.frame = disc.bounds
        CATransaction.commit()
    }

    private func paint() {
        let fill: CGFloat = pressed ? 0.34 : hovered ? 0.26 : 0.14
        // No fade: the pointer's own move is the feedback.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        disc.backgroundColor = NSColor.white.withAlphaComponent(fill).cgColor
        cross.strokeColor = NSColor.white.withAlphaComponent(hovered || pressed ? 1 : 0.82).cgColor
        CATransaction.commit()
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    /// The HUD says whether the pointer is over the button (DictationHUD.followPointer).
    func pointerIsOver(_ over: Bool) {
        hovered = over
        if !over { pressed = false }
    }

    /// The pill went away under the pointer (its own press closed it): the next take must not
    /// open on a button that still looks pointed at.
    func rest() {
        hovered = false
        pressed = false
    }

    override func mouseDown(with event: NSEvent) { pressed = true }
    override func mouseUp(with event: NSEvent) { release(at: convert(event.locationInWindow, from: nil)) }

    /// The button comes up at `point` (its own coordinates): a press that began here and ended
    /// here is a click, as every button reads one; dragged off before letting go is not.
    func release(at point: NSPoint) {
        let wasPressed = pressed
        pressed = false
        if wasPressed && bounds.contains(point) { onPress?() }
    }

    override func accessibilityPerformPress() -> Bool {
        onPress?()
        return true
    }
}
