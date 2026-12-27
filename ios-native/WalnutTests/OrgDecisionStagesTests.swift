import XCTest
@testable import Walnut

/// The card of a decision he makes, on the real server's own answers before his press and after it
/// (`ThreadDecisionStages`, made by tests/e2e/phone-decision-stages.test.ts). 2026-12-26: a later answer stood on the
/// card, the server served the kept question as its summary and, once he picked, that answer again: the card took its
/// time for news and was drawn anew under his finger.
final class OrgDecisionStagesTests: XCTestCase {
    /// Case, his card in it, the moment he pressed at, the next one, and whether another message waits for him there.
    private static let picks = [("1a", "asks", "after-the-answer", "after-his-pick", true),
                                ("2a", "picked", "asked", "after-his-pick", false),
                                ("3", "asks", "asked", "after-the-first-pick", false),
                                ("3", "asks", "after-the-first-pick", "after-the-second-pick", false)]

    func testWhatStoodOnTheCardAtHisPickIsNoNews() throws {
        for (name, card, before, after, owed) in Self.picks {
            let was = try row(name, card, before), now = try row(name, card, after)
            var s = OrgAckStay.Stays()
            s.choose(was, word: "Chose", owed: owed, at: Date())
            s.settle([now])
            XCTAssertTrue(s.heldByChoice(was.id), "\(name), \(before): the card is drawn anew after his pick")
            XCTAssertEqual(s.drawn([now]).first?.options, was.options, "\(name), \(before): its choices are not those he picked from")
        }
    }

    /// The same replies filed under his own words from a box's field, which wait for an answer of their own.
    func testRepliesUnderHisWordsFromABoxAreNoNewsEither() throws {
        func moved(_ stage: String) throws -> OrgThread {
            var t = try row("1a", "asks", stage)
            let replies = try XCTUnwrap(t.opener?.replies), at = try XCTUnwrap(t.opener?.at)
            var his = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-aaaa01","at":"\#(at)","text":"Price the wood","inBox":true}"#.utf8))
            his.replies = replies
            t.opener?.replies = nil
            t.messages.append(his)
            return t
        }
        let was = try moved("after-the-answer")
        XCTAssertFalse(OrgAckStay.newerForHim(try moved("after-his-pick"), was: was))
    }

    /// The same card with a message that came after his pick.
    func testAMessageAfterHisPickIsNews() throws {
        for (name, card, before, after, owed) in Self.picks {
            let was = try row(name, card, before)
            var now = try row(name, card, after)
            let late = OrgThreadReply(id: "rp-000000000009", name: "A9", at: "2099-01-01T00:00:00.000Z", text: "The gate is shut.", kind: "answer")
            let stood = now.opener?.replies?.list ?? []
            now.opener?.replies = OrgThreadReplies(stood + [late])
            var s = OrgAckStay.Stays()
            s.choose(was, word: "Chose", owed: owed, at: Date())
            s.settle([now])
            XCTAssertFalse(s.heldByChoice(was.id), "\(name), \(before): a message that came after his pick is not shown")
        }
    }

    /// The question stands over its own words also once it is answered, and while another one has the card's choices.
    func testAQuestionKeepsItsTitle() throws {
        for (name, stage, asked) in [("1a", "asked", ["Larch or oak for the raised bed?"]), ("1a", "after-his-pick", ["Larch or oak for the raised bed?"]),
                                     ("1a", "after-his-acknowledge", ["Larch or oak for the raised bed?"]),
                                     ("3", "asked", ["Cut the hedge before spring?", "Move the path to the south side?"]),
                                     ("3", "after-the-second-pick", ["Cut the hedge before spring?", "Move the path to the south side?"])] {
            let t = try row(name, "asks", stage)
            let b = try XCTUnwrap(OrgThreadItems.boxes(t, decides: t.state == "needs"))
            let all = [b.decision].compactMap { $0 } + b.open + b.earlier
            XCTAssertEqual(all.compactMap { $0.asks(on: t) }.sorted(), asked, "\(name), \(stage)")
        }
        // A question with none beside its words has them alone.
        let t = try row("4", "asks", "after-the-answer")
        XCTAssertNil(try XCTUnwrap(OrgThreadItems.boxes(t, decides: true)?.decision).asks(on: t))
    }

    /// He answered it on another card: this one says so, what he chose and where, asks nothing and has no key to press.
    func testAQuestionAnsweredOnAnotherCardSaysSoHere() throws {
        for (name, card, before, after, pick, question, line) in [
            ("2a", "other", "asked", "after-his-pick", "Wire", "Wire or wood for the fence?", #"Reason: You answered this on "Spring budget": Wire."#),
            ("2c", "above", "asked", "after-his-answer-below", "Repair", "New pump or repair the old one?", #"Reason: You answered this on "The well" of "Water at the well": Repair."#),
        ] {
            let was = try row(name, card, before), now = try row(name, card, after)
            XCTAssertNil(try XCTUnwrap(OrgThreadItems.boxes(was, decides: true)?.decision).over, "\(name): it says why it is over while it waits")
            let b = try XCTUnwrap(OrgThreadItems.boxes(now, decides: now.state == "needs"))
            XCTAssertNil(b.decision, "\(name): it asks him still")
            let all = b.open + b.earlier, box = try XCTUnwrap(all.first { $0.over != nil }, "\(name): nothing says he answered it")
            XCTAssertEqual(box.over, line)
            XCTAssertEqual(box.did, .chose(pick), name)
            XCTAssertEqual(box.asks(on: now), question, name)
            XCTAssertFalse(all.contains { $0.ack != nil }, "\(name): a key on a card that has nothing for him")
        }
        // The card he picked on says it by his choice alone.
        let picked = try XCTUnwrap(OrgThreadItems.boxes(try row("2a", "picked", "after-his-pick"), decides: false))
        XCTAssertFalse((picked.open + picked.earlier).contains { $0.over != nil })
    }

    /// The same row as the server keeps one the agent took back: its reason, never his answer.
    func testAQuestionTakenBackSaysWhy() throws {
        var t = try row("2a", "other", "after-his-pick")
        let stood = t.opener?.replies?.list ?? []
        t.opener?.replies = OrgThreadReplies(stood.map { r in
            guard r.voidWhy != nil else { return r }
            var r = r
            r.acted = .init(at: r.at, how: "legacy")
            r.voidWhy = "The deer are gone"
            return r
        })
        let b = try XCTUnwrap(OrgThreadItems.boxes(t, decides: false)), box = try XCTUnwrap((b.open + b.earlier).first { $0.over != nil })
        XCTAssertEqual(box.over, "No longer asked: The deer are gone")
        XCTAssertNil(box.did)
    }

    /// The card `name` of a case as the phone reads it at `stage`.
    private func row(_ caseName: String, _ name: String, _ stage: String) throws -> OrgThread {
        let cases = try ThreadDecisionStages.json.split(separator: "\n").map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
        }
        let one = try XCTUnwrap(cases.first { $0["name"] as? String == caseName }, "no case \(caseName)")
        let id = try XCTUnwrap((one["cards"] as? [String: String])?[name])
        let at = try XCTUnwrap((one["stages"] as? [[String: Any]])?.first { $0["name"] as? String == stage }, "no moment \(stage)")
        let rows = try XCTUnwrap((at["open"] as? [String: Any])?["threads"] as? [[String: Any]])
        let row = try XCTUnwrap(rows.first { $0["id"] as? String == id }, "\(caseName), \(stage): the card is not in the list")
        return try JSONDecoder().decode(OrgThread.self, from: JSONSerialization.data(withJSONObject: row))
    }
}
