// The lines the Electron app and its Swift helper exchange (desktop/electron/native/helper/HelperLine.swift).
// The app's side is tests/desktop/electron-native.test.ts. Run by scripts/test-desktop.sh.
import Foundation

private var failures = 0
private func check(_ condition: Bool, _ what: String) {
    if condition { return }
    failures += 1
    print("FAIL: \(what)")
}
private func text(_ data: Data) -> String { String(decoding: data, as: UTF8.self) }

@main
struct ElectronHelperTests {
    static func main() {
        let request = HelperRequest.parse(#"{"id":7,"op":"choice","body":{"name":"polish","on":true}}"#)
        check(request?.id == 7 && request?.op == "choice", "an id and an op")
        check(request?.on == true && request?.fields["name"] as? String == "polish", "the body's fields")
        check(HelperRequest.parse(#"{"id":1,"op":"ping","body":null}"#)?.body == nil, "a null body is none")
        check(HelperRequest.parse(#"{"id":1,"op":"arm","body":{"on":"yes"}}"#)?.on == nil, "only true and false switch")
        for bad in ["", "{", "[]", "7", #"{"op":"ping"}"#, #"{"id":"1","op":"ping"}"#, #"{"id":1}"#] {
            check(HelperRequest.parse(bad) == nil, "no request: \(bad)")
        }

        check(HelperRequest.port(3456) == 3456, "a port")
        for bad: Any? in [nil, 0, -1, 65536, "3456", 1.5] { check(HelperRequest.port(bad) == nil, "no port: \(String(describing: bad))") }

        check(text(HelperLine.answer(3, value: nil)) == "{\"id\":3,\"value\":null}\n", "an answer with nothing to say")
        check(text(HelperLine.refusal(3, "no")) == "{\"error\":\"no\",\"id\":3}\n", "a refusal")
        let split = text(HelperLine.answer(4, value: ["chord": "a\nb \u{2318}"]))
        check(split.hasSuffix("\n") && split.dropLast().firstIndex(of: "\n") == nil, "one line, whatever the value holds")
        check(text(HelperLine.event("state", ["event": "x", "armed": true])) == "{\"armed\":true,\"event\":\"state\"}\n", "an event keeps its own name")
        check(text(HelperLine.answer(5, value: Date())).contains("\"id\":5"), "a value JSON cannot hold is still an answer")

        if failures > 0 { print("\(failures) failed"); exit(1) }
        print("electron helper lines: all passed")
    }
}
