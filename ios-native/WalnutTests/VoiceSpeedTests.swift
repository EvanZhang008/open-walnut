import AVFoundation
import XCTest
@testable import Walnut

/// The phone's voice reads at the speed the person set (`tts.speed`).
@MainActor
final class VoiceSpeedTests: XCTestCase {
    func testTheRateFollowsWhatWasMeasured() {
        XCTAssertEqual(VoiceSpeed.rate(for: 1), AVSpeechUtteranceDefaultSpeechRate, accuracy: 0.0001)
        XCTAssertEqual(VoiceSpeed.rate(for: 1.25), 0.542, accuracy: 0.002)
        XCTAssertEqual(VoiceSpeed.rate(for: 1.5), 0.583, accuracy: 0.002)
        XCTAssertEqual(VoiceSpeed.rate(for: 0.5), 0.33, accuracy: 0.0001, "the slowest it reads")
        XCTAssertEqual(VoiceSpeed.rate(for: 9), 0.60, accuracy: 0.0001)
        let rates = stride(from: 0.5, through: 1.5, by: 0.05).map { VoiceSpeed.rate(for: $0) }
        XCTAssertEqual(rates, rates.sorted(), "a higher speed reads slower")
    }

    func testAServerWithNoSpeedReadsAsBefore() throws {
        func times(_ json: String) throws -> Double {
            try JSONDecoder().decode(WalnutAPI.VoiceSpeedStatus.self, from: Data(json.utf8)).times
        }
        XCTAssertEqual(try times(#"{"engine":"device"}"#), 1)
        XCTAssertEqual(try times(#"{"engine":"device","speed":1.25}"#), 1.25)
        XCTAssertEqual(try times(#"{"engine":"device","speed":40}"#), 1.5)
    }
}
