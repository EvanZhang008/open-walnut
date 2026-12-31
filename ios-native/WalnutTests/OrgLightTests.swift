import XCTest
@testable import Walnut

/// The lighter Threads page (threads_light_card): which reply he is at, where a key of the bar goes and wraps, where the page
/// opens, what its keys count, how a long answer is cut.
final class OrgLightTests: XCTestCase {
    private typealias Reply = OrgLight.Reply
    private typealias Frame = OrgLight.Frame

    private func reply(_ box: String, _ asks: OrgLight.Asks?, card: String = "a", name: String? = nil, title: String = "Seedling light", folded: Bool = false) -> Reply {
        Reply(card: card, box: box, name: name ?? "Request \(box)", cardTitle: title, asks: asks, folded: folded)
    }

    /// A reply from `top` to `bottom`.
    private func frame(_ box: String, _ top: CGFloat, _ bottom: CGFloat, card: String = "a") -> Frame {
        Frame(id: OrgLight.id(card, box), top: top, bottom: bottom)
    }

    private func id(_ box: String, _ card: String = "a") -> String { OrgLight.id(card, box) }

    /// The bar's edge at `y`, a screen of 600.
    private func view(_ y: CGFloat) -> OrgLight.View { OrgLight.View(top: y, free: y + 600) }

    // MARK: The bar

    func testTheBarCountsWhatWaitsByWhatItAsks() {
        let all = [reply("1", .acknowledge), reply("2", .decide(choices: 3)), reply("3", .decide(choices: 0)), reply("4", nil), reply("5", .approve)]
        XCTAssertEqual(OrgLight.count(all, decides: true), 3)
        XCTAssertEqual(OrgLight.count(all, decides: false), 1)
        XCTAssertEqual(OrgLight.words(1, decides: false), "1 to acknowledge")
        XCTAssertEqual(OrgLight.count([reply("1", nil)], decides: false), 0)
    }

    /// Each key goes to the next of its own kind below him, the one he is at too while it is further down, and wraps to the first.
    func testAKeyGoesToTheNextOfItsKind() {
        let all = [reply("1", .acknowledge), reply("2", .decide(choices: 2)), reply("3", .acknowledge), reply("4", nil)], v = view(0)
        XCTAssertEqual(OrgLight.next(nil, in: all, decides: true), id("2"))
        XCTAssertEqual(OrgLight.next(id("1"), in: all, decides: false, top: v.under + OrgLight.View.gap, in: v), id("3"), "he stands at it")
        XCTAssertEqual(OrgLight.next(id("1"), in: all, decides: false, top: 400, in: v), id("1"), "it is in sight, further down")
        XCTAssertEqual(OrgLight.next(id("4"), in: all, decides: false), id("1"))
        XCTAssertEqual(OrgLight.next(id("2"), in: all, decides: true), id("2"), "the only one")
        XCTAssertNil(OrgLight.next(nil, in: [reply("1", nil)], decides: false))
    }

    // MARK: A long answer

    func testALongAnswerSaysItsStartAndHowMuchMoreThereIs() throws {
        XCTAssertNil(OrgLight.long("Twice a day."))
        XCTAssertNil(OrgLight.long((1...9).map { "Step \($0)" }.joined(separator: "\n\n")), "a line or two more is no reason to cut")
        let text = (1...20).map { "Step \($0) needs a name in the table." }.joined(separator: "\n\n"), long = try XCTUnwrap(OrgLight.long(text))
        XCTAssertTrue(text.hasPrefix(long.start))
        XCTAssertEqual(long.more, 20 - long.start.components(separatedBy: "\n\n").count)
    }

    // MARK: The reply he is at

    func testPresentIsTheReplyThatFillsMostOfWhatHeSees() {
        let f = [frame("1", 100, 500), frame("2", 510, 1400), frame("3", 1410, 1600)]
        XCTAssertEqual(OrgLight.present(f, in: view(0)), id("1"))
        XCTAssertEqual(OrgLight.present(f, in: view(300)), id("2"))
        XCTAssertEqual(OrgLight.present(f, in: view(1200)), id("3"))
        XCTAssertNil(OrgLight.present([], in: view(0)))
    }

