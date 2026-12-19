import AppKit
import ApplicationServices

// Only categorical signals cross this boundary. Never forward a key code or a character.
struct StopGate {
    enum Input { case escape, other, repeated, tapLost, cancel }
    enum State: String { case observing, paused, stopped }
    private(set) var state = State.observing
    private(set) var generation = 0
    private var lastEscape: TimeInterval?

    mutating func accept(_ input: Input, at now: TimeInterval) {
        guard state != .stopped, input != .repeated else { return }
        generation += 1
        switch input {
        case .escape:
            if let first = lastEscape, now >= first, now - first <= 1 { state = .stopped }
            else { state = .paused }
            lastEscape = now
        case .other: lastEscape = nil; state = .paused
        case .tapLost, .cancel: state = .stopped
        case .repeated: break
        }
    }
    func allows(_ ticket: Int) -> Bool { state == .observing && generation == ticket }
}

func classify(_ event: CGEvent, type: CGEventType) -> StopGate.Input {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { return .tapLost }
    guard type == .keyDown else { return .other }
    if event.getIntegerValueField(.keyboardEventAutorepeat) != 0 { return .repeated }
    return event.getIntegerValueField(.keyboardEventKeycode) == 53 ? .escape : .other
}

// Real CGEvent objects, deliberately never posted to the user session.
func testStop() throws -> [String: Bool] {
    guard let esc = CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: true),
          let other = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) else { throw ProbeError("event-construction") }
    var checks = [String: Bool]()
    var gate = StopGate()
    let ticket = gate.generation
    gate.accept(classify(esc, type: .keyDown), at: 10)
    checks["firstPauses"] = gate.state == .paused && !gate.allows(ticket)
    esc.setIntegerValueField(.keyboardEventAutorepeat, value: 1)
    gate.accept(classify(esc, type: .keyDown), at: 10.1)
    checks["repeatIgnored"] = gate.state == .paused
    esc.setIntegerValueField(.keyboardEventAutorepeat, value: 0)
    gate.accept(classify(esc, type: .keyDown), at: 11)
    checks["oneSecondInclusive"] = gate.state == .stopped
    gate.accept(.other, at: 12)
    checks["terminal"] = gate.state == .stopped && !gate.allows(ticket)
    gate = StopGate()
    gate.accept(.escape, at: 0); gate.accept(.escape, at: 1.001)
    checks["expiredPair"] = gate.state == .paused
    gate.accept(classify(other, type: .keyDown), at: 1.1); gate.accept(.escape, at: 1.2)
    checks["interveningInput"] = gate.state == .paused
    for (name, type) in [("typing", CGEventType.keyDown), ("click", .leftMouseDown), ("scroll", .scrollWheel), ("motion", .mouseMoved)] {
        gate = StopGate(); gate.accept(classify(other, type: type), at: 0)
        checks[name] = gate.state == .paused && !gate.allows(0)
    }
    for (name, type) in [("timeout", CGEventType.tapDisabledByTimeout), ("disabled", .tapDisabledByUserInput)] {
        gate = StopGate(); gate.accept(classify(esc, type: type), at: 0)
        checks[name] = gate.state == .stopped
    }
    gate = StopGate(); gate.accept(.cancel, at: 0)
    checks["cancelRejectsLateReply"] = gate.state == .stopped && !gate.allows(0)
    try require(checks.values.allSatisfy { $0 }, "stop-checks")
    return checks
}
