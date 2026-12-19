import AppKit
import ScreenCaptureKit

struct Binding: Equatable {
    let pid: pid_t
    let id: CGWindowID
    let frame: CGRect
    let title: String
    let screen: ObjectIdentifier
    let scale: CGFloat
    let control: ObjectIdentifier
    let field: CGRect
    let role: String
    let label: String
    let enabled: Bool
    var local: CGRect { field.offsetBy(dx: -frame.minX, dy: -frame.minY) }
}

final class Mark: NSView {
    override func draw(_ dirtyRect: NSRect) {
        NSColor.green.setFill()
        bounds.fill()
    }
}

// The only eligible window is this instance, never one named by a caller.
@MainActor final class Fixture {
    let target: NSPanel
    let cover: NSPanel
    let field = NSTextField(frame: CGRect(x: 48, y: 68, width: 200, height: 32))
    let label = "Title"
    let title = "kundive-" + UUID().uuidString

    init() throws {
        guard let screen = NSScreen.screens.first else { throw ProbeError("no-screen") }
        let frame = CGRect(x: screen.frame.minX + 32, y: screen.frame.minY + 40, width: 320, height: 160)
        func panel(_ rect: CGRect) -> NSPanel {
            let panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel],
                                backing: .buffered, defer: false)
            panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)) - 1)
            panel.isReleasedWhenClosed = false
            panel.hidesOnDeactivate = false
            panel.isRestorable = false
            panel.hasShadow = false
            panel.ignoresMouseEvents = true
            panel.animationBehavior = .none
            panel.collectionBehavior = [.ignoresCycle, .transient]
            return panel
        }
        target = panel(frame)
        cover = panel(CGRect(x: frame.minX + 160, y: frame.minY + 40, width: 144, height: 96))
        target.title = title
        target.backgroundColor = .white
        cover.backgroundColor = .magenta
        cover.title = "occluder"
        field.isBordered = false; field.drawsBackground = true
        field.backgroundColor = NSColor(srgbRed: 0.04, green: 0.3, blue: 0.93, alpha: 1)
        field.textColor = .white; field.stringValue = "M0"
        field.setAccessibilityLabel(label)
        field.setAccessibilityIdentifier("kundive-title")
        target.contentView!.addSubview(field)
        let decoy = NSSecureTextField(frame: CGRect(x: 48, y: 20, width: 200, height: 24))
        decoy.setAccessibilityLabel("Excluded")
        target.contentView!.addSubview(decoy)
        target.orderBack(nil)
        cover.order(.above, relativeTo: target.windowNumber)
        target.display(); cover.display()
    }

    func close() { cover.close(); target.close() }

    func topLeft(_ rect: CGRect) -> CGRect {
        CGRect(x: rect.minX, y: NSScreen.screens[0].frame.maxY - rect.maxY, width: rect.width, height: rect.height)
    }

    func snapshot() throws -> Binding {
        guard let screen = target.screen, target.isVisible, target.windowNumber > 0,
              target.title == title, !target.isKeyWindow, !cover.isKeyWindow,
              NSApp.window(withWindowNumber: target.windowNumber) === target else { throw ProbeError("window-invalid") }
        let fields = (target.contentView?.subviews ?? []).compactMap { $0 as? NSTextField }
        try require(fields.contains { $0 is NSSecureTextField }, "missing-decoy")
        let candidates = fields.filter { !($0 is NSSecureTextField) && $0.cell?.accessibilityRole() == .textField }
        try require(candidates.count == 1 && candidates.first === field, "local-ax-ambiguous")
        return Binding(pid: getpid(), id: CGWindowID(target.windowNumber), frame: topLeft(target.frame), title: target.title,
                       screen: ObjectIdentifier(screen), scale: target.backingScaleFactor, control: ObjectIdentifier(field),
                       field: topLeft(field.accessibilityFrame()), role: field.cell?.accessibilityRole()?.rawValue ?? "",
                       label: field.accessibilityLabel() ?? "", enabled: field.isAccessibilityEnabled())
    }

    // Use the identical validation gate for negative cases and both sides of the async capture.
    private func valid(_ binding: Binding) -> Bool {
        (try? snapshot()) == binding
    }

    func localCheck() throws -> [String: Any] {
        let b = try snapshot()
        let expected = topLeft(target.convertToScreen(field.convert(field.bounds, to: nil)))
        try require(maxDelta(b.field, expected) <= 2 && b.label == label && b.enabled && b.frame.contains(b.field), "local-ax-frame")
        field.setAccessibilityLabel("Changed")
        try require(!valid(b), "stale-label")
        field.setAccessibilityLabel(label)
        let original = field.frame
        field.setFrameOrigin(CGPoint(x: original.minX + 8, y: original.minY))
        try require(!valid(b), "stale-field")
        field.frame = original
        field.isEnabled = false
        try require(!valid(b), "stale-enabled")
        field.isEnabled = true
        let origin = target.frame.origin
        target.setFrameOrigin(CGPoint(x: origin.x + 20, y: origin.y))
        try require(!valid(b), "stale-window")
        target.setFrameOrigin(origin)
        guard let view = target.contentView else { throw ProbeError("no-view") }
        let replacement = NSTextField(frame: original)
        replacement.setAccessibilityLabel(label)
        replacement.setAccessibilityIdentifier("kundive-title")
        view.replaceSubview(field, with: replacement)
        try require(!valid(b), "stale-replacement")
        view.replaceSubview(replacement, with: field)
        try require(valid(b), "restore-fixture")
        let rect = view.convert(target.convertFromScreen(topLeft(b.field)), from: nil)
        let mark = Mark(frame: rect.insetBy(dx: -4, dy: -4))
        view.addSubview(mark, positioned: .below, relativeTo: field); view.displayIfNeeded()
        defer { mark.removeFromSuperview(); target.display() }
        guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { throw ProbeError("annotation-bitmap") }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        let scale = CGFloat(bitmap.pixelsWide) / view.bounds.width
        guard let color = bitmap.colorAt(x: Int((rect.minX - 2) * scale), y: Int((view.bounds.height - rect.midY) * scale))?.usingColorSpace(.sRGB) else { throw ProbeError("annotation-pixel") }
        try require(color.greenComponent > 0.7 && color.greenComponent > max(color.redComponent, color.blueComponent) + 0.35 && maxDelta(rect, original) <= 2, "annotation-offset")
        return ["fieldTopLeftPoints": numbers(b.local), "scale": b.scale, "annotationPixel": true,
                "excludedSecure": true, "staleRejected": ["label", "field", "enabled", "window", "replacement"]]
    }

    func capture(_ b: Binding) async throws -> CGImage {
        try require(valid(b), "stale-selection")
        let content = try await SCShareableContent.currentProcess
        guard let window = content.windows.first(where: { $0.windowID == b.id }) else { throw ProbeError("missing-own-window") }
        try require(window.owningApplication?.processID == getpid(), "wrong-owner")
        try require(window.frame == b.frame && window.isOnScreen, "window-frame")
        guard cover.isVisible, cover.windowNumber > 0, b.id != CGWindowID(cover.windowNumber),
              let other = content.windows.first(where: { $0.windowID == CGWindowID(cover.windowNumber) }),
              other.owningApplication?.processID == getpid(), other.isOnScreen, other.frame.intersects(b.field)
        else { throw ProbeError("missing-cover") }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        config.width = 640; config.height = 320; config.showsCursor = false; config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false; config.capturesAudio = false
        try require(valid(b), "stale-before")
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        try require(valid(b), "stale-after")
        return image
    }
}

