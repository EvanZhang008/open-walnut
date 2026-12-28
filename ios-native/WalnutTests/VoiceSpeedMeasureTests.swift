import AVFoundation
import XCTest
@testable import Walnut

/// How many times faster iOS's own voices speak at each `AVSpeechUtterance.rate`: the rate is no multiple,
/// so the reading speed the person sets (`tts.speed`) needs this table. The sound goes into memory
/// (`write`), never to a device.
@MainActor
final class VoiceSpeedMeasureTests: XCTestCase {
    private func seconds(_ text: String, _ voice: AVSpeechSynthesisVoice, rate: Float) async -> Double {
        let synthesizer = AVSpeechSynthesizer()
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        utterance.rate = rate
        final class Sum: @unchecked Sendable { var seconds = 0.0; var done = false }
        let sum = Sum()
        let ended = expectation(description: "written at \(rate)")
        synthesizer.write(utterance) { buffer in
            guard let pcm = buffer as? AVAudioPCMBuffer, !sum.done else { return }
            if pcm.frameLength == 0 {
                sum.done = true
                ended.fulfill()
            } else {
                sum.seconds += Double(pcm.frameLength) / pcm.format.sampleRate
            }
        }
        await fulfillment(of: [ended], timeout: 60)
        return sum.seconds
    }

    func testHowMuchFasterEachRateIs() async throws {
        let texts = [
            ("en-US", "The staging deploy is done, and the three tests that failed this morning pass now. Do you want me to send it to production?"),
            ("zh-CN", "\u{6D4B}\u{8BD5}\u{73AF}\u{5883}\u{7684}\u{90E8}\u{7F72}\u{5DF2}\u{7ECF}\u{5B8C}\u{6210}\u{FF0C}\u{4ECA}\u{5929}\u{65E9}\u{4E0A}\u{5931}\u{8D25}\u{7684}\u{4E09}\u{4E2A}\u{6D4B}\u{8BD5}\u{73B0}\u{5728}\u{90FD}\u{901A}\u{8FC7}\u{4E86}\u{3002}\u{4F60}\u{8981}\u{6211}\u{628A}\u{5B83}\u{53D1}\u{5230}\u{6B63}\u{5F0F}\u{73AF}\u{5883}\u{5417}\u{FF1F}"),
        ]
        var measured = 0
        for (language, text) in texts {
            guard let voice = SpeechOutput.voice(for: language) else {
                print("voice-speed \(language): no voice here")
                continue
            }
            let usual = await seconds(text, voice, rate: AVSpeechUtteranceDefaultSpeechRate)
            guard usual > 0 else { continue }
            var last = 0.0
            for rate in stride(from: Float(0.30), through: 0.66, by: 0.03) {
                let times = usual / (await seconds(text, voice, rate: rate))
                print("voice-speed \(language) \(voice.identifier) rate \(String(format: "%.2f", rate)) times \(String(format: "%.3f", times))")
                XCTAssertGreaterThanOrEqual(times, last - 0.02, "a higher rate reads slower")
                last = times
            }
            measured += 1
        }
        try XCTSkipIf(measured == 0, "no voice of iOS's own on this machine")
    }
}
