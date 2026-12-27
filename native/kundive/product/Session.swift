import AppKit
import ApplicationServices
import Foundation

private struct Observation {
    let target: Target
    let window: AXUIElement?
    let controls: [Control]
    let hasImage: Bool
    var grant: Grant

    func entry(_ ref: Int) throws -> Control {
        guard ref > 0, ref <= controls.count else { throw Failure.scope }
        return controls[ref - 1]
    }
}

// Serialized on the input worker. No permission check, screen access or tap on ping.
final class Session {
    private let catalog: WindowCatalog
    private let outline = Outline()
    private let monitor: InterruptMonitor
    private var observation: Observation?
    #if KUNDIVE_M3_ACCEPTED
    private var browser: BrowserGrant?
    #endif
    private var requested = Set<String>()
    private let life: Lifetime
    private var armed = false

    init(life: Lifetime, notify: @escaping (Interruption) -> Void) {
        self.life = life
        catalog = WindowCatalog(parent: life.parent)
        monitor = InterruptMonitor(notify: notify)
    }

    private func reset() {
        observation = nil
        #if KUNDIVE_M3_ACCEPTED
        browser = nil
        #endif
        armed = false
        monitor.disarm()
        outline.clear()
    }

    func handle(_ request: Request) throws -> Any {
        // Live must not reset Drive's grant or outline, even on a rejected frame.
        if request.op == "frame" {
            guard !armed else { throw Failure.stale }
            try request.require("windowId")
            let target = try catalog.select(request.positive("windowId"))
            guard target.location.windowNumber != nil else { throw Failure.permissions }
            let image = try Capture.image(catalog.screenWindow(target))
            _ = try catalog.screenWindow(target)
            return ["image": image]
        }
        if armed && !["ping", "execute", "openBrowser", "disarm", "clear"].contains(request.op) {
            reset()
            throw Failure.stale
        }
        switch request.op {
        case "ping":
            try request.require()
            #if KUNDIVE_M3_ACCEPTED
            return ["version": 2, "canOperate": true] as JSON
            #else
            return ["version": 2, "canOperate": false] as JSON
            #endif
        case "permissions":
            try request.require()
            return Access().json
        case "request":
            try request.require("kind")
            guard let kind = request.fields["kind"] as? String, ["screen", "accessibility", "input"].contains(kind) else { throw Failure.invalid }
            #if !KUNDIVE_M3_ACCEPTED
            guard kind != "input" else { throw Failure.scope }
            #endif
            if requested.insert(kind).inserted { try Access().request(kind) }
            return Access().json
        #if KUNDIVE_M3_ACCEPTED
        case "browser":
            reset()
            try request.require()
            let grant = try BrowserGrant()
            browser = grant
            return ["token": grant.token, "label": grant.app.deletingPathExtension().lastPathComponent]
        case "openBrowser":
            defer { reset() }
            try request.require("token")
            guard armed, let grant = browser else { throw Failure.stale }
            browser = nil
            try grant.check(request)
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == life.parent else { throw Failure.stale }
            let result = Once<Bool>()
            let config = NSWorkspace.OpenConfiguration()
            config.activates = true
            config.promptsUserIfNeeded = false
            try monitor.check()
            life.check(watchPipe: true)
            // Only the resolved app is opened. No URL or arguments are passed.
            NSWorkspace.shared.openApplication(at: grant.app, configuration: config) { app, error in
                result.finish(.success(error == nil && app?.bundleIdentifier == grant.bundle))
            }
            monitor.disarm() // LaunchServices now owns the foreground handoff.
            return ["opened": try result.wait(7)]
        #else
        case "browser", "openBrowser": throw Failure.scope
        #endif
        case "windows":
            try request.require()
            reset()
            return try catalog.list()
        case "observe":
            reset()
            return try observe(request)
        case "clear", "disarm":
            reset()
            try request.require()
        case "mark":
            do { try mark(request) } catch { reset(); throw error }
        case "arm":
            do { try arm(request) } catch { reset(); throw error }
        case "execute":
            return try execute(request)
        default: throw Failure.invalid
        }
        return NSNull()
    }

    private func observe(_ request: Request) throws -> JSON {
        try request.require("windowId", "image", "controls", "mode")
        guard let raw = request.fields["mode"] as? String, let mode = ObservationMode(rawValue: raw) else { throw Failure.invalid }
        #if !KUNDIVE_M3_ACCEPTED
        guard mode != .operate else { throw Failure.scope }
        #endif
        guard let image = boolean(request.fields["image"]), let controls = boolean(request.fields["controls"]) else { throw Failure.invalid }
        guard (image || controls), mode != .operate || controls else { throw Failure.scope }
        let target = try catalog.select(request.positive("windowId"))
        let screen = target.location.windowNumber == nil ? nil : try catalog.screenWindow(target, matchingAX: controls)
        guard !image || screen != nil else { throw Failure.permissions }
        let window = controls ? try catalog.axWindow(target) : nil
        let entries = try window.map { try AX.scan($0, target.location) } ?? []
        var result: JSON = ["controls": entries.enumerated().map { $0.element.state.json($0.offset + 1, toggle: $0.element.toggle) }]
        if image, let screen { result["image"] = try Capture.image(screen) }
        if screen != nil { _ = try catalog.screenWindow(target, matchingAX: controls) }
        if let window {
            _ = try catalog.axWindow(target, matching: window)
            // Only when AX was authorized for this request. Reject new secure
            // nodes or a changed tree between the AX snapshot and the frame.
            if image {
                let fresh = try AX.scan(window, target.location)
                guard entries.elementsEqual(fresh, by: { CFEqual($0.element, $1.element) && $0.state == $1.state })
                    else { throw Failure.changed }
            }
        }
        let current = Observation(target: target, window: window, controls: entries, hasImage: image, grant: Grant(mode: mode))
        observation = current
        result["token"] = current.grant.token
        return result
    }

