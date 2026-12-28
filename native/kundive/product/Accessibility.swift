import ApplicationServices
import Foundation

struct ControlState: Equatable {
    let role: String
    let subrole: String
    let label: String
    let identifier: String
    let frame: CGRect
    let enabled: Bool
    let actions: [String]

    func json(_ ref: Int, toggle: Bool? = nil) -> JSON {
        var view: JSON = ["ref": ref, "role": role, "label": label, "enabled": enabled, "actions": actions]
        if let toggle, actions.contains("press") { view["toggle"] = toggle }
        return view
    }
}

struct Control {
    let element: AXUIElement
    let state: ControlState
    let toggle: Bool?
}

enum AX {
    static func attr(_ node: AXUIElement, _ name: String) throws -> CFTypeRef? {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(node, name as CFString, &value) {
        case .success: return value
        case .attributeUnsupported, .noValue: return nil
        default: throw Failure.changed
        }
    }

    static func string(_ node: AXUIElement, _ name: String) throws -> String {
        try attr(node, name) as? String ?? ""
    }

    static func owned(_ element: AXUIElement, by owner: Instance) -> Bool {
        var pid: pid_t = 0
        return AXUIElementGetPid(element, &pid) == .success && pid == owner.pid
    }

    static func frame(_ node: AXUIElement) throws -> CGRect? {
        guard let p = try attr(node, "AXPosition"), let s = try attr(node, "AXSize"),
              CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size),
              point.x.isFinite, point.y.isFinite, size.width > 0, size.height > 0,
              size.width <= 65536, size.height <= 65536 else { return nil }
        return CGRect(origin: point, size: size)
    }

    // Never fetch an unbounded children array. Overflow means a sensitive subtree
    // may be unexamined, so reject rather than returning a misleading prefix.
    static func children(_ node: AXUIElement, _ key: String, limit: Int) throws -> [AXUIElement] {
        var count = 0
        let result = AXUIElementGetAttributeValueCount(node, key as CFString, &count)
        if result == .attributeUnsupported || result == .noValue { return [] }
        guard result == .success, count >= 0 else { throw Failure.changed }
        guard count <= limit else { throw Failure.limit }
        if count == 0 { return [] }
        var array: CFArray?
        guard AXUIElementCopyAttributeValues(node, key as CFString, 0, count, &array) == .success,
              let values = array as? [AXUIElement], values.count == count else { throw Failure.changed }
        return values
    }

    static func windows(_ owner: Instance) throws -> [AXUIElement] {
        let app = AXUIElementCreateApplication(owner.pid)
        AXUIElementSetMessagingTimeout(app, 0.25)
        return try children(app, "AXWindows", limit: 64)
    }

    static func window(_ node: AXUIElement, owner: Instance) throws -> (CGRect, String) {
        guard owned(node, by: owner), try string(node, "AXRole") == "AXWindow",
              try string(node, "AXSubrole") == "AXStandardWindow",
              try attr(node, "AXMinimized") as? Bool != true, let rect = try frame(node) else { throw Failure.changed }
        let title = try string(node, "AXTitle")
        guard Policy.safeWindow(title), try attr(node, "AXProtectedContent") as? Bool != true else { throw Failure.unsafe }
        return (rect, title)
    }

    private static func writable(_ node: AXUIElement, _ key: String) -> Bool {
        var flag: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(node, key as CFString, &flag) == .success && flag.boolValue
    }

    private static func pressable(_ node: AXUIElement) -> Bool {
        var names: CFArray?
        return AXUIElementCopyActionNames(node, &names) == .success && (names as? [String])?.contains("AXPress") == true
    }

    static func control(_ node: AXUIElement, window: AXUIElement, location: Location) throws -> Control? {
        guard owned(node, by: location.owner) else { throw Failure.scope }
        let role = try string(node, "AXRole"), sub = try string(node, "AXSubrole")
        guard Policy.safeNode(role: role, subrole: sub, protected: try attr(node, "AXProtectedContent") as? Bool == true)
            else { throw Failure.unsafe }
        let identifier = try string(node, "AXIdentifier")
        let labels = try ["AXTitle", "AXDescription", "AXPlaceholderValue"].map { try string(node, $0) }
        let metadata = labels + [identifier, try string(node, "AXHelp")]
        guard !metadata.contains(where: Policy.sensitive), !labels.contains(where: Policy.containsCode) else { throw Failure.unsafe }
        guard Policy.roles.contains(role), let frame = try frame(node), location.frame.contains(frame),
              let parent = try attr(node, "AXWindow"), CFEqual(parent, window) else { return nil }
        // Never use AXValue (document contents, input values) as a label.
        let label = labels.first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? ""
        guard !label.isEmpty, label.utf16.count <= 80, Policy.clean(label) else { return nil }
        let enabled = try attr(node, "AXEnabled") as? Bool == true
        let text = role == "AXTextField" || role == "AXTextArea"
        var toggle: Bool?
        if ["AXButton", "AXCheckBox", "AXDisclosureTriangle", "AXSwitch"].contains(role),
           let value = try attr(node, "AXValue") as? NSNumber, value == 0 || value == 1 { toggle = value.boolValue }
        let actions = Policy.actions(role: role, label: label, enabled: enabled && !metadata.contains(where: Policy.dangerousMetadata),
            canFocus: text && writable(node, "AXFocused"), canWrite: text && writable(node, "AXValue"),
            canPress: toggle != nil && pressable(node))
        let state = ControlState(role: role, subrole: sub, label: label, identifier: identifier, frame: frame,
                                 enabled: enabled, actions: actions)
        return Control(element: node, state: state, toggle: toggle)
    }

    static func scan(_ window: AXUIElement, _ location: Location) throws -> [Control] {
        var queue = [window], index = 0, found = [Control]()
        let deadline = ContinuousClock.now + .seconds(4)
        while index < queue.count {
            guard ContinuousClock.now < deadline else { throw Failure.timeout }
            let node = queue[index]
            if index > 0, let entry = try control(node, window: window, location: location) { found.append(entry) }
            index += 1
            queue += try children(node, "AXChildren", limit: Policy.maxControls + 1 - queue.count)
        }
        return found
    }

    static func perform(_ command: Command, on control: Control) throws {
        let status: AXError
        switch command.action {
        case "focus": status = AXUIElementSetAttributeValue(control.element, "AXFocused" as CFString, kCFBooleanTrue)
        case "setText":
            guard let text = command.text else { throw Failure.unsafe }
            status = AXUIElementSetAttributeValue(control.element, "AXValue" as CFString, text as CFString)
        case "press": status = AXUIElementPerformAction(control.element, "AXPress" as CFString)
        default: throw Failure.unsafe
        }
        guard status == .success else { throw Failure.unverified }
    }

    static func verified(_ command: Command, before: Control, after: Control) throws -> Bool {
        switch command.action {
        case "focus": return try attr(after.element, "AXFocused") as? Bool == true
        case "setText":
            guard let text = command.text, let value = try attr(after.element, "AXValue") as? String else { return false }
            return value.utf8.elementsEqual(text.utf8)
        case "press": return before.toggle != nil && after.toggle != nil && before.toggle != after.toggle
        default: return false
        }
    }
}
