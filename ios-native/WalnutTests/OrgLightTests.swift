import XCTest
@testable import Walnut

/// The lighter Threads page (threads_phone_light): which reply he is at, what the one floating key says, where Next goes
/// and wraps, where the page opens, and the count, its list and the handled line.
final class OrgLightTests: XCTestCase {
    private typealias Reply = OrgLight.Reply
    private typealias Frame = OrgLight.Frame

    private func reply(_ box: String, _ asks: OrgLight.Asks?, card: String = "a", name: String? = nil, title: String = "Seedling light",
                       ended: String? = nil, undo: Bool = false, folded: Bool = false) -> Reply {
        Reply(card: card, box: box, name: name ?? "Request \(box)", cardTitle: title, asks: asks, ended: ended, undo: undo, folded: folded)
    }

    /// A reply from `top` to `bottom`, its keys the last 50.
    private func frame(_ box: String, _ top: CGFloat, _ bottom: CGFloat, card: String = "a", rows: [ClosedRange<CGFloat>] = []) -> Frame {
        Frame(id: OrgLight.id(card, box), top: top, bottom: bottom, keys: bottom - 50, end: bottom - 6, rows: rows)
    }

    private func id(_ box: String, _ card: String = "a") -> String { OrgLight.id(card, box) }

    /// The bar's edge at `y`, a screen of 600 with the floating key's edge at its foot.
    private func view(_ y: CGFloat) -> OrgLight.View { OrgLight.View(top: y, free: y + 600) }

    // MARK: The count and its list

    func testCountSaysOnlyWhatWaits() {
        XCTAssertEqual(OrgLight.count([]), "Threads")
        XCTAssertEqual(OrgLight.count([reply("1", nil, ended: "Acknowledged")]), "Threads")
        XCTAssertEqual(OrgLight.count([reply("1", .acknowledge), reply("2", .acknowledge)]), "2 to acknowledge")
        XCTAssertEqual(OrgLight.count([reply("1", .acknowledge), reply("2", .decide(choices: 3)), reply("3", .decide(choices: 0)), reply("4", nil)]),
                       "2 to decide \u{00B7} 1 to acknowledge")
    }

    func testListPutsWhatToDecideFirstEachInThePagesOrder() {
        let all = [reply("1", .acknowledge), reply("2", nil), reply("3", .decide(choices: 2)), reply("4", .acknowledge), reply("5", .decide(choices: 0))]
        let l = OrgLight.listed(all)
        XCTAssertEqual(l.map(\.head), ["To decide", "To acknowledge"])
        XCTAssertEqual(l.map { $0.replies.map(\.box) }, [["3", "5"], ["1", "4"]])
        XCTAssertEqual(OrgLight.listed([reply("1", .acknowledge)]).map(\.head), ["To acknowledge"])
        XCTAssertTrue(OrgLight.listed([reply("1", nil)]).isEmpty)
    }

    func testListRowNamesItsCardUnlessItsWordsAreTheCard() {
        XCTAssertEqual(OrgLight.under(reply("1", .acknowledge, name: "How much light?")), "Seedling light")
        XCTAssertNil(OrgLight.under(reply("1", .acknowledge, name: "Seedling light")))
    }

