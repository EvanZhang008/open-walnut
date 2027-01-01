import CryptoKit
import Foundation

/// The id of one press that starts a session, the one place that owns it.
///
/// WHY. The answer to New Session got lost on a bad network, the person pressed again, and there were two tasks and two
/// sessions: nothing told the server that both presses were the same start. Now every start names its press in
/// `x-walnut-op-id` (`WalnutAPI.sendStart`), and the server answers a repeated id with its first answer.
///
/// A press is known by what it asks for: the same words, folder, host and choices on the same pairing are the same press
/// while the one before has no clear answer, so no page has to hold an id. A changed draft asks for something else and gets
/// an id of its own. It ends with the server's answer: started, or refused with nothing made (`staysOpen`).
///
/// It is kept on the phone, because the words are too (`NewSessionLaunchWords`): an app iOS ended mid-launch comes back with
/// them, and the next press is still the same one. Only a hash of what was asked is kept, never the words.
enum StartPresses {
    struct Press: Codable, Equatable, Sendable {
        /// What it asks for, as a hash.
        let asks: String
        let id: String
        /// When it was last pressed.
        let at: Date
    }

    static let key = "walnut.startPresses"
    /// Pressed again later than this it is a new start: long enough for a tunnel or a bad signal, short enough that
    /// the same words later the same day ("Water the beds") start a session of their own.
    static let keptFor: TimeInterval = 20 * 60
    static let most = 20
    private static let lock = NSLock()

    /// The press that asks `path` for `body`: the unanswered one before it when there is one, else a new one.
    static func press<B: Encodable>(
        _ path: String, _ body: B, pairing: KeptWrites.Pairing = .now, now: Date = Date(),
        in defaults: UserDefaults = AppPrefs.defaults
    ) throws -> Press {
        let asks = try hash(path, body, pairing)
        lock.lock()
        defer { lock.unlock() }
        let open = held(now, defaults)
        let id = open.first { $0.asks == asks }?.id ?? KeptWrites.newId()
        let press = Press(asks: asks, id: id, at: now)
        save(Array((open.filter { $0.asks != asks } + [press]).suffix(most)), defaults)
        return press
    }

    /// It was answered: the same words pressed again are a new start.
    static func over(_ press: Press, now: Date = Date(), in defaults: UserDefaults = AppPrefs.defaults) {
        lock.lock()
        defer { lock.unlock() }
        save(held(now, defaults).filter { $0.id != press.id }, defaults)
    }

    /// Whether the start may have been made although it ended in `error`, or may still be made under its id: no answer
    /// came, or one that decides nothing. Any other answer is the server's refusal of this press, and the next is a new one.
    static func staysOpen(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return true }
        switch api {
        case .network, .cancelled, .badResponse, .rateLimited: return true
        case .server(let status, _, _, _, _): return status == 408 || status == 429 || status >= 500
        case .notConfigured, .unauthorized: return false
        }
    }

    private static func held(_ now: Date, _ defaults: UserDefaults) -> [Press] {
        guard let data = defaults.data(forKey: key),
              let all = try? JSONDecoder().decode([Press].self, from: data) else { return [] }
        return all.filter { now.timeIntervalSince($0.at) < keptFor }
    }

    private static func save(_ all: [Press], _ defaults: UserDefaults) {
        if all.isEmpty { return defaults.removeObject(forKey: key) }
        guard let data = try? JSONEncoder().encode(all) else { return }
        defaults.set(data, forKey: key)
    }

    private static func hash<B: Encodable>(_ path: String, _ body: B, _ pairing: KeptWrites.Pairing) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        var asked = Data("\(pairing.tag)\n\(pairing.era)\n\(path)\n".utf8)
        asked.append(try encoder.encode(body))
        return SHA256.hash(data: asked).map { String(format: "%02x", $0) }.joined()
    }
}

extension WalnutAPI {
    /// Every start of a session goes through here (tests/ios/start-press-guard.test.ts): one press is one start, however
    /// often it is sent. An older server ignores the id and starts one each time, as before.
    func sendStart<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let press = try StartPresses.press(path, body)
        do {
            let answer: T = try await send("POST", path, body: body, timeout: 60, opId: press.id)
            StartPresses.over(press)
            return answer
        } catch {
            if !StartPresses.staysOpen(error) { StartPresses.over(press) }
            throw error
        }
    }
}
