import Cocoa

// The dictation HUD's recording pill and its close button (desktop/DictationPillView.swift),
// with no window: nothing is put on a screen. 2026-12-04, the user, of the pill: "should have
// some button for me to close".
//
// WALNUT_PILL_SHOTS=<directory> also draws the pill (at rest, and with the pointer on the
// button) over a light and a dark desktop, as PNG files there, for a person to look at.
@main
struct DictationPillTests {
    /// A view with no window keeps each subview's layer apart, so each is drawn at its place.
    static func render(_ view: NSView, in ctx: CGContext) {
        view.layer?.render(in: ctx)
        for sub in view.subviews where !sub.isHidden {
            ctx.saveGState()
            ctx.translateBy(x: sub.frame.minX, y: sub.frame.minY)
            render(sub, in: ctx)
            ctx.restoreGState()
        }
    }

    static func draw(_ pill: DictationPillView, over desktop: NSColor, to path: String) {
        let scale: CGFloat = 3, margin: CGFloat = 28
        let size = NSSize(width: DictationPillView.size.width + margin * 2, height: DictationPillView.size.height + margin * 2)
        let ctx = CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
                            bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.scaleBy(x: scale, y: scale)
        ctx.setFillColor(desktop.cgColor)
        ctx.fill(CGRect(origin: .zero, size: size))
        ctx.translateBy(x: margin, y: margin)
        render(pill, in: ctx)
        let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
        try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
    }