    private func mark(_ request: Request) throws {
        guard var current = observation, request.fields["token"] as? String == current.grant.token else { throw Failure.stale }
        guard ContinuousClock.now - current.grant.issued < .seconds(65) else { throw Failure.expired }
        let rect: CGRect
        if let raw = request.fields["rect"] {
            try request.require("token", "rect")
            guard current.hasImage else { throw Failure.scope }
            _ = try catalog.screenWindow(current.target)
            rect = try current.target.location.rectangle(raw)
            try current.grant.mark(nil)
        } else {
            try request.require("token", "ref")
            let ref = try request.positive("ref")
            rect = try recheck(current, ref).state.frame
            try current.grant.mark(ref)
        }
        try outline.show(rect)
        observation = current
    }

    // The child reference must still belong to this exact AX window, not just
    // an application with the same PID or a new control with the same title.
    private func recheck(_ current: Observation, _ ref: Int, after: Bool = false) throws -> Control {
        let old = try current.entry(ref)
        guard let bound = current.window else { throw Failure.scope }
        if current.target.location.windowNumber != nil { _ = try catalog.screenWindow(current.target, matchingAX: true) }
        let window = try catalog.axWindow(current.target, matching: bound)
        // A detached handle may still answer. A press can reorder the tree.
        let entries = try AX.scan(window, current.target.location)
        let matches = entries.indices.filter { CFEqual(entries[$0].element, old.element) }
        guard matches.count == 1, let index = matches.first, after || index == ref - 1,
              entries[index].state == old.state else { throw Failure.changed }
        if armed { try monitor.check() }
        _ = try catalog.axWindow(current.target, matching: bound)
        guard let live = try AX.control(old.element, window: window, location: current.target.location),
              old.state == live.state, after || old.toggle == live.toggle else { throw Failure.changed }
        return live
    }

    #if KUNDIVE_M3_ACCEPTED
    private struct BrowserGrant {
        let token = UUID().uuidString
        let issued = ContinuousClock.now
        let app: URL
        let bundle: String

        init() throws {
            // Lookup only. Never navigate to the probe, invoke a shell, or accept a path from IPC.
            guard let probe = URL(string: "https://example.invalid/"),
                  let url = NSWorkspace.shared.urlForApplication(toOpen: probe), url.isFileURL,
                  url.pathExtension == "app", let id = Bundle(url: url)?.bundleIdentifier,
                  !id.isEmpty, id != Bundle.main.bundleIdentifier else { throw Failure.unavailable }
            app = url
            bundle = id
        }

        func check(_ request: Request) throws {
            guard token == request.fields["token"] as? String else { throw Failure.stale }
            guard ContinuousClock.now - issued < .seconds(30) else { throw Failure.expired }
            let current = try BrowserGrant()
            guard current.app == app, current.bundle == bundle else { throw Failure.changed }
        }
    }
    #endif

    private func arm(_ request: Request) throws {
        try request.require("token")
        #if KUNDIVE_M3_ACCEPTED
        if let browser {
            try browser.check(request)
            try monitor.arm()
            armed = true
            return
        }
        #endif
        guard var current = observation else { throw Failure.stale }
        let ref = try current.grant.arm(request.fields["token"] as? String)
        let entry = try current.entry(ref)
        guard entry.state.enabled, !entry.state.actions.isEmpty, !Policy.dangerous(current.target.location.title) else { throw Failure.unsafe }
        outline.clear()
        try monitor.arm()
        armed = true
        observation = current
    }

    private func execute(_ request: Request) throws -> JSON {
        guard armed, var current = observation else { throw Failure.stale }
        observation = nil // consume before parsing, AX reads or possible side effects
        let ref = try request.positive("ref")
        try current.grant.consume(request.fields["token"] as? String, ref: ref)
        let command = try Command(request, actions: current.entry(ref).state.actions)
        try monitor.check()
        let before = try recheck(current, ref)
        guard before.state.enabled, before.state.actions.contains(command.action),
              ContinuousClock.now - current.grant.issued < .seconds(65) else { throw Failure.stale }
        try monitor.check()
        life.check(watchPipe: true)
        try AX.perform(command, on: before)
        do {
            try monitor.check()
            let after = try recheck(current, ref, after: true)
            let matched = try AX.verified(command, before: before, after: after)
            try monitor.check()
            return ["verified": matched]
        } catch { return ["verified": false] }
    }
}
