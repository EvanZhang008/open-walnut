import XCTest
import SwiftUI
import UIKit
@testable import Walnut

/// `WalnutSegmentedPicker` never cuts its words (standard.md: "The words that tell one item from
/// another never cut"; 2026-12-01: the New Session sheet's six Permission Modes read "Don't…" and
/// "Acce…" on a phone). Each switch of the app is drawn with its real words in a column narrower
/// than any phone gives it, at the default text size and at the largest, and every word of the
/// system segmented control drawn must fit its segment; a switch that does not fit collapses to its
/// menu key instead (no segmented control at all).
///
/// `callSites` names the file of every `WalnutSegmentedPicker(` in the app, and
/// tests/web/ios-ui-standard-ratchet.test.ts fails when a file gains or loses one without this list
/// following: a new switch gets its words checked here.
final class WalnutSegmentedPickerFitTests: XCTestCase {
    static let callSites = [
        "ChatDrawer.swift",
        "FocusMusicView.swift",
        "NewSessionSheet.swift",
        "OrgCardScreen.swift",
        "OrgNodePage.swift",
        "ProjectFirstPlaceList.swift",
        "TaskPropertiesList.swift",
        "TaskSyncViews.swift",
    ]

    /// Each call site's words, as the app builds them (a service name and a count as long as real ones).
    private static var switches: [(name: String, words: [String], compact: Bool)] {
        [
            ("ChatDrawer.swift", ChatDrawerView.allCases.map(\.label), false),
            ("FocusMusicView.swift", FocusMusicOrder.allCases.map(\.label), false),
            ("NewSessionSheet.swift", NewSessionSheet.PermissionMode.allCases.map(\.label), false),
            ("OrgCardScreen.swift", OrgCardFlow.Unit.allCases.map(\.label), true),
            ("OrgNodePage.swift", OrgNodeTab.allCases.map { $0 == .threads ? "\($0.label) 128" : $0.label }, false),
            ("ProjectFirstPlaceList.swift", ProjectFirst.PlaceOrder.allCases.map(\.title), true),
            ("TaskPropertiesList.swift", TaskPropertyLogic.statusChoices.map(\.label), false),
            ("TaskSyncViews.swift", ["Local", "Project Tracker"], false),
        ]
    }

    /// Narrower than a row's content on the smallest phone (375 pt less the inset list's margins).
    private static let column: CGFloat = 300

    @MainActor
    func testNoSwitchCutsItsWordsAtTheDefaultOrTheLargestTextSize() {
        XCTAssertEqual(Self.switches.map(\.name).sorted(), Self.callSites.sorted(), "a call site without its words here")
        for size in [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge] {
            for s in Self.switches {
                let cut = cutWords(s.words, compact: s.compact, size: size)
                XCTAssertEqual(cut, [], "\(s.name) at \(size.rawValue): these words are cut")
            }
        }
    }

    /// The fallback is real: six modes do not fit a phone's row and collapse to the menu key, while
    /// two short words stay a segmented switch, at both sizes' measure.
    @MainActor
    func testASwitchThatDoesNotFitCollapsesAndOneThatFitsStaysSegmented() {
        let six = NewSessionSheet.PermissionMode.allCases.map(\.label)
        XCTAssertEqual(draw(AnyView(Probe(words: six, compact: false, column: Self.column)), size: .large), .collapsed,
                       "six Permission Modes still draw as a segmented switch at phone width")
        XCTAssertEqual(draw(AnyView(Probe(words: ChatDrawerView.allCases.map(\.label), compact: false, column: Self.column)),
                            size: .large), .segmented(cut: []),
                       "Org | Chats no longer draws as a segmented switch")
    }

    /// The check itself sees a cut word: the bare system control, given six modes in a narrow
    /// column, truncates, and this test's walk reports it (else the guard above could pass on nothing).
    @MainActor
    func testTheWalkSeesTheWordsTheSystemControlCuts() {
        let six = NewSessionSheet.PermissionMode.allCases.map(\.label)
        guard case .segmented(let cut) = draw(AnyView(BareProbe(words: six, column: 150)), size: .large) else {
            return XCTFail("the bare segmented Picker drew no UISegmentedControl")
        }
        XCTAssertFalse(cut.isEmpty, "six modes in 150 pt read whole: the walk cannot see a cut word")
    }

    // MARK: - Drawing

    @MainActor
    private func cutWords(_ words: [String], compact: Bool, size: UIContentSizeCategory) -> [String] {
        guard case .segmented(let cut) = draw(AnyView(Probe(words: words, compact: compact, column: Self.column)), size: size)
        else { return [] }
        return cut
    }

    enum Drawn: Equatable { case collapsed, segmented(cut: [String]) }

    /// Draws `view` in a phone-sized window at text size `size` and, while it is still on screen
    /// (a view out of its window loses its traits), reads what came out: the menu key, or the
    /// system segmented control with the words it cut (a label narrower than its own text).
    @MainActor
    private func draw(_ view: AnyView, size: UIContentSizeCategory) -> Drawn {
        let host = UIHostingController(rootView: view)
        host.traitOverrides.preferredContentSizeCategory = size
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = host
        window.isHidden = false
        defer { window.rootViewController = nil; window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        host.view.layoutIfNeeded()
        guard let control = Self.first(UISegmentedControl.self, in: host.view) else { return .collapsed }
        control.layoutIfNeeded()
        XCTAssertEqual(control.traitCollection.preferredContentSizeCategory, size, "the text size did not reach the control")
        let labels = Self.labels(in: control).filter { !$0.isHidden && $0.alpha > 0 && !($0.text ?? "").isEmpty }
        XCTAssertFalse(labels.isEmpty, "the segmented control drew no words")
        return .segmented(cut: labels.filter { $0.intrinsicContentSize.width > $0.bounds.width + 0.5 }.compactMap(\.text))
    }

    private static func first<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let hit = view as? T { return hit }
        for sub in view.subviews { if let hit = first(type, in: sub) { return hit } }
        return nil
    }

    private static func labels(in view: UIView) -> [UILabel] {
        (view as? UILabel).map { [$0] } ?? view.subviews.flatMap { labels(in: $0) }
    }

    /// SwiftUI's own segmented Picker with no fallback: what every switch was before.
    private struct BareProbe: View {
        let words: [String]
        let column: CGFloat
        @State private var pick = 0

        var body: some View {
            Picker("Bare", selection: $pick) {
                ForEach(words.indices, id: \.self) { i in Text(words[i]).tag(i) }
            }
            .pickerStyle(.segmented)
            .frame(width: column)
        }
    }

    private struct Probe: View {
        let words: [String]
        let compact: Bool
        let column: CGFloat
        @State private var pick = 0

        var body: some View {
            VStack(alignment: .leading) {
                WalnutSegmentedPicker("Probe", selection: $pick, items: words.enumerated().map { ($0.offset, $0.element) },
                                      compact: compact)
            }
            .frame(width: column)
        }
    }
}