    static func main() {
        let pill = DictationPillView()
        let button = pill.closeButton
        let size = DictationPillView.size
        precondition(pill.frame.size == size && size.height == 36)

        // The circle is wholly inside the pill, the same distance from its top, bottom and
        // right edge, so it sits in the round end; the bars stop short of it. Everything lands on
        // whole points, so nothing is drawn across two pixels on a 1x display.
        let frame = button.frame
        let disc = button.discFrame.offsetBy(dx: frame.minX, dy: frame.minY)
        precondition(disc.width == DictationCloseButton.discSize && disc.height == DictationCloseButton.discSize)
        precondition(pill.bounds.contains(disc))
        let inset = size.width - disc.maxX
        precondition(inset == disc.minY && inset == size.height - disc.maxY, "even inset: \(inset), \(disc)")
        precondition(inset >= 6)
        precondition(disc.minX - pill.waveFrame.maxX >= 8, "the bars stay clear of the circle")
        for value in [size.width, disc.minX, disc.minY, frame.minX] {
            precondition(value == value.rounded(), "\(value) is not a whole point")
        }
        // The place to click is the pill's whole round end, bigger than the circle that is drawn.
        precondition(frame == NSRect(x: size.width - size.height, y: 0, width: size.height, height: size.height))
        precondition(frame.minX >= pill.waveFrame.maxX, "the bars are not part of the button")

        // The pill takes the mouse only in its round end (a half circle): its middle, its edge,
        // and the circle that is drawn; never the corners of the square around the end, which
        // are the app under the pill, nor the bars or the dot.
        let endCentre = NSPoint(x: size.width - size.height / 2, y: size.height / 2)
        precondition(pill.closeButtonTakes(endCentre))
        precondition(pill.closeButtonTakes(NSPoint(x: size.width - 1, y: size.height / 2)))
        precondition(pill.closeButtonTakes(NSPoint(x: endCentre.x, y: 1)))
        precondition(pill.closeButtonTakes(NSPoint(x: disc.minX, y: disc.midY)))
        precondition(!pill.closeButtonTakes(NSPoint(x: size.width - 1, y: 1)), "the corner outside the round end")
        precondition(!pill.closeButtonTakes(NSPoint(x: size.width - 1, y: size.height - 1)))
        precondition(!pill.closeButtonTakes(NSPoint(x: pill.waveFrame.maxX - 1, y: size.height / 2)), "the last bar")
        precondition(!pill.closeButtonTakes(NSPoint(x: 16, y: size.height / 2)), "the red dot")
        precondition(!pill.closeButtonTakes(NSPoint(x: size.width + 3, y: size.height / 2)), "beside the pill")

        // A click lands on the button anywhere in the round end, and nowhere else on the pill.
        precondition(pill.hitTest(NSPoint(x: disc.midX, y: disc.midY)) === button)
        precondition(pill.hitTest(NSPoint(x: size.width - 2, y: size.height / 2)) === button)
        precondition(pill.hitTest(NSPoint(x: frame.minX + 1, y: 2)) === button)
        precondition(pill.hitTest(NSPoint(x: 16, y: size.height / 2)) !== button, "the red dot is not the button")
        precondition(pill.hitTest(NSPoint(x: pill.waveFrame.midX, y: size.height / 2)) !== button, "the bars are not the button")
        precondition(button.acceptsFirstMouse(for: nil), "the first click counts though another app is in front")

        // A press that begins and ends on the button is a close; dragged off, or never begun, is not.
        var closes = 0
        button.onPress = { closes += 1 }
        let down = NSEvent.mouseEvent(with: .leftMouseDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0,
                                      context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
        let inside = NSPoint(x: frame.width / 2, y: frame.height / 2), outside = NSPoint(x: -6, y: frame.height / 2)
        button.release(at: inside)
        precondition(closes == 0, "no press began")
        button.mouseDown(with: down)
        precondition(button.pressed)
        button.release(at: outside)
        precondition(closes == 0 && !button.pressed, "let go outside the button")
        button.mouseDown(with: down)
        button.release(at: inside)
        precondition(closes == 1)
        // The click macOS delivers: a mouse-up inside the button closes, one outside does not.
        func up(at point: NSPoint) -> NSEvent {
            NSEvent.mouseEvent(with: .leftMouseUp, location: point, modifierFlags: [], timestamp: 0, windowNumber: 0,
                               context: nil, eventNumber: 0, clickCount: 1, pressure: 0)!
        }
        // The pill stands for the window here: the event's place is in the pill's coordinates.
        button.mouseDown(with: down)
        button.mouseUp(with: up(at: NSPoint(x: frame.midX, y: frame.midY)))
        precondition(closes == 2, "a mouse-up on the button closes")
        button.mouseDown(with: down)
        button.mouseUp(with: up(at: NSPoint(x: pill.waveFrame.midX, y: frame.midY)))
        precondition(closes == 2 && !button.pressed, "a mouse-up over the bars does not")
        // The pointer leaving ends a press that was begun.
        button.pointerIsOver(true)
        button.mouseDown(with: down)
        button.pointerIsOver(false)
        precondition(!button.hovered && !button.pressed)
        button.release(at: inside)
        precondition(closes == 2)

        // VoiceOver and automation: a button with a name that says what it does, pressed with no pointer.
        precondition(button.isAccessibilityElement() && button.accessibilityRole() == .button)
        precondition(button.accessibilityLabel() == "Close dictation")
        precondition(button.accessibilityHelp() == "Close without typing. The recording stays in Settings, Voice.")
        precondition(button.toolTip == button.accessibilityHelp())
        precondition(button.accessibilityPerformPress() && closes == 3)
        // Always there to be clicked: never hidden, never see-through.
        precondition(!button.isHidden && button.alphaValue == 1 && button.superview === pill)

        // The waveform still runs beside it.
        for i in 0..<DictationPillView.barCount { pill.pushLevel(CGFloat(abs(sin(Double(i) * 0.7))) * 0.9 + 0.05) }

        if let dir = ProcessInfo.processInfo.environment["WALNUT_PILL_SHOTS"] {
            try! FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let light = NSColor(srgbRed: 0.93, green: 0.94, blue: 0.96, alpha: 1), dark = NSColor(srgbRed: 0.13, green: 0.14, blue: 0.17, alpha: 1)
            draw(pill, over: light, to: "\(dir)/pill-light.png")
            draw(pill, over: dark, to: "\(dir)/pill-dark.png")
            button.pointerIsOver(true)
            draw(pill, over: light, to: "\(dir)/pill-light-hover.png")
            draw(pill, over: dark, to: "\(dir)/pill-dark-hover.png")
            button.pointerIsOver(false)
        }
        // The pill closed under the pointer: the next take opens on a button at rest.
        button.pointerIsOver(true)
        button.mouseDown(with: down)
        pill.reset()
        precondition(!button.hovered && !button.pressed)

        print("dictation pill tests passed")
    }
}
