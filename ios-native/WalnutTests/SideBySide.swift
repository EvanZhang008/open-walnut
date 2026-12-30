import Foundation

/// Runs the variants of one test side by side, a few at a time: each waits on the clock for most of its
/// run, so together they take about as long as the longest. Only for variants that each build a world of
/// their own (its own store folder, phone, server) and leave nothing shared behind.
///
/// `lanes`: how many run at once. They share the main actor, so few enough that none is held up by the
/// others. Every variant runs to its end, also when another one throws; then the first error is thrown.
@MainActor
func sideBySide<Variant>(
    _ variants: [Variant], lanes: Int = 3, _ run: @escaping @MainActor (Variant) async throws -> Void
) async throws {
    var firstError: Error?
    await withTaskGroup(of: Error?.self) { group in
        var next = 0
        func start(after pause: Duration = .zero) {
            guard next < variants.count else { return }
            let variant = variants[next]
            next += 1
            group.addTask { @MainActor in
                // A moment apart, so the busy moments of like variants do not all fall together.
                if pause > .zero { try? await Task.sleep(for: pause) }
                do { try await run(variant) } catch { return error }
                return nil
            }
        }
        for lane in 0..<lanes { start(after: .milliseconds(150 * lane)) }
        for await error in group {
            if firstError == nil { firstError = error }
            start()
        }
    }
    if let firstError { throw firstError }
}

/// `work` of each index, in order, worked out on every core. Only for work that is pure: it runs on many
/// threads at once, so it asserts nothing itself and hands back what the test then asserts on.
func onEveryCore<Value>(_ count: Int, _ work: (Int) -> Value) -> [Value] {
    var results = [Value?](repeating: nil, count: count)
    results.withUnsafeMutableBufferPointer { buffer in
        let slots = buffer
        DispatchQueue.concurrentPerform(iterations: count) { i in
            slots[i] = autoreleasepool { work(i) }
        }
    }
    return results.map { $0! }
}
