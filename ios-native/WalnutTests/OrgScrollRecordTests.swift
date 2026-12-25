import XCTest
@testable import Walnut

/// The line of numbers each scroll of the Threads list leaves in the app's log (`OrgScrollRecord`).
@MainActor
final class OrgScrollRecordTests: XCTestCase {
    private var record: OrgScrollRecord!
    private var lines: [[String: String]] = []
    private var now = 100.0
    private var y: CGFloat = 0
    private let sixtieth = 1.0 / 60

    override func setUp() async throws {
        lines = []
        now = 100
        y = 0
        record = OrgScrollRecord()
        record.write = { [weak self] in self?.lines.append($0) }
        record.list = { .init(cards: 42, screens: 61.4) }
    }

    /// `count` frames, the list moving at each.
    private func scroll(_ count: Int, gap: TimeInterval? = nil) {
        for _ in 0..<count {
            y += 20
            record.moved(to: y, at: now)
            now += gap ?? sixtieth
            record.frame(at: now, expected: sixtieth)
        }
    }
    /// The list stands still for `seconds`.
    private func rest(_ seconds: TimeInterval) {
        for _ in 0..<Int(seconds * 60) {
            now += sixtieth
            record.frame(at: now, expected: sixtieth)
        }
    }

    func testAScrollLeavesOneLineOfItsLateFramesAndItsWorst() {
        scroll(60)
        scroll(1, gap: 0.3)
        scroll(1, gap: 0.06)
        scroll(60)
        XCTAssertEqual(lines.count, 0, "nothing is written while he scrolls")
        rest(1.2)
        XCTAssertEqual(lines.count, 1)
        let l = lines[0]
        XCTAssertEqual(l["late"], "2")
        XCTAssertEqual(l["worstMs"], "300")
        XCTAssertEqual(l["over250"], "1")
        XCTAssertEqual(l["over50"], "2")
        XCTAssertEqual(l["hz"], "60")
        XCTAssertEqual(l["cards"], "42")
        XCTAssertEqual(l["listScreens"], "61")
        rest(5)
        XCTAssertEqual(lines.count, 1, "a list that stands still writes nothing")
    }

    func testQuickFlingsAreOneScrollAndTheRestBetweenThemIsNotCounted() {
        for _ in 0..<4 { scroll(30); rest(0.5) }
        rest(1)
        XCTAssertEqual(lines.count, 1)
        // Only the first moments of each rest are part of the scroll.
        XCTAssertLessThan(Int(lines[0]["frames"]!)!, 4 * 30 + 4 * 9)
    }

    /// The time between two scrolls belongs to neither.
    func testALongRestBetweenTwoScrollsIsNoFreeze() {
        scroll(60)
        rest(1.2)
        now += 20
        scroll(60)
        rest(1.2)
        XCTAssertEqual(lines.count, 2)
        for l in lines { XCTAssertEqual(l["late"], "0", "worst \(l["worstMs"] ?? "?") ms") }
    }

    func testAFreezeBeforeTheFirstFrameIsPartOfTheScroll() {
        scroll(1, gap: 1.4)
        scroll(60)
        rest(1.2)
        XCTAssertEqual(lines.first?["worstMs"], "1400")
    }

    func testAShortFlingThatFrozeIsWritten() {
        scroll(8)
        scroll(2, gap: 0.4)
        rest(1.2)
        XCTAssertEqual(lines.first?["over250"], "2")
    }

    func testAScreenThatChangesItsRateIsNotLate() {
        scroll(20)
        for _ in 0..<40 {
            y += 10
            record.moved(to: y, at: now)
            now += 1.0 / 120
            record.frame(at: now, expected: 1.0 / 120)
        }
        for _ in 0..<20 {
            y += 10
            record.moved(to: y, at: now)
            now += sixtieth
            record.frame(at: now, expected: sixtieth)
        }
        rest(1.2)
        XCTAssertEqual(lines.first?["late"], "0")
    }

