import XCTest

// Scrolling a list in a UI test by a distance the test controls, closed loop.
//
// A swipe flings, and how far a fling carries is the simulator's to decide: on a loaded one a
// 70 pt drag, even one held at its end, carried the Routines list 120 to 240 pt, so a helper that
// dragged a fixed step toward a 100 pt window jumped over it both ways eight times, gave up, and
// the test then measured a row parked under the navigation bar; the tap's own "scroll to visible"
// moved it, and the check read that as the app's jump (2026-11-17, lane B,
// RoutinesUITests.testTappedRowStaysPutUnderATallOpenRow 3 of 3; CI's swipes went past
// routines.row.r-acme-1 the same day). So every drag here is sized by the distance still to go,
// slow and held before it lifts, its effect is measured on the element and the next drag is
// scaled by it, and each look waits for the element to hold still first.
// `tests/web/ios-ui-test-list-scroll-guard.test.ts` keeps new scroll-until loops coming here.

/// Where a list row can be seen and tapped: under the navigation bar, and clear of the tab bar
/// (iOS 26's tab bar floats over the list, and a tap on a row under it lands on the bar) and of
/// the keyboard while one is up: a drag that starts on the keyboard never scrolls the list
/// (2026-11-26, CI: 24 drags from y 734 under a keyboard from y 540 left a thread's Follow up box
/// at y 1111), and the keyboard starts at the predictions bar over its keys (`keyboardTop`).
/// How far above the chat box's field (`chat.composer`) a control must end to be in sight on a
/// page with the box under its list: a full touch target. The box's panel starts above its field,
/// and the list's visible area ends at the panel (CI run 47307534860: a Conversation key 648 to 692,
/// the field at 706, the list's visible bottom at 684; its tap opened nothing).
/// tests/web/ios-ui-test-box-clearance-guard.test.ts keeps every into-sight band at it.
let boxClearance: CGFloat = 44

func listBand(_ app: XCUIApplication, clearOfTabBar: CGFloat = 8) -> ClosedRange<CGFloat> {
    let nav = app.navigationBars.firstMatch
    let tabs = app.tabBars.firstMatch
    let barTop = nav.exists ? nav.frame.maxY : app.frame.minY
    // The keyboard from the bar over its keys (`keyboardTop`): a drag on that bar moves no list.
    let cover = min(tabs.exists ? tabs.frame.minY : app.frame.maxY, keyboardTop(app) ?? .infinity, composerTop(app) ?? .infinity)
    let band = clearOfPockets(barTop...max(barTop + 1, cover - clearOfTabBar), scrollPockets(app))
    return band.lowerBound...max(band.lowerBound + 1, band.upperBound)
}

/// The top of the chat's message box when a chat is in front. The list goes on under it, but a drag
/// that starts on it moves nothing (iOS 27.2, where no pocket below keeps the band clear of it).
func composerTop(_ app: XCUIApplication) -> CGFloat? {
    let field = app.descendants(matching: .any)["chat.composer"].firstMatch
    guard field.exists, !field.frame.isEmpty, field.isHittable else { return nil }
    return field.frame.minY - 24
}

/// iOS 26 lays a scroll-edge "pocket" over a list's edges: a view across the screen from the top
/// to about 55 pt under the navigation bar, and one from about 65 pt over the tab bar to the
/// bottom, each holding an image named `AdditionalDimmingOverlay`, shown only while content lies
/// under that edge (a list at its top or end shows none there). A row inside one is drawn and
/// reads as hittable, yet on CI (iOS 26.5) a tap there sometimes opens nothing: all five such
/// failures in 60 runs of main had their target in a pocket, keys and rows at y 719 to 777 (the
/// pocket from 726.2) and a button at 122 to 166 (the pocket to 170.8), the last in run
/// 48504834143. On iOS 26.2 the same taps open (27 of 27). So a row is in sight only clear of
/// them. The pockets' vertical extents, at one moment; none when the app shows none.
func scrollPockets(_ app: XCUIApplication) -> [ClosedRange<CGFloat>] {
    guard let root = try? app.snapshot() else { return [] }
    return root.allNodes.compactMap { node in
        guard node.children.contains(where: { $0.identifier == "AdditionalDimmingOverlay" }),
              !node.frame.isEmpty else { return nil }
        return node.frame.minY...node.frame.maxY
    }
}

/// How far clear of a scroll-edge pocket a row must be to be in sight.
let pocketClearance: CGFloat = 4

/// `band` with its ends moved off the pockets that cover them: a pocket over its top (one
/// ending in its upper half) moves the top under it, one over its bottom moves the bottom above
/// it, each by `pocketClearance`. A band no pocket covers comes back as it was.
func clearOfPockets(_ band: ClosedRange<CGFloat>, _ pockets: [ClosedRange<CGFloat>]) -> ClosedRange<CGFloat> {
    var top = band.lowerBound, bottom = band.upperBound
    let mid = (top + bottom) / 2
    for pocket in pockets {
        if pocket.lowerBound <= band.lowerBound, pocket.upperBound > band.lowerBound, pocket.upperBound < mid {
            top = max(top, pocket.upperBound + pocketClearance)
        } else if pocket.upperBound >= band.upperBound, pocket.lowerBound < band.upperBound, pocket.lowerBound > mid {
            bottom = min(bottom, pocket.lowerBound - pocketClearance)
        }
    }
    return top...max(top, bottom)
}

