import AppKit
import Carbon.HIToolbox

enum Interruption: String { case takeover, stop, lost }

struct InterruptState {
    private(set) var active = false
    private(set) var escape: ContinuousClock.Instant?
    var listening: Bool { active || escape != nil }

    mutating func start() {
        escape = nil
        active = true
    }

    mutating func input(isEscape: Bool, now: ContinuousClock.Instant = .now) -> Interruption? {
        if let first = escape {
            if now - first > .seconds(1) { escape = nil; return nil }
            if !isEscape { return nil }
            escape = nil
            return .stop
        }
        guard active else { return nil }
        active = false
        if isEscape { escape = now }
        return .takeover
    }

    mutating func lose() -> Interruption? {
        guard listening else { return nil }
        self = InterruptState()
        return .lost
    }
}

// The tap, timer and state live on the main run loop, never the AX worker.
// No characters, key sequences, modifier values or pointer locations leave it.
final class InterruptMonitor {
    private var state = InterruptState()
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var timer: DispatchSourceTimer?
    private var deadline = ContinuousClock.now
    private let notify: (Interruption) -> Void

    init(notify: @escaping (Interruption) -> Void) { self.notify = notify }

    private var healthy: Bool {
        guard let tap, let source else { return false }
        return CFMachPortIsValid(tap) && CFRunLoopSourceIsValid(source) && CGEvent.tapIsEnabled(tap: tap)
            && CGPreflightListenEventAccess() && AXIsProcessTrusted() && !IsSecureEventInputEnabled()
            && ContinuousClock.now < deadline
    }

    func arm() throws {
        try DispatchQueue.main.sync {
            guard !state.listening else { throw Failure.stale }
            guard CGPreflightListenEventAccess(), AXIsProcessTrusted(), !IsSecureEventInputEnabled() else { throw Failure.permissions }
            let kinds: [CGEventType] = [.keyDown, .flagsChanged, .mouseMoved, .leftMouseDown, .rightMouseDown,
                .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
            let mask = kinds.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
            guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
                options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, pointer in
                    if let pointer {
                        let observer = Unmanaged<InterruptMonitor>.fromOpaque(pointer).takeUnretainedValue()
                        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                            observer.lost()
                        } else {
                            let esc = type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == kVK_Escape
                            // A held key takes over but is not a second Esc press.
                            observer.input(esc && event.getIntegerValueField(.keyboardEventAutorepeat) == 0)
                        }
                    }
                    return Unmanaged.passUnretained(event)
                }, userInfo: Unmanaged.passUnretained(self).toOpaque()) else { throw Failure.unavailable }
            guard let source = CFMachPortCreateRunLoopSource(nil, port, 0) else {
                CFMachPortInvalidate(port)
                throw Failure.unavailable
            }
            tap = port
            self.source = source
            CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
            CGEvent.tapEnable(tap: port, enable: true)
            deadline = .now + .seconds(5)
            guard healthy else { close(); throw Failure.unavailable }
            state.start()
            let timer = DispatchSource.makeTimerSource(queue: .main)
            timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100))
            timer.setEventHandler { [weak self] in self?.poll() }
            self.timer = timer
            timer.resume()
        }
    }

    private func poll() {
        if let first = state.escape, ContinuousClock.now - first > .seconds(1) { close(); return }
        if !healthy { lost() }
    }

    private func input(_ esc: Bool) {
        let event = state.input(isEscape: esc)
        if let first = state.escape { deadline = first + .seconds(1) }
        if !state.listening { close() }
        if let event { notify(event) }
    }

    private func lost() {
        let event = state.lose()
        close()
        if let event { notify(event) }
    }

    func check() throws {
        try DispatchQueue.main.sync {
            guard state.active else { throw Failure.stale }
            guard healthy else { lost(); throw Failure.stale }
        }
    }

    private func close() {
        state = InterruptState()
        timer?.cancel()
        timer = nil
        if let source { CFRunLoopSourceInvalidate(source) }
        if let tap { CFMachPortInvalidate(tap) }
        tap = nil
        source = nil
    }

    func disarm() { DispatchQueue.main.sync { close() } }
}