    /// The page goes to a card, or its keeper makes room: no finger, no scroll of his.
    func testAMoveWithNoFingerIsNoScrollOfHis() {
        let scroll = UIScrollView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        for i in 1...40 {
            scroll.contentOffset.y = CGFloat(i) * 50
            record.moved(scroll)
        }
        record.end()
        XCTAssertEqual(record.frames, OrgScrollFrames())
        XCTAssertEqual(lines.count, 0)
    }

    /// A late frame says what the list did in it.
    func testALateFrameSaysWhetherTheListWasDrawnAnewOrBuiltCards() {
        scroll(30)
        OrgHisScroll.draws += 1
        scroll(1, gap: sixtieth + 0.1)
        scroll(3)
        OrgHisScroll.builds += 1
        scroll(1)
        scroll(1, gap: sixtieth + 0.05)
        scroll(3)
        scroll(1, gap: sixtieth + 0.2)
        rest(1.2)
        XCTAssertEqual(lines.first?["drawnMs"], "100")
        XCTAssertEqual(lines.first?["builtMs"], "50", "asked for just before a frame, laid out in the next")
        XCTAssertEqual(lines.first?["lateMs"], "350")
    }

    /// A list out of the page moves no more, whatever its last touch was.
    func testAListThatStandsStillOrLeftThePageIsNotMoving() async {
        let scroll = UIScrollView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        OrgHisScroll.moved(scroll)
        XCTAssertTrue(OrgHisScroll.isOn, "between two flings it is as good as moving")
        try? await Task.sleep(for: .seconds(OrgHisScroll.restAfter + 0.1))
        XCTAssertFalse(OrgHisScroll.isOn)
    }

    func testAnEmptySpaceIsTimedAsLongAsItStands() {
        scroll(30)
        record.showsEmpty = { true }
        scroll(12)
        record.showsEmpty = { false }
        scroll(30)
        record.showsEmpty = { true }
        scroll(3)
        record.showsEmpty = { false }
        rest(1.2)
        XCTAssertEqual(lines.first?["empty"], "15")
        XCTAssertEqual(lines.first?["worstEmptyMs"], "200")
    }

    func testATouchThatHardlyMovesLeavesNothing() {
        scroll(5)
        rest(1.2)
        XCTAssertEqual(lines.count, 0)
    }

    /// Numbers alone: a word or an id of a thread must never get into the line.
    func testTheLineHoldsNumbersAlone() {
        scroll(60)
        rest(1.2)
        XCTAssertEqual(lines.count, 1)
        for (key, value) in lines[0] { XCTAssertNotNil(Int(value), "\(key)=\(value)") }
    }

    /// What the record itself takes of a frame, on a list as long as his longest: far under a tenth of a
    /// frame at 120 a second, or it would cause what it measures.
    func testTheRecordTakesNothingFromAScroll() {
        let cards = OrgCardWindow()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        let scroll = UIScrollView(frame: window.bounds)
        window.addSubview(scroll)
        cards.scroll = scroll
        // Every place an empty one, which takes the longest to look over.
        cards.opens = true
        var views: [OrgCardWindow.Visit] = []
        for i in 0..<700 {
            let view = OrgCardWindow.Visit(), key = "th-\(i)"
            views.append(view)
            let slot = cards.slot(key, thread: key, shows: i, view: view)
            cards.laidOut(slot, by: view, frame: CGRect(x: 0, y: CGFloat(i) * 800, width: 400, height: 800), shows: i)
        }
        XCTAssertEqual(cards.record.list().cards, 700)
        XCTAssertFalse(cards.showsHole, "one in sight would end the look early")
        let passes = PerfGate.passes(5) { _ in PerfGate.ms { for _ in 0..<100 { _ = cards.showsHole } } }
        print("[evidence] the scroll record, 100 frames on 700 places: \(PerfGate.summary(passes))")
        XCTAssertLessThan(PerfGate.median(passes), 80)
    }
}
