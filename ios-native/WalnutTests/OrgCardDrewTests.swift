import XCTest
@testable import Walnut

/// Every send from a thread's card says how far that card had drawn (`threadDrewTo`), as it was at the press: a server that is told
/// nothing goes by the time the words came, which may be long after he read the card.
@MainActor
final class OrgCardDrewTests: XCTestCase {
    private let node = "node-drew", id = "th-drew01", drawn = "2026-12-29T09:06:00.000Z", later = "2026-12-29T09:30:00.000Z"

    override func setUp() async throws { KeptWrites.eraseAll() }
    override func tearDown() async throws { KeptWrites.eraseAll() }

    private func thread(_ holds: String = "", drawnTo: String? = nil) throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Seedling light","state":"needs","ask":"Which lamp?","askId":"ak-lamp01","createdAt":"2026-12-29T09:00:00.000Z",
         "updatedAt":"2026-12-29T09:06:00.000Z","drawn_to":"\(drawnTo ?? drawn)","options":[{"id":"o1","label":"The tall one"},{"id":"o2","label":"The short one"}]\(holds),
         "messages":[{"id":"tm-aaaa01","at":"2026-12-29T09:00:00.000Z","text":"More light?","via":"chat","answer":{"text":"A grow lamp.","at":"2026-12-29T09:01:00.000Z"}}]}
        """.utf8))
    }

    /// A store whose list goes on to `later` before the words are sent, and the words it sent.
    private func sends(_ t: OrgThread, _ press: (OrgThreadsStore) async -> OrgThreadsStore.FollowUpOutcome) async throws -> KeptWrites.Words? {
        var sent: KeptWrites.Words?
        let on = try thread(drawnTo: later)
        let store = OrgThreadsStore(taskId: node, threads: [on], cache: nil, read: { OrgThreadsRead(threads: [on], shownCount: 1, closedCount: 0) })
        store.readOne = { _, _ in on }
        store.post = { _, words, _ in
            sent = words
            return .init(messageId: words.messageId, queued: false)
        }
        _ = await press(store)
        return sent
    }

    func testWordsAnOptionAndABoxSayHowFarTheirCardDrew() async throws {
        let t = try thread(), asked = OrgThreadAsked(id: t.askId)
        let words = try await sends(t) { await $0.answerFromCard(t, "Neither", images: [], asked: asked, sessionId: "s", draftKey: nil, staysInPlace: true) }
        XCTAssertEqual(words?.drew, drawn)
        let option = try await sends(t) {
            await $0.answerFromCard(t, "The tall one", images: [], asked: asked, pick: "The tall one", sessionId: "s", draftKey: nil, staysInPlace: true, asMessage: false)
        }
        XCTAssertEqual(option?.drew, drawn)
        XCTAssertEqual(option?.press, .init(ask: "ak-lamp01", pick: "The tall one", saw: "Which lamp?\nThe tall one\nThe short one"), "the wording it was pressed under")
        XCTAssertEqual(words?.press, .init(ask: "ak-lamp01"), "words alone name the question only")
        let box = try await sends(t) {
            await $0.sendFromCard(t, to: .init(re: "tm-aaaa01", at: "2026-12-29T09:01:00.000Z"), sessionId: "s", draftKey: nil, text: "How tall?", images: [], staysInPlace: true)
        }
        XCTAssertEqual(box?.drew, drawn)
        // A card in the chat goes no further than its own reply.
        let chat = try await sends(t) {
            await $0.answerFromCard(t, "Neither", images: [], asked: asked, sessionId: "s", draftKey: nil, cardAt: "2026-12-29T09:01:00.000Z", staysInPlace: true)
        }
        XCTAssertEqual(chat?.drew, "2026-12-29T09:01:00.000Z")
    }

    /// An Acknowledge of a letter's question names the letter, and still says how far the thread's card drew.
    func testAnAcknowledgeSaysItTooAndWhatIsKeptKeepsIt() throws {
        let t = try thread(#","letter":{"id":"lt-1","task":"t-1","options":[{"id":"a","label":"The tall one"}]}"#), asked = OrgThreadAsked(id: t.askId)
        let store = OrgThreadsStore(taskId: node, threads: [t], cache: nil, read: { OrgThreadsRead(threads: [t], shownCount: 1, closedCount: 0) })
        let press = store.ackPress(t, asked, on: try XCTUnwrap(OrgDecisionAck.question(asked, on: t)), key: "k", sessionId: "s") { _ in }
        let words = try XCTUnwrap(press.words("m-1"))
        XCTAssertEqual(words.way, .letterWords(id: "lt-1", text: OrgDecisionAck.text))
        XCTAssertEqual(words.drew, drawn)
        XCTAssertEqual(try JSONDecoder().decode(KeptWrites.Words.self, from: JSONEncoder().encode(words)).drew, drawn, "sent after the app ended, it says what it said at the press")
    }

    /// His answer to a letter or a Board choice goes by its own route, which takes the same field. From the letter's page it is left out.
    func testALettersAndABoardsAnswerCarryIt() throws {
        func sent(_ body: some Encodable) throws -> String? {
            (try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])?["threadDrewTo"] as? String
        }
        XCTAssertEqual(try sent(WalnutAPI.LetterAnswerBody(actionId: "a", freeText: nil, images: nil, threadDrewTo: drawn)), drawn)
        XCTAssertEqual(try sent(WalnutAPI.LetterReplyBody(text: "Neither", clientId: "m-1", images: nil, threadDrewTo: drawn)), drawn)
        XCTAssertEqual(try sent(WalnutAPI.BoardAnswerBody(option: "a", text: nil, images: nil, pressed_ago: nil, threadDrewTo: drawn)), drawn)
        XCTAssertNil(try sent(WalnutAPI.LetterAnswerBody(actionId: "a", freeText: nil, images: nil, threadDrewTo: nil)))
    }
}