    func testPresentBetweenTwoCardsIsTheLastAbove() {
        let f = [frame("1", 0, 100), frame("2", 2000, 2200, card: "b")]
        XCTAssertEqual(OrgLight.present(f, in: view(500)), id("1"))
        XCTAssertEqual(OrgLight.present(f, in: view(3000)), id("2", "b"))
    }

    func testPresentStaysOnWhatHeWasTakenToUntilHeScrollsOn() {
        // A short reply under the heading, a long one after it that fills more of the screen.
        let f = [frame("1", 50, 200), frame("2", 210, 1400)]
        let held = OrgLight.Held(id: id("1"), at: 0)
        XCTAssertEqual(OrgLight.present(f, in: view(0)), id("2"))
        XCTAssertEqual(OrgLight.present(f, in: view(0), held: held), id("1"))
        XCTAssertEqual(OrgLight.present(f, in: view(40), held: held), id("1"))
        XCTAssertEqual(OrgLight.present(f, in: view(41), held: held), id("2"))
        XCTAssertEqual(OrgLight.present(f, in: view(900), going: id("1")), id("1"))
        XCTAssertEqual(OrgLight.present(f, in: view(0), held: .init(id: id("gone"), at: 0)), id("2"))
    }

    func testPinnedIsTheCardAcrossTheBarsEdge() {
        let cards: [(id: String, top: CGFloat, bottom: CGFloat)] = [("a", 0, 900), ("b", 912, 2000)]
        XCTAssertNil(OrgLight.pinned(cards, in: view(0)))
        XCTAssertEqual(OrgLight.pinned(cards, in: view(100)), "a")
        XCTAssertNil(OrgLight.pinned(cards, in: view(840)), "too little of the card is left for a heading of its own")
        XCTAssertEqual(OrgLight.pinned(cards, in: view(930)), "b")
    }

    // MARK: His Snoozes on their way

    func testALateAnswerToAnEarlierSnoozeUndoesNoLaterOne() {
        var p = OrgLightPuts()
        let one = p.press("a", was: nil), two = p.press("a", was: "6 PM")
        XCTAssertNil(p.answered("a", two, ok: true, put: "9 PM"))
        XCTAssertNil(p.answered("a", one, ok: false, put: "6 PM"), "the first one's failure took back the second")
        // The newest did not go: back to what the server has, whichever answer comes first.
        for late in [false, true] {
            var p = OrgLightPuts(), shown: OrgLightPuts.Shown?
            let one = p.press("a", was: nil), two = p.press("a", was: "6 PM")
            if late {
                XCTAssertEqual(p.answered("a", two, ok: false, put: "9 PM"), .back(nil))
                shown = p.answered("a", one, ok: true, put: "6 PM")
            } else {
                XCTAssertNil(p.answered("a", one, ok: true, put: "6 PM"))
                shown = p.answered("a", two, ok: false, put: "9 PM")
            }
            XCTAssertEqual(shown, .back("6 PM"), "\(late)")
        }
        // Each reply by itself, and one that waited alone goes back to what it was.
        let b = p.press("b", was: "noon")
        XCTAssertEqual(p.answered("b", b, ok: false, put: nil), .back("noon"))
    }

    // MARK: Next

    func testNextGoesDownThePageAndWrapsToTheFirst() {
        let all = [reply("1", .acknowledge), reply("2", nil), reply("3", .decide(choices: 1)), reply("4", nil)]
        XCTAssertEqual(OrgLight.after(id("2"), in: all), id("3"))
        XCTAssertEqual(OrgLight.after(id("4"), in: all), id("1"))
        XCTAssertEqual(OrgLight.after(id("3"), in: all), id("1"))
        XCTAssertEqual(OrgLight.after(nil, in: all), id("1"))
        XCTAssertNil(OrgLight.after(id("1"), in: [reply("1", .acknowledge)]))
    }

