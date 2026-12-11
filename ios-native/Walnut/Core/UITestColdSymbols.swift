#if DEBUG && targetEnvironment(simulator)
import Foundation
import ObjectiveC

/// UI tests only (`-walnut.uiTestColdSymbolLookups`): every asset rendition (a symbol, an image, a
/// color) the app looks up for the first time once this is armed costs the looking thread `delay`
/// seconds, as a cold read of the
/// system's symbol catalog did on a loaded CI simulator (2026-12-11, run 48765042525: the main
/// thread sat in CoreUI's asset lookup for about five seconds right as a Director row was pressed,
/// and the 2.5 s press ended as a tap).
///
/// It wraps CoreUI's rendition lookup (`-[CUIStructuredThemeStore renditionWithKey:usingKeySignature:]`),
/// the call SwiftUI makes for a menu item's symbol, and tells one lookup from another by its key.
/// A key looked up before `arm()` is warm. Debug simulator builds only; the release app never
/// contains it.
enum UITestColdSymbols {
    static let argument = "-walnut.uiTestColdSymbolLookups"
    static let delay: TimeInterval = 1

    nonisolated(unsafe) private static var seen = Set<Int>()
    nonisolated(unsafe) private static var armed = false
    nonisolated(unsafe) private static var original: IMP?
    nonisolated(unsafe) private static var slowed = 0
    private static let lock = NSLock()

    private typealias Lookup = @convention(c) (AnyObject, Selector, UnsafeRawPointer?, AnyObject?) -> Unmanaged<AnyObject>?

    /// Wraps the lookup when the launch asks for it; at launch, before any symbol is drawn.
    static func installIfAsked() {
        guard ProcessInfo.processInfo.arguments.contains(argument), original == nil,
              let store = NSClassFromString("CUIStructuredThemeStore") else { return }
        let selector = NSSelectorFromString("renditionWithKey:usingKeySignature:")
        guard let method = class_getInstanceMethod(store, selector) else {
            AppLog.info("uitest", "cold symbol lookups: no CoreUI lookup to wrap")
            return
        }
        original = method_getImplementation(method)
        let wrapper: @convention(block) (AnyObject, UnsafeRawPointer?, AnyObject?) -> Unmanaged<AnyObject>? = { store, key, signature in
            if let key, firstLookup(key) { Thread.sleep(forTimeInterval: delay) }
            return unsafeBitCast(original!, to: Lookup.self)(store, selector, key, signature)
        }
        method_setImplementation(method, imp_implementationWithBlock(wrapper))
        AppLog.info("uitest", "cold symbol lookups: wrapped")
    }

    /// From now on a key not looked up yet is cold.
    static func arm() {
        guard original != nil else { return }
        lock.lock(); let first = !armed; armed = true; let warm = seen.count; lock.unlock()
        if first { AppLog.info("uitest", "cold symbol lookups: armed", ["warmKeys": "\(warm)"]) }
    }

    /// True when this lookup is the key's first and comes after `arm()` (it pays the delay). One on
    /// the main thread is logged with its key and callers, for a failure to say what was cold.
    private static func firstLookup(_ key: UnsafeRawPointer) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard seen.insert(hash(key)).inserted, armed else { return false }
        slowed += 1
        if Thread.isMainThread {
            let n = slowed
            let tokens = describe(key)
            let frames = Thread.callStackSymbols.dropFirst(3).compactMap { line -> String? in
                let parts = line.split(separator: " ", omittingEmptySubsequences: true)
                guard parts.count > 3, !["CoreUI", "AttributeGraph", "Walnut.debug.dylib", "libdispatch.dylib"].contains(String(parts[1])) else { return nil }
                return "\(parts[1]):\(String(parts[3]).prefix(70))"
            }.prefix(4).joined(separator: " < ")
            DispatchQueue.global().async { AppLog.info("uitest", "cold symbol lookups: a cold lookup on the main thread", ["slowed": "\(n)", "key": tokens, "stack": frames]) }
        }
        return true
    }

    /// The key's pairs as `attribute:value`, for the log.
    private static func describe(_ key: UnsafeRawPointer) -> String {
        let tokens = key.assumingMemoryBound(to: UInt16.self)
        var out: [String] = []
        for i in 0 ..< 64 {
            if tokens[i * 2] == 0 { break }
            out.append("\(tokens[i * 2]):\(tokens[i * 2 + 1])")
        }
        return out.joined(separator: ",")
    }

    /// A rendition key is a list of (attribute, value) pairs of 16-bit numbers ending at attribute 0.
    private static func hash(_ key: UnsafeRawPointer) -> Int {
        var hasher = Hasher()
        let tokens = key.assumingMemoryBound(to: UInt16.self)
        for i in 0 ..< 64 {
            let attribute = tokens[i * 2]
            if attribute == 0 { break }
            hasher.combine(attribute)
            hasher.combine(tokens[i * 2 + 1])
        }
        return hasher.finalize()
    }
}
#endif
