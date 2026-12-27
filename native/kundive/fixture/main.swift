// Standalone, disposable AppKit target for a supervised acceptance run.
// No cross-process APIs, networking, documents, persistence or input synthesis.
import AppKit

@MainActor final class Draft: NSObject, NSApplicationDelegate {
    private var window: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let frame = NSRect(x: 0, y: 0, width: 460, height: 252)
        let panel = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable],
                             backing: .buffered, defer: false)
        panel.title = "KunDive 测试草稿"
        panel.isReleasedWhenClosed = false
        panel.isRestorable = false
        self.window = panel

        func label(_ text: String, at y: CGFloat, size: CGFloat, secondary: Bool = false) {
            let item = NSTextField(labelWithString: text)
            item.frame = NSRect(x: 28, y: y, width: 404, height: 26)
            item.font = NSFont.systemFont(ofSize: size, weight: secondary ? .regular : .semibold)
            if secondary { item.textColor = .secondaryLabelColor }
            item.setAccessibilityElement(false)
            panel.contentView?.addSubview(item)
        }
        label("测试草稿", at: 197, size: 21)
        label("仅用于测试。请勿输入私人内容，关闭窗口即丢弃。", at: 162, size: 13, secondary: true)
        label("标题", at: 123, size: 14)

        let title = NSTextField(string: "草稿")
        title.frame = NSRect(x: 28, y: 87, width: 404, height: 32)
        title.font = NSFont.systemFont(ofSize: 17)
        title.placeholderString = "标题"
        title.setAccessibilityLabel("标题")
        title.setAccessibilityIdentifier("draft-title")
        panel.contentView?.addSubview(title)

        let preview = NSButton(checkboxWithTitle: "预览", target: nil, action: nil)
        preview.frame = NSRect(x: 26, y: 32, width: 160, height: 26)
        preview.state = .off
        preview.allowsMixedState = false
        preview.setAccessibilityLabel("预览")
        preview.setAccessibilityIdentifier("draft-preview")
        panel.contentView?.addSubview(preview)
        panel.initialFirstResponder = preview
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main enum TestWindow {
    @MainActor static func main() {
        let app = NSApplication.shared
        let draft = Draft()
        app.setActivationPolicy(.regular)
        app.delegate = draft
        withExtendedLifetime(draft) { app.run() }
    }
}
