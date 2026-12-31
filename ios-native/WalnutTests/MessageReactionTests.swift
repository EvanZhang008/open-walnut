import XCTest
import UIKit
@testable import Walnut

/// The emoji the agent put on his own message: read from both shapes that carry it, drawn under his
/// words with its room in the row, and nothing at all where there is none.
@MainActor
final class MessageReactionTests: XCTestCase {
    private let thumb = "\u{1F44D}"
    private let at = "2026-12-30T09:00:00.000Z"

    override func setUp() {
        super.setUp()
        MarkdownParser.resetCacheForTesting()
        MainWork.resetForTesting()
    }

    // MARK: - Reading

    private func chat(_ reactions: String?) throws -> ChatMessage {
        let more = reactions.map { ",\"reactions\":\($0)" } ?? ""
        return try JSONDecoder().decode(ChatMessage.self, from: Data(
            "{\"id\":\"m0\",\"role\":\"user\",\"text\":\"The tulip bulbs are red\",\"createdAt\":\"\(at)\"\(more)}".utf8))
    }

    private func threadMessage(_ reactions: String?) throws -> OrgThreadMessage {
        let more = reactions.map { ",\"reactions\":\($0)" } ?? ""
        return try JSONDecoder().decode(OrgThreadMessage.self, from: Data(
            "{\"id\":\"tm-e0e001\",\"at\":\"\(at)\",\"text\":\"The tulip bulbs are red\"\(more)}".utf8))
    }

    private func transcriptRow(_ reactions: String?) throws -> SessionTranscript.Message {
        let more = reactions.map { ",\"reactions\":\($0)" } ?? ""
        return try JSONDecoder().decode(SessionTranscript.Message.self, from: Data(
            "{\"role\":\"user\",\"text\":\"The tulip bulbs are red\",\"timestamp\":\"\(at)\",\"sentBy\":\"person\"\(more)}".utf8))
    }

    func testBothMessagesReadTheirReactions() throws {
        let json = "[{\"emoji\":\"\(thumb)\",\"at\":\"\(at)\"}]"
        let want = MessageReactions([MessageReaction(emoji: thumb, at: at)])
        XCTAssertEqual(try chat(json).reactions, want)
        XCTAssertEqual(try threadMessage(json).reactions, want)
        XCTAssertEqual(try transcriptRow(json).reactions, want)
        // What the phone saves it reads back.
        let saved = try JSONEncoder().encode(chat(json))
        XCTAssertEqual(try JSONDecoder().decode(ChatMessage.self, from: saved).reactions, want)
    }

    func testAMessageWithNoneHasNone() throws {
        XCTAssertNil(try chat(nil).reactions)
        XCTAssertNil(try chat("null").reactions)
        XCTAssertNil(try threadMessage(nil).reactions)
        XCTAssertNil(try transcriptRow(nil).reactions)
    }

    func testAMalformedValueDropsOnlyTheReactions() throws {
        for bad in ["\"\(thumb)\"", "7", "true", "{\"emoji\":\"\(thumb)\"}", "[1,\"x\",null]", "[{\"at\":\"\(at)\"}]",
                    "[{\"emoji\":3}]", "[{\"emoji\":\" \"}]", "[]"] {
            let message = try chat(bad)
            XCTAssertEqual(message.text, "The tulip bulbs are red", bad)
            XCTAssertEqual(message.reactions?.list ?? [], [], bad)
            let thread = try threadMessage(bad)
            XCTAssertEqual(thread.text, "The tulip bulbs are red", bad)
            XCTAssertEqual(thread.reactions?.list ?? [], [], bad)
            XCTAssertEqual(try transcriptRow(bad).reactions?.list ?? [], [], bad)
        }
        // A good one beside a bad one stays, with or without its time.
        XCTAssertEqual(try chat("[{\"at\":\"\(at)\"},{\"emoji\":\"\(thumb)\"}]").reactions?.list,
                       [MessageReaction(emoji: thumb, at: "")])
    }

    /// A transcript row keeps them on its way to the list, under the id it had without them.
    func testATranscriptRowCarriesThemUnderTheSameID() throws {
        let json = "[{\"emoji\":\"\(thumb)\",\"at\":\"\(at)\"}]"
        let bare = SessionConversationStore.assignStableIDs([SessionConversationStore.row(from: try transcriptRow(nil))])
        let worn = SessionConversationStore.assignStableIDs([SessionConversationStore.row(from: try transcriptRow(json))])
        XCTAssertEqual(worn[0].reactions?.list.map(\.emoji), [thumb])
        XCTAssertEqual(bare[0].id, worn[0].id)
        XCTAssertEqual(worn[0].replacingText("other words").reactions, worn[0].reactions)
    }

    // MARK: - The chat's list

    private func input(_ messages: [ChatMessage]) -> TimelineInput {
        TimelineInput(messages: messages, streaming: false, liveText: "", liveTextTruncated: false, activity: nil,
                      showLoadEarlier: false, width: 393, expandedRowIDs: [], scope: "reactions", listHidden: false)
    }

    private func his(_ text: String, _ emoji: [String]? = nil) -> ChatMessage {
        var m = ChatMessage(id: "m0", role: "user", text: text, createdAt: at, kind: nil)
        m.reactions = emoji.map { MessageReactions($0.map { MessageReaction(emoji: $0, at: at) }) }
        return m
    }

