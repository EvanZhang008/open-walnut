import XCTest
@testable import Walnut

/// Answers each request from a script, by address, and keeps what it was asked.
private final class ShareStubProtocol: URLProtocol {
    enum Answer { case network, status(Int, [String: Any]) }
    nonisolated(unsafe) static var answers: [String: [Answer]] = [:]
    nonisolated(unsafe) static var seen: [(url: URL, body: [String: Any])] = []

    static func reset() { answers = [:]; seen = [] }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        var body: [String: Any] = [:]
        if let stream = request.httpBodyStream {
            stream.open()
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 64 * 1024)
            while stream.hasBytesAvailable {
                let n = stream.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                data.append(buffer, count: n)
            }
            stream.close()
            body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        } else if let data = request.httpBody {
            body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        }
        Self.seen.append((url, body))
        let host = "\(url.host ?? ""):\(url.port ?? 0)"
        let answer = Self.answers[host]?.isEmpty == false ? Self.answers[host]!.removeFirst() : .network
        switch answer {
        case .network:
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
        case .status(let status, let json):
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: json))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() {}
}

final class ShareExtensionTests: XCTestCase {
    private var root: URL!
    private var outbox: ShareOutbox!

    override func setUp() {
        super.setUp()
        root = FileManager.default.temporaryDirectory.appendingPathComponent("share-tests-\(UUID().uuidString)")
        outbox = ShareOutbox(root: root)
        ShareStubProtocol.reset()
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
        ShareStubProtocol.reset()
        super.tearDown()
    }

    private func client(_ origins: [String]) -> ShareClient {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.protocolClasses = [ShareStubProtocol.self]
        return ShareClient(link: ExtensionLink(origins: origins.map { URL(string: $0)! }, token: "tok"), session: URLSession(configuration: config))
    }

    private let task = ShareRecipient(taskId: "t-1", title: "Weekend groceries", kind: .task, project: "Home")

    // MARK: - Outbox

    func testOutboxKeepsPicturesAndWordsUntilRemoved() throws {
        let kept = try outbox.add(recipient: .ceo, text: "Look at this", images: [Data([1, 2, 3]), Data([4])])
        XCTAssertEqual(outbox.all().map(\.id), [kept.id])
        XCTAssertEqual(outbox.share(kept.id)?.text, "Look at this")
        XCTAssertEqual(outbox.imageData(of: kept), [Data([1, 2, 3]), Data([4])])
        outbox.remove(kept.id)
        XCTAssertTrue(outbox.all().isEmpty)
    }

