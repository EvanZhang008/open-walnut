import XCTest
@testable import Walnut

/// Save for later: the saved list's model. Nothing sends by itself; a send claims the version the
/// person saw, goes through the page's own send, then removes the message with the claim's token,
/// and stops at the first refusal.
@MainActor
final class SavedMessagesModelTests: XCTestCase {
    /// An in-memory server for one session's saved list.
    final class FakeServer: SavedMessagesTransport, @unchecked Sendable {
        var items: [SavedMessage] = []
        /// The refusal the next claim answers with, once.
        var claimRefusal: SavedRefusal?
        private(set) var calls: [String] = []
        private(set) var claims: [(token: String, version: Int)] = []
        private(set) var deletedWithToken: [String] = []
        private var nextId = 1

        func savedMessages(sessionId: String) async throws -> [SavedMessage] { items }

        func saveMessage(sessionId: String, text: String, clientId: String) async throws -> SavedMessage {
            calls.append("save")
            let item = SavedMessagesModelTests.item("s\(nextId)", text, createdAt: Double(nextId))
            nextId += 1
            items.append(item)
            return item
        }

        func editSavedMessage(sessionId: String, id: String, text: String, version: Int) async throws -> SavedMessage {
            calls.append("edit:\(id)")
            guard let index = items.firstIndex(where: { $0.id == id }) else {
                throw SavedRefusal(data: Data(#"{"error":{"code":"gone","message":"gone"}}"#.utf8))!
            }
            guard items[index].version == version else {
                let body = SavedMessagesModelTests.refusalBody("changed", items[index])
                throw SavedRefusal(data: body)!
            }
            let old = items[index]
            items[index] = SavedMessage(
                id: old.id, text: text, images: old.images, createdAt: old.createdAt,
                updatedAt: old.updatedAt + 1, version: old.version + 1, sending: nil
            )
            return items[index]
        }

        func deleteSavedMessage(sessionId: String, id: String, token: String?) async throws {
            calls.append(token == nil ? "delete:\(id)" : "delete-token:\(id)")
            if token != nil {
                // The server removes a saved message itself when it accepts a send with its claim.
                guard items.contains(where: { $0.id == id }) else {
                    throw SavedRefusal(data: Data(#"{"error":{"code":"gone","message":"gone"}}"#.utf8))!
                }
                deletedWithToken.append(id)
            }
            items.removeAll { $0.id == id }
        }

        func restoreSavedMessage(sessionId: String, id: String) async throws -> SavedMessage {
            calls.append("restore:\(id)")
            let item = SavedMessagesModelTests.item(id, "restored", createdAt: 0)
            items.append(item)
            return item
        }

        func claimSavedMessage(sessionId: String, id: String, version: Int, token: String, messageId: String?) async throws -> SavedMessage {
            calls.append("claim:\(id)")
            claims.append((token, version))
            if let refusal = claimRefusal {
                claimRefusal = nil
                throw refusal
            }
            guard let item = items.first(where: { $0.id == id }) else {
                throw SavedRefusal(data: Data(#"{"error":{"code":"gone","message":"gone"}}"#.utf8))!
            }
            return item
        }

        func releaseSavedMessage(sessionId: String, id: String, token: String) async throws {
            calls.append("release:\(id)")
        }
    }

    nonisolated static func item(_ id: String, _ text: String, createdAt: Double, pictures: Int = 0) -> SavedMessage {
        let images = (0..<pictures).map { SavedImage(name: "p\($0).png", mediaType: "image/png", url: "/api/images/p\($0)") }
        return SavedMessage(
            id: id, text: text, images: images.isEmpty ? nil : images,
            createdAt: createdAt, updatedAt: createdAt, version: 1, sending: nil
        )
    }

    nonisolated static func refusalBody(_ code: String, _ item: SavedMessage) -> Data {
        let encoded = (try? JSONEncoder().encode(item)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
        return Data(#"{"error":{"code":"\#(code)","message":"refused"},"item":\#(encoded)}"#.utf8)
    }

    override func setUp() async throws {
        SavedMessagesModel.removeRetryDelay = 0
    }

    override func tearDown() async throws {
        SavedMessagesModel.removeRetryDelay = 1
        SavedMessagesModel.undoWindow = 15
    }

    private func model(_ server: FakeServer) -> SavedMessagesModel {
        SavedMessagesModel(sessionId: "s-1", api: server)
    }

    // MARK: - Reading and saving

    func testRefreshShowsTheServersListAndSavingAddsToIt() async {
        let server = FakeServer()
        server.items = [Self.item("a", "first", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        XCTAssertEqual(saved.items.map(\.id), ["a"])
        let ok = await saved.save("  second  ")
        XCTAssertTrue(ok)
        XCTAssertEqual(saved.items.map(\.text), ["first", "second"])
        let empty = await saved.save("   ")
        XCTAssertFalse(empty, "words that are only space are never saved")
        XCTAssertEqual(server.calls, ["save"])
    }

    // MARK: - Send

    func testSendOneClaimsSendsThenRemovesWithTheClaimsToken() async {
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        var sentWords: [String] = []
        let sent = await saved.send(saved.items) { words, _ in sentWords.append(words); return true }
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(sentWords, ["one"])
        XCTAssertEqual(server.calls, ["claim:a", "delete-token:a"])
        XCTAssertTrue(saved.items.isEmpty)
    }

    func testSendAllStopsAtTheFirstRefusalAndLeavesTheRestSaved() async {
        let server = FakeServer()
        server.items = [
            Self.item("a", "one", createdAt: 1), Self.item("b", "two", createdAt: 2), Self.item("c", "three", createdAt: 3),
        ]
        let saved = model(server)
        await saved.refresh()
        var asked: [String] = []
        let sent = await saved.send(saved.items) { words, _ in
            asked.append(words)
            return words != "two"
        }
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(asked, ["one", "two"], "the third is never tried")
        XCTAssertEqual(server.deletedWithToken, ["a"])
        XCTAssertTrue(server.calls.contains("release:b"), "the refused one is let go")
        XCTAssertEqual(saved.items.map(\.id), ["b", "c"])
        XCTAssertEqual(saved.notice, "The send was refused: it is still saved.")
    }

    func testAClaimRefusalStopsBeforeAnythingIsSent() async {
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1), Self.item("b", "two", createdAt: 2)]
        let saved = model(server)
        await saved.refresh()
        let newer = SavedMessage(id: "a", text: "one, edited elsewhere", images: nil, createdAt: 1, updatedAt: 2, version: 2, sending: nil)
        server.items[0] = newer
        server.claimRefusal = SavedRefusal(data: Self.refusalBody("changed", newer))
        var asked = 0
        let sent = await saved.send(saved.items) { _, _ in asked += 1; return true }
        XCTAssertEqual(sent, 0)
        XCTAssertEqual(asked, 0, "the old version is never sent")
        XCTAssertEqual(saved.items.first?.text, "one, edited elsewhere", "the newer version is shown instead")
        XCTAssertEqual(saved.notice, "It was changed on another device: this is the newer version.")
    }

    func testAMessageWithPicturesIsNotSentFromThePhone() async {
        let server = FakeServer()
        server.items = [Self.item("a", "with pictures", createdAt: 1, pictures: 2)]
        let saved = model(server)
        await saved.refresh()
        var asked = 0
        let sent = await saved.send(saved.items) { _, _ in asked += 1; return true }
        XCTAssertEqual(sent, 0)
        XCTAssertEqual(asked, 0)
        XCTAssertTrue(server.calls.isEmpty, "not even claimed")
        XCTAssertEqual(saved.items.count, 1)
        XCTAssertNotNil(saved.notice)
    }

    func testTheSendCarriesTheClaimAndAGoneRemovalIsFine() async {
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        var claim: SavedClaim?
        let sent = await saved.send(saved.items) { _, given in
            claim = given
            // The server removed it itself when it accepted the send.
            server.items.removeAll()
            return true
        }
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(claim?.id, "a")
        XCTAssertEqual(claim.map { $0.token.isEmpty }, false)
        XCTAssertTrue(saved.items.isEmpty)
    }

    func testALongSendRenewsItsClaimWithTheSameTokenAndVersion() async {
        SavedMessagesModel.renewEvery = 0.02
        defer { SavedMessagesModel.renewEvery = 45 }
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        let sent = await saved.send(saved.items) { _, _ in
            try? await Task.sleep(for: .milliseconds(200))
            return true
        }
        XCTAssertEqual(sent, 1)
        XCTAssertGreaterThan(server.claims.count, 1, "claimed once, then renewed while the send ran")
        XCTAssertEqual(Set(server.claims.map(\.token)).count, 1, "every renewal uses the first token")
        XCTAssertEqual(Set(server.claims.map(\.version)), [1])
    }

    // MARK: - Edit, delete, undo

    func testEditOnAStaleVersionShowsTheNewerOne() async {
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        let stale = saved.items[0]
        server.items[0] = SavedMessage(id: "a", text: "changed elsewhere", images: nil, createdAt: 1, updatedAt: 2, version: 2, sending: nil)
        let ok = await saved.edit(stale, to: "mine")
        XCTAssertFalse(ok)
        XCTAssertEqual(saved.items.first?.text, "changed elsewhere")
        XCTAssertNotNil(saved.notice)
    }

    func testEditChangesTheWords() async {
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        let ok = await saved.edit(saved.items[0], to: "uno")
        XCTAssertTrue(ok)
        XCTAssertEqual(saved.items.first?.text, "uno")
        XCTAssertEqual(saved.items.first?.version, 2)
    }

    func testDeleteOffersUndoForALimitedTime() async {
        SavedMessagesModel.undoWindow = 0.05
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        await saved.remove(saved.items[0])
        XCTAssertTrue(saved.items.isEmpty)
        XCTAssertEqual(saved.deleted.map(\.id), ["a"])
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(saved.deleted.isEmpty, "the offer ends with its window")
    }

    func testUndoPutsItBack() async {
        let server = FakeServer()
        server.items = [Self.item("a", "one", createdAt: 1)]
        let saved = model(server)
        await saved.refresh()
        await saved.remove(saved.items[0])
        await saved.undo(saved.deleted[0])
        XCTAssertEqual(saved.items.map(\.id), ["a"])
        XCTAssertTrue(saved.deleted.isEmpty)
    }

    // MARK: - Pure rules

    func testPollIntervalBacksOffAndIsCapped() {
        let base = SavedMessagesModel.pollBase
        defer { SavedMessagesModel.pollBase = base }
        SavedMessagesModel.pollBase = 10
        XCTAssertEqual(SavedMessagesModel.pollInterval(failures: 0, hasItems: true), 10)
        XCTAssertEqual(SavedMessagesModel.pollInterval(failures: 2, hasItems: true), 40)
        XCTAssertEqual(SavedMessagesModel.pollInterval(failures: 9, hasItems: false), 120)
    }

    func testStripWordsAreOneLineAndShort() {
        XCTAssertEqual(SavedMessagesStrip.oneLine("a\nb\n\nc"), "a b c")
        XCTAssertEqual(SavedMessagesStrip.snippet("abcdefghij", limit: 4), "abcd\u{2026}")
        XCTAssertEqual(SavedMessagesStrip.snippet("short"), "short")
    }

    func testARefusalBodyDecodesWithItsItem() {
        let item = Self.item("a", "one", createdAt: 1)
        let refusal = SavedRefusal(data: Self.refusalBody("changed", item))
        XCTAssertEqual(refusal?.code, "changed")
        XCTAssertEqual(refusal?.item, item)
        XCTAssertNil(SavedRefusal(data: Data("not json".utf8)))
    }
}
