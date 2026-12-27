import Foundation
import Darwin

final class Output: @unchecked Sendable {
    private let lock = NSLock()

    func send(_ message: JSON) {
        guard var data = try? JSONSerialization.data(withJSONObject: message, options: [.withoutEscapingSlashes]) else { _exit(1) }
        data.append(10)
        lock.lock()
        defer { lock.unlock() }
        do { try FileHandle.standardOutput.write(contentsOf: data) } catch { _exit(0) }
    }
}

final class Lifetime: @unchecked Sendable {
    let parent = getppid()
    private let lock = NSLock()
    private var lastPing = ContinuousClock.now

    func ping() {
        lock.lock()
        lastPing = .now
        lock.unlock()
    }

    static func alive(parent: pid_t, actual: pid_t, elapsed: Duration) -> Bool {
        parent > 1 && parent == actual && elapsed < .seconds(15)
    }

    func check(watchPipe: Bool = false) {
        lock.lock()
        defer { lock.unlock() }
        guard Self.alive(parent: parent, actual: getppid(), elapsed: .now - lastPing) else { _exit(0) }
        // The worker may be blocked inside a framework. Notice a detached
        // pipe independently, without reading a byte or racing the JSON reader.
        if watchPipe && Self.detached() { _exit(0) }
    }

    static func detached() -> Bool {
        var pipe = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
        return poll(&pipe, 1, 0) > 0 && pipe.revents & Int16(POLLHUP | POLLERR | POLLNVAL) != 0
    }
}

@main
struct Helper {
    static func main() {
        if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--speak" {
            VoiceReply.run(CommandLine.arguments[2])
        }
        #if KUNDIVE_SELF_TEST
        SelfTests.run()
        #else
        signal(SIGPIPE, SIG_IGN)
        if CommandLine.arguments.count > 1 {
            guard CommandLine.arguments.count == 3 else { _exit(1) }
            Dictation.run(mode: CommandLine.arguments[1], language: CommandLine.arguments[2])
        }
        let life = Lifetime()
        let watchdog = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .userInitiated))
        watchdog.schedule(deadline: .now() + .milliseconds(200), repeating: .milliseconds(200))
        watchdog.setEventHandler { life.check(watchPipe: true) }
        watchdog.resume()
        DispatchQueue(label: "kundive.commands").async { serve(life) }
        // Do not initialize NSApplication for the protocol/permission handshake.
        let keepAlive = Timer(timeInterval: 60, repeats: true) { _ in }
        RunLoop.main.add(keepAlive, forMode: .common)
        withExtendedLifetime(watchdog) { CFRunLoopRun() }
        #endif
    }

    private static func serve(_ life: Lifetime) -> Never {
        let output = Output()
        let session = Session(life: life) { event in output.send(["event": event.rawValue]) }
        var buffer = [UInt8](repeating: 0, count: 4096)
        var line = Data()
        while true {
            let count = Darwin.read(STDIN_FILENO, &buffer, buffer.count)
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { _exit(0) }
            for byte in buffer.prefix(count) {
                if byte != 10 {
                    guard line.count < 16384 else { _exit(1) }
                    line.append(byte)
                    continue
                }
                autoreleasepool {
                    life.check()
                    var id = 0
                    do {
                        let request = try Request(line)
                        id = request.id
                        let result = try session.handle(request)
                        if request.op == "ping" { life.ping() }
                        output.send(["id": id, "ok": true, "result": result])
                    } catch {
                        output.send(["id": id, "ok": false, "error": ((error as? Failure) ?? .unavailable).rawValue])
                    }
                }
                line.removeAll(keepingCapacity: true)
            }
        }
    }
}
