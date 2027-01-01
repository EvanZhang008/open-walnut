import XCTest
@testable import Walnut

/// A file a note names opens on a tap; a picture, another note and a web address do not go this way.
@MainActor
final class NoteFileReferenceTests: XCTestCase {
    private func tapped(_ word: String, in note: String) -> String? {
        let at = (note as NSString).range(of: word)
        XCTAssertNotEqual(at.location, NSNotFound)
        return NoteFileReference.at(at.location, in: note)
    }

    func testATapOnAFileNamesIt() {
        let note = "First line\n- see ![[_attachment/Garden plan.pdf|300]] and [the sheet](files/seed%20list.xlsx)\n[[Minutes.docx]]"
        XCTAssertEqual(tapped("Garden", in: note), "_attachment/Garden plan.pdf")
        XCTAssertEqual(tapped("the sheet", in: note), "./files/seed list.xlsx")
        XCTAssertEqual(tapped("Minutes", in: note), "Minutes.docx")
        XCTAssertNil(tapped("First", in: note))
        XCTAssertNil(tapped(" and ", in: note))
    }

    func testARecordingATextAndAnArchiveOpenToo() {
        let note = "[oven bell](_attachment/bell_1.m4a) ![[clip.MOV]] [[seeds.csv]] [[all.zip]] [page](old%20page.html)"
        XCTAssertEqual(NoteFileReference.all(in: note), ["./_attachment/bell_1.m4a", "clip.MOV", "seeds.csv", "all.zip", "./old page.html"])
        XCTAssertEqual(tapped("oven bell", in: note), "./_attachment/bell_1.m4a")
        XCTAssertEqual(MarkdownSerializer.serialize(
            frontmatter: nil, attributed: MarkdownAttributed.parse(note, maxImageWidth: 300).attributed), note)
    }

    func testOtherReferencesStayText() {
        for note in ["![[photo.png]]", "[[Another note]]", "[site](https://example.com/a.pdf)", "[site](//example.com/a.csv)", "plain plan.pdf", ""] {
            for index in 0...note.utf16.count { XCTAssertNil(NoteFileReference.at(index, in: note), "\(note) at \(index)") }
        }
    }

    /// What a tap reads is the note as drawn: an underscore in a file's name is no italic there.
    func testAFileIsFoundInTheNoteAsDrawn() {
        let note = "See [the plan](_attachment/plan_v2.pdf), [[my_plan_v3.docx]] and _really_ ![[_attachment/a_b_c.pdf]]"
        let attributed = MarkdownAttributed.parse(note, maxImageWidth: 300).attributed
        let drawn = attributed.string
        XCTAssertEqual(NoteFileReference.all(in: drawn), ["./_attachment/plan_v2.pdf", "my_plan_v3.docx", "_attachment/a_b_c.pdf"])
        XCTAssertFalse(drawn.contains("_really_"), "the italic beside them is still one")
        XCTAssertEqual(MarkdownSerializer.serialize(frontmatter: nil, attributed: attributed), note)
        for word in ["the plan", "my_plan", "a_b_c"] {
            let at = (drawn as NSString).range(of: word).location
            XCTAssertEqual(attributed.attribute(.foregroundColor, at: at, effectiveRange: nil) as? UIColor, Theme.tintColor, word)
        }
    }

    func testWordsTypedAfterAFileAreNotPartOfItsLink() {
        let storage = NSTextStorage(attributedString: MarkdownAttributed.parse("![[plan.pdf]]", maxImageWidth: 300).attributed)
        let typing = WysiwygEditor.Coordinator.typingAttributes(at: storage.length, in: storage)
        XCTAssertEqual(typing[.foregroundColor] as? UIColor, MarkdownAttributed.color(for: .body))
    }

    /// The colour that says "tap me" changes nothing that is saved.
    func testANoteWithAFileIsSavedAsItWas() {
        let note = "Plan: ![[_attachment/plan_v2.pdf]] and more"
        let attributed = MarkdownAttributed.parse(note, maxImageWidth: 300).attributed
        XCTAssertEqual(MarkdownSerializer.serialize(frontmatter: nil, attributed: attributed), note)
        let at = (attributed.string as NSString).range(of: "plan_v2").location
        XCTAssertNotEqual(attributed.attribute(.foregroundColor, at: at, effectiveRange: nil) as? UIColor,
                          attributed.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor)
    }
}