    /// He handles whatever he is at and presses Next: every reply that waits is reached, whichever he began with.
    func testNextReachesEveryOneThatWaits() {
        for start in 0 ..< 6 {
            var all = (0 ..< 6).map { reply("\($0)", $0 % 2 == 0 ? .acknowledge : .decide(choices: 2)) }
            var at = all[start].id, seen = [at]
            while true {
                all = all.map { r in var r = r; if r.id == at { r.asks = nil }; return r }
                guard let n = OrgLight.after(at, in: all) else { break }
                at = n; seen.append(n)
            }
            XCTAssertEqual(Set(seen).count, 6)
        }
    }

    // MARK: The page's end

    func testTailLetsTheLastReplyBeginUnderTheHeading() {
        XCTAssertEqual(OrgLight.tail(rest: 200, height: 700, head: 43), 451)
        XCTAssertEqual(OrgLight.tail(rest: 900, height: 700, head: 43), 100)
        XCTAssertEqual(OrgLight.tail(rest: nil, height: 700, head: 43), 100)
    }

    // MARK: Coming and going

    func testOpensOnTheFirstThatWaits() {
        XCTAssertEqual(OrgLight.opening([reply("1", .acknowledge), reply("2", .acknowledge)], left: nil), .top)
        XCTAssertEqual(OrgLight.opening([reply("1", nil), reply("2", .acknowledge)], left: nil), .reply(id("2"), y: nil))
        XCTAssertEqual(OrgLight.opening([reply("1", nil, folded: true), reply("2", .acknowledge)], left: nil), .top,
                       "a folded one stands behind its line, so the second is the page's first")
        XCTAssertEqual(OrgLight.opening([reply("1", nil)], left: nil), .top)
        XCTAssertEqual(OrgLight.opening([], left: .init(id: id("1"), y: 10)), .top)
    }

    func testComesBackToTheReplyHeWasAtElseTheNextThatWaits() {
        let left = OrgLight.Left(id: id("2"), y: -120)
        XCTAssertEqual(OrgLight.opening([reply("1", .acknowledge), reply("2", .acknowledge)], left: left), .reply(id("2"), y: -120))
        XCTAssertEqual(OrgLight.opening([reply("1", .acknowledge), reply("2", nil), reply("3", .acknowledge)], left: left), .reply(id("3"), y: nil))
        XCTAssertEqual(OrgLight.opening([reply("1", nil), reply("3", .acknowledge)], left: left), .reply(id("3"), y: nil), "the one he was at is gone")
    }

    func testNewCardsStandAfterTheOnesHeHasInFrontOfHim() {
        XCTAssertEqual(OrgLight.order(["new", "a", "b"], kept: ["a", "b"]), ["a", "b", "new"])
        XCTAssertEqual(OrgLight.order(["b", "a"], kept: ["a", "gone", "b"]), ["a", "b"])
        XCTAssertEqual(OrgLight.order(["a", "b"], kept: []), ["a", "b"])
    }

    // MARK: Snooze

    func testSnoozeTimesLeaveOutATonightThatIsOver() throws {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let day = try XCTUnwrap(cal.date(from: DateComponents(year: 2026, month: 12, day: 14)))
        let noon = OrgLight.snoozes(now: day.addingTimeInterval(12 * 3600), calendar: cal)
        XCTAssertEqual(noon.first?.label, "In 1 hour")
        XCTAssertEqual(noon.first { $0.label == "Tonight" }?.until, day.addingTimeInterval(18 * 3600))
        XCTAssertFalse(OrgLight.snoozes(now: day.addingTimeInterval(17.8 * 3600), calendar: cal).contains { $0.label == "Tonight" })
        XCTAssertTrue(noon.allSatisfy { $0.until > day.addingTimeInterval(12 * 3600) })
    }

    // MARK: The switch

    func testOffUntilTheServerSaysOn() {
        XCTAssertFalse(OrgLight.inForce { _ in false })
        XCTAssertTrue(OrgLight.inForce { _ in true })
        XCTAssertFalse(OrgLight.inForce { $0 != OrgLight.experimentID })
        XCTAssertFalse(OrgLight.inForce { $0 == OrgLight.experimentID }, "it is drawn on cards whose keys are at their bottom")
    }
}
