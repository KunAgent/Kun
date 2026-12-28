import AppKit
import ScreenCaptureKit

struct Access {
    let screen = CGPreflightScreenCaptureAccess()
    let accessibility = AXIsProcessTrusted()
    let input = CGPreflightListenEventAccess()

    var json: JSON { ["screen": screen, "accessibility": accessibility, "input": input] }

    func request(_ kind: String) throws {
        switch kind {
        case "screen": if !screen { _ = CGRequestScreenCaptureAccess() }
        case "accessibility":
            if !accessibility {
                let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
            }
        case "input": if !input { _ = CGRequestListenEventAccess() }
        default: throw Failure.invalid
        }
    }
}

struct Target {
    let location: Location
    let app: String
    // Kept for AX-only selections. No private AX-to-CG window number API.
    let ax: AXUIElement?

    func json(_ id: Int) -> JSON {
        ["id": id, "app": String(app.prefix(80)), "title": String(location.title.prefix(120))]
    }
}

final class WindowCatalog {
    private var choices = [Int: Target]()
    private var nextID = Int.random(in: 1...1_000_000_000)
    private var selectedAX: AXUIElement?
    private let parent: pid_t

    init(parent: pid_t) { self.parent = parent }

    private func identity(_ app: NSRunningApplication) -> (Instance, String)? {
        let pid = app.processIdentifier
        guard pid > 1, pid != getpid(), pid != parent, !app.isTerminated, !app.isHidden,
              app.activationPolicy == .regular, let bundle = app.bundleIdentifier, !bundle.isEmpty,
              let name = app.localizedName, Policy.clean(name), !Policy.excluded(name, bundle),
              let launch = app.launchDate else { return nil }
        return (Instance(pid: pid, bundle: bundle, launch: launch), name)
    }

    private func displays() -> [Display] {
        DispatchQueue.main.sync {
            NSScreen.screens.compactMap { screen in
                guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 else { return nil }
                return Display(id: id, frame: CGDisplayBounds(id), scale: screen.backingScaleFactor)
            }.sorted { $0.id < $1.id }
        }
    }

    private func add(_ target: Target, to result: inout [JSON]) {
        let l = target.location
        guard !l.displays.isEmpty, l.frame.size.width >= 40, l.frame.size.height >= 30,
              l.frame.width <= 65536, l.frame.height <= 65536, Policy.safeWindow(l.title),
              result.count < 256 else { return }
        nextID += 1
        choices[nextID] = target
        result.append(target.json(nextID))
    }

    func list() throws -> [JSON] {
        choices.removeAll()
        selectedAX = nil
        let access = Access()
        guard access.screen || access.accessibility else { throw Failure.permissions }
        let screens = displays()
        var result = [JSON]()
        if access.screen {
            for window in try Capture.windows() where window.isOnScreen && window.windowLayer == 0 {
                guard let sc = window.owningApplication,
                      let process = NSRunningApplication(processIdentifier: sc.processID),
                      let (owner, name) = identity(process), owner.bundle == sc.bundleIdentifier else { continue }
                let l = Location(owner: owner, frame: window.frame, displays: screens.filter { $0.frame.intersects(window.frame) },
                                 title: window.title ?? "", windowNumber: window.windowID)
                add(Target(location: l, app: name, ax: nil), to: &result)
            }
        } else {
            let deadline = ContinuousClock.now + .seconds(5)
            for app in NSWorkspace.shared.runningApplications {
                if ContinuousClock.now >= deadline || result.count >= 256 { break }
                guard let (owner, name) = identity(app), let windows = try? AX.windows(owner) else { continue }
                for window in windows {
                    guard let (rect, title) = try? AX.window(window, owner: owner) else { continue }
                    let l = Location(owner: owner, frame: rect, displays: screens.filter { $0.frame.intersects(rect) },
                                     title: title, windowNumber: nil)
                    add(Target(location: l, app: name, ax: window), to: &result)
                }
            }
        }
        return result
    }

