/**
 * What the Electron app and this helper say to each other (desktop/electron/src/native.ts), one
 * JSON object to a line:
 *
 *   app to helper   {"id": 1, "op": "toggle", "body": ...}    each is answered once, by its id
 *   helper to app   {"id": 1, "value": ...} or {"id": 1, "error": "why"}
 *                   {"event": "state", ...} or {"event": "log", "name": ..., "fields": {...}}
 *
 * Foundation only, so tests/desktop/electron-helper-tests.swift runs it as a plain binary.
 */
import Foundation

struct HelperRequest {
    let id: Int
    let op: String
    let body: Any?

    var fields: [String: Any] { body as? [String: Any] ?? [:] }
    /// `on` of a switch; nil for anything but true or false.
    var on: Bool? { fields["on"] as? Bool }

    /// nil for a line that is no request: it has no id to answer to.
    static func parse(_ line: String) -> HelperRequest? {
        guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
              let id = object["id"] as? Int, let op = object["op"] as? String else { return nil }
        let body = object["body"]
        return HelperRequest(id: id, op: op, body: body is NSNull ? nil : body)
    }

    /// The port in a `port` request: a real one, or nil while no server answers.
    static func port(_ body: Any?) -> Int? {
        guard let port = body as? Int, (1..<65536).contains(port) else { return nil }
        return port
    }
}

enum HelperLine {
    static func answer(_ id: Int, value: Any?) -> Data { encode(["id": id, "value": value ?? NSNull()]) }
    static func refusal(_ id: Int, _ why: String) -> Data { encode(["id": id, "error": why]) }
    static func event(_ name: String, _ fields: [String: Any]) -> Data {
        encode(fields.merging(["event": name]) { _, own in own })
    }

    /// One line with its newline. JSON writes a newline inside a value as \n, so it never splits one.
    private static func encode(_ object: [String: Any]) -> Data {
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else {
            let id = object["id"] as? Int
            return Data((id.map { "{\"error\":\"no answer that can be sent\",\"id\":\($0)}\n" } ?? "").utf8)
        }
        data.append(0x0a)
        return data
    }
}