    private func drawn(_ row: TimelineRow) -> [String] {
        guard case .userBubble(_, _, _, _, _, let reactions) = row.content else { return [] }
        return reactions.map(\.emoji)
    }

    /// The same list, built again after the reaction came: the row is drawn again at its own height, so nothing under it moves.
    func testARowThatGainsAReactionIsDrawnAgainAndMovesNothing() async throws {
        let engine = TimelineLayoutActor()
        let answer = ChatMessage(id: "m1", role: "assistant", text: "Fine.", createdAt: at, kind: nil)
        let before = await engine.buildSnapshot(input([his("The tulip bulbs are red"), answer])).rows
        let after = await engine.buildSnapshot(input([his("The tulip bulbs are red", [thumb]), answer])).rows
        XCTAssertEqual(before.map(\.id), after.map(\.id))
        XCTAssertEqual(drawn(before[0]), [])
        XCTAssertEqual(drawn(after[0]), [thumb])
        XCTAssertNotEqual(before[0].contentKey, after[0].contentKey)
        XCTAssertEqual(after[0].height, before[0].height, accuracy: 0.01)
        XCTAssertEqual(before[1].contentKey, after[1].contentKey)
        XCTAssertEqual(before[1].height, after[1].height)
        // Another emoji in its place is another drawing at the same height.
        let changed = await engine.buildSnapshot(input([his("The tulip bulbs are red", ["\u{2705}"]), answer])).rows
        XCTAssertNotEqual(changed[0].contentKey, after[0].contentKey)
        XCTAssertEqual(changed[0].height, after[0].height)
    }

    func testAnEmptyListDrawsAsNone() async {
        let engine = TimelineLayoutActor()
        let none = await engine.buildSnapshot(input([his("The tulip bulbs are red")])).rows
        let empty = await engine.buildSnapshot(input([his("The tulip bulbs are red", [])])).rows
        XCTAssertEqual(none.map(\.contentKey), empty.map(\.contentKey))
        XCTAssertEqual(none.map(\.height), empty.map(\.height))
    }

    private func laidOut(_ row: TimelineRow) throws -> (cell: TimelineUserBubbleCell, chips: MessageReactionChipsView) {
        guard case .userBubble(let text, let size, let failed, let pending, let added, let reactions) = row.content else {
            throw URLError(.cannotParseResponse)
        }
        let cell = TimelineUserBubbleCell(frame: CGRect(x: 0, y: 0, width: 393, height: row.height))
        cell.configure(text: text, textSize: size, failed: failed, pending: pending, messageID: "m0", added: added,
                       reactions: reactions, delegate: nil)
        cell.layoutIfNeeded()
        return (cell, try XCTUnwrap(cell.contentView.subviews.compactMap { $0 as? MessageReactionChipsView }.first))
    }

    /// The chip stands over the bubble's lower left corner, on no word, and ends in the gap before the next row; a
    /// cell used again without one shows none.
    func testTheChipHangsAtTheBubblesLowerLeftCornerInTheGapUnderIt() async throws {
        let engine = TimelineLayoutActor()
        let rows = await engine.buildSnapshot(input([his("The tulip bulbs are red", [thumb])])).rows
        let (cell, chips) = try laidOut(rows[0])
        let bubble = try XCTUnwrap(cell.contentView.subviews.first)
        XCTAssertFalse(chips.isHidden)
        XCTAssertEqual(chips.accessibilityLabel, "Reacted with \(thumb)")
        XCTAssertLessThan(chips.frame.minX, bubble.frame.minX)
        XCTAssertLessThanOrEqual(chips.frame.maxX, bubble.frame.minX + TimelineMetrics.bubbleHPad)
        XCTAssertGreaterThan(chips.frame.maxY, bubble.frame.maxY)
        XCTAssertLessThanOrEqual(chips.frame.maxY, rows[0].height + TimelineLayout().rowSpacing + TimelineMetrics.textVPad)
        cell.configure(text: NSAttributedString(string: "Next"), textSize: CGSize(width: 40, height: 20), failed: false,
                       pending: false, messageID: "m2", delegate: nil)
        XCTAssertTrue(chips.isHidden)
        XCTAssertFalse(bubble.isHidden)
    }

    /// A picture alone has no bubble: the reaction stands on a row of its own under it, not in an empty bubble.
    func testAPictureAloneStillShowsItsReaction() async throws {
        let engine = TimelineLayoutActor()
        var picture = his("", [thumb])
        picture.localImages = [Data([1, 2, 3])]
        let rows = await engine.buildSnapshot(input([picture])).rows
        XCTAssertEqual(rows.count, 2)
        let last = try XCTUnwrap(rows.last)
        XCTAssertEqual(drawn(last), [thumb])
        let (cell, chips) = try laidOut(last)
        XCTAssertEqual(cell.contentView.subviews.first?.isHidden, true)
        XCTAssertLessThanOrEqual(chips.frame.maxY, last.height)
        XCTAssertEqual(chips.frame.maxX, 393 - TimelineMetrics.hMargin, accuracy: 0.01)
    }
}