    func select(_ id: Int) throws -> Target {
        guard let target = choices[id] else { throw Failure.scope }
        choices = [id: target]
        return target
    }

    func check(_ target: Target) throws {
        let l = target.location
        guard let app = NSRunningApplication(processIdentifier: l.owner.pid), identity(app)?.0 == l.owner,
              displays().filter({ $0.frame.intersects(l.frame) }) == l.displays else { throw Failure.changed }
    }

    func screenWindow(_ target: Target, matchingAX: Bool = false) throws -> SCWindow {
        try check(target)
        let l = target.location
        let windows = try Capture.windows()
        // Public AX does not expose a reliable CGWindowID. Require a unique
        // correspondence in BOTH catalogs when joining AX to screen metadata.
        if matchingAX {
            let matches = windows.filter { $0.owningApplication?.processID == l.owner.pid && $0.isOnScreen &&
                $0.windowLayer == 0 && $0.frame == l.frame && ($0.title ?? "") == l.title }
            guard matches.count == 1 else { throw Failure.changed }
        }
        guard let id = l.windowNumber, let window = windows.first(where: { $0.windowID == id }),
              window.owningApplication?.processID == l.owner.pid, window.owningApplication?.bundleIdentifier == l.owner.bundle,
              window.isOnScreen, window.windowLayer == 0, window.frame == l.frame,
              (window.title ?? "") == l.title else { throw Failure.changed }
        return window
    }

    func axWindow(_ target: Target, matching old: AXUIElement? = nil) throws -> AXUIElement {
        guard AXIsProcessTrusted() else { throw Failure.permissions }
        try check(target)
        let l = target.location
        let windows = try AX.windows(l.owner)
        let matches = try windows.filter { node in
            if let bound = target.ax, !CFEqual(node, bound) { return false }
            // An unreadable peer is not proof of a unique match.
            guard AX.owned(node, by: l.owner) else { throw Failure.changed }
            if try AX.attr(node, "AXMinimized") as? Bool == true { return false }
            if let frame = try AX.frame(node), frame != l.frame { return false }
            let (rect, title) = try AX.window(node, owner: l.owner)
            return rect == l.frame && title == l.title
        }
        guard matches.count == 1, let window = matches.first,
              selectedAX.map({ CFEqual($0, window) }) ?? true,
              old.map({ CFEqual($0, window) }) ?? true else { throw Failure.changed }
        selectedAX = window
        return window
    }
}

// The panel never becomes the target or receives keyboard/mouse events. All
// coordinates upstream are in Quartz points, including negative display origins.
final class Outline {
    private var panel: NSPanel?

    func clear() {
        DispatchQueue.main.sync {
            panel?.orderOut(nil)
            panel = nil
        }
    }

    func show(_ rect: CGRect) throws {
        try DispatchQueue.main.sync {
            let app = NSApplication.shared
            app.setActivationPolicy(.prohibited)
            guard let first = NSScreen.screens.first, rect.width >= 1, rect.height >= 1 else { throw Failure.scope }
            let frame = CGRect(x: rect.minX, y: first.frame.maxY - rect.maxY, width: rect.width, height: rect.height)
            guard NSScreen.screens.contains(where: { $0.frame.intersects(frame) }) else { throw Failure.changed }
            let mark = NSPanel(contentRect: frame.insetBy(dx: -3, dy: -3), styleMask: [.borderless, .nonactivatingPanel],
                               backing: .buffered, defer: false)
            mark.ignoresMouseEvents = true
            mark.isOpaque = false
            mark.backgroundColor = .clear
            mark.hasShadow = false
            mark.hidesOnDeactivate = false
            mark.level = .floating
            mark.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
            mark.contentView?.wantsLayer = true
            mark.contentView?.layer?.cornerRadius = 6
            mark.contentView?.layer?.borderColor = NSColor.systemOrange.cgColor
            mark.contentView?.layer?.borderWidth = 3
            panel?.orderOut(nil)
            panel = mark
            mark.orderFrontRegardless()
            mark.contentView?.displayIfNeeded()
            mark.displayIfNeeded()
        }
    }
}