/// How deep the top scroll-edge pocket reaches into the list band, with `pocketClearance`: about
/// 55 pt under the navigation bar (`scrollPockets`).
let topPocketDepth: CGFloat = 64

/// How far (points, down positive) a frame must move to lie inside `band`: 0 when it does. The
/// smallest move that gets it there with `margin` to spare, so what sits next to it stays in view.
/// A frame taller than the band is in place with its top in the band's upper half.
///
/// Where a frame counts as in place spans at least `2 * margin` of its top: a frame almost as tall
/// as the band may stand out of it by up to `margin` less half the room it leaves. A drag lands
/// within a few points of where it aims, never exactly, so a place narrower than that is hunted
/// back and forth until the tries run out (2026-12-10, CI run 48631487794: a 476.7 pt card in the
/// 487 pt band clear of the scroll-edge pockets had 12 pt to land in; 16 drags went 399, 406, 435,
/// 498 and round again). `ListScrollBandUITests` holds every height to it.
///
/// A frame within `topPocketDepth` of the band's height and not whole in it is in place with its
/// top just under the band's top. The band is that much shorter once the top pocket shows, and the
/// list's first row, too tall to fit under its own top, would be sent up by one band and back down
/// by the other until the tries ran out (a model of CI run 48631487794's loop: a first row 503 to
/// 545 pt tall under a 546 pt band). `ListScrollBandUITests` holds every height to settling there.
func distanceIntoBand(_ frame: CGRect, _ band: ClosedRange<CGFloat>, margin: CGFloat = 16) -> CGFloat {
    let lo = band.lowerBound, hi = band.upperBound
    if frame.height >= hi - lo {
        return frame.minY >= lo && frame.minY <= (lo + hi) / 2 ? 0 : lo + margin - frame.minY
    }
    let slack = max(1, margin - (hi - lo - frame.height) / 2)
    if frame.minY >= lo - slack && frame.maxY <= hi + slack { return 0 }
    let room = min(margin, (hi - lo - frame.height) / 2)
    if frame.height > hi - lo - topPocketDepth {
        return frame.minY >= lo - 1 && frame.minY <= lo + topPocketDepth + margin ? 0 : lo + room - frame.minY
    }
    let top = frame.minY < lo ? lo + room : hi - room - frame.height
    return top - frame.minY
}

/// Drags the list `dy` points (down positive) in the middle of the list band (`shown`, else
/// `listBand`): a slow drag that holds before it lifts, so the list stops about where the finger does.
/// A drag never starts on `field` (the view being typed in): a touch on the focused field is that
/// field's first and may move nothing (`KeyboardAwayDrag.swift`), so the drag starts above or below
/// it, shortened when the band leaves it less room there. Returns the drag it made (points, down positive).
@discardableResult
func dragList(_ app: XCUIApplication, by dy: CGFloat, in shown: ClosedRange<CGFloat>? = nil,
              avoiding field: XCUIElement? = nil, x: CGFloat? = nil) -> CGFloat {
    let band = shown ?? listBand(app)
    let mid = (band.lowerBound + band.upperBound) / 2
    var start = mid - dy / 2, length = dy
    if let field, field.exists, !field.frame.isEmpty {
        (start, length) = dragOffField(start: start, dy: dy, band: band, field: field.frame.insetBy(dx: 0, dy: -8))
    }
    let origin = app.coordinate(withNormalizedOffset: .zero)
    let from = origin.withOffset(CGVector(dx: x ?? app.frame.midX, dy: start))
    let to = origin.withOffset(CGVector(dx: x ?? app.frame.midX, dy: start + length))
    from.press(forDuration: 0.1, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.5)
    return length
}

/// Where a drag of `dy` inside `band` starts, and how long it is, so its start is off `field`:
/// `start` when it already is, else the nearest start below or above the field that keeps the
/// most of the drag inside the band.
func dragOffField(start: CGFloat, dy: CGFloat, band: ClosedRange<CGFloat>, field: CGRect) -> (CGFloat, CGFloat) {
    guard start >= field.minY, start <= field.maxY else { return (start, dy) }
    let lo = band.lowerBound, hi = band.upperBound, up = dy < 0, size = abs(dy)
    // Below the field: an upward drag needs `size` above its start, a downward one below it.
    let below = max(field.maxY, lo)
    let belowSize = below > hi ? 0 : min(size, up ? below - lo : hi - below)
    let above = min(field.minY, hi)
    let aboveSize = above < lo ? 0 : min(size, up ? above - lo : hi - above)
    let pick = belowSize >= aboveSize ? (below, belowSize) : (above, aboveSize)
    return (pick.0, up ? -pick.1 : pick.1)
}

