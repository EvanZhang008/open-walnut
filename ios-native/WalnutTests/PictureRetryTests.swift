import XCTest
@testable import Walnut

/// A picture of a session on another machine that could not be had because that machine was away
/// is asked for again by itself (PictureRetry.swift): the server's mark on the 404, the rule for
/// when to ask, the loader keeping no "not yet" answer, and the feed frame that says "ask now".
@MainActor
final class PictureRetryTests: XCTestCase {
    private func answer(_ status: Int, _ headers: [String: String] = [:]) -> HTTPURLResponse {
        HTTPURLResponse(url: URL(string: "https://walnut.invalid/api/v1/media")!, statusCode: status,
                        httpVersion: "HTTP/1.1", headerFields: headers)!
    }

    // MARK: - The server's mark

    func testOnlyAMarked404SaysTheMachineIsAway() {
        XCTAssertTrue(MediaRetry.saysHostAway(answer(404, ["X-Walnut-Retry": "host-away"])))
        XCTAssertTrue(MediaRetry.saysHostAway(answer(404, ["x-walnut-retry": "host-away"])), "header names are case-insensitive")
        XCTAssertFalse(MediaRetry.saysHostAway(answer(404)), "an older server, or no machine has the file: final")
        XCTAssertFalse(MediaRetry.saysHostAway(answer(404, ["X-Walnut-Retry": "something-newer"])))
        XCTAssertFalse(MediaRetry.saysHostAway(answer(200, ["X-Walnut-Retry": "host-away"])))
        XCTAssertFalse(MediaRetry.saysHostAway(answer(500, ["X-Walnut-Retry": "host-away"])))
    }

    // MARK: - When to ask again

    func testAPictureThatCameOrIsMissingIsNeverAskedAgain() {
        var retry = PictureRetryState()
        retry.answered(hostAway: false)
        XCTAssertNil(retry.nextGap)
        let before = retry
        retry.signalled()
        retry.timerFired()
        XCTAssertEqual(retry, before, "the feed's word and a late clock change nothing for it")
    }

    func testAnAwayMachineIsAskedOnAClockThatSlowsAndThenStops() {
        var retry = PictureRetryState()
        var waits: [Duration] = []
        retry.answered(hostAway: true)
        while let gap = retry.nextGap {
            waits.append(gap)
            let round = retry.round
            retry.timerFired()
            XCTAssertEqual(retry.round, round + 1, "each wait that runs out is one more ask")
            retry.answered(hostAway: true)
            XCTAssertLessThan(waits.count, 50, "the clock never stops")
        }
        XCTAssertEqual(waits, PictureRetryState.gaps)
        XCTAssertEqual(waits.first, .seconds(5))
        XCTAssertEqual(waits, waits.sorted(), "never faster than before")
        XCTAssertLessThanOrEqual(waits.max() ?? .zero, .seconds(60))
    }

    func testTheFeedsWordAsksAtOnceAndStartsTheClockOver() {
        var retry = PictureRetryState()
        retry.answered(hostAway: true)
        for _ in PictureRetryState.gaps { retry.timerFired() }
        XCTAssertNil(retry.nextGap, "the clock's asks are spent")
        let round = retry.round
        retry.signalled()
        XCTAssertEqual(retry.round, round + 1, "asked again though the clock had stopped")
        XCTAssertEqual(retry.nextGap, PictureRetryState.gaps.first)
    }

    func testAnotherPictureInTheSameViewStartsFresh() {
        var retry = PictureRetryState()
        retry.answered(hostAway: true)
        retry.timerFired()
        retry.timerFired()
        retry.restart()
        XCTAssertNil(retry.nextGap, "nothing is known about the new picture yet")
        retry.answered(hostAway: true)
        XCTAssertEqual(retry.nextGap, PictureRetryState.gaps.first)
    }

    // MARK: - The loader keeps no "not yet"

    private func scratch() throws -> (directory: URL, file: URL) {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("picture-retry-\(UUID().uuidString)", isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return (directory, directory.appendingPathComponent("shot"))
    }

    private let mediaURL = URL(string: "https://walnut.invalid/api/v1/media?path=%2Fhome%2Fdev%2Fshot.png&session=s1")!

    func testAnAwayMachineIsNotYetAndTheNextAskGetsThePicture() async throws {
        let disk = try scratch()
        let away = await AttachmentLoader.loadImage(resolved: (mediaURL, true), token: "t", diskURL: disk.file, diskDirectory: disk.directory) { _ in
            .failed(hostAway: true)
        }
        guard case .hostAway = away else { return XCTFail("expected not yet, got \(away)") }
        XCTAssertFalse(FileManager.default.fileExists(atPath: disk.file.path), "nothing is kept of an answer without a picture")

        let asked = mediaURL
        let png = DemoImage.png
        let came = await AttachmentLoader.loadImage(resolved: (mediaURL, true), token: "t", diskURL: disk.file, diskDirectory: disk.directory) { request in
            XCTAssertEqual(request.url, asked)
            return .data(png)
        }
        XCTAssertNotNil(came.image, "the machine is back: the same ask gets the picture")
        XCTAssertTrue(FileManager.default.fileExists(atPath: disk.file.path))
    }

    func testNoSuchPictureIsFinalAndOnlyThisAppsServerSpeaksOfAnAwayMachine() async throws {
        let disk = try scratch()
        let missing = await AttachmentLoader.loadImage(resolved: (mediaURL, true), token: "t", diskURL: disk.file, diskDirectory: disk.directory) { _ in
            .failed(hostAway: false)
        }
        guard case .missing = missing else { return XCTFail("expected missing, got \(missing)") }

        // A picture on some other site (no token goes there): its headers decide nothing.
        let elsewhere = await AttachmentLoader.loadImage(resolved: (URL(string: "https://example.invalid/a.png")!, false), token: nil,
                                                         diskURL: disk.file, diskDirectory: disk.directory) { _ in
            .failed(hostAway: true)
        }
        guard case .missing = elsewhere else { return XCTFail("expected missing, got \(elsewhere)") }
    }

    // MARK: - The feed's word

    func testThePicturesMayLoadFrameMovesTheKeyPictureViewsAskOn() {
        XCTAssertEqual(EventsFeedClient.mutation(event: "pictures-may-load", data: #"{"session_id":"s1"}"#), .picturesMayLoad)
        XCTAssertEqual(EventsFeedClient.mutation(event: "pictures-may-load", data: "{}"), .picturesMayLoad)

        let tasks = TasksStore(transport: MockTaskTransport())
        let before = FeedSignals.shared.picturesGeneration
        tasks._applyFeedMutationsForTesting([.picturesMayLoad])
        XCTAssertEqual(FeedSignals.shared.picturesGeneration, before &+ 1)
        // A reconnect's fresh snapshot moves it too: the frame may have been missed while away.
        // (On a hub of the test's own: a hosted test runs inside the app, whose stores listen to the shared one.)
        let hub = FeedSignals()
        hub.post(.resynced)
        XCTAssertEqual(hub.picturesGeneration, 1)
        hub.postPicturesMayLoad()
        XCTAssertEqual(hub.picturesGeneration, 2)
    }
}
