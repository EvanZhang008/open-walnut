import SwiftUI
import XCTest
@testable import Walnut

/// What a panel over the voice bar says of voice mode, and which panels say it.
@MainActor
final class VoicePanelStripTests: XCTestCase {
    private func status(
        _ phase: VoiceModeController.Phase, handsFree: Bool = true, sayingAck: Bool = false, paused: Bool = false, working: Bool = false
    ) -> VoicePanelStatus {
        VoicePanelStatus(phase: phase, handsFree: handsFree, sayingAck: sayingAck, pausedByPerson: paused, working: working)
    }

    func testEachPhaseHasItsWords() {
        XCTAssertEqual(status(.listening), .listening)
        XCTAssertEqual(status(.transcribing), .sending)
        XCTAssertEqual(status(.waiting), .working)
        XCTAssertEqual(status(.speaking), .speaking)
        XCTAssertEqual(status(.speaking, sayingAck: true), .working, "the quick first sentence is no answer")
        XCTAssertEqual(status(.ready), .listening, "between two takes")
        XCTAssertEqual(status(.ready, paused: true, working: true), .paused)
        XCTAssertEqual(status(.ready, handsFree: false), .paused, "a tap opens the next take")
        XCTAssertEqual(status(.ready, handsFree: false, working: true), .working)
        XCTAssertEqual(VoicePanelStatus(phase: .waiting, handsFree: true, sayingAck: false, pausedByPerson: false, working: true, needsAnswer: true), .needsAnswer)
        XCTAssertEqual(VoicePanelStatus(phase: .listening, handsFree: true, sayingAck: false, pausedByPerson: false, working: true, needsAnswer: true), .listening)
    }

    func testOnlyAPanelOverTheBarSaysIt() {
        let around = UUID(), over = UUID(), air = VoiceOnAir()
        let voice = VoiceModeController(sessionID: "s", rows: []) { _ in true }
        defer { voice.shutDown() }
        XCTAssertNil(air.covered(by: over), "voice mode is off")
        var offs = 0
        air.on(.init(voice: voice, inside: [around], working: false, needsAnswer: false) { offs += 1 })
        XCTAssertNil(air.covered(by: around), "the sheet the session itself is in")
        air.covered(by: over)?.turnOff()
        XCTAssertEqual(offs, 1)
        let next = VoiceModeController(sessionID: "t", rows: []) { _ in true }
        defer { next.shutDown() }
        air.on(.init(voice: next, inside: [over], working: false, needsAnswer: false) {})
        XCTAssertTrue(air.covered(by: UUID())?.voice === next, "the newest one, in a sheet over the first")
        XCTAssertTrue(air.covered(by: over)?.voice === voice, "that sheet still covers the first")
        air.off(next)
        XCTAssertTrue(air.covered(by: UUID())?.voice === voice, "the first goes on once the second closed")
        air.off(voice)
        XCTAssertNil(air.covered(by: over))
        XCTAssertFalse(air.isOn)
    }

    /// A list in a panel ends at the strip, so its last row comes up whole; with voice off it runs to the
    /// foot of the screen as it always did (2026-12-28: a task's last row came to rest behind the strip).
    func testAListInAPanelEndsAtTheStrip() throws {
        let off = try listInAPanel()
        XCTAssertEqual(off.strip, 0)
        XCTAssertEqual(off.listFrame.maxY, off.screen.maxY, accuracy: 1, "no strip: the list fills the panel")

        let voice = VoiceModeController(sessionID: "s", rows: []) { _ in true }
        defer { voice.shutDown() }
        VoiceOnAir.shared.on(.init(voice: voice, inside: [], working: false, needsAnswer: false) {})
        defer { VoiceOnAir.shared.off(voice) }
        let on = try listInAPanel()
        XCTAssertGreaterThanOrEqual(on.strip, 44)
        XCTAssertLessThanOrEqual(on.lastRowFoot, on.screen.maxY - on.safeFoot - on.strip + 1, "the last row rests behind the strip")
    }

    private struct Panel: View {
        let strip: (CGFloat) -> Void
        @Environment(\.voiceStripHeight) private var height

        var body: some View {
            NavigationStack {
                ScrollView { VStack { ForEach(0..<60, id: \.self) { Text("Row \($0)").frame(height: 44) } } }
            }
            .onChange(of: height, initial: true) { _, now in strip(now) }
        }
    }

    /// A panel on the screen, and where its list's last row rests once scrolled to the end.
    private func listInAPanel() throws -> (screen: CGRect, safeFoot: CGFloat, listFrame: CGRect, lastRowFoot: CGFloat, strip: CGFloat) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        var strip: CGFloat = 0
        window.rootViewController = UIHostingController(rootView: Panel { strip = $0 }.voicePanelStrip())
        window.isHidden = false
        defer { window.isHidden = true }
        for _ in 0..<10 {
            window.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        }
        func lists(_ view: UIView) -> [UIScrollView] { (view as? UIScrollView).map { [$0] } ?? view.subviews.flatMap(lists) }
        let list = try XCTUnwrap(lists(window).first { $0.contentSize.height > 1000 }, "no list on the screen")
        let frame = list.convert(list.bounds, to: window)
        return (window.bounds, window.safeAreaInsets.bottom, frame, frame.maxY - list.adjustedContentInset.bottom, strip)
    }
}
