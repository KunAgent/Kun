import Foundation

// No AppKit window, event tap, capture or permission-request API in this child.
// The only commands are single-byte hello and heartbeat. EOF never means resume.
@main enum Helper {
    static func emit(_ record: [String: Any]) throws {
        var line = try JSONSerialization.data(withJSONObject: record, options: [.sortedKeys])
        line.append(10)
        try FileHandle.standardOutput.write(contentsOf: line)
    }

    static func serve() throws -> String {
        let parent = getppid()
        guard parent > 1 else { return "parent" }
        try emit(["pid": getpid(), "parent": parent, "version": 1, "preflight": preflight()])
        var first = true
        var deadline = ProcessInfo.processInfo.systemUptime + 1
        while getppid() == parent {
            if ProcessInfo.processInfo.systemUptime >= deadline { return "timeout" }
            var fd = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
            let ready = poll(&fd, 1, 50)
            if ready == 0 || (ready < 0 && errno == EINTR) { continue }
            if ready < 0 { return "error" }
            var byte: UInt8 = 0
            let n = read(STDIN_FILENO, &byte, 1)
            if n == 0 { return getppid() == parent ? "eof" : "parent" }
            if n != 1 || byte != (first ? 1 : 2) { return "protocol" }
            first = false
            deadline = ProcessInfo.processInfo.systemUptime + 1
            try emit(["ack": byte])
        }
        return "parent"
    }

    static func main() throws {
        DispatchQueue.global().asyncAfter(deadline: .now() + 8) { _exit(124) }
        try emit(["exit": serve()])
    }
}