    func testHandledLine() {
        XCTAssertEqual(OrgLight.handledLine(1), "1 handled Request")
        XCTAssertEqual(OrgLight.handledLine(9), "9 handled Requests")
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

    // MARK: The floating key

    func testKeyGoesDownToTheKeysBelowTheEdge() {
        let f = [frame("1", 50, 2000)]
        XCTAssertEqual(OrgLight.key([reply("1", .acknowledge)], f, in: view(0), present: id("1")), .go(.acknowledge))
        XCTAssertEqual(OrgLight.key([reply("1", .decide(choices: 3))], f, in: view(0), present: id("1")), .go(.decide(choices: 3)))
        XCTAssertEqual(OrgLight.Key.words(.acknowledge), "Go to Acknowledge")
        XCTAssertEqual(OrgLight.Key.words(.decide(choices: 3)), "See all 4 choices")
        XCTAssertEqual(OrgLight.Key.words(.decide(choices: 0)), "Go to your answer")
    }

    func testNoKeyBesideKeysHeCanSee() {
        XCTAssertEqual(OrgLight.key([reply("1", .acknowledge)], [frame("1", 50, 500)], in: view(0), present: id("1")), .none)
        // Another reply's keys stand whole on the screen while the one he is at runs on below.
        let two = [reply("1", .acknowledge), reply("2", .acknowledge)]
        XCTAssertEqual(OrgLight.key(two, [frame("1", 50, 300), frame("2", 310, 2000)], in: view(0), present: id("2")), .none)
        XCTAssertEqual(OrgLight.key(two, [frame("1", 50, 300), frame("2", 310, 2000)], in: view(250), present: id("2")), .go(.acknowledge),
                       "the first one's keys are under the pinned heading")
    }

    func testNeverNextWhileTheReplyHeIsAtWaits() {
        let two = [reply("1", .acknowledge), reply("2", .decide(choices: 2))]
        for y in stride(from: CGFloat(0), to: 2400, by: 25) {
            let f = [frame("1", 50, 1200), frame("2", 1210, 2400)], v = view(y), at = OrgLight.present(f, in: v)
            let k = OrgLight.key(two, f, in: v, present: at)
            XCTAssertNotEqual(k, .next, "at \(y)")
        }
    }

    func testNextOnceHandledAndNothingWhenNothingWaits() {
        let f = [frame("1", 50, 300), frame("2", 310, 2000)]
        XCTAssertEqual(OrgLight.key([reply("1", nil, ended: "Acknowledged", undo: true), reply("2", .acknowledge)], f, in: view(0), present: id("1")), .next)
        XCTAssertEqual(OrgLight.key([reply("1", nil, ended: "Acknowledged", undo: true), reply("2", nil)], f, in: view(0), present: id("1")), .none)
    }

    func testHandledReplyWhoseEndIsBelowSaysHowItEndedWithItsUndo() {
        let f = [frame("1", 50, 2000), frame("2", 2010, 2300)]
        let done = reply("1", nil, ended: "Acknowledged", undo: true)
        XCTAssertEqual(OrgLight.key([done, reply("2", .acknowledge)], f, in: view(0), present: id("1")), .ended("Acknowledged", undo: true, next: true))
        XCTAssertEqual(OrgLight.key([done], f, in: view(0), present: id("1")), .ended("Acknowledged", undo: true, next: false))
        XCTAssertEqual(OrgLight.key([reply("1", nil, ended: "Acknowledged", folded: true)], f, in: view(0), present: id("1")), .none)
    }

    /// The strip never says again what the reply's own line says in sight, however far its choices run on below.
    func testNoWordsInTheStripWhileTheReplysOwnLineIsInSight() {
        for word in ["Snoozed until 6 PM", "Chose Oak", "Replied", "Acknowledged"] {
            let all = [reply("1", nil, ended: word, undo: true), reply("2", .acknowledge)]
            var f = [frame("1", 50, 2000), frame("2", 2010, 2300)]
            f[0].said = 400
            XCTAssertEqual(OrgLight.key(all, f, in: view(0), present: id("1")), .next, word)
            f[0].said = 700
            XCTAssertEqual(OrgLight.key(all, f, in: view(0), present: id("1")), .ended(word, undo: true, next: true), word)
        }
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

    func testKeyWithNothingDrawnYetOffersNextOnly() {
        XCTAssertEqual(OrgLight.key([reply("1", .acknowledge)], [], in: view(0), present: nil), .next)
        XCTAssertEqual(OrgLight.key([], [], in: view(0), present: nil), .none)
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

    // MARK: The list's end and the page's

    /// Scrolled to its end the list has no key over its last row, which he could never reach under it.
    func testTheListSaysWhatIsUnderItsEndTillHeIsThere() {
        let ends: [CGFloat] = [80, 140, 200, 260, 320]
        XCTAssertEqual(OrgLight.more(ends, at: 0, height: 250, whole: 326), 2, "the key stands over what shows under 206")
        XCTAssertEqual(OrgLight.more(ends, at: 60, height: 250, whole: 326), 1)
        XCTAssertEqual(OrgLight.more(ends, at: 76, height: 250, whole: 326), 0)
        XCTAssertEqual(OrgLight.more(ends, at: 0, height: 400, whole: 326), 0, "all of it shows")
    }

    func testStripGrowsOverAChoiceItWouldCut() {
        let v = view(0)
        XCTAssertEqual(OrgLight.strip([frame("1", 0, 900, rows: [500 ... 544, 545 ... 620, 621 ... 700])], in: v), 55)
        XCTAssertEqual(OrgLight.strip([frame("1", 0, 900, rows: [500 ... 544, 556 ... 600])], in: v), 0)
        XCTAssertEqual(OrgLight.strip([], in: v), 0)
    }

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
                       "a folded one stands at the card's foot, so the second is the page's first")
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
