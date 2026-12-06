import Foundation

/// A door a fake holds its caller at until the test opens it.
///
/// `open()` before the caller reaches `wait()` lets it straight through. A bare stored
/// continuation (the fake keeps the continuation it is handed in a property, the test resumes
/// that property) loses that open when the fake runs off the test's actor and has not stored the
/// continuation yet: the resume finds nil, the fake then waits for good, and the unit job hung
/// until its time limit (CI 2026-12-05, `TalkSessionTests.testAPressWhileSendingDoesNotSendTwice`).
/// `tests/web/ios-test-gate-guard.test.ts` keeps new fakes on this.
final class TestGate: @unchecked Sendable {
    private let lock = NSLock()
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var arrivals = 0

    /// How many callers reached `wait()` so far, held or let through.
    var arrived: Int { lock.lock(); defer { lock.unlock() }; return arrivals }

    func wait() async {
        await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
            lock.lock()
            arrivals += 1
            if isOpen {
                lock.unlock()
                waiter.resume()
                return
            }
            waiters.append(waiter)
            lock.unlock()
        }
    }

    /// Lets every held caller go, and every later one straight through.
    func open() {
        lock.lock()
        isOpen = true
        let held = waiters
        waiters.removeAll()
        lock.unlock()
        for waiter in held { waiter.resume() }
    }
}
