import Foundation
import os
import XCTest
@testable import Walnut

/// One press that starts a session is one start, however often it is sent (`StartPresses`).
final class StartPressesTests: XCTestCase {
    private let suite = "start-presses-tests"
    private var defaults: UserDefaults!
    private var savedURL: URL?
    private var savedToken: String?
    private let garden = KeptWrites.Pairing(tag: "garden", era: 0)
    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    override func setUp() {
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
        savedURL = AppConfig.processServerURLOverride
        savedToken = AppConfig.processTokenOverride
        AppConfig.processServerURLOverride = URL(string: "https://garden.invalid")
        AppConfig.processTokenOverride = "garden-key"
        AppPrefs.defaults.removeObject(forKey: StartPresses.key)
        Answers.reset()
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        AppPrefs.defaults.removeObject(forKey: StartPresses.key)
        AppConfig.processServerURLOverride = savedURL
        AppConfig.processTokenOverride = savedToken
    }

    private func body(_ words: String = "Water the beds", cwd: String = "/garden/beds", host: String? = "devbox", model: String? = nil) -> WalnutAPI.CreateSessionBody {
        WalnutAPI.createSessionBody(cwd: cwd, host: host, message: words, taskId: nil, mode: nil, model: model)
    }

    private func press(_ body: WalnutAPI.CreateSessionBody, path: String = "/sessions", pairing: KeptWrites.Pairing? = nil, after: TimeInterval = 0) throws -> StartPresses.Press {
        try StartPresses.press(path, body, pairing: pairing ?? garden, now: start.addingTimeInterval(after), in: defaults)
    }

    // MARK: - Whose id it is

    func testTheSameDraftPressedAgainIsTheSamePress() throws {
        let first = try press(body())
        XCTAssertEqual(try press(body(), after: 90).id, first.id)
        // A later run reads it from the phone: nothing else holds it.
        XCTAssertNotNil(defaults.data(forKey: StartPresses.key))
    }

    func testAnythingChangedInTheDraftIsAnotherPress() throws {
        let first = try press(body()).id
        let others = [
            try press(body("Water the rows")).id, try press(body(cwd: "/garden/rows")).id, try press(body(host: "newdev")).id,
            try press(body(model: "opus")).id, try press(body(), path: "/tasks/bed-1/start").id,
            try press(body(), pairing: KeptWrites.Pairing(tag: "garden", era: 1)).id,
        ]
        XCTAssertFalse(others.contains(first))
        XCTAssertEqual(Set(others).count, others.count)
    }

    func testAnAnsweredPressIsOver() throws {
        let first = try press(body())
        let beside = try press(body("Trim the rows"))
        StartPresses.over(first, now: start, in: defaults)
        XCTAssertNotEqual(try press(body()).id, first.id)
        XCTAssertEqual(try press(body("Trim the rows")).id, beside.id, "another unanswered press went with it")
    }

    func testTheSameWordsLaterAreANewStart() throws {
        let first = try press(body())
        XCTAssertEqual(try press(body(), after: StartPresses.keptFor - 1).id, first.id)
        XCTAssertNotEqual(try press(body(), after: 2 * StartPresses.keptFor).id, first.id)
    }

    func testNoWordsAreKeptAndTheListStaysShort() throws {
        for n in 0..<(StartPresses.most + 5) { _ = try press(body("Water bed \(n)")) }
        let data = try XCTUnwrap(defaults.data(forKey: StartPresses.key))
        XCTAssertEqual(try JSONDecoder().decode([StartPresses.Press].self, from: data).count, StartPresses.most)
        XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("Water"))
    }

    func testOnlyAnAnswerThatDecidesEndsIt() {
        func server(_ status: Int, _ code: String) -> APIError {
            .server(status: status, code: code, message: "No.", serverHash: nil, serverContent: nil)
        }
        let open: [Error] = [
            APIError.network(underlying: URLError(.timedOut)), APIError.cancelled, APIError.badResponse, APIError.rateLimited, CancellationError(),
            server(503, "bridge_offline"), server(504, "start_unconfirmed"), server(500, "internal"), server(408, "timeout"),
        ]
        for error in open { XCTAssertTrue(StartPresses.staysOpen(error), "\(error)") }
        let over: [Error] = [
            APIError.notConfigured, APIError.unauthorized, server(400, "cwd_missing"), server(409, "host_unreachable"),
            // The server says to check and then start anew; its id would be refused for good.
            server(409, "op_cut_by_restart"), server(409, "op_id_reused"),
        ]
        for error in over { XCTAssertFalse(StartPresses.staysOpen(error), "\(error)") }
    }

    // MARK: - On the wire

    /// Answers each request with the next of `script` (nil: no answer comes) and keeps the id it came with.
    private final class Answers: URLProtocol {
        private struct State { var script: [(Int, String)?] = []; var ids: [String] = [] }
        private static let state = OSAllocatedUnfairLock(initialState: State())
        static var ids: [String] { state.withLock { $0.ids } }
        static func reset(_ script: [(Int, String)?] = []) { state.withLock { $0 = State(script: script) } }

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let id = request.value(forHTTPHeaderField: "x-walnut-op-id") ?? "none"
            let answer = Self.state.withLock { state -> (Int, String)? in
                state.ids.append(id)
                return state.script.isEmpty ? nil : state.script.removeFirst()
            }
            guard let (status, json) = answer else {
                client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
                return
            }
            let head = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(json.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private let started = (201, #"{"sessionId":"s-1","taskId":"t-1","title":"Water the beds"}"#)

    func testALostAnswerKeepsTheIdAndTheAnswerEndsIt() async throws {
        Answers.reset([nil, (503, #"{"error":{"code":"bridge_offline","message":"Away."}}"#), started, started])
        let api = WalnutAPI(protocolClasses: [Answers.self])
        for _ in 0..<2 {
            do {
                _ = try await api.launchSession(cwd: "/garden/beds", host: "devbox", message: "Water the beds")
                XCTFail("nothing answered this press")
            } catch {}
        }
        for _ in 0..<2 { _ = try await api.launchSession(cwd: "/garden/beds", host: "devbox", message: "Water the beds") }
        let ids = Answers.ids
        XCTAssertEqual(ids.count, 4)
        XCTAssertTrue(ids[0].hasPrefix("op-ios-"), ids[0])
        XCTAssertEqual(ids[1], ids[0])
        XCTAssertEqual(ids[2], ids[0])
        XCTAssertNotEqual(ids[3], ids[0], "a start made after an answered one is a new press")
    }

    func testARefusedStartGetsANewIdNextTime() async throws {
        Answers.reset([(400, #"{"error":{"code":"cwd_missing","message":"No such folder."}}"#), started])
        let api = WalnutAPI(protocolClasses: [Answers.self])
        do {
            _ = try await api.launchAsk(taskId: "t-1", message: "Water the beds")
            XCTFail("the start was refused")
        } catch {}
        _ = try await api.launchAsk(taskId: "t-1", message: "Water the beds")
        XCTAssertEqual(Set(Answers.ids).count, 2)
    }
}
