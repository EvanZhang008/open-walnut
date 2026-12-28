import XCTest
@testable import Walnut

/// Voice mode reads an answer from its first sentence while the session still writes it
/// (the user, 2026-12-20: "when it finds the first words, start right away"). These drive
/// the cutting with the text as it grows.
final class VoiceReadQueueTests: XCTestCase {
    private func texts(_ pieces: [VoiceReadQueue.Piece]) -> [String] { pieces.map(\.text) }

    func testTheFirstSentenceIsReadyBeforeTheReplyEnds() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Sure", final: false)), [])
        XCTAssertEqual(texts(q.next("Sure. I will chec", final: false)), ["Sure."])
        XCTAssertEqual(texts(q.next("Sure. I will check the logs. Then", final: false)), ["I will check the logs."])
        XCTAssertEqual(texts(q.next("Sure. I will check the logs. Then I fix it", final: true)), ["Then I fix it."])
        XCTAssertEqual(texts(q.next("Sure. I will check the logs. Then I fix it", final: true)), [])
    }

    func testChineseCutsAtTheFullStopNotTheComma() {
        var q = VoiceReadQueue()
        // "\u{597D}\u{7684}\u{FF0C}\u{6211}\u{6765}\u{770B}\u{3002}" is a Chinese sentence with a comma inside.
        let first = "\u{597D}\u{7684}\u{FF0C}\u{6211}\u{6765}\u{770B}\u{3002}"
        XCTAssertEqual(texts(q.next(first + "\u{7136}\u{540E}", final: false)), [first])
        XCTAssertEqual(q.language, "zh-CN", "Chinese tells the voice at once")
    }

    func testNumbersAndVersionsAreNotSentenceEnds() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("It takes 3.5 seconds on v1.2", final: false)), [])
        XCTAssertEqual(texts(q.next("It takes 3.5 seconds on v1.2 now. Next", final: false)), ["It takes 3.5 seconds on v1.2 now."])
    }

    func testACodeBlockIsNeverCutAndNeverRead() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Run this:\n```\nls -la. Then more", final: false)), ["Run this:"])
        XCTAssertEqual(texts(q.next("Run this:\n```\nls -la. Then more\n```\nDone. Bye", final: false)), ["Done."])
    }

    func testNothingAfterTheRuleIsRead() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Short answer.\n---\nThe details. More.", final: false)),
                       ["Short answer.", SpokenText.restOnScreen])
        XCTAssertTrue(q.ended)
        XCTAssertEqual(texts(q.next("Short answer.\n---\nThe details. More. Even more.", final: true)), [])
    }

    func testARuleBeforeAnythingIsADivider() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("---\nHello there. ", final: false)), ["Hello there."])
    }

    func testTheBudgetEndsWithTheRestOnScreen() {
        var q = VoiceReadQueue()
        q.budget = 2
        let text = "One two three. Four five six. Seven eight nine. Ten eleven twelve. "
        XCTAssertEqual(texts(q.next(text, final: false)), ["One two three.", SpokenText.restOnScreen])
        XCTAssertTrue(q.ended)
    }

    func testATagOfWalnutsOwnIsHeldUntilItsLineIsComplete() {
        var q = VoiceReadQueue()
        let partial = "Done.\n<walnut-card thread=\"th-1\" summary=\"A. B"
        XCTAssertEqual(texts(q.next(partial, final: false)), ["Done."])
        XCTAssertEqual(texts(q.next(partial, final: false)), [])
        // Complete, the line has no spoken form.
        XCTAssertEqual(texts(q.next(partial + "\"/>\nNext one. ", final: false)), ["Next one."])
    }

    func testTheFinishedAnswerContinuesWhereTheVoiceWas() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Hello there. How", final: false)), ["Hello there."])
        // The turn ended: its row holds the same words, the last ones complete now.
        XCTAssertEqual(texts(q.next("Hello there. How are you?", final: true)), ["How are you?"])
    }

    func testAWordedDifferentlyFinishIsNotReadAgain() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("First part here. Second", final: false)), ["First part here."])
        // The row lost the live text's trailing space and gained a final sentence.
        XCTAssertEqual(texts(q.next("**First** part here. Second part.", final: true)), ["Second part."])
    }

    func testANewShorterBlockIsReadFromItsStart() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("A long first block of words. ", final: false)), ["A long first block of words."])
        XCTAssertEqual(texts(q.next("New. ", final: false)), ["New."])
    }

    func testVoiceModeTurnedOnMidTurnSkipsWhatWasShown() {
        let shown = "Already on screen. "
        var q = VoiceReadQueue(skipping: shown)
        XCTAssertEqual(texts(q.next(shown + "New words. ", final: false)), ["New words."])
    }

    /// It starts after a part that is over, and nothing follows that part yet: not one word of it is said
    /// again, however often the same text is asked about.
    func testItStartsAfterAPartWithNothingBehindItYet() {
        for part in ["Look at the log.", "Look at the log. Then at the disk. Both take a while.", "Look at the log. Then at the disk"] {
            let end = VoiceReadQueue.spokenLetters(part).count
            var q = VoiceReadQueue(after: end, in: part, language: "en-US")
            for _ in 0..<2 { XCTAssertEqual(texts(q.next(part, final: false)), [], part) }
            XCTAssertEqual(texts(q.next(part + "\n\nThe disk", final: false)), [], part)
            XCTAssertEqual(texts(q.next(part + "\n\nThe disk is full. It", final: false)), ["The disk is full."], part)
            XCTAssertEqual(texts(q.next(part + "\n\nThe disk is full. It is old.", final: true)), ["It is old."], part)
            // The turn ended on that part.
            var last = VoiceReadQueue(after: end, in: part, language: "en-US")
            XCTAssertEqual(texts(last.next(part, final: false)), [], part)
            XCTAssertEqual(texts(last.next(part, final: true)), [], part)
        }
    }

    func testOneVoiceForTheWholeAnswer() {
        var q = VoiceReadQueue()
        let zh = "\u{6211}\u{5DF2}\u{7ECF}\u{770B}\u{8FC7}\u{65E5}\u{5FD7}\u{4E86}\u{3002}"
        let pieces = q.next(zh + "\nOK, PR merged.\n", final: false)
        XCTAssertEqual(pieces.map(\.language), ["zh-CN", "zh-CN"])
    }

    func testAListIsReadItemByItem() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Two things:\n- first\n- sec", final: false)), ["Two things:", "first."])
    }

    func testAShortEnglishPieceDoesNotPickAnOddVoice() {
        var q = VoiceReadQueue()
        XCTAssertEqual(q.next("Ok. ", final: false).map(\.language), ["en-US"])
        XCTAssertNil(q.language, "a short English piece tells nothing yet")
        // Chinese that follows takes over: an English voice cannot read it.
        let zh = "\u{6211}\u{770B}\u{8FC7}\u{4E86}\u{3002}"
        XCTAssertEqual(q.next("Ok. " + zh + "\n", final: false).map(\.language), ["zh-CN"])
    }

    func testTheBudgetCapsTheFirstPieceToo() {
        var q = VoiceReadQueue()
        q.budget = 2
        let pieces = texts(q.next("One two three four five six seven eight nine ten. ", final: false))
        XCTAssertEqual(pieces.count, 2)
        XCTAssertEqual(pieces.last, SpokenText.restOnScreen)
        XCTAssertLessThanOrEqual(SpokenText.estimatedSeconds(pieces[0]), 2)
    }

    func testAFenceSplitAcrossUpdatesIsNeverRead() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Here:\n``", final: false)), ["Here:"])
        XCTAssertEqual(texts(q.next("Here:\n```swift\nlet a = 1. b", final: false)), [])
        XCTAssertEqual(texts(q.next("Here:\n```swift\nlet a = 1. b\n```\nAfter. ", final: false)), ["After."])
    }

    func testATildeOrIndentedFenceIsACodeBlockToo() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Run:\n  ~~~\n  make. all\n  ~~~\nDone. ", final: false)), ["Run:", "Done."])
    }

    func testATableIsHeldUntilItsRowIsCompleteAndNotRead() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Results:\n| a. b | c", final: false)), ["Results:"])
        XCTAssertEqual(texts(q.next("Results:\n| a. b | c |\n|---|---|\nThat is all. ", final: false)), ["That is all."])
    }

    func testATagAfterAFenceIsStillHeld() {
        var q = VoiceReadQueue()
        let text = "```\nx\n```\n<walnut-card thread=\"th-1\" latest=\"A. B"
        XCTAssertEqual(texts(q.next(text, final: false)), [])
        XCTAssertEqual(texts(q.next(text + "\"/>\nOk now. ", final: false)), ["Ok now."])
    }

    func testNoCutInsideALinkEmphasisOrCode() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("See [the doc. here](https://x.dev/a?b=1) and *this. that* or `a; b` now. Next", final: false)),
                       ["See the doc. here and this. that or a; b now."])
    }

    func testAListNumberOrAbbreviationIsNoSentenceEnd() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("1. Use tools, e.g. grep", final: false)), [])
        XCTAssertEqual(texts(q.next("1. Use tools, e.g. grep. More", final: false)), ["Use tools, e.g. grep."])
    }

    func testAStarListIsCutAtEachItem() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("* one. two\n* thr", final: false)), ["one. two."])
        XCTAssertEqual(texts(q.next("* one. two\n* three\n", final: false)), ["three."])
    }

    func testARepeatedShortTailDoesNotLoseThePlace() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Yes. Yes. ", final: false)), ["Yes. Yes."])
        // The rows say it again with markdown: nothing new is read twice.
        XCTAssertEqual(texts(q.next("**Yes.** Yes. Then no.", final: true)), ["Then no."])
    }

    func testTheFinalRowsOfSeveralAnswersContinueAfterTheVoice() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Looking now. Found", final: false)), ["Looking now."])
        // The turn ended: two answer rows joined, the first one a little different.
        XCTAssertEqual(texts(q.next("Looking now.\n\nFound it. All fixed.", final: true)), ["Found it. All fixed."])
    }

    func testRowsAfterNewWordsPickUpAfterTheVoicesPlace() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Old part here. New answer starts. Then", final: false)),
                       ["Old part here. New answer starts."])
        // Only the text after the person's newest words is in the rows now.
        XCTAssertEqual(texts(q.next("New answer starts. Then more.", final: true)), ["Then more."])
    }

    func testAMultiLineStyleOrSvgBlockIsNeverRead() {
        var q = VoiceReadQueue()
        let parts = ["Chart:\n<style>\n", ".a { color: red; }\n", "</style>\n<svg>\n<text>Label here</text>\n", "</svg>\nDone. "]
        var text = ""
        var said: [String] = []
        for part in parts {
            text += part
            said += texts(q.next(text, final: false))
        }
        XCTAssertEqual(said, ["Chart:", "Done."])
    }

    func testAFenceClosedOnItsOwnLineDoesNotSilenceTheRest() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Run:\n```npm i```\nThen this works. Bye", final: false)), ["Run:", "Then this works."])
    }

    func testAFenceInsideAnotherKindOfFenceStaysCode() {
        var q = VoiceReadQueue()
        let text = "A:\n~~~\n```\nsecret. words here\n```\nmore secret.\n~~~\nB. "
        XCTAssertEqual(texts(q.next(text, final: false)), ["A:", "B."])
    }

    func testARuleInsideACodeBlockIsCodeNotTheEnd() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Config:\n```yaml\n---\nk: v\n```\nApplied it. ", final: false)), ["Config:", "Applied it."])
        XCTAssertFalse(q.ended)
    }

    func testVoiceModeOpenedPastTheRuleReadsNothingMore() {
        var q = VoiceReadQueue(skipping: "Short.\n---\nDetails here. More")
        XCTAssertTrue(q.ended)
        XCTAssertEqual(texts(q.next("Short.\n---\nDetails here. More. Even more. ", final: false)), [])
    }

    func testRulesReadTheSameAsTheFinishedAnswer() {
        let text = "---\nHello.\n---\nDetails. "
        var grown = VoiceReadQueue()
        var said: [String] = []
        for end in 1...text.count { said += texts(grown.next(String(text.prefix(end)), final: false)) }
        said += texts(grown.next(text, final: true))
        XCTAssertEqual(said.filter { $0 != SpokenText.restOnScreen }.joined(separator: " "),
                       SpokenText.prepare(text)?.text.replacingOccurrences(of: " " + SpokenText.restOnScreen, with: ""))
    }

    func testAStrayMarkDoesNotHoldAParagraph() {
        var q = VoiceReadQueue()
        let long = "Run tests on *.swift files and then on everything else that the build touches today. Then I check the logs. And"
        XCTAssertEqual(texts(q.next(long, final: false)).count, 1, "one stray star held the whole line")
    }

    func testAnEntityIsNoSentenceEnd() {
        var q = VoiceReadQueue()
        // "<b>" decoded is a word between angle brackets: read as the word (the shared rule).
        XCTAssertEqual(texts(q.next("A &lt;b&gt; tag. Next", final: false)), ["A b tag."])
    }

    func testARepeatedSentenceIsPlacedWhereTheVoiceWas() {
        var q = VoiceReadQueue()
        XCTAssertEqual(texts(q.next("Checking the build. The", final: false)), ["Checking the build."])
        let rows = "Checking the build. The build failed. Checking the build. Fixed."
        XCTAssertEqual(texts(q.next(rows, final: true)), ["The build failed. Checking the build. Fixed."])
    }

    func testAFewWordsDoNotPickAnotherLanguage() {
        var q = VoiceReadQueue()
        XCTAssertEqual(q.next("Status: green. Tests: 42/42. ", final: false).map(\.language), ["en-US"])
        XCTAssertNil(q.language)
    }

    // MARK: - Fuzz: any growth reads every word once

    /// A seeded generator, so a failure names its seed and replays.
    private struct SplitMix: RandomNumberGenerator {
        var state: UInt64
        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
    }

    private static let fragments = [
        "Sure. ", "I will check e.g. the logs. ", "It took 3.5 seconds on v1.2 ", "\n", "\n\n", "- item one\n",
        "1. first step\n", "* star item. more\n", "\n```\ncode. here; x\n```\n", "\n  ~~~\nmore code.\n  ~~~\n",
        "\n| a. b | c |\n|---|---|\n", "a <span class=\"x. y\">tag. inside</span> line. ", "[a link. x](https://a.dev/?q=1) ", "*some emphasis. here* ", "`a; b` ",
        "\u{4F60}\u{597D}\u{3002}", "\u{6211}\u{770B}\u{FF0C}\u{597D}\u{FF01}", "\n<walnut-card thread=\"th-1\" latest=\"A. B\"/>\n",
        "Done! ", "Why? ", "See /Users/me/repo/src/Foo.swift now. ", "Ok; next ", "(an aside. inside) ", "**bold. words** ",
        "\n```npm i```\n", "\n~~~\n```\nx. y\n```\n~~~\n", "\n<style>\n.a { b: c; }\n</style>\n",
        "\n<svg>\n<text>Label</text>\n</svg>\n", "\n```yaml\n---\nk: v\n```\n", "on *.swift now. ", "_a. b_ c. ",
        "A &lt;b&gt; tag. ", "\u{4ED6}\u{8BF4}\u{FF1A}\u{201C}\u{597D}\u{3002}\u{201D}\u{7136}\u{540E} ",
        "\u{1F44D}\u{1F3FD} ", "1\u{FE0F}\u{20E3} ", "See https://a.dev/x. ", "Checking the build. ",
    ]

    private func words(_ pieces: [VoiceReadQueue.Piece]) -> String {
        String(pieces.map(\.text).joined(separator: " ").filter { $0.isLetter || $0.isNumber })
    }

    /// The answer fed as it grows, in random steps, says the same words, once each and in
    /// order, as the finished answer read at once (`SpokenText.prepare`), also when the
    /// finished copy comes with other markdown or joined from rows.
    func testFuzzAnyGrowthReadsEveryWordOnce() {
        for seed in UInt64(1)...300 {
            var rng = SplitMix(state: seed)
            var text = ""
            for _ in 0..<Int.random(in: 4...24, using: &rng) {
                text += Self.fragments.randomElement(using: &rng)!
            }
            let expected = String((SpokenText.plainLines(SpokenText.splitAtRule(text).head)).joined(separator: " ")
                .filter { $0.isLetter || $0.isNumber })

            var grown = VoiceReadQueue()
            grown.budget = 100_000
            var got: [VoiceReadQueue.Piece] = []
            let chars = Array(text)
            var at = 0
            while at < chars.count {
                at = min(chars.count, at + Int.random(in: 1...12, using: &rng))
                got += grown.next(String(chars[..<at]), final: false)
            }
            // The rows: the same words, sometimes trimmed, bolded or split in two rows.
            var rows = text
            switch Int.random(in: 0...3, using: &rng) {
            case 1: rows = text.trimmingCharacters(in: .whitespacesAndNewlines)
            case 2: rows = text.replacingOccurrences(of: "Sure.", with: "**Sure.**")
            case 3: rows = text.replacingOccurrences(of: "\n\n", with: "\n\n\n")
            default: break
            }
            got += grown.next(rows, final: true)
            let said = words(got.filter { $0.text != SpokenText.restOnScreen })
            XCTAssertEqual(said, expected, "seed \(seed): \(text.debugDescription)")
            XCTAssertFalse(got.contains { $0.text.trimmingCharacters(in: .whitespaces).isEmpty }, "seed \(seed): an empty piece")
        }
    }

    /// What is read aloud goes to iOS's own voices only: a voice another app installed runs that
    /// app's code on the words, and nobody chose it.
    @MainActor
    func testOnlyIOSsOwnVoicesReadAloud() {
        XCTAssertTrue(SpeechOutput.isSystemVoice("com.apple.voice.compact.zh-CN.Tingting"))
        XCTAssertFalse(SpeechOutput.isSystemVoice("com.example.reader.voice.en"))
        for language in ["zh-CN", "en-US", "xx-XX"] {
            let voice = SpeechOutput.voice(for: language)?.identifier
            XCTAssertTrue(voice.map(SpeechOutput.isSystemVoice) ?? true, "\(language): \(voice ?? "none")")
        }
    }
}
