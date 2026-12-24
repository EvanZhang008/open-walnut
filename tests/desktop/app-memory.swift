// procmem: the memory of one app and every process that works for it, without sudo.
//
//   procmem --root PID [--label L] [--since FILE] [--with-webkit]
//                                                  one reading, one JSON line
//   procmem --root PID --every SEC [--since FILE]  a reading every SEC seconds until PID exits
//   procmem --webkit                               every com.apple.WebKit.* process now, with
//                                                  the pid macOS holds responsible for it
//   procmem --alive PID,PID,...                    which of these pids still run
//
// Which processes count for root:
//   - root itself;
//   - its descendants by parent pid (Electron's helpers: renderer, GPU, network utility);
//   - every process whose responsible pid is root. WebKit's WebContent, Networking and GPU
//     processes are XPC services: their parent is launchd (pid 1), and macOS records the app they
//     were started for as their responsible process (what Activity Monitor groups them under).
//     That is read with responsibility_get_pid_responsible_for_pid (libSystem, looked up at run
//     time); when this macOS lacks it, "responsibleKnown" is false;
//   - with --since FILE (a --webkit listing taken before root started): a com.apple.WebKit.*
//     process that was not running then and that no other process is responsible for (its
//     responsible pid unknown, or itself) counts as "new-since-launch". One whose responsible
//     pid is another live app is that app's and is left out.
// --with-webkit adds the whole com.apple.WebKit.* listing to the reading (the run's cross-check).
// Memory is each process's phys footprint (proc_pid_rusage RUSAGE_INFO_V4 ri_phys_footprint,
// the number Activity Monitor's Memory column and footprint(1) show), readable for the user's
// own processes without root. Nothing else about a process is read: pid, parent, responsible
// pid, executable name, footprint.
import Darwin
import Foundation

typealias RespFn = @convention(c) (pid_t) -> pid_t
let respFn: RespFn? = {
    guard let h = dlopen(nil, RTLD_NOW), let sym = dlsym(h, "responsibility_get_pid_responsible_for_pid") else { return nil }
    return unsafeBitCast(sym, to: RespFn.self)
}()

func allPids() -> [pid_t] {
    let n = proc_listallpids(nil, 0)
    guard n > 0 else { return [] }
    var buf = [pid_t](repeating: 0, count: Int(n) + 64)
    let got = buf.withUnsafeMutableBufferPointer { proc_listallpids($0.baseAddress, Int32($0.count * MemoryLayout<pid_t>.size)) }
    return Array(buf.prefix(Int(max(0, got)))).filter { $0 > 0 }
}

struct Proc { let pid: pid_t; let ppid: pid_t; let rpid: pid_t; let name: String }

func info(_ pid: pid_t) -> Proc? {
    var bsd = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &bsd, size) == size else { return nil }
    var pathBuf = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    var name = ""
    if proc_pidpath(pid, &pathBuf, UInt32(pathBuf.count)) > 0 { name = (String(cString: pathBuf) as NSString).lastPathComponent }
    if name.isEmpty {
        name = withUnsafePointer(to: &bsd.pbi_name) { $0.withMemoryRebound(to: CChar.self, capacity: Int(MAXCOMLEN) * 2) { String(cString: $0) } }
    }
    let rpid = respFn.map { $0(pid) } ?? -1
    return Proc(pid: pid, ppid: pid_t(bsd.pbi_ppid), rpid: rpid, name: name)
}

func footprint(_ pid: pid_t) -> UInt64? {
    var ri = rusage_info_v4()
    let rc = withUnsafeMutablePointer(to: &ri) { p in
        p.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
    }
    return rc == 0 ? ri.ri_phys_footprint : nil
}

func webkitRows(_ procs: [Proc]) -> [[String: Any]] {
    procs.filter { $0.name.hasPrefix("com.apple.WebKit") }.map { ["pid": Int($0.pid), "ppid": Int($0.ppid), "rpid": Int($0.rpid), "name": $0.name] }
}