/// The element's frame, nil when the list has it no more. `exists` then `frame` is two questions,
/// and a lazy list may drop the row between them, which fails the test on the spot.
func frameIfThere(_ element: XCUIElement) -> CGRect? {
    guard let frame = readOnce(element)?.frame, !frame.isEmpty else { return nil }
    return frame
}

/// Scrolls the list until `need(frame)` reads 0 for `target`, in at most `tries` drags that aim
/// at it; true when it got there. `need` says how far (points, down positive) the element must
/// still move. An element the list has not built yet is looked for upward with `up`, else
/// downward, a band's height a drag for up to `searches` drags (at the largest text sizes a list
/// is a dozen screens long); one a drag carried out of the list (a lazy list drops it) is looked
/// for back the way it came, then to both sides in turn, twice as far each time: a list back at its
/// end stands still, and would be dragged against it for good. `band` is where the drags start and
/// how far they go, when the list shows less than `listBand` (a sticky header over its top). No drag
/// starts on `field`, the view being typed in (`dragList`). `x`: where across the screen they go, for a
/// page whose rows are full-width menus: a slow drag from one opens it on a busy machine and scrolls
/// nothing (CI run 52304113571, 15 drags; the task page at the largest text).
@discardableResult
func scrollList(_ app: XCUIApplication, _ target: XCUIElement, up: Bool = false, tries: Int = 16,
                searches: Int = 30, band shown: (() -> ClosedRange<CGFloat>)? = nil,
                avoiding field: XCUIElement? = nil, x: CGFloat? = nil, need: (CGRect) -> CGFloat) -> Bool {
    // Content moved per point of drag, learned from the element's own moves: under 1 for the
    // touch slop, over 1 when the simulator lets a held drag glide on.
    var gain: CGFloat = 1
    var toward: CGFloat = up ? 1 : -1
    // The shortest drag that moves the list: about 24 pt goes to the touch slop, and it doubles
    // after a drag that moved nothing.
    var least: CGFloat = 24
    var aimed = 0, searched = 0
    // Drags still to make this way before a search turns round; unlimited until a drag lost the row.
    var sweep = Int.max, left = Int.max
    while aimed < tries, searched < searches {
        let band = shown?() ?? listBand(app)
        let room = max(60, band.upperBound - band.lowerBound - 60)
        guard frameIfThere(target) != nil else {
            // Not built yet: about a band's height a drag, so the row comes into the band.
            dragList(app, by: toward * room / max(1, gain), in: band, avoiding: field, x: x)
            searched += 1
            left -= 1
            if left == 0 { (toward, sweep) = (-toward, sweep * 2); left = sweep }
            continue
        }
        aimed += 1
        waitStill(target, timeout: 3)
        guard let start = frameIfThere(target) else { continue }
        let wanted = need(start)
        if wanted == 0 { return true }
        toward = wanted > 0 ? 1 : -1
        let command = toward * min(room, max(least, abs(wanted) / gain))
        // The gain is learned from the drag made, which is shorter when it started off the field.
        let dragged = dragList(app, by: command, in: band, avoiding: field, x: x)
        waitStill(target, timeout: 3)
        guard let end = frameIfThere(target) else {
            // Carried past the band and out of the list: back the other way, in shorter drags.
            toward = -toward
            (sweep, left) = (3, 3)
            gain = min(4, gain * 2)
            continue
        }
        let moved = end.midY - start.midY
        if moved * dragged > 0, abs(moved) >= 4 {
            gain = min(4, max(0.25, moved / dragged))
        } else {
            least = min(room, least * 2)
        }
    }
    waitStill(target, timeout: 3)
    let there = frameIfThere(target).map { need($0) == 0 } ?? false
    // What the failure message cannot say: where it stopped, in which band.
    if !there { print("scrollList gave up on \(target.identifier): frame \(String(describing: frameIfThere(target))), band \(shown?() ?? listBand(app))") }
    return there
}

/// Scrolls until `target` lies whole in `band` (`scrollList`), which is read once a look: how far the target must
/// still move is worked out in the band its drag is made in. Read again for that, the band of a page with a message
/// box cost a second or two a look (2026-12-30: 40 s of one 207 s Threads walk). After the last try it is read anew.
@discardableResult
func scrollIntoSight(_ app: XCUIApplication, _ target: XCUIElement, up: Bool = false, tries: Int = 16, searches: Int = 30,
                     avoiding field: XCUIElement? = nil, band: @escaping () -> ClosedRange<CGFloat>) -> Bool {
    var seen: ClosedRange<CGFloat>?
    let there = scrollList(app, target, up: up, tries: tries, searches: searches,
                           band: { let now = band(); seen = now; return now }, avoiding: field) { distanceIntoBand($0, seen ?? band()) }
    return there || frameIfThere(target).map { distanceIntoBand($0, band()) == 0 } ?? false
}

/// Scrolls until `target` lies whole in the list band (`listBand`), moving the list as little as
/// that takes; true when it does.
@discardableResult
func revealInList(_ app: XCUIApplication, _ target: XCUIElement, up: Bool = false, tries: Int = 16) -> Bool {
    scrollList(app, target, up: up, tries: tries) { distanceIntoBand($0, listBand(app)) }
}
