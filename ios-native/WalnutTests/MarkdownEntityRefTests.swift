import XCTest
@testable import Walnut

/// The server's entity-pill markup (`<task-ref id="…" label="…"/>`) must
/// render as a bold label in chat bubbles, never as raw XML.
final class MarkdownEntityRefTests: XCTestCase {
    func testTaskRefBecomesBoldLabel() {
        let input = #"已创建: <task-ref id="00000000-0000" label="Water the beds by the shed"/>(Garden 项目)。"#
        let out = MarkdownParser.replaceEntityRefs(input)
        XCTAssertEqual(out, "已创建: **Water the beds by the shed**(Garden 项目)。")
    }

    func testSessionRefAndMissingLabelFallsBackToId() {
        XCTAssertEqual(
            MarkdownParser.replaceEntityRefs(#"see <session-ref id="abc-123"/> for details"#),
            "see **abc-123** for details"
        )
    }

    func testMultipleRefsAndNoRefPassthrough() {
        let two = #"<task-ref id="a" label="First"/> then <task-ref id="b" label="Second"/>"#
        XCTAssertEqual(MarkdownParser.replaceEntityRefs(two), "**First** then **Second**")
        // No-ref text must come back untouched (same instance semantics).
        let plain = "ordinary **markdown** stays as-is <u>too</u>"
        XCTAssertEqual(MarkdownParser.replaceEntityRefs(plain), plain)
    }

    func testProjectAndSourceRefsRenderTheirLabels() {
        // A row picked from the composer's "@" sources rides the user's message
        // as <source-ref/>; it must read as its label here, never raw XML.
        let input = #"ask <source-ref id="slack:user:U1" label="Alice Example"/> about <project-ref id="Garden"/>"#
        XCTAssertEqual(MarkdownParser.replaceEntityRefs(input), "ask **Alice Example** about **Garden**")
    }

    func testUnclosedOrEmptyRefIsLeftAlone() {
        // A ref with neither id nor label has nothing to render, so leave the
        // raw text rather than silently deleting content.
        let empty = #"<task-ref foo="bar"/>"#
        XCTAssertEqual(MarkdownParser.replaceEntityRefs(empty), empty)
    }
}