func maxDelta(_ a: CGRect, _ b: CGRect) -> CGFloat {
    max(abs(a.minX - b.minX), abs(a.minY - b.minY), abs(a.maxX - b.maxX), abs(a.maxY - b.maxY))
}

func numbers(_ rect: CGRect) -> [Int] { [rect.minX, rect.minY, rect.width, rect.height].map { Int($0.rounded()) } }

func imagePlan(_ image: CGImage) throws -> CGRect {
    let w = image.width, h = image.height
    try require(w == 640 && h == 320, "image-size")
    var pixels = [UInt8](repeating: 0, count: w * h * 4)
    try pixels.withUnsafeMutableBytes { bytes in
        guard let ctx = CGContext(data: bytes.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { throw ProbeError("rgba") }
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    }
    var left = w, right = -1, top = h, bottom = -1, count = 0
    for index in 0..<(w*h) {
        let offset = index * 4, r = pixels[offset], g = pixels[offset+1], b = pixels[offset+2]
        if r > 200 && g < 60 && b > 200 { throw ProbeError("occluder-in-frame") }
        if r < 80 && g < 140 && b > 180 {
            let x = index % w, y = index / w
            left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y); count += 1
        }
    }
    try require(count > 20000, "no-blue-target")
    return CGRect(x: left, y: top, width: right-left+1, height: bottom-top+1)
}