func reading(root: pid_t, label: String, before: Set<Int>?, withWebkit: Bool) -> [String: Any] {
    let procs = allPids().compactMap(info)
    var children: [pid_t: [pid_t]] = [:]
    for p in procs { children[p.ppid, default: []].append(p.pid) }
    var why: [pid_t: String] = [root: "root"]
    var queue = [root]
    while let p = queue.popLast() { for c in children[p] ?? [] where why[c] == nil { why[c] = "child"; queue.append(c) } }
    for p in procs where p.rpid == root && why[p.pid] == nil { why[p.pid] = "responsible" }
    // A process started for one of root's children (Electron's helpers may start their own).
    for p in procs where why[p.pid] == nil && p.rpid > 0 && p.rpid != root && why[p.rpid] != nil { why[p.pid] = "responsible-of-child" }
    // An app started from a script may have that script's responsible process, and its WebKit processes with it.
    let above = procs.first { $0.pid == root }?.rpid ?? -1
    if let before = before {
        for p in procs where why[p.pid] == nil && p.name.hasPrefix("com.apple.WebKit") && !before.contains(Int(p.pid)) && (p.rpid <= 0 || p.rpid == p.pid || p.rpid == above) {
            why[p.pid] = "new-since-launch"
        }
    }
    var rows: [[String: Any]] = []
    var total: UInt64 = 0
    for p in procs where why[p.pid] != nil {
        let fp = footprint(p.pid)
        total += fp ?? 0
        rows.append(["pid": Int(p.pid), "ppid": Int(p.ppid), "rpid": Int(p.rpid), "name": p.name, "why": why[p.pid]!,
                     "footprintMB": fp.map { Double($0) / 1_048_576 } ?? NSNull()])
    }
    rows.sort { ($0["pid"] as! Int) < ($1["pid"] as! Int) }
    var out: [String: Any] = ["label": label, "t": Int64(Date().timeIntervalSince1970 * 1000), "root": Int(root), "rootAlive": kill(root, 0) == 0,
            "responsibleKnown": respFn != nil, "totalMB": Double(total) / 1_048_576, "procs": rows]
    if withWebkit { out["webkitAll"] = webkitRows(procs) }
    return out
}

func emit(_ o: [String: Any]) {
    let safe: [String: Any] = JSONSerialization.isValidJSONObject(o) ? o : ["error": "unwritable"]
    if let d = try? JSONSerialization.data(withJSONObject: safe, options: [.sortedKeys]), let s = String(data: d, encoding: .utf8) { print(s) }
    fflush(stdout)
}

let args = CommandLine.arguments
func arg(_ k: String) -> String? { args.firstIndex(of: k).flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } }

if args.contains("--webkit") {
    let rows = webkitRows(allPids().compactMap(info))
    emit(["label": "webkit", "t": Int64(Date().timeIntervalSince1970 * 1000), "responsibleKnown": respFn != nil, "procs": rows])
} else if let list = arg("--alive") {
    let pids = list.split(separator: ",").compactMap { Int32($0) }
    emit(["label": "alive", "alive": pids.filter { kill($0, 0) == 0 || errno == EPERM }.map { Int($0) }])
} else if let r = arg("--root").flatMap({ Int32($0) }) {
    let label = arg("--label") ?? "reading"
    var before: Set<Int>? = nil
    if let f = arg("--since"), let d = FileManager.default.contents(atPath: f),
       let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let ps = o["procs"] as? [[String: Any]] {
        before = Set(ps.compactMap { $0["pid"] as? Int })
    }
    let withWebkit = args.contains("--with-webkit")
    if let every = arg("--every").flatMap(Double.init) {
        while kill(r, 0) == 0 {
            emit(reading(root: r, label: label, before: before, withWebkit: false))
            usleep(useconds_t(every * 1_000_000))
        }
    } else {
        emit(reading(root: r, label: label, before: before, withWebkit: withWebkit))
    }
} else {
    FileHandle.standardError.write("usage: procmem --root PID [--label L] [--since FILE] [--with-webkit] [--every SEC] | --webkit | --alive PID,...\n".data(using: .utf8)!)
    exit(2)
}
