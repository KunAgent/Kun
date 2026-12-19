import AppKit

// Launch only our own nested executable. No subprocess search or name-based signals.
private func startHelper(output: FileHandle) throws -> (Process, FileHandle) {
    let proc = Process(), input = Pipe()
    proc.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/M0Helper")
    proc.standardInput = input
    proc.standardOutput = output
    try proc.run()
    return (proc, input.fileHandleForWriting)
}

private func exerciseHelper(_ expected: String) throws -> pid_t {
    let output = Pipe()
    let (proc, input) = try startHelper(output: output.fileHandleForWriting)
    try output.fileHandleForWriting.close()
    defer { try? input.close() }
    try input.write(contentsOf: Data(expected == "protocol" ? [9] : [1, 2]))
    if expected == "eof" { try input.close() }
    proc.waitUntilExit()
    let lines = try (output.fileHandleForReading.readToEnd() ?? Data()).split(separator: 10).map {
        try JSONSerialization.jsonObject(with: Data($0)) as? [String: Any] ?? [:]
    }
    try require(proc.terminationStatus == 0 && lines.first?["pid"] as? Int32 == proc.processIdentifier &&
                lines.first?["parent"] as? Int32 == getpid() && lines.first?["version"] as? Int == 1 &&
                lines.compactMap { $0["ack"] as? Int } == (expected == "protocol" ? [] : [1, 2]) &&
                lines.last?["exit"] as? String == expected, "helper-" + expected)
    return proc.processIdentifier
}

// Hold the writer until the .app really exits. Node checks the independent child's final record and disappearance.
private func exitWithChild(_ run: URL) throws -> Never {
    let url = run.appendingPathComponent("orphan.jsonl")
    try Data().write(to: url, options: .withoutOverwriting)
    let output = try FileHandle(forWritingTo: url)
    let (child, writer) = try startHelper(output: output)
    try writer.write(contentsOf: Data([1]))
    while child.isRunning {
        if try Data(contentsOf: url).filter({ $0 == 10 }).count >= 2 {
            withExtendedLifetime(writer) { _exit(0) }
        }
        usleep(10_000)
    }
    throw ProbeError("helper-handshake")
}

@main enum Probe {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        #if MANUAL_PERMISSION
        let limit = 90
        #else
        let limit = 20
        #endif
        DispatchQueue.global().asyncAfter(deadline: .now() + .seconds(limit)) { _exit(124) }
        Task { @MainActor in
            let bundle = Bundle.main
            let run = bundle.bundleURL.deletingLastPathComponent()
            var result: [String: Any] = ["bundle": bundle.bundleIdentifier ?? "", "pid": getpid()]
            do {
                try require(bundle.bundleIdentifier == "local.kundive.m0.probe" &&
                            bundle.bundleURL.pathExtension == "app" && !app.isActive, "app-boundary")
                result["preflight"] = preflight()
                #if MANUAL_PERMISSION
                guard let item = manualSelection(Array(CommandLine.arguments.dropFirst())) else { throw ProbeError("manual-only") }
                result["requested"] = item.rawValue
                result["apiReturn"] = await requestOnce(item)
                #else
                result["selectionChecks"] = try testSelection()
                result["stop"] = try testStop()
                var helpers = [String: pid_t]()
                for reason in ["eof", "timeout", "protocol"] { helpers[reason] = try exerciseHelper(reason) }
                result["helpers"] = helpers
                let fixture = try Fixture()
                defer { fixture.close() }
                result["controls"] = try fixture.localCheck()
                let b = try fixture.snapshot()
                try await Task.sleep(nanoseconds: 150_000_000)
                let image = try await fixture.capture(b)
                result["planning"] = try testModels(b, image)
                try require(!app.isActive, "unexpected-activation")
                #endif
                result["after"] = preflight()
            } catch let error as ProbeError { result["failure"] = error.code }
            catch { result["failure"] = "\((error as NSError).domain):\((error as NSError).code)" }
            do {
                let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
                try data.write(to: run.appendingPathComponent("result.json"), options: .withoutOverwriting)
                #if !MANUAL_PERMISSION
                if result["failure"] == nil { try exitWithChild(run) }
                #endif
            } catch { _exit(2) }
            exit(0)
        }
        app.run()
    }
}