    func testOutboxListsOldestFirstAndSkipsAShareStillBeingWritten() throws {
        let later = try outbox.add(recipient: .ceo, text: "b", images: [], now: Date(timeIntervalSince1970: 200))
        let earlier = try outbox.add(recipient: .ceo, text: "a", images: [], now: Date(timeIntervalSince1970: 100))
        // A folder with pictures but no manifest yet: a share another process is writing.
        try FileManager.default.createDirectory(at: root.appendingPathComponent("half"), withIntermediateDirectories: true)
        try Data([9]).write(to: root.appendingPathComponent("half/image-0.jpg"))
        XCTAssertEqual(outbox.all().map(\.id), [earlier.id, later.id])
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("half").path), "a share being written is left alone")
        _ = outbox.all(now: Date().addingTimeInterval(ShareOutbox.claimLifetime + 60))
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("half").path), "a share no process finished is swept")
    }

    func testOnlyOneClaimHoldsAShareUntilItIsReleasedOrStale() throws {
        let kept = try outbox.add(recipient: .ceo, text: "x", images: [])
        XCTAssertTrue(outbox.claim(kept.id))
        XCTAssertFalse(outbox.claim(kept.id), "a second sender must wait")
        XCTAssertTrue(outbox.claim(kept.id, now: Date().addingTimeInterval(ShareOutbox.claimLifetime + 1)), "a dead sender's claim expires")
        outbox.release(kept.id)
        XCTAssertTrue(outbox.claim(kept.id))
    }

    func testRemoveAllEmptiesTheOutbox() throws {
        try outbox.add(recipient: .ceo, text: "x", images: [Data([1])])
        outbox.removeAll()
        XCTAssertTrue(outbox.all().isEmpty)
    }

    // MARK: - Who it can go to

    func testRecipientsSkipTheServersCeoRowAndKeepKinds() {
        let rows: [[String: Any]] = [
            ["id": "main-1", "title": "Main", "kind": "ceo"],
            ["id": "vp-1", "title": "Walnut VP", "kind": "vp", "project": "Walnut"],
            ["id": "t-1", "title": "", "kind": "task", "project": "Home"],
            ["title": "no id"],
        ]
        let people = ShareClient.recipients(rows)
        XCTAssertEqual(people.map(\.id), ["vp-1", "t-1"])
        XCTAssertEqual(people[0].kind, .vp)
        XCTAssertEqual(people[1].title, "Untitled")
        XCTAssertEqual(ShareRecipient.ceo.sendTarget, "ceo")
        XCTAssertEqual(people[0].sendTarget, "vp-1")
        XCTAssertEqual(ShareRecipient(taskId: "main-1", title: "Main", kind: .ceo).displayName, "CEO")
    }

    // MARK: - Send

    func testSendGoesToTheCeoWithPicturesAndItsOwnUuid() async throws {
        ShareStubProtocol.answers["mac.local:3456"] = [.status(200, ["taskId": "m", "sessionId": "s", "started": false])]
        let kept = try outbox.add(recipient: .ceo, text: "For the CEO", images: [Data([1, 2, 3])])
        let outcome = await client(["http://mac.local:3456"]).send(kept, images: outbox.imageData(of: kept), again: false)
        XCTAssertEqual(outcome, .sent)
        let sent = try XCTUnwrap(ShareStubProtocol.seen.last)
        XCTAssertEqual(sent.url.path, "/api/v1/quick/send")
        XCTAssertEqual(sent.body["to"] as? String, "ceo")
        XCTAssertEqual(sent.body["text"] as? String, "For the CEO")
        XCTAssertEqual(sent.body["userUuid"] as? String, kept.id)
        XCTAssertNil(sent.body["resend"], "a first send is no resend")
        let images = try XCTUnwrap(sent.body["images"] as? [[String: String]])
        XCTAssertEqual(images, [["data": Data([1, 2, 3]).base64EncodedString(), "mediaType": "image/jpeg"]])
    }

    func testANetworkFailureOrAReplicaPassesTheSendToTheNextAddress() async throws {
        ShareStubProtocol.answers["cloud.example:443"] = [.status(501, ["code": "not_supported_cloud", "error": "replica"])]
        ShareStubProtocol.answers["mac.ts.net:3456"] = [.status(200, ["taskId": "t-1", "sessionId": "s", "started": true])]
        let kept = try outbox.add(recipient: task, text: "List", images: [])
        let outcome = await client(["http://wifi.local:3456", "https://cloud.example:443", "http://mac.ts.net:3456"])
            .send(kept, images: [], again: true)
        XCTAssertEqual(outcome, .sent)
        XCTAssertEqual(ShareStubProtocol.seen.map { $0.url.host ?? "" }, ["wifi.local", "cloud.example", "mac.ts.net"])
        XCTAssertEqual(ShareStubProtocol.seen.map { $0.body["userUuid"] as? String }, [kept.id, kept.id, kept.id], "every address gets the same send")
        XCTAssertEqual(ShareStubProtocol.seen.last?.body["to"] as? String, "t-1")
        XCTAssertEqual(ShareStubProtocol.seen.last?.body["resend"] as? String, "auto")
    }

    func testOutcomesOfTheServersAnswers() async throws {
        let kept = try outbox.add(recipient: task, text: "x", images: [])
        let c = client(["http://mac.local:3456"])
        ShareStubProtocol.answers["mac.local:3456"] = [
            .status(200, ["held": true, "taskId": "t-1"]),
            .status(404, ["code": "task_not_found", "error": "gone"]),
            .status(400, ["code": "bad_request", "error": "Bad picture"]),
            .status(500, ["error": "boom"]),
            .status(404, [:]),
            .status(401, [:]),
        ]
        let held = await c.send(kept, images: [], again: false)
        let gone = await c.send(kept, images: [], again: false)
        let bad = await c.send(kept, images: [], again: false)
        let boom = await c.send(kept, images: [], again: false)
        let older = await c.send(kept, images: [], again: false)
        let unpaired = await c.send(kept, images: [], again: false)
        let away = await c.send(kept, images: [], again: false)
        XCTAssertEqual(held, .held)
        XCTAssertEqual(gone, .refused("Weekend groceries is no longer in Walnut. Pick someone else."))
        XCTAssertEqual(bad, .refused("Bad picture"))
        XCTAssertEqual(boom, .unreachable("boom"))
        XCTAssertEqual(older, .unreachable(ShareClient.olderServer), "a Walnut older than /quick/send keeps the share")
        if case .unreachable = unpaired {} else { XCTFail("a 401 keeps the share, got \(unpaired)") }
        if case .unreachable = away {} else { XCTFail("no answer is unreachable, got \(away)") }
    }

    func testDeliverSettlesTheShare() async throws {
        let c = client(["http://mac.local:3456"])
        let first = try outbox.add(recipient: .ceo, text: "a", images: [])
        let away = await ShareDelivery.deliver(first.id, outbox: outbox, client: c)
        if case .unreachable = away {} else { XCTFail("got \(String(describing: away))") }
        XCTAssertNil(ShareStubProtocol.seen.last?.body["resend"], "a first send is no resend")
        XCTAssertEqual(outbox.share(first.id)?.attempts, 1, "kept with one more attempt")
        XCTAssertNotNil(outbox.share(first.id)?.lastError)
        XCTAssertTrue(outbox.claim(first.id), "the claim was released")
        outbox.release(first.id)

        ShareStubProtocol.answers["mac.local:3456"] = [.status(200, ["taskId": "m"])]
        let sent = await ShareDelivery.deliver(first.id, outbox: outbox, client: c)
        XCTAssertEqual(sent, .sent)
        XCTAssertNil(outbox.share(first.id), "gone once Walnut took it")
        XCTAssertEqual(ShareStubProtocol.seen.last?.body["resend"] as? String, "auto", "a second try says it is one")
    }

    func testAShareWalnutNeverTookIsDroppedAfterAWeek() async throws {
        let old = try outbox.add(recipient: .ceo, text: "old", images: [], now: Date(timeIntervalSince1970: 0))
        _ = await ShareDelivery.deliver(old.id, outbox: outbox, client: client(["http://mac.local:3456"]), now: Date(timeIntervalSince1970: ShareDelivery.keptFor + 10))
        XCTAssertNil(outbox.share(old.id))
    }

    func testDrainStopsAtTheFirstUnreachableShare() async throws {
        _ = try outbox.add(recipient: .ceo, text: "a", images: [], now: Date().addingTimeInterval(-20))
        _ = try outbox.add(recipient: .ceo, text: "b", images: [], now: Date().addingTimeInterval(-10))
        let sent = await ShareDelivery.drain(outbox: outbox, client: client(["http://mac.local:3456"])).sent
        XCTAssertEqual(sent, 0)
        XCTAssertEqual(ShareStubProtocol.seen.count, 1, "the second share waits for the next drain")
        XCTAssertEqual(outbox.all().count, 2, "an unreachable share stays")
        ShareStubProtocol.answers["mac.local:3456"] = [.status(200, [:]), .status(200, [:])]
        let later = await ShareDelivery.drain(outbox: outbox, client: client(["http://mac.local:3456"])).sent
        XCTAssertEqual(later, 2)
        XCTAssertTrue(outbox.all().isEmpty)
        XCTAssertEqual(ShareStubProtocol.seen.suffix(2).map { $0.body["text"] as? String }, ["a", "b"], "oldest first")
    }

    func testTranscribeSendsTheTakeAndReadsTheWords() async throws {
        ShareStubProtocol.answers["mac.local:3456"] = [.status(200, ["text": "  add milk \n"])]
        let words = try await client(["http://mac.local:3456"]).transcribe(audio: Data([1, 2]), format: "caf")
        XCTAssertEqual(words, "add milk")
        XCTAssertEqual(ShareStubProtocol.seen.last?.url.path, "/api/v1/stt/transcribe")
        XCTAssertEqual(ShareStubProtocol.seen.last?.body["format"] as? String, "caf")
        XCTAssertEqual(ShareStubProtocol.seen.last?.body["audio"] as? String, Data([1, 2]).base64EncodedString())
    }

    /// The share sheet's mic keeps a take whose words did not come, and Retry sends that same take.
    @MainActor
    func testATakeWhoseWordsDidNotComeIsKeptForRetry() async throws {
        let mic = ShareDictation(), c = client(["http://mac.local:3456"])
        var added: [String] = []
        func settled() async { for _ in 0..<200 where mic.state != .idle { try? await Task.sleep(for: .milliseconds(20)) } }
        ShareStubProtocol.answers["mac.local:3456"] = [.status(503, ["error": ["code": "stt_unavailable", "message": "Not transcribed"]])]
        mic.toggle(client: c) { added.append($0) }
        for _ in 0..<200 where mic.state != .recording { try? await Task.sleep(for: .milliseconds(20)) }
        mic.toggle(client: c) { added.append($0) }
        await settled()
        XCTAssertEqual(added, [])
        XCTAssertNotNil(mic.note)
        let take = try XCTUnwrap(mic.kept?.audio, "the take is gone")

        ShareStubProtocol.answers["mac.local:3456"] = [.status(200, ["text": "add milk"])]
        mic.retry(client: c) { added.append($0) }
        await settled()
        XCTAssertEqual(added, ["add milk"])
        XCTAssertEqual(ShareStubProtocol.seen.last?.body["audio"] as? String, take.base64EncodedString(), "another take was sent")
        XCTAssertNil(mic.kept)
        XCTAssertNil(mic.note)
    }

    // MARK: - Pairing copy

    func testExtensionOriginsLeaveOutWalnutConnectsOwnPort() {
        let lan = ServerRoute(kind: .lan, origin: "http://192.168.1.5:3456", label: "Wi-Fi")
        let connect = ServerRoute(kind: .connect, origin: "http://127.0.0.1:41234", label: "Walnut Connect", connect: ConnectPeer(id: "peer"))
        let cloud = ServerRoute(kind: .cloud, origin: "https://walnut.example.com", label: "Cloud")
        let onConnect = AppConfig.extensionOrigins(current: URL(string: "http://127.0.0.1:41234")!, routes: [lan, connect, cloud])
        XCTAssertEqual(onConnect.map(\.absoluteString), ["http://192.168.1.5:3456", "https://walnut.example.com"])
        let onCloud = AppConfig.extensionOrigins(current: URL(string: "https://walnut.example.com")!, routes: [lan, connect, cloud])
        XCTAssertEqual(onCloud.map(\.absoluteString), ["https://walnut.example.com", "http://192.168.1.5:3456"], "the current address first, once")
    }

    func testUniqueKeepsTheFirstOfEachAddress() {
        let urls = ["http://A.local:1", "http://a.local:1", "http://a.local:2"].map { URL(string: $0)! }
        XCTAssertEqual(ExtensionPairing.unique(urls).map(\.absoluteString), ["http://A.local:1", "http://a.local:2"])
    }

    // MARK: - Inputs

    func testSharedWordsAreJoinedOnceEach() {
        XCTAssertEqual(ShareInputs.joined([" https://a.example ", "note", "https://a.example", ""]), "https://a.example\nnote")
    }

    func testSilentTakeIsAValidWav() {
        let wav = ShareDebug.silentWAV(seconds: 1)
        XCTAssertEqual(wav.count, 44 + 32_000)
        XCTAssertEqual(String(data: wav.prefix(4), encoding: .ascii), "RIFF")
        XCTAssertEqual(String(data: wav.subdata(in: 8..<12), encoding: .ascii), "WAVE")
    }
}
