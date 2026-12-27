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
}
