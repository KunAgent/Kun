import CoreGraphics

private let task = "标题在哪里？"
private struct Connection: Equatable {
    enum Kind { case text, vision, unknown, agent }
    let id: String
    let kind: Kind
    var account = "test"
    var model = "same-name"
    var revision = 1
    var ready = true
}

// No window identifier, text value, coordinates, or secure child in the text payload.
private struct Summary {
    let ref: Int, role: String, label: String, enabled: Bool
}
private enum Input { case controls([Summary]), frame(CGImage) }
private enum Proposal { case point(Int), highlight(CGRect) }

private struct FakeRouter {
    private(set) var calls: [String] = []

    mutating func send(_ question: String, to pinned: Connection, current: Connection?, input: Input,
                       shareImage: Bool = false, shareControls: Bool = false, active: Bool = true) throws -> Proposal? {
        guard active, pinned == current, pinned.ready, pinned.kind != .agent else { return nil }
        switch input {
        case .controls(let rows):
            guard shareControls else { return nil }
            calls.append(pinned.id + ":controls")
            let matches = rows.filter { $0.role == "AXTextField" && $0.enabled && $0.label == "Title" }
            guard question == task, matches.count == 1 else { throw ProbeError("ambiguous-title") }
            return .point(matches[0].ref)
        case .frame(let image):
            guard shareImage, pinned.kind == .vision else { return nil }
            calls.append(pinned.id + ":frame")
            try require(question == task, "unexpected-task")
            return .highlight(try imagePlan(image))
        }
    }
}

func testModels(_ b: Binding, _ image: CGImage) throws -> [String: Any] {
    let text = Connection(id: "A", kind: .text), vision = Connection(id: "B", kind: .vision)
    let unknown = Connection(id: "C", kind: .unknown), agent = Connection(id: "D", kind: .agent)
    let rows = Input.controls([Summary(ref: 7, role: b.role, label: b.label, enabled: b.enabled)])
    var router = FakeRouter()
    for route in [text, unknown, agent] {
        _ = try router.send(task, to: route, current: route, input: .frame(image), shareImage: true)
    }
    _ = try router.send(task, to: vision, current: vision, input: .frame(image))
    _ = try router.send(task, to: text, current: text, input: rows)
    _ = try router.send(task, to: agent, current: agent, input: rows, shareControls: true)
    _ = try router.send(task, to: text, current: text, input: rows, shareControls: true, active: false)
    var changed = text, revised = text, disabled = text
    changed.account = "other"; revised.revision += 1; disabled.ready = false
    for current in [nil, vision, changed, revised] {
        _ = try router.send(task, to: text, current: current, input: rows, shareControls: true)
    }
    _ = try router.send(task, to: disabled, current: disabled, input: rows, shareControls: true)
    let delivered = router.calls.count
    try require(delivered == 0, "unauthorized-call")
    guard case .point(let ref) = try router.send(task, to: text, current: text, input: rows, shareControls: true), ref == 7,
          case .highlight(let pixels) = try router.send(task, to: vision, current: vision, input: .frame(image), shareImage: true)
    else { throw ProbeError("missing-proposal") }
    let points = pixels.applying(CGAffineTransform(scaleX: b.frame.width / CGFloat(image.width),
                                                   y: b.frame.height / CGFloat(image.height)))
    let error = maxDelta(points, b.local)
    try require(error <= 2, "image-offset")
    return ["task": task, "calls": router.calls, "textRef": ref, "imageSize": [image.width, image.height],
            "boxPixels": numbers(pixels), "boxPoints": numbers(points), "maxEdgeErrorPt": error,
            "occluderExcluded": true, "blockedCallsDelivered": delivered]
}
