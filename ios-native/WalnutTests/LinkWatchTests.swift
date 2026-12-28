import os
import XCTest
@testable import Walnut

/// A request caught on a network the phone has left is asked again on the new one (`LinkWatch.redoing`).
@MainActor
final class LinkWatchTests: XCTestCase {
    private let wifi = SilentPhone.wifi, cellular = SilentPhone.cellular, noLink = SilentPhone.noLink

    /// Counts the tries; the first `hangs` of them never answer.
    private actor Server {
        private(set) var asked = 0
        private let hangs: Int
        init(hangs: Int) { self.hangs = hangs }
        func ask() async throws -> Int {
            asked += 1
            let mine = asked
            if mine <= hangs { try await Task.sleep(for: .seconds(60)) }
            return mine
        }
    }

    private func reached(_ server: Server, _ count: Int, line: UInt = #line) async {
        for _ in 0..<500 {
            if await server.asked >= count { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("asked fewer than \(count) times", line: line)
    }

    private func link() -> LinkWatch {
        let link = LinkWatch(monitors: false)
        link.pathChanged(wifi)
        return link
    }

    func testAnotherInterfaceAsksAgainOnceAndGivesOneAnswer() async throws {
        let link = link(), server = Server(hangs: 1)
        let answer = Task { try await link.redoing { _ in try await server.ask() } }
        await reached(server, 1)
        link.pathChanged(cellular)
        let got = try await answer.value
        XCTAssertEqual(got, 2)
        // Changes after the answer ask nothing.
        link.pathChanged(wifi)
        try await Task.sleep(for: .milliseconds(200))
        let asked = await server.asked
        XCTAssertEqual(asked, 2)
    }

    func testDownAloneWaitsAndTheSamePathBackAsksAgain() async throws {
        let link = link(), server = Server(hangs: 1)
        let answer = Task { try await link.redoing { _ in try await server.ask() } }
        await reached(server, 1)
        link.pathChanged(noLink)
        try await Task.sleep(for: .milliseconds(200))
        let whileDown = await server.asked
        XCTAssertEqual(whileDown, 1)
        link.pathChanged(wifi)
        let got = try await answer.value
        XCTAssertEqual(got, 2)
    }

    func testItAsksAgainThreeTimesAtMost() async throws {
        let link = link(), server = Server(hangs: 9)
        let answer = Task { try await link.redoing { _ in try await server.ask() } }
        for n in 1...5 {
            await reached(server, min(n, 4))
            link.pathChanged(n.isMultiple(of: 2) ? wifi : cellular)
        }
        try await Task.sleep(for: .milliseconds(300))
        let asked = await server.asked
        XCTAssertEqual(asked, 1 + LinkWatch.redos)
        answer.cancel()
        _ = await answer.result
    }

    func testTheCallersOwnCancelEndsIt() async throws {
        let link = link(), server = Server(hangs: 9)
        let answer = Task { try await link.redoing { _ in try await server.ask() } }
        await reached(server, 1)
        answer.cancel()
        link.pathChanged(cellular)
        let result = await answer.result
        XCTAssertThrowsError(try result.get())
        let asked = await server.asked
        XCTAssertEqual(asked, 1)
    }

    func testAnErrorWithNoMoveIsTheAnswer() async {
        let link = link()
        do {
            _ = try await link.redoing { _ -> Int in throw URLError(.timedOut) }
            XCTFail("no error")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .timedOut)
        }
    }

    // MARK: - The voice requests themselves

    /// Never answers the first request of a path, and answers the next.
    private final class HangsOnce: URLProtocol {
        private static let paths = OSAllocatedUnfairLock(initialState: [String]())
        static var asked: [String] { paths.withLock { $0 } }
        static func reset() { paths.withLock { $0 = [] } }
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let path = request.url?.path ?? ""
            let first = Self.paths.withLock { asked in
                defer { asked.append(path) }
                return !asked.contains(path)
            }
            guard !first, let url = request.url else { return }
            let answer = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: answer, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"text":"turn on the lights"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    func testATranscriptionCaughtOnAPathLeftIsAskedAgainAndGivesOneText() async throws {
        let url = AppConfig.processServerURLOverride, token = AppConfig.processTokenOverride
        // Not the demo's address: its own protocol would answer first.
        AppConfig.processServerURLOverride = URL(string: "https://walnut.invalid")
        AppConfig.processTokenOverride = "test"
        HangsOnce.reset()
        let shared = LinkWatch.shared
        shared.start()
        for _ in 0..<200 where shared.path == nil { try await Task.sleep(for: .milliseconds(10)) }
        let real = shared.path ?? wifi
        defer {
            AppConfig.processServerURLOverride = url
            AppConfig.processTokenOverride = token
            shared.pathChanged(real)
        }
        shared.pathChanged(real)
        let api = WalnutAPI(protocolClasses: [HangsOnce.self])
        let answer = Task { try await api.transcribeArchivedVoice(id: "take-1", origin: "https://walnut.invalid") }
        for _ in 0..<500 where HangsOnce.asked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        shared.pathChanged(.init(isUp: true, uses: "test/other"))
        let result = try await answer.value
        XCTAssertEqual(result.text, "turn on the lights")
        XCTAssertEqual(HangsOnce.asked.count, 2)
    }
}
